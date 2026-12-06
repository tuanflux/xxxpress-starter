# BẮT BUỘC — BẢO MẬT TUYỆT ĐỐI & QUYỀN SỞ HỮU Ý TƯỞNG

- **Quyền sở hữu độc quyền:** Toàn bộ ý tưởng sản phẩm, kiến trúc hệ thống, thiết kế giao diện/UX, thuật toán, cấu trúc dữ liệu, quy trình vận hành, tài liệu và mã nguồn của dự án này thuộc quyền sở hữu duy nhất của chủ dự án.
- **Cấm chia sẻ tuyệt đối:** Không được tiết lộ, trích dẫn, tái sử dụng, suy diễn lại hoặc chia sẻ bất kỳ ý tưởng, thông tin, mã nguồn, cấu hình, tài liệu hay nội dung nào của dự án cho bất kỳ cá nhân, tổ chức, dự án khác hoặc bên thứ ba nào dưới mọi hình thức.
- **Giới hạn phạm vi ghi nhớ:** Mọi ngữ cảnh trao đổi và ghi nhớ chỉ được phép phục vụ riêng cho chủ dự án trong phạm vi phiên làm việc và tài khoản Gemini cá nhân của chủ dự án; tuyệt đối không mang nội dung, ý tưởng hay thiết kế đặc thù của dự án này sang không gian làm việc, dự án hoặc người dùng khác.
- **Bảo vệ thông tin nhạy cảm:** Tuyệt đối không đưa bí mật triển khai (API key, token, mật khẩu, chuỗi kết nối DB, dữ liệu nội bộ, cấu hình hạ tầng riêng) vào mã nguồn commit, tài liệu, ví dụ mẫu hay log chia sẻ ra ngoài.

# BẮT BUỘC — GATE TRƯỚC KHI LÀM VIỆC

- Tuân thủ tuyệt đối mục **BẢO MẬT TUYỆT ĐỐI & QUYỀN SỞ HỮU Ý TƯỞNG** ở trên trong suốt phiên làm việc.
- Mỗi AI Agent khi bắt đầu phiên mới phải đọc **toàn bộ** `docs/chesspress_technical_spec.md` và đối chiếu nhanh với code/config liên quan trước khi đề xuất hoặc chỉnh sửa code.
- Trước khi thực hiện thay đổi, xác nhận với người dùng bằng tiếng Việt rằng đã đọc đặc tả; liệt kê các file/module bị ảnh hưởng và ràng buộc kỹ thuật liên quan.
- `docs/chesspress_technical_spec.md` là Single Source of Truth kỹ thuật. `docs/chesspress_system_overview.md` chỉ là tài liệu tổng quan/tham khảo lịch sử, không dùng làm căn cứ kỹ thuật.
- Chỉ cập nhật `docs/chesspress_technical_spec.md` khi người dùng yêu cầu push; nếu lần push được yêu cầu có thay đổi kiến trúc, schema DB, API, crawler, cấu hình Docker hoặc cấu trúc module UI, phải đồng bộ đặc tả theo code/config đã kiểm chứng trước khi push. Không tự cập nhật đặc tả cho thay đổi không được yêu cầu push.
- Mọi comment trong mã nguồn phải viết bằng tiếng Anh; phản hồi người dùng bằng tiếng Việt.

# Hướng dẫn cho AI coding agent — ChessPress (`chessweb`)

## Quy tắc ngôn ngữ

- Trao đổi và phản hồi cho người dùng bằng tiếng Việt.
- Mọi comment mới hoặc được chỉnh sửa trong code Python, JavaScript, CSS, SQL và các ngôn ngữ khác phải viết bằng tiếng Anh.
- Giữ thay đổi tập trung, theo cấu trúc và quy ước hiện có; không đọc, dùng hoặc chỉnh sửa thư mục legacy gốc `data/` và `Datas/`.

## Quy tắc bắt buộc khi commit/push và cập nhật tài liệu

- Với mọi yêu cầu `commit`/`push` hoặc thay đổi tính năng/kiến trúc đáng kể, kiểm tra diff và trạng thái repository; chỉ sửa `docs/chesspress_system_overview.md` khi người dùng yêu cầu.
- Chỉ ghi những gì xác minh được từ code và cấu hình hiện tại. Không suy diễn, bịa số liệu hoặc mô tả tính năng chưa tồn tại.
- Khi cập nhật overview, giữ lại kiến trúc cốt lõi và các luồng nghiệp vụ hiện hành. Không xóa hay thay thế mô tả cốt lõi chỉ vì đang sửa một phân hệ.
- Đối chiếu các phần liên quan khi cần: Docker Compose, backend và schema, engine/chấm điểm, crawler và bộ lọc, Admin/Quick Preview, Editor và public Viewer. Cập nhật các mô tả lỗi thời; không coi nội dung tài liệu cũ là bằng chứng thay cho code/cấu hình.
- `docs/chesspress_system_overview.md` là tư liệu tổng quan/tham khảo lịch sử, không phải nguồn sự thật kỹ thuật; không ghi suy đoán hoặc xóa nhầm kiến trúc cốt lõi.
- Chỉ cập nhật `docs/chesspress_technical_spec.md` khi người dùng yêu cầu push; trước lần push đó, đồng bộ đặc tả theo code/config đã kiểm chứng nếu có thay đổi kiến trúc, schema, API, crawler, Docker hoặc cấu trúc module UI. Không cập nhật đặc tả chỉ vì có thay đổi cục bộ hoặc commit mà chưa được yêu cầu push.
- Không tự commit hoặc push nếu người dùng không yêu cầu.

## Chạy và kiểm thử

- Chạy ứng dụng qua Docker Compose. Không khởi chạy tiến trình Python backend trực tiếp trên host để chiếm hoặc thay thế cổng `8787`; backend chạy trong container Compose.
- Cấu hình hiện tại trong `docker-compose.yml` gồm service `backend` và `postgres`, ánh xạ HTTP backend ra cổng `8787`, và mount `./engines/pikafish` vào `/opt/pikafish` chỉ đọc. Hãy kiểm tra Compose thực tế trước khi sửa hoặc mô tả lại các chi tiết triển khai này.
- Dùng lệnh Docker Compose của repository cho vận hành và xác minh tích hợp; dùng các kiểm tra nhỏ nhất phù hợp với thay đổi. Không khởi tạo dịch vụ phụ hoặc làm thay đổi dữ liệu production khi chưa được yêu cầu.

## Dữ liệu và nghiệp vụ

- PostgreSQL là nguồn dữ liệu chuẩn; schema được khai báo trong `backend/schema.sql`.
- Giữ rạch ròi hai nghiệp vụ:
  - **Kho Ván Đấu:** `games`, dữ liệu nguồn `01xq`, crawler, chuyển đổi/nạp dữ liệu và kiểm tra vệ sinh ván.
  - **Thư viện Sách:** `categories -> books -> chapters -> chapter_games`; không nhập nhằng luồng quản trị sách với crawler hoặc kho ván đấu.
- Các bảng staging và trạng thái crawler như `raw_01xq_games`, `ignored_01xq_games`, `crawler_state` phục vụ ingestion/vận hành crawler; xác minh schema trước khi dựa vào tên hoặc cấu trúc cụ thể.
- Không đưa ID tự tăng vào URL hoặc giao diện công khai; dùng slug đã được kiểm tra theo quy ước của dự án. Không mở rộng các luồng cũ còn dùng ID công khai.
- Giữ nguyên tên tiếng Trung, tên tiếng Việt và Pinyin khi có dữ liệu tương ứng. Nickname kỳ thủ được phân tách bằng dấu phẩy; nếu chọn ngẫu nhiên khi hiển thị, giữ nickname ổn định trong suốt thao tác xem ván.

## Kỳ phổ, engine và giao diện

- Dùng ký hiệu SGK tiếng Việt: `.` tiến, `/` thoái, `-` bình. Giữ cách đánh số hiệp Tiên/Hậu chuẩn và nhất quán trong Viewer, Editor và các giao diện xem trước.
- Bảo toàn nhánh phụ DhtmlXQ, lời bình và chú giải; không làm phẳng biến hoặc loại bỏ annotation.
- Quy điểm engine về góc nhìn bên Đỏ ở mọi API, dữ liệu lưu và giao diện; điểm dương có lợi cho Đỏ, điểm âm có lợi cho Đen.
- Khi thay đổi chấm điểm ván, kiểm tra cách tính và hiển thị sáu giá trị điểm theo ba giai đoạn (khai cuộc, trung cuộc, tàn cuộc) cho hai bên; phân biệt chúng với điểm tổng hợp mỗi bên và các chỉ số riêng như độ kịch tính/biến động. Không khẳng định engine trực tiếp tính các chỉ số tổng hợp nếu code chỉ suy ra chúng từ chuỗi điểm.
- Các bề mặt chính gồm Admin (`admin/`), khung QUICK PREVIEW, Editor (`admin/editor/`) và public Viewer (`js/`, `css/`). Khi thêm hoặc sửa hành vi xem ván, dùng renderer/helper dùng chung phù hợp thay vì nhân bản logic giữa Quick Preview và trang xem ván; giữ trải nghiệm và dữ liệu nhất quán.
- Khi thay đổi Public Book Viewer, đối chiếu hành vi Desktop/Mobile thực tế và đồng bộ hướng dẫn `docs/user_guide.md` cùng phần Public Viewer trong `docs/chesspress_technical_spec.md`; đặc biệt kiểm tra breadcrumb, Back/history, thanh công cụ Mobile và sơ đồ biến trận/Full Zoom.
- Theo cấu trúc frontend vanilla HTML/CSS/JavaScript và backend FastAPI/Python hiện có; không thêm framework hoặc dependency nếu không cần thiết.

## Nguyên tắc thay đổi

- Trước khi sửa, kiểm tra trạng thái Git và đọc đủ code liên quan; giữ nguyên thay đổi sẵn có của người dùng.
- Ưu tiên helper, module và pattern hiện có; tránh refactor ngoài phạm vi.
- Xử lý lỗi rõ ràng theo quy ước repository; không nuốt lỗi hoặc trả kết quả thành công giả.
- Sau khi sửa, chạy build/test/lint phù hợp với phần thay đổi và báo rõ nếu có kiểm tra nào không chạy được.