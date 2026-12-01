# HỒ SƠ TỔNG QUAN HỆ THỐNG: CHESSPRESS (`chessweb`)

**ChessPress** là một **hệ quản trị nội dung chuyên biệt cho Cờ Tướng (Xiangqi CMS — "WordPress của làng cờ")** kết hợp với **phòng biên tập kỳ phổ tương tác (CCBridge-style Studio)** và **đường ống thu thập – chuẩn hóa dữ liệu giải đấu tự động**.

---

## 1. Giá trị Nghiệp vụ & Định vị Sản phẩm (Business Perspective)

Phần lớn các công cụ cờ tướng hiện nay rơi vào một trong hai cực: hoặc là **kho dữ liệu thô** (nhiều ván nhưng tên kỳ thủ/giải đấu lộn xộn tiếng Trung, nước đi lỗi, khó xem trên điện thoại), hoặc là **phần mềm cài máy cục bộ** như CCBridge (mạnh về biên tập rẽ nhánh nhưng bị nhốt trên máy tính, khó chia sẻ và tổ chức thành thư viện học tập trực tuyến).

**ChessPress** giải quyết trọn vẹn khoảng trống giữa hai thế giới đó thông qua 3 trụ cột giá trị:

* **Tách bạch hoàn toàn 2 dòng dữ liệu (Domain Separation):**
  * **Kho Ván Đấu (Tournament Archive):** Tự động hút hàng chục nghìn ván đấu đỉnh cao từ `01xq.com`, tự động dịch tên kỳ thủ/giải đấu/khai cuộc sang tiếng Việt chuẩn, lọc rác, gộp thực thể trùng lặp và chặn ván lỗi.
  * **Thư Viện Kỳ Phổ (Curated Books & Study):** Tổ chức kiến thức cờ bài bản theo cây phân cấp **Danh mục → Sách → Chương → Ván cờ** (Khai cuộc, Trung cuộc, Tàn cuộc) để người học tra cứu như một bộ giáo trình sống.
* **Trải nghiệm "Đọc cờ chuẩn Việt" (Mobile-First & SGK):** Toàn bộ nước đi được chuẩn hóa sang **ký hiệu Sách Giáo Khoa tiếng Việt** (`.` tiến, `/` thoái, `-` bình), hỗ trợ xem nhánh phụ rẽ trực tiếp và lời bình chú rõ ràng trên cả điện thoại lẫn máy tính.
* **Quy trình vận hành chuẩn CMS (WordPress Mindset):** Người biên tập không cần đụng vào code hay câu lệnh SQL để xuất bản một cuốn sách cờ mới, ẩn/hiện nháp, kéo thả sắp xếp chương, hay mở một ván đấu lên bình chú và thẩm định lại bằng engine.

---

## 2. Sơ đồ Kiến trúc Hệ thống

```mermaid
flowchart LR
    subgraph INGEST["1. Thu thập & Nạp dữ liệu"]
        CRAWLER["01xq Crawler Worker<br/>(Docker độc lập)"]
        IMPORTER["PGN / CBL / CCW<br/>& DhtmlXQ Importers"]
    end

    subgraph CORE["2. Lõi Backend & Engine"]
        API["FastAPI Modular API<br/>(57 operations)"]
        DB[("PostgreSQL<br/>(12 bảng, 39 index)")]
        PIKA["Pikafish UCI Engine<br/>(Linux Binary)"]
    end

    subgraph UI["3. Giao diện Web"]
        PUBLIC["Public Xiangqi Viewer<br/>(Mobile-First, SGK, Biến hóa)"]
        ADMIN["Admin Studio (/admin)<br/>(4 Tab CMS & Hygiene)"]
        EDITOR["CCBridge Board Editor<br/>(/admin/editor: Cây biến, FEN, Eval)"]
    end

    CRAWLER --> DB
    IMPORTER --> API
    API <--> DB
    API <--> PIKA
    API <--> PUBLIC
    API <--> ADMIN
    API <--> EDITOR
```

---

## 3. Cấu trúc Kỹ thuật & Các Phân hệ Cốt lõi

Hệ thống được thiết kế theo hướng **tách module rõ ràng**, tránh phình file nguyên khối và đảm bảo an toàn dữ liệu khi vận hành lâu dài:

| Phân hệ | Thành phần chính | Chức năng & Đặc điểm nổi bật |
| :--- | :--- | :--- |
| **Thu thập & Nạp dữ liệu** | `xq01_crawler.py` (hỗ trợ tách Docker Worker riêng), `ccbridge_pgn_parser.py`, `pgn_book_importer.py`, `dhtmlxq_*` | Chạy đa chế độ (`backfill` ván cũ, `sync-new` ván mới, `by-players`), đọc trực tiếp định dạng PGN/CBL/CCW/DhtmlXQ, tự dịch tên kỳ thủ/giải đấu/khai cuộc và lưu checkpoint chống mất tiến độ. |
| **Lõi Backend & Dữ liệu** | **FastAPI** (57 API operations tách router) + **PostgreSQL** (12 bảng, 39 index) | Lưu trữ có cấu trúc (`games`, `categories`, `books`, `chapters`, `chapter_games`, `players`, `events`, `openings`, `raw_01xq_games`, `ignored_01xq_games`, `crawler_state`, `pgn_import_logs`), chống trùng lặp bằng `content_hash` và hỗ trợ xóa mềm (soft delete). |
| **Engine Thẩm định** | **Pikafish UCI (Linux Binary)** + `backend/services/pikafish_engine.py` | Chạy nội bộ qua tiến trình giữ sống kèm khóa tuần tự (`asyncio.Lock`), chuẩn hóa điểm ưu thế về góc nhìn quân Đỏ (`+` Đỏ ưu, `-` Đen ưu), xuất top biến gợi ý bằng ký hiệu SGK. |
| **Giao diện Người dùng** | **Public Web App** (`board-renderer.js`, `app.js`, `shell.js`) | Hiển thị bàn cờ sắc nét, duyệt cây kỳ phổ, tra cứu theo kỳ thủ/giải đấu/khai cuộc, xem biến phụ và bình chú mượt mà trên mọi màn hình. |

---

## 4. Chân dung ChessPress Admin Studio (`/admin`) & CCBridge Editor (`/admin/editor`)

Đây là "bộ não vận hành" làm nên sự khác biệt của ChessPress, được chia tách thành **4 Tab quản trị** (mỗi tab một module JS riêng trong `admin/tabs/`) và **1 Phòng biên tập bàn cờ độc lập** (`admin/editor/`):

### 4 Tab Quản trị (`/admin`)
1. **Tab 01 · Nạp Sách / Kỳ Phổ (`tab-import.js`):** Kéo-thả file `.pgn` từ CCBridge, xem trước cấu trúc, chọn hoặc tạo nhanh **Danh mục → Sách → Chương** và ghi log lịch sử nạp bài.
2. **Tab 02 · Cập nhật Ván Đấu (`tab-crawler.js`):** Bảng điều khiển luồng cào `01xq.com`, theo dõi trạng thái tiến độ và log trực tiếp.
3. **Tab 03 · Quản lý Menu & Ván cờ (`tab-library.js`):** Quản trị cây thư viện kiểu WordPress — kéo-thả sắp xếp/đổi cha, bật/tắt trạng thái **Công khai / Nháp**, khóa xóa an toàn, gộp chương, xuất ngược ra `.pgn` / `.zip`, chọn hàng loạt và quản lý **Thùng rác** (khôi phục hoặc xóa vĩnh viễn).
4. **Tab 04 · Kho Ván Đấu & Vệ sinh dữ liệu (`tab-matches.js`):** Bộ lọc chéo đa chiều (ưu tiên năm mới nhất, số ván nhiều nhất), chế độ xoay trục, quét và phát hiện ván lỗi nước đi (`game_hygiene`), gộp kỳ thủ/giải đấu bị trùng, đưa ván hay vào sách và chặn ván rác vào `ignored_01xq_games` để crawler không cào lại. Khung xem nhanh hiển thị thông tin ván theo từng trường, duyệt nước đi, xem đánh giá/đồ thị engine và nhảy thẳng đến nước lỗi.

### Phòng biên tập CCBridge Board Editor (`/admin/editor` & `/admin/editor/{game_id}`)
* **2 Chế độ làm việc:** Chỉnh sửa trực tiếp ván cờ có sẵn (nạp từ DB, sửa và ghi đè an toàn) hoặc **+ Tạo ván mới** từ bàn cờ chuẩn / nhập chuỗi **FEN** để dựng cờ thế, tàn cuộc và chọn vị trí lưu `Danh mục → Sách → Chương`.
* **Cây biến hóa chuẩn kỳ phổ:** Đánh số theo cặp nước Tiên/Hậu (`1.` / `1...`), hiển thị phẳng trên nhánh chính và chỉ thụt bậc thang khi rẽ biến phụ; hỗ trợ **Đôn làm nhánh chính**, xóa nhánh, gắn lời bình chú và nhãn đánh giá (`!`, `?`, `!!`, `??`, `!?`, `?!`).
* **Thẩm định trực tiếp:** Khung Pikafish bên phải hiển thị thanh ưu thế, 3 biến gợi ý ký hiệu SGK và cho phép click đi thẳng biến gợi ý vào cây nước đi.

---

## 5. Định hướng Mở rộng Tương lai (Product Roadmap Ideas)

Với nền móng kiến trúc và dữ liệu hiện tại, ChessPress có thể mở rộng tự nhiên theo 3 hướng sản phẩm giàu giá trị mà không cần đập đi xây lại:

* **Chế độ "Luyện Tàn Cuộc / Giải Cờ Thế tương tác" (Interactive Drills):** Tận dụng kho *Cẩm nang Tàn cuộc* (300 ván) + bộ kiểm tra luật đi + cây biến hóa + Pikafish để xây dựng chế độ ẩn nước đi tiếp theo — người học tự đi quân, hệ thống đối chiếu với cây biến hóa hoặc cho Pikafish đỡ lại.
* **AI Tự động sinh lời bình chú sơ bộ (Auto-Annotator):** Kết hợp điểm số thay đổi đột ngột từ Pikafish (ví dụ nước đi làm tụt > 200 centipawn) để tự động gắn nhãn `?` / `??` và đánh dấu các nước bước ngoặt, giúp người biên tập tập trung bình chú vào đúng 3–4 nước then chốt của cả ván.
* **Đóng gói "Bộ Sách Cờ" xuất bản độc lập:** Từ cấu trúc `Danh mục → Sách → Chương` và khả năng xuất ngược dữ liệu sạch, tạo các trang chuyên đề độc lập (như *Chuyên đề Pháo Đầu Đối Bình Phong Mã*, *Tàn Cuộc Chốt*) để chia sẻ cộng đồng hoặc làm tài liệu huấn luyện có cấu trúc.