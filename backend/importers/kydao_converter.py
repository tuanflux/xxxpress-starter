"""Decode, normalize, and import kydao.net Xiangqi games."""

from __future__ import annotations

import base64
import hashlib
import json
import re
import unicodedata
from collections.abc import Iterable, Mapping
from typing import Any

from opencc import OpenCC
from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine

from backend.importers.xq01_converter import (
    STANDARD_PIECE_SLOTS,
    allocate_public_slug,
)

PIECE_BY_FEN = {
    "r": "X", "n": "M", "h": "M", "b": "V", "e": "V", "a": "S", "k": "T", "c": "P", "p": "C",
}
MOVE_PATTERN = re.compile(
    r"(?P<piece>[XMPVSTC])(?P<hint>[ts])?(?P<source>[1-9])?"
    r"(?P<action>[./-])(?P<destination>[1-9])",
    re.IGNORECASE,
)
SLOT_NAMES = {
    ("red", "X"): "車", ("black", "X"): "車",
    ("red", "M"): "馬", ("black", "M"): "馬",
    ("red", "V"): "相", ("black", "V"): "象",
    ("red", "S"): "仕", ("black", "S"): "士",
    ("red", "T"): "帥", ("black", "T"): "將",
    ("red", "P"): "炮", ("black", "P"): "炮",
    ("red", "C"): "兵", ("black", "C"): "卒",
}


def decode_move_list(value: str, source_ref: str, salt_offset: int | None = None) -> str:
    """Remove the injected source ID and decode the padded Base64 move list."""
    raw = str(value or "")
    if salt_offset is not None:
        if salt_offset < 0:
            raise ValueError("salt_offset cannot be negative")
        end = salt_offset + len(source_ref)
        if raw[salt_offset:end] != source_ref:
            raise ValueError("strMoveList does not contain the source ID at salt_offset")
        raw = raw[:salt_offset] + raw[end:]
    else:
        raw = raw.replace(str(source_ref), "")
    encoded = re.sub(r"\s+", "", raw)
    if not encoded:
        raise ValueError("strMoveList is empty after removing the source ID")
    encoded += "=" * (-len(encoded) % 4)
    try:
        decoded = base64.b64decode(encoded, validate=True).decode("utf-8")
    except (ValueError, UnicodeDecodeError) as exc:
        raise ValueError("strMoveList is not valid Base64-encoded UTF-8") from exc
    return re.sub(r"\s+", "", decoded)


def tokenize_moves(move_list: str) -> list[tuple[str, int | None, str, int]]:
    compact = re.sub(r"\s+", "", str(move_list or ""))
    moves: list[tuple[str, int | None, str, int]] = []
    offset = 0
    for match in MOVE_PATTERN.finditer(compact):
        if match.start() != offset:
            raise ValueError(f"Unrecognized move notation at offset {offset}")
        piece = match.group("piece").upper() + (match.group("hint") or "").lower()
        source_file = int(match.group("source")) if match.group("source") else None
        action = match.group("action")
        destination = int(match.group("destination"))
        moves.append((piece, source_file, action, destination))
        offset = match.end()
    if offset != len(compact):
        raise ValueError(f"Unrecognized move notation at offset {offset}")
    if not moves:
        raise ValueError("strMoveList contains no moves")
    return moves


def _fen_board(fen: str, default_side: str | None = None) -> tuple[list[list[str | None]], str]:
    fields = str(fen or "").strip().split()
    if not fields:
        raise ValueError("beginFEN must include a board")
    ranks = fields[0].split("/")
    if len(ranks) != 10:
        raise ValueError("beginFEN must describe a 10-rank Xiangqi board")
    board: list[list[str | None]] = []
    for rank in ranks:
        row: list[str | None] = []
        for token in rank:
            if token.isdigit():
                row.extend([None] * int(token))
            elif token.lower() in PIECE_BY_FEN:
                row.append(PIECE_BY_FEN[token.lower()] if token.isupper() else PIECE_BY_FEN[token.lower()].lower())
            else:
                raise ValueError(f"Unsupported FEN piece {token!r}")
        if len(row) != 9:
            raise ValueError("Every beginFEN rank must contain exactly nine files")
        board.append(row)
    side_field = fields[1].lower() if len(fields) > 1 else str(default_side or "").lower()
    if side_field not in {"w", "b", "r"}:
        raise ValueError("beginFEN side to move must be w, r, or b")
    return board, "red" if side_field in {"w", "r"} else "black"


def _binit(board: list[list[str | None]]) -> str:
    slots: dict[tuple[str, str], list[int]] = {}
    for index, slot in enumerate(STANDARD_PIECE_SLOTS):
        slots.setdefault(slot, []).append(index)
    positions: list[tuple[int, int] | None] = [None] * len(STANDARD_PIECE_SLOTS)
    found: dict[tuple[str, str], list[tuple[int, int]]] = {}
    for y, row in enumerate(board):
        for x, piece in enumerate(row):
            if piece is None:
                continue
            color = "red" if piece.isupper() else "black"
            found.setdefault((color, SLOT_NAMES[(color, piece.upper())]), []).append((x, y))
    for piece, locations in found.items():
        piece_slots = slots.get(piece, [])
        if len(locations) > len(piece_slots):
            raise ValueError(f"beginFEN contains too many {piece[1]} pieces")
        locations.sort(key=lambda square: square[0], reverse=piece[0] == "red")
        for slot, location in zip(piece_slots, locations):
            positions[slot] = location
    return "".join("99" if position is None else f"{position[0]}{position[1]}" for position in positions)


def _side(piece: str) -> str:
    return "red" if piece.isupper() else "black"


def _in_bounds(x: int, y: int) -> bool:
    return 0 <= x < 9 and 0 <= y < 10


def _palace(x: int, y: int, side: str) -> bool:
    return 3 <= x <= 5 and (7 <= y <= 9 if side == "red" else 0 <= y <= 2)


def _line_clear(board: list[list[str | None]], sx: int, sy: int, tx: int, ty: int) -> int:
    dx = (tx > sx) - (tx < sx)
    dy = (ty > sy) - (ty < sy)
    x, y = sx + dx, sy + dy
    occupied = 0
    while (x, y) != (tx, ty):
        occupied += board[y][x] is not None
        x += dx
        y += dy
    return occupied


def _legal_destinations(board: list[list[str | None]], sx: int, sy: int) -> list[tuple[int, int]]:
    piece = board[sy][sx]
    if piece is None:
        return []
    side = _side(piece)
    kind = piece.upper()
    candidates: list[tuple[int, int]] = []
    for ty in range(10):
        for tx in range(9):
            if (tx, ty) == (sx, sy) or (board[ty][tx] is not None and _side(board[ty][tx]) == side):
                continue
            dx, dy = tx - sx, ty - sy
            adx, ady = abs(dx), abs(dy)
            if kind == "X":
                valid = (dx == 0 or dy == 0) and _line_clear(board, sx, sy, tx, ty) == 0
            elif kind == "P":
                screens = _line_clear(board, sx, sy, tx, ty) if dx == 0 or dy == 0 else -1
                valid = (dx == 0 or dy == 0) and (
                    screens == 0 and board[ty][tx] is None
                    or screens == 1 and board[ty][tx] is not None
                )
            elif kind == "M":
                valid = (adx, ady) in {(1, 2), (2, 1)}
                if valid:
                    leg = (sx + (dx // 2 if adx == 2 else 0), sy + (dy // 2 if ady == 2 else 0))
                    valid = board[leg[1]][leg[0]] is None
            elif kind == "V":
                valid = adx == 2 and ady == 2 and board[sy + dy // 2][sx + dx // 2] is None
                valid = valid and (ty >= 5 if side == "red" else ty <= 4)
            elif kind == "S":
                valid = adx == 1 and ady == 1 and _palace(tx, ty, side)
            elif kind == "T":
                valid = adx + ady == 1 and _palace(tx, ty, side)
            else:
                forward = -1 if side == "red" else 1
                crossed_river = sy <= 4 if side == "red" else sy >= 5
                valid = (dx == 0 and dy == forward) or (
                    crossed_river and adx == 1 and dy == 0
                )
            if valid:
                candidates.append((tx, ty))
    return candidates


def _numbered_file(x: int, side: str) -> int:
    return 9 - x if side == "red" else x + 1


def _source_candidates(
    board: list[list[str | None]],
    side: str,
    piece_token: str,
    source_file: int | None,
) -> list[tuple[int, int]]:
    kind = piece_token[0]
    hint = piece_token[1:].lower()
    candidates = [
        (x, y)
        for y, row in enumerate(board)
        for x, piece in enumerate(row)
        if piece is not None
        and _side(piece) == side
        and piece.upper() == kind
        and (source_file is None or _numbered_file(x, side) == source_file)
    ]
    if hint:
        by_file: dict[int, list[tuple[int, int]]] = {}
        for x, y in candidates:
            by_file.setdefault(x, []).append((x, y))
        duplicate_files = [same_file for same_file in by_file.values() if len(same_file) > 1]
        if duplicate_files:
            selected: list[tuple[int, int]] = []
            for same_file in duplicate_files:
                same_file.sort(key=lambda square: square[1], reverse=side == "black")
                selected.append(same_file[0] if hint == "t" else same_file[-1])
            candidates = selected
    return candidates


def _select_source(
    board: list[list[str | None]],
    side: str,
    piece_token: str,
    source_file: int | None,
) -> tuple[int, int]:
    candidates = _source_candidates(board, side, piece_token, source_file)
    if not candidates:
        raise ValueError(f"No {piece_token} is available for {side}")
    if len(candidates) != 1:
        raise ValueError(f"Move {piece_token} is ambiguous for {side}")
    return candidates[0]


def _matches_destination(
    side: str,
    sx: int,
    sy: int,
    tx: int,
    ty: int,
    action: str,
    destination: int,
) -> bool:
    dx, dy = tx - sx, ty - sy
    target_file = _numbered_file(tx, side)
    if action == "-":
        return dy == 0 and target_file == destination
    if action == ".":
        forward = dy < 0 if side == "red" else dy > 0
    else:
        forward = dy > 0 if side == "red" else dy < 0
    return forward and (abs(dy) == destination if dx == 0 else target_file == destination)


def _resolve_move(
    board: list[list[str | None]],
    side: str,
    move: tuple[str, int | None, str, int],
) -> tuple[int, int, int, int]:
    piece_token, source_file, action, destination = move
    candidates = _source_candidates(board, side, piece_token, source_file)
    if not candidates:
        raise ValueError(f"No {piece_token} is available for {side}")
    options = [
        (sx, sy, tx, ty)
        for sx, sy in candidates
        for tx, ty in _legal_destinations(board, sx, sy)
        if _matches_destination(side, sx, sy, tx, ty, action, destination)
    ]
    if len(options) != 1:
        raise ValueError(
            f"Move {piece_token}{source_file or ''}{action}{destination} has "
            f"{len(options)} legal source/destination pairs"
        )
    return options[0]


def convert_moves(move_list: str, begin_fen: str, start_color: str | None = None) -> dict[str, Any]:
    board, fen_side = _fen_board(begin_fen, start_color)
    side = {"r": "red", "b": "black"}.get(str(start_color or "").lower(), fen_side)
    moves = tokenize_moves(move_list)
    coordinates: list[str] = []
    for move in moves:
        sx, sy, tx, ty = _resolve_move(board, side, move)
        moving_piece = board[sy][sx]
        board[ty][tx] = moving_piece
        board[sy][sx] = None
        coordinates.append(f"{sx}{sy}{tx}{ty}")
        side = "black" if side == "red" else "red"
    return {
        "binit": _binit(_fen_board(begin_fen, start_color)[0]),
        "movelist": "".join(coordinates),
        "total_main_moves": len(coordinates),
    }


_HAN_CHARACTER = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
_HAN_NAME_CONVERTER = OpenCC("t2s")


def normalize_player_name(value: Any) -> str:
    folded = unicodedata.normalize("NFKD", str(value or "").casefold())
    return "".join(char for char in folded if not unicodedata.combining(char) and not char.isspace())


def normalize_exact_player_name(value: Any) -> str:
    folded = unicodedata.normalize("NFKC", str(value or "")).casefold()
    return " ".join(folded.split())


def normalize_han_name(value: Any) -> str:
    han_name = "".join(_HAN_CHARACTER.findall(unicodedata.normalize("NFKC", str(value or ""))))
    return _HAN_NAME_CONVERTER.convert(han_name)


def _localized_name_without_han(value: Any) -> str:
    localized = _HAN_CHARACTER.sub(" ", unicodedata.normalize("NFKC", str(value or "")))
    localized = re.sub(r"[\"'“”‘’()（）\[\]【】,，、;；:：|]+", " ", localized)
    return " ".join(localized.split()).strip()


def _aliases(value: Any) -> list[str]:
    if isinstance(value, list):
        return [str(alias) for alias in value if alias]
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except json.JSONDecodeError:
            return []
        return [str(alias) for alias in parsed if alias] if isinstance(parsed, list) else []
    return []


class PlayerIndex(dict[str, dict[int, bool]]):
    def __init__(self) -> None:
        super().__init__()
        self.exact: dict[str, set[int]] = {}
        self.han: dict[str, dict[int, bool]] = {}


def _add_player_name(
    index: PlayerIndex,
    player_id: int,
    verified: bool,
    value: Any,
    exact: bool = False,
) -> None:
    key = normalize_player_name(value)
    if key:
        index.setdefault(key, {})[player_id] = verified
    if exact:
        exact_key = normalize_exact_player_name(value)
        if exact_key:
            index.exact.setdefault(exact_key, set()).add(player_id)
    han_key = normalize_han_name(value)
    if han_key:
        index.han.setdefault(han_key, {})[player_id] = verified


def _select_player_id(name: Any, candidates: Mapping[int, bool]) -> int | None:
    if len(candidates) == 1:
        return next(iter(candidates))
    verified = [player_id for player_id, is_verified in candidates.items() if is_verified]
    if len(verified) == 1:
        return verified[0]
    if len(candidates) > 1:
        raise ValueError(f"Player name {name!r} matches multiple database players")
    return None


def build_player_index(
    player_rows: Iterable[Mapping[str, Any]],
    dictionary: Iterable[Mapping[str, Any]] = (),
) -> dict[str, dict[int, bool]]:
    index = PlayerIndex()
    rows = list(player_rows)
    for row in rows:
        player_id = int(row["id"])
        verified = bool(row.get("name_verified"))
        names = [row.get("name"), row.get("pinyin"), row.get("nickname"), *_aliases(row.get("aliases"))]
        for name in names:
            _add_player_name(
                index,
                player_id,
                verified,
                name,
                exact=name in (row.get("name"), row.get("pinyin")),
            )
    for entry in dictionary:
        names = [entry.get("zh"), entry.get("vi"), entry.get("pinyin"), *_aliases(entry.get("aliases"))]
        han_key = normalize_han_name(entry.get("zh"))
        player_ids = index.han.get(han_key, {}) if han_key else {}
        if not player_ids:
            player_ids = {}
            for name in names:
                player_ids.update(index.get(normalize_player_name(name), {}))
        try:
            player_id = _select_player_id(entry.get("zh") or entry.get("vi"), player_ids)
        except ValueError:
            continue
        if player_id is not None:
            verified = bool(player_ids[player_id])
            for name in names:
                _add_player_name(index, player_id, verified, name, exact=True)
    return index


def resolve_player_id(name: Any, index: Mapping[str, Mapping[int, bool]]) -> int | None:
    han_key = normalize_han_name(name)
    han_candidates = getattr(index, "han", {}).get(han_key, {}) if han_key else {}
    if han_candidates:
        try:
            selected = _select_player_id(name, han_candidates)
        except ValueError:
            localized_key = normalize_exact_player_name(_localized_name_without_han(name))
            localized_candidates = (
                getattr(index, "exact", {}).get(localized_key, set())
                & han_candidates.keys()
            )
            narrowed = {
                player_id: han_candidates[player_id]
                for player_id in localized_candidates
            }
            if not narrowed:
                raise
            selected = _select_player_id(name, narrowed)
        if selected is not None:
            return selected

    key = normalize_player_name(name)
    candidates = index.get(key, {})
    exact_key = normalize_exact_player_name(name)
    exact = getattr(index, "exact", {}).get(exact_key, set()) & candidates.keys()
    if len(exact) == 1:
        return next(iter(exact))
    if len(exact) > 1:
        exact_candidates = {player_id: candidates[player_id] for player_id in exact}
        selected = _select_player_id(name, exact_candidates)
        if selected is not None:
            return selected

    verified = [player_id for player_id, is_verified in candidates.items() if is_verified]
    if len(verified) == 1:
        return verified[0]
    if len(verified) > 1 or len(candidates) > 1:
        raise ValueError(f"Player name {name!r} matches multiple database players")
    return next(iter(candidates)) if candidates else None


def load_player_index(conn: Connection, dictionary: Iterable[Mapping[str, Any]] = ()) -> dict[str, dict[int, bool]]:
    rows = conn.execute(
        text("SELECT id, name, pinyin, nickname, aliases, name_verified FROM players ORDER BY id")
    ).mappings().all()
    return build_player_index(rows, dictionary)


def merge_player_aliases(
    existing_aliases: Any,
    source_name: Any,
    canonical_names: Iterable[Any] = (),
) -> list[str]:
    source = str(source_name or "").strip()
    if not source:
        return _aliases(existing_aliases)
    if normalize_han_name(source):
        source = _localized_name_without_han(source)
    if not source:
        return _aliases(existing_aliases)

    aliases = _aliases(existing_aliases)
    source_key = normalize_exact_player_name(source)
    canonical_keys = {
        normalize_exact_player_name(value)
        for value in canonical_names
        if normalize_exact_player_name(value)
    }
    known_keys = {normalize_exact_player_name(alias) for alias in aliases}
    if source_key and source_key not in canonical_keys and source_key not in known_keys:
        aliases.append(source)
    return aliases


def add_resolved_player_alias(
    conn: Connection,
    player_id: int,
    source_name: Any,
) -> None:
    row = conn.execute(
        text("SELECT name,pinyin,aliases FROM players WHERE id=:player_id FOR UPDATE"),
        {"player_id": player_id},
    ).mappings().one_or_none()
    if row is None:
        raise ValueError(f"Resolved player ID {player_id} does not exist")
    aliases = merge_player_aliases(
        row["aliases"],
        source_name,
        (row["name"], row["pinyin"]),
    )
    if aliases != _aliases(row["aliases"]):
        conn.execute(
            text("UPDATE players SET aliases=CAST(:aliases AS jsonb) WHERE id=:player_id"),
            {
                "aliases": json.dumps(aliases, ensure_ascii=False),
                "player_id": player_id,
            },
        )


def normalized_game(detail: Mapping[str, Any]) -> dict[str, Any]:
    source_ref = str(detail.get("source_ref") or "").strip()
    if not source_ref:
        raise ValueError("kydao_game_id is required")
    decoded_moves = decode_move_list(
        str(detail.get("strMoveList") or ""),
        source_ref,
        detail.get("salt_offset"),
    )
    converted = convert_moves(
        decoded_moves,
        str(detail.get("beginFEN") or ""),
        str(detail.get("startColor") or ""),
    )
    red_name = str(detail.get("red_player_raw") or "").strip()
    black_name = str(detail.get("black_player_raw") or "").strip()
    title = str(detail.get("title") or f"{red_name} vs {black_name}").strip()
    result_text = str(detail.get("result_raw") or "").strip().casefold()
    if "hòa" in result_text or "hoa" in result_text or "draw" in result_text:
        result = "draw"
    elif "thắng" in result_text or "thang" in result_text or "win" in result_text:
        result = "red_win"
    elif "bại" in result_text or "bai" in result_text or "lose" in result_text:
        result = "black_win"
    else:
        result = "unknown"
    initial_fen = converted["binit"]
    return {
        "title": title,
        "game_type": "thuc_chien",
        "event_name": str(detail.get("event_raw") or "").strip() or None,
        "round_name": None,
        "played_year": None,
        "played_date_text": None,
        "result": result,
        "red_player_raw": red_name,
        "black_player_raw": black_name,
        "red_player_id": detail.get("red_player_id"),
        "black_player_id": detail.get("black_player_id"),
        "source_type": "kydao",
        "source_ref": source_ref,
        "initial_fen": initial_fen,
        "mainline_moves": converted["movelist"],
        "moves_data": {
            "DhtmlXQ_title": title,
            "DhtmlXQ_binit": converted["binit"],
            "DhtmlXQ_movelist": converted["movelist"],
        },
        "total_main_moves": converted["total_main_moves"],
        "has_variations": False,
        "has_comments": False,
        "salt_offset": detail.get("salt_offset"),
        "content_hash": hashlib.sha256(
            f"kydao|{source_ref}|{converted['binit']}{converted['movelist']}".encode("utf-8")
        ).hexdigest(),
    }


def import_kydao_game(engine: Engine, detail: Mapping[str, Any]) -> dict[str, Any]:
    game = normalized_game(detail)
    with engine.begin() as conn:
        for side in ("red", "black"):
            player_id = game[f"{side}_player_id"]
            player_name = game[f"{side}_player_raw"]
            if player_id is not None and player_name:
                add_resolved_player_alias(conn, int(player_id), player_name)
        existing = conn.execute(
            text("SELECT id FROM games WHERE source_type='kydao' AND source_ref=:source_ref"),
            {"source_ref": game["source_ref"]},
        ).scalar_one_or_none()
        if existing is not None:
            conn.execute(
                text("""UPDATE raw_kydao_games SET convert_status='converted',convert_error=NULL,
                        converted_at=now() WHERE source_ref=:source_ref"""),
                {"source_ref": game["source_ref"]},
            )
            return {"imported": False, "game_id": int(existing)}

        event_id = None
        if game["event_name"]:
            event_id = conn.execute(
                text("SELECT id FROM events WHERE lower(name)=lower(:name) ORDER BY id LIMIT 1"),
                {"name": game["event_name"]},
            ).scalar_one_or_none()
            if event_id is None:
                event_id = conn.execute(
                    text("INSERT INTO events(name,aliases,slug) VALUES(:name,'[]'::jsonb,:slug) RETURNING id"),
                    {
                        "name": game["event_name"],
                        "slug": allocate_public_slug(conn, "events"),
                    },
                ).scalar_one()

        title = game["title"] or "Ván đấu kydao.net"
        game_id = conn.execute(
            text("""
                INSERT INTO games (
                    slug,title,game_type,event_id,red_player_id,black_player_id,
                    red_player_raw,black_player_raw,result,initial_fen,mainline_moves,
                    moves_data,total_main_moves,has_variations,has_comments,
                    source_type,source_ref,content_hash
                ) VALUES (
                    :slug,:title,:game_type,:event_id,:red_player_id,:black_player_id,
                    :red_player_raw,:black_player_raw,:result,:initial_fen,:mainline_moves,
                    CAST(:moves_data AS jsonb),:total_main_moves,:has_variations,:has_comments,
                    'kydao',:source_ref,:content_hash
                ) RETURNING id
            """),
            {
                **game,
                "slug": allocate_public_slug(conn),
                "event_id": event_id,
                "moves_data": json.dumps(game["moves_data"], ensure_ascii=False),
            },
        ).scalar_one()
        conn.execute(
            text("""UPDATE raw_kydao_games SET convert_status='converted',convert_error=NULL,
                    converted_at=now() WHERE source_ref=:source_ref"""),
            {"source_ref": game["source_ref"]},
        )
    return {"imported": True, "game_id": int(game_id)}
