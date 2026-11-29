/**
 * ============================================================================
 *  TVA System — Gateway.gs  (Google Apps Script · Web App)         [thay cho Code.gs cũ]
 *
 *  Vai trò MỚI: chỉ là "cầu nối Google" cho Supabase. Dữ liệu chính nằm ở Supabase.
 *   • upload / folder / get : lưu & đọc file phiếu, XNT, billing, sao lưu trên Google Drive
 *   • exportSheet           : admin bấm "Sao lưu vào Google Sheet" → ghi toàn bộ dữ liệu ra Sheet (cùng bố cục cũ)
 *   • migrateToSupabase()   : chạy 1 LẦN trong trình soạn thảo để chuyển dữ liệu Google Sheet cũ sang Supabase
 *
 *  CÁCH DÙNG (xem HUONG_DAN_SUPABASE.md):
 *   1. Dán file này thay toàn bộ Code.gs cũ. Giữ NGUYÊN CONFIG.SHEET_IDS / ROOT_FOLDER_ID đang dùng.
 *   2. Chạy hàm  setupGateway  → log ra GATEWAY_SECRET (dán vào Secrets của Supabase).
 *   3. Triển khai → Ứng dụng web → Thực thi bằng: Tôi · Truy cập: Bất kỳ ai → copy URL /exec (= GATEWAY_URL).
 *   4. (Chỉ khi có dữ liệu cũ) điền SUPABASE_API_URL + SETUP_SECRET trong CONFIG rồi chạy  migrateToSupabase.
 *
 *  BẢO MẬT: URL công khai nhưng MỌI yêu cầu đều phải kèm gsecret đúng (lưu trong Script Properties,
 *  chỉ Edge Function của Supabase biết). Không có gsecret → từ chối.
 * ============================================================================
 */
const CONFIG = {
  /* GIỮ NGUYÊN các ID đang dùng ở bản cũ (mỗi "Bảng" là 1 Google Sheet; có thể điền cùng 1 ID cho cả 5) */
  SHEET_IDS: { B1: '', B2: '', B3: '', B4: '', B5: '', ARCHIVE: '' },
  ROOT_FOLDER_ID: '',
  FOLDER_IDS: { LENH: '', PHIEU: '', XNT: '', BILLING: '', BACKUP: '' },
  LENH_KEEP_DAYS: 15,          // tự xóa file trong thư mục Lệnh sau N ngày
  BACKUP_KEEP: 40,             // giữ tối đa N file sao lưu mới nhất trong thư mục "Sao lưu"
  /* chỉ dùng khi chạy migrateToSupabase(): */
  SUPABASE_API_URL: '',        // vd https://abcdxyz.supabase.co/functions/v1/api
  SETUP_SECRET: ''             // trùng với secret SETUP_SECRET đã đặt bên Supabase (xóa đi sau khi chuyển xong)
};

/* ---- khóa dữ liệu ↔ bảng ---- */
const KEYMAP = {
  tva_bcfg: 'B1', tva_otcfg: 'B1', tva_wh: 'B1', tva_tpl: 'B1', tva_emp: 'B1', tva_acct: 'B1', tva_users: 'B1',
  tva_ncc: 'B2', tva_cust: 'B2', tva_prod: 'B2', tva_loc: 'B2', tva_locdef: 'B2', tva_locbad: 'B2', tva_quote: 'B2', tva_billin: 'B2',
  tva_att: 'B3', tva_turn: 'B3', tva_elec: 'B3', tva_plan: 'B3',
  tva_data: 'B4', tva_tx: 'B4', tva_imports: 'B4',
  tva_stock: 'B5'
};
const TABNAME = {
  tva_bcfg: 'HT_CongTy', tva_otcfg: 'HT_TangCa', tva_wh: 'HT_Kho', tva_tpl: 'HT_FormMau', tva_emp: 'NhanSu',
  tva_ncc: 'KhachHang', tva_cust: 'KH_CaiDat', tva_prod: 'SanPham', tva_loc: 'ViTri', tva_locdef: 'ViTri_MacDinh', tva_locbad: 'ViTri_HangLoi',
  tva_quote: 'BieuPhi_BaoGia', tva_billin: 'Billing_NhapTay',
  tva_att: 'ChamCong', tva_turn: 'DaoChuyenHang', tva_elec: 'SoDien', tva_plan: 'KeHoach',
  tva_tx: 'GiaoDichKhac', tva_imports: 'LichSuNhapTon', tva_stock: 'TonKhoHienTai'
};
const DATA_TABS = { nhap: ['LenhNhap', 'ChiTietNhap'], xuat: ['LenhXuat', 'ChiTietXuat'] };
const ACCT_TAB = 'TaiKhoan', LOG_TAB = 'NhatKy', ARCH_INDEX = 'LuuTru_DanhMuc';
/* quyền ghi của tài khoản người dùng (admin ghi được tất cả; tva_acct / tva_users chỉ admin) */
const NEED_EDIT = {
  B1: ['Thiết lập mục khác'],
  B2: ['Thiết lập khách hàng', 'Thiết lập sản phẩm', 'Thiết lập vị trí', 'Thiết lập billing', 'Thiết lập nhập kho', 'Thiết lập xuất kho'],
  B3: ['Bảng công', 'Thiết lập mục khác'],
  B4: ['Nhập kho', 'Xuất kho', 'Giao dịch khác', 'Thiết lập nhập kho', 'Thiết lập xuất kho'],
  B5: ['Nhập kho', 'Xuất kho', 'Giao dịch khác', 'Tồn kho']
};
/* quyền ghi bổ sung theo từng khóa (ngoài NEED_EDIT của bảng): vd nhân viên Nhập kho được "Thêm mã mới" vào danh mục sản phẩm */
const KEY_EXTRA = {
  tva_prod: ['Nhập kho', 'Xuất kho'],
  tva_loc: ['Nhập kho', 'Xuất kho', 'Giao dịch khác'],
  tva_billin: ['Billing'], tva_quote: ['Billing'], tva_cust: ['Billing'], tva_elec: ['Billing'],
  tva_plan: ['Kế hoạch', 'Duyệt tăng ca']
};
const CHUNK = 40000;       // 1 ô Google Sheet tối đa 50.000 ký tự

/* ============================== ROUTER ============================== */
function doGet(e) { return json_({ ok: false, err: 'Chỉ nhận POST' }); }
function doPost(e) {
  var p;
  try { p = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, err: 'Dữ liệu gửi lên không hợp lệ' }); }
  try {
    var want = PropertiesService.getScriptProperties().getProperty('GATEWAY_SECRET');
    if (!want || !p.gsecret || String(p.gsecret) !== want) return json_({ ok: false, err: 'Sai gsecret' });
    switch (p.action) {
      case 'ping': return json_({ ok: true, t: Date.now() });
      case 'upload': return json_(upload_(p));
      case 'folder': return json_(folder_(p));
      case 'get': return json_(get_(p));
      case 'exportSheet': return json_(exportSheet_(p));
      default: return json_({ ok: false, err: 'Hành động không hợp lệ: ' + p.action });
    }
  } catch (err) { return json_({ ok: false, err: String(err && err.message || err) }); }
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function fail_(msg) { throw new Error(msg); }

/* ============================== SETUP ============================== */
function setupGateway() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('GATEWAY_SECRET')) props.setProperty('GATEWAY_SECRET', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  ['LENH', 'PHIEU', 'XNT', 'BILLING', 'BACKUP'].forEach(function (k) { top_(k); });
  folderPath_(top_('PHIEU'), ['Phiếu nhập']); folderPath_(top_('PHIEU'), ['Phiếu xuất']);
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'cleanupLenh') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('cleanupLenh').timeBased().everyDays(1).atHour(2).create();
  Logger.log('GATEWAY_SECRET = ' + props.getProperty('GATEWAY_SECRET'));
  Logger.log('→ Dán giá trị trên vào Supabase Secrets (tên GATEWAY_SECRET). Sau đó Triển khai → Ứng dụng web và lấy URL /exec làm GATEWAY_URL.');
}
/* ============================== SHEET HELPERS ============================== */
function sheetId_(table) {
  var id = CONFIG.SHEET_IDS[table] || CONFIG.SHEET_IDS.B1 || CONFIG.SHEET_IDS.B2 || CONFIG.SHEET_IDS.B3 || CONFIG.SHEET_IDS.B4 || CONFIG.SHEET_IDS.B5;
  if (!id) fail_('Chưa điền CONFIG.SHEET_IDS.' + table);
  return id;
}
var SS_CACHE_ = {};
function ssOf_(table) { var id = sheetId_(table); return SS_CACHE_[id] || (SS_CACHE_[id] = SpreadsheetApp.openById(id)); }
function archSs_() { var id = CONFIG.SHEET_IDS.ARCHIVE || sheetId_('B4'); return SS_CACHE_[id] || (SS_CACHE_[id] = SpreadsheetApp.openById(id)); }
function sheet_(ss, name) { return ss.getSheetByName(name) || ss.insertSheet(name); }
function ensure_(sh, rows, cols) {
  var mr = sh.getMaxRows(), mc = sh.getMaxColumns();
  if (mr < rows) sh.insertRowsAfter(mr, rows - mr);
  if (mc < cols) sh.insertColumnsAfter(mc, cols - mc);
}
function isObj_(v) { return v && typeof v === 'object' && !Array.isArray(v); }

/* ghi 1 giá trị JSON vào 1 sheet con — THAY THẾ toàn bộ nội dung cũ (không lưu lịch sử / trạng thái dòng) */
function writeValue_(ss, tab, value, decorate) {
  var sh = sheet_(ss, tab);
  sh.clearContents();
  var recs = Array.isArray(value) && value.every(isObj_) && value.every(function (v) { return JSON.stringify(v).length <= CHUNK; });
  if (recs) {
    var cols = [], seen = {}, sample = value.slice(0, 300);
    sample.forEach(function (r) {
      var d = decorate ? decorate(r) : r;
      Object.keys(d).forEach(function (k) { if (!seen[k] && cols.length < 25 && (d[k] === null || ['string', 'number', 'boolean'].indexOf(typeof d[k]) >= 0)) { seen[k] = 1; cols.push(k); } });
    });
    var head = cols.concat(['_json']), n = value.length;
    ensure_(sh, n + 1, head.length);
    sh.getRange(1, 1, 1, head.length).setNumberFormat('@').setValues([head]);
    if (n) {
      var rows = value.map(function (r) { var d = decorate ? decorate(r) : r; return cols.map(function (k) { var x = d[k]; return x === null || x === undefined ? '' : String(x); }).concat([JSON.stringify(r)]); });
      sh.getRange(2, 1, n, head.length).setNumberFormat('@').setValues(rows);
    }
    sh.setFrozenRows(1);
  } else {
    var s = JSON.stringify(value === undefined ? null : value), parts = [];
    for (var i = 0; i < s.length; i += CHUNK) parts.push([parts.length + 1, s.substr(i, CHUNK)]);
    if (!parts.length) parts.push([1, 'null']);
    ensure_(sh, parts.length + 1, 2);
    sh.getRange(1, 1, 1, 2).setNumberFormat('@').setValues([['#CHUNK', 'json']]);
    sh.getRange(2, 1, parts.length, 2).setNumberFormat('@').setValues(parts);
  }
}
function readValue_(ss, tab) {
  var sh = ss.getSheetByName(tab);
  if (!sh || sh.getLastRow() < 1) return undefined;
  var lc = sh.getLastColumn(), head = sh.getRange(1, 1, 1, lc).getValues()[0];
  var ji = head.indexOf('_json');
  if (ji >= 0) {
    var n = sh.getLastRow() - 1;
    if (n < 1) return [];
    return sh.getRange(2, ji + 1, n, 1).getValues().map(function (r) { return JSON.parse(r[0]); });
  }
  if (head[0] === '#CHUNK') {
    var n2 = sh.getLastRow() - 1; if (n2 < 1) return undefined;
    var s = sh.getRange(2, 2, n2, 1).getValues().map(function (r) { return r[0]; }).join('');
    return JSON.parse(s);
  }
  return undefined;
}
/* ============================== ĐỌC DỮ LIỆU CŨ (chỉ dùng khi di chuyển) ============================== */
function meta_(key) { var s = PropertiesService.getScriptProperties().getProperty('m:' + key); return s ? JSON.parse(s) : { v: 0, by: '', at: 0 }; }
function safeJson_(s, d) { try { return JSON.parse(s); } catch (e) { return d; } }
function readAccounts_() {
  var sh = ssOf_('B1').getSheetByName(ACCT_TAB);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues().filter(function (r) { return r[1]; }).map(function (r) {
    return { id: String(r[0]), user: String(r[1]), role: String(r[2]), salt: String(r[3]), hash: String(r[4]), perm: String(r[5] || '{}'), updated: r[6] };
  });
}
function readKey_(key) {
  var t = KEYMAP[key], ss = ssOf_(t);
  if (key === 'tva_data') {
    var d = {};
    ['nhap', 'xuat'].forEach(function (k) { d[k] = { orders: readValue_(ss, DATA_TABS[k][0]) || [], lines: readValue_(ss, DATA_TABS[k][1]) || [] }; });
    return d;
  }
  if (key === 'tva_stock') { var rows = readValue_(ss, TABNAME[key]); return { asOf: meta_(key).at, rows: rows || [] }; }
  return readValue_(ss, TABNAME[key]);
}

/* ============================== XUẤT RA GOOGLE SHEET (admin bấm nút trong hệ thống) ============================== */
function writeKeyToSheet_(key, value) {
  var t = KEYMAP[key], ss = ssOf_(t);
  if (key === 'tva_data') {
    ['nhap', 'xuat'].forEach(function (k) {
      var D = (value && value[k]) || { orders: [], lines: [] }, no = {};
      (D.orders || []).forEach(function (o) { no[o.id] = o.orderNo; });
      writeValue_(ss, DATA_TABS[k][0], D.orders || []);
      writeValue_(ss, DATA_TABS[k][1], D.lines || [], function (l) { var c = { so_lenh: no[l.oid] || '' }; Object.keys(l).forEach(function (x) { c[x] = l[x]; }); return c; });
    });
    return;
  }
  if (key === 'tva_stock') { writeValue_(ss, TABNAME[key], (value && value.rows) || []); return; }
  writeValue_(ss, TABNAME[key], value);
}
function exportSheet_(p) {
  var lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    var n = 0, data = p.data || {};
    Object.keys(data).forEach(function (k) { if (KEYMAP[k] && k !== 'tva_acct' && k !== 'tva_users') { writeKeyToSheet_(k, data[k]); n++; } });
    /* tách riêng theo khách hàng: <MÃ>_NHAP, <MÃ>_XUAT, <MÃ>_TON */
    var byCust = p.byCust || {}, HEAD = ['Nguồn', 'Ngày', 'Số lệnh', 'Trạng thái', 'Tồn đầu', 'Mã hàng', 'Tên hàng', 'ĐVT', 'Serial', 'Batch', 'HSD', 'Vị trí', 'Mã pallet', 'Số lượng', 'KL (kg)', 'CBM', 'Pallet', 'Ghi chú', 'Tài xế', 'Biển số', 'Người nhận', 'Loại GD', 'Đến vị trí', 'Loại cont/xe', 'Số cont', 'CBM cả cont', 'Tiền bậc giá'];
    Object.keys(byCust).forEach(function (c) {
      [['nhap', 'NHAP'], ['xuat', 'XUAT'], ['tx', 'TON']].forEach(function (kk) {
        var rows = byCust[c][kk[0]] || [], tn = String(c).replace(/[\[\]\*\?\/\\:]/g, '_').slice(0, 20) + '_' + kk[1];
        var sh = sheet_(ssOf_('B1'), tn); sh.clearContents();
        ensure_(sh, rows.length + 2, HEAD.length);
        sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold'); sh.setFrozenRows(1);
        for (var i = 0; i < rows.length; i += 5000) {
          var part = rows.slice(i, i + 5000);
          sh.getRange(2 + i, 1, part.length, HEAD.length).setNumberFormat('@').setValues(part);
        }
        n++;
      });
    });
    /* danh sách tài khoản (KHÔNG kèm mật khẩu/băm) để tham khảo */
    var sh = sheet_(ssOf_('B1'), 'SaoLuu_TaiKhoan'), acc = p.accounts || [];
    sh.clearContents(); ensure_(sh, acc.length + 2, 5);
    sh.getRange(1, 1, 1, 5).setValues([['id', 'user', 'role', 'perm', 'updated']]);
    if (acc.length) sh.getRange(2, 1, acc.length, 5).setNumberFormat('@').setValues(acc.map(function (a) { return [a.id, a.user, a.role, a.perm, String(a.updated || '')]; }));
    var log = sheet_(ssOf_('B1'), 'SaoLuu_NhatKy');
    log.appendRow([new Date(), p.by || '', 'xuất ' + n + ' bảng từ Supabase', JSON.stringify(p.ver || {})]);
    return { ok: true, tabs: n, url: ssOf_('B1').getUrl() };
  } finally { lock.releaseLock(); }
}

/* ============================== CHUYỂN DỮ LIỆU CŨ → SUPABASE (chạy 1 lần) ============================== */
function migrateToSupabase() {
  if (!CONFIG.SUPABASE_API_URL || !CONFIG.SETUP_SECRET) fail_('Điền CONFIG.SUPABASE_API_URL và CONFIG.SETUP_SECRET trước');
  var post = function (body) {
    body.action = 'import'; body.secret = CONFIG.SETUP_SECRET;
    var r = UrlFetchApp.fetch(CONFIG.SUPABASE_API_URL, { method: 'post', contentType: 'text/plain;charset=utf-8', payload: JSON.stringify(body), muteHttpExceptions: true, followRedirects: true });
    var j; try { j = JSON.parse(r.getContentText()); } catch (e) { fail_('Supabase trả về không hợp lệ: ' + r.getContentText().slice(0, 200)); }
    if (!j.ok) fail_('Supabase: ' + j.err);
    return j;
  };
  var accs = readAccounts_();
  Logger.log('Tài khoản: ' + JSON.stringify(post({ accounts: accs, kv: {} })));
  Object.keys(KEYMAP).forEach(function (key) {
    if (key === 'tva_acct' || key === 'tva_users') { var kv0 = {}; kv0[key] = { value: null, ver: meta_(key).v || 1 }; post({ kv: kv0 }); return; }
    var v; try { v = readKey_(key); } catch (e) { Logger.log('Bỏ qua ' + key + ': ' + e.message); return; }
    if (v === undefined) { Logger.log(key + ': trống'); return; }
    var kv = {}; kv[key] = { value: v, ver: meta_(key).v || 1 };
    var j = post({ kv: kv }); Logger.log(key + ' → ' + JSON.stringify(j));
  });
  try {   /* kho lưu trữ */
    var ss = archSs_(), idx = readValue_(ss, ARCH_INDEX) || [];
    idx.forEach(function (m) {
      var payload = readValue_(ss, 'LT_' + m.id);
      if (payload !== undefined) Logger.log('Lưu trữ ' + m.id + ' → ' + JSON.stringify(post({ archives: [{ id: m.id, meta: m, payload: payload }] })));
    });
  } catch (e) { Logger.log('Kho lưu trữ: ' + e.message); }
  Logger.log('XONG. Mở hệ thống bằng CLOUD_URL mới và đăng nhập bằng tài khoản cũ (mật khẩu không đổi).');
}

/* ============================== DRIVE: LỆNH · PHIẾU · XNT · BILLING ============================== */
function top_(kind) {
  var names = { LENH: 'Lệnh', PHIEU: 'Phiếu', XNT: 'XNT', BILLING: 'Billing', BACKUP: 'Sao lưu' };
  var id = CONFIG.FOLDER_IDS[kind];
  if (id) return DriveApp.getFolderById(id);
  if (!CONFIG.ROOT_FOLDER_ID) fail_('Chưa điền CONFIG.ROOT_FOLDER_ID');
  return child_(DriveApp.getFolderById(CONFIG.ROOT_FOLDER_ID), names[kind]);
}
function child_(parent, name) {
  name = cleanName_(name);
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}
function folderPath_(parent, parts) { var f = parent; parts.forEach(function (n) { f = child_(f, n); }); return f; }
function cleanName_(s) { return String(s || 'khac').replace(/[\\\/:*?"<>|\r\n\t]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 100) || 'khac'; }
/* kind: LENH | PHIEU_NHAP | PHIEU_XUAT | XNT | BILLING */
function folderFor_(kind, cust, period) {
  switch (kind) {
    case 'LENH': return top_('LENH');
    case 'BACKUP': return top_('BACKUP');
    case 'PHIEU_NHAP': return folderPath_(top_('PHIEU'), ['Phiếu nhập', cust || 'khac']);
    case 'PHIEU_XUAT': return folderPath_(top_('PHIEU'), ['Phiếu xuất', cust || 'khac']);
    case 'XNT': return folderPath_(top_('XNT'), period ? [cust || 'khac', period] : [cust || 'khac']);
    case 'BILLING': return folderPath_(top_('BILLING'), period ? [cust || 'khac', period] : [cust || 'khac']);
    default: fail_('Loại thư mục không hợp lệ');
  }
}
function upload_(p) {
  if (!p.b64 || String(p.b64).length > 45 * 1024 * 1024) fail_('File rỗng hoặc quá lớn (tối đa ~33 MB)');
  var folder = folderFor_(p.kind, p.cust, p.period), name = cleanName_(p.name);
  var blob = Utilities.newBlob(Utilities.base64Decode(p.b64), p.mime || 'application/octet-stream', name);
  var it = folder.getFilesByName(name); while (it.hasNext()) it.next().setTrashed(true);   // sửa / lưu lại = thay thế
  var f = folder.createFile(blob);
  return { ok: true, id: f.getId(), url: f.getUrl(), folderUrl: folder.getUrl() };
}
function folder_(p) { var f = folderFor_(p.kind, p.cust, p.period); return { ok: true, url: f.getUrl(), id: f.getId() }; }
/* đọc 1 file Drive (cho Supabase chép sang R2) */
function get_(p) {
  var f = DriveApp.getFileById(String(p.id)), b = f.getBlob();
  if (b.getBytes().length > 30 * 1024 * 1024) fail_('File quá lớn để chép');
  return { ok: true, b64: Utilities.base64Encode(b.getBytes()), mime: b.getContentType(), name: f.getName() };
}
/* chạy hằng ngày: xóa file trong thư mục Lệnh quá LENH_KEEP_DAYS ngày */
function cleanupLenh() {
  var lim = Date.now() - CONFIG.LENH_KEEP_DAYS * 86400000, it = top_('LENH').getFiles(), n = 0;
  while (it.hasNext()) { var f = it.next(); if (f.getDateCreated().getTime() < lim) { f.setTrashed(true); n++; } }
  Logger.log('Đã xóa ' + n + ' file lệnh cũ');
  try {   // giữ BACKUP_KEEP file sao lưu mới nhất
    var fs = [], bi = top_('BACKUP').getFiles();
    while (bi.hasNext()) fs.push(bi.next());
    fs.sort(function (a, b) { return b.getDateCreated().getTime() - a.getDateCreated().getTime(); });
    fs.slice(CONFIG.BACKUP_KEEP).forEach(function (f) { f.setTrashed(true); });
  } catch (e) { }
}

