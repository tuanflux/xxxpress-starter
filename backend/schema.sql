-- Normalized library schema. JSONB holds one DhtmlXQ game object for the viewer.

CREATE TABLE IF NOT EXISTS categories (
    id BIGSERIAL PRIMARY KEY,
    parent_id BIGINT REFERENCES categories (id) ON DELETE CASCADE,
    menu_group TEXT NOT NULL,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS books (
    id BIGSERIAL PRIMARY KEY,
    category_id BIGINT NOT NULL REFERENCES categories (id),
    title TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    author TEXT,
    description TEXT NOT NULL DEFAULT '',
    cover_url TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chapters (
    id BIGSERIAL PRIMARY KEY,
    book_id BIGINT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    slug TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    source_filename TEXT,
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
    content_hash TEXT NOT NULL UNIQUE,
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

INSERT INTO categories (parent_id, menu_group, name, slug, description, sort_order)
VALUES
    (NULL, 'ky_pho', 'Khai cuộc', 'khai-cuoc', '', 1),
    (NULL, 'ky_pho', 'Trung cuộc', 'trung-cuoc', '', 2),
    (NULL, 'ky_pho', 'Tàn cuộc', 'tan-cuoc', '', 3),
    (NULL, 'ky_pho', 'Sát cuộc', 'sat-cuoc', '', 4),
    (NULL, 'ky_pho', 'Phi đao', 'phi-dao', '', 5)
ON CONFLICT (slug) DO UPDATE SET
    name = EXCLUDED.name,
    sort_order = EXCLUDED.sort_order,
    parent_id = EXCLUDED.parent_id,
    is_active = TRUE;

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
ON CONFLICT (slug) DO UPDATE SET
    name = EXCLUDED.name,
    parent_id = EXCLUDED.parent_id,
    sort_order = EXCLUDED.sort_order,
    is_active = TRUE;
