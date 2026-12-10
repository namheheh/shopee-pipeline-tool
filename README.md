# Shopee Pipeline Demo — Đa luồng

Web demo chạy local (Node.js thuần, không thư viện ngoài): nhập từ khóa →
cào sản phẩm Shopee SG qua API đối tác → lọc 3 tầng (đã bán → hoa hồng thực
nhận → loại sản phẩm) → check ảnh mức C → tải file Excel cuối 6 cột.
Hỗ trợ nhiều Luồng chạy độc lập đồng thời, từ khóa hot Shopee, Chat Bot Muse
(lái phiên muse.ai qua extension cầu nối trong `muse-bridge-extension/`) và
tự cập nhật qua GitHub Releases.

## Cách chạy

- Windows: chạy `start.bat`, hoặc `node server.js` — rồi mở http://localhost:4893
- Chi tiết đầy đủ: xem `HUONG-DAN.md`.

## Bảo mật — đọc trước khi commit/push

- **KHÔNG BAO GIỜ commit `config.local.json`** (chứa API key đối tác, cookie
  Shopee của từng luồng, GitHub token) và **không commit nội dung thư mục
  `state/`** (dữ liệu phiên chạy, response gốc của API). Cả hai đã nằm trong
  `.gitignore` — đừng gỡ chúng ra.
- Key/cookie/token là bí mật như mật khẩu: không dán vào chat, không chia sẻ
  file cấu hình cho người khác.

## Tự cập nhật

Demo tự kiểm tra bản mới trên repo này (mục "Cập nhật tự động qua GitHub"
trong tab Kết nối API). Mỗi bản mới cần được phát hành dạng **Release**: tag =
số phiên bản (khớp file `VERSION`), đính kèm asset `shopee-pipeline-demo.zip`.
