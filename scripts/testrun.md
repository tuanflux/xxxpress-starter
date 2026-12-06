# Hướng dẫn chạy kiểm thử giao diện ChessPress

`scripts/check_mobile_ui.mjs` chạy hồi quy Playwright cho Public Viewer ở Mobile (`393×873`) và Desktop (`1440×900`). Mặc định dùng `http://localhost:8787`; ứng dụng phải sẵn sàng tại URL đó trước khi chạy.

## Lệnh

| Mục đích | Lệnh |
|---|---|
| Chạy Mobile và Desktop | `node scripts/check_mobile_ui.mjs` |
| Chỉ chạy Mobile hoặc Desktop | `node scripts/check_mobile_ui.mjs --target mobile` / `--target desktop` |
| Chạy có cửa sổ trình duyệt | `node scripts/check_mobile_ui.mjs --target both --headed` |
| Chọn URL ứng dụng | `node scripts/check_mobile_ui.mjs --base-url http://localhost:8787` |
| Chọn timestamp đầu ra | `node scripts/check_mobile_ui.mjs --timestamp=YYYYMMDD_HHmmss` |
| Xem tùy chọn | `node scripts/check_mobile_ui.mjs --help` |

## Phạm vi kiểm tra

- **Mobile:** breadcrumb và Back giữa danh mục/sách/ván; tìm kiếm không dấu, chương accordion và **Học tiếp**; vị trí toolbar bàn cờ; thanh chuyển nước; chuyển ván liền kề và lịch sử; tab Mục lục; sơ đồ biến trận, Full Zoom, pan/zoom, Fit/Center và xuất PNG.
- **Desktop:** thư viện và breadcrumb; tìm kiếm sách; điều hướng ván/lịch sử; bố cục Viewer; sơ đồ biến trận, Full Zoom, Fit/Center, Escape và xuất PNG.
- **Cả hai:** kiểm tra tràn ngang, cấu trúc/căn chỉnh cây biến, PNG xuất ra, lỗi JavaScript/trình duyệt và phản hồi HTTP có mã từ 400 trở lên.

## Ảnh và tệp xuất

Mỗi lần chạy tạo thư mục riêng dưới `scripts/YYYYMMDD_HHmmss/mobile/` và/hoặc `scripts/YYYYMMDD_HHmmss/desktop/`, gồm ảnh chụp màn hình và PNG sơ đồ biến trận. Các thư mục timestamp này là kết quả kiểm thử tạm, được Git ignore; không đưa vào commit. Có thể dùng `--out-dir <tên-thư-mục>` để chọn thư mục mới bên trong `scripts/`.