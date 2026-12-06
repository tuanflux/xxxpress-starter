-- Normalized library schema. JSONB holds one DhtmlXQ game object for the viewer.

CREATE TABLE IF NOT EXISTS categories (
    id BIGSERIAL PRIMARY KEY,
    parent_id BIGINT REFERENCES categories (id) ON DELETE CASCADE,
    menu_group TEXT NOT NULL,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    is_published BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS site_menu_items (
    id BIGSERIAL PRIMARY KEY,
    parent_id BIGINT REFERENCES site_menu_items(id) ON DELETE CASCADE,
    source_category_id BIGINT REFERENCES categories(id) ON DELETE SET NULL,
    is_clickable BOOLEAN NOT NULL DEFAULT TRUE,
    label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 100),
    href TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
    is_published BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT site_menu_items_href_check CHECK (
        (is_clickable = FALSE AND (trim(href) IN ('', '#') OR length(trim(href)) BETWEEN 2 AND 500))
        OR (is_clickable = TRUE AND length(trim(href)) BETWEEN 2 AND 500)
    )
);

ALTER TABLE site_menu_items ADD COLUMN IF NOT EXISTS parent_id BIGINT REFERENCES site_menu_items(id) ON DELETE CASCADE;
ALTER TABLE site_menu_items ADD COLUMN IF NOT EXISTS source_category_id BIGINT REFERENCES categories(id) ON DELETE SET NULL;
ALTER TABLE site_menu_items ADD COLUMN IF NOT EXISTS is_clickable BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE site_menu_items DROP CONSTRAINT IF EXISTS site_menu_items_href_check;
ALTER TABLE site_menu_items ADD CONSTRAINT site_menu_items_href_check CHECK (
    (is_clickable = FALSE AND (trim(href) IN ('', '#') OR length(trim(href)) BETWEEN 2 AND 500))
    OR (is_clickable = TRUE AND length(trim(href)) BETWEEN 2 AND 500)
);
CREATE INDEX IF NOT EXISTS site_menu_items_parent_order_idx ON site_menu_items(parent_id,sort_order,id);
DROP INDEX IF EXISTS site_menu_items_source_category_uidx;
CREATE UNIQUE INDEX IF NOT EXISTS site_menu_items_source_parent_uidx
    ON site_menu_items(source_category_id, COALESCE(parent_id, 0))
    WHERE source_category_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS site_menu_seed_state (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    seeded BOOLEAN NOT NULL DEFAULT FALSE
);

INSERT INTO site_menu_seed_state(id) VALUES(1) ON CONFLICT(id) DO NOTHING;

CREATE TABLE IF NOT EXISTS site_menu_kypho_seed_state (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    seeded BOOLEAN NOT NULL DEFAULT FALSE
);

INSERT INTO site_menu_kypho_seed_state(id) VALUES(1) ON CONFLICT(id) DO NOTHING;

CREATE TABLE IF NOT EXISTS site_menu_kypho_books_seed_state (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    seeded BOOLEAN NOT NULL DEFAULT FALSE
);

INSERT INTO site_menu_kypho_books_seed_state(id) VALUES(1) ON CONFLICT(id) DO NOTHING;

INSERT INTO site_menu_items(label,href,purpose,sort_order,is_published)
SELECT seed.label,seed.href,seed.purpose,seed.sort_order,TRUE
FROM (VALUES
    ('Ván cờ','#/van-co','Danh sách ván cờ công khai',1),
    ('Giải đấu','#/giai-dau','Danh sách giải đấu',2),
    ('Kỳ thủ','#/ky-thu','Danh bạ kỳ thủ',3),
    ('Khai cuộc','#/khai-cuoc','Thư viện khai cuộc',4),
    ('Kỳ phổ','#/ky-pho','Thư viện kỳ phổ',5),
    ('Bài tập','#/bai-tap','Mục bài tập',6),
    ('Tin tức','#/tin-tuc','Mục tin tức',7)
) AS seed(label,href,purpose,sort_order)
WHERE EXISTS (SELECT 1 FROM site_menu_seed_state WHERE id=1 AND seeded=FALSE);

UPDATE site_menu_seed_state SET seeded=TRUE WHERE id=1 AND seeded=FALSE;

CREATE TABLE IF NOT EXISTS admin_users (
    id BIGSERIAL PRIMARY KEY,
    username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin','editor','viewer')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_login_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS admin_users_username_lower_uidx ON admin_users (lower(username));

CREATE TABLE IF NOT EXISTS admin_sessions (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_sessions_expiry_idx ON admin_sessions (expires_at);
CREATE INDEX IF NOT EXISTS admin_sessions_user_idx ON admin_sessions (user_id);

CREATE TABLE IF NOT EXISTS books (
    id BIGSERIAL PRIMARY KEY,
    category_id BIGINT NOT NULL REFERENCES categories (id),
    title TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    author TEXT,
    description TEXT NOT NULL DEFAULT '',
    cover_url TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    is_published BOOLEAN NOT NULL DEFAULT TRUE
);

ALTER TABLE site_menu_items ADD COLUMN IF NOT EXISTS source_book_id BIGINT REFERENCES books(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS site_menu_items_source_book_parent_uidx
    ON site_menu_items(source_book_id, COALESCE(parent_id, 0))
    WHERE source_book_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS chapters (
    id BIGSERIAL PRIMARY KEY,
    book_id BIGINT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    slug TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    source_filename TEXT,
    is_published BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE (book_id, slug)
);

CREATE TABLE IF NOT EXISTS players (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    aliases JSONB NOT NULL DEFAULT '[]'::jsonb,
    country TEXT,
    title TEXT,
    elo INTEGER,
    bio TEXT
);

CREATE TABLE IF NOT EXISTS events (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    aliases JSONB NOT NULL DEFAULT '[]'::jsonb,
    year INTEGER,
    location TEXT
);

CREATE TABLE IF NOT EXISTS openings (
    id BIGSERIAL PRIMARY KEY,
    ecco_code TEXT,
    name_vi TEXT,
    name_cn TEXT,
    moves_prefix TEXT
);

CREATE TABLE IF NOT EXISTS games (
    id BIGSERIAL PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    game_type TEXT NOT NULL DEFAULT 'ky_pho',
    event_id BIGINT REFERENCES events (id),
    red_player_id BIGINT REFERENCES players (id),
    black_player_id BIGINT REFERENCES players (id),
    red_player_raw TEXT,
    black_player_raw TEXT,
    round_name TEXT,
    played_year INTEGER,
    played_date_text TEXT,
    result TEXT NOT NULL DEFAULT 'unknown',
    opening_id BIGINT REFERENCES openings (id),
    initial_fen TEXT,
    mainline_moves TEXT,
    moves_data JSONB NOT NULL,
    total_main_moves INTEGER NOT NULL DEFAULT 0,
    has_variations BOOLEAN NOT NULL DEFAULT FALSE,
    has_comments BOOLEAN NOT NULL DEFAULT FALSE,
    source_type TEXT NOT NULL DEFAULT 'dhtmlxq_json',
    source_ref TEXT,
    is_published BOOLEAN NOT NULL DEFAULT TRUE,
    content_hash TEXT NOT NULL UNIQUE,
    editor_tree JSONB,
    editor_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT games_type_chk CHECK (game_type IN ('ky_pho', 'thuc_chien', 'bai_tap')),
    CONSTRAINT games_result_chk CHECK (result IN ('red_win', 'black_win', 'draw', 'unknown'))
);

CREATE TABLE IF NOT EXISTS chapter_games (
    chapter_id BIGINT NOT NULL REFERENCES chapters (id) ON DELETE CASCADE,
    game_id BIGINT NOT NULL REFERENCES games (id) ON DELETE CASCADE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (chapter_id, game_id)
);

CREATE TABLE IF NOT EXISTS pgn_import_logs (
    id BIGSERIAL PRIMARY KEY,
    game_id BIGINT REFERENCES games (id) ON DELETE SET NULL,
    chapter_id BIGINT REFERENCES chapters (id) ON DELETE SET NULL,
    category_name TEXT NOT NULL DEFAULT '',
    book_name TEXT NOT NULL DEFAULT '',
    chapter_name TEXT NOT NULL DEFAULT '',
    filename TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('success', 'error')),
    main_moves_count INTEGER NOT NULL DEFAULT 0,
    variations_count INTEGER NOT NULL DEFAULT 0,
    viewer_url TEXT NOT NULL DEFAULT '',
    pipeline_log JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE pgn_import_logs ADD COLUMN IF NOT EXISTS chapter_id BIGINT REFERENCES chapters (id) ON DELETE SET NULL;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE books ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE chapters ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE games ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS categories_parent_idx ON categories (parent_id);
CREATE INDEX IF NOT EXISTS categories_menu_group_idx ON categories (menu_group, sort_order);
CREATE INDEX IF NOT EXISTS books_category_idx ON books (category_id, sort_order);
CREATE INDEX IF NOT EXISTS books_title_idx ON books (title);
CREATE INDEX IF NOT EXISTS chapters_book_idx ON chapters (book_id, sort_order);
CREATE INDEX IF NOT EXISTS games_title_idx ON games (title);
CREATE INDEX IF NOT EXISTS games_played_year_idx ON games (played_year);
CREATE INDEX IF NOT EXISTS games_event_idx ON games (event_id);
CREATE INDEX IF NOT EXISTS games_red_player_idx ON games (red_player_id);
CREATE INDEX IF NOT EXISTS games_black_player_idx ON games (black_player_id);
CREATE INDEX IF NOT EXISTS chapter_games_game_idx ON chapter_games (game_id);
CREATE INDEX IF NOT EXISTS pgn_import_logs_game_idx ON pgn_import_logs (game_id);
CREATE INDEX IF NOT EXISTS pgn_import_logs_chapter_idx ON pgn_import_logs (chapter_id, created_at DESC);
CREATE INDEX IF NOT EXISTS pgn_import_logs_created_idx ON pgn_import_logs (created_at DESC);

ALTER TABLE games ADD COLUMN IF NOT EXISTS ai_analysis JSONB;
ALTER TABLE games ADD COLUMN IF NOT EXISTS excitement DOUBLE PRECISION;
ALTER TABLE games ADD COLUMN IF NOT EXISTS volatility DOUBLE PRECISION;
ALTER TABLE games ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE games ADD COLUMN IF NOT EXISTS deleted_from_chapter_id BIGINT;
ALTER TABLE games ADD COLUMN IF NOT EXISTS deleted_from_path TEXT NOT NULL DEFAULT '';
ALTER TABLE games ADD COLUMN IF NOT EXISTS hygiene_status TEXT NOT NULL DEFAULT 'unchecked';
ALTER TABLE games ADD COLUMN IF NOT EXISTS hygiene_issues JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE games ADD COLUMN IF NOT EXISTS editor_tree JSONB;
ALTER TABLE games ADD COLUMN IF NOT EXISTS editor_meta JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS games_excitement_idx ON games (excitement);
CREATE INDEX IF NOT EXISTS games_deleted_at_idx ON games (deleted_at) WHERE deleted_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS raw_01xq_games (
    source_id BIGINT PRIMARY KEY,
    comm_id TEXT,
    game_json JSONB NOT NULL,
    analysis_json JSONB,
    convert_status TEXT NOT NULL DEFAULT 'pending',
    convert_error TEXT,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    converted_at TIMESTAMPTZ,
    CONSTRAINT raw_01xq_convert_status_chk CHECK (convert_status IN ('pending', 'converted', 'failed', 'skipped'))
);

CREATE TABLE IF NOT EXISTS ignored_01xq_games (
    source_game_id BIGINT PRIMARY KEY,
    reason TEXT NOT NULL DEFAULT 'Removed by administrator',
    rejected_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS raw_01xq_games_comm_id_idx ON raw_01xq_games (comm_id);
CREATE INDEX IF NOT EXISTS raw_01xq_games_status_idx ON raw_01xq_games (convert_status);
CREATE INDEX IF NOT EXISTS games_hygiene_status_idx ON games (hygiene_status) WHERE source_type = '01xq';

CREATE TABLE IF NOT EXISTS raw_kydao_games (
    source_ref TEXT PRIMARY KEY,
    game_json JSONB NOT NULL,
    convert_status TEXT NOT NULL DEFAULT 'pending',
    convert_error TEXT,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    converted_at TIMESTAMPTZ,
    CONSTRAINT raw_kydao_convert_status_chk CHECK (convert_status IN ('pending', 'converted', 'failed', 'duplicate'))
);

CREATE INDEX IF NOT EXISTS raw_kydao_games_status_idx ON raw_kydao_games (convert_status);
ALTER TABLE raw_kydao_games DROP CONSTRAINT IF EXISTS raw_kydao_convert_status_chk;
ALTER TABLE raw_kydao_games ADD CONSTRAINT raw_kydao_convert_status_chk
    CHECK (convert_status IN ('pending', 'converted', 'failed', 'duplicate'));

CREATE TABLE IF NOT EXISTS kydao_crawl_state (
    state_key TEXT PRIMARY KEY,
    scope TEXT NOT NULL CHECK (scope IN ('directory', 'selected')),
    directory_filter TEXT NOT NULL CHECK (directory_filter IN ('vietnam', 'champions', 'all')),
    directory_page INTEGER NOT NULL DEFAULT 1,
    directory_index INTEGER NOT NULL DEFAULT 0,
    current_player_id TEXT,
    current_player_name TEXT,
    completed BOOLEAN NOT NULL DEFAULT FALSE,
    meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS kydao_crawl_players (
    scope TEXT NOT NULL CHECK (scope IN ('directory', 'selected')),
    directory_filter TEXT NOT NULL CHECK (directory_filter IN ('vietnam', 'champions', 'all')),
    kydao_player_id TEXT NOT NULL,
    profile_url TEXT NOT NULL,
    player_name TEXT NOT NULL,
    nickname TEXT,
    player_id BIGINT REFERENCES players(id) ON DELETE SET NULL,
    expected_games INTEGER,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'in_progress', 'completed')),
    last_game_page INTEGER NOT NULL DEFAULT 0,
    games_processed INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (scope, directory_filter, kydao_player_id)
);

CREATE INDEX IF NOT EXISTS kydao_crawl_players_status_idx
    ON kydao_crawl_players (scope, directory_filter, status, updated_at);

CREATE TABLE IF NOT EXISTS kydao_failed_games (
    id BIGSERIAL PRIMARY KEY,
    source_ref TEXT NOT NULL UNIQUE,
    game_url TEXT,
    player_context TEXT,
    player_name TEXT,
    stage TEXT NOT NULL
        CHECK (stage IN ('fetch_detail', 'convert', 'resolve_player', 'import')),
    error_type TEXT NOT NULL,
    error_message TEXT NOT NULL,
    retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
    status TEXT NOT NULL DEFAULT 'pending_review'
        CHECK (status IN ('pending_review', 'retried_ok', 'ignored')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS kydao_failed_games_status_idx
    ON kydao_failed_games (status, updated_at);

CREATE UNIQUE INDEX IF NOT EXISTS games_kydao_source_ref_uidx
    ON games (source_ref)
    WHERE source_type = 'kydao' AND source_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS crawler_state (
    source_name TEXT PRIMARY KEY,
    newest_id BIGINT,
    oldest_id BIGINT,
    last_run_at TIMESTAMPTZ,
    meta JSONB NOT NULL DEFAULT '{}'::jsonb
);

ALTER TABLE players ADD COLUMN IF NOT EXISTS pinyin TEXT;
ALTER TABLE players ADD COLUMN IF NOT EXISTS nickname TEXT;
ALTER TABLE players ADD COLUMN IF NOT EXISTS name_verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE players ADD COLUMN IF NOT EXISTS slug TEXT;

ALTER TABLE events ADD COLUMN IF NOT EXISTS slug TEXT;
ALTER TABLE events ADD COLUMN IF NOT EXISTS name_cn TEXT;
ALTER TABLE events ADD COLUMN IF NOT EXISTS name_verified BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE openings ADD COLUMN IF NOT EXISTS category TEXT;
ALTER TABLE openings ADD COLUMN IF NOT EXISTS sub_category TEXT;
ALTER TABLE openings ADD COLUMN IF NOT EXISTS name_verified BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS players_slug_uidx ON players (slug);
CREATE UNIQUE INDEX IF NOT EXISTS events_slug_uidx ON events (slug);
CREATE INDEX IF NOT EXISTS games_event_idx ON games (event_id);
CREATE INDEX IF NOT EXISTS games_red_player_idx ON games (red_player_id);
CREATE INDEX IF NOT EXISTS games_black_player_idx ON games (black_player_id);

CREATE UNIQUE INDEX IF NOT EXISTS openings_ecco_code_uidx
    ON openings (ecco_code)
    WHERE ecco_code IS NOT NULL AND ecco_code <> '';

INSERT INTO categories (parent_id, menu_group, name, slug, description, sort_order)
VALUES
    (NULL, 'ky_pho', 'Khai cuộc', 'khai-cuoc', '', 1),
    (NULL, 'ky_pho', 'Trung cuộc', 'trung-cuoc', '', 2),
    (NULL, 'ky_pho', 'Tàn cuộc', 'tan-cuoc', '', 3),
    (NULL, 'ky_pho', 'Sát cuộc', 'sat-cuoc', '', 4),
    (NULL, 'ky_pho', 'Phi đao', 'phi-dao', '', 5)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO categories (parent_id, menu_group, name, slug, description, sort_order)
SELECT p.id, 'ky_pho', v.name, v.slug, '', v.sort_order
FROM categories p
JOIN (
    VALUES
        ('Pháo đầu đối Bình phong mã', 'phao-dau-doi-binh-phong-ma', 1),
        ('Pháo đầu đối Phản cung mã', 'phao-dau-doi-phan-cung-ma', 2),
        ('Phi tượng', 'phi-tuong', 3),
        ('Thuận pháo', 'thuan-phao', 4),
        ('Nghịch pháo', 'nghich-phao', 5)
) AS v(name, slug, sort_order) ON TRUE
WHERE p.slug = 'khai-cuoc'
ON CONFLICT (slug) DO NOTHING;
