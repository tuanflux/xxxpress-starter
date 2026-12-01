from __future__ import annotations


def move_notation(board: list[list[dict[str, str] | None]], coord: str) -> str:
    fx, fy, tx, ty = map(int, coord)
    piece = board[fy][fx]
    if not piece:
        return coord
    color = piece["color"]
    number = lambda x: 9 - x if color == "red" else x + 1
    direction = "." if (ty < fy if color == "red" else ty > fy) else "/" if ty != fy else "-"
    destination = number(tx) if fy == ty or fx != tx else abs(ty - fy)
    initials = {
        "車": "X", "馬": "M", "相": "T", "象": "T", "仕": "S",
        "士": "S", "帥": "Tg", "將": "Tg", "炮": "P", "兵": "B", "卒": "B",
    }
    return f"{initials[piece['name']]}{number(fx)}{direction}{destination}"
