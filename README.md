# TVA | Quản lý kho

Hệ thống quản lý kho (một trang `web/index.html`) — dữ liệu ở **Supabase**, file ở **Google Drive**, mã nguồn ở **GitHub**.

- `web/` — giao diện (đưa lên Cloudflare Pages). Sửa `CLOUD_URL` trong `index.html`.
- `supabase/` — `schema.sql`, Edge Function `api`, `Gateway.gs` (Apps Script cầu nối Drive).
- `seed/` — gói dữ liệu khách hàng (`tva-pack`): SKX và CitiPower (đã nhúng sẵn vào `index.html`; `goi_du_lieu_CitiPower.json` là bản gói nhập được).
- `mau/` — file Excel mẫu nhập/xuất.
- **`HUONG_DAN_TRIEN_KHAI.md` — làm theo từng bước.**
