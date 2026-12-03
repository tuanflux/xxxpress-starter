# Hướng dẫn chạy kiểm thử giao diện ChessPress (`check_mobile_ui.mjs`)

Script kiểm thử hồi quy giao diện qua Playwright cho `ChessPress` (mặc định trỏ tới `http://localhost:8787`), chia 2 viewport:
- **Mobile:** `393×873` (`isMobile: true`, `hasTouch: true`) -> ảnh lưu tại `tmp-playwright/mobile/`
- **Desktop:** `1440×900` (`isMobile: false`, `hasTouch: false`) -> ảnh lưu tại `tmp-playwright/desktop/`

---

## 1. Câu lệnh chạy nhanh

| Mục đích | Câu lệnh |
| :--- | :--- |
| Chạy cả Mobile + Desktop (ngầm, mặc định) | `node scripts/check_mobile_ui.mjs` |
| Chỉ chạy Mobile (ngầm) | `node scripts/check_mobile_ui.mjs --target mobile` |
| Chỉ chạy Desktop (ngầm) | `node scripts/check_mobile_ui.mjs --target desktop` |
| Chạy Mobile và bật cửa sổ trình duyệt để nhìn | `node scripts/check_mobile_ui.mjs --target mobile --headed` |
| Chạy cả 2 chế độ có mở cửa sổ trình duyệt | `node scripts/check_mobile_ui.mjs --mode=both --headed` |
| Ép chạy ngầm dù có cấu hình khác | `node scripts/check_mobile_ui.mjs --headless` |
| Chỉ định URL khác cổng mặc định | `node scripts/check_mobile_ui.mjs --base-url http://localhost:8787` |
| Xem trợ giúp CLI | `node scripts/check_mobile_ui.mjs --help` |

---

## 2. Danh sách các trường hợp kiểm thử (Test Cases)

### Nhóm Mobile (`393×873`)
1. **`mobile Book default and breadcrumbs`** (`01-book-default.png`)
   - Mở mục Kỳ phổ, ưu tiên bộ sách có tên/slug `Pháo đầu` (hoặc sách đầu tiên có chương chứa ván có biến phụ).
   - Xác nhận thanh đáy chỉ hiển thị 2 nút `[ Rẽ nhánh | Mục lục ]`.
   - Xác nhận có 2 breadcrumb bấm được (tên sách, tên chương), test điều hướng qua lại giữa kệ sách và chương.
   - Xác nhận `#commentPanel` hiển thị nằm dưới `#board` trong `#bookMobileCommentSlot`, không lộ mã khai cuộc (`A43 · ...`) và không tràn ngang.
2. **`mobile Book horizontal move strip`** (`02-book-horizontal-moves.png`)
   - Bấm `#moveCounter` để mở dải kỳ phổ trượt ngang, bấm `#btnNext` 4 lần.
   - Xác nhận có các chip nước đi (`.book-move-chip`) và dải có cuộn ngang (`scrollWidth > clientWidth`).
3. **`mobile Book branch PCB`** (`03-book-pcb-tree.png`)
   - Vào lại chương sách, bấm `#btnNext` 10 lần, mở tab `Rẽ nhánh` (`#bookPcbOverlay`).
   - Chọn một nhánh phụ (`[aria-label*="Biến"]`), xác nhận `#bookPcbScroll` cuộn ngang được và có node đang active (`.book-pcb-choice.is-current`).
4. **`mobile Match default analysis view`** (`04-match-default.png`)
   - Lấy ván đấu có `has_ai_analysis` từ `/api/matches` và mở viewer.
   - Xác nhận tab mặc định là `info` (`Thông tin`), chỉ có 1 đồ thị (`.ai-chart` / `#aiSparkline`) nằm phía trên `#board`, `#sparklineScore` có giá trị và không tràn ngang.
5. **`mobile Match move-list endpoints`** (`05-match-moves-end.png`, `06-match-moves-start.png`)
   - Chuyển sang tab `moves` (`Kỳ phổ`), bấm `#btnEnd` tới nước cuối -> chụp `05-match-moves-end.png`.
   - Bấm `#btnStart` về đầu -> chụp `06-match-moves-start.png`.
   - Xác nhận nước cuối cùng hiển thị trọn vẹn trong `#moveList` và không bị thanh tab đáy che khuất.

### Nhóm Desktop (`1440×900`)
1. **`desktop home and Book chapter`** (`01-book-desktop.png`)
   - Mở `/#/ky-pho`, kiểm tra `#view-shelf` hiển thị và vào được một chương sách có ván cờ, không tràn ngang.
2. **`desktop analyzed Match layout`** (`02-match-desktop.png`)
   - Mở một ván đấu có phân tích AI, xác nhận đồ thị, `#moveList` và `#board` đều hiển thị, nằm gọn trong khung nhìn ngang và không bị tràn ngang.

### Chẩn đoán tự động cuối mỗi lần chạy
- Tổng hợp số lượng `pageerror`, `console.error` và HTTP response status `>= 400` theo từng target[cite: 10].
- Trả về exit code `1` nếu có bất kỳ test case nào `FAIL`[cite: 10].