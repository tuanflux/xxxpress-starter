from __future__ import annotations

import re
from typing import Any

from backend.importers.pgn_book_importer import STANDARD_PIECES, _apply_coords, _board_from_binit

MOVE_BRANCH_RE = re.compile(r"^DhtmlXQ_move_(\d+)_(\d+)_(\d+)$")
COMMENT_RE = re.compile(r"^DhtmlXQ_comment(?:(\d+)_(\d+)|(\d+))$")
PIECE_TO_PGN = {
    ("red", "車"): "車",
    ("red", "馬"): "馬",
    ("red", "相"): "相",
    ("red", "仕"): "仕",
    ("red", "帥"): "帥",
    ("red", "炮"): "炮",
    ("red", "兵"): "兵",
    ("black", "車"): "車",
    ("black", "馬"): "馬",
    ("black", "象"): "象",
    ("black", "士"): "士",
    ("black", "將"): "將",
    ("black", "炮"): "炮",
    ("black", "卒"): "卒",
}
PIECE_TO_FEN = {
    ("車", "red"): "R", ("馬", "red"): "N", ("相", "red"): "B",
    ("仕", "red"): "A", ("帥", "red"): "K", ("炮", "red"): "C", ("兵", "red"): "P",
    ("車", "black"): "r", ("馬", "black"): "n", ("象", "black"): "b",
    ("士", "black"): "a", ("將", "black"): "k", ("炮", "black"): "c", ("卒", "black"): "p",
}
NUMBER_WORDS = "一二三四五六七八九"


def _format_comment(value: str) -> str:
    if "}" not in value:
        return "{" + value + "}"
    return "\n" + "\n".join(f"; {line}" for line in value.splitlines()) + "\n"


def _binit_to_fen(binit: str) -> str:
    board = _board_from_binit(binit)
    ranks: list[str] = []
    for row in board:
        empty = 0
        rank: list[str] = []
        for piece in row:
            if piece is None:
                empty += 1
                continue
            if empty:
                rank.append(str(empty))
                empty = 0
            rank.append(PIECE_TO_FEN[(piece[1], piece[0])])
        if empty:
            rank.append(str(empty))
        ranks.append("".join(rank))
    return f"{'/'.join(ranks)} w - - 0 1"


def _annotation(moves_data: dict[str, Any], branch_id: int, local_ply: int) -> str:
    key = f"DhtmlXQ_comment{local_ply}" if branch_id == 0 else f"DhtmlXQ_comment{branch_id}_{local_ply}"
    return str(moves_data.get(key) or "").strip()


def _move_notation(
    board: list[list[tuple[str, str] | None]],
    coords: str,
    ply: int,
) -> str:
    if len(coords) != 4 or not coords.isdigit():
        raise ValueError(f"Invalid DhtmlXQ move coordinates: {coords!r}")
    x1, y1, x2, y2 = map(int, coords)
    piece = board[y1][x1]
    if piece is None:
        raise ValueError(f"DhtmlXQ move starts from an empty square: {coords}")
    color, piece_name = piece
    glyph = PIECE_TO_PGN[(color, piece_name)]
    source_file = 9 - x1 if color == "red" else x1 + 1
    destination_file = 9 - x2 if color == "red" else x2 + 1
    if y1 == y2:
        action = "平"
        destination = destination_file
    else:
        forward = y2 < y1 if color == "red" else y2 > y1
        action = "进" if forward else "退"
        destination = destination_file if piece_name in {"馬", "相", "象", "仕", "士"} else abs(y2 - y1)

    same_file = [
        row for row in range(10)
        if board[row][x1] == (color, piece_name)
    ]
    prefix = ""
    if len(same_file) > 1:
        same_file.sort(reverse=(color == "black"))
        index = same_file.index(y1)
        if len(same_file) == 2:
            prefix = "前" if index == 0 else "後"
        elif len(same_file) == 3:
            prefix = ("前", "中", "後")[index]
        elif piece_name in {"兵", "卒"}:
            duplicate_columns = []
            for col in range(9):
                rows = [row for row in range(10) if board[row][col] == (color, piece_name)]
                if len(rows) > 1:
                    rows.sort(reverse=(color == "black"))
                    duplicate_columns.extend((row, col) for row in rows)
            duplicate_columns.sort(key=lambda pos: (
                (9 - pos[1]) if color == "red" else pos[1] + 1,
                pos[0] if color == "red" else -pos[0],
            ))
            ordinal = duplicate_columns.index((y1, x1))
            if ordinal >= len(NUMBER_WORDS):
                raise ValueError("Too many stacked pawns to encode in PGN notation")
            prefix = NUMBER_WORDS[ordinal]
        else:
            raise ValueError(f"Cannot disambiguate stacked {piece_name} pieces on file {source_file}")
    elif piece_name in {"兵", "卒"}:
        same_file_count = sum(1 for row in range(10) if board[row][x1] == (color, piece_name))
        if same_file_count > 1:
            prefix = "前"

    file_char = NUMBER_WORDS[source_file - 1] if color == "red" else str(source_file)
    destination_char = NUMBER_WORDS[destination - 1] if color == "red" else str(destination)
    return f"{prefix}{glyph}{file_char}{action}{destination_char}"


def export_game_pgn(moves_data: dict[str, Any], title: str, result: str = "*") -> str:
    binit = str(moves_data.get("DhtmlXQ_binit") or "")
    if not binit:
        raise ValueError("Game has no DhtmlXQ initial position")
    mainline = str(moves_data.get("DhtmlXQ_movelist") or "")
    if len(mainline) % 4:
        raise ValueError("DhtmlXQ mainline contains an incomplete move")

    branches: dict[int, str] = {0: mainline}
    children: dict[tuple[int, int], list[int]] = {}
    for key, value in moves_data.items():
        match = MOVE_BRANCH_RE.match(str(key))
        if not match:
            continue
        parent_id, parent_step, child_id = map(int, match.groups())
        line = str(value or "")
        if len(line) % 4:
            raise ValueError(f"DhtmlXQ variation {key} contains an incomplete move")
        if child_id in branches:
            raise ValueError(f"Duplicate DhtmlXQ variation id: {child_id}")
        branches[child_id] = line
        children.setdefault((parent_id, parent_step), []).append(child_id)
    for variation_ids in children.values():
        variation_ids.sort()

    comments: dict[tuple[int, int], str] = {}
    for key, value in moves_data.items():
        match = COMMENT_RE.match(str(key))
        if not match or not str(value or "").strip():
            continue
        branch_text, branch_ply_text, main_ply_text = match.groups()
        branch_id = int(branch_text or 0)
        local_ply = int(branch_ply_text or main_ply_text)
        comments[(branch_id, local_ply)] = str(value).strip()
    for (branch_id, local_ply) in comments:
        if branch_id not in branches or local_ply > len(branches[branch_id]) // 4:
            raise ValueError(f"DhtmlXQ comment references a missing move or variation: {branch_id}_{local_ply}")

    rendered: set[int] = set()

    def render_branch(
        branch_id: int,
        start_board: list[list[tuple[str, str] | None]],
        start_ply: int,
        ancestors: tuple[int, ...] = (),
    ) -> str:
        if branch_id in ancestors:
            raise ValueError(f"Cyclic DhtmlXQ variation graph at branch {branch_id}")
        if branch_id in rendered:
            raise ValueError(f"DhtmlXQ variation {branch_id} has multiple parents")
        rendered.add(branch_id)
        line = branches[branch_id]
        board = [row[:] for row in start_board]
        tokens: list[str] = []
        initial_comment = comments.get((branch_id, 0))
        if initial_comment:
            tokens.append(_format_comment(initial_comment))
        for child_id in children.get((branch_id, 0), []):
            variation = render_branch(child_id, [row[:] for row in board], start_ply, ancestors + (branch_id,))
            if variation:
                tokens.append(f"({variation})")
        for offset in range(0, len(line), 4):
            local_ply = offset // 4 + 1
            absolute_ply = start_ply + local_ply - 1
            move_number = absolute_ply // 2 + 1
            side = "red" if absolute_ply % 2 == 0 else "black"
            coords = line[offset:offset + 4]
            for child_id in children.get((branch_id, local_ply), []):
                variation = render_branch(child_id, [row[:] for row in board], absolute_ply, ancestors + (branch_id,))
                if variation:
                    tokens.append(f"({variation})")
            move_text = _move_notation(board, coords, absolute_ply)
            _apply_coords(board, coords)
            marker = f"{move_number}." if side == "red" else f"{move_number}..."
            tokens.extend((marker, move_text))
            note = comments.get((branch_id, local_ply))
            if note:
                tokens.append(_format_comment(note))
        return " ".join(tokens)

    body = render_branch(0, _board_from_binit(binit), 0)
    if rendered != set(branches):
        missing = sorted(set(branches) - rendered)
        raise ValueError(f"Unreachable DhtmlXQ variations: {missing}")
    escaped_title = title.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")
    fen = _binit_to_fen(binit)
    headers = [
        '[Event "Chessweb library export"]',
        f'[Game "{escaped_title}"]',
        f'[Title "{escaped_title}"]',
        f'[FEN "{fen}"]',
        f'[Result "{result if result in {"1-0", "0-1", "1/2-1/2"} else "*"}"]',
    ]
    return "\n".join(headers) + "\n\n" + body + " " + headers[-1].split('"')[1] + "\n"


def export_chapter_pgn(games: list[dict[str, Any]]) -> str:
    return "\n".join(export_game_pgn(game["moves_data"], str(game["title"]), str(game.get("result") or "*"))
                     for game in games)
