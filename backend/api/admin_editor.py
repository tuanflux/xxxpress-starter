from __future__ import annotations

import hashlib
import json
import re
import uuid
from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import text

from backend.db import ROOT, get_engine
from backend.importers.dhtmlxq_pgn_exporter import _binit_to_fen
from backend.importers.pgn_book_importer import _apply_coords, _board_from_binit, parse_fen
from backend.importers.sgk_notation import move_notation as _move_notation
from backend.importers.xq01_converter import allocate_public_slug
from backend.services.pikafish_engine import engine

router = APIRouter(prefix="/api/admin/editor", tags=["admin-editor"])
page_router = APIRouter(tags=["admin-editor-pages"])

STANDARD_BINIT = "8979695949392919097717866646260600102030405060708012720323436383"
COORD_RE = re.compile(r"^[0-8][0-9][0-8][0-9]$")
MOVE_BRANCH_RE = re.compile(r"^DhtmlXQ_move_(\d+)_(\d+)_(\d+)$")
COMMENT_RE = re.compile(r"^DhtmlXQ_comment(?:(\d+)_(\d+)|(\d+))$")
VALID_NAGS = {"", "!", "?", "!!", "??", "!?", "?!"}
FEN_PIECES = {
    "R": ("red", "車"), "N": ("red", "馬"), "B": ("red", "相"),
    "A": ("red", "仕"), "K": ("red", "帥"), "C": ("red", "炮"), "P": ("red", "兵"),
    "r": ("black", "車"), "n": ("black", "馬"), "b": ("black", "象"),
    "a": ("black", "士"), "k": ("black", "將"), "c": ("black", "炮"), "p": ("black", "卒"),
}
PIECE_FEN = {(name, color): key for key, (color, name) in FEN_PIECES.items()}


class EditorMove(BaseModel):
    from_x: int = Field(ge=0, le=8)
    from_y: int = Field(ge=0, le=9)
    to_x: int = Field(ge=0, le=8)
    to_y: int = Field(ge=0, le=9)


class EditorPreviewRequest(BaseModel):
    setup_fen: str | None = None
    move_coord: str | None = None
    move: EditorMove | None = None
    board: list[list[dict[str, str] | None]] | None = None
    setup_mode: bool = False


class EditorSaveRequest(BaseModel):
    game_id: int | None = Field(default=None, gt=0)
    setup_fen: str | None = None
    tree: dict[str, Any]
    metadata: dict[str, Any] = Field(default_factory=dict)


class EngineAnalyzeRequest(BaseModel):
    fen: str = Field(min_length=1, max_length=256)
    movetime_ms: int | None = Field(default=None, ge=100, le=300000)
    depth: int | None = Field(default=None, ge=1, le=100)
    multipv: int | None = Field(default=None, ge=1, le=3)


def _clean_tree(tree: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(tree, dict):
        raise ValueError("Move tree must be an object")

    def clean_node(node: Any, seen: set[str], depth: int) -> dict[str, Any]:
        if depth > 1000 or not isinstance(node, dict):
            raise ValueError("Invalid move tree node")
        coord = str(node.get("move_coord") or node.get("move_uci") or "")
        if coord and (not COORD_RE.fullmatch(coord) or not _inside_board(coord)):
            raise ValueError(f"Invalid move coordinate: {coord}")
        node_id = str(node.get("id") or uuid.uuid4().hex)
        if node_id in seen:
            raise ValueError(f"Duplicate move node id: {node_id}")
        seen.add(node_id)
        nag = str(node.get("nag") or "")
        if nag not in VALID_NAGS:
            raise ValueError(f"Unsupported move annotation: {nag}")
        children = node.get("children") or []
        if not isinstance(children, list):
            raise ValueError("Move node children must be a list")
        return {
            "id": node_id,
            "parent_id": node.get("parent_id"),
            "ply": max(0, int(node.get("ply") or 0)),
            "move_uci": coord,
            "move_coord": coord,
            "move_notation": str(node.get("move_notation") or ""),
            "comment": str(node.get("comment") or ""),
            "nag": nag,
            "eval_badge": str(node.get("eval_badge") or nag),
            "children": [clean_node(child, seen, depth + 1) for child in children],
        }

    seen: set[str] = set()
    root_id = str(tree.get("id") or "root")
    return {
        "id": root_id,
        "comment": str(tree.get("comment") or ""),
        "nag": str(tree.get("nag") or ""),
        "children": [clean_node(child, seen, 0) for child in tree.get("children", [])],
    }


def _inside_board(coord: str) -> bool:
    return len(coord) == 4 and coord.isdigit() and int(coord[0]) <= 8 and int(coord[1]) <= 9 and int(coord[2]) <= 8 and int(coord[3]) <= 9


def tree_to_dhtmlxq(tree: dict[str, Any], binit: str) -> tuple[dict[str, Any], str, int]:
    clean = _clean_tree(tree)
    data: dict[str, Any] = {"DhtmlXQ_binit": binit}
    if clean["comment"]:
        data["DhtmlXQ_comment0"] = clean["comment"]
    branch_id = 0
    variation_count = 0
    mainline = ""

    def emit_line(first: dict[str, Any], current_branch: int, link: tuple[int, int] | None) -> tuple[str, int]:
        nonlocal branch_id, variation_count
        this_branch = current_branch
        if link is not None:
            branch_id += 1
            this_branch = branch_id
        elif current_branch != 0:
            this_branch = current_branch
        line: list[str] = []
        node: dict[str, Any] | None = first
        local_ply = 0
        while node is not None:
            coord = str(node.get("move_coord") or node.get("move_uci") or "")
            if not COORD_RE.fullmatch(coord) or not _inside_board(coord):
                raise ValueError(f"Move node {node.get('id')} has no valid coordinate")
            line.append(coord)
            local_ply += 1
            comment = str(node.get("comment") or "").strip()
            if comment:
                key = f"DhtmlXQ_comment{local_ply}" if this_branch == 0 else f"DhtmlXQ_comment{this_branch}_{local_ply}"
                data[key] = comment
            children = node.get("children") or []
            if len(children) > 1:
                variation_count += len(children) - 1
                for variation in children[1:]:
                    variation_text, variation_id = emit_line(variation, -1, (this_branch, local_ply))
                    data[f"DhtmlXQ_move_{this_branch}_{local_ply}_{variation_id}"] = variation_text
            node = children[0] if children else None
        if link is not None and not line:
            raise ValueError("A variation must contain at least one move")
        return "".join(line), this_branch

    root_children = clean["children"]
    if root_children:
        mainline, _ = emit_line(root_children[0], 0, None)
        if len(root_children) > 1:
            variation_count += len(root_children) - 1
            for variation in root_children[1:]:
                line, variation_id = emit_line(variation, -1, (0, 0))
                data[f"DhtmlXQ_move_0_0_{variation_id}"] = line
    return data, mainline, variation_count


def dhtmlxq_to_tree(moves_data: dict[str, Any]) -> dict[str, Any]:
    mainline = str(moves_data.get("DhtmlXQ_movelist") or "")
    if len(mainline) % 4:
        raise ValueError("Stored mainline has incomplete coordinates")
    lines: dict[int, str] = {0: mainline}
    links: dict[int, tuple[int, int]] = {}
    for key, value in moves_data.items():
        match = MOVE_BRANCH_RE.match(str(key))
        if not match:
            continue
        parent, ply, child = map(int, match.groups())
        line = str(value or "")
        if len(line) % 4:
            raise ValueError(f"Stored variation {key} has incomplete coordinates")
        lines[child] = line
        links[child] = (parent, ply)
    comments: dict[tuple[int, int], str] = {}
    for key, value in moves_data.items():
        match = COMMENT_RE.match(str(key))
        if match and str(value or "").strip():
            branch, local_ply, main_ply = match.groups()
            comments[(int(branch or 0), int(local_ply or main_ply))] = str(value).strip()

    paths: dict[int, list[dict[str, Any]]] = {}

    def make_path(branch: int) -> list[dict[str, Any]]:
        if branch in paths:
            return paths[branch]
        line = lines.get(branch)
        if line is None:
            raise ValueError(f"Missing DhtmlXQ branch {branch}")
        nodes = []
        for offset in range(0, len(line), 4):
            local_ply = offset // 4 + 1
            coord = line[offset:offset + 4]
            nodes.append({
                "id": f"legacy-{branch}-{local_ply}",
                "parent_id": None,
                "ply": local_ply,
                "move_uci": coord,
                "move_coord": coord,
                "move_notation": "",
                "comment": comments.get((branch, local_ply), ""),
                "nag": "",
                "eval_badge": "",
                "children": [],
            })
        paths[branch] = nodes
        for left, right in zip(nodes, nodes[1:]):
            left["children"].append(right)
        return nodes

    main_path = make_path(0)
    root = {"id": "root", "comment": comments.get((0, 0), ""), "nag": "", "children": main_path[:1]}
    for child_branch, (parent_branch, parent_ply) in sorted(links.items()):
        branch_nodes = make_path(child_branch)
        if not branch_nodes:
            continue
        if parent_branch == 0 and parent_ply == 0:
            root["children"].append(branch_nodes[0])
            continue
        parent_nodes = make_path(parent_branch)
        if parent_ply < 1 or parent_ply > len(parent_nodes):
            raise ValueError(f"Variation {child_branch} refers to missing parent position")
        parent = parent_nodes[parent_ply - 1]
        if parent["children"] and parent["children"][0]["id"] == branch_nodes[0]["id"]:
            continue
        parent["children"].append(branch_nodes[0])
    return root


def _board_to_fen(board: list[list[dict[str, str] | None]], side: str = "w") -> str:
    ranks = []
    for row in board:
        empty = 0
        rank = []
        for piece in row:
            if piece is None:
                empty += 1
                continue
            if empty:
                rank.append(str(empty))
                empty = 0
            rank.append(PIECE_FEN[(piece["name"], piece["color"])])
        if empty:
            rank.append(str(empty))
        ranks.append("".join(rank))
    return f"{'/'.join(ranks)} {side} - - 0 1"


def _fen_to_board(fen: str | None) -> tuple[list[list[dict[str, str] | None]], str]:
    value = (fen or "").strip()
    if not value:
        binit = STANDARD_BINIT
        raw = _board_from_binit(binit)
        board = [[{"color": p[0], "name": p[1]} if p else None for p in row] for row in raw]
        return board, _board_to_fen(board)
    binit = parse_fen(value)
    raw = _board_from_binit(binit)
    board = [[{"color": p[0], "name": p[1]} if p else None for p in row] for row in raw]
    side = value.split()[1].lower() if len(value.split()) > 1 else "w"
    return board, _board_to_fen(board, "b" if side in {"b", "black"} else "w")


def _inside(x: int, y: int) -> bool:
    return 0 <= x < 9 and 0 <= y < 10


def _in_palace(color: str, x: int, y: int) -> bool:
    return 3 <= x <= 5 and (7 <= y <= 9 if color == "red" else 0 <= y <= 2)


def _path_clear(board: list[list[dict[str, str] | None]], fx: int, fy: int, tx: int, ty: int) -> int:
    dx = (tx > fx) - (tx < fx)
    dy = (ty > fy) - (ty < fy)
    x, y = fx + dx, fy + dy
    count = 0
    while (x, y) != (tx, ty):
        count += int(board[y][x] is not None)
        x += dx
        y += dy
    return count


def _attacks(board: list[list[dict[str, str] | None]], fx: int, fy: int, tx: int, ty: int) -> bool:
    piece = board[fy][fx]
    if not piece:
        return False
    color, name = piece["color"], piece["name"]
    dx, dy = tx - fx, ty - fy
    ax, ay = abs(dx), abs(dy)
    target = board[ty][tx]
    if target and target["color"] == color:
        return False
    if name in {"車", "帥", "將"} and (dx == 0 or dy == 0):
        if _path_clear(board, fx, fy, tx, ty) != 0:
            return False
        if name in {"帥", "將"}:
            if target and target["name"] in {"帥", "將"} and dx == 0:
                return True
            return ax + ay == 1 and _in_palace(color, tx, ty)
        return True
    if name == "炮" and (dx == 0 or dy == 0):
        screens = _path_clear(board, fx, fy, tx, ty)
        return screens == (1 if target else 0)
    if name == "馬" and sorted((ax, ay)) == [1, 2]:
        leg = (fx + (dx // 2 if ax == 2 else 0), fy + (dy // 2 if ay == 2 else 0))
        return board[leg[1]][leg[0]] is None
    if name in {"相", "象"} and ax == ay == 2:
        eye = (fx + dx // 2, fy + dy // 2)
        if board[eye[1]][eye[0]] is not None:
            return False
        return ty >= 5 if color == "red" else ty <= 4
    if name in {"仕", "士"}:
        return ax == ay == 1 and _in_palace(color, tx, ty)
    if name in {"兵", "卒"}:
        forward = -1 if color == "red" else 1
        crossed = fy <= 4 if color == "red" else fy >= 5
        return (dx == 0 and dy == forward) or (crossed and ax == 1 and dy == 0)
    return False


def _king_in_check(board: list[list[dict[str, str] | None]], color: str) -> bool:
    king = next(((x, y) for y in range(10) for x in range(9)
                 if board[y][x] and board[y][x]["color"] == color and board[y][x]["name"] in {"帥", "將"}), None)
    if king is None:
        return True
    kx, ky = king
    for y in range(10):
        for x in range(9):
            piece = board[y][x]
            if piece and piece["color"] != color and _attacks(board, x, y, kx, ky):
                return True
    return False


def _is_legal(board: list[list[dict[str, str] | None]], fx: int, fy: int, tx: int, ty: int) -> bool:
    if not (_inside(fx, fy) and _inside(tx, ty)) or (fx == tx and fy == ty):
        return False
    piece = board[fy][fx]
    if not piece or (board[ty][tx] and board[ty][tx]["color"] == piece["color"]):
        return False
    if not _attacks(board, fx, fy, tx, ty):
        return False
    next_board = [row[:] for row in board]
    next_board[ty][tx] = next_board[fy][fx]
    next_board[fy][fx] = None
    return not _king_in_check(next_board, piece["color"])


def _legal_moves(board: list[list[dict[str, str] | None]], x: int, y: int) -> list[str]:
    piece = board[y][x]
    if not piece:
        return []
    moves = []
    for ty in range(10):
        for tx in range(9):
            if _is_legal(board, x, y, tx, ty):
                moves.append(f"{x}{y}{tx}{ty}")
    return moves


def _build_metadata(row: Any, chapter_id: int | None) -> dict[str, Any]:
    return {
        "title": row["title"] or "",
        "red_player": row["red_player_raw"] or row["red_player_name"] or "",
        "black_player": row["black_player_raw"] or row["black_player_name"] or "",
        "event": row["event_name"] or "",
        "year": row["played_year"] or row["event_year"],
        "result": row["result"] or "unknown",
        "opening": row["opening_name"] or "",
        "chapter_id": chapter_id,
    }


@page_router.get("/admin/editor", include_in_schema=False)
@page_router.get("/admin/editor/{game_id}", include_in_schema=False)
def editor_page(game_id: str | None = None) -> FileResponse:
    if game_id is not None and not re.fullmatch(r"\d+", game_id):
        raise HTTPException(status_code=404, detail="Editor game not found")
    return FileResponse(ROOT / "admin" / "editor" / "index.html")


@router.get("/engine/status")
async def editor_engine_status() -> dict[str, Any]:
    return await engine.status()


@router.post("/engine/analyze")
async def analyze_editor_position(payload: EngineAnalyzeRequest) -> dict[str, Any]:
    try:
        return await engine.analyze_fen(
            payload.fen,
            movetime_ms=payload.movetime_ms,
            depth=payload.depth,
            multipv=payload.multipv,
        )
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@router.get("/game/{game_id}")
def load_editor_game(game_id: int) -> dict[str, Any]:
    with get_engine().connect() as conn:
        row = conn.execute(text("""
            SELECT g.*,e.name AS event_name,e.year AS event_year,
                   rp.name AS red_player_name,bp.name AS black_player_name,o.name_vi AS opening_name,
                   (SELECT cg.chapter_id FROM chapter_games cg WHERE cg.game_id=g.id ORDER BY cg.sort_order LIMIT 1) AS chapter_id
            FROM games g
            LEFT JOIN events e ON e.id=g.event_id
            LEFT JOIN players rp ON rp.id=g.red_player_id
            LEFT JOIN players bp ON bp.id=g.black_player_id
            LEFT JOIN openings o ON o.id=g.opening_id
            WHERE g.id=:id AND g.deleted_at IS NULL
        """), {"id": game_id}).mappings().first()
    if not row:
        raise HTTPException(status_code=404, detail="Game not found")
    moves_data = row["moves_data"] or {}
    try:
        moves_data.setdefault("DhtmlXQ_movelist", row["mainline_moves"] or "")
        tree = row["editor_tree"] or dhtmlxq_to_tree(moves_data)
        editor_meta = row["editor_meta"] or _build_metadata(row, row["chapter_id"])
        editor_meta = {**editor_meta, "chapter_id": row["chapter_id"]}
        stored_setup_fen = editor_meta.get("setup_fen") if isinstance(editor_meta, dict) else None
        stored_binit = moves_data.get("DhtmlXQ_binit") or row["initial_fen"] or STANDARD_BINIT
        fen = stored_setup_fen or _binit_to_fen(str(stored_binit))
    except (ValueError, KeyError) as error:
        raise HTTPException(status_code=422, detail=f"Stored game data cannot be opened in the editor: {error}") from error
    return {
        "game_id": int(row["id"]),
        "slug": row["slug"],
        "setup_fen": fen,
        "tree": tree,
        "metadata": editor_meta,
        "viewer_url": _viewer_url(row["slug"], row["chapter_id"]),
    }


@router.post("/preview-move")
def preview_editor_move(payload: EditorPreviewRequest) -> dict[str, Any]:
    try:
        if payload.board is not None:
            board = payload.board
            if len(board) != 10 or any(len(row) != 9 for row in board):
                raise ValueError("Board must contain 10 ranks and 9 files")
            side = "w"
        else:
            board, normalized_fen = _fen_to_board(payload.setup_fen)
            side = normalized_fen.split()[1]
        coord = payload.move_coord
        if payload.move:
            coord = f"{payload.move.from_x}{payload.move.from_y}{payload.move.to_x}{payload.move.to_y}"
        if not coord:
            return {"valid": False, "fen": _board_to_fen(board, side), "board": board, "notation": "", "legal_moves": []}
        if not COORD_RE.fullmatch(coord) or not _inside_board(coord):
            raise ValueError("Move coordinates must use four board digits")
        fx, fy, tx, ty = map(int, coord)
        piece = board[fy][fx]
        expected_color = "red" if side == "w" else "black"
        if piece and piece["color"] != expected_color and not payload.setup_mode:
            return {"valid": False, "fen": _board_to_fen(board, side), "board": board, "notation": "", "legal_moves": [], "detail": "Không đúng lượt đi của quân cờ."}
        legal = _is_legal(board, fx, fy, tx, ty)
        if not legal and not payload.setup_mode:
            return {"valid": False, "fen": _board_to_fen(board, side), "board": board, "notation": "", "legal_moves": _legal_moves(board, fx, fy), "detail": "Nước đi không hợp lệ hoặc khiến Tướng bị chiếu."}
        notation = _move_notation(board, coord) if piece else coord
        result = [row[:] for row in board]
        result[ty][tx] = result[fy][fx]
        result[fy][fx] = None
        next_side = "b" if side == "w" else "w"
        return {
            "valid": legal or payload.setup_mode,
            "fen": _board_to_fen(result, next_side),
            "board": result,
            "notation": notation,
            "legal_moves": [],
            "warning": "Tướng đang bị chiếu hoặc đã bị lộ." if piece and _king_in_check(result, piece["color"]) else None,
        }
    except (ValueError, KeyError, TypeError, IndexError) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


def _lookup_id(conn: Any, table: str, name: str, name_column: str) -> int | None:
    if not name.strip():
        return None
    return conn.execute(
        text(f"SELECT id FROM {table} WHERE lower({name_column})=lower(:name) ORDER BY id LIMIT 1"),
        {"name": name.strip()},
    ).scalar_one_or_none()


def _save(payload: EditorSaveRequest, game_id: int | None) -> dict[str, Any]:
    try:
        tree = _clean_tree(payload.tree)
        fen = (payload.setup_fen or "").strip()
        board, normalized_fen = _fen_to_board(fen)
        fen = fen or normalized_fen
        binit = parse_fen(fen)
        moves_data, mainline, variation_count = tree_to_dhtmlxq(tree, binit)
        moves_data["DhtmlXQ_movelist"] = mainline
        metadata = payload.metadata
        title = str(metadata.get("title") or "Ván cờ mới").strip() or "Ván cờ mới"
        result = str(metadata.get("result") or "unknown")
        if result not in {"red_win", "black_win", "draw", "unknown"}:
            raise ValueError("Unsupported game result")
        chapter_id = int(metadata["chapter_id"]) if metadata.get("chapter_id") else None
        digest_source = json.dumps(
            {"tree": tree, "fen": fen, "metadata": metadata, "nonce": uuid.uuid4().hex},
            ensure_ascii=False, sort_keys=True,
        )
        content_hash = hashlib.sha256(digest_source.encode("utf-8")).hexdigest()
    except (ValueError, TypeError, KeyError) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error

    with get_engine().begin() as conn:
        conn.execute(text("DELETE FROM chapter_games WHERE game_id=:game_id"), {"game_id": game_id})
        if chapter_id is not None:
            chapter = conn.execute(text("SELECT id FROM chapters WHERE id=:id"), {"id": chapter_id}).scalar_one_or_none()
            if chapter is None:
                raise HTTPException(status_code=422, detail="Selected chapter does not exist")
        event_id = _lookup_id(conn, "events", str(metadata.get("event") or ""), "name")
        opening_id = _lookup_id(conn, "openings", str(metadata.get("opening") or ""), "name_vi")
        red_id = _lookup_id(conn, "players", str(metadata.get("red_player") or ""), "name")
        black_id = _lookup_id(conn, "players", str(metadata.get("black_player") or ""), "name")
        year = int(metadata["year"]) if metadata.get("year") else None
        editor_tree = json.dumps(tree, ensure_ascii=False)
        stored_metadata = {**metadata, "setup_fen": fen}
        editor_meta = json.dumps(stored_metadata, ensure_ascii=False)
        moves_json = json.dumps(moves_data, ensure_ascii=False)
        main_count = len(mainline) // 4
        has_comments = bool(tree.get("comment")) or any(bool(node.get("comment")) for node in _walk_nodes(tree))
        if game_id is None:
            slug = allocate_public_slug(conn)
            game_id = int(conn.execute(text("""
                INSERT INTO games
                    (slug,title,game_type,event_id,red_player_id,black_player_id,red_player_raw,black_player_raw,
                     played_year,result,opening_id,initial_fen,mainline_moves,moves_data,total_main_moves,
                     has_variations,has_comments,source_type,content_hash,editor_tree,editor_meta)
                VALUES (:slug,:title,'ky_pho',:event_id,:red_id,:black_id,:red,:black,:year,:result,:opening_id,
                    :fen,:mainline,CAST(:moves AS jsonb),:count,:variations,:comments,'editor',:hash,
                    CAST(:tree AS jsonb),CAST(:meta AS jsonb))
                RETURNING id
            """), {
                "slug": slug, "title": title, "event_id": event_id, "red_id": red_id, "black_id": black_id,
                "red": metadata.get("red_player") or None, "black": metadata.get("black_player") or None,
                "year": year, "result": result, "opening_id": opening_id, "fen": binit, "mainline": mainline,
                "moves": moves_json, "count": main_count, "variations": variation_count > 0,
                "comments": has_comments, "hash": content_hash, "tree": editor_tree, "meta": editor_meta,
            }).scalar_one())
        else:
            updated = conn.execute(text("""
                UPDATE games SET title=:title,event_id=:event_id,red_player_id=:red_id,black_player_id=:black_id,
                    red_player_raw=:red,black_player_raw=:black,played_year=:year,result=:result,opening_id=:opening_id,
                    initial_fen=:fen,mainline_moves=:mainline,moves_data=CAST(:moves AS jsonb),
                    total_main_moves=:count,has_variations=:variations,has_comments=:comments,
                    content_hash=:hash,editor_tree=CAST(:tree AS jsonb),editor_meta=CAST(:meta AS jsonb),updated_at=now()
                WHERE id=:id AND deleted_at IS NULL RETURNING id,slug
            """), {
                "title": title, "event_id": event_id, "red_id": red_id, "black_id": black_id,
                "red": metadata.get("red_player") or None, "black": metadata.get("black_player") or None,
                "year": year, "result": result, "opening_id": opening_id, "fen": binit, "mainline": mainline,
                "moves": moves_json, "count": main_count, "variations": variation_count > 0,
                "comments": has_comments, "hash": content_hash, "tree": editor_tree, "meta": editor_meta, "id": game_id,
            }).mappings().first()
            if not updated:
                raise HTTPException(status_code=404, detail="Game not found")
            slug = updated["slug"]
        if chapter_id is not None:
            conn.execute(text("""
                INSERT INTO chapter_games(chapter_id,game_id,sort_order)
                VALUES (:chapter_id,:game_id,(SELECT COALESCE(MAX(sort_order),0)+1 FROM chapter_games WHERE chapter_id=:chapter_id))
                ON CONFLICT (chapter_id,game_id) DO NOTHING
            """), {"chapter_id": chapter_id, "game_id": game_id})
        elif payload.game_id is None:
            slug = conn.execute(text("SELECT slug FROM games WHERE id=:id"), {"id": game_id}).scalar_one()
    return {"game_id": game_id, "slug": slug, "viewer_url": _viewer_url(slug, chapter_id), "saved": True}


def _viewer_url(slug: str, chapter_id: int | None) -> str:
    if chapter_id is None:
        return f"/#/game/{slug}"
    with get_engine().connect() as conn:
        path = conn.execute(text("""
            SELECT b.slug AS book_slug,c.slug AS chapter_slug
            FROM chapters c JOIN books b ON b.id=c.book_id
            WHERE c.id=:id
        """), {"id": chapter_id}).mappings().first()
    if not path:
        return f"/#/game/{slug}"
    return f"/#/ky-pho/{path['book_slug']}/{path['chapter_slug']}/games/{slug}"


def _walk_nodes(tree: dict[str, Any]):
    for node in tree.get("children", []):
        yield node
        yield from _walk_nodes(node)


@router.post("/save")
def save_editor_game(payload: EditorSaveRequest) -> dict[str, Any]:
    return _save(payload, payload.game_id)


@router.put("/{game_id}")
def update_editor_game(game_id: int, payload: EditorSaveRequest) -> dict[str, Any]:
    return _save(payload, game_id)


@router.post("/{game_id}/duplicate")
def duplicate_editor_game(game_id: int, payload: EditorSaveRequest) -> dict[str, Any]:
    return _save(payload, None)


@router.get("/chapters")
def editor_chapters() -> dict[str, Any]:
    with get_engine().connect() as conn:
        rows = conn.execute(text("""
            SELECT c.id,c.title,b.title AS book_title,cat.name AS category_name
            FROM chapters c JOIN books b ON b.id=c.book_id JOIN categories cat ON cat.id=b.category_id
            WHERE cat.menu_group='ky_pho' AND cat.is_active
            ORDER BY cat.sort_order,b.sort_order,c.sort_order,c.title
        """)).mappings().all()
    return {"items": [{"id": int(row["id"]), "name": " > ".join(filter(None, [row["category_name"], row["book_title"], row["title"]]))} for row in rows]}


@page_router.get("/admin/editor-assets/{asset_path:path}", include_in_schema=False)
def editor_assets(asset_path: str) -> FileResponse:
    path = (ROOT / "admin" / "editor" / asset_path).resolve()
    base = (ROOT / "admin" / "editor").resolve()
    if base not in path.parents or not path.is_file():
        raise HTTPException(status_code=404, detail="Editor asset not found")
    return FileResponse(path)
