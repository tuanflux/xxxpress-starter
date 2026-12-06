"""Turn raw 01xq payloads into viewer-compatible game rows.

01xq numbers files from the left (x = 0..8) and ranks from Red's baseline
(y = 0 at the bottom, y = 9 at Black's top). The viewer uses DhtmlXQ
coordinates: y = 0 is Black's back rank and y = 9 is Red's back rank, which
is confirmed by the standard binit (Red's back rank is y = 9) and by
isForward() in js/app.js (Red advances when toY decreases). Stored moves
therefore flip both rank digits with new_y = 9 - y and leave files unchanged.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import secrets
import string
from datetime import datetime
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine

from backend.db import apply_schema, get_engine
from backend.importers.game_hygiene import scan_move_data
from backend.importers.event_translator import translate_event
from backend.importers.game_hygiene import is_ignored_source
from backend.importers.opening_translator import translate_opening
from backend.importers.player_translator import translate

# Same 32-piece layout the viewer falls back to when binit is missing.
STANDARD_BINIT = "8979695949392919097717866646260600102030405060708012720323436383"

PUBLIC_SLUG = re.compile(r"^[a-z0-9]{8}$")
_SLUG_ALPHABET = string.ascii_lowercase + string.digits

RESULT_BY_CODE = {2: "red_win", 1: "draw", 0: "black_win"}
RESULT_BY_TITLE = {"先胜": "red_win", "先勝": "red_win", "先和": "draw", "先负": "black_win", "先負": "black_win"}
CINIT_PIECES = {
    "r": ("black", "車"), "n": ("black", "馬"), "b": ("black", "象"),
    "a": ("black", "士"), "k": ("black", "將"), "c": ("black", "炮"), "p": ("black", "卒"),
    "R": ("red", "車"), "N": ("red", "馬"), "B": ("red", "相"),
    "A": ("red", "仕"), "K": ("red", "帥"), "C": ("red", "炮"), "P": ("red", "兵"),
}
STANDARD_PIECE_SLOTS = [
    ("red", "車"), ("red", "馬"), ("red", "相"), ("red", "仕"), ("red", "帥"),
    ("red", "仕"), ("red", "相"), ("red", "馬"), ("red", "車"),
    ("red", "炮"), ("red", "炮"),
    ("red", "兵"), ("red", "兵"), ("red", "兵"), ("red", "兵"), ("red", "兵"),
    ("black", "車"), ("black", "馬"), ("black", "象"), ("black", "士"), ("black", "將"),
    ("black", "士"), ("black", "象"), ("black", "馬"), ("black", "車"),
    ("black", "炮"), ("black", "炮"),
    ("black", "卒"), ("black", "卒"), ("black", "卒"), ("black", "卒"), ("black", "卒"),
]


def flip_movelist(contents: str) -> str:
    """Convert an 01xq Contents string into a DhtmlXQ movelist."""
    digits = str(contents or "").strip()
    if not digits or not digits.isdigit() or len(digits) % 4 != 0:
        raise ValueError("Contents is not a sequence of 4-digit moves")
    parts: list[str] = []
    for index in range(0, len(digits), 4):
        x1, y1, x2, y2 = (int(digits[index + offset]) for offset in range(4))
        if not (0 <= x1 <= 8 and 0 <= x2 <= 8 and 0 <= y1 <= 9 and 0 <= y2 <= 9):
            raise ValueError(f"move out of range: {digits[index:index + 4]}")
        parts.append(f"{x1}{9 - y1}{x2}{9 - y2}")
    return "".join(parts)


def initial_binit(c_init: str) -> str:
    """Map 01xq's empty, coordinate, or 90-square setup to DhtmlXQ binit."""
    raw = re.sub(r"\s+", "", c_init or "")
    if not raw:
        return STANDARD_BINIT
    if len(raw) == 90 and all(char in "rnbakcpRNBAKCP*" for char in raw):
        squares: dict[tuple[str, str], list[tuple[int, int]]] = {}
        for index, code in enumerate(raw):
            if code == "*":
                continue
            color, piece = CINIT_PIECES[code]
            squares.setdefault((color, piece), []).append((index % 9, index // 9))
        positions: list[tuple[int, int] | None] = [None] * len(STANDARD_PIECE_SLOTS)
        available: dict[tuple[str, str], list[int]] = {}
        for slot_index, slot in enumerate(STANDARD_PIECE_SLOTS):
            available.setdefault(slot, []).append(slot_index)
        for piece, locations in squares.items():
            slots = available.get(piece, [])
            if len(locations) > len(slots):
                raise ValueError(f"cInit contains too many {piece[1]} pieces")
            locations.sort(key=lambda square: square[0], reverse=piece[0] == "red")
            for slot, location in zip(slots, locations):
                positions[slot] = location
        return "".join("99" if position is None else f"{position[0]}{position[1]}" for position in positions)
    if len(raw) == 64 and raw.isdigit():
        flipped: list[str] = []
        for index in range(0, 64, 2):
            x = int(raw[index])
            y = int(raw[index + 1])
            # 9 in the file slot is the viewer's off-board sentinel, not a rank.
            if x <= 8 and y <= 9:
                y = 9 - y
            flipped.append(f"{x}{y}")
        return "".join(flipped)
    raise ValueError("cInit is neither empty, a 64-digit coordinate string, nor a valid 90-square board")


def red_scores(scores: list[Any]) -> list[float | int]:
    """Rebase 01xq side-to-move scores onto Red's point of view.

    Even indexes follow a Red move and were stored from Black's side, so they
    change sign. Odd indexes follow a Black move and already face Red.
    """
    normalized: list[float | int] = []
    for index, value in enumerate(scores or []):
        number = float(value)
        if index % 2 == 0:
            number = -number
        normalized.append(int(number) if number.is_integer() else number)
    return normalized


def content_hash(initial_fen: str, moves: str) -> str:
    return hashlib.sha256(f"{initial_fen}{moves}".encode("utf-8")).hexdigest()


def parse_result(n_result: Any, title: str) -> str:
    try:
        code = int(n_result)
    except (TypeError, ValueError):
        code = None
    mapped = RESULT_BY_CODE.get(code) if code is not None else None
    if mapped:
        return mapped
    for token, result in RESULT_BY_TITLE.items():
        if token in (title or ""):
            return result
    return "unknown"


def parse_match_date(value: str) -> tuple[int | None, str | None]:
    raw = re.sub(r"\D", "", value or "")
    if len(raw) != 8:
        return None, None
    try:
        stamp = datetime.strptime(raw, "%Y%m%d")
    except ValueError:
        return None, None
    return stamp.year, stamp.date().isoformat()


def split_event(title: str, red_name: str, black_name: str) -> tuple[str | None, str | None]:
    """Pull the event name and round label out of a 01xq title line."""
    text = title or ""
    for name in (red_name, black_name):
        if name:
            text = text.replace(name, " ")
    for token in RESULT_BY_TITLE:
        text = text.replace(token, " ")
    text = re.sub(r"\s+", " ", text).strip(" -")
    match = re.search(r"((?:第)?\d+轮.*)$", text)
    if not match:
        return (text or None), None
    event = text[: match.start()].strip(" -")
    return (event or None), match.group(1).strip()


def clean_text(value: Any) -> str:
    """Drop CR/LF and collapse leftover whitespace to a single space."""
    text_value = str(value or "").replace("\r", "").replace("\n", "")
    return re.sub(r"[ \t\f\v]+", " ", text_value).strip()


def _is_nullish(value: Any) -> bool:
    if value is None:
        return True
    if isinstance(value, str) and value.strip().lower() in {"", "null", "none"}:
        return True
    return False


def _as_float(value: Any) -> float | None:
    if _is_nullish(value):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def usable_analysis(raw: Any) -> dict[str, Any] | None:
    """Return analysis data only when it contains real scores, a score object, or a report.

    01xq answers unpublished engine data as the strings "null" with an empty scores list.
    That payload is a valid game with no AI data, so callers store NULL instead.
    """
    if not isinstance(raw, dict):
        return None
    scores = raw.get("scores")
    has_scores = isinstance(scores, list) and any(not _is_nullish(item) for item in scores)
    score = raw.get("score")
    has_score = isinstance(score, dict) and any(not _is_nullish(item) for item in score.values())
    report = raw.get("report")
    has_report = isinstance(report, dict) and bool(report)
    if has_scores or has_score or has_report:
        return raw
    return None


def build_analysis(raw: dict[str, Any] | None) -> tuple[dict[str, Any] | None, float | None, float | None]:
    raw = usable_analysis(raw)
    if not raw:
        return None, None, None
    scores = raw.get("scores")
    score = raw.get("score") if isinstance(raw.get("score"), dict) else None
    report = raw.get("report") if isinstance(raw.get("report"), dict) else None
    payload = {
        "red_scores": red_scores(scores) if isinstance(scores, list) else [],
        "score": score,
        "report": report,
    }
    if not payload["red_scores"] and payload["score"] is None and payload["report"] is None:
        return None, None, None
    return payload, _as_float(raw.get("excite")), _as_float(raw.get("volatility"))


def upsert_player(conn: Connection, name: str) -> int | None:
    """Match on the Chinese alias, then store the Vietnamese reading in name."""
    cleaned = clean_text(name)
    if not cleaned:
        return None
    info = translate(cleaned)
    alias = json.dumps([cleaned], ensure_ascii=False)
    found = conn.execute(
        text(
            """
            SELECT id, slug, name_verified FROM players
            WHERE aliases @> CAST(:alias AS jsonb) OR name = :zh
            ORDER BY id
            LIMIT 1
            """
        ),
        {"alias": alias, "zh": cleaned},
    ).mappings().first()
    fields = {
        "zh": cleaned,
        "alias": alias,
        "name": info["name_vi"] or cleaned,
        "pinyin": info["pinyin"] or None,
        "nickname": info["nickname"],
        "verified": bool(info["verified"]),
        "slug": allocate_public_slug(conn, "players"),
    }
    if found is not None:
        fields["id"] = found["id"]
        if found["name_verified"] is True:
            conn.execute(
                text(
                    """
                    UPDATE players
                    SET aliases = CASE
                        WHEN aliases @> CAST(:alias AS jsonb) THEN aliases
                        ELSE aliases || CAST(:alias AS jsonb)
                    END
                    WHERE id = :id
                    """
                ),
                {"id": found["id"], "alias": alias},
            )
            return int(found["id"])
        if PUBLIC_SLUG.fullmatch(found["slug"] or ""):
            fields["slug"] = found["slug"]
        conn.execute(
            text(
                """
                UPDATE players
                SET name = :name,
                    pinyin = :pinyin,
                    nickname = :nickname,
                    name_verified = :verified,
                    slug = :slug,
                    aliases = CASE
                        WHEN aliases @> CAST(:alias AS jsonb) THEN aliases
                        ELSE aliases || CAST(:alias AS jsonb)
                    END
                WHERE id = :id
                """
            ),
            fields,
        )
        return int(found["id"])
    return int(
        conn.execute(
            text(
                """
                INSERT INTO players (name, aliases, pinyin, nickname, name_verified, slug)
                VALUES (:name, CAST(:alias AS jsonb), :pinyin, :nickname, :verified, :slug)
                RETURNING id
                """
            ),
            fields,
        ).scalar_one()
    )


def upsert_event(conn: Connection, name: str | None, year: int | None) -> int | None:
    """Match the Chinese title, store Vietnamese in name, and keep a stable slug."""
    cleaned = clean_text(name)
    if not cleaned:
        return None
    info = translate_event(cleaned)
    alias = json.dumps([cleaned], ensure_ascii=False)
    found = conn.execute(
        text(
            """
            SELECT id, slug FROM events
            WHERE name_cn = :zh
               OR aliases @> CAST(:alias AS jsonb)
               OR name = :zh
            ORDER BY id
            LIMIT 1
            """
        ),
        {"zh": cleaned, "alias": alias},
    ).mappings().first()
    fields = {
        "zh": cleaned,
        "alias": alias,
        "name": info["name_vi"] or cleaned,
        "verified": bool(info["verified"]),
        "year": year,
        "slug": allocate_public_slug(conn, "events"),
    }
    if found is not None:
        fields["id"] = found["id"]
        if PUBLIC_SLUG.fullmatch(found["slug"] or ""):
            fields["slug"] = found["slug"]
        conn.execute(
            text(
                """
                UPDATE events
                SET name = :name,
                    name_cn = :zh,
                    name_verified = :verified,
                    year = COALESCE(year, :year),
                    slug = :slug,
                    aliases = CASE
                        WHEN aliases @> CAST(:alias AS jsonb) THEN aliases
                        ELSE aliases || CAST(:alias AS jsonb)
                    END
                WHERE id = :id
                """
            ),
            fields,
        )
        return int(found["id"])
    return int(
        conn.execute(
            text(
                """
                INSERT INTO events (name, name_cn, aliases, year, name_verified, slug)
                VALUES (:name, :zh, CAST(:alias AS jsonb), :year, :verified, :slug)
                RETURNING id
                """
            ),
            fields,
        ).scalar_one()
    )


def upsert_opening(conn: Connection, ecco_id: str, name_cn: str) -> int | None:
    """Match on the ECCO code and store the Vietnamese reading beside name_cn."""
    code = (ecco_id or "").strip()
    if not code:
        return None
    label = clean_text(name_cn) or ""
    found = conn.execute(
        text(
            """
            SELECT id, name_cn FROM openings
            WHERE ecco_code = :code
            ORDER BY id
            LIMIT 1
            """
        ),
        {"code": code},
    ).mappings().first()
    stored_cn = label or (str(found["name_cn"] or "") if found else "")
    info = translate_opening(code, stored_cn)
    fields = {
        "code": code,
        "name_cn": stored_cn or None,
        "name_vi": info["name_vi"] or stored_cn or None,
        "category": info["category"] or None,
        "sub_category": info["sub_category"],
        "verified": bool(info["verified"]),
    }
    if found is not None:
        fields["id"] = found["id"]
        conn.execute(
            text(
                """
                UPDATE openings
                SET name_cn = COALESCE(NULLIF(name_cn, ''), :name_cn),
                    name_vi = :name_vi,
                    category = :category,
                    sub_category = :sub_category,
                    name_verified = :verified
                WHERE id = :id
                """
            ),
            fields,
        )
        return int(found["id"])
    return int(
        conn.execute(
            text(
                """
                INSERT INTO openings (ecco_code, name_cn, name_vi, category, sub_category, name_verified)
                VALUES (:code, :name_cn, :name_vi, :category, :sub_category, :verified)
                RETURNING id
                """
            ),
            fields,
        ).scalar_one()
    )


def _game_record(row: dict[str, Any]) -> dict[str, Any]:
    game = row["game_json"] if isinstance(row["game_json"], dict) else json.loads(row["game_json"])
    analysis = row["analysis_json"]
    if isinstance(analysis, str):
        analysis = json.loads(analysis)
    source_id = int(row["source_id"])
    title = clean_text(game.get("title")) or "Ván cờ"
    red_name = clean_text(game.get("RName"))
    black_name = clean_text(game.get("BName"))
    binit = initial_binit(str(game.get("cInit") or ""))
    moves = flip_movelist(str(game.get("Contents") or ""))
    invalid_move = next(
        (issue for issue in scan_move_data(binit, moves) if issue["code"] == "invalid_moves"),
        None,
    )
    if invalid_move:
        raise ValueError(
            f"invalid 01xq move at ply {invalid_move['ply']}: {invalid_move['detail']}"
        )
    year, date_text = parse_match_date(str(game.get("MatchDate") or ""))
    event_name, round_name = split_event(title, red_name, black_name)
    tips = clean_text(game.get("Tips"))
    moves_data: dict[str, Any] = {
        "DhtmlXQ_title": title,
        "DhtmlXQ_binit": binit,
        "DhtmlXQ_movelist": moves,
    }
    if tips:
        moves_data["DhtmlXQ_comment0"] = tips
    ai_payload, excitement, volatility = build_analysis(analysis if isinstance(analysis, dict) else None)
    return {
        "title": title,
        "result": parse_result(game.get("nResult"), title),
        "red_name": red_name,
        "black_name": black_name,
        "event_name": event_name,
        "round_name": round_name,
        "year": year,
        "date_text": date_text,
        "ecco": clean_text(game.get("EccoId")),
        "fopen": clean_text(game.get("FOPEN")),
        "binit": binit,
        "moves": moves,
        "moves_data": json.dumps(moves_data, ensure_ascii=False),
        "total_main_moves": len(moves) // 4,
        "has_comments": bool(tips),
        "source_ref": str(source_id),
        "content_hash": content_hash(binit, moves),
        "ai_analysis": json.dumps(ai_payload, ensure_ascii=False) if ai_payload else None,
        "excitement": excitement,
        "volatility": volatility,
        "source_id": source_id,
    }


def allocate_public_slug(conn: Connection, table: str = "games") -> str:
    """Eight lowercase letters or digits. Uniqueness is per table."""
    if table not in {"games", "players", "events"}:
        raise ValueError(f"unsupported slug table: {table}")
    for _ in range(24):
        candidate = "".join(secrets.choice(_SLUG_ALPHABET) for _ in range(8))
        taken = conn.execute(
            text(f"SELECT 1 FROM {table} WHERE slug = :slug"),
            {"slug": candidate},
        ).scalar()
        if taken is None:
            return candidate
    raise RuntimeError("could not allocate a public slug")


def _write_game(conn: Connection, record: dict[str, Any]) -> None:
    if is_ignored_source(conn, record["source_id"]):
        return
    red_id = upsert_player(conn, record["red_name"])
    black_id = upsert_player(conn, record["black_name"])
    event_id = upsert_event(conn, record["event_name"], record["year"])
    opening_id = upsert_opening(conn, record["ecco"], record["fopen"])
    params = {
        **record,
        "red_id": red_id,
        "black_id": black_id,
        "event_id": event_id,
        "opening_id": opening_id,
    }
    existing = conn.execute(
        text(
            """
            SELECT id, source_type, source_ref, slug FROM games
            WHERE (source_type = '01xq' AND source_ref = :source_ref)
               OR content_hash = :content_hash
            ORDER BY CASE WHEN source_ref = :source_ref THEN 0 ELSE 1 END, id
            LIMIT 1
            """
        ),
        params,
    ).mappings().first()
    if existing and existing["source_type"] != "01xq":
        raise ValueError("content hash collides with a non-01xq game; left untouched")
    same_game = bool(existing and existing["source_ref"] == record["source_ref"])
    earlier_duplicate = False
    if existing and not same_game and str(existing["source_ref"] or "").isdigit():
        earlier_duplicate = int(existing["source_ref"]) < record["source_id"]
    if existing and earlier_duplicate:
        # Same position and moves already belong to a lower 01xq id.
        return
    kept = existing["slug"] if existing and PUBLIC_SLUG.fullmatch(existing["slug"] or "") else ""
    params["slug"] = kept or allocate_public_slug(conn)
    if existing:
        params["id"] = existing["id"]
        conn.execute(
            text(
                """
                UPDATE games SET
                    slug = :slug,
                    title = :title,
                    game_type = 'thuc_chien',
                    event_id = :event_id,
                    red_player_id = :red_id,
                    black_player_id = :black_id,
                    red_player_raw = :red_name,
                    black_player_raw = :black_name,
                    round_name = :round_name,
                    played_year = :year,
                    played_date_text = :date_text,
                    result = :result,
                    opening_id = :opening_id,
                    initial_fen = :binit,
                    mainline_moves = :moves,
                    moves_data = CAST(:moves_data AS jsonb),
                    total_main_moves = :total_main_moves,
                    has_variations = FALSE,
                    has_comments = :has_comments,
                    source_type = '01xq',
                    source_ref = :source_ref,
                    content_hash = :content_hash,
                    ai_analysis = CAST(:ai_analysis AS jsonb),
                    excitement = :excitement,
                    volatility = :volatility,
                    updated_at = now()
                WHERE id = :id
                """
            ),
            params,
        )
        return
    conn.execute(
        text(
            """
            INSERT INTO games (
                slug, title, game_type, event_id, red_player_id, black_player_id,
                red_player_raw, black_player_raw, round_name, played_year, played_date_text,
                result, opening_id, initial_fen, mainline_moves, moves_data, total_main_moves,
                has_variations, has_comments, source_type, source_ref, content_hash,
                ai_analysis, excitement, volatility
            ) VALUES (
                :slug, :title, 'thuc_chien', :event_id, :red_id, :black_id,
                :red_name, :black_name, :round_name, :year, :date_text,
                :result, :opening_id, :binit, :moves, CAST(:moves_data AS jsonb), :total_main_moves,
                FALSE, :has_comments, '01xq', :source_ref, :content_hash,
                CAST(:ai_analysis AS jsonb), :excitement, :volatility
            )
            """
        ),
        params,
    )


def convert_pending(engine: Engine, reconvert: bool = False) -> dict[str, int]:
    """Convert pending staging rows. One failure does not stop the batch."""
    status_filter = "WHERE convert_status = 'pending'" if not reconvert else "WHERE TRUE"
    with engine.connect() as conn:
        rows = conn.execute(
            text(f"""SELECT source_id, game_json, analysis_json FROM raw_01xq_games r
                {status_filter} AND NOT EXISTS (
                    SELECT 1 FROM ignored_01xq_games ignored WHERE ignored.source_game_id=r.source_id
                ) ORDER BY source_id""")
        ).mappings().all()
    converted = 0
    failed = 0
    with_analysis = 0
    ignored = 0
    for row in rows:
        source_id = int(row["source_id"])
        try:
            record = _game_record(dict(row))
            with engine.begin() as conn:
                is_ignored = is_ignored_source(conn, source_id)
                if is_ignored:
                    conn.execute(
                        text("""UPDATE raw_01xq_games SET convert_status='skipped',convert_error='Blacklisted by administrator'
                                WHERE source_id=:source_id"""),
                        {"source_id": source_id},
                    )
                    ignored += 1
                    continue
                _write_game(conn, record)
                conn.execute(
                    text(
                        """
                        UPDATE raw_01xq_games
                        SET convert_status = 'converted', convert_error = NULL, converted_at = now()
                        WHERE source_id = :source_id
                        """
                    ),
                    {"source_id": source_id},
                )
            converted += 1
            if record["ai_analysis"]:
                with_analysis += 1
        except Exception as exc:
            failed += 1
            message = str(exc).replace("\n", " ")[:500]
            with engine.begin() as conn:
                conn.execute(
                    text(
                        """
                        UPDATE raw_01xq_games
                        SET convert_status = 'failed', convert_error = :error, converted_at = NULL
                        WHERE source_id = :source_id
                        """
                    ),
                    {"source_id": source_id, "error": message},
                )
            print(f"convert failed {source_id}: {message}", flush=True)
    return {"converted": converted, "failed": failed, "with_analysis": with_analysis, "ignored": ignored, "seen": len(rows)}


def sample_converted(engine: Engine, start_id: int | None = None, end_id: int | None = None) -> dict[str, Any] | None:
    """Return one converted game so the flipped moves and Red scores can be checked."""
    clause = ""
    params: dict[str, Any] = {}
    if start_id is not None and end_id is not None:
        lo, hi = min(start_id, end_id), max(start_id, end_id)
        clause = "AND source_ref ~ '^[0-9]+$' AND source_ref::bigint BETWEEN :lo AND :hi"
        params = {"lo": lo, "hi": hi}
    with engine.connect() as conn:
        row = conn.execute(
            text(
                f"""
                SELECT source_ref, title, substring(mainline_moves FROM 1 FOR 16) AS moves,
                       ai_analysis, result, red_player_raw, black_player_raw
                FROM games
                WHERE source_type = '01xq' {clause}
                ORDER BY (ai_analysis IS NULL), source_ref
                LIMIT 1
                """
            ),
            params,
        ).mappings().first()
    if not row:
        return None
    analysis = row["ai_analysis"] if isinstance(row["ai_analysis"], dict) else {}
    scores = analysis.get("red_scores") if isinstance(analysis, dict) else None
    moves = row["moves"] or ""
    return {
        "source_ref": row["source_ref"],
        "title": row["title"],
        "result": row["result"],
        "red": row["red_player_raw"],
        "black": row["black_player_raw"],
        "first_moves": [moves[index:index + 4] for index in range(0, min(16, len(moves)), 4)],
        "red_scores_head": (scores or [])[:6],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Convert raw 01xq rows into games.")
    parser.add_argument("--reconvert", action="store_true", help="Convert every staging row, not only pending ones.")
    args = parser.parse_args(argv)
    engine = get_engine()
    apply_schema(engine)
    report = convert_pending(engine, reconvert=args.reconvert)
    print(
        f"converted={report['converted']} failed={report['failed']} "
        f"with_analysis={report['with_analysis']} seen={report['seen']}"
    )
    sample = sample_converted(engine)
    if sample:
        print("sample", json.dumps(sample, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
