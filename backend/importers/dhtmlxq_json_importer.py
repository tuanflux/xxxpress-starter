"""Import DhtmlXQ chapter JSON from Datas/ into PostgreSQL.

Only Datas/ is read. The lowercase data/ folder is an unused copy and is ignored
so games are not inserted twice.

Re-running updates rows by content hash or slug and rebuilds chapter links.
"""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Connection

from backend.db import ROOT, apply_schema, check_connection, get_engine
from backend.importers.game_hygiene import scan_move_data
from backend.textutil import humanize_stem, slugify, unique_slug

DATAS_DIR = ROOT / "Datas"
BOOK_CATEGORY_SLUG = "tan-cuoc"
STANDARD_BINIT = "8979695949392919097717866646260600102030405060708012720323436383"


def canonical_hash(game: dict[str, Any]) -> str:
    payload = json.dumps(game, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def main_move_count(movelist: str) -> int:
    compact = re.sub(r"\s+", "", movelist or "")
    return len(compact) // 4


def _validate_coordinate_sequence(movelist: str, label: str) -> str:
    compact = re.sub(r"\s+", "", movelist or "")
    if len(compact) % 4:
        raise ValueError(f"{label} is not a sequence of 4-digit moves")
    for offset in range(0, len(compact), 4):
        move = compact[offset:offset + 4]
        if not re.fullmatch(r"\d{4}", move):
            raise ValueError(f"{label} contains an invalid move at ply {offset // 4 + 1}: {move!r}")
        x1, y1, x2, y2 = map(int, move)
        if x1 > 8 or x2 > 8 or y1 > 9 or y2 > 9:
            raise ValueError(f"{label} has an out-of-board move at ply {offset // 4 + 1}: {move}")
    return compact


def validate_dhtmlxq_game(game: dict[str, Any]) -> None:
    title = str(game.get("DhtmlXQ_title") or "DhtmlXQ game")
    movelist = _validate_coordinate_sequence(str(game.get("DhtmlXQ_movelist") or ""), title)
    binit = str(game.get("DhtmlXQ_binit") or STANDARD_BINIT)
    invalid = next(
        (issue for issue in scan_move_data(binit, movelist) if issue["code"] == "invalid_moves"),
        None,
    )
    if invalid:
        raise ValueError(f"{title} has an invalid mainline at ply {invalid['ply']}: {invalid['detail']}")
    for key, value in game.items():
        if key.startswith("DhtmlXQ_move_"):
            _validate_coordinate_sequence(str(value or ""), f"{title} variation {key}")


def load_info(book_dir: Path) -> dict[str, Any]:
    info_path = book_dir / "info.json"
    if not info_path.is_file():
        return {}
    try:
        data = json.loads(info_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def extract_games(payload: Any) -> list[dict[str, Any]]:
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]
    if not isinstance(payload, dict):
        return []
    data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
    games = data.get("DhtmlXQ") if isinstance(data, dict) else None
    if isinstance(games, list):
        return [item for item in games if isinstance(item, dict)]
    if data.get("DhtmlXQ_movelist") or data.get("DhtmlXQ_binit"):
        return [data]
    return []


def upsert_book(conn: Connection, info: dict[str, Any], folder_name: str) -> tuple[int, str]:
    category_id = conn.execute(
        text("SELECT id FROM categories WHERE slug = :slug"),
        {"slug": BOOK_CATEGORY_SLUG},
    ).scalar_one()
    slug = slugify(str(info.get("title") or folder_name))
    row = conn.execute(
        text(
            """
            INSERT INTO books (category_id, title, slug, author, description, cover_url, sort_order)
            VALUES (:category_id, :title, :slug, :author, :description, :cover_url, 0)
            ON CONFLICT (slug) DO UPDATE SET
                category_id = EXCLUDED.category_id,
                title = EXCLUDED.title,
                author = EXCLUDED.author,
                description = EXCLUDED.description,
                cover_url = EXCLUDED.cover_url
            RETURNING id
            """
        ),
        {
            "category_id": category_id,
            "title": str(info.get("title") or humanize_stem(folder_name)),
            "slug": slug,
            "author": info.get("author"),
            "description": str(info.get("description") or ""),
            "cover_url": info.get("cover") if isinstance(info.get("cover"), str) else None,
        },
    ).scalar_one()
    return int(row), slug


def upsert_chapter(
    conn: Connection,
    book_id: int,
    title: str,
    slug: str,
    sort_order: int,
    source_filename: str,
) -> int:
    return int(
        conn.execute(
            text(
                """
                INSERT INTO chapters (book_id, title, slug, sort_order, source_filename)
                VALUES (:book_id, :title, :slug, :sort_order, :source_filename)
                ON CONFLICT (book_id, slug) DO UPDATE SET
                    title = EXCLUDED.title,
                    sort_order = EXCLUDED.sort_order,
                    source_filename = EXCLUDED.source_filename
                RETURNING id
                """
            ),
            {
                "book_id": book_id,
                "title": title,
                "slug": slug,
                "sort_order": sort_order,
                "source_filename": source_filename,
            },
        ).scalar_one()
    )


def upsert_game(
    conn: Connection,
    game: dict[str, Any],
    slug: str,
    source_ref: str,
) -> int:
    validate_dhtmlxq_game(game)
    digest = canonical_hash(game)
    movelist = str(game.get("DhtmlXQ_movelist") or "")
    flags = {
        "title": str(game.get("DhtmlXQ_title") or slug),
        "initial_fen": game.get("DhtmlXQ_binit"),
        "mainline_moves": movelist,
        "moves_data": json.dumps(game, ensure_ascii=False),
        "total_main_moves": main_move_count(movelist),
        "has_variations": any(key.startswith("DhtmlXQ_move_") for key in game),
        "has_comments": any(key.startswith("DhtmlXQ_comment") for key in game),
        "source_ref": source_ref,
        "content_hash": digest,
        "slug": slug,
    }
    existing = conn.execute(
        text("SELECT id FROM games WHERE content_hash = :content_hash"),
        {"content_hash": digest},
    ).scalar()
    if existing is None:
        existing = conn.execute(
            text("SELECT id FROM games WHERE slug = :slug"),
            {"slug": slug},
        ).scalar()
    if existing is not None:
        conn.execute(
            text(
                """
                UPDATE games SET
                    slug = :slug,
                    title = :title,
                    initial_fen = :initial_fen,
                    mainline_moves = :mainline_moves,
                    moves_data = CAST(:moves_data AS jsonb),
                    total_main_moves = :total_main_moves,
                    has_variations = :has_variations,
                    has_comments = :has_comments,
                    source_type = 'dhtmlxq_json',
                    source_ref = :source_ref,
                    content_hash = :content_hash,
                    game_type = 'ky_pho',
                    result = 'unknown',
                    updated_at = now()
                WHERE id = :id
                """
            ),
            {**flags, "id": existing},
        )
        return int(existing)
    new_id = conn.execute(
        text(
            """
            INSERT INTO games (
                slug, title, game_type, result, initial_fen, mainline_moves, moves_data,
                total_main_moves, has_variations, has_comments, source_type, source_ref, content_hash
            ) VALUES (
                :slug, :title, 'ky_pho', 'unknown', :initial_fen, :mainline_moves, CAST(:moves_data AS jsonb),
                :total_main_moves, :has_variations, :has_comments, 'dhtmlxq_json', :source_ref, :content_hash
            )
            RETURNING id
            """
        ),
        flags,
    ).scalar_one()
    return int(new_id)


def import_datas(conn: Connection) -> dict[str, int]:
    if not DATAS_DIR.is_dir():
        raise FileNotFoundError(f"JSON source folder is missing: {DATAS_DIR}")

    chapter_count = 0
    game_count = 0
    for book_dir in sorted(p for p in DATAS_DIR.iterdir() if p.is_dir()):
        info = load_info(book_dir)
        book_id, book_slug = upsert_book(conn, info, book_dir.name)
        mapping = info.get("chapters") if isinstance(info.get("chapters"), dict) else {}
        files = sorted(
            p
            for p in book_dir.iterdir()
            if p.is_file() and p.suffix.lower() == ".json" and p.name.lower() != "info.json"
        )
        used_slugs: set[str] = set()
        for sort_order, path in enumerate(files):
            display = str(mapping.get(path.name) or humanize_stem(path.name))
            chapter_slug = unique_slug(slugify(display or path.stem), used_slugs)
            chapter_id = upsert_chapter(conn, book_id, display, chapter_slug, sort_order, path.name)
            payload = json.loads(path.read_text(encoding="utf-8"))
            games = extract_games(payload)
            conn.execute(
                text("DELETE FROM chapter_games WHERE chapter_id = :chapter_id"),
                {"chapter_id": chapter_id},
            )
            for index, game in enumerate(games, start=1):
                game_slug = f"{book_slug}-{chapter_slug}-{index:04d}"
                source_ref = f"{path.relative_to(ROOT).as_posix()}#{index - 1}"
                if not game.get("DhtmlXQ_title"):
                    game = dict(game)
                    game["DhtmlXQ_title"] = f"Ván {index}"
                game_id = upsert_game(conn, game, game_slug, source_ref)
                conn.execute(
                    text(
                        """
                        INSERT INTO chapter_games (chapter_id, game_id, sort_order)
                        VALUES (:chapter_id, :game_id, :sort_order)
                        ON CONFLICT (chapter_id, game_id) DO UPDATE SET
                            sort_order = EXCLUDED.sort_order
                        """
                    ),
                    {"chapter_id": chapter_id, "game_id": game_id, "sort_order": index - 1},
                )
                game_count += 1
            chapter_count += 1
    return {"chapters": chapter_count, "games": game_count}


def main() -> int:
    engine = get_engine()
    print(check_connection(engine).split(",")[0])
    apply_schema(engine)
    with engine.begin() as conn:
        report = import_datas(conn)
        linked = conn.execute(text("SELECT count(*) FROM chapter_games")).scalar_one()
        stored = conn.execute(text("SELECT count(*) FROM games")).scalar_one()
    print(f"chapters={report['chapters']}")
    print(f"game_rows={stored}")
    print(f"chapter_links={linked}")
    print(f"imported_positions={report['games']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
