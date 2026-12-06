from __future__ import annotations

import argparse
import json
import re
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Connection

from backend.db import get_engine
from backend.importers.ccbridge_pgn_parser import XiangqiBoard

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

PIECE_FEN = {
    ("red", "車"): "R", ("red", "馬"): "N", ("red", "相"): "B",
    ("red", "仕"): "A", ("red", "帥"): "K", ("red", "炮"): "C", ("red", "兵"): "P",
    ("black", "車"): "r", ("black", "馬"): "n", ("black", "象"): "b",
    ("black", "士"): "a", ("black", "將"): "k", ("black", "炮"): "c", ("black", "卒"): "p",
}


def _board_from_binit(binit: str) -> XiangqiBoard:
    if len(binit) != 64 or not binit.isdigit():
        raise ValueError("binit must contain exactly 32 coordinate pairs")
    grid: list[list[str | None]] = [[None for _ in range(9)] for _ in range(10)]
    for index, (color, piece) in enumerate(STANDARD_PIECES):
        x, y = int(binit[index * 2]), int(binit[index * 2 + 1])
        if (x, y) == (9, 9):
            continue
        if not (0 <= x <= 8 and 0 <= y <= 9) or grid[y][x] is not None:
            raise ValueError(f"invalid or overlapping binit coordinate at piece {index + 1}")
        grid[y][x] = PIECE_FEN[(color, piece)]
    return XiangqiBoard(grid)


def scan_move_data(binit: str | None, movelist: str | None) -> list[dict[str, Any]]:
    moves = movelist or ""
    issues: list[dict[str, Any]] = []
    if len(moves) == 0:
        issues.append({"code": "empty_or_short", "ply": 0, "detail": "Ván không có nước đi."})
    elif len(moves) % 4:
        issues.append({"code": "invalid_moves", "ply": len(moves) // 4 + 1, "detail": "Chuỗi tọa độ không chia hết thành nhóm 4 ký tự."})
        return issues
    elif len(moves) // 4 < 6:
        issues.append({"code": "empty_or_short", "ply": len(moves) // 4, "detail": f"Ván chỉ có {len(moves) // 4} nửa nước."})
    if not binit:
        issues.append({"code": "invalid_moves", "ply": 0, "detail": "Thiếu vị trí khởi đầu binit."})
        return issues
    try:
        board = _board_from_binit(binit)
    except (ValueError, IndexError) as exc:
        issues.append({"code": "invalid_moves", "ply": 0, "detail": f"binit lỗi: {exc}"})
        return issues

    for ply, offset in enumerate(range(0, len(moves), 4), 1):
        move = moves[offset:offset + 4]
        if not re.fullmatch(r"\d{4}", move):
            issues.append({"code": "invalid_moves", "ply": ply, "detail": f"Nước đi chứa tọa độ không hợp lệ: {move!r}."})
            break
        x1, y1, x2, y2 = map(int, move)
        if not (x1 <= 8 and x2 <= 8 and y1 <= 9 and y2 <= 9):
            issues.append({"code": "invalid_moves", "ply": ply, "detail": f"Tọa độ nằm ngoài bàn cờ: {move}."})
            break
        piece = board.grid[y1][x1]
        if piece is None:
            issues.append({"code": "invalid_moves", "ply": ply, "detail": f"Ô xuất phát không có quân: {move}."})
            break
        side = board.side_to_move
        if board.piece_side(piece) != side:
            issues.append({"code": "invalid_moves", "ply": ply, "detail": f"Sai lượt đi tại tọa độ {move}."})
            break
        if not board.is_pseudo_legal(side, piece.lower(), y1, x1, y2, x2):
            issues.append({"code": "invalid_moves", "ply": ply, "detail": f"Nước đi vi phạm luật cờ tướng: {move}."})
            break
        board = board.apply_move(y1, x1, y2, x2)
        if board.is_kings_facing():
            issues.append({"code": "invalid_moves", "ply": ply, "detail": f"Nước đi để hai tướng đối mặt: {move}."})
            break
    return issues


def is_ignored_source(conn: Connection, source_id: int | str) -> bool:
    return conn.execute(
        text("SELECT 1 FROM ignored_01xq_games WHERE source_game_id=:source_id"),
        {"source_id": int(source_id)},
    ).first() is not None


def quarantine_invalid_01xq_games(engine, apply: bool = False) -> dict[str, int | bool]:
    lock_clause = " FOR UPDATE" if apply and engine.dialect.name == "postgresql" else ""
    issue_expression = "CAST(:issues AS jsonb)" if engine.dialect.name == "postgresql" else ":issues"
    transaction = engine.begin() if apply else engine.connect()
    with transaction as conn:
        rows = conn.execute(
            text(
                """
                SELECT id, initial_fen, mainline_moves, is_published, hygiene_issues
                FROM games
                WHERE source_type = '01xq' AND deleted_at IS NULL
                ORDER BY id
                """ + lock_clause
            )
        ).mappings().all()
        candidates = []
        for row in rows:
            invalid = [
                issue for issue in scan_move_data(row["initial_fen"], row["mainline_moves"])
                if issue["code"] == "invalid_moves"
            ]
            if not invalid:
                continue
            existing = row["hygiene_issues"]
            if isinstance(existing, str):
                try:
                    existing = json.loads(existing)
                except json.JSONDecodeError:
                    existing = []
            issues = list(existing) if isinstance(existing, list) else []
            issues.extend(issue for issue in invalid if issue not in issues)
            candidates.append((row, issues))

        would_unpublish = sum(bool(row["is_published"]) for row, _ in candidates)
        if apply:
            for row, issues in candidates:
                conn.execute(
                    text(
                        f"""
                        UPDATE games
                        SET is_published = FALSE,
                            hygiene_status = 'error',
                            hygiene_issues = {issue_expression}
                        WHERE id = :id AND source_type = '01xq' AND deleted_at IS NULL
                        """
                    ),
                    {"id": row["id"], "issues": json.dumps(issues, ensure_ascii=False)},
                )
        return {
            "scanned": len(rows),
            "invalid": len(candidates),
            "would_unpublish": would_unpublish,
            "unpublished": would_unpublish if apply else 0,
            "applied": apply,
        }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Safely quarantine published 01xq games with invalid mainlines.")
    parser.add_argument("--apply", action="store_true", help="Unpublish invalid games and mark them as hygiene errors.")
    args = parser.parse_args(argv)
    report = quarantine_invalid_01xq_games(get_engine(), apply=args.apply)
    print(
        f"scanned={report['scanned']} invalid={report['invalid']} "
        f"would_unpublish={report['would_unpublish']} unpublished={report['unpublished']} "
        f"mode={'apply' if args.apply else 'dry-run'}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
