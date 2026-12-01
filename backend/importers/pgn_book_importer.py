from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Connection

from backend.importers.ccbridge_pgn_parser import ParsedGame as CcbridgeGame
from backend.importers.ccbridge_pgn_parser import MoveNode, parse_pgn_text
from backend.importers.xq01_converter import upsert_event

STANDARD_PIECES = [
    ("red", "車"), ("red", "馬"), ("red", "相"), ("red", "仕"), ("red", "帥"),
    ("red", "仕"), ("red", "相"), ("red", "馬"), ("red", "車"),
    ("red", "炮"), ("red", "炮"),
    ("red", "兵"), ("red", "兵"), ("red", "兵"), ("red", "兵"), ("red", "兵"),
    ("black", "車"), ("black", "馬"), ("black", "象"), ("black", "士"), ("black", "將"),
    ("black", "士"), ("black", "象"), ("black", "馬"), ("black", "車"),
    ("black", "炮"), ("black", "炮"),
    ("black", "卒"), ("black", "卒"), ("black", "卒"), ("black", "卒"), ("black", "卒"),
]
STANDARD_FEN = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"
PIECE_ALIASES = {
    "车": "車", "車": "車", "马": "馬", "馬": "馬", "炮": "炮",
    "相": "相", "象": "象", "仕": "仕", "士": "士", "帅": "帥", "帥": "帥",
    "将": "將", "將": "將", "兵": "兵", "卒": "卒",
}
NUMBERS = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9,
           "１": 1, "２": 2, "３": 3, "４": 4, "５": 5, "６": 6, "７": 7, "８": 8, "９": 9}
RED_MOVE_DIGITS = set("一二三四五六七八九")
MOVE_RE = re.compile(r"^([前中後]?)([车車马馬炮相象仕士帅帥将將兵卒])([一二三四五六七八九１２３４５６７８９1-9])?([进進退平])([一二三四五六七八九１２３４５６７８９1-9])$")
HEADER_RE = re.compile(r"\[(\w+)\s+\"((?:\\.|[^\"])*)\"\]")
TOKEN_RE = re.compile(r"\{([^}]*)\}|;([^\r\n]*)|\(|\)|\d+\.(?:\.\.)?|(?:1-0|0-1|1/2-1/2|\*)|[^\s(){};]+")


@dataclass
class Move:
    coords: str
    ply: int
    branch_id: int
    local_index: int


@dataclass
class ParsedGame:
    headers: dict[str, str]
    moves_data: dict[str, Any]
    initial_binit: str
    mainline_moves: str
    move_count: int
    variation_count: int
    comments_count: int
    title: str
    identity: str
    pipeline_log: dict[str, Any] = field(default_factory=dict)


def decode_pgn(data: bytes) -> str:
    return decode_pgn_with_encoding(data)[0]


def decode_pgn_with_encoding(data: bytes) -> tuple[str, str]:
    try:
        return data.decode("utf-8-sig"), "utf-8-sig"
    except UnicodeDecodeError:
        return data.decode("gb18030"), "gb18030"


def parse_fen(fen: str | None) -> str:
    if not fen:
        return "8979695949392919097717866646260600102030405060708012720323436383"
    fields = fen.strip().split()
    if len(fields) < 1:
        raise ValueError("Empty FEN")
    rows = fields[0].split("/")
    if len(rows) != 10:
        raise ValueError("Xiangqi FEN must contain 10 ranks")
    board: list[list[tuple[str, str] | None]] = [[None for _ in range(9)] for _ in range(10)]
    char_to_piece = {"r": "車", "n": "馬", "b": "象", "a": "士", "k": "將", "c": "炮", "p": "卒"}
    for y, row in enumerate(rows):
        x = 0
        for token in row:
            if token.isdigit():
                x += int(token)
            elif token.lower() in char_to_piece:
                if x >= 9:
                    raise ValueError("Invalid FEN rank width")
                piece = char_to_piece[token.lower()]
                color = "red" if token.isupper() else "black"
                if color == "red" and piece == "象": piece = "相"
                if color == "red" and piece == "士": piece = "仕"
                if color == "red" and piece == "將": piece = "帥"
                if color == "red" and piece == "卒": piece = "兵"
                board[y][x] = (color, piece)
                x += 1
            else:
                raise ValueError(f"Unsupported Xiangqi FEN piece: {token}")
        if x != 9:
            raise ValueError("Invalid FEN rank width")
    available: dict[tuple[str, str], list[int]] = {}
    for index, key in enumerate(STANDARD_PIECES):
        available.setdefault(key, []).append(index)
    positions: list[tuple[int, int] | None] = [None] * len(STANDARD_PIECES)
    found: dict[tuple[str, str], list[tuple[int, int]]] = {}
    for y in range(10):
        for x in range(9):
            piece = board[y][x]
            if piece:
                found.setdefault(piece, []).append((x, y))
    for piece, squares in found.items():
        slots = available.get(piece, [])
        if len(squares) > len(slots):
            raise ValueError(f"FEN contains too many {piece[1]} pieces")
        squares.sort(key=lambda square: square[0], reverse=(piece[0] == "red"))
        for slot, square in zip(slots, squares):
            positions[slot] = square
    return "".join("99" if position is None else f"{position[0]}{position[1]}" for position in positions)


def _board_from_binit(binit: str) -> list[list[tuple[str, str] | None]]:
    board = [[None for _ in range(9)] for _ in range(10)]
    for i, (color, piece) in enumerate(STANDARD_PIECES):
        if i * 2 + 1 >= len(binit):
            break
        x, y = int(binit[i * 2]), int(binit[i * 2 + 1])
        if x < 9 and y < 10:
            board[y][x] = (color, piece)
    return board


def _apply_coords(board: list[list[tuple[str, str] | None]], coords: str) -> None:
    x1, y1, x2, y2 = map(int, coords)
    piece = board[y1][x1]
    if piece is None:
        raise ValueError(f"Move starts from an empty square: {coords}")
    board[y1][x1] = None
    board[y2][x2] = piece


def _piece_matches(actual: str, requested: str) -> bool:
    return actual == PIECE_ALIASES.get(requested, requested)


def _clear_path(board: list[list[tuple[str, str] | None]], x1: int, y1: int, x2: int, y2: int) -> int:
    dx = 0 if x1 == x2 else (1 if x2 > x1 else -1)
    dy = 0 if y1 == y2 else (1 if y2 > y1 else -1)
    x, y, count = x1 + dx, y1 + dy, 0
    while (x, y) != (x2, y2):
        count += board[y][x] is not None
        x += dx
        y += dy
    return count


def _valid_piece_move(board: list[list[tuple[str, str] | None]], color: str, piece: str,
                      x1: int, y1: int, x2: int, y2: int) -> bool:
    dx, dy = abs(x2 - x1), abs(y2 - y1)
    target = board[y2][x2]
    if target and target[0] == color:
        return False
    if piece == "車":
        return (x1 == x2 or y1 == y2) and _clear_path(board, x1, y1, x2, y2) == 0
    if piece == "炮":
        if x1 != x2 and y1 != y2:
            return False
        screens = _clear_path(board, x1, y1, x2, y2)
        return screens == (1 if target else 0)
    if piece == "馬":
        return (dx, dy) in ((1, 2), (2, 1)) and board[y1 + (1 if y2 > y1 else -1)][x1 if dx == 1 else x1 + (1 if x2 > x1 else -1)] is None
    if piece in ("相", "象"):
        return dx == 2 and dy == 2 and board[(y1 + y2) // 2][(x1 + x2) // 2] is None and (y2 >= 5 if color == "red" else y2 <= 4)
    if piece in ("仕", "士"):
        return dx == 1 and dy == 1 and (3 <= x2 <= 5) and (7 <= y2 <= 9 if color == "red" else 0 <= y2 <= 2)
    if piece in ("帥", "將"):
        if x1 == x2 and target and target[1] in ("帥", "將") and _clear_path(board, x1, y1, x2, y2) == 0:
            return True
        if dx + dy != 1 or not (3 <= x2 <= 5) or not (7 <= y2 <= 9 if color == "red" else 0 <= y2 <= 2):
            return False
        return True
    forward = y2 < y1 if color == "red" else y2 > y1
    crossed = y1 <= 4 if color == "red" else y1 >= 5
    return (dx == 0 and dy == 1 and forward) or (crossed and dx == 1 and dy == 0)


def _number(char: str) -> int:
    return NUMBERS.get(char, int(char) if char.isdigit() else 0)


def resolve_chinese_move(token: str, board: list[list[tuple[str, str] | None]], color: str) -> str:
    token = unicodedata.normalize("NFKC", token).replace("進", "进")
    match = MOVE_RE.match(token)
    if not match:
        raise ValueError(f"Unsupported Xiangqi move notation: {token}")
    qualifier, requested_piece, source_file, action, destination = match.groups()
    requested_piece = PIECE_ALIASES.get(requested_piece, requested_piece)
    source_number = _number(source_file) if source_file else None
    dest_number = _number(destination)
    if (source_number is not None and not 1 <= source_number <= 9) or not 1 <= dest_number <= 9:
        raise ValueError(f"Invalid Xiangqi file in move: {token}")
    sx = (lambda n: n - 1) if color == "black" else (lambda n: 9 - n)
    source_x = sx(source_number) if source_number is not None else None
    candidates: list[tuple[int, int, int, int]] = []
    for y in range(10):
        for x in range(9):
            piece_at_source = board[y][x]
            if (source_x is not None and x != source_x) or not piece_at_source or piece_at_source[0] != color or not _piece_matches(piece_at_source[1], requested_piece):
                continue
            if qualifier:
                same = [(yy, board[yy][x][1]) for yy in range(10) if board[yy][x] and board[yy][x][0] == color and _piece_matches(board[yy][x][1], requested_piece)]
                same.sort(key=lambda item: item[0], reverse=(color == "black"))
                rank = {"前": 0, "中": len(same) // 2, "後": len(same) - 1}[qualifier]
                if not same or same[rank][0] != y:
                    continue
            for ty in range(10):
                tx = sx(dest_number) if action == "平" or requested_piece in "馬相象仕士" else x
                if action != "平" and requested_piece not in "馬相象仕士":
                    distance = dest_number
                    ty = y - distance if (action == "进" and color == "red") or (action == "退" and color == "black") else y + distance
                    if not 0 <= ty < 10:
                        continue
                if action == "平" and ty != y:
                    continue
                if action == "进" and not (ty < y if color == "red" else ty > y):
                    continue
                if action == "退" and not (ty > y if color == "red" else ty < y):
                    continue
                if tx == x and ty == y:
                    continue
                if _valid_piece_move(board, color, piece_at_source[1], x, y, tx, ty):
                    candidates.append((x, y, tx, ty))
    unique = list(dict.fromkeys(candidates))
    if len(unique) != 1:
        raise ValueError(f"Move {token} resolves to {len(unique)} possible pieces")
    return "".join(str(value) for value in unique[0])


def _strip_token(token: str) -> str:
    token = unicodedata.normalize("NFKC", token.strip()).strip("!?+#。！")
    return token.replace("＝", "=")


def _move_color(token: str) -> str | None:
    normalized = unicodedata.normalize("NFKC", token)
    if not MOVE_RE.match(normalized):
        return None
    final_digit = normalized[-1]
    if final_digit in RED_MOVE_DIGITS:
        return "red"
    if final_digit in "123456789":
        return "black"
    return None


def parse_game(headers: dict[str, str], movetext: str, filename: str, game_index: int) -> ParsedGame:
    binit = parse_fen(headers.get("FEN"))
    fen_fields = (headers.get("FEN") or "").split()
    initial_color = "black" if len(fen_fields) > 1 and fen_fields[1].lower() in {"b", "black"} else "red"
    initial_fullmove = int(fen_fields[5]) if len(fen_fields) > 5 and fen_fields[5].isdigit() else 1
    initial_ply = (initial_fullmove - 1) * 2 + (1 if initial_color == "black" else 0)
    board = _board_from_binit(binit)
    branches: dict[int, list[str]] = {0: []}
    branch_meta: dict[int, tuple[int, int]] = {}
    comments: dict[str, str] = {}
    path: list[Move] = []
    stack: list[tuple[list[Move], int | None, int | None, bool]] = []
    branch_id = 0
    pending_variation = False
    move_number: int | None = None
    next_ply: int | None = None
    variations = 0

    def set_position(target_ply: int) -> None:
        nonlocal path, branch_id
        if target_ply < 0:
            target_ply = 0
        path = path[:target_ply]
        branch_id = path[-1].branch_id if path else 0
        replay = _board_from_binit(binit)
        for node in path:
            _apply_coords(replay, node.coords)
        board[:] = replay

    for match in TOKEN_RE.finditer(movetext):
        token = match.group(0)
        if token.startswith("{"):
            comment = token[1:-1].strip()
            if comment:
                local_ply = len(branches[branch_id])
                key = f"DhtmlXQ_comment{local_ply}" if branch_id == 0 else f"DhtmlXQ_comment{branch_id}_{local_ply}"
                comments[key] = (comments.get(key, "") + "\n" + comment).strip()
            continue
        if token.startswith(";"):
            comment = token[1:].strip()
            if comment:
                local_ply = len(branches[branch_id])
                key = f"DhtmlXQ_comment{local_ply}" if branch_id == 0 else f"DhtmlXQ_comment{branch_id}_{local_ply}"
                comments[key] = (comments.get(key, "") + "\n" + comment).strip()
            continue
        if token == "(":
            stack.append((path.copy(), move_number, next_ply, pending_variation))
            pending_variation = True
            next_ply = None
            continue
        if token == ")":
            if stack:
                path, move_number, next_ply, pending_variation = stack.pop()
                branch_id = path[-1].branch_id if path else 0
                set_position(len(path))
            else:
                pending_variation = False
            continue
        number_match = re.match(r"^(\d+)\.(\.\.)?$", token)
        if number_match:
            move_number = int(number_match.group(1))
            next_ply = None
            if number_match.group(2):
                absolute_ply = (move_number - 1) * 2 + 1
                next_ply = absolute_ply - initial_ply
                if next_ply < 0:
                    raise ValueError(f"Move number precedes FEN start position: {token}")
            continue
        clean = _strip_token(token)
        if clean in ("1-0", "0-1", "1/2-1/2", "*", "...") or not clean:
            continue
        normalized = unicodedata.normalize("NFKC", clean)
        if normalized.startswith("DhtmlXQ_"):
            continue
        color = _move_color(normalized)
        if move_number is not None:
            if color:
                absolute_ply = (move_number - 1) * 2 + (1 if color == "black" else 0)
                next_ply = absolute_ply - initial_ply
            elif next_ply is None:
                absolute_ply = (move_number - 1) * 2
                next_ply = absolute_ply - initial_ply
            if next_ply < 0:
                raise ValueError(f"Move number precedes FEN start position: {move_number}.")
        elif next_ply is None:
            next_ply = len(path)
        if pending_variation:
            target_ply = next_ply
            set_position(target_ply)
            branch_id = max(branches) + 1
            parent_id = path[-1].branch_id if path else 0
            parent_step = (path[-1].local_index + 1) if path else 1
            branches[branch_id] = []
            branch_meta[branch_id] = (parent_id, parent_step)
            variations += 1
            pending_variation = False
        elif next_ply < len(path):
            set_position(next_ply)
        expected = len(path)
        if next_ply != expected:
            raise ValueError(f"Move-number mismatch at {clean}: expected ply {expected}, got {next_ply}")
        color = color or ("red" if (initial_ply + expected) % 2 == 0 else "black")
        coords = resolve_chinese_move(normalized, board, color)
        _apply_coords(board, coords)
        new_node = Move(coords, expected, branch_id, len(branches[branch_id]) + 1)
        branches[branch_id].append(coords)
        path.append(new_node)
        next_ply = expected + 1
        move_number = None

    moves_data: dict[str, Any] = {"DhtmlXQ_binit": binit, "DhtmlXQ_movelist": "".join(branches[0])}
    for child_id, (parent_id, step) in branch_meta.items():
        moves_data[f"DhtmlXQ_move_{parent_id}_{step}_{child_id}"] = "".join(branches[child_id])
    moves_data.update(comments)
    if headers.get("Game"):
        identity = headers["Game"].strip()
    elif headers.get("Event"):
        suffix = headers.get("Round") or f"{headers.get('Red', '?')} vs {headers.get('Black', '?')} · {game_index}"
        identity = f"{headers['Event'].strip()} · {suffix.strip()}"
    else:
        identity = f"{filename} · {game_index}"
    title = identity
    moves_data["DhtmlXQ_title"] = title
    return ParsedGame(headers, moves_data, binit, "".join(branches[0]), len(branches[0]), variations,
                      len(comments), title.strip(), identity.strip())


def parse_pgn(text_value: str, filename: str) -> list[ParsedGame]:
    parsed_games = parse_pgn_text(text_value)
    if not parsed_games:
        raise ValueError(f"No games found in {filename}")
    return [
        _adapt_ccbridge_game(game, filename, index, len(parsed_games))
        for index, game in enumerate(parsed_games, 1)
    ]


def _node_annotation(node: MoveNode) -> str:
    parts = [node.comment.strip()] if node.comment.strip() else []
    if node.nags:
        parts.append(" ".join(node.nags))
    return "\n".join(parts)


def _adapt_ccbridge_game(game: CcbridgeGame, filename: str, game_index: int, game_total: int) -> ParsedGame:
    mainline: list[MoveNode] = []
    node = game.root
    while node.children:
        node = node.children[0]
        mainline.append(node)

    moves_data: dict[str, Any] = {
        "DhtmlXQ_binit": parse_fen(game.initial_fen),
        "DhtmlXQ_movelist": "".join(move.dhtmlxq or "" for move in mainline),
    }
    comments: dict[str, str] = {}
    next_branch_id = 0

    def store_comment(move: MoveNode, active_branch: int, local_ply: int) -> None:
        annotation = _node_annotation(move)
        if annotation:
            key = (
                f"DhtmlXQ_comment{local_ply}"
                if active_branch == 0
                else f"DhtmlXQ_comment{active_branch}_{local_ply}"
            )
            comments[key] = annotation

    def serialize_position(position: MoveNode, active_branch: int, next_step: int) -> None:
        nonlocal next_branch_id
        if not position.children:
            return

        primary = position.children[0]
        for alternate in position.children[1:]:
            next_branch_id += 1
            child_branch = next_branch_id
            branch_line: list[MoveNode] = []
            current = alternate
            while True:
                branch_line.append(current)
                if not current.children:
                    break
                current = current.children[0]

            moves_data[f"DhtmlXQ_move_{active_branch}_{next_step}_{child_branch}"] = "".join(
                move.dhtmlxq or "" for move in branch_line
            )
            for local_ply, move in enumerate(branch_line, 1):
                store_comment(move, child_branch, local_ply)
            serialize_position(alternate, child_branch, 2)

        store_comment(primary, active_branch, next_step)
        serialize_position(primary, active_branch, next_step + 1)

    serialize_position(game.root, 0, 1)
    moves_data.update(comments)

    headers = dict(game.headers)
    title = next(
        (
            headers.get(key, "").strip()
            for key in ("Title", "Event")
            if headers.get(key, "").strip().casefold() not in {"", "?", "chinese chess", "*", "-"}
        ),
        "",
    )
    if not title:
        title = Path(filename).stem
    if game_total > 1:
        title = f"{title} #{game_index}"
    identity = title
    title = identity.strip()
    moves_data["DhtmlXQ_title"] = title

    def first_branch(position: MoveNode) -> dict[str, Any] | None:
        if len(position.children) > 1:
            return {
                "at_ply": position.ply,
                "parent_move": position.chinese,
                "alternatives": [child.chinese for child in position.children[:8]],
            }
        for child in position.children:
            result = first_branch(child)
            if result:
                return result
        return None

    initial_moves: list[dict[str, Any]] = []
    def collect_initial_moves(position: MoveNode) -> None:
        if len(initial_moves) >= 10 or not position.children:
            return
        move = position.children[0]
        initial_moves.append({
            "chinese": move.chinese,
            "sgk": move.sgk,
            "ucci": move.ucci,
            "dhtmlxq": move.dhtmlxq,
        })
        collect_initial_moves(move)
    collect_initial_moves(game.root)

    flattened_keys = sorted(
        key for key in moves_data
        if key.startswith("DhtmlXQ_move_") or key.startswith("DhtmlXQ_comment")
    )
    return ParsedGame(
        headers=headers,
        moves_data=moves_data,
        initial_binit=moves_data["DhtmlXQ_binit"],
        mainline_moves=moves_data["DhtmlXQ_movelist"],
        move_count=len(mainline),
        variation_count=game.root.count_variations(),
        comments_count=len(comments),
        title=title,
        identity=title,
        pipeline_log={
            "step2_parser": {
                "status": "success",
                "total_moves": game.root.count_nodes(),
                "mainline_moves": len(mainline),
                "variations": game.root.count_variations(),
                "initial_fen": game.headers.get("FEN", STANDARD_FEN),
                "first_moves": initial_moves,
                "first_branch": first_branch(game.root),
                "converter_output": game.to_flat_dict(),
            },
            "step3_flatten": {
                "binit": moves_data["DhtmlXQ_binit"],
                "movelist_prefix": moves_data["DhtmlXQ_movelist"][:80],
                "movelist_length": len(moves_data["DhtmlXQ_movelist"]),
                "branch_keys": [key for key in flattened_keys if key.startswith("DhtmlXQ_move_")],
                "comment_count": len(comments),
            },
        },
    )


def _stable_hash(game: ParsedGame, chapter_id: int) -> str:
    payload = json.dumps(game.moves_data, ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(f"{chapter_id}\0{game.identity}\0{payload}".encode("utf-8")).hexdigest()


def _slug8(conn: Connection) -> str:
    import secrets
    import string

    alphabet = string.ascii_lowercase + string.digits
    for _ in range(30):
        candidate = "".join(secrets.choice(alphabet) for _ in range(8))
        if conn.execute(text("SELECT 1 FROM games WHERE slug = :slug"), {"slug": candidate}).first() is None:
            return candidate
    raise RuntimeError("Could not allocate a unique public game slug")


def import_games(conn: Connection, chapter_id: int, games: list[ParsedGame], dry_run: bool) -> dict[str, Any]:
    chapter = conn.execute(
        text("""SELECT c.id,c.title AS chapter_name,c.slug AS chapter_slug,
                       b.id AS book_id,b.title AS book_name,b.slug AS book_slug,
                       cat.id AS category_id,cat.name AS category_name
                FROM chapters c JOIN books b ON b.id=c.book_id
                JOIN categories cat ON cat.id=b.category_id WHERE c.id=:id"""),
        {"id": chapter_id},
    ).mappings().first()
    if not chapter:
        raise ValueError("Chapter not found")
    previews = [{"title": game.title, "moves": game.move_count, "variations": game.variation_count,
                 "comments": game.comments_count, "fen": game.headers.get("FEN") or STANDARD_FEN,
                 "binit": game.moves_data["DhtmlXQ_binit"]}
                for game in games]
    if dry_run:
        return {"dry_run": True, "games": previews, "count": len(games)}

    saved = 0
    replaced = 0
    results: list[dict[str, Any]] = []
    for game in games:
        digest = _stable_hash(game, chapter_id)
        date_text = game.headers.get("Date")
        date_match = re.match(r"^(\d{4})", date_text or "")
        played_year = int(date_match.group(1)) if date_match else None
        event_name = game.headers.get("Event", "").strip()
        if event_name in {"", "?", "*", "-"}:
            event_name = ""
        event_id = upsert_event(conn, event_name, played_year) if event_name else None
        if event_id and game.headers.get("Site"):
            conn.execute(
                text("UPDATE events SET location=:location WHERE id=:id"),
                {"location": game.headers["Site"], "id": event_id},
            )
        chapter_match = conn.execute(
            text("""SELECT g.id FROM games g JOIN chapter_games cg ON cg.game_id = g.id
                   WHERE cg.chapter_id = :chapter_id AND g.title = :title ORDER BY cg.sort_order LIMIT 1"""),
            {"chapter_id": chapter_id, "title": game.title},
        ).scalar_one_or_none()
        existing_hash = conn.execute(text("SELECT id FROM games WHERE content_hash = :hash"), {"hash": digest}).scalar_one_or_none()
        game_id = chapter_match or existing_hash
        if game_id:
            conn.execute(
                text(
                    """UPDATE games SET title=:title, initial_fen=:fen, mainline_moves=:moves,
                       moves_data=CAST(:data AS jsonb), total_main_moves=:count,
                       has_variations=:variations, has_comments=:comments, event_id=:event_id,
                       red_player_raw=:red, black_player_raw=:black, result=:result,
                       round_name=:round, played_year=:year, played_date_text=:date_text,
                       source_type='pgn_book', source_ref=:ref, content_hash=:hash,
                       deleted_at=NULL, deleted_from_chapter_id=NULL, deleted_from_path='',
                       updated_at=now()
                       WHERE id=:id"""
                ),
                {
                    "id": game_id,
                    "title": game.title,
                    "fen": game.moves_data["DhtmlXQ_binit"],
                    "moves": game.mainline_moves,
                    "data": json.dumps(game.moves_data, ensure_ascii=False),
                    "count": game.move_count,
                    "variations": game.variation_count > 0,
                    "comments": game.comments_count > 0,
                    "event_id": event_id,
                    "red": game.headers.get("Red"),
                    "black": game.headers.get("Black"),
                    "result": {"1-0": "red_win", "0-1": "black_win", "1/2-1/2": "draw"}.get(game.headers.get("Result", "*"), "unknown"),
                    "round": game.headers.get("Round"),
                    "year": played_year,
                    "date_text": date_text,
                    "ref": game.identity,
                    "hash": digest,
                },
            )
            replaced += int(chapter_match is not None)
        else:
            game_id = conn.execute(
                text(
                    """INSERT INTO games
                       (slug,title,game_type,event_id,red_player_raw,black_player_raw,round_name,played_year,
                        played_date_text,result,initial_fen,mainline_moves,moves_data,total_main_moves,
                        has_variations,has_comments,source_type,source_ref,content_hash)
                       VALUES (:slug,:title,'ky_pho',:event_id,:red,:black,:round,:year,:date_text,:result,
                               :fen,:moves,CAST(:data AS jsonb),:count,:variations,:comments,'pgn_book',:ref,:hash)
                       RETURNING id"""
                ),
                {
                    "slug": _slug8(conn),
                    "title": game.title,
                    "event_id": event_id,
                    "red": game.headers.get("Red"),
                    "black": game.headers.get("Black"),
                    "round": game.headers.get("Round"),
                    "year": played_year,
                    "date_text": date_text,
                    "result": {"1-0": "red_win", "0-1": "black_win", "1/2-1/2": "draw"}.get(game.headers.get("Result", "*"), "unknown"),
                    "fen": game.moves_data["DhtmlXQ_binit"],
                    "moves": game.mainline_moves,
                    "data": json.dumps(game.moves_data, ensure_ascii=False),
                    "count": game.move_count,
                    "variations": game.variation_count > 0,
                    "comments": game.comments_count > 0,
                    "ref": game.identity,
                    "hash": digest,
                },
            ).scalar_one()
        link_order = conn.execute(text("SELECT COALESCE(MAX(sort_order),0)+1 FROM chapter_games WHERE chapter_id=:id"), {"id": chapter_id}).scalar_one()
        conn.execute(text("""INSERT INTO chapter_games(chapter_id,game_id,sort_order) VALUES(:chapter,:game,:order)
                            ON CONFLICT(chapter_id,game_id) DO NOTHING"""),
                     {"chapter": chapter_id, "game": game_id, "order": link_order})
        game_slug = conn.execute(text("SELECT slug FROM games WHERE id=:id"), {"id": game_id}).scalar_one()
        viewer_url = f"/#/ky-pho/{chapter['book_slug']}/{chapter['chapter_slug']}/games/{game_slug}"
        game.pipeline_log.setdefault("step3_flatten", {})
        game.pipeline_log["step4_database"] = {
            "action": "UPDATE" if chapter_match or existing_hash else "INSERT",
            "category_id": int(chapter["category_id"]),
            "book_id": int(chapter["book_id"]),
            "chapter_id": chapter_id,
            "game_id": int(game_id),
            "viewer_url": viewer_url,
        }
        source_file = game.pipeline_log.get("step1_file", {})
        log_record = conn.execute(
            text("""INSERT INTO pgn_import_logs
                    (game_id,chapter_id,category_name,book_name,chapter_name,filename,title,status,
                     main_moves_count,variations_count,viewer_url,pipeline_log)
                    VALUES(:game_id,:chapter_id,:category,:book,:chapter,:filename,:title,'success',
                           :moves,:variations,:viewer_url,CAST(:pipeline AS jsonb))
                    RETURNING id,created_at"""),
            {
                "game_id": game_id,
                "chapter_id": chapter_id,
                "category": chapter["category_name"],
                "book": chapter["book_name"],
                "chapter": chapter["chapter_name"],
                "filename": source_file.get("filename", ""),
                "title": game.title,
                "moves": game.move_count,
                "variations": game.variation_count,
                "viewer_url": viewer_url,
                "pipeline": json.dumps(game.pipeline_log, ensure_ascii=False),
            },
        ).mappings().one()
        log_id = int(log_record["id"])
        imported_at = log_record["created_at"].isoformat()
        saved += 1
        results.append({
            "import_log_id": int(log_id),
            "game_id": int(game_id),
            "slug": game_slug,
            "title": game.title,
            "filename": source_file.get("filename", ""),
            "category_name": chapter["category_name"],
            "book_name": chapter["book_name"],
            "chapter_name": chapter["chapter_name"],
            "created_at": imported_at,
            "history_id": str(log_id),
            "moves": game.move_count,
            "variations": game.variation_count,
            "comments": game.comments_count,
            "fen": game.headers.get("FEN") or STANDARD_FEN,
            "binit": game.moves_data["DhtmlXQ_binit"],
            "main_moves_count": game.move_count,
            "variations_count": game.variation_count,
            "status": "success",
            "viewer_url": viewer_url,
            "pipeline_log": game.pipeline_log,
        })
    return {"dry_run": False, "count": saved, "replaced": replaced, "games": results}
