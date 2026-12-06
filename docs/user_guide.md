# Hướng dẫn sử dụng ChessPress

Hướng dẫn này áp dụng cho giao diện Desktop và Mobile. Trong Viewer, đường dẫn đọc sách đi theo thứ tự **Danh mục → Sách → Ván cờ**; breadcrumb cho phép quay lại các cấp trước.

## Mở sách và dùng Mục lục

1. Chọn **Kỳ phổ** từ menu chính, mở một danh mục rồi chọn sách. Trên trang sách, các chương được hiển thị thành từng mục accordion; chạm/bấm tên chương để mở hoặc thu gọn danh sách ván.
2. Ô tìm kiếm trong Mục lục lọc tên chương, tên ván và số thứ tự ván. Có thể nhập tiếng Việt không dấu.
3. **Học tiếp** mở lại ván gần nhất bạn đã xem trong sách.
4. Trong Viewer, breadcrumb thể hiện vị trí theo danh mục, sách và ván. Trên Mobile, vuốt ngang breadcrumb để xem đủ nội dung; chữ không bị cắt giữa từ.
5. Mở **Mục lục** để chọn ván khác. Nút giữa **Ván X/Y ▾** cũng mở Mục lục; `|«` và `»|` lần lượt chuyển tới ván trước/sau trong sách.

## Bàn cờ và chuyển nước

- Trên Mobile, cụm chuyển ván và các nút tiện ích bàn cờ nằm trong thanh công cụ phía trên bàn cờ, không phủ lên mặt bàn.
- Chạm chỉ số nước đi, ví dụ **0 / 12 ▾**, để mở dải nước đi ngang; chọn một nước để nhảy tới vị trí đó. Dùng các nút tiến/lùi nước hoặc thanh tiến độ khi có để duyệt ván.
- Trên Desktop, các nút chuyển ván nằm cạnh tiêu đề Viewer; bố cục bàn cờ và các bảng phụ được sắp theo cột.

## Sơ đồ biến trận

- Mở tab **Biến trận** trên Mobile hoặc bảng **SƠ ĐỒ BIẾN TRẬN** trên Desktop. Ở chế độ thường, dùng **PNG** để tải sơ đồ toàn bộ nhánh, nút phần trăm và `−`/`+` để thu phóng, hoặc nút phóng to để vào Full Zoom.
- Trong Full Zoom, kéo để pan; dùng cuộn chuột hoặc thao tác chụm/mở hai ngón để zoom. **Vừa khung** thu toàn bộ sơ đồ vào khung nhìn, còn **Về nút hiện tại** đưa vị trí nước đang xem vào trọng tâm.
- Đóng Full Zoom bằng **✕ Đóng**, phím `Esc` hoặc nút Back của trình duyệt/điện thoại. Nếu đang mở một lớp phủ như Mục lục, Back đóng lớp phủ trước.
- Mở/đóng Full Zoom được ghi vào lịch sử điều hướng riêng; Back khi đang Full Zoom đóng sơ đồ trước, không rời khỏi trang ván cờ.

## Điều hướng và nút Back

- Khi chuyển giữa các ván trong cùng một sách bằng `|«` hoặc `»|`, Viewer thay địa chỉ hiện tại (`replaceState`) nên Back không phải đi ngược qua từng ván vừa xem.
- Mở một ván từ trang Mục lục tạo bước điều hướng (`pushState`). Back quay lại mục trước đó theo lịch sử trình duyệt.
- Trên Mobile, breadcrumb có thể trượt ngang; các lớp phủ Mục lục và Full Zoom được đóng trước khi Back quay lại trang trước.
