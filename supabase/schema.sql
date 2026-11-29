-- ============================================================================
--  TVA System — Supabase schema  (chạy 1 lần trong  SQL Editor  của project)
--  Mọi bảng đều BẬT RLS và KHÔNG có policy nào → trình duyệt (anon key) không đọc/ghi trực tiếp được.
--  Chỉ Edge Function "api" (dùng service_role) truy cập dữ liệu, sau khi kiểm tra đăng nhập + phân quyền.
-- ============================================================================

-- 1) Dữ liệu hệ thống dạng khóa → JSON (giống cấu trúc cũ: tva_ncc, tva_prod, tva_data ...)
create table if not exists public.kv (
  key         text primary key,
  value       jsonb,
  ver         bigint      not null default 0,
  updated_by  text        not null default '',
  updated_at  timestamptz not null default now()
);

-- 2) Tài khoản đăng nhập (mật khẩu chỉ lưu dạng băm)
create table if not exists public.accounts (
  id          text primary key,
  username    text   not null,
  role        text   not null default 'user' check (role in ('admin','user')),
  salt        text   not null default '',
  hash        text   not null default '',
  perm        jsonb  not null default '{}'::jsonb,
  updated_at  bigint not null default (extract(epoch from now()) * 1000)::bigint
);
create unique index if not exists accounts_username_uq on public.accounts (lower(username));

-- 3) Cài đặt nội bộ: secret ký token, trạng thái bảo trì ...
create table if not exists public.settings (
  key   text primary key,
  value jsonb
);

-- 4) Nhật ký thao tác
create table if not exists public.logs (
  id       bigserial primary key,
  at       timestamptz not null default now(),
  username text,
  act      text
);

-- 5) Chống dò mật khẩu (khóa 10 phút theo tên đăng nhập)
create table if not exists public.login_fail (
  k   text primary key,
  n   int         not null default 0,
  exp timestamptz not null
);

-- 6) Kho lưu trữ dữ liệu nhập/xuất cũ đã tách
create table if not exists public.archives (
  id         text primary key,
  meta       jsonb,
  payload    jsonb,
  created_at timestamptz not null default now()
);

-- 7) Danh mục file phiếu / XNT / billing: lưu song song Google Drive + Cloudflare R2
create table if not exists public.files (
  id         bigserial primary key,
  kind       text not null,
  cust       text not null default '',
  period     text not null default '',
  name       text not null,
  mime       text,
  size       bigint,
  drive_id   text,
  drive_url  text,
  folder_url text,
  drive_at   timestamptz,
  r2_key     text,
  r2_at      timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, cust, period, name)
);
create index if not exists files_pending_idx on public.files ((drive_id is null), (r2_at is null));

-- 8) Bật RLS, thu hồi quyền của anon/authenticated
alter table public.kv         enable row level security;
alter table public.accounts   enable row level security;
alter table public.settings   enable row level security;
alter table public.logs       enable row level security;
alter table public.login_fail enable row level security;
alter table public.archives   enable row level security;
alter table public.files      enable row level security;
revoke all on public.kv, public.accounts, public.settings, public.logs, public.login_fail, public.archives, public.files from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

-- 9) Ghi nhiều khóa trong 1 giao dịch, có kiểm tra xung đột phiên bản (giống push_ của Code.gs)
--    p_items: [{ key, value, base, force, meta_only }]   → trả về [{ key, ok, ver | conflict,... }]
create or replace function public.push_items(p_who text, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  it    jsonb;
  k     text;
  cur   bigint;
  byw   text;
  atms  bigint;
  res   jsonb := '[]'::jsonb;
  force boolean;
  meta  boolean;
begin
  perform pg_advisory_xact_lock(hashtext('tva_push'));
  for it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    k     := it->>'key';
    force := coalesce((it->>'force')::boolean, false);
    meta  := coalesce((it->>'meta_only')::boolean, false);
    select ver, updated_by, (extract(epoch from updated_at) * 1000)::bigint
      into cur, byw, atms from kv where key = k;
    cur := coalesce(cur, 0);
    if not force and k <> 'tva_stock' and jsonb_typeof(it->'base') = 'number' and cur <> (it->>'base')::bigint then
      res := res || jsonb_build_array(jsonb_build_object('key', k, 'ok', false, 'conflict', true, 'ver', cur, 'by', coalesce(byw, ''), 'at', coalesce(atms, 0)));
      continue;
    end if;
    insert into kv(key, value, ver, updated_by, updated_at)
      values (k, case when meta then null else it->'value' end, cur + 1, coalesce(p_who, ''), now())
    on conflict (key) do update
      set value = case when meta then kv.value else excluded.value end,
          ver = cur + 1, updated_by = excluded.updated_by, updated_at = now();
    res := res || jsonb_build_array(jsonb_build_object('key', k, 'ok', true, 'ver', cur + 1));
  end loop;
  return res;
end $$;
revoke all on function public.push_items(text, jsonb) from public, anon, authenticated;
grant execute on function public.push_items(text, jsonb) to service_role;

-- ============================================================================
--  10) BẢNG TỔNG HỢP  public.records  — MỌI dòng nhập / xuất / giao dịch tồn của MỌI khách hàng
--      nằm chung 1 bảng (kể cả dữ liệu đã tách lưu trữ) để tra cứu bằng SQL Editor / Table Editor.
--      Bảng này TỰ ĐỒNG BỘ bằng trigger từ  kv (tva_data, tva_tx, tva_ncc)  và  archives  — KHÔNG sửa tay
--      (sửa trong hệ thống; dữ liệu gốc vẫn là kv/archives). Excel / Google Sheet chỉ tách riêng khi sao lưu.
--      src = 'live' (đang dùng) hoặc mã bản lưu trữ (vd. arseed2).   kind = nhap | xuat | tx.
-- ============================================================================
create table if not exists public.records (
  id         bigserial primary key,
  src        text not null,
  kind       text not null check (kind in ('nhap','xuat','tx')),
  cust_code  text,
  cust       text,
  order_id   text,
  order_no   text,
  order_date date,
  order_time text,
  status     text,
  opening    boolean not null default false,
  line_no    int,
  code       text,
  name       text,
  unit       text,
  serial     text,
  batch      text,
  exp        text,
  loc        text,
  plid       text,
  qty        numeric,
  good       numeric,
  bod        numeric,
  weight     numeric,
  cbm        numeric,
  pallet     numeric,
  note       text,
  doc_date   date,
  driver     text,
  plate      text,
  receiver   text,
  tx_type    text,
  tx_to      text,
  cont_type  text,     -- loại cont/xe của lệnh: th | sach | bao | kh (cont khác) | xt
  cont_no    numeric,  -- số cont
  cont_cbm   numeric,  -- CBM cả cont (nhập tay, có thể trống) — chỉ ghi ở DÒNG ĐẦU của lệnh nên SUM() không bị nhân đôi
  order_ton  numeric,  -- tổng tấn của lệnh nhập (Σ weight/1000, lặp ở mọi dòng của lệnh)
  tier       jsonb,    -- bậc giá riêng của lệnh nhập: {"steps":[{"q":5,"p":100000},…],"rest":80000}
  tier_amt   numeric,  -- tiền theo bậc giá (tham khảo) — chỉ ghi ở DÒNG ĐẦU của lệnh
  raw        jsonb,
  updated_at timestamptz not null default now()
);
-- hệ thống đã có bảng records từ phiên bản trước → thêm cột mới (chạy lại an toàn)
alter table public.records add column if not exists cont_type text;
alter table public.records add column if not exists cont_no   numeric;
alter table public.records add column if not exists cont_cbm  numeric;
alter table public.records add column if not exists order_ton numeric;
alter table public.records add column if not exists tier      jsonb;
alter table public.records add column if not exists tier_amt  numeric;
create index if not exists records_src_idx   on public.records (src);
create index if not exists records_cust_idx  on public.records (cust_code, kind, order_date);
create index if not exists records_code_idx  on public.records (lower(code));
create index if not exists records_order_idx on public.records (order_no);
create index if not exists records_date_idx  on public.records (order_date);
alter table public.records enable row level security;
revoke all on public.records from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

create or replace function public.tva_num(t text) returns numeric
language sql immutable as $$ select case when t ~ '^\s*-?[0-9]+([.][0-9]+)?\s*$' then btrim(t)::numeric end $$;

-- Tiền theo bậc giá: các bậc lần lượt (q tấn × p đồng), phần còn lại × rest
create or replace function public.tva_tier_amt(tot numeric, tier jsonb) returns numeric
language plpgsql immutable as $$
declare rem numeric := greatest(coalesce(tot, 0), 0); amt numeric := 0; st jsonb; take numeric; q numeric; p numeric;
begin
  if tier is null then return null; end if;
  for st in select * from jsonb_array_elements(coalesce(tier->'steps', '[]'::jsonb)) loop
    q := tva_num(st->>'q'); p := coalesce(tva_num(st->>'p'), 0);
    continue when q is null or q <= 0 or rem <= 0;
    take := least(rem, q); amt := amt + take * p; rem := rem - take;
  end loop;
  if rem > 0 then amt := amt + rem * coalesce(tva_num(tier->>'rest'), 0); end if;
  return amt;
end $$;

create or replace function public.tva_date(t text) returns date
language plpgsql immutable as $$
begin
  if t ~ '^\d{1,2}/\d{1,2}/\d{4}$' then
    return make_date(split_part(t,'/',3)::int, split_part(t,'/',2)::int, split_part(t,'/',1)::int);
  end if;
  return null;
exception when others then return null;
end $$;

-- Nạp lại toàn bộ các dòng của 1 nguồn (live hoặc 1 bản lưu trữ)
create or replace function public.records_load(p_src text, p_data jsonb, p_tx jsonb, p_ncc jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from records where src = p_src;

  insert into records (src, kind, cust_code, cust, order_id, order_no, order_date, order_time, status, opening, line_no,
                       code, name, unit, serial, batch, exp, loc, plid, qty, good, bod, weight, cbm, pallet, note,
                       doc_date, driver, plate, receiver, cont_type, cont_no, cont_cbm, tier, raw)
  with k(kind) as (values ('nhap'), ('xuat')),
  o as (
    select k.kind, x as o
    from k, jsonb_array_elements(case when jsonb_typeof(p_data->k.kind->'orders') = 'array' then p_data->k.kind->'orders' else '[]'::jsonb end) x
  ),
  l as (
    select k.kind, y as l, t.ord
    from k, jsonb_array_elements(case when jsonb_typeof(p_data->k.kind->'lines') = 'array' then p_data->k.kind->'lines' else '[]'::jsonb end) with ordinality t(y, ord)
  ),
  c as (
    select x->>'name' as name, x->>'code' as code
    from jsonb_array_elements(case when jsonb_typeof(p_ncc) = 'array' then p_ncc else '[]'::jsonb end) x
  )
  select p_src, o.kind,
         (select c.code from c where c.name = coalesce(nullif(o.o->>'group',''), o.o->>'customer') limit 1),
         coalesce(nullif(o.o->>'group',''), o.o->>'customer'),
         o.o->>'id', o.o->>'orderNo', tva_date(o.o->>'date'), o.o->>'time', o.o->>'status',
         coalesce((o.o->>'opening')::boolean, false), l.ord::int,
         l.l->>'code', l.l->>'name', l.l->>'unit', l.l->>'serial', l.l->>'batch', l.l->>'exp', l.l->>'loc', l.l->>'plid',
         tva_num(l.l->>'qty'), tva_num(l.l->>'good'), tva_num(l.l->>'bod'),
         tva_num(l.l->>'weight'), tva_num(l.l->>'cbm'), tva_num(l.l->>'pallet'), l.l->>'note',
         tva_date(o.o->>'docDate'), o.o->>'driver', o.o->>'plate', o.o->>'receiver',
         nullif(o.o->>'contType',''), tva_num(o.o->>'contNo'),
         case when o.kind = 'nhap' and row_number() over (partition by o.kind, o.o->>'id' order by l.ord) = 1 then tva_num(o.o->>'contCbm') end,
         case when jsonb_typeof(o.o->'tier') = 'object' then o.o->'tier' end,
         case when l.l is null then o.o else l.l end
  from o left join l on l.kind = o.kind and l.l->>'oid' = o.o->>'id';

  -- tổng tấn của lệnh nhập; CBM cả cont + tiền bậc giá chỉ ghi ở dòng đầu của lệnh
  update records r set order_ton = x.t
    from (select order_id, sum(coalesce(weight, 0)) / 1000 as t from records where src = p_src and kind = 'nhap' group by order_id) x
   where r.src = p_src and r.kind = 'nhap' and r.order_id = x.order_id;
  update records r set tier_amt = tva_tier_amt(r.order_ton, r.tier)
   where r.src = p_src and r.kind = 'nhap' and r.tier is not null
     and r.id in (select min(id) from records where src = p_src and kind = 'nhap' group by order_id);

  insert into records (src, kind, cust_code, cust, order_date, order_time, line_no, code, name, unit, serial, batch, exp,
                       loc, plid, qty, note, tx_type, tx_to, raw)
  select p_src, 'tx',
         (select x->>'code' from jsonb_array_elements(case when jsonb_typeof(p_ncc) = 'array' then p_ncc else '[]'::jsonb end) x where x->>'name' = t.x->>'grp' limit 1),
         t.x->>'grp', tva_date(t.x->>'date'), t.x->>'time', t.ord::int,
         t.x->>'code', t.x->>'name', t.x->>'unit', t.x->>'serial', t.x->>'batch', t.x->>'exp',
         t.x->>'from', t.x->>'plid', tva_num(t.x->>'qty'), t.x->>'note', t.x->>'type', t.x->>'to', t.x
  from jsonb_array_elements(case when jsonb_typeof(p_tx) = 'array' then p_tx else '[]'::jsonb end) with ordinality t(x, ord);
end $$;
revoke all on function public.records_load(text, jsonb, jsonb, jsonb) from public, anon, authenticated;

-- Dữ liệu đang dùng (live) thay đổi → nạp lại các dòng 'live'
create or replace function public.trg_kv_records() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.key in ('tva_data', 'tva_tx', 'tva_ncc') then
    perform records_load('live',
      (select value from kv where key = 'tva_data'),
      (select value from kv where key = 'tva_tx'),
      (select value from kv where key = 'tva_ncc'));
  end if;
  return new;
end $$;
drop trigger if exists kv_records on public.kv;
create trigger kv_records after insert or update on public.kv
  for each row when (new.key in ('tva_data', 'tva_tx', 'tva_ncc')) execute function public.trg_kv_records();

-- Kho lưu trữ thay đổi → nạp lại các dòng của bản lưu trữ đó
create or replace function public.trg_arch_records() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    delete from records where src = old.id; return old;
  end if;
  perform records_load(new.id,
    jsonb_build_object('nhap', new.payload->'orders'->'nhap', 'xuat', new.payload->'orders'->'xuat'),
    new.payload->'tx',
    (select value from kv where key = 'tva_ncc'));
  return new;
end $$;
drop trigger if exists archives_records on public.archives;
create trigger archives_records after insert or update or delete on public.archives
  for each row execute function public.trg_arch_records();

-- Nạp lại TOÀN BỘ (dùng 1 lần sau khi cập nhật schema trên hệ thống đã có dữ liệu):  select public.records_rebuild();
create or replace function public.records_rebuild() returns bigint
language plpgsql security definer set search_path = public as $$
declare a record;
begin
  perform records_load('live', (select value from kv where key = 'tva_data'), (select value from kv where key = 'tva_tx'), (select value from kv where key = 'tva_ncc'));
  for a in select id, payload from archives loop
    perform records_load(a.id, jsonb_build_object('nhap', a.payload->'orders'->'nhap', 'xuat', a.payload->'orders'->'xuat'), a.payload->'tx', (select value from kv where key = 'tva_ncc'));
  end loop;
  return (select count(*) from records);
end $$;
revoke all on function public.records_rebuild() from public, anon, authenticated;
grant execute on function public.records_rebuild() to service_role;

-- Cho phép lệnh nạp bản lưu trữ lớn chạy đủ lâu (bỏ qua nếu Supabase không cho đổi)
do $$ begin
  begin alter role service_role set statement_timeout = '180s'; exception when others then null; end;
  begin alter role postgres set statement_timeout = '180s'; exception when others then null; end;
end $$;
