# ChessPress (`chessweb`) — Đặc tả kỹ thuật chuẩn

> **BẮT BUỘC ĐỌC & ĐỐI CHIẾU:** Mọi AI Agent mới phải đọc trọn tài liệu này và đối chiếu các file nguồn liên quan trước khi đề xuất hoặc sửa code. Đây là **Single Source of Truth (SSoT) kỹ thuật**, được lập từ code/config hiện có. `docs/chesspress_system_overview.md` là tư liệu tổng quan/lịch sử, không phải nguồn sự thật kỹ thuật. Nếu tài liệu này khác code hiện tại, dừng suy luận, kiểm tra code/config và cập nhật đặc tả khi được phép.

> **Ranh giới kiểm chứng:** Các mô tả dưới đây phản ánh repository và lịch sử Git đã khảo sát; không khẳng định trạng thái production, nội dung volume PostgreSQL, hoặc giá trị bí mật trong `.env`. Không đọc thư mục legacy gốc `data/` và `Datas/`.

## 1. Mandatory AI Protocol

1. Đọc toàn bộ `docs/chesspress_technical_spec.md` khi bắt đầu phiên làm việc mới; không chỉ đọc phần có vẻ liên quan.
2. Trước khi đề xuất hoặc thực thi thay đổi, đối chiếu các file code/config liên quan. Trước khi sửa, xác nhận bằng tiếng Việt rằng đã đọc đặc tả, liệt kê file/module bị ảnh hưởng và các ràng buộc kỹ thuật liên quan.
3. Nếu code/config hiện tại mâu thuẫn với đặc tả, code/config là bằng chứng thực tế: không áp dụng máy móc một mô tả đã lỗi thời; nêu mâu thuẫn và cập nhật đặc tả khi yêu cầu cho phép.
4. Chỉ cập nhật đặc tả này khi người dùng yêu cầu push. Trước lần push được yêu cầu đó, nếu thay đổi ảnh hưởng kiến trúc, schema DB, API, crawler, cấu hình Docker hoặc cấu trúc module UI, đồng bộ tài liệu theo code/config đã kiểm chứng. Không tự cập nhật đặc tả cho thay đổi cục bộ hoặc commit chưa được yêu cầu push. Không sửa `docs/chesspress_system_overview.md` nếu không được yêu cầu.
5. Không xem `docs/chesspress_system_overview.md`, các ảnh sơ đồ, hay tài liệu lịch sử khác là căn cứ để xác nhận hành vi hiện tại.
6. Giao tiếp với người dùng bằng tiếng Việt; mọi comment trong mã nguồn viết bằng tiếng Anh.

## 2. Infrastructure & Runtime Constraints

### 2.1 Stack và topology thực tế

| Thành phần | Cấu hình trong repository |
|---|---|
| Backend | FastAPI/Uvicorn, Python 3.12; Docker image dùng `python:3.12-slim`; `Dockerfile` chạy `python -m backend.main`. |
| Database | PostgreSQL `16-alpine`, kết nối qua SQLAlchemy 2 và psycopg 3. |
| Engine | Pikafish UCI executable và NNUE do cấu hình trỏ tới; không build engine trong Dockerfile. |
| Frontend | HTML/CSS/JavaScript vanilla được backend phục vụ từ static mounts; media âm thanh WAV được mount riêng tại `/sounds`. |
| Compose services | Chỉ có `backend` và `postgres`; không có crawler service/container riêng. |

`docker-compose.yml` khai báo backend `chessweb-backend`, PostgreSQL `chessweb-postgres`, `restart: unless-stopped`; backend phụ thuộc healthcheck PostgreSQL thành công. Không khai báo custom network, do đó Compose sử dụng default project network; backend phân giải DB qua hostname service `postgres`.

- HTTP: `${APP_PORT:-8787}:8787`; bên trong container, `APP_HOST=0.0.0.0`, `APP_PORT=8787`.
- PostgreSQL: `${POSTGRES_PORT:-5432}:5432`; dữ liệu nằm trong named volume `chessweb_pg:/var/lib/postgresql/data`.
- Engine mount: `./engines/pikafish:/opt/pikafish:ro`. `PIKAFISH_PATH` mặc định trong Compose là `/opt/pikafish/pikafish`, `PIKAFISH_NNUE_PATH` là `/opt/pikafish/pikafish.nnue`. Mount read-only.
- Compose dựng `DATABASE_URL` cho backend từ `${POSTGRES_USER}`, `${POSTGRES_PASSWORD}`, `${POSTGRES_DB}` và hostname nội bộ `postgres:5432`. Compose cũng truyền các biến PostgreSQL vào service DB.
- PostgreSQL healthcheck chạy `pg_isready`; interval 5 giây, timeout 5 giây, 12 retries, start period 10 giây.
- Backend image copy `backend/`, `admin/`, `css/`, `js/`, `sounds/`, `index.html`; expose 8787. Không có bind mount source code trong Compose hiện tại.
- `backend/main.py` mount `/css`, `/js`, `/sounds` và `/admin-assets` tới các thư mục tĩnh tương ứng trong image.

### 2.2 Biến môi trường

Tên biến được xác nhận trong `.env.example`, Compose và code. Giá trị thực trong `.env` không được ghi vào tài liệu.

| Biến | Nơi dùng / mặc định được xác nhận |
|---|---|
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT` | PostgreSQL/Compose; host port mặc định `5432`. |
| `DATABASE_URL` | SQLAlchemy; Compose backend dựng URL nội bộ từ các biến PostgreSQL thay vì dùng host URL. |
| `APP_HOST`, `APP_PORT` | Uvicorn; mặc định runtime `0.0.0.0:8787`. |
| `PIKAFISH_PATH`, `PIKAFISH_NNUE_PATH` | Đường dẫn engine/NNUE; Compose mặc định lần lượt `/opt/pikafish/pikafish`, `/opt/pikafish/pikafish.nnue`. |
| `PIKAFISH_THREADS` | Mặc định 2; code clamp `1..256`. |
| `PIKAFISH_HASH_MB` | Mặc định 128; code clamp `1..65536`. |
| `PIKAFISH_DEFAULT_MOVETIME_MS` | Mặc định 1500; code clamp `100..300000`. |
| `PIKAFISH_MULTIPV` | Mặc định 3; code clamp `1..3`. |
| `ADMIN_SESSION_SECRET` | Bắt buộc cho Admin auth; tối thiểu 32 ký tự. Không ghi giá trị bí mật vào repository. |
| `ADMIN_COOKIE_SECURE` | Mặc định `auto`; cookie xét `X-Forwarded-Proto` hợp lệ hoặc request URL scheme; các giá trị `0/false/no/off` tắt cờ Secure. |
| `ADMIN_BOOTSTRAP_USERNAME`, `ADMIN_BOOTSTRAP_PASSWORD`, `ADMIN_BOOTSTRAP_DISPLAY_NAME` | Tạo tài khoản admin ban đầu khi `admin_users` chưa có tài khoản; username tối đa 64 ký tự, password tối thiểu 12 ký tự. |

`backend/db.py` load `.env` mà không ghi đè biến đã có trong process; thiếu `DATABASE_URL` gây lỗi runtime. Startup lifespan của FastAPI gọi áp dụng schema trước khi phục vụ request. Không có Alembic hoặc migration framework riêng.

### 2.3 Luật vận hành/debug

- Khởi động ứng dụng bằng Docker Compose; không chạy Python backend trực tiếp trên Windows host để chiếm hoặc thay thế cổng 8787.
- Crawler/importer CLI cần được chạy trong môi trường container phù hợp với cấu hình DB, ví dụ qua service backend, không tùy tiện tạo tiến trình backend host cạnh tranh cổng.
- Các thay đổi source không tự phản ánh vào container đang chạy vì Compose không mount source; rebuild/recreate backend khi cần kiểm chứng container.
- Không suy luận tình trạng live của Docker, DB, engine hay production từ cấu hình trong repository.

Runbook mẫu (các CLI crawler/converter bên dưới chạy trong container `backend`):

```powershell
docker compose up -d --build --force-recreate backend
docker compose logs -f --tail=100 backend
docker compose exec backend python -m backend.crawlers.xq01_crawler --mode sync-new --lookback 1 --limit 1
docker compose exec backend python -m backend.importers.xq01_converter
```

Hai lệnh cuối là ingestion thật: crawler có thể gọi 01xq và ghi staging; converter xử lý staging pending và ghi/cập nhật `games`. Chỉ chạy trên DB phù hợp; không dùng như lệnh kiểm thử an toàn dữ liệu.

### 2.4 Test suite và an toàn DB

- Pytest chạy trên host: `python -m pytest -q tests backend\unittest`. Đây là bộ unit/parser/evaluator/importer; `tests/test_game_hygiene.py` chỉ dùng SQLite `sqlite://` trong bộ nhớ cho các kiểm tra blacklist, không kết nối PostgreSQL.
- Node test chạy trên host: `node --test tests/editor-board.test.js tests/editor-engine.test.js tests/editor-tree.test.js tests/board-effects.test.js tests/public-viewer.test.js`; đây là test logic frontend thuần.
- Các test crawler dùng mock cho fetch/CLI; các test PGN đọc fixture trong `backend/unittest/`. Không test nào trong `tests/` hoặc `backend/unittest/` kết nối PostgreSQL thật hay gọi `apply_schema()` thật. Không có test PostgreSQL integration trong các thư mục này.
- Pytest không được khai báo trong `backend/requirements.txt`; cần có pytest trong môi trường host để chạy lệnh trên. Hai lệnh test không khởi chạy backend.

## 3. Repository & Module Map

```text
docker-compose.yml                 # backend + PostgreSQL services, ports, mounts, env
Dockerfile                         # Python image, dependency install, copied app, entrypoint
.env.example                       # tên biến và giá trị mẫu, không phải secret source
backend/
  main.py                          # FastAPI app, public APIs, startup, static/page routes
  admin.py                         # /api/admin, library/import/crawler/match operations
  db.py                            # dotenv, SQLAlchemy engine, schema application
  schema.sql                       # schema idempotent, ALTERs, indexes, seed taxonomy
  api/admin_editor.py              # editor APIs and editor page/asset routes
  api/admin_kydao.py               # separate Kydao crawler Admin API
  crawlers/xq01_crawler.py          # 01xq HTTP crawler, CLI modes, staging and cursor logic
  crawlers/kydao_crawler.py         # Kydao directory/game fetch, HTML parsing and raw staging
  crawlers/README.md               # crawler invocation/filter/whitelist documentation
  data/kythu.json                  # sole 01xq player whitelist source
  data/*_dict.json                 # event/opening/name mapping resources referenced by code
  importers/
    xq01_converter.py              # raw 01xq staging -> normalized games and entities
    kydao_converter.py             # Kydao Base64/move conversion -> normalized games
    ccbridge_pgn_parser.py         # PGN parsing, variations/comments and board setup
    pgn_book_importer.py           # parsed PGN -> games and book/chapter associations
    dhtmlxq_json_importer.py        # DhtmlXQ JSON import code
    dhtmlxq_pgn_exporter.py         # DhtmlXQ game -> PGN export
    game_hygiene.py                # move/game validation used by match hygiene flow
    sgk_notation.py                 # Vietnamese SGK move notation
    opening_translator.py           # opening taxonomy/translation logic
    event_translator.py             # event name mapping/normalization
    player_translator.py            # player name mapping/normalization
    fix_player_names.py             # player-name maintenance utility
    prune_unknown_games.py          # unknown-game maintenance utility
  services/
    kydao_crawl_service.py          # Kydao list-page crawl modes, import orchestration and status
    kydao_directory_service.py      # Kydao player-directory crawl, player upsert and checkpoints
    pikafish_engine.py              # UCI process lifecycle and direct FEN analysis
    game_evaluator.py               # batch match evaluation and summary metrics
  unittest/                         # importer/converter unit-test support
admin/
  index.html                        # Admin UI and Quick Preview markup
  login.html                        # Admin login page
  admin.js                          # frontend module entrypoint
  admin-core.js                     # shared API/DOM/dialog/state services and tab dispatch
  admin-access.js                   # session display/logout and role-aware Admin UI access
  admin.css                         # base admin styling
  cms.css                           # CMS, users and site-menu styles
  admin-wide.css                    # wide layout, match table, filters and drawer styles
  match-preview.js                  # QUICK PREVIEW behavior
  tabs/
    tab-import.js                    # PGN import/history UI
    tab-crawler.js                   # crawler controls/status UI
    tab-kydao.js                     # Kydao directory/game crawl controls and checkpoint UI
    tab-library.js                   # book/library management UI
    tab-matches.js                   # 01xq match hygiene/filter/evaluation UI
    tab-site-menu.js                 # main site-menu management
    tab-users.js                     # Admin user management
  editor/
    index.html                       # separate board editor page
    editor.js                        # editor orchestration and API calls
    editor-board.js                  # board setup/interaction logic
    editor-tree.js                   # move tree, branches, annotations
    editor-engine.js                 # editor engine interaction
    editor.css                       # editor styling
js/
  app.js                            # public viewer/catalog page application
  shell.js                          # public navigation, filters and shared page behavior
  pcb_tree.js                       # shared Book branch-PCB renderer and camera interactions
  board-renderer.js                 # shared move parser, positionAt and board rendering
  board-animator.js                 # lightweight move/capture animations shared by Viewer and Editor
  board-effects-ui.js               # sound/motion preferences, board flip and responsive controls
  sound-manager.js                  # shared WAV preload, Web Audio playback and fallback
  xiangqi-rules.js                  # shared Xiangqi attack/check rules for Editor and move effects
  eval-analysis.js                  # shared evaluation chart/table and chart-to-ply mapping
  move-tactical-classifier.js       # Red-relative tactical labels from adjacent evaluated plies
css/
  style.css                         # public site styling
  board-renderer.css                # shared board styling
  eval-analysis.css                 # evaluation/chart styling
sounds/                             # eight WAV assets served at /sounds/{name}.wav
tests/                              # pytest and Node tests for crawler, evaluator, editor, import
```

`backend/data/kythu.json` is the whitelist source used by crawler. The `dhtmlxq_json_importer.py` source references a legacy `Datas` path, but no contents of root `Datas/` were inspected and it is not part of this audit. Do not treat legacy root `data/` or `Datas/` as source material.

## 4. Database Schema & Data Flow

### 4.1 Schema execution

`backend/schema.sql` is the only SQL schema/migration file found. `backend/db.py::split_sql()` skips comment lines starting with `--`, buffers lines, and ends a statement when the current line ends with `;`; this is a line-based splitter, not a SQL parser. `apply_schema()` executes statements sequentially in one SQLAlchemy transaction and app startup invokes it. The schema uses `CREATE TABLE/INDEX IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, and idempotent `INSERT ... ON CONFLICT`. No declarative ORM model or Alembic history was found. New DDL must remain compatible with repeated startup application and must not contain internal semicolon-terminated statements; see the warning in Section 10.

### 4.2 Tables and key columns

Column lists below describe the final schema after all `ALTER TABLE` statements in `backend/schema.sql`.

| Table | Columns (type; `*` = PK; `FK` shown inline) | Unique/check/index notes |
|---|---|---|
| `categories` | `id BIGSERIAL*`; `parent_id BIGINT FK -> categories.id ON DELETE CASCADE`; `menu_group TEXT NOT NULL`; `name TEXT NOT NULL`; `slug TEXT NOT NULL`; `description TEXT NOT NULL`; `sort_order INTEGER NOT NULL`; `is_active BOOLEAN NOT NULL`; `is_published BOOLEAN NOT NULL` | `slug` unique. Indexes `categories_parent_idx(parent_id)`, `categories_menu_group_idx(menu_group,sort_order)`. |
| `site_menu_items` | `id BIGSERIAL*`; `parent_id BIGINT FK -> site_menu_items.id ON DELETE CASCADE`; `source_category_id BIGINT FK -> categories.id ON DELETE SET NULL`; `source_book_id BIGINT FK -> books.id ON DELETE SET NULL`; `is_clickable BOOLEAN NOT NULL`; `label TEXT NOT NULL`; `href TEXT NOT NULL`; `purpose TEXT NOT NULL`; `sort_order INTEGER NOT NULL`; `is_published BOOLEAN NOT NULL`; `created_at TIMESTAMPTZ NOT NULL`; `updated_at TIMESTAMPTZ NOT NULL` | Checks label length 1..100, `sort_order >= 0`; clickable links require a 2..500-character destination, while holders may use `''` or `#` (or retain a valid destination). Indexes: `(parent_id,sort_order,id)`, unique `(source_category_id,COALESCE(parent_id,0))` when source category exists, and unique `(source_book_id,COALESCE(parent_id,0))` when source book exists. Menu API validates a maximum of three levels and prevents parent cycles. |
| `site_menu_seed_state` | `id SMALLINT*`; `seeded BOOLEAN NOT NULL` | Check `id=1`; records whether the initial site menu has been seeded so later schema application does not recreate deleted menu entries. |
| `site_menu_kypho_seed_state` | `id SMALLINT*`; `seeded BOOLEAN NOT NULL` | Check `id=1`; one-time state for copying the existing `categories.menu_group='ky_pho'` tree under the public `Kỳ phổ` menu item. Copied menu rows retain source category IDs, hierarchy, order and publication state; later schema startup does not overwrite menu edits or deletions. |
| `site_menu_kypho_books_seed_state` | `id SMALLINT*`; `seeded BOOLEAN NOT NULL` | Check `id=1`; one-time state for adding already-published Kỳ phổ books that have a published chapter beneath their corresponding imported category menu items. Existing `(source_book_id,parent_id)` placements are preserved and later schema startup does not reseed them. |
| `admin_users` | `id BIGSERIAL*`; `username TEXT NOT NULL`; `display_name TEXT NOT NULL`; `role TEXT NOT NULL`; `is_active BOOLEAN NOT NULL`; `password_hash TEXT NOT NULL`; `created_at TIMESTAMPTZ NOT NULL`; `updated_at TIMESTAMPTZ NOT NULL`; `last_login_at TIMESTAMPTZ` | Role check `admin`, `editor` or `viewer`; unique case-insensitive index on `lower(username)`. |
| `admin_sessions` | `id BIGSERIAL*`; `user_id BIGINT NOT NULL FK -> admin_users.id ON DELETE CASCADE`; `token_hash TEXT NOT NULL`; `expires_at TIMESTAMPTZ NOT NULL`; `created_at TIMESTAMPTZ NOT NULL`; `last_seen_at TIMESTAMPTZ NOT NULL` | Unique `token_hash`; indexes on expiry and user. Only a token fingerprint is persisted. |
| `books` | `id BIGSERIAL*`; `category_id BIGINT NOT NULL FK -> categories.id`; `title TEXT NOT NULL`; `slug TEXT NOT NULL`; `author TEXT`; `description TEXT NOT NULL`; `cover_url TEXT`; `sort_order INTEGER NOT NULL`; `created_at TIMESTAMPTZ NOT NULL`; `is_published BOOLEAN NOT NULL` | `slug` unique. Indexes `books_category_idx(category_id,sort_order)`, `books_title_idx(title)`. |
| `chapters` | `id BIGSERIAL*`; `book_id BIGINT NOT NULL FK -> books.id ON DELETE CASCADE`; `title TEXT NOT NULL`; `slug TEXT NOT NULL`; `sort_order INTEGER NOT NULL`; `source_filename TEXT`; `is_published BOOLEAN NOT NULL` | Unique `(book_id,slug)`. Index `chapters_book_idx(book_id,sort_order)`. |
| `players` | `id BIGSERIAL*`; `name TEXT NOT NULL`; `aliases JSONB NOT NULL`; `country TEXT`; `title TEXT`; `elo INTEGER`; `bio TEXT`; `pinyin TEXT`; `nickname TEXT`; `name_verified BOOLEAN NOT NULL`; `slug TEXT` | Unique partial-by-null behavior via unique index `players_slug_uidx(slug)` (multiple nulls permitted). |
| `events` | `id BIGSERIAL*`; `name TEXT NOT NULL`; `aliases JSONB NOT NULL`; `year INTEGER`; `location TEXT`; `slug TEXT`; `name_cn TEXT`; `name_verified BOOLEAN NOT NULL` | Unique index `events_slug_uidx(slug)` (multiple nulls permitted). |
| `openings` | `id BIGSERIAL*`; `ecco_code TEXT`; `name_vi TEXT`; `name_cn TEXT`; `moves_prefix TEXT`; `category TEXT`; `sub_category TEXT`; `name_verified BOOLEAN NOT NULL` | Partial unique `openings_ecco_code_uidx(ecco_code)` for non-null, non-empty values. |
| `games` | `id BIGSERIAL*`; `slug TEXT NOT NULL`; `title TEXT NOT NULL`; `game_type TEXT NOT NULL`; `event_id BIGINT FK -> events.id`; `red_player_id BIGINT FK -> players.id`; `black_player_id BIGINT FK -> players.id`; `red_player_raw TEXT`; `black_player_raw TEXT`; `round_name TEXT`; `played_year INTEGER`; `played_date_text TEXT`; `result TEXT NOT NULL`; `opening_id BIGINT FK -> openings.id`; `initial_fen TEXT`; `mainline_moves TEXT`; `moves_data JSONB NOT NULL`; `total_main_moves INTEGER NOT NULL`; `has_variations BOOLEAN NOT NULL`; `has_comments BOOLEAN NOT NULL`; `source_type TEXT NOT NULL`; `source_ref TEXT`; `is_published BOOLEAN NOT NULL`; `content_hash TEXT NOT NULL`; `editor_tree JSONB`; `editor_meta JSONB NOT NULL`; `created_at TIMESTAMPTZ NOT NULL`; `updated_at TIMESTAMPTZ NOT NULL`; `ai_analysis JSONB`; `excitement DOUBLE PRECISION`; `volatility DOUBLE PRECISION`; `deleted_at TIMESTAMPTZ`; `deleted_from_chapter_id BIGINT`; `deleted_from_path TEXT NOT NULL`; `hygiene_status TEXT NOT NULL`; `hygiene_issues JSONB NOT NULL` | Unique `slug` and `content_hash`; checks `game_type IN ('ky_pho','thuc_chien','bai_tap')`, `result IN ('red_win','black_win','draw','unknown')`. `deleted_from_chapter_id` is not declared as an FK. Indexes listed below. |
| `chapter_games` | `chapter_id BIGINT NOT NULL FK -> chapters.id ON DELETE CASCADE`; `game_id BIGINT NOT NULL FK -> games.id ON DELETE CASCADE`; `sort_order INTEGER NOT NULL` | Composite PK `(chapter_id,game_id)`; index `chapter_games_game_idx(game_id)`. |
| `pgn_import_logs` | `id BIGSERIAL*`; `game_id BIGINT FK -> games.id ON DELETE SET NULL`; `chapter_id BIGINT FK -> chapters.id ON DELETE SET NULL`; `category_name TEXT NOT NULL`; `book_name TEXT NOT NULL`; `chapter_name TEXT NOT NULL`; `filename TEXT NOT NULL`; `title TEXT NOT NULL`; `status TEXT NOT NULL`; `main_moves_count INTEGER NOT NULL`; `variations_count INTEGER NOT NULL`; `viewer_url TEXT NOT NULL`; `pipeline_log JSONB NOT NULL`; `created_at TIMESTAMPTZ NOT NULL` | Check `status IN ('success','error')`. Indexes on `game_id`, `(chapter_id,created_at DESC)`, `(created_at DESC)`. |
| `raw_01xq_games` | `source_id BIGINT*`; `comm_id TEXT`; `game_json JSONB NOT NULL`; `analysis_json JSONB`; `convert_status TEXT NOT NULL`; `convert_error TEXT`; `fetched_at TIMESTAMPTZ NOT NULL`; `converted_at TIMESTAMPTZ` | Check `convert_status IN ('pending','converted','failed','skipped')`. Indexes on `comm_id`, `convert_status`. |
| `raw_kydao_games` | `source_ref TEXT*`; `game_json JSONB NOT NULL`; `convert_status TEXT NOT NULL`; `convert_error TEXT`; `fetched_at TIMESTAMPTZ NOT NULL`; `converted_at TIMESTAMPTZ` | Check `convert_status IN ('pending','converted','failed','duplicate')`; index on `convert_status`. The opaque Kydao game ID is the source key. |
| `kydao_crawl_state` | `state_key TEXT*`; `scope TEXT NOT NULL`; `directory_filter TEXT NOT NULL`; `directory_page INTEGER NOT NULL`; `directory_index INTEGER NOT NULL`; `current_player_id TEXT`; `current_player_name TEXT`; `completed BOOLEAN NOT NULL`; `meta JSONB NOT NULL`; `updated_at TIMESTAMPTZ NOT NULL` | Scope is `directory` or `selected`; directory filter is `vietnam`, `champions` or `all`. Stores directory cursor and target signature. |
| `kydao_crawl_players` | `scope TEXT NOT NULL`; `directory_filter TEXT NOT NULL`; `kydao_player_id TEXT NOT NULL`; `profile_url TEXT NOT NULL`; `player_name TEXT NOT NULL`; `nickname TEXT`; `player_id BIGINT FK -> players.id ON DELETE SET NULL`; `expected_games INTEGER`; `status TEXT NOT NULL`; `last_game_page INTEGER NOT NULL`; `games_processed INTEGER NOT NULL`; `updated_at TIMESTAMPTZ NOT NULL` | Composite PK `(scope,directory_filter,kydao_player_id)`; status is `pending`, `in_progress` or `completed`; index on `(scope,directory_filter,status,updated_at)`. |
| `kydao_failed_games` | `id BIGSERIAL*`; `source_ref TEXT NOT NULL`; `game_url TEXT`; `player_context TEXT`; `player_name TEXT`; `stage TEXT NOT NULL`; `error_type TEXT NOT NULL`; `error_message TEXT NOT NULL`; `retry_count INTEGER NOT NULL`; `status TEXT NOT NULL`; `created_at TIMESTAMPTZ NOT NULL`; `updated_at TIMESTAMPTZ NOT NULL` | Unique `source_ref`; stage is `fetch_detail`, `convert`, `resolve_player` or `import`; status is `pending_review`, `retried_ok` or `ignored`; indexed by `(status,updated_at)`. |
| `ignored_01xq_games` | `source_game_id BIGINT*`; `reason TEXT NOT NULL`; `rejected_at TIMESTAMPTZ NOT NULL` | Primary key prevents duplicate blacklist entries. |
| `crawler_state` | `source_name TEXT*`; `newest_id BIGINT`; `oldest_id BIGINT`; `last_run_at TIMESTAMPTZ`; `meta JSONB NOT NULL` | Primary key `source_name`; `meta` stores crawler progress, including per-player cursors. |

Common defaults include empty descriptions, active/published flags, JSONB empty arrays/objects, and timestamps set to `now()` as declared in SQL. Indexes on `games`: `games_title_idx(title)`, `games_played_year_idx(played_year)`, `games_event_idx(event_id)`, `games_red_player_idx(red_player_id)`, `games_black_player_idx(black_player_id)`, `games_excitement_idx(excitement)`, partial `games_deleted_at_idx(deleted_at) WHERE deleted_at IS NOT NULL`, partial `games_hygiene_status_idx(hygiene_status) WHERE source_type='01xq'`, and partial unique `games_kydao_source_ref_uidx(source_ref) WHERE source_type='kydao' AND source_ref IS NOT NULL`. Several FK indexes are declared separately as above; there are no additional constraints unless listed in `schema.sql`.

### 4.3 Logical separation and flow

**Kho Ván Đấu / 01xq**

1. `xq01_crawler.py` fetches source data and stages raw JSON/analysis in `raw_01xq_games`; crawler progress is stored in `crawler_state`. `ignored_01xq_games` is an administrator blacklist.
2. `xq01_converter.py` selects eligible staging rows, translates/matches players, events and openings, converts source coordinates/moves into DhtmlXQ data, and creates/reuses normalized rows.
3. Converter deduplication checks 01xq `source_ref` and a SHA-256 `content_hash` derived from initial board/moves; `games.content_hash` is unique. Staging status transitions to `converted`, `failed`, or `skipped`.
4. `game_hygiene.py`/Admin scans update `games.hygiene_status` and `games.hygiene_issues`. Its CLI defaults to dry-run; `--apply` safely unpublishes active 01xq games whose mainline contains invalid moves while retaining move data and recording hygiene issues. Admin trash/restore/purge separately manage soft deletion and the 01xq blacklist.
5. Optional batch evaluation stores red-perspective analysis in `games.ai_analysis`, with summary fields in `games.excitement` and `games.volatility`.
6. `/api/matches` and its filters expose list summaries; `/api/matches/{slug}` supplies move data to public Viewer/Quick Preview.

**Kho Ván Đấu / kydao.net**

1. `kydao_crawler.py` fetches the `/van-dau?page=N` listing or the `/ky-thu`, `/ky-thu/ky-vuong`, and `/ky-thu/tat-ca` directories and stages listing/detail payloads in the separate `raw_kydao_games` table. Directory profile pages use `/ky-thu/<name>/<id>` or `/ky-vuong/<name>/<id>` and paginate games with `?page=N`.
2. Directory parsing separates a leading quoted nickname (straight or curly quotes) from the clean player name. Player upsert matches names/aliases and reuses an existing `players.id`; it fills an empty nickname and an empty country only when the corresponding source supplies a value. It does not replace existing identity fields.
3. `kydao_converter.py` removes the opaque `source_ref` inserted into Base64 `strMoveList` at the `StartBoard` salt offset, verifies the bytes at that offset, decodes UTF-8, and converts Vietnamese move notation to the same four-digit DhtmlXQ coordinates/initial-position slots used by the internal format. If the offset is absent, it falls back to removing the source ID by value. Source-piece selection checks legal source/destination moves and notation hints, including disambiguation for multiple Advisors/Elephants with matching paths.
4. The converter maps raw player names through database and `kythu.json` names/aliases. It normalizes Han characters from simplified/traditional forms with OpenCC and checks Han-name candidates before Vietnamese/Pinyin matching; if a Han key has several candidates, a unique verified profile wins, then an exact localized name included alongside the Han text can narrow the candidates. Genuine ambiguity remains an error rather than choosing an arbitrary profile. On successful Kydao import, a non-canonical Vietnamese source spelling is added to that player's `aliases`; the import does not overwrite `name`, `pinyin`, `country` or `name_verified`. 01xq translation skips verified rows, and its converter preserves verified identity fields while adding a missing source alias.
5. Imported rows share `games`, `players`, and `events` with other sources but use `source_type='kydao'`; the opaque game ID is stored as `source_ref` and protected by a source-specific unique index. Kydao raw staging and crawl checkpoints are separate from 01xq staging/state.
6. `kydao_crawl_state` stores a directory cursor per selected/directory scope and directory filter. `kydao_crawl_players` stores each source profile, internal player link, expected/processed game counts, status, and last completed game page. A stopped/failed run resumes from persisted directory/player checkpoints; known `source_ref` values are skipped before fetching game detail pages. Fetch requests for detail/list pages retry transient network errors and HTTP 408/429/5xx up to three attempts.
7. A failed game is recorded/upserted by `source_ref` in `kydao_failed_games` with its URL, player context, stage, error and retry count. A failed listing does not block later games on the same page; completed profile pages advance their checkpoint, while failed page fetches keep the current page for Resume.

**Thư viện Sách**

1. PGN upload/parser/import creates or reuses `games` and writes `chapter_games` links under the `categories -> books -> chapters` hierarchy.
2. `chapter_games` defines chapter membership and order; game data is not stored inside the category hierarchy.
3. Admin publish/reorder/move/merge/trash/export and Editor operations update this library domain.
4. Promoting an 01xq match to a book creates a library game copy rather than merging the two workflows.

The two domains share `games` and entity tables where coded, but crawler staging and book membership remain distinct. Do not infer a foreign key or ownership relation that is absent from `schema.sql`.

## 5. Backend API Contract

FastAPI routes are registered in `backend/main.py`, `backend/admin.py` (router prefix `/api/admin`) and `backend/api/admin_editor.py` (prefix `/api/admin/editor`). Inputs and response keys below summarize code; framework validation errors (typically 422) are included only where explicitly verified. The API does not expose a generated OpenAPI schema in this document; consult handlers/models for complete field types and optionality before changing a contract.

**Admin auth boundary:** `protect_admin` in `backend/main.py` validates the HttpOnly session cookie for `/admin*`, `/admin-assets*`, and `/api/admin*`, except `/admin/login`, `/api/admin/auth/login`, and `/api/admin/auth/logout`. Unauthenticated HTML requests redirect with 303; unauthenticated API requests return 401. Read-only `viewer` accounts receive 403 for non-read methods. User and main-menu management routes additionally require role `admin`.

### 5.1 Public API (`backend/main.py`)

| Method and path | Inputs | Response | Side effects/errors |
|---|---|---|---|
| `GET /api/menu/main` | None | `{items:[{label,href,sort_order,is_published,is_clickable,depth,has_children,children}]}`; each child has the same tree shape | Read-only; reads only `site_menu_items`, ordered within each level by `sort_order,id`. Unpublished entries and their descendants are omitted. The public shell renders this tree for all main-navigation items, including Kỳ phổ. |
| `GET /api/menu/ky-pho` | None | `{items}` | Read-only. |
| `GET /api/ky-pho/tree` | None | `{categories}` with nested library/count data | Read-only. |
| `GET /api/ky-pho` | None | `{books}` | Read-only. |
| `GET /api/ky-pho/categories/{slug}` | Path `slug` | `slug,name,description,books` | 404 if category absent. |
| `GET /api/ky-pho/{book_slug}/{chapter_slug}` | Path slugs | `title,bookTitle,games` | 404 if chapter absent. |
| `GET /api/ky-pho/{book_slug}/{chapter_slug}/games/{game_slug}` | Path slugs | `{data:{title,DhtmlXQ:[game_data]}}`; `DhtmlXQ_title` is taken from `games.title` | 404 if game absent. |
| `GET /api/openings/tree` | None | `{categories}`; each category has `name,slug,games_count,ecco_codes,sub_categories`; subcategory has `name,slug,games_count,ecco_codes`; ECCO entry has `ecco_code,name_vi,games_count` | Read-only; counts use practical games (`game_type='thuc_chien'`). |
| `GET /api/matches` | Query: `page=1` (>=1), `limit=20` (1..50), `q=""`, `result=""`, `ecco=""`, `event=""`, `player=""`, `opening_category=""`, `opening_sub_category=""`, `round=""`, `date=""`, `sort=newest` (`newest\|excitement\|moves\|shortest`; unknown values fall back to `newest`) | `page,limit,total,items`; each item has `slug,title,game_type,red_player,black_player,red_player_pinyin,black_player_pinyin,red_player_nickname,black_player_nickname,red_player_slug,black_player_slug,result,played_date_text,event_name,event_slug,round_name,opening,moves_count,excitement,volatility,has_ai_analysis` | Read-only summaries; only published, non-deleted practical games are included. `round` and `date` require a valid public event slug; `round` matches a stored/display prefix, and `date` matches `played_date_text` only when no round was supplied. |
| `GET /api/matches/{slug}` | Path slug (validated 8-character public slug) | `game,data:{title,DhtmlXQ:[...]}` | 404 malformed, unknown, unpublished or deleted slug. AI payload exposed only when recognized top-level `red_scores` exists. |
| `GET /api/events` | Query: `page=1` (>=1), `limit=20` (1..50), `q=""`, `sort=newest`; `games_count` sorts by count then latest date, other values use latest-date order. Search trims input and matches event name/Chinese name/accent-folded Vietnamese name. | `page,limit,total,items`; item keys `slug,name,games_count,latest_date` | Read-only. |
| `GET /api/events/{slug}` | Path slug | `slug,name,games_count,first_date,latest_date` | 404 malformed/unknown slug. |
| `GET /api/players` | Query: `page=1` (>=1), `limit=20` (1..50), `q=""`, `sort=games_count`; `wins` sorts by wins, `name` by name, and `games_count`/unknown values by games count then wins/name. Search trims input and matches name, pinyin, nickname, aliases JSON text and accent-folded name/nickname. | `page,limit,total,items`; item keys `slug,name,pinyin,nickname,games_count,wins,draws,losses` | Read-only. |
| `GET /api/players/{slug}` | Path slug | `slug,name,pinyin,nickname,games_count,wins,draws,losses` | 404 malformed/unknown slug. |
| `POST /api/ky-pho/refresh` | No body | `ok,bookCount,chapterCount` | Count/read operation; no data mutation in handler. |

### 5.2 Admin library, taxonomy and PGN (`backend/admin.py`)

| Method and path | Inputs | Response | Side effects/errors |
|---|---|---|---|
| `GET /api/admin/taxonomy` | None | `{categories}` | Read-only tree. |
| `POST /api/admin/taxonomy` | JSON `type`, optional `name/title`, `parent_id`, `menu_group`, `description` | `type,node` | Inserts category/book/chapter; missing parent 404; invalid type/name 422. |
| `GET /api/admin/library/tree` | None | `{categories}` | Read-only administrative tree. |
| `GET /api/admin/library/games` | Query `category_id,book_id,chapter_id,q,source_type` (`all` or validated source key) | `items,count` | Read-only; category selection remains scoped to `menu_group='ky_pho'`. |
| `PATCH /api/admin/library/{node_type}/{node_id}/publish` | `node_type`, `node_id`; JSON `is_published` | `node_type,id,is_published` | Updates publication; unknown/missing node 404. |
| `POST /api/admin/library/games/publish` | JSON `game_ids,is_published` | `updated,game_ids,is_published` | Bulk publication update; missing game 404. |
| `PUT /api/admin/library/games/{game_id}` | JSON `LibraryNodeUpdate` (`title`/`name`, `sort_order`, optional linked `chapter_id`) | `updated,game_id` | Updates game title and/or order; `chapter_id` must already link to the game. |
| `PUT /api/admin/library/{node_type}/{node_id}` | JSON `LibraryNodeUpdate` | `updated,node_type,id` or `updated,game_id` | Updates library node; missing/invalid node 404/422. |
| `POST /api/admin/library/node-drop` | JSON source/target type and IDs, `position=inside\|before\|after` | `moved,node_type,id` | Reorders/moves; validates sibling types, cycles and slug conflicts. |
| `POST /api/admin/library/games/reorder` | JSON `chapter_id,ordered_game_ids` | `reordered,chapter_id` | Rewrites chapter order; 404 unless all games are active chapter members. |
| `POST /api/admin/library/chapters/{source_id}/merge` | JSON `target_chapter_id,delete_source=false` | `merged,source_chapter_id,target_chapter_id,source_deleted` | Merges membership; 422 same chapter; 404 missing/non-library chapter. |
| `GET /api/admin/library/chapters/{chapter_id}/export-pgn` | Path chapter ID | PGN file | Read/export; 404 missing chapter. |
| `GET /api/admin/library/books/{book_id}/export-zip` | Path book ID | ZIP file with chapter PGNs | Read/export; 404 missing book. |
| `DELETE /api/admin/library/{node_type}/{node_id}` | Path node type/ID | `deleted` and deletion counts | Category/book/chapter; rejects children/active games with 409; missing/unsupported 404. |
| `POST /api/admin/library/games/move` | JSON `game_ids` (1..500), target chapter | `moved,game_ids,target_chapter_id` | Relinks games and updates import logs. |
| `POST /api/admin/library/games/delete` | JSON `game_ids`, optional `chapter_id` | `trashed,game_ids` | Soft-deletes active library games, saves previous path, removes chapter links. |
| `GET /api/admin/library/games/trash` | Optional query `q` | `items,count` | Read-only trash. |
| `GET /api/admin/library/games/trash/count` | None | `{count}` | Read-only count. |
| `POST /api/admin/library/games/trash/restore` | JSON `game_ids`, optional target chapter | `restored,game_ids` | Restores; 404 missing; 409 when old chapter is gone and no target supplied. |
| `POST /api/admin/library/games/trash/permanent-delete` | JSON `game_ids` | `permanently_deleted,game_ids` | Deletes PGN games; non-PGN rows are restored instead of permanently deleted. |
| `POST /api/admin/library/games/trash/purge` | Optional JSON `game_ids` | `permanently_deleted,game_rows_deleted` | Omitted IDs purge all trash; non-PGN handling follows handler logic. |
| `POST /api/admin/import-pgn` | Multipart: required `chapter_id`, `dry_run=true` by default, 1..10 `.pgn` files; combined max 20 MiB | Import result; dry-run includes `dry_run,games,count`; commit path includes `dry_run,count,replaced,games,errors` | Parses and imports/logs; 413 limits, 422 invalid/empty files, 404 missing chapter. |
| `GET /api/admin/import-history` | Query `q,status=all\|success\|error,chapter_id,page,page_size` (`page_size` 1..100) | `items,page,page_size,total,pages` | Read-only; invalid status 422. |
| `GET /api/admin/import-history/{history_id}/log` | Path history ID | `available,message` for legacy; otherwise `available,id,pipeline_log` | 422 invalid ID; 404 missing modern record. |
| `DELETE /api/admin/import-history/{history_id}` | Path history ID | `deleted` | Removes import record/link and eligible orphan PGN game; 422 invalid ID, 404 missing. |

Library game-title updates persist the normalized title to `games.title` and matching PGN import logs. The public chapter-game endpoint copies that title into `DhtmlXQ_title` without mutating the stored `moves_data`.

### 5.3 Admin crawler and match archive (`backend/admin.py`)

| Method and path | Inputs | Response | Side effects/errors |
|---|---|---|---|
| `GET /api/admin/crawler/status` | Optional query `after` event cursor | `running,mode,started_at,finished_at,error,stats,logs` | Read-only snapshot. |
| `GET /api/admin/crawler/players-status` | None | `count,players` | Reads whitelist/DB; 500 if roster cannot be read. |
| `POST /api/admin/crawler/sync-new` | JSON `SyncRequest` (lookback/limit, whitelist and both-player/draw filters) | `ok,mode` | Starts job; incompatible options 422; active job 409. |
| `POST /api/admin/crawler/by-players` | JSON `ByPlayersRequest` (1..500 names and crawl options) | `ok,mode,players` | Starts job; active job 409. |
| `POST /api/admin/crawler/stop` | None | `ok,stopping` | Cooperative stop request. |
| `POST /api/admin/matches/scan-hygiene` | None | `scanned,counts,scanned_at` | Rewrites hygiene status/issues for active 01xq games. |
| `GET /api/admin/matches` | Query: `q=""`, `source_type=all` (or validated source key), `event_id`, `player_id`, `player_side=any` (`any\|red\|black`), `opponent_id`, `year_from`, `year_to`, `missing_year=false`, `opening_id`, `result`, `hygiene=all`, `score_status=""`, `game_ids`, `exclude_short_draws=false`, `page=1` (>=1), `page_size=50` (1..200), `sort=created_at` (`created_at\|year\|moves_count`) | `items,page,page_size,total,pages`; each item includes `game_id,slug,title,source_type,source_game_id,red_player_id,red_name,black_player_id,black_name,event_id,event_name,played_year,played_date_text,opening_id,opening_name,result,moves_count,hygiene_status,hygiene_issues,deleted_at,created_at,viewer_url,is_early_draw,has_score,evaluated_at,score_summary,score_label`; `ai_analysis` omitted | Read-only; invalid `player_side`, `sort` or source key 422. Archive hygiene actions remain restricted to `01xq`. |
| `POST /api/admin/evaluator/score-selected` | JSON `game_ids` (1..500), `movetime_ms` default 400, clamped/validated 150..1500 | Evaluator job state | Starts in-memory batch; 409 active/already-scored; 422 empty/unavailable selection. |
| `GET /api/admin/evaluator/score-selected/status` | None | `job_id,status,total,completed,failed,current_title,message,errors,completed_game_ids` | Read-only job state. |
| `POST /api/admin/evaluator/score-selected/stop` | None | Same evaluator job state | Cancels batch; completed game scores remain saved. |
| `POST /api/admin/evaluator/recompute-summary` | Optional `limit` 1..10000, default 5000 | `{updated}` | Recomputes missing summary fields. |
| `GET /api/admin/matches/facets` | Query `source_type=all` or source key | `events,players,years,openings,source_types,counts`; facet item keys: events `id,name,count,games_count,latest_year`; players `id,name,count,games_count`; years `year,count`; openings `id,name,count,games_count`; counts `all_count,trash_count,empty_or_short,invalid_moves,duplicate,missing_meta,blacklist_count` | Read-only facets/counts; hygiene counts remain 01xq-specific. |
| `GET /api/admin/matches/hygiene-summary` | None | `counts,scan` | Read-only summary/scan state. |
| `POST /api/admin/matches/scan-invalid` | None | Invalid-scan state | Starts daemon scan or reports already running. |
| `GET /api/admin/matches/scan-invalid/status` | None | Invalid-scan state | Read-only. |
| `GET /api/admin/matches/groups` | Query `by=event` (`event\|player\|year`), `q=""`, `sort=games` (`games\|errors`), `source_type=all` or source key | `items,by`; each item has `entity_id,name_value,games_count,error_count,year_from,year_to` | At most 500 groups; invalid group/sort/source explicitly returns 422. |
| `POST /api/admin/matches/entities/merge` | JSON `entity_type=event\|player`, source IDs, target ID | `merged,games_updated,target_id` | Reassigns games and deletes source entities; invalid selection 422, missing 404. |
| `PUT /api/admin/matches/{game_id}` | Partial JSON match metadata: event/year/date/player IDs/raw names/result/opening | `updated,game_id` | Updates match metadata; invalid result/foreign target 422/404. |
| `POST /api/admin/matches/trash` | JSON game IDs | `trashed,game_ids` | Soft-deletes active 01xq matches and inserts source blacklist rows. |
| `POST /api/admin/matches/restore` | JSON IDs | `restored,game_ids` | Restores soft-deleted matches and removes blacklist entries. |
| `POST /api/admin/matches/purge` | JSON IDs | `purged,blocked_source_ids` | Permanently deletes trashed 01xq rows; reports source IDs that cannot be purged. |
| `POST /api/admin/matches/{game_id}/promote-to-book` | JSON `chapter_id` | `promoted,game_id,slug` | Copies active 01xq match to a library game; missing match/chapter 404. |

Crawler admin jobs run in a single daemon thread and use PostgreSQL advisory lock `73190421`; Compose does not define a separate worker service.

### 5.4 Kydao Admin API (`backend/api/admin_kydao.py`)

All routes use the `/api/admin/kydao` prefix. `POST /start` accepts `mode` (`sync-new`, `backfill`, `by-players`, `directory`), page/delay limits, `directory_filter` (`vietnam`, `champions`, `all`), optional internal `player_ids` or `player_names`, player-filter control, and `reset_checkpoint`; it starts the single in-process crawler job and returns 409 if another Kydao job is running. For `directory`, `max_players=0` means process all unfinished profiles in the selected directory; a positive value limits the number completed during that run. Existing completed profiles are skipped and an in-progress profile is resumed first. `max_directory_pages=0` leaves the directory scan unbounded. `POST /preview` is restricted to page one and performs a read-only listing/player-map/detail preview. `GET /players?directory_filter=...` returns the roster plus crawl status and processed/expected game counts for each mapped player. `GET /status?after=N` returns job state and log entries. `GET /checkpoint?scope=directory|selected&directory_filter=...` returns persistent directory/player progress. `POST /sync-new` starts a latest-games synchronization with page and consecutive-known thresholds; `GET /sync-new/status` returns its saved summary. `POST /stop` requests cooperative stop.

The `sync-new` and `backfill` modes use the game-list endpoint; filtered listings are checked against selected names/aliases and known source references before detail fetch. `by-players` discovers selected profiles from the directory and scans their profile game pages. `directory` walks unfinished profiles in a chosen directory tab, prioritizing an in-progress profile before pending profiles and skipping completed profiles. Crawl checkpoints and profile progress are stored separately from the latest-games summary. These are Admin-only routes; no separate Kydao public API is added.

### 5.5 Editor API and non-API routes

| Method and path | Inputs | Response | Side effects/errors |
|---|---|---|---|
| `GET /api/admin/editor/engine/status` | None | `engine_status,engine_name,threads,hash_mb,message` | May start/check Pikafish process. |
| `POST /api/admin/editor/engine/analyze` | JSON `fen`; optional `movetime_ms` 100..300000, `depth` 1..100, `multipv` 1..3 | `engine_status,engine_name,depth,score_cp,mate,best_move_uci,best_move_sgk,pv_lines,message` | Invalid FEN/input 422. |
| `GET /api/admin/editor/game/{game_id}` | Path numeric ID | `game_id,slug,setup_fen,tree,metadata,viewer_url` | 404 missing; 422 unreadable saved data. |
| `POST /api/admin/editor/preview-move` | JSON FEN/setup, move or coordinates, optional board/setup mode | `valid,fen,board,notation,legal_moves`, optional `detail,warning` | Validates move/position; malformed input 422. |
| `POST /api/admin/editor/save` | `EditorSaveRequest`: optional game ID, setup FEN, required tree, metadata | `game_id,slug,viewer_url,saved` | Inserts/validates; invalid save 422. |
| `PUT /api/admin/editor/{game_id}` | Same save body | `game_id,slug,viewer_url,saved` | Updates active game; missing 404, invalid save 422. |
| `POST /api/admin/editor/{game_id}/duplicate` | Save/tree data | `game_id,slug,viewer_url,saved` | Creates copy; invalid data 422. |
| `GET /api/admin/editor/chapters` | None | `{items:[{id,name}]}` | Read-only active library chapters. |

Page/static routes (not part of the JSON API tables): `GET /` serves `index.html`; `/admin/login` serves the login page; `GET /admin` and `/admin/{admin_path:path}` serve the Admin shell for client-side routes, while file-like paths with known asset extensions return 404 rather than the shell. Admin client-side routes include `/admin/books`, `/admin/crawl/01xq`, `/admin/crawl/kydao`, `/admin/library`, `/admin/games`, `/admin/site-menu`, `/admin/users`, and `/admin/preview/{8-character-game-slug}`. The Admin tab router synchronizes navigation with History API `pushState`/`replaceState`, handles `popstate`, and preserves both crawler sub-tabs as mounted panels while switching visibility. Admin resources use root-relative `/admin-assets/...` and `/css/...` paths. `GET /admin/editor` and `/admin/editor/{game_id}` serve the editor page; `/admin/editor-assets/{asset_path}` serves editor assets with path containment checks. Static mounts: `/css -> css/`, `/js -> js/`, `/sounds -> sounds/`, `/admin-assets -> admin/`. Editor page route requires numeric `game_id`.

### 5.6 Admin authentication, user management and site menu

`POST /api/admin/auth/login` accepts `username,password`, returns the authenticated user and sets an HttpOnly, SameSite=Lax session cookie with a 14-day lifetime. `POST /api/admin/auth/logout` revokes the presented session and deletes the cookie; `GET /api/admin/auth/me` returns the current user. Valid sessions refresh the cookie on protected requests and update `last_seen_at`/`expires_at` in PostgreSQL at most once per five minutes. `ADMIN_COOKIE_SECURE=auto` uses a valid `X-Forwarded-Proto` value or the request URL scheme.

On startup, `ensure_bootstrap_admin` creates the first active `admin` account only when `admin_users` is empty and both bootstrap username and password are configured. The password is stored as salted PBKDF2-SHA256 with 600,000 iterations. Bootstrap settings do not replace an existing account. Admin-only user endpoints are `GET/POST /api/admin/users`, `PUT/DELETE /api/admin/users/{user_id}`, and `POST /api/admin/users/{user_id}/password`; password creation/reset requires at least 12 characters. The API prevents self-deactivation/deletion and protects the last active administrator from deletion, deactivation, or role downgrade. Password reset revokes the target user's sessions.

Admin-only main-menu management uses `GET/POST /api/admin/menu-items`, `PUT/DELETE /api/admin/menu-items/{item_id}`, and `PATCH /api/admin/menu-items/{item_id}/publish`. The API returns nested menu trees; parent changes are checked for cycles and a maximum of three levels. Local root-relative paths, local hash routes, and HTTPS destinations are accepted; other URL schemes and protocol-relative paths are rejected. `is_clickable=false` creates a holder that stays visible when published, does not navigate, and may retain its destination when toggled off and back on. The public `/api/menu/main` response is the only data source for the public main navigation; it excludes unpublished items and descendants of an unpublished parent.

The one-time `site_menu_kypho_seed_state` step copies the existing `ky_pho` category hierarchy under the `Kỳ phổ` menu root, retaining category source references, order and publication flags. The separate `site_menu_kypho_books_seed_state` step adds published books with a published chapter below matching imported category menu items; it skips existing source-book/parent placements and does not change library records. Subsequent startup does not overwrite menu edits/deletions. In Data Studio, `05 · Menu chính` also offers `GET /api/admin/menu-categories` and `GET /api/admin/menu-books` for the library picker, `POST /api/admin/menu-items/import-categories` to copy a category branch, and `POST /api/admin/menu-items/import-books` to add a book under the selected menu parent. These operations only create menu rows; they do not edit `categories` or `books`. Category destinations use `#/ky-pho/muc/{categorySlug}`. Book destinations use `#/ky-pho/{bookSlug}/{firstPublishedChapterSlug}`; books without a published chapter cannot be imported as clickable menu links. Duplicate checks are scoped to the same source entity and `parent_id`.

Data Studio is labeled `ChessPress · Data Studio`; its tabs separate `03 · Quản lý Menu & Ván cờ`, `04 · Kho Ván Đấu`, `05 · Menu chính`, and `06 · Tài khoản`. Both the game-management table and archive provide source filters: `Tất cả nguồn`, `Bắc Cái` (`01xq`), `Nam Đế` (`kydao`), `DhtmlXQ / JSON` (`dhtmlxq_json`), and `PGN / Sách` (`pgn_book`). Archive hygiene actions remain scoped to 01xq even when the archive can display other sources.

## 6. Pikafish UCI & Evaluation Math

### 6.1 Process and UCI lifecycle

`backend/services/pikafish_engine.py` keeps one asynchronous subprocess per FastAPI process. Access is serialized with `asyncio.Lock`; interactive requests increment a waiter count and batch requests wait while interactive waiters exist. This is in-process coordination, not distributed engine locking.

1. Resolve executable from `PIKAFISH_PATH` (`shutil.which` or file path); missing path/executable produces unconfigured/error status.
2. Spawn process with stdin/stdout pipes; stderr is discarded.
3. Send `uci`, read until `uciok`; capture `id name`.
4. Send `setoption name Threads value ...`, `Hash`, `MultiPV`, optional `EvalFile`; send `isready`, read `readyok`.
5. For analysis send `setoption name MultiPV`, `position fen ...`, then either `go depth ...` or `go movetime ...`; parse `info` and `bestmove`.
6. On close send `quit`; after 2 seconds, kill if process does not exit. Cancellation sends `stop` and closes the engine.

The FEN validator checks syntax/board dimensions and fields, not complete Xiangqi legality. Direct analysis returns `engine_status` (`unconfigured`, `ready`, `error`), score/mate, best move and PVs; engine errors are returned in payload where handled.

### 6.2 Analysis limits and score orientation

| Call path | Effective limits |
|---|---|
| Direct Editor analyze API | Request `movetime_ms` 100..300000; default from env, 1500 ms. `depth` 1..100 overrides movetime. `multipv` 1..3, default env 3. |
| Match batch score-selected | API default `movetime_ms=400`, range 150..1500 ms; evaluator clamps again to 150..1500 and evaluates with MultiPV 1. |
| Engine environment | Threads default 2 (`1..256`); Hash default 128 MiB (`1..65536`); default movetime 1500 (`100..300000`); MultiPV default 3 (`1..3`). |

Pikafish UCI scores are side-to-move-relative. `normalize_red_score` negates `score_cp` and `mate` when side to move is Black. Thus all persisted `red_scores`/returned normalized scores use **Red-positive, Black-negative**. PV UCI moves are converted to SGK notation using the board position; notation conversion stops on malformed/empty source moves.

### 6.3 Batch evaluation payload and formulas

Batch evaluator builds positions after each mainline ply, invokes Pikafish sequentially per position, and stores the result under `games.ai_analysis`:

```json
{
  "red_scores": [0],
  "evaluated_at": "ISO-8601 timestamp",
  "eval_curve": [{"ply": 1, "score_cp": 0, "mate": null, "depth": 0}],
  "score": {
    "r_o": "0.0", "b_o": "0.0",
    "r_m": "0.0", "b_m": "0.0",
    "r_e": "0.0", "b_e": "0.0",
    "r_t": "0.0", "b_t": "0.0"
  },
  "pikafish": {
    "engine": "Pikafish",
    "evaluated_at": "ISO-8601 timestamp",
    "movetime_ms": 400,
    "red_scores": [0],
    "eval_curve": [{"ply": 1, "score_cp": 0, "mate": null, "depth": 0}],
    "score": {}
  }
}
```

Illustrative zero values above show shape only, not a required output. Actual `red_scores` contains one normalized integer per evaluated ply: use `score_cp`, or `mate * 10000` when centipawn score is absent. `eval_curve` entries are `{ply,score_cp,mate,depth}`; when score is mate-only, `score_cp` remains null while `red_scores` contains the scaled mate value.

`calculate_game_summary(red_scores)`:

- Ignore non-numeric/non-finite values; clamp accepted scores to `[-1000,1000]`; initialize previous score `S0=0`.
- Phase by ply: opening `ply <= 20`, middlegame `21..60`, endgame `>60`. Odd plies belong to Red, even plies to Black.
- Per ply `Δ = S_i - S_(i-1)`. Side loss is `max(0,-Δ)` for Red, `max(0,Δ)` for Black.
- Per-ply accuracy is `10 * exp(-2.5 * min(loss,1000) / 1000)`.
- Six phase values `r_o,b_o,r_m,b_m,r_e,b_e` are arithmetic means of each side's accuracy in that phase, formatted to one decimal. `r_t,b_t` are each side's arithmetic means over all its evaluated plies. Therefore `score` contains eight keys (six phase values plus two totals), not six total keys.
- Swing is `abs(S_i-S_(i-1))`; `meanSwing` is its arithmetic mean; `volatility = meanSwing + pstdev(swings)` (population standard deviation, or zero with <=1 swing).
- `lead_changes` increments on each non-zero score sign change. `excitement = min(12, meanSwing/25 + 10*lead_changes/max(1,n_swings))`, rounded to two decimals.
- `excitement` and `volatility` are stored as columns on `games`, while `score`, `red_scores`, and `eval_curve` are in JSONB.

`js/eval-analysis.js` renders the score table, starts chart series with an initial zero before `red_scores`, clamps chart display coordinates to ±400, and maps pointer positions to plies. The visible vertical bound is computed from clamped values: `maxAbs` is the maximum absolute score, `raw = maxAbs * 1.2`, then the bound rounds upward to a multiple of 10 for `raw <= 100` (minimum 20), 25 for `100 < raw <= 250`, or 50 above 250 (maximum 400); zero scores use 20. Axis labels follow the resulting bound. The curve/score sign convention remains red-relative; chart clipping is a display behavior, not a mutation of saved scores.

The full evaluation graph draws a dashed horizontal zero reference and clips two translucent area fills from the score curve to zero: warm red for positive (Red advantage) values and cool gray for negative (Black advantage) values. Axis labels remain Red-positive/Black-negative independently of board orientation. The same renderer is reused in the public Viewer and Admin QUICK PREVIEW.

`js/move-tactical-classifier.js` adds heuristic move-context labels for the public Viewer main line only. It compares adjacent Red-relative `red_scores` from the existing payload; it does not request engine analysis or modify saved data. Scores at or beyond `abs(score) >= 10000`, explicit mate entries in `eval_curve`, missing, and non-finite values are excluded from classification. Current thresholds are: adverse swing of 180 cp for a blunder; an opponent swing of at least 160 cp opens a context for a follow-up label; excellent requires mover-relative advantage of at least 160 cp and no more than 40 cp lost on the reply; good requires at least 100 cp advantage and no more than 100 cp lost; returning the advantage below 90 cp or losing at least 110 cp is labeled a blunder. These are display heuristics, not engine best-move accuracy or an alternative to the existing saved `report`.

The public Viewer adds those labels to main-line move-list entries. A 300 ms SVG trail is played only when stepping forward exactly one main-line ply classified as excellent; board-animation cancellation removes an in-flight trail when navigating again. Trail coordinates use the rendered board cells, so board flip does not change move classification or endpoint alignment. Reduced-motion preference disables the trail. `board-animator.js` owns this effect; the Editor and QUICK PREVIEW do not currently use the tactical classifier.

## 7. Crawler & Data Import Architecture

### 7.1 01xq crawler

Entry point `backend/crawlers/xq01_crawler.py`; canonical module invocation is `python -m backend.crawlers.xq01_crawler` in a correctly configured runtime. Requests use a shared `requests.Session`; source endpoints in code are `https://www.01xq.com/asp/api.asp` and `https://www.01xq.com/search.asp`. The crawler is single-threaded and stages into `raw_01xq_games`; normalization is separate.

Modes (`--mode` required):

| Mode | Behavior |
|---|---|
| `range` | Walk inclusive `--start-id` to `--end-id`. |
| `backfill` | Descend from oldest known source ID; optional limit/whitelist. |
| `sync-new` | Scan a lookback window and continue forward. |
| `probe-peak` | Probe from seed until configured empty streak. |
| `retry-analysis` | Retry staged rows lacking usable analysis. |
| `by-players` | Search per selected whitelist player and persist page/result cursors. |

CLI options verified in argparse:

| Option | Default / rules |
|---|---|
| `--mode` | Required; six modes above. |
| `--start-id`, `--end-id` | Integers; required for `range`. |
| `--limit` | Integer 20; must be positive. |
| `--lookback` | Integer 50. |
| `--seed-id` | Integer 122820. |
| `--max-empty-streak` | Integer 30. |
| `--min-delay`, `--max-delay` | Float 1.2 / 2.5 seconds; nonnegative and max >= min. |
| `--skip-delay` | Float 0.7 seconds; nonnegative. |
| `--min-draw-ply` | Integer 0; nonnegative; 0 disables short-draw filtering. |
| `--filter-whitelist` | Flag; only `backfill` or `sync-new`. |
| `--both-players` | Flag; valid for `by-players`, `backfill`, `sync-new`; ID modes also require whitelist filtering. |
| `--max-pages` | Integer; applies only to `by-players`, defaults to 10 pages in that mode. |
| `--player` | One name; mutually exclusive with `--players` and `--only-nicknamed`. |
| `--players` | Comma-separated names; mutually exclusive with `--player` and `--only-nicknamed`. |
| `--only-nicknamed` | Flag; mutually exclusive with explicit player selections. |
| `--force` | Flag; ID modes re-fetch staged IDs; `by-players` still skips existing result IDs. |
| `--convert` | Flag; convert pending staging rows after crawl. |

Mode-specific validation is performed before execution. Normal request delay is randomized between min/max (defaults 1.2–2.5 seconds); API/search timeout is 30 seconds; network/HTTP 500/403/429 retry uses exponential backoff for four attempts, and three 403/429 strikes stop the crawl. Filtered/short draws use separate `skip-delay`. Cooperative stop waits for the current request/ID flow before state is saved.

`by-players` whitelist source is only `backend/data/kythu.json`, a JSON array with usable `zh`; fields used include `zh`, `pinyin`, `vi`, `nickname`. Name matching normalizes whitespace/case across Chinese, Vietnamese and Pinyin names. `--only-nicknamed` selects entries with a non-empty nickname. Search uses the entry's Chinese name. PostgreSQL `players` is not used as the target whitelist, though conversion can create an opponent absent from whitelist to satisfy game-player relations.

When matching whitelist names, `xq01_crawler.py` also checks each entry's optional `aliases` array for whitelist filtering and player resolution. `player_translator.sync_players()` skips rows with `name_verified=true`; `xq01_converter.upsert_player()` preserves verified player identity fields and adds a missing source alias instead of replacing the row.

Dedup/staging:

- Before fetch, check staged `source_id`/`comm_id`, normalized 01xq `games`, and ignored source IDs.
- Raw upsert key is `source_id`; force/re-fetch resets conversion state to `pending`.
- `xq01_converter.py` default processes pending, non-ignored rows; `--reconvert` broadens to every staging row.
- `_write_game` dedupes by source reference or SHA-256 of board + moves, and protects lower-ID duplicates/cross-format collisions.
- Conversion failure updates row status/error but does not stop the rest of the batch.
- Admin crawler uses one daemon thread and a PostgreSQL advisory lock; it automatically converts pending staging after the crawl. No separate crawler container is declared.

Short draws are controlled by two separate features: crawler `--min-draw-ply` (0 disables) and Admin archive filter `exclude_short_draws`, which excludes draws below the current `<40` boundary; tests cover 39 versus 40. These settings are not interchangeable.

### 7.2 kydao.net crawler and converter

The Kydao source adapter is independent of `xq01_crawler.py`:

- Listing URL: `https://kydao.net/van-dau?page={page}`. Player directories are `/ky-thu?page=N` (Vietnam), `/ky-thu/ky-vuong?page=N` (champions), and `/ky-thu/tat-ca?page=N` (all). Directory profile links use `/ky-thu/<name>/<id>` or `/ky-vuong/<name>/<id>`; profile game listings paginate with `?page=N`. The crawler parses these pages locally and can fall back to `iframe#game` on legacy detail pages.
- `source_ref` is the opaque game ID from the source URL, not an incrementing integer. `raw_kydao_games` is keyed by this value; raw status is `pending`, `converted`, `failed`, or `duplicate`. `games` rows use `source_type='kydao'`.
- `sync-new` scans the game listing from page 1 and stops after the configured consecutive-known threshold, with a configurable page ceiling; its summary is stored separately in `kydao_crawl_state`. `backfill` scans an explicit page range. Both can apply player filtering at listing level before fetching detail. `by-players` walks selected player profiles discovered in the directory; `directory` walks unfinished profiles in a chosen directory tab, prioritizing an in-progress profile before pending profiles and skipping completed profiles. `max_players=0` means all unfinished profiles; a positive value limits profiles completed in that run, and `max_directory_pages=0` means no directory-page ceiling. Profile/directory progress is persisted separately in the two Kydao checkpoint tables.
- Directory records retain `nickname` separately from `clean_name`. A leading `"nickname" Name` or `“nickname” Name` is split; an unquoted label is treated as the clean name. Upsert reuses a unique database player match by normalized name/alias; it fills only empty optional identity fields and does not overwrite existing names, Pinyin or country. Newly seen players may be inserted with the clean name, nickname and source country.
- Detail pages provide `beginFEN`, `startColor`, `strMoveList`, and a `StartBoard(game_id, salt_offset, ...)` call. The converter validates that `strMoveList[salt_offset:salt_offset+len(game_id)]` equals the source ID before removing it, then strips whitespace, restores Base64 padding and decodes UTF-8. Without an offset it falls back to removing the ID string. Vietnamese piece symbols (`X/M/P/C/S/V/T`) and `.`/`/`/`-` actions are converted to four-digit DhtmlXQ coordinates. Source selection filters by legal move and destination, and `t`/`s` hints disambiguate front/rear pieces including Advisors/Elephants.
- Preview is read-only and restricted to the first game-list page; it resolves roster IDs and fetches at most one detail page to validate decoded move count/coordinates. The CLI and Admin UI can start real crawl modes; do not use them as a preview/test command against a production database.

### 7.3 Import/export paths

- Admin PGN upload accepts `.pgn` only; at most 10 files and 20 MiB total. Dry-run is default. Parser supports encoding fallbacks, variations/comments/NAGs and custom FEN; PGN book importer creates normalized games and chapter links.
- DhtmlXQ move branches/comments are represented in structured game data and exported back to PGN by `dhtmlxq_pgn_exporter.py`.
- `dhtmlxq_json_importer.py` implements DhtmlXQ JSON import, but current Admin upload route is PGN-only.
- No CBL or CCW parser/upload implementation was found in the audited code; do not claim those file formats are accepted.
- `xq01_converter.py` standalone option is `--reconvert` (default false). Normal use is pending-only conversion.

## 8. Frontend & Admin Module Architecture

### 8.1 Dependency flow

```text
admin/index.html
  -> admin/admin.js
       -> js/board-renderer.js
       -> admin/match-preview.js -> js/eval-analysis.js
       -> admin/admin-core.js
       -> tabs/tab-import.js
       -> tabs/tab-crawler.js
       -> tabs/tab-library.js
       -> tabs/tab-matches.js
            -> shared admin services; library service for promote flow
       -> tabs/tab-kydao.js -> /api/admin/kydao/*

admin/editor/index.html
  -> admin/editor/editor.js
       -> editor-board.js
       -> editor-tree.js
       -> editor-engine.js
       -> shared board renderer / editor API

index.html
  -> js/board-renderer.js
  -> js/xiangqi-rules.js
  -> js/sound-manager.js
  -> js/board-animator.js
  -> js/board-effects-ui.js
  -> js/eval-analysis.js
  -> js/pcb_tree.js (loaded before app.js; exposes the shared Book PCB renderer)
  -> js/app.js
  -> js/shell.js
```

Admin tab and crawler sub-tab navigation is owned by `admin/admin-core.js`; URL state is represented by root-relative `/admin/...` routes and synchronized with browser history. The `01xq` crawler and Kydao crawler retain separate panels and JS/API modules within the combined Crawler tab. The main site menu and user-management surfaces are separate Admin tab modules; `admin-access.js` handles session UI and role-dependent navigation.

`admin-core.js` owns shared DOM/API/format/dialog utilities and state/service registry; it supplies common context to tabs and invokes tab activation. Admin tabs are separate ES modules, not independent backend services. Kydao has its own UI module and FastAPI router; it does not extend the 01xq tab or crawler module.

Asset versioning in `index.html` and Admin pages uses `?v=...`. Current public references include `style.css?v=64`, `board-renderer.css?v=6`, `eval-analysis.css?v=5`, `board-effects-ui.js?v=3`, `pcb_tree.js?v=21`, `app.js?v=49`, and `shell.js?v=23`; `board-renderer.js?v=5`, `xiangqi-rules.js?v=2`, and the other public scripts are also versioned in `index.html`. The Admin entry uses `admin.js?v=22`, imports the shared renderer/rules at versions 5/2, and imports `tabs/tab-site-menu.js?v=6`; the Editor page uses `editor.js?v=5` and its entry imports `board-renderer.js?v=5`. **Cache-busting rule:** whenever static JS/CSS changes, increment its existing `?v=` or add one to an unversioned HTML/module reference, including affected imports, so browsers do not reuse stale assets. These source values do not prove what a running container serves. Compose copies static files into the image and does not bind-mount repository; deploy source/static changes with `docker compose up -d --build --force-recreate backend`.

### 8.2 Public Viewer, match list and QUICK PREVIEW state

- `tab-matches.js` owns filters, page/group list state, selection, evaluation/scans and row actions.
- List query includes text, event, player/side, opponent, year/missing year, opening, result, score state, hygiene, paging/sort and optional game IDs; exact query construction is in `tab-matches.js`.
- Selection supports checkboxes, page selection, and shift-range selection. During scoring, the UI polls `completed_game_ids`; `updateScoredRows()` requests those IDs with `game_ids`, `page=1`, a matching `page_size`, and current hygiene only (no `score_status` or other active filters). It then updates score fields and `justScored` on matching rows already in `matchState.items` and rerenders them in place. This temporary behavior preserves the current row position; it does not add rows absent from the current page or establish persistent pinning/order. Normal list reloads apply the active `score_status` (`scored`/`unscored`) and server sort/page, so the row is not guaranteed to remain visible or at that position. When a batch finishes, the UI reports status but does not reload the whole list.
- `MatchPreview.open(game, api)` requests detail by public `game.slug`, sets a request-generation ID to reject stale responses, renders a concise player-name title and five core metadata rows (players, event/round, date/year, opening, result/moves), then invokes shared board position/render functions. Event and round are joined only when present. Opening display keeps its Vietnamese name and strips appended Chinese text/parentheses without changing stored data. The metadata viewport is sized to show the five rows without scrolling for ordinary content, scrolls for long/wrapped values, and resets to the top for each opened game. The title filters repeated Chinese text and empty parentheses without changing stored title data. Hygiene alerts are shown only when actual issues exist. Trash/promote actions use admin `game_id`. Close/Escape clears preview-local game/analysis state.
- Navigation controls and keyboard left/right/home/end update ply; invalid-move jump seeks before reported broken ply. Chart pointer interaction maps back to ply and board position.
- Public Game Viewer Book and Match share a centered Desktop three-column grid: at widths >=1200px the move-list and right columns are 215px and 390px with an 18px gap; at 901–1199px they are 180px and 300px with a 16px gap. The center column is flexible. Both modes use a 145px header area, reserve a 26px row above the board, and share the same board sizing rule (`min(100%, calc((100dvh - 160px) * .9))`, capped at 640px). The Desktop Book index is a fixed overlay drawer from the left, with `width: min(500px, 44vw)` and `min-width: min(440px, 92vw)`, shadow, backdrop and slide transition; it does not change the centered grid. Its header contains the close button, and the floating `☰ Mục lục` trigger is hidden while the drawer is open. Drawer tree entries use increased vertical padding and 1.4 line-height. On Mobile (<=900px), the Book drawer is a centered sheet with a header/close button, search input, clickable library breadcrumbs and the selected chapter's game list; the nested library tree is hidden to avoid duplicating the game list. Selecting a game loads it and closes the sheet; Mobile returns to the `Biến trận` tab. Mobile uses separate layout and drawer rules.
- Book Viewer navigation follows `Danh mục → Sách → Ván cờ`. Breadcrumb ancestors are route links and the current game is plain text; the book label returns to the library shelf because there is no separate book landing route. On Mobile, the breadcrumb remains horizontally scrollable and keeps each complete label visible rather than truncating it; the same navigation is available in the library drawer. Touch-sized crumb links and visible keyboard focus are styled in `css/style.css`. `scripts/check_mobile_ui.mjs` exercises the mobile shelf/book/chapter breadcrumb navigation.
- Book alone displays a range progress control in the reserved Desktop row: its value and label use the current ply and current line length (`currentMoves().length`), update during render/navigation, and range input jumps through the existing ply handler. The 7px track uses amber-brown `#73552d`, with green `#48a66f` fill. It is hidden on Match and at <=900px; Match instead places its evaluation bar in the same row.
- The Book page's table of contents renders chapters as expandable `<details>` sections. Its search normalizes Vietnamese accents and `đ` and matches chapter titles, game titles and game ordinals; **Học tiếp** opens the last-viewed game for that book. Book game navigation displays `|«`, `Ván X/Y ▾` and `»|` and traverses the flattened chapter/game order. It is placed in the reader header on Desktop and in the Mobile toolbar above the board. The move counter (for example `0 / 12 ▾`) toggles the horizontally scrollable Mobile move strip; selecting a move jumps to that ply.
- Opening a game from its table of contents creates a history entry. Changing games within the same book uses `history.replaceState`, so adjacent-game navigation does not add a Back step per game. Library-drawer and Full Zoom overlays use history state; Full Zoom enters with `pushState`, and `popstate`/browser Back closes the overlay before leaving the game page.
- A click on a Public navigation submenu link closes its dropdown immediately: open classes and `aria-expanded` states are cleared, the focused element is blurred, and a temporary dismissed class suppresses hover/focus reopening until the pointer leaves the parent menu item. The dismissal CSS overrides hover/focus visibility.
- The main public navigation is rendered exclusively from the nested `/api/menu/main` tree backed by `site_menu_items`; it does not combine live `categories` or the opening tree into the menu. Published nodes with published children show a compact `▾` (root) or `▸` (nested) indicator. Published non-clickable holders with children act as submenu toggles; holders without published children use muted text and do not navigate. Desktop submenu panels open to the right and flip left only when viewport space is insufficient; mobile expands nested rows on tap.
- Match metadata links to the event-and-round list when a valid event slug and round exist. For labels beginning `Vòng N`, only that round name is clickable; trailing board/game details and date remain plain text. Other round labels retain the existing round-label link behavior, while the filter prefix strips a trailing board/game suffix. If the round is absent, the link falls back to event plus `played_date_text`. The public list preserves `event` plus `round` or `date` in its hash/query state, displays a removable active-filter label, and `/api/matches` applies the matching event-and-prefix or event-and-date filter. Vietnamese labels of the form `Vòng N` are translated to the stored `N轮` prefix; other round labels are prefix-matched as supplied.
- Preview layout and list behavior are styled in `admin/admin-wide.css`; the board scales to the available first-column width up to 410px without a viewport-height cap, and the score card stretches to the exact same grid-row height as the board/controls. The score column can narrow on smaller screens while preserving readable table layout. Consecutive rows use an even, compact gap rather than distributing unused space between board, chart and footer. The taller chart remains interactive and displays dynamic axis labels based on the clamped score range (up to ±400). Trash/promote actions form a padded, right-aligned final row below the chart, not an overlay; the drawer scrolls on short viewports instead of clipping content. Details/table widths and responsive drawer breakpoints are CSS, not part of API state.
- Quick Preview imports shared `board-renderer.js` and `eval-analysis.js`; public Viewer and Editor also use shared board helpers. Reuse shared behavior rather than implement a second move parser/board renderer.
- `js/pcb_tree.js` is the shared Book variation-PCB renderer; `js/app.js` supplies the branch tree, current path and navigation callbacks. It renders vertical lanes on Desktop (>900px) and left-to-right moves on Mobile (<=900px), with notation-sized nodes, SVG traces and deduplicated via/pads (`r=3px`). Desktop row spacing is fixed at 56px with a 46px start gap; mobile lane spacing is 60px and main-axis gaps adapt to ply distance. Branch junctions use deterministic rounded dog-leg channels with short angled sections; each leaf has its own flag terminal on a fixed node-relative tail rather than a tail proportional to remaining branch length. The current path is highlighted; selecting a move/terminal navigates the viewer, and the start terminal returns to ply 0. The renderer measures DOM node and SVG wire bounds for camera clamping. At ply 0 it centers a compact diagram or places the start terminal 16px from the leading edge when the diagram exceeds the viewport; focus places the current position around 40% along the main axis. Camera transitions are 200ms and cancel during direct manipulation. Zoom is clamped to 45%–130%. Desktop supports cursor-centered wheel zoom and pointer drag; Mobile embedded mode preserves vertical page scrolling and allows horizontal pan, while Full Zoom supports two-axis pan and pinch zoom. The standard `SƠ ĐỒ BIẾN TRẬN` view exposes PNG export, zoom percentage and a Full Zoom control. Full Zoom adds **Vừa khung** and **Về nút hiện tại** camera actions and uses a fixed viewport overlay. `touch-action: none` is scoped to the interactive Full Zoom canvas. The Playwright regression checks representative Desktop/Mobile layouts for wire crossings, card/terminal overlap, vias, camera and pan behavior; this is test coverage, not a proof over every possible game tree.
- The Book PCB header's PNG action is enabled when the branch model renders; it builds an independent offscreen SVG from all parsed branch moves, then rasterizes it to PNG without changing the live canvas, zoom, pan or selected tab. Export verifies its rendered move count against the total moves in parsed branches. The export uses white `#fff` background, dark notation/labels and thin dark borders (`1.5px`) for ordinary move cards; branch-choice cards and fork points use a high-contrast accent palette and thicker borders (`4px` for cards, `3.5px` for the start/fork marker), with matching accent traces. It includes a title and local `YYYYMMDD_HHmmss` filename timestamp. Safety limits are 12,000 nodes, 16,000px per dimension and 40 million pixels; scale is capped at 1.5x and export is rejected below 0.35x. `scripts/check_mobile_ui.mjs --target=both` verifies PNG signature/name/dimensions, complete move count, white-background/border colors from PNG pixels, unchanged live viewport, and Desktop/Mobile viewer regressions.
- The Book Mobile bottom bar shows exactly three controls: `Biến trận`, `Bình chú` and `Mục lục`; the generic `Kỳ phổ` tab is hidden for Book. `Biến trận` remains enabled for Book and pulses when a fork is available. `Bình chú` is enabled and pulses only when the current ply has a comment; selecting it shows the comment, and moving to a ply without one disables it and clears the attention state. `Mục lục` toggles the existing library drawer. The comment panel is placed in the mobile Book slot rather than duplicated as a second bottom control. A leaf is colored win/draw/loss only when an explicit result or terminal comment provides an unambiguous outcome, interpreted from the starting side's perspective; otherwise it stays neutral and glows amber when reached.
- The mobile Book move strip is toggled by the move counter, scrolls horizontally, renders move notation rather than raw coordinates, and distinguishes Red and Black moves with separate chip classes/colors. The standalone host-side Playwright regression is `node scripts/check_mobile_ui.mjs --target=both`; it checks Mobile and Desktop, captures by default under `scripts/YYYYMMDD_HHmmss/mobile/` and/or `scripts/YYYYMMDD_HHmmss/desktop/`, and reports page errors, console errors and HTTP responses >=400. `--timestamp[=YYYYMMDD_HHmmss]` selects an explicit timestamp (or the current local time without a value); `--out-dir <path>` selects a new directory within `scripts/`. Existing timestamp directories are not overwritten. Timestamp output folders matching that format and `tmp-playwright/` are ignored by Git.

### 8.3 Board effects, sound and orientation

- `js/board-renderer.js` remains the shared source of board positions and move highlights. The last move marks both source and destination with the mover's side color; the destination is an outline so piece notation remains unobscured. Board flip rotates the points layer and pieces, not the board container or river watermark. Flip starts in the standard Red-at-bottom orientation and is not persisted.
- `js/board-animator.js` snapshots rendered board cells, animates only a single-ply move with a short lift/glide/settle, and uses a screen-space vector for capture-ghost direction. Multi-ply jumps render directly. A new render cancels outstanding animations and timers and removes temporary nodes. Check sounds use the shared `js/xiangqi-rules.js` attack logic.
- `js/sound-manager.js` preloads the eight WAV files into `AudioBuffer` after an initial user gesture unlocks Web Audio; it retains an HTML Audio fallback. It does not play on initial page load before interaction. For a normal move the precedence is end, check, capture, then move; undo is selected explicitly for backward navigation, while engine moves can select the engine sound. Sources are served from `/sounds/{begin,check,eat,end,engine,move,pick,undo}.wav`.
- `js/board-effects-ui.js` provides sound and motion toggles, persists those two preferences in `localStorage`, defaults motion according to `prefers-reduced-motion` when no saved preference exists, and leaves flip transient. The same control group is moved into the toolbar above the board on narrow screens and returned to the main controls on wider screens; Mobile utility controls do not overlay the board surface. The Public Viewer and Editor include the controls; Editor move/reset actions call the shared effects modules.

### 8.4 Move representation and display rules

- Public/editor rendering uses DhtmlXQ structures including `DhtmlXQ_binit` and `DhtmlXQ_movelist`; normalized mainline coordinates are four digits per move. Editor tree is stored separately in `games.editor_tree`/`editor_meta` for editing operations.
- Shared `board-renderer.js` provides move parsing, `positionAt(...)`, and board rendering; malformed/out-of-range groups and moves that cannot legally be applied are skipped without changing the board or creating last-move highlights. Public move history labels unappliable moves instead of presenting raw coordinates as notation. Shared SGK converter emits `.` advance, `/` retreat, `-` sideways.
- Editor move tree preserves branches and annotations; branch variations/comments must not be flattened during import/export or edits.
- Early draw filter labels short draws and can exclude draw games below 40; boundary is 39 excluded vs 40 retained in tests. Crawler minimum draw ply is a separate opt-in setting.
- The last match-preview redesign removed the displayed current-move notation line; current Quick Preview is board + ply controls + score/chart + metadata/issues, not a move-notation list.
- Quick Preview keeps the shared evaluation chart's red-perspective values and ±400 display clamp; its taller chart axis and padded action footer remain visible without covering plotted points.

Minimal `games.moves_data` example from the DhtmlXQ converters (additional metadata may exist):

```json
{
  "DhtmlXQ_title": "Ván cờ",
  "DhtmlXQ_binit": "8979695949392919097717866646260600102030405060708012720323436383",
  "DhtmlXQ_movelist": "77477062",
  "DhtmlXQ_comment1": "Ý tưởng khai cuộc",
  "DhtmlXQ_move_0_1_1": "2324",
  "DhtmlXQ_comment1_1": "Bình chú trong nhánh phụ"
}
```

`DhtmlXQ_move_<nhánh cha>_<ply cha>_<id nhánh>` lưu chuỗi tọa độ bốn chữ số; comment mainline dùng `DhtmlXQ_comment<ply>`, comment nhánh dùng `DhtmlXQ_comment<id nhánh>_<ply cục bộ>`. Converter 01xq tạo `binit`/mainline và chỉ thêm `DhtmlXQ_comment0` khi có `Tips`; nhánh/bình chú khác được tạo bởi parser PGN hoặc Editor.

Minimal `games.editor_tree`/`editor_meta` example; sibling children represent the main move and an alternative branch:

```json
{
  "editor_tree": {
    "id": "root", "comment": "", "nag": "",
    "children": [{
      "id": "m1", "parent_id": "root", "ply": 1,
      "move_uci": "0001", "move_coord": "0001", "move_notation": "",
      "comment": "Nước chính", "nag": "", "eval_badge": "",
      "children": [
        {"id": "m2", "parent_id": "m1", "ply": 2, "move_uci": "0102", "move_coord": "0102", "move_notation": "", "comment": "", "nag": "", "eval_badge": "", "children": []},
        {"id": "v2", "parent_id": "m1", "ply": 2, "move_uci": "0203", "move_coord": "0203", "move_notation": "", "comment": "Biến phụ", "nag": "!", "eval_badge": "!", "children": []}
      ]
    }]
  },
  "editor_meta": {
    "title": "Ván cờ mới", "red_player": "", "black_player": "", "event": "",
    "year": null, "result": "unknown", "opening": "", "chapter_id": null,
    "setup_fen": "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"
  }
}
```

Coordinates above illustrate the serialized shape, not a claim that the sample is a legal game. `editor_meta` stores the editor form metadata and `setup_fen`; `chapter_id` may be null.

## 9. Git Evolution & Architectural Decisions

The following is a historical audit snapshot; its branch name and reachable-commit count do not describe the current checkout. Selected diffs were checked against commit contents:

| Commit | Verified architectural change / decision |
|---|---|
| `d4c058f` — Improve admin match preview and system overview | Reworked Quick Preview metadata into labeled rows, moved actions/layout, changed cache-busting versions; removes preview notation display. |
| `c933d88` — Integrate Pikafish evaluation and enhance match tools | Adds Pikafish score/evaluation workflow, batch match scoring and score/chart integration. |
| `16bdce6` — Merge CCBridge editor and crawler improvements into main | Integrates editor/crawler work on current ancestry. |
| `f2acd0f` — Harden player crawler against malformed source records | Validates malformed source IDs before processing instead of trusting scraped values. |
| `e55232f` — Fix closing editor save dialog without validation | Adds explicit close handling so closing does not invoke form validation. |
| `2299aa8` — Improve Xiangqi move tree notation and layout | Refines move numbering and branch/tree presentation. |
| `0f19a5d` — Milestone: Launch CCBridge Xiangqi Board Editor | Adds the separate editor with move tree, board and engine integration. |
| `4d920b3` — Refactor admin frontend into tab modules | Extracts `admin-core.js` and the four tab modules from the monolithic admin entrypoint. |
| `3038375` — Build 01xq match hygiene and SVG quick preview | Adds hygiene scans, SVG preview/board rendering and tests. |
| `e5789f7` — Add PGN library administration and publishing | Adds library publishing/management workflow. |
| `8cf3a3e` — Add whitelist crawler and unknown-game cleanup | Establishes whitelist/player-targeted crawling and cleanup workflow. |
| `c8f0302` — Add hierarchical opening navigation and match filters | Adds opening hierarchy and cross-filter behavior. |
| `72de1af` — Add Vietnamese names for players, events, and openings | Adds localized-name support alongside source names. |

Current code is the authority for details after merges/fixes. In particular, history does not establish a separate crawler Compose worker, persistent row pinning, or CBL/CCW import support; those are not present in the audited runtime/UI/import code.

## 10. Fragile Areas, Constraints & Technical Debt

- **Schema evolution:** `schema.sql` is the only schema/migration mechanism, executed at application startup. Additions must be idempotent and safe on existing DBs; there is no versioned migration framework.
- **Schema splitter hazard:** `backend/db.py::split_sql()` ends a statement when a line ends with `;`; it does not understand dollar quoting or nested SQL blocks. Do not put PL/pgSQL `DO $$ ... ; ... END $$`, functions, or triggers containing internal semicolons in `backend/schema.sql`: the splitter will break the statement and startup may fail. Keep schema statements compatible with this simple splitter or implement a suitable migration/execution mechanism before such SQL is needed.
- **Shared source table:** archive and library reuse `games`; domain-sensitive filters (`source_type`, `game_type`, soft-delete state) must be retained so archive actions do not mutate book rows accidentally.
- **Crawler/admin coordination:** crawler uses a single daemon thread/advisory lock and local in-memory status, while state/checkpoints live in PostgreSQL. Do not assume a durable distributed job queue or that thread state survives process restart.
- **Engine contention:** one engine process and one asyncio lock per backend process; scoring is sequential over every mainline ply. Batch runtime scales with move count and per-position time; interactive priority can delay batches. Lock is not shared across multiple backend replicas.
- **Score semantics:** direct engine score/mate are separate; batch fallback stores mate as `mate*10000` in `red_scores`. Keep normalization and graph consumers consistent; do not treat this fallback as ordinary centipawns.
- **Different score projections:** score summary has six phase-side keys plus two side totals; `excitement`/`volatility` are derived from score swings and separately stored. Public API currently recognizes top-level `red_scores`; do not assume nested `pikafish` alone is enough.
- **Slug/ID boundary:** public match/viewer paths use slugs, while admin operations and Editor use database game IDs. Keep internal admin ID use distinct from public URLs.
- **Moves are structured data:** DhtmlXQ branches/comments and Editor tree need to survive parse/save/export. A string-only mainline operation can lose annotations/variations.
- **Filter boundary:** crawler `min_draw_ply` and Admin `<40` short-draw filter have different defaults/surfaces; changing one does not update the other.
- **Scoring row placement:** completed scores are reflected in place only for rows already present in the current client list; this is not persistent pinning and does not inject rows into another page/filter. Upload accepts PGN only and no CBL/CCW parser was found; Compose has no separate crawler worker. Verify before documenting or building on those assumptions.
- **Static/runtime mismatch:** Docker image copies source/static files and does not bind-mount repository; rebuild/recreate required to validate changes inside container.
- **External dependencies:** crawler relies on 01xq endpoints, cookies, retry/timeout behavior and remote data shape; converter depends on source field integrity and whitelist/mapping files. These are outside DB transaction guarantees.

## 11. Pre-Flight Verification Checklist

Before any code change, the AI Agent must be able to answer **yes** to each item:

1. Have I read this entire specification and checked the current diff/status without overwriting existing user changes?
2. Have I verified the exact requested files/modules and stated them, with affected contracts and constraints, to the user in Vietnamese before editing?
3. Am I running/debugging through Docker Compose without starting a host Python backend on port `8787`, and have I respected the read-only Pikafish mount?
4. Have I preserved the separation between 01xq archive/staging/hygiene and the `categories -> books -> chapters -> chapter_games` library?
5. Have I checked the actual schema/API/CLI contract instead of relying on the historical overview or assumptions about absent features?
6. If touching moves/evaluation, have I preserved variations/comments, SGK notation, Red-relative scores and the distinction between six phase scores, totals and derived metrics?
7. Have I reused shared renderer/evaluation helpers so Viewer, Editor and QUICK PREVIEW do not drift?
8. If this change affects architecture, schema, API, crawler, Compose or UI module structure and will be committed/pushed, will I update this specification from verified code/config before that operation?
