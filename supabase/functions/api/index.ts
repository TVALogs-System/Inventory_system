// ============================================================================
//  TVA System — Edge Function "api"  (Supabase · Deno)
//  Thay cho Code.gs cũ: CÙNG giao thức (health / login / pull / push / ping / maint / upload / folder /
//  arch* ...) nên index.html chỉ cần đổi CLOUD_URL.
//
//  Dữ liệu : Supabase Postgres (bảng kv, accounts, ... xem schema.sql)
//  Phiếu   : lưu song song Google Drive (qua Apps Script "Gateway.gs") + Cloudflare R2 (S3 API) — đối chiếu 2 chiều
//  Sheet   : chỉ xuất khi admin bấm "Sao lưu vào Google Sheet" (qua Gateway.gs)
//
//  Secrets cần đặt (Project Settings → Edge Functions → Secrets):
//    TOKEN_PEPPER (tùy chọn) · SETUP_SECRET · GATEWAY_URL · GATEWAY_SECRET
//    R2_ACCOUNT_ID · R2_ACCESS_KEY_ID · R2_SECRET_ACCESS_KEY · R2_BUCKET
//  SUPABASE_URL và SUPABASE_SERVICE_ROLE_KEY được Supabase tự cấp sẵn.
// ============================================================================

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const Deno: any;
declare const process: any;

/* ------------------------------ CẤU HÌNH ------------------------------ */
export const CONFIG = {
  SESSION_HOURS: 12,
  ALLOW_SELF_RESET: false,        // false = không có "quên mật khẩu"; admin đổi trong hệ thống
  ALLOW_ADMIN_SELF_RESET: false,
  MAX_FAIL: 8,                    // sai mật khẩu liên tiếp → khóa 10 phút theo tên đăng nhập
  MAINT_STALE_MS: 60000,
  BACKUP_KEEP: 40,                // giữ N file sao lưu mới nhất trên R2
  MAX_UPLOAD_B64: 45 * 1024 * 1024,
  SYNC_BATCH: 6,                  // số file xử lý mỗi lần "Đồng bộ Drive ⇄ R2"
  PBKDF2_ROUNDS: 120000,
  LEGACY_ROUNDS: 1500,
};

export const KEYMAP: Record<string, string> = {
  tva_bcfg: 'B1', tva_otcfg: 'B1', tva_wh: 'B1', tva_tpl: 'B1', tva_emp: 'B1', tva_acct: 'B1', tva_users: 'B1',
  tva_ncc: 'B2', tva_cust: 'B2', tva_prod: 'B2', tva_loc: 'B2', tva_locdef: 'B2', tva_locbad: 'B2', tva_quote: 'B2', tva_billin: 'B2',
  tva_att: 'B3', tva_turn: 'B3', tva_elec: 'B3', tva_plan: 'B3',
  tva_data: 'B4', tva_tx: 'B4', tva_imports: 'B4',
  tva_stock: 'B5',
};
const NEED_EDIT: Record<string, string[]> = {
  B1: ['Thiết lập mục khác'],
  B2: ['Thiết lập khách hàng', 'Thiết lập sản phẩm', 'Thiết lập vị trí', 'Thiết lập billing', 'Thiết lập nhập kho', 'Thiết lập xuất kho'],
  B3: ['Bảng công', 'Thiết lập mục khác'],
  B4: ['Nhập kho', 'Xuất kho', 'Giao dịch khác', 'Thiết lập nhập kho', 'Thiết lập xuất kho'],
  B5: ['Nhập kho', 'Xuất kho', 'Giao dịch khác', 'Tồn kho'],
};
const KEY_EXTRA: Record<string, string[]> = {
  tva_prod: ['Nhập kho', 'Xuất kho'],
  tva_loc: ['Nhập kho', 'Xuất kho', 'Giao dịch khác'],
  tva_billin: ['Billing'], tva_quote: ['Billing'], tva_cust: ['Billing'], tva_elec: ['Billing'],
  tva_plan: ['Kế hoạch', 'Duyệt tăng ca'],
};

/* ------------------------------ TIỆN ÍCH ------------------------------ */
class AppError extends Error { code: string; constructor(msg: string, code = '') { super(msg); this.code = code; } }
const fail = (msg: string, code = ''): never => { throw new AppError(msg, code); };
const enc = new TextEncoder();
const subtle = (globalThis as any).crypto.subtle;
const b64enc = (u8: Uint8Array): string => { let s = ''; const CH = 0x8000; for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode(...u8.subarray(i, i + CH)); return btoa(s); };
const b64dec = (s: string): Uint8Array => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
const b64url = (u8: Uint8Array): string => b64enc(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlStr = (s: string): string => b64url(enc.encode(s));
const hex = (u8: Uint8Array): string => [...u8].map(b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (data: Uint8Array | string): Promise<Uint8Array> => new Uint8Array(await subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data));
const hmac = async (key: Uint8Array | string, data: string | Uint8Array): Promise<Uint8Array> => {
  const k = await subtle.importKey('raw', typeof key === 'string' ? enc.encode(key) : key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle.sign('HMAC', k, typeof data === 'string' ? enc.encode(data) : data));
};
const rnd = (n = 16): string => hex((globalThis as any).crypto.getRandomValues(new Uint8Array(n)));
const uuid = (): string => (globalThis as any).crypto.randomUUID();
const safeJson = (s: any, d: any) => { if (s && typeof s === 'object') return s; try { return JSON.parse(s); } catch { return d; } };
const cleanName = (s: any): string => String(s || 'khac').replace(/[\\\/:*?"<>|\r\n\t]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 100) || 'khac';
const tEq = (a: string, b: string): boolean => { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };

/* ------------------------------ MẬT KHẨU ------------------------------ */
/* Bản cũ (Code.gs): salt|pass rồi lặp 1500 lần base64(SHA-256(h+salt)) — giữ lại để mật khẩu hiện tại vẫn đăng nhập được.
   Bản mới: PBKDF2-SHA256 (p2$vòng$salt$hash). Đăng nhập bằng bản cũ thành công → tự nâng cấp lên bản mới. */
export async function legacyHash(pass: string, salt: string): Promise<string> {
  let h = salt + '|' + pass;
  for (let i = 0; i < CONFIG.LEGACY_ROUNDS; i++) h = b64enc(await sha256(h + salt));
  return h;
}
async function pbkdf2(pass: string, salt: string, rounds: number): Promise<string> {
  const k = await subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: rounds }, k, 256);
  return b64enc(new Uint8Array(bits));
}
export async function makeHash(pass: string): Promise<{ salt: string; hash: string }> {
  const salt = rnd(16);
  return { salt, hash: 'p2$' + CONFIG.PBKDF2_ROUNDS + '$' + (await pbkdf2(pass, salt, CONFIG.PBKDF2_ROUNDS)) };
}
export async function verifyHash(pass: string, salt: string, hash: string): Promise<{ ok: boolean; upgrade: boolean }> {
  if (hash.startsWith('p2$')) {
    const [, rounds, h] = hash.split('$');
    return { ok: tEq(await pbkdf2(pass, salt, +rounds), h), upgrade: false };
  }
  return { ok: tEq(await legacyHash(pass, salt), hash), upgrade: true };
}

/* ------------------------------ LỚP DỮ LIỆU ------------------------------ */
export interface Acct { id: string; username: string; role: string; salt: string; hash: string; perm: any; updated_at: number }
export interface Db {
  getSetting(k: string): Promise<any>; setSetting(k: string, v: any): Promise<void>; delSetting(k: string): Promise<void>;
  kvGet(keys: string[]): Promise<Record<string, { value: any; ver: number; by: string; at: number }>>;
  kvVers(): Promise<Record<string, number>>;
  pushItems(who: string, items: any[]): Promise<any[]>;
  kvImport(rows: { key: string; value: any; ver: number; by?: string }[]): Promise<void>;
  accounts(): Promise<Acct[]>; accUpsert(rows: Acct[]): Promise<void>; accDelete(ids: string[]): Promise<void>;
  log(user: string, act: string): Promise<void>;
  failGet(k: string): Promise<number>; failSet(k: string, n: number, secs: number): Promise<void>; failClear(k: string): Promise<void>;
  archPut(id: string, meta: any, payload: any): Promise<void>; archList(): Promise<any[]>; archGet(id: string): Promise<any>; archDel(id: string): Promise<void>;
  recordsPage(off: number, lim: number): Promise<any[]>;
  fileUpsert(row: any): Promise<void>; fileGet(id: number): Promise<any>; filePending(limit: number): Promise<any[]>; fileCount(): Promise<any>;
}

/* PostgREST (REST của Supabase) bằng fetch thuần — không cần thư viện ngoài */
export class RestDb implements Db {
  constructor(private base: string, private key: string) { }
  private async req(path: string, init: any = {}, ok404 = false): Promise<any> {
    const r = await fetch(this.base + '/rest/v1/' + path, {
      ...init,
      headers: { apikey: this.key, Authorization: 'Bearer ' + this.key, 'Content-Type': 'application/json', ...(init.headers || {}) },
    });
    const t = await r.text();
    if (!r.ok && !(ok404 && r.status === 404)) fail('Lỗi cơ sở dữ liệu (' + r.status + '): ' + t.slice(0, 200));
    return t ? JSON.parse(t) : null;
  }
  private q = (v: string) => encodeURIComponent(v);
  private up(table: string, rows: any[], conflict: string) {
    return this.req(table + '?on_conflict=' + conflict, { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(rows) });
  }
  async getSetting(k: string) { const r = await this.req('settings?select=value&key=eq.' + this.q(k)); return r && r[0] ? r[0].value : undefined; }
  async setSetting(k: string, v: any) { await this.up('settings', [{ key: k, value: v }], 'key'); }
  async delSetting(k: string) { await this.req('settings?key=eq.' + this.q(k), { method: 'DELETE' }); }
  async kvGet(keys: string[]) {
    if (!keys.length) return {};
    const r = await this.req('kv?select=key,value,ver,updated_by,updated_at&key=in.(' + keys.map(k => '"' + k.replace(/"/g, '') + '"').join(',') + ')');
    const out: any = {};
    for (const x of r || []) out[x.key] = { value: x.value, ver: +x.ver, by: x.updated_by, at: Date.parse(x.updated_at) };
    return out;
  }
  async kvVers() { const r = await this.req('kv?select=key,ver'); const o: any = {}; for (const x of r || []) o[x.key] = +x.ver; return o; }
  async pushItems(who: string, items: any[]) { return await this.req('rpc/push_items', { method: 'POST', body: JSON.stringify({ p_who: who, p_items: items }) }); }
  async kvImport(rows: any[]) {
    await this.up('kv', rows.map(r => ({ key: r.key, value: r.value, ver: r.ver || 1, updated_by: r.by || 'migrate', updated_at: new Date().toISOString() })), 'key');
  }
  async accounts() { return (await this.req('accounts?select=*')) || []; }
  async accUpsert(rows: Acct[]) { if (rows.length) await this.up('accounts', rows, 'id'); }
  async accDelete(ids: string[]) { for (const id of ids) await this.req('accounts?id=eq.' + this.q(id), { method: 'DELETE' }); }
  async log(user: string, act: string) {
    try {
      await this.req('logs', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify([{ username: user, act }]) });
      if (Math.random() < 0.02) { // thỉnh thoảng dọn nhật ký, giữ ~3000 dòng mới nhất
        const last = await this.req('logs?select=id&order=id.desc&limit=1&offset=3000');
        if (last && last[0]) await this.req('logs?id=lte.' + last[0].id, { method: 'DELETE' });
      }
    } catch { /* nhật ký lỗi không làm hỏng thao tác chính */ }
  }
  async failGet(k: string) { const r = await this.req('login_fail?select=n,exp&k=eq.' + this.q(k)); const x = r && r[0]; return x && Date.parse(x.exp) > Date.now() ? +x.n : 0; }
  async failSet(k: string, n: number, secs: number) { await this.up('login_fail', [{ k, n, exp: new Date(Date.now() + secs * 1000).toISOString() }], 'k'); }
  async failClear(k: string) { await this.req('login_fail?k=eq.' + this.q(k), { method: 'DELETE' }); }
  async archPut(id: string, meta: any, payload: any) { await this.up('archives', [{ id, meta, payload }], 'id'); }
  async archList() { const r = await this.req('archives?select=meta&order=created_at.asc'); return (r || []).map((x: any) => x.meta); }
  async archGet(id: string) { const r = await this.req('archives?select=payload&id=eq.' + this.q(id)); return r && r[0] ? r[0].payload : undefined; }
  async archDel(id: string) { await this.req('archives?id=eq.' + this.q(id), { method: 'DELETE' }); }
  async recordsPage(off: number, lim: number) { return (await this.req('records?select=src,kind,cust_code,cust,order_no,order_date,order_time,status,opening,code,name,unit,serial,batch,exp,loc,plid,qty,weight,cbm,pallet,note,driver,plate,receiver,tx_type,tx_to,cont_type,cont_no,cont_cbm,tier_amt&order=cust_code.asc.nullsfirst,kind.asc,order_date.asc.nullsfirst,id.asc&limit=' + lim + '&offset=' + off, {}, true)) || []; }
  async fileUpsert(row: any) { await this.up('files', [{ ...row, updated_at: new Date().toISOString() }], 'kind,cust,period,name'); }
  async fileGet(id: number) { const r = await this.req('files?select=*&id=eq.' + id); return r && r[0]; }
  async filePending(limit: number) { return (await this.req('files?select=*&or=(drive_id.is.null,r2_at.is.null)&order=id.asc&limit=' + limit)) || []; }
  async fileCount() {
    const all = (await this.req('files?select=drive_id,r2_at')) || [];
    return { total: all.length, noDrive: all.filter((x: any) => !x.drive_id).length, noR2: all.filter((x: any) => !x.r2_at).length };
  }
}

/* ------------------------------ CLOUDFLARE R2 (S3 + SigV4) ------------------------------ */
export interface R2Cfg { account: string; keyId: string; secret: string; bucket: string }
const uriEnc = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
/** Ký yêu cầu theo AWS Signature V4. Trả về các header cần gửi (Authorization, x-amz-date, x-amz-content-sha256). */
export async function sigV4(o: { method: string; host: string; path: string; query?: string; headers?: Record<string, string>; body?: Uint8Array; keyId: string; secret: string; region: string; service: string; date?: Date; signPayload?: boolean }): Promise<Record<string, string>> {
  const d = o.date || new Date();
  const amz = d.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amz.slice(0, 8);
  const payloadHash = hex(await sha256(o.body || new Uint8Array(0)));
  const h: Record<string, string> = { host: o.host, 'x-amz-date': amz, ...(o.signPayload === false ? {} : { 'x-amz-content-sha256': payloadHash }) };
  for (const [k, v] of Object.entries(o.headers || {})) h[k.toLowerCase()] = String(v).trim();
  const names = Object.keys(h).sort();
  const canonHeaders = names.map(k => k + ':' + h[k] + '\n').join('');
  const signed = names.join(';');
  const canon = [o.method, o.path, o.query || '', canonHeaders, signed, o.signPayload === false ? payloadHash : payloadHash].join('\n');
  const scope = day + '/' + o.region + '/' + o.service + '/aws4_request';
  const sts = ['AWS4-HMAC-SHA256', amz, scope, hex(await sha256(canon))].join('\n');
  let k = await hmac('AWS4' + o.secret, day);
  k = await hmac(k, o.region); k = await hmac(k, o.service); k = await hmac(k, 'aws4_request');
  const sig = hex(await hmac(k, sts));
  const out: Record<string, string> = { 'x-amz-date': amz, Authorization: `AWS4-HMAC-SHA256 Credential=${o.keyId}/${scope}, SignedHeaders=${signed}, Signature=${sig}` };
  if (o.signPayload !== false) out['x-amz-content-sha256'] = payloadHash;
  return out;
}
export class R2 {
  constructor(private c: R2Cfg, private f: typeof fetch = fetch) { }
  private host = () => `${this.c.account}.r2.cloudflarestorage.com`;
  private path = (key: string) => '/' + this.c.bucket + '/' + key.split('/').map(uriEnc).join('/');
  private async call(method: string, key: string, query = '', body?: Uint8Array, mime?: string): Promise<Response> {
    const path = key === '' ? '/' + this.c.bucket : this.path(key);
    const hdr = await sigV4({ method, host: this.host(), path, query, body, headers: mime ? { 'content-type': mime } : {}, keyId: this.c.keyId, secret: this.c.secret, region: 'auto', service: 's3' });
    return await this.f('https://' + this.host() + path + (query ? '?' + query : ''), { method, headers: { ...hdr, ...(mime ? { 'content-type': mime } : {}) }, body: body as any });
  }
  async put(key: string, body: Uint8Array, mime = 'application/octet-stream') { const r = await this.call('PUT', key, '', body, mime); if (!r.ok) fail('R2 lỗi ghi (' + r.status + '): ' + (await r.text()).slice(0, 160)); }
  async get(key: string): Promise<Uint8Array> { const r = await this.call('GET', key); if (!r.ok) fail('R2 lỗi đọc (' + r.status + ')'); return new Uint8Array(await r.arrayBuffer()); }
  async del(key: string) { const r = await this.call('DELETE', key); if (!r.ok && r.status !== 404) fail('R2 lỗi xóa (' + r.status + ')'); }
  async list(prefix: string): Promise<{ key: string; at: string }[]> {
    const r = await this.call('GET', '', 'list-type=2&max-keys=1000&prefix=' + uriEnc(prefix));
    if (!r.ok) fail('R2 lỗi liệt kê (' + r.status + ')');
    const x = await r.text(), out: { key: string; at: string }[] = [];
    for (const m of x.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const k = /<Key>([\s\S]*?)<\/Key>/.exec(m[1]), t = /<LastModified>([\s\S]*?)<\/LastModified>/.exec(m[1]);
      if (k) out.push({ key: k[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'"), at: t ? t[1] : '' });
    }
    return out;
  }
}

/* ------------------------------ GATEWAY (Apps Script: Drive + Google Sheet) ------------------------------ */
export class Gateway {
  constructor(private url: string, private secret: string, private f: typeof fetch = fetch) { }
  async call(body: any): Promise<any> {
    const r = await this.f(this.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...body, gsecret: this.secret }), redirect: 'follow' });
    const t = await r.text();
    let j: any; try { j = JSON.parse(t); } catch { fail('Gateway Apps Script trả về dữ liệu không hợp lệ (kiểm tra GATEWAY_URL / quyền "Bất kỳ ai")'); }
    if (!j.ok) fail('Gateway: ' + (j.err || 'lỗi'));
    return j;
  }
}

/* ------------------------------ ỨNG DỤNG ------------------------------ */
export interface Deps { db: Db; env: (k: string) => string | undefined; r2?: R2 | null; gw?: Gateway | null; now?: () => number }
type Sess = { user: string; admin: boolean; perm: any };

export function createApp(deps: Deps) {
  const { db } = deps;
  const now = () => (deps.now ? deps.now() : Date.now());
  let secretCache: { v: string; t: number } | null = null;

  async function secret(): Promise<string> {
    if (secretCache && now() - secretCache.t < 20000) return secretCache.v;
    const s = await db.getSetting('secret');
    if (!s) fail('Chưa chạy bước setup (xem hướng dẫn)');
    secretCache = { v: s, t: now() };
    return s;
  }
  async function mkToken(user: string): Promise<string> {
    const pl = b64urlStr(JSON.stringify({ u: user, e: now() + CONFIG.SESSION_HOURS * 3600000 }));
    return pl + '.' + b64url(await hmac(await secret(), pl));
  }
  async function auth(tok: any): Promise<Sess> {
    if (!tok || String(tok).indexOf('.') < 0) fail('Chưa đăng nhập', 'AUTH');
    const [pl, sig] = String(tok).split('.');
    if (!tEq(b64url(await hmac(await secret(), pl)), sig || '')) fail('Phiên đăng nhập không hợp lệ', 'AUTH');
    let d: any;
    try { d = JSON.parse(new TextDecoder().decode(b64dec(pl.replace(/-/g, '+').replace(/_/g, '/')))); } catch { fail('Phiên đăng nhập không hợp lệ', 'AUTH'); }
    if (!d.e || d.e < now()) fail('Phiên đăng nhập đã hết hạn', 'AUTH');
    const a = (await db.accounts()).find(r => r.username === d.u);
    if (!a) fail('Tài khoản không còn tồn tại', 'AUTH');
    return { user: a!.username, admin: a!.role === 'admin', perm: safeJson(a!.perm, {}) };
  }
  const failKey = (u: string) => 'f:' + b64urlStr(u.toLowerCase()).slice(0, 60);

  async function versions() { const v = await db.kvVers(), o: Record<string, number> = {}; for (const k of Object.keys(KEYMAP)) o[k] = v[k] || 0; return o; }
  const liveMaint = (m: any) => (m && m.on && now() - m.beat < CONFIG.MAINT_STALE_MS ? m : null);

  /* ---- đọc ---- */
  async function readKeys(keys: string[]) {
    const bad = keys.find(k => !KEYMAP[k]); if (bad) fail('Khóa không hợp lệ: ' + bad);
    const want = keys.filter(k => k !== 'tva_acct' && k !== 'tva_users');
    const rows = await db.kvGet(want), vers = await db.kvVers(), out: any = {}, v: any = {};
    let accs: Acct[] | null = null;
    for (const k of keys) {
      v[k] = vers[k] || 0;
      if (k === 'tva_acct') { accs = accs || await db.accounts(); const ad = accs.find(r => r.role === 'admin'); out[k] = ad ? { user: ad.username, pass: '' } : undefined; continue; }
      if (k === 'tva_users') { accs = accs || await db.accounts(); out[k] = accs.filter(r => r.role !== 'admin').map(r => ({ id: r.id, user: r.username, perm: safeJson(r.perm, {}), hp: true })); continue; }
      const r = rows[k];
      if (k === 'tva_stock') { out[k] = { asOf: r ? r.at : 0, rows: (r && r.value) || [] }; continue; }
      if (k === 'tva_data') { const d = (r && r.value) || {}; out[k] = { nhap: { orders: d.nhap?.orders || [], lines: d.nhap?.lines || [] }, xuat: { orders: d.xuat?.orders || [], lines: d.xuat?.lines || [] } }; continue; }
      out[k] = r && r.value !== null ? r.value : undefined;
    }
    return { out, v };
  }

  /* ---- tài khoản ---- */
  async function saveAdmin(v: any): Promise<{ token?: string } | null> {
    const rows = await db.accounts(), ad = rows.find(r => r.role === 'admin');
    const u = String(v && v.user || '').trim(), pw = String(v && v.pass || '');
    if (!u) fail('Thiếu tên đăng nhập admin');
    if (rows.some(r => r.role !== 'admin' && r.username.toLowerCase() === u.toLowerCase())) fail('Trùng tên đăng nhập người dùng khác');
    const rec: Acct = ad ? { ...ad } : { id: 'admin', username: u, role: 'admin', salt: '', hash: '', perm: {}, updated_at: now() };
    if (pw) { if (pw.length < 6) fail('Mật khẩu cần có ít nhất 6 ký tự'); Object.assign(rec, await makeHash(pw)); }
    else if (!ad) fail('Cần đặt mật khẩu cho admin');
    const renamed = !ad || ad.username !== u; rec.username = u; rec.updated_at = now();
    await db.accUpsert([rec]);
    return renamed ? { token: await mkToken(u) } : null;
  }
  async function saveUsers(list: any[]) {
    const rows = await db.accounts(), admin = rows.filter(r => r.role === 'admin'), old = rows.filter(r => r.role !== 'admin'), out: Acct[] = [];
    for (const u of list || []) {
      const nm = String(u.user || '').trim(); if (!nm) continue;
      if (admin.some(a => a.username.toLowerCase() === nm.toLowerCase())) fail('Tên "' + nm + '" trùng với admin');
      if (out.some(o => o.username.toLowerCase() === nm.toLowerCase())) fail('Tên "' + nm + '" bị trùng');
      const ex = old.find(o => o.id === String(u.id) || o.username === nm);
      const rec: Acct = { id: String(u.id || uuid()), username: nm, role: 'user', salt: '', hash: '', perm: u.perm || {}, updated_at: now() };
      if (u.pass) { if (String(u.pass).length < 6) fail('Mật khẩu của "' + nm + '" cần từ 6 ký tự'); Object.assign(rec, await makeHash(String(u.pass))); }
      else if (ex) { rec.salt = ex.salt; rec.hash = ex.hash; }
      else fail('Tài khoản mới "' + nm + '" cần mật khẩu');
      out.push(rec);
    }
    // xóa các tài khoản không còn trong danh sách rồi ghi lại (username là duy nhất → xóa trước, ghi sau)
    const keepIds = new Set(out.map(o => o.id));
    const drop = old.filter(o => !keepIds.has(o.id)).map(o => o.id);
    await db.accDelete(drop);
    // đổi tên 2 tài khoản cho nhau có thể đụng khóa duy nhất → ghi lần lượt
    for (const r of out) await db.accUpsert([r]);
  }

  function canWrite(s: Sess, key: string): boolean {
    if (s.admin) return true;
    if (key === 'tva_acct' || key === 'tva_users') return false;
    const need = (NEED_EDIT[KEYMAP[key]] || []).concat(KEY_EXTRA[key] || []);
    return need.some(f => s.perm && s.perm[f] === 'edit');
  }

  /* ---- các hành động ---- */
  async function ping(s: Sess, p: any) {
    let m = await db.getSetting('maint');
    if (p.beat && m && m.on && m.by === s.user && (!m.sid || m.sid === String(p.sid || ''))) { m = { ...m, beat: now() }; await db.setSetting('maint', m); }
    return { ok: true, vers: await versions(), maint: liveMaint(m), now: now() };
  }
  async function pull(_s: Sess, p: any) {
    const { out, v } = await readKeys(p.keys || []);
    return { ok: true, data: out, vers: v, maint: liveMaint(await db.getSetting('maint')) };
  }
  /* boot: một lượt duy nhất — chỉ trả dữ liệu của khóa đã đổi so với phiên bản máy khách đang giữ */
  async function boot(_s: Sess, p: any) {
    const keys: string[] = p.keys || [], known = p.known || {}, vers = await versions();
    const want = keys.filter(k => k === 'tva_acct' || k === 'tva_users' || !(known[k] && vers[k] === known[k]));
    const { out, v } = await readKeys(want);
    return { ok: true, data: out, vers: { ...vers, ...v }, maint: liveMaint(await db.getSetting('maint')), now: now() };
  }
  async function push(s: Sess, p: any) {
    const items: any[] = p.items || [];
    const mt = liveMaint(await db.getSetting('maint'));
    if (mt && mt.by !== s.user) fail('Hệ thống đang bảo trì (' + (mt.op || '') + ') — chưa thể lưu', 'MAINT');
    const results: any[] = new Array(items.length), todo: { i: number; it: any }[] = [];
    let newToken = '';
    const allV = await db.kvVers();
    for (let i = 0; i < items.length; i++) {
      const it = items[i], key = it.key;
      if (!KEYMAP[key]) { results[i] = { key, ok: false, err: 'Khóa không hợp lệ' }; continue; }
      if (!canWrite(s, key)) { results[i] = { key, ok: false, err: 'Tài khoản không có quyền ghi', code: 'PERM' }; continue; }
      if (key === 'tva_acct' || key === 'tva_users') {
        const cur = allV[key] || 0;
        if (!it.force && it.base !== undefined && it.base !== null && cur !== it.base) { results[i] = { key, ok: false, conflict: true, ver: cur, by: '', at: 0 }; continue; }
        try {
          if (key === 'tva_acct') { const r = await saveAdmin(it.value); if (r && r.token) newToken = r.token; }
          else await saveUsers(it.value);
          todo.push({ i, it: { key, meta_only: true, force: true } });
        } catch (e: any) { results[i] = { key, ok: false, err: String(e && e.message || e) }; }
        continue;
      }
      let value = it.value;
      if (key === 'tva_data') {
        const D: any = value || {};
        value = { nhap: { orders: D.nhap?.orders || [], lines: D.nhap?.lines || [] }, xuat: { orders: D.xuat?.orders || [], lines: D.xuat?.lines || [] } };
      } else if (key === 'tva_stock') value = (value && value.rows) || [];
      todo.push({ i, it: { key, value: value === undefined ? null : value, base: it.base === undefined ? null : it.base, force: !!it.force } });
    }
    if (todo.length) {
      const rs = await db.pushItems(s.user, todo.map(t => t.it));
      rs.forEach((r: any, j: number) => { results[todo[j].i] = r; if (r.ok && r.key !== 'tva_stock') void db.log(s.user, 'ghi ' + r.key + ' v' + r.ver); });
    }
    return { ok: true, results, token: newToken || undefined };
  }
  async function maint(s: Sess, p: any) {
    if (!s.admin) fail('Chỉ admin được bật bảo trì', 'PERM');
    const raw = await db.getSetting('maint'), cur = liveMaint(raw);
    if (p.on) {
      if (cur && cur.by !== s.user) fail('Đang có bảo trì khác (' + cur.by + ': ' + cur.op + ')', 'MAINT');
      const m = { on: true, op: p.op || 'Bảo trì', by: s.user, sid: String(p.sid || ''), at: now(), beat: now() };
      await db.setSetting('maint', m); return { ok: true, maint: m };
    }
    if ((cur && cur.by === s.user) || (p.force && s.admin) || (!cur && raw)) await db.delSetting('maint');
    return { ok: true };
  }

  async function login(p: any) {
    const u = String(p.user || '').trim(), pw = String(p.pass || '');
    if (!u || !pw) fail('Nhập tên đăng nhập và mật khẩu');
    const fk = failKey(u), n = await db.failGet(fk);
    if (n >= CONFIG.MAX_FAIL) fail('Sai quá nhiều lần — thử lại sau 10 phút', 'LOCK');
    const a = (await db.accounts()).find(r => r.username === u);
    // luôn tốn thời gian băm để không lộ tài khoản có tồn tại hay không
    const chk = a ? await verifyHash(pw, a.salt, a.hash) : (await legacyHash(pw, 'x'), { ok: false, upgrade: false });
    if (!a || !chk.ok) { await db.failSet(fk, n + 1, 600); fail('Tên đăng nhập hoặc mật khẩu không đúng', 'BAD'); }
    await db.failClear(fk);
    if (chk.upgrade) { try { await db.accUpsert([{ ...a!, ...(await makeHash(pw)), updated_at: now() }]); } catch { /* giữ bản cũ */ } }
    await db.log(u, 'đăng nhập');
    return { ok: true, token: await mkToken(a!.username), user: a!.username, admin: a!.role === 'admin', perm: safeJson(a!.perm, {}), vers: await versions(), maint: liveMaint(await db.getSetting('maint')) };
  }
  async function resetPw(p: any) {
    if (!CONFIG.ALLOW_SELF_RESET) fail('Chức năng quên mật khẩu đang tắt — liên hệ admin');
    const u = String(p.user || '').trim(), pw = String(p.pass || '');
    if (!u) fail('Nhập tên đăng nhập'); if (pw.length < 6) fail('Mật khẩu cần có ít nhất 6 ký tự');
    const rk = 'r:' + failKey(u), n = await db.failGet(rk);
    if (n >= 5) fail('Đặt lại quá nhiều lần — thử lại sau 1 giờ', 'LOCK');
    await db.failSet(rk, n + 1, 3600);
    const a = (await db.accounts()).find(r => r.username === u);
    if (!a) fail('Tên đăng nhập không tồn tại');
    if (a!.role === 'admin' && !CONFIG.ALLOW_ADMIN_SELF_RESET) fail('Tài khoản admin không đặt lại bằng cách này — liên hệ người quản trị hệ thống');
    await db.accUpsert([{ ...a!, ...(await makeHash(pw)), updated_at: now() }]);
    await db.log(u, 'đặt lại mật khẩu'); await db.failClear(failKey(u));
    return { ok: true };
  }

  /* ---- kho lưu trữ ---- */
  const aid = (x: any) => String(x).replace(/[^A-Za-z0-9_]/g, '');
  async function archPut(s: Sess, p: any) {
    if (!s.admin) fail('Chỉ admin', 'PERM');
    const id = aid(p.id), meta = { ...(p.meta || {}), id };
    await db.archPut(id, meta, p.payload); await db.log(s.user, 'lưu trữ ' + id); return { ok: true };
  }
  async function archGet(_s: Sess, p: any) { const v = await db.archGet(aid(p.id)); if (v === undefined) fail('Không thấy bản lưu trữ ' + aid(p.id)); return { ok: true, payload: v }; }
  async function archDel(s: Sess, p: any) { if (!s.admin) fail('Chỉ admin', 'PERM'); await db.archDel(aid(p.id)); await db.log(s.user, 'xóa lưu trữ ' + aid(p.id)); return { ok: true }; }

  /* ---- file: Drive + R2 ---- */
  const KIND_PATH: Record<string, (c: string, p: string) => string> = {
    LENH: () => 'Lệnh', BACKUP: () => 'Sao lưu',
    PHIEU_NHAP: (c) => 'Phiếu/Phiếu nhập/' + cleanName(c), PHIEU_XUAT: (c) => 'Phiếu/Phiếu xuất/' + cleanName(c),
    XNT: (c, p) => 'XNT/' + cleanName(c) + (p ? '/' + cleanName(p) : ''), BILLING: (c, p) => 'Billing/' + cleanName(c) + (p ? '/' + cleanName(p) : ''),
  };
  const r2Key = (kind: string, cust: string, period: string, name: string) => {
    const f = KIND_PATH[kind]; if (!f) fail('Loại thư mục không hợp lệ');
    return 'files/' + f(cust || '', period || '') + '/' + cleanName(name);
  };
  async function upload(s: Sess, p: any) {
    if (p.kind === 'BACKUP' && !s.admin) fail('Chỉ admin được lưu sao lưu', 'PERM');
    if (!p.b64 || String(p.b64).length > CONFIG.MAX_UPLOAD_B64) fail('File rỗng hoặc quá lớn');
    if (!deps.gw && !deps.r2) fail('Chưa cấu hình Drive (GATEWAY_URL) hoặc R2');
    const name = cleanName(p.name), cust = String(p.cust || ''), period = String(p.period || '');
    const key = r2Key(p.kind, cust, period, name), bytes = b64dec(String(p.b64)), mime = p.mime || 'application/octet-stream';
    const [d, r] = await Promise.allSettled([
      deps.gw ? deps.gw.call({ action: 'upload', kind: p.kind, cust, period, name, mime, b64: p.b64 }) : Promise.reject(new Error('Chưa cấu hình Drive')),
      deps.r2 ? deps.r2.put(key, bytes, mime) : Promise.reject(new Error('Chưa cấu hình R2')),
    ]);
    const drive = d.status === 'fulfilled' ? d.value : null, r2ok = r.status === 'fulfilled';
    if (!drive && !r2ok) fail('Không lưu được lên Drive lẫn R2 — Drive: ' + (d as any).reason?.message + ' · R2: ' + (r as any).reason?.message);
    await db.fileUpsert({
      kind: p.kind, cust, period, name, mime, size: bytes.length,
      drive_id: drive ? drive.id : null, drive_url: drive ? drive.url : null, folder_url: drive ? drive.folderUrl : null, drive_at: drive ? new Date().toISOString() : null,
      r2_key: key, r2_at: r2ok ? new Date().toISOString() : null,
    });
    const warn = !drive ? 'Chưa lưu được lên Drive (đã lưu R2) — sẽ tự bù khi bấm Đồng bộ' : (deps.r2 && !r2ok) ? 'Đã lưu Drive nhưng chưa lưu được R2 — sẽ tự bù khi bấm Đồng bộ' : undefined;
    return { ok: true, id: drive ? drive.id : '', url: drive ? drive.url : '', folderUrl: drive ? drive.folderUrl : '', r2: r2ok, warn };
  }
  async function folder(_s: Sess, p: any) {
    if (!deps.gw) fail('Chưa cấu hình Drive (GATEWAY_URL)');
    const j = await deps.gw!.call({ action: 'folder', kind: p.kind, cust: p.cust || '', period: p.period || '' });
    return { ok: true, url: j.url, id: j.id };
  }
  /** Đối chiếu 2 chiều Drive ⇄ R2: file nào thiếu bên nào thì chép sang bên đó. Gọi lặp đến khi remaining = 0. */
  async function filesSync(s: Sess) {
    if (!s.admin) fail('Chỉ admin', 'PERM');
    if (!deps.gw || !deps.r2) fail('Cần cấu hình cả Drive (GATEWAY_URL) và R2 để đồng bộ');
    const rows = await db.filePending(CONFIG.SYNC_BATCH), done: string[] = [], errs: string[] = [];
    for (const f of rows) {
      try {
        if (f.drive_id && !f.r2_at) {                       // có ở Drive, thiếu ở R2
          const g = await deps.gw!.call({ action: 'get', id: f.drive_id });
          await deps.r2!.put(f.r2_key, b64dec(g.b64), g.mime || f.mime || 'application/octet-stream');
          await db.fileUpsert({ ...strip(f), r2_at: new Date().toISOString() });
        } else if (f.r2_at && !f.drive_id) {                // có ở R2, thiếu ở Drive
          const bytes = await deps.r2!.get(f.r2_key);
          const j = await deps.gw!.call({ action: 'upload', kind: f.kind, cust: f.cust, period: f.period, name: f.name, mime: f.mime, b64: b64enc(bytes) });
          await db.fileUpsert({ ...strip(f), drive_id: j.id, drive_url: j.url, folder_url: j.folderUrl, drive_at: new Date().toISOString() });
        } else { errs.push(f.name + ': thiếu cả hai bên'); continue; }
        done.push(f.name);
      } catch (e: any) { errs.push(f.name + ': ' + (e && e.message || e)); }
    }
    const c = await db.fileCount();
    return { ok: true, done, errs, remaining: Math.max(c.noDrive, c.noR2), total: c.total };
  }
  const strip = (f: any) => { const { id, ...rest } = f; void id; return rest; };

  /* ---- sao lưu ---- */
  async function snapshot() {
    const keys = Object.keys(KEYMAP).filter(k => k !== 'tva_acct' && k !== 'tva_users');
    const rows = await db.kvGet(keys), accs = await db.accounts();
    return {
      app: 'tva', at: new Date(now()).toISOString(),
      kv: Object.fromEntries(keys.filter(k => rows[k]).map(k => [k, { value: rows[k].value, ver: rows[k].ver }])),
      accounts: accs, archives: await db.archList(),
    };
  }
  async function backupNow(who: string) {
    const snap = await snapshot(), text = JSON.stringify(snap), bytes = enc.encode(text);
    const d = new Date(now() + 7 * 3600000), stamp = d.toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const name = `tva-sao-luu-${stamp}.json`, out: any = { ok: true, name, size: bytes.length, r2: false, drive: false };
    if (deps.r2) { try { await deps.r2.put('backup/' + name, bytes, 'application/json'); out.r2 = true;
      const all = (await deps.r2.list('backup/')).sort((a, b) => (a.key < b.key ? 1 : -1));
      for (const o of all.slice(CONFIG.BACKUP_KEEP)) await deps.r2.del(o.key); } catch (e: any) { out.r2err = String(e.message || e); } }
    if (deps.gw) { try { const j = await deps.gw.call({ action: 'upload', kind: 'BACKUP', name, mime: 'application/json', b64: b64enc(bytes) }); out.drive = true; out.url = j.url; } catch (e: any) { out.driveErr = String(e.message || e); } }
    if (!out.r2 && !out.drive) fail('Sao lưu thất bại — R2: ' + (out.r2err || 'chưa cấu hình') + ' · Drive: ' + (out.driveErr || 'chưa cấu hình'));
    await db.log(who, 'sao lưu dữ liệu ' + name);
    return out;
  }
  async function exportSheet(s: Sess) {
    if (!s.admin) fail('Chỉ admin', 'PERM');
    if (!deps.gw) fail('Chưa cấu hình GATEWAY_URL (Apps Script) nên chưa xuất được Google Sheet');
    const keys = Object.keys(KEYMAP).filter(k => k !== 'tva_acct' && k !== 'tva_users');
    const rows = await db.kvGet(keys), data: any = {}, ver: any = {};
    for (const k of keys) if (rows[k]) { data[k] = k === 'tva_stock' ? { asOf: rows[k].at, rows: rows[k].value || [] } : rows[k].value; ver[k] = rows[k].ver; }
    const accs = (await db.accounts()).map(a => ({ id: a.id, user: a.username, role: a.role, perm: JSON.stringify(a.perm || {}), updated: a.updated_at }));
    /* Tách riêng theo khách hàng: mỗi khách 3 tab  <MÃ>_NHAP, <MÃ>_XUAT, <MÃ>_TON (giao dịch tồn) — lấy từ bảng records */
    const byCust: any = {}; let off = 0, nrec = 0;
    for (;;) {
      const pg = await db.recordsPage(off, 1000); if (!pg.length) break;
      for (const r of pg) { const c = String(r.cust_code || r.cust || 'KHAC'); (byCust[c] = byCust[c] || { nhap: [], xuat: [], tx: [] })[r.kind]?.push([
        r.src === 'live' ? '' : 'lưu trữ', r.order_date || '', r.order_no || '', r.status || '', r.opening ? 'tồn đầu' : '', r.code || '', r.name || '', r.unit || '', r.serial || '', r.batch || '', r.exp || '', r.loc || '', r.plid || '',
        r.qty ?? '', r.weight ?? '', r.cbm ?? '', r.pallet ?? '', r.note || '', r.driver || '', r.plate || '', r.receiver || '', r.tx_type || '', r.tx_to || '', r.cont_type || '', r.cont_no ?? '', r.cont_cbm ?? '', r.tier_amt ?? '']); nrec++; }
      if (pg.length < 1000) break; off += 1000; if (off > 400000) break;
    }
    const j = await deps.gw!.call({ action: 'exportSheet', data, ver, accounts: accs, byCust, by: s.user, at: now() });
    await db.log(s.user, 'xuất dữ liệu ra Google Sheet');
    return { ok: true, url: j.url, tabs: j.tabs, records: nrec, at: now() };
  }
  async function status(s: Sess) {
    if (!s.admin) fail('Chỉ admin', 'PERM');
    const fc = await db.fileCount();
    return { ok: true, drive: !!deps.gw, r2: !!deps.r2, files: deps.r2 ? fc : { ...fc, noR2: 0 }, now: now() };
  }

  /* ---- thiết lập / di chuyển dữ liệu từ hệ cũ (cần SETUP_SECRET) ---- */
  function needSetup(p: any) {
    const sec = deps.env('SETUP_SECRET');
    if (!sec || sec.length < 12) fail('Chưa đặt SETUP_SECRET (tối thiểu 12 ký tự) trong Secrets của Edge Function');
    if (!tEq(String(p.secret || ''), sec as string)) fail('Sai SETUP_SECRET', 'AUTH');
  }
  async function setup(p: any) {
    needSetup(p);
    if (!(await db.getSetting('secret'))) { await db.setSetting('secret', rnd(32)); secretCache = null; }
    const accs = await db.accounts();
    if (!accs.some(a => a.role === 'admin')) {
      const u = String(p.user || 'admin').trim(), pw = String(p.pass || '');
      if (pw.length < 6) fail('Cần mật khẩu admin từ 6 ký tự (tham số pass)');
      await db.accUpsert([{ id: 'admin', username: u, role: 'admin', ...(await makeHash(pw)), perm: {}, updated_at: now() }]);
    }
    return { ok: true, admin: (await db.accounts()).filter(a => a.role === 'admin').map(a => a.username) };
  }
  async function importAll(p: any) {
    needSetup(p);
    if (!(await db.getSetting('secret'))) { await db.setSetting('secret', rnd(32)); secretCache = null; }
    const kv = Object.entries(p.kv || {}).filter(([k]) => KEYMAP[k] && k !== 'tva_acct' && k !== 'tva_users').map(([key, x]: any) => {
      let v = x.value;
      if (key === 'tva_stock') v = (v && v.rows) || [];
      return { key, value: v === undefined ? null : v, ver: x.ver || 1 };
    });
    for (let i = 0; i < kv.length; i += 3) await db.kvImport(kv.slice(i, i + 3));
    // phiên bản cho khóa tài khoản (client so sánh) — chỉ lưu số phiên bản
    for (const k of ['tva_acct', 'tva_users']) if (p.kv && p.kv[k]) await db.kvImport([{ key: k, value: null, ver: p.kv[k].ver || 1 }]);
    let na = 0;
    if (Array.isArray(p.accounts) && p.accounts.length) {
      const rows: Acct[] = p.accounts.map((a: any) => ({ id: String(a.id), username: String(a.user), role: a.role === 'admin' ? 'admin' : 'user', salt: String(a.salt), hash: String(a.hash), perm: safeJson(a.perm, {}), updated_at: +a.updated || now() }));
      await db.accUpsert(rows); na = rows.length;
    }
    let nr = 0;
    for (const a of p.archives || []) { await db.archPut(aid(a.id), { ...(a.meta || {}), id: aid(a.id) }, a.payload); nr++; }
    return { ok: true, keys: kv.length, accounts: na, archives: nr };
  }

  /* ---- router ---- */
  async function handle(p: any): Promise<any> {
    try {
      const a = p.action;
      if (a === 'health') { const ok = !!(await db.getSetting('secret')) && (await db.accounts()).length > 0; return { ok: true, t: now(), ready: ok, backend: 'supabase' }; }
      if (a === 'login') return await login(p);
      if (a === 'resetPw') return await resetPw(p);
      if (a === 'setup') return await setup(p);
      if (a === 'import') return await importAll(p);
      if (a === 'backupNow' && p.secret) { needSetup(p); return await backupNow('hẹn giờ'); }
      const s = await auth(p.token);
      switch (a) {
        case 'ping': return await ping(s, p);
        case 'pull': return await pull(s, p);
        case 'boot': return await boot(s, p);
        case 'push': return await push(s, p);
        case 'maint': return await maint(s, p);
        case 'upload': return await upload(s, p);
        case 'folder': return await folder(s, p);
        case 'archPut': return await archPut(s, p);
        case 'archList': return { ok: true, list: await db.archList() };
        case 'archGet': return await archGet(s, p);
        case 'archDel': return await archDel(s, p);
        case 'filesSync': return await filesSync(s);
        case 'backupNow': if (!s.admin) fail('Chỉ admin', 'PERM'); return await backupNow(s.user);
        case 'exportSheet': return await exportSheet(s);
        case 'status': return await status(s);
        case 'logout': return { ok: true };
        default: return { ok: false, err: 'Hành động không hợp lệ: ' + a };
      }
    } catch (err: any) {
      return { ok: false, err: String(err && err.message || err), code: (err && err.code) || '' };
    }
  }
  return { handle };
}

/* ------------------------------ HTTP (Deno) ------------------------------ */
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, authorization, apikey, x-client-info', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Max-Age': '86400' };

export function buildFromEnv(env: (k: string) => string | undefined): ReturnType<typeof createApp> {
  const url = env('SUPABASE_URL'), key = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new Error('Thiếu SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
  const r2 = env('R2_ACCOUNT_ID') && env('R2_ACCESS_KEY_ID') && env('R2_SECRET_ACCESS_KEY') && env('R2_BUCKET')
    ? new R2({ account: env('R2_ACCOUNT_ID')!, keyId: env('R2_ACCESS_KEY_ID')!, secret: env('R2_SECRET_ACCESS_KEY')!, bucket: env('R2_BUCKET')! }) : null;
  const gw = env('GATEWAY_URL') && env('GATEWAY_SECRET') ? new Gateway(env('GATEWAY_URL')!, env('GATEWAY_SECRET')!) : null;
  return createApp({ db: new RestDb(url.replace(/\/$/, ''), key), env, r2, gw });
}

export async function serve(req: Request, app: ReturnType<typeof createApp>): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  let p: any = {};
  try {
    if (req.method === 'POST') p = JSON.parse(await req.text());
    else { const u = new URL(req.url); p = Object.fromEntries(u.searchParams.entries()); }
  } catch { return new Response(JSON.stringify({ ok: false, err: 'Dữ liệu gửi lên không hợp lệ' }), { headers: { ...CORS, 'Content-Type': 'application/json' } }); }
  const out = await app.handle(p || {});
  const body = JSON.stringify(out), H: Record<string, string> = { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  /* nén gzip khi trình duyệt hỗ trợ và dữ liệu lớn (JSON nén còn ~6%) */
  if (body.length > 2048 && /\bgzip\b/i.test(req.headers.get('accept-encoding') || '') && typeof CompressionStream !== 'undefined') {
    try {
      const gz = new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'));
      return new Response(gz, { headers: { ...H, 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding' } });
    } catch { /* gửi không nén */ }
  }
  return new Response(body, { headers: H });
}

if (typeof Deno !== 'undefined' && Deno.serve && Deno.env && !(globalThis as any).__TVA_TEST__) {
  let app: ReturnType<typeof createApp> | null = null;
  Deno.serve(async (req: Request) => {
    try { app = app || buildFromEnv((k: string) => Deno.env.get(k)); } catch (e: any) {
      return new Response(JSON.stringify({ ok: false, err: String(e.message || e) }), { headers: { ...CORS, 'Content-Type': 'application/json' } });
    }
    return await serve(req, app);
  });
}
