# Triển khai TVA | Quản lý kho từ đầu — GitHub · Supabase · Google Drive

| Thành phần | Nơi đặt | Việc làm |
|---|---|---|
| Mã nguồn | **GitHub** (repo riêng tư) | Lưu `web/index.html`, Edge Function, Gateway.gs |
| Giao diện | **Cloudflare Pages** (đọc từ GitHub) | Cho mọi người mở bằng đường link |
| Dữ liệu chính, tài khoản | **Supabase** | Lệnh nhập/xuất, khách hàng, sản phẩm, billing… |
| File phiếu, XNT, billing, sao lưu | **Google Drive** (qua Apps Script `Gateway.gs`) | Thư mục `TVA-KHO` |
| Bản sao lưu dạng bảng | **Google Sheet** | Chỉ ghi khi admin bấm "Sao lưu vào Google Sheet" |

Khách **SKX** (Công ty Cp Dinh dưỡng SKX: 609 mã hàng, biểu phí billing, lệnh nhập/xuất đến 27/11/2026) đã được **nhúng sẵn** trong `web/index.html`. Lần đầu đăng nhập vào máy chủ còn trống, hệ thống tự nạp dữ liệu này. Không cần nhập tay.

Thời gian: 60–90 phút lần đầu. Làm lần lượt Bước 1 → 9.

---

## Bước 1 · Đưa mã nguồn lên GitHub
1. Vào https://github.com → đăng nhập → **New repository**. Tên `tva-kho`, chọn **Private** → **Create repository**.
2. Giải nén file `tva-kho.zip`. Trong repo bấm **Add file → Upload files**, kéo **toàn bộ nội dung bên trong thư mục `tva-kho`** vào (gồm `web`, `supabase`, `seed`, `mau`, `.github`, `README.md`…) → **Commit changes**.
   - Thư mục `.github` bị ẩn trên một số máy; nếu không thấy, bỏ qua, chỉ cần cho phần tự triển khai ở Bước 4B.
   - Hoặc dùng dòng lệnh:
     ```bash
     cd tva-kho
     git init && git add . && git commit -m "TVA kho - khoi tao"
     git branch -M main
     git remote add origin https://github.com/<tài-khoản>/tva-kho.git
     git push -u origin main
     ```

## Bước 2 · Tạo dự án Supabase và bảng dữ liệu
1. https://supabase.com → **New project**. Tên `tva-kho`, đặt **Database password** (lưu lại), Region *Southeast Asia (Singapore)* → **Create new project** (chờ ~2 phút).
2. **Project Settings → API**: ghi lại **Project URL**, dạng `https://abcdxyz.supabase.co`. Phần `abcdxyz` là *mã dự án*. Không dùng khóa `service_role` ở bất cứ đâu ngoài Supabase.
3. **SQL Editor → New query**: mở `supabase/schema.sql`, copy toàn bộ, dán vào, bấm **Run**. Hiện `Success` là xong. Trong **Table Editor** phải có các bảng `kv`, `accounts`, `settings`, `logs`, `login_fail`, `archives`, `files` và **`records`**.
   - **`records` là bảng tra cứu chung**: mọi dòng nhập / xuất / giao dịch tồn của **mọi khách hàng** (kể cả dữ liệu đã tách lưu trữ) nằm chung một bảng. Cột `src` = `live` (đang dùng) hoặc mã bản lưu trữ; `kind` = `nhap` / `xuat` / `tx`; có `cust_code`, `order_no`, `order_date`, `code`, `qty`, `loc`… Bảng tự cập nhật mỗi khi lưu dữ liệu — **chỉ xem, không sửa tay**. Ví dụ tra mã hàng: `select * from records where lower(code) = 'zs988' order by order_date;`
   - Nếu hệ thống đã có dữ liệu từ trước và bạn chạy lại `schema.sql`, chạy thêm `select public.records_rebuild();` một lần để nạp đầy bảng `records`.

## Bước 3 · Google Drive + Apps Script (cầu nối Drive)
1. Trong Google Drive tạo **thư mục** `TVA-KHO`. Mở thư mục, copy phần cuối của đường link (sau `/folders/`) — đó là **ROOT_FOLDER_ID**.
2. Tạo **Google Sheet** mới tên `TVA-SaoLuu`. Copy phần giữa `/d/` và `/edit` của đường link — đó là **SHEET_ID**.
3. Vào https://script.google.com → **Dự án mới**. Xóa code mẫu, dán toàn bộ `supabase/Gateway.gs`.
4. Trong khối `CONFIG` ở đầu file điền:
   - `ROOT_FOLDER_ID: '<ROOT_FOLDER_ID>'`
   - `SHEET_IDS: { B1: '<SHEET_ID>', B2: '<SHEET_ID>', B3: '<SHEET_ID>', B4: '<SHEET_ID>', B5: '<SHEET_ID>', ARCHIVE: '<SHEET_ID>' }` (dùng chung một Sheet).
   - Để trống `SUPABASE_API_URL` và `SETUP_SECRET`.
5. Chọn hàm **setupGateway** → **Chạy**, cấp quyền khi Google hỏi (Drive, Sheets, trigger). Xem **Nhật ký thực thi**, copy giá trị **GATEWAY_SECRET**.
6. **Triển khai → Triển khai mới → Ứng dụng web**: *Thực thi bằng: Tôi*, *Người có quyền truy cập: Bất kỳ ai* → **Triển khai**. Copy URL kết thúc bằng `/exec` — đó là **GATEWAY_URL**.
   - URL công khai nhưng mọi yêu cầu phải kèm `GATEWAY_SECRET`, người lạ không dùng được.
   - Mỗi lần sửa `Gateway.gs` sau này: **Triển khai → Quản lý bản triển khai → Sửa → Phiên bản mới**.

## Bước 4 · Triển khai Edge Function `api`
**A. Dán thẳng trên web (dễ nhất)**
1. Supabase → **Edge Functions → Deploy a new function → Via Editor**.
2. Tên hàm **`api`** (đúng tên này). Xóa code mẫu, dán toàn bộ `supabase/functions/api/index.ts` → **Deploy**.
3. Mở hàm `api` → **Settings** → tắt **Verify JWT** (hệ thống dùng token đăng nhập riêng).

**B. Tự triển khai từ GitHub (tùy chọn)**: trong GitHub repo → Settings → Secrets and variables → Actions, thêm `SUPABASE_ACCESS_TOKEN` (supabase.com → Account → Access Tokens) và `SUPABASE_PROJECT_REF` (mã dự án). Từ đó mỗi lần sửa file trong `supabase/functions/` rồi commit, hàm được triển khai lại tự động (workflow `.github/workflows/deploy-function.yml`).

**Đặt Secrets** (Edge Functions → Secrets):

| Tên | Giá trị |
|---|---|
| `SETUP_SECRET` | chuỗi bí mật ≥ 12 ký tự do bạn tự đặt (ghi nhớ) |
| `GATEWAY_URL` | URL `/exec` ở Bước 3 |
| `GATEWAY_SECRET` | giá trị ở Bước 3 |

`SUPABASE_URL` và `SUPABASE_SERVICE_ROLE_KEY` do Supabase tự cấp. Không dùng Cloudflare R2.

Địa chỉ API: `https://<mã-dự-án>.supabase.co/functions/v1/api`

Kiểm tra (Windows PowerShell):
```powershell
Invoke-RestMethod -Method Post -Uri "https://<mã-dự-án>.supabase.co/functions/v1/api" -Body '{"action":"health"}'
```
Kết quả đúng có `ok : True`, `ready : False`, `backend : supabase`. (Mac/Linux: `curl -X POST <địa chỉ> -d '{"action":"health"}'`.)

## Bước 5 · Tạo tài khoản admin
Thay `<SETUP_SECRET>` và mật khẩu của bạn (đặt mật khẩu mạnh):
```powershell
Invoke-RestMethod -Method Post -Uri "https://<mã-dự-án>.supabase.co/functions/v1/api" -Body '{"action":"setup","secret":"<SETUP_SECRET>","user":"admin","pass":"MatKhauManh@123"}'
```
Trả `ok : True` là xong. Lệnh này tạo khóa ký token và tài khoản admin.

## Bước 6 · Trỏ giao diện về Supabase
1. Trên GitHub mở `web/index.html` → bấm biểu tượng **bút chì** (Edit).
2. Bấm Ctrl+F tìm `const CLOUD_URL`. Sửa dòng đó thành:
   ```js
   const CLOUD_URL = 'https://<mã-dự-án>.supabase.co/functions/v1/api';
   ```
3. **Commit changes**. (File lớn nên GitHub có thể tải chậm; nếu không mở được trình sửa, tải file về, sửa bằng Notepad, rồi **Upload files** đè lại.)

## Bước 7 · Đưa giao diện lên mạng (Cloudflare Pages — miễn phí, hỗ trợ repo riêng tư)
1. https://dash.cloudflare.com → **Workers & Pages → Create → Pages → Connect to Git** → chọn repo `tva-kho`.
2. Cấu hình: **Build command** để trống · **Build output directory**: `web` → **Save and Deploy**.
3. Sau ~1 phút có đường link dạng `https://tva-kho.pages.dev`. Đây là địa chỉ cho nhân viên dùng. Mỗi lần commit lên GitHub, trang tự cập nhật.

> Không nên dùng GitHub Pages với repo riêng tư (cần gói trả phí) và **không** để repo công khai: `index.html` có chứa dữ liệu SKX.

## Bước 8 · Đăng nhập lần đầu và kiểm tra
1. Mở đường link → đăng nhập `admin` + mật khẩu Bước 5.
2. Màn hình tiến trình hiện **"Đang chuẩn bị dữ liệu đầu…"**: để yên 1–2 phút, **không đóng trang**. Hệ thống ghi 2 khách hàng (SKX, CitiPower), sản phẩm, vị trí, lệnh gần đây và kho lưu trữ (lệnh đến 30/09/2026) lên Supabase (bảng `kv`, `archives` và `records`).
3. Kiểm tra:
   - Khách hàng: **Công ty Cp Dinh dưỡng SKX** (mã SKX, 609 sản phẩm, tồn **129.901,824**) và **Công ty Cổ phần Cường Thịnh Power** (mã CTP, 54 sản phẩm, 367 vị trí, tồn **6.053**).
   - Thiết lập billing → SKX: biểu phí có mục *Thuê kho*, *Tiền điện*, *Dịch vụ kho*, VAT 10% (thuê kho) và 8% (còn lại).
   - Billing kỳ 01–31/10/2026: SKX *Thuê kho* = **224.630.000 đ**, VAT 10% = **22.463.000 đ**; CTP *Phí thuê kho* = **44.000.000 đ**, VAT 10% = **4.400.000 đ**.
   - Bảng `records` (Table Editor) có dữ liệu của cả hai khách (cột `cust_code` = `SKX` / `CTP`).
4. Thiết lập mục khác → **Sao lưu & Tồn kho → Lưu trữ đám mây**: dòng trạng thái phải hiện `Drive: ✔ đã nối`. Bấm **Sao lưu dữ liệu lên Drive** và kiểm tra thư mục `TVA-KHO/Sao lưu` có file `tva-sao-luu-….json`.

## Cài thành ứng dụng trên màn hình điện thoại (PWA)
Hệ thống đã có sẵn cấu hình PWA (`web/manifest.webmanifest`, `web/sw.js`, thư mục `web/icons/`). **Đưa nguyên cả thư mục `web/` lên nơi host** (không chỉ `index.html`) và mở bằng địa chỉ **https**.
- **Android (Chrome)**: mở đường link → menu ⋮ → **Cài đặt ứng dụng** (hoặc **Thêm vào màn hình chính**).
- **iPhone (Safari)**: mở đường link → nút **Chia sẻ** → **Thêm vào Màn hình chính**.
- Ứng dụng mở toàn màn hình, có biểu tượng **TVA Kho**. Mở nhanh hơn; mất mạng vẫn mở được khung ứng dụng nhưng **dữ liệu luôn lấy từ máy chủ** (không lưu dữ liệu trong máy).
- Khi có bản `index.html` mới: tải lại trang (hoặc đóng mở app 2 lần) là nhận bản mới. Muốn ép mọi máy nạp lại, đổi `VERSION` ở đầu `web/sw.js`.
- Không hiện nút cài đặt? Kiểm tra đang dùng **https**, và `manifest.webmanifest`, `icons/` đã được tải lên cùng `index.html`.

## Cont khác · CBM cả cont · Bậc giá riêng theo lệnh nhập
**Trên lệnh nhập (Nhập kho)** có thêm:
- Loại cont **Cont khác** (cùng với Cont thường / làm sạch / bao / xe tải) kèm *Số cont*.
- Cột **CBM cả cont**: nhập tổng CBM của cả cont khi hàng không có quy cách CBM từng mã. **Không bắt buộc**, để trống với cont làm sạch, cont bao hoặc cont khác nếu không có.
- Cột **Bậc giá riêng**: bấm *Bậc giá…* để đặt tối đa 4 bậc (số tấn × đơn giá/tấn) và đơn giá cho phần còn lại. Ví dụ lệnh 50 tấn: bậc 1 = 5 tấn × giá A, bậc 2 = 8 tấn × giá B, còn lại 37 tấn × giá C. Để trống tất cả để về giá thường.

**Dùng trong billing** (Thiết lập billing → chọn *Nguồn số liệu* của dòng phí):
| Nguồn | Ý nghĩa |
|---|---|
| `Nhập — CBM cả cont` | tổng CBM cả cont của các lệnh nhập trong kỳ (mọi loại cont) |
| `Nhập cont làm sạch / bao / thường / khác — CBM cả cont` | như trên, tách theo loại cont |
| `Nhập cont khác — số cont / tấn / pallet / CBM / số lượng` | đại lượng riêng của cont khác (không tính chung vào "Nhập kho thường") |
| `Nhập — phí theo BẬC GIÁ RIÊNG của từng lệnh` | tự cộng tiền theo bậc của các lệnh có đặt bậc giá; số lượng = tổng tấn các lệnh đó, đơn giá hiển thị = giá bình quân |

Lệnh nhập đã đặt bậc giá **không bị tính lại** vào các đại lượng nhập thường (`Nhập kho thường — tấn…`), tránh tính trùng. Với khách tính billing theo nhóm hàng, bậc giá áp theo phần của lệnh thuộc nhóm đó.

**Cơ sở dữ liệu**: bảng `records` có thêm các cột `cont_type`, `cont_no`, `cont_cbm` (chỉ ở dòng đầu của lệnh nên `sum(cont_cbm)` không bị nhân đôi), `order_ton`, `tier` (bậc giá dạng JSON) và `tier_amt` (tiền theo bậc, tham khảo). Hệ thống đã triển khai từ trước: chạy lại `supabase/schema.sql` (an toàn) rồi `select public.records_rebuild();`. Bản sao lưu Google Sheet thêm 4 cột *Loại cont/xe, Số cont, CBM cả cont, Tiền bậc giá* (dán lại `Gateway.gs` mới và **New version**; Edge Function `api` cũng cần deploy lại).

## Bước 9 · Vận hành
- **Thêm khách mới có sẵn dữ liệu**: Thiết lập mục khác → *Nhập gói dữ liệu khách hàng (.json)* (định dạng như `seed/goi_du_lieu_CitiPower.json`). Dữ liệu SKX và CitiPower đã nạp sẵn lần đầu, không cần nhập lại.
- **Sao lưu ra Google Sheet**: *Sao lưu vào Google Sheet* ghi các tab dữ liệu chung và **tách riêng theo khách**: mỗi khách có 3 tab `SKX_NHAP`, `SKX_XUAT`, `SKX_TON` (giao dịch tồn), `CTP_NHAP`… lấy từ bảng `records`. Khi sửa `Gateway.gs` nhớ **Deploy → New version**.
- **Làm lại từ đầu** (xóa dữ liệu thử): Supabase → Table Editor → xóa mọi dòng bảng `kv` và `archives`, (bảng `records` tự xóa theo), rồi đăng nhập lại để hệ thống nạp lại dữ liệu đầu SKX + CitiPower. Tài khoản (bảng `accounts`) giữ nguyên.
- **Sao lưu tự động hằng đêm (tùy chọn)**: bật extension `pg_cron` và `pg_net` (Database → Extensions), rồi chạy trong SQL Editor:
  ```sql
  select cron.schedule('tva-backup', '0 18 * * *', $$
    select net.http_post(
      url := 'https://<mã-dự-án>.supabase.co/functions/v1/api',
      body := '{"action":"backupNow","secret":"<SETUP_SECRET>"}'::jsonb,
      headers := '{"Content-Type":"text/plain"}'::jsonb
    ); $$);
  ```
  (18:00 UTC = 01:00 giờ Việt Nam.)

---

## Lưu ý
- **Chưa thử trên Supabase, Drive và Cloudflare thật** (môi trường soạn thảo không ra được mạng ngoài). Logic đã kiểm thử với máy chủ giả; lần đầu nên chạy thử và báo lại lỗi nếu có.
- Gói Free của Supabase tự tạm dừng dự án sau ~1 tuần không hoạt động.
- Edge Function gói Free: ~2 giây CPU mỗi yêu cầu. Ảnh/PDF phiếu nên nhỏ (vài trăm KB).
- Quên mật khẩu admin: chạy lại lệnh ở Bước 5 với `SETUP_SECRET`.
- Bảo mật: giữ repo **Private**; không dán `SETUP_SECRET`, `GATEWAY_SECRET` vào repo hay vào `index.html`.
- Mã hàng SKX có phân biệt chữ hoa/thường không nhất quán trong file gốc (vd `Hsi`/`HSI`). Hệ thống coi là một mã, nên tồn kho cộng đúng.
