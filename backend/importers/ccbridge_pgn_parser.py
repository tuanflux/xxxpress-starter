"""
Self-contained Xiangqi PGN parser supporting CCBridge / XQWizard nested variations,
Chinese notation (Simplified/Traditional, half-width & full-width digits), comments,
NAGs, custom FEN, and conversion to SGK / UCCI / DhtmlXQ coordinates.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
import re
from typing import Any, Dict, List, Optional

INITIAL_FEN = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR r"

RED_DIGITS: Dict[str, int] = {
    "一": 1, "二": 2, "三": 3, "四": 4, "五": 5,
    "六": 6, "七": 7, "八": 8, "九": 9,
}

BLACK_DIGITS: Dict[str, int] = {
    "1": 1, "2": 2, "3": 3, "4": 4, "5": 5,
    "6": 6, "7": 7, "8": 8, "9": 9,
    "１": 1, "２": 2, "３": 3, "４": 4, "５": 5,
    "６": 6, "７": 7, "８": 8, "９": 9,
}

ALL_DIGITS: Dict[str, int] = {**RED_DIGITS, **BLACK_DIGITS}

PIECE_CHAR_TO_TYPE: Dict[str, str] = {
    "车": "r", "車": "r", "俥": "r", "伡": "r",
    "马": "n", "馬": "n", "傌": "n",
    "相": "b", "象": "b",
    "仕": "a", "士": "a",
    "帅": "k", "帥": "k", "将": "k", "將": "k",
    "炮": "c", "砲": "c", "包": "c",
    "兵": "p", "卒": "p",
}

RED_ONLY_PIECES = set("帅帥仕相兵俥伡傌")
BLACK_ONLY_PIECES = set("将將士象卒")

PREFIX_MAP: Dict[str, str] = {
    "前": "front",
    "中": "mid",
    "后": "back",
    "後": "back",
}

ORDINAL_PAWN_PREFIX: Dict[str, int] = {
    "一": 0, "二": 1, "三": 2, "四": 3, "五": 4,
}

SGK_PIECE_MAP: Dict[str, str] = {
    "r": "X", "n": "M", "b": "T", "a": "S", "k": "Tg", "c": "P", "p": "B",
}

SGK_ACTION_MAP: Dict[str, str] = {
    "进": ".", "進": ".", "退": "/", "平": "-",
}

SGK_PREFIX_MAP: Dict[str, str] = {
    "front": "t", "back": "s", "mid": "g",
}

FEN_ALIASES: Dict[str, str] = {
    "e": "b", "E": "B",
    "h": "n", "H": "N",
}

# Tokenizer handles headers, comments, parentheses, results, move numbers, NAGs, and Chinese moves.
TOKEN_PATTERN = re.compile(
    r'(?P<header>\[(?P<hkey>[A-Za-z0-9_]+)\s+"(?P<hval>(?:[^"\\]|\\.)*)"\])'
    r"|(?P<brace_comment>\{[^}]*\})"
    r"|(?P<line_comment>;[^\r\n]*)"
    r"|(?P<lparen>\()"
    r"|(?P<rparen>\))"
    r"|(?P<result>1/2-1/2|1-0|0-1|\*)"
    r"|(?P<movenum>\d+\s*(?:\.{1,3}|．))"
    r"|(?P<nag>\$\d+|[!?]{1,2})"
    r"|(?P<move>[车車俥伡马馬傌相象仕士帅帥将將炮砲包兵卒前中后後一二三四五]"
    r"[一二三四五六七八九1-9１-９车車俥伡马馬傌相象仕士帅帥将將炮砲包兵卒]"
    r"[进進退平]"
    r"[一二三四五六七八九1-9１-９])"
)


class XiangqiBoard:
    """Lightweight 10x9 Xiangqi board for move validation and notation resolution."""

    def __init__(self, grid: List[List[Optional[str]]], side_to_move: str = "r") -> None:
        # Row 0 is Black's back rank (top); row 9 is Red's back rank (bottom).
        # Col 0 is left (Red file 9 / Black file 1); col 8 is right (Red file 1 / Black file 9).
        self.grid = grid
        self.side_to_move = side_to_move

    @classmethod
    def from_fen(cls, fen: str = INITIAL_FEN) -> "XiangqiBoard":
        parts = fen.strip().split()
        rows_str = parts[0].split("/")
        if len(rows_str) != 10:
            raise ValueError(f"Invalid Xiangqi FEN (expected 10 ranks): {fen}")

        grid: List[List[Optional[str]]] = []
        for rank_str in rows_str:
            row: List[Optional[str]] = []
            for ch in rank_str:
                if ch.isdigit():
                    row.extend([None] * int(ch))
                else:
                    row.append(FEN_ALIASES.get(ch, ch))
            if len(row) != 9:
                raise ValueError(f"Invalid FEN rank length ({len(row)}): {rank_str}")
            grid.append(row)

        side = "r"
        if len(parts) >= 2 and parts[1].lower() == "b":
            side = "b"
        return cls(grid, side)

    def to_fen(self) -> str:
        ranks: List[str] = []
        for row in self.grid:
            empty = 0
            out: List[str] = []
            for cell in row:
                if cell is None:
                    empty += 1
                else:
                    if empty:
                        out.append(str(empty))
                        empty = 0
                    out.append(cell)
            if empty:
                out.append(str(empty))
            ranks.append("".join(out))
        return f"{'/'.join(ranks)} {self.side_to_move}"

    def clone(self) -> "XiangqiBoard":
        return XiangqiBoard([row[:] for row in self.grid], self.side_to_move)

    def apply_move(self, sr: int, sc: int, er: int, ec: int) -> "XiangqiBoard":
        nxt = self.clone()
        nxt.grid[er][ec] = nxt.grid[sr][sc]
        nxt.grid[sr][sc] = None
        nxt.side_to_move = "b" if self.side_to_move == "r" else "r"
        return nxt

    @staticmethod
    def piece_side(piece: str) -> str:
        return "r" if piece.isupper() else "b"

    @staticmethod
    def file_to_col(side: str, file_num: int) -> int:
        # Red counts files 1..9 from right to left; Black counts 1..9 from left to right.
        return 9 - file_num if side == "r" else file_num - 1

    @staticmethod
    def col_to_file(side: str, col: int) -> int:
        return 9 - col if side == "r" else col + 1

    def count_between(self, sr: int, sc: int, er: int, ec: int) -> int:
        count = 0
        if sr == er:
            step = 1 if ec > sc else -1
            for c in range(sc + step, ec, step):
                if self.grid[sr][c] is not None:
                    count += 1
        elif sc == ec:
            step = 1 if er > sr else -1
            for r in range(sr + step, er, step):
                if self.grid[r][sc] is not None:
                    count += 1
        return count

    def is_pseudo_legal(
            self, side: str, piece_type: str, sr: int, sc: int, er: int, ec: int
    ) -> bool:
        if not (0 <= er <= 9 and 0 <= ec <= 8):
            return False
        if sr == er and sc == ec:
            return False

        target = self.grid[er][ec]
        if target is not None and self.piece_side(target) == side:
            return False

        dr = er - sr
        dc = ec - sc

        if piece_type == "r":
            if sr != er and sc != ec:
                return False
            return self.count_between(sr, sc, er, ec) == 0

        if piece_type == "c":
            if sr != er and sc != ec:
                return False
            between = self.count_between(sr, sc, er, ec)
            return between == 0 if target is None else between == 1

        if piece_type == "n":
            if (abs(dr), abs(dc)) == (2, 1):
                leg_r, leg_c = sr + (1 if dr > 0 else -1), sc
            elif (abs(dr), abs(dc)) == (1, 2):
                leg_r, leg_c = sr, sc + (1 if dc > 0 else -1)
            else:
                return False
            return self.grid[leg_r][leg_c] is None

        if piece_type == "b":
            if abs(dr) != 2 or abs(dc) != 2:
                return False
            if side == "r" and er < 5:
                return False
            if side == "b" and er > 4:
                return False
            eye_r, eye_c = (sr + er) // 2, (sc + ec) // 2
            return self.grid[eye_r][eye_c] is None

        if piece_type == "a":
            if abs(dr) != 1 or abs(dc) != 1:
                return False
            if not (3 <= ec <= 5):
                return False
            return (7 <= er <= 9) if side == "r" else (0 <= er <= 2)

        if piece_type == "k":
            if abs(dr) + abs(dc) != 1:
                return False
            if not (3 <= ec <= 5):
                return False
            return (7 <= er <= 9) if side == "r" else (0 <= er <= 2)

        if piece_type == "p":
            if side == "r":
                if dr == -1 and dc == 0:
                    return True
                return sr <= 4 and dr == 0 and abs(dc) == 1
            else:
                if dr == 1 and dc == 0:
                    return True
                return sr >= 5 and dr == 0 and abs(dc) == 1

        return False

    def is_kings_facing(self) -> bool:
        red_k = black_k = None
        for r in range(10):
            for c in range(3, 6):
                p = self.grid[r][c]
                if p == "K":
                    red_k = (r, c)
                elif p == "k":
                    black_k = (r, c)
        if red_k and black_k and red_k[1] == black_k[1]:
            return self.count_between(black_k[0], black_k[1], red_k[0], red_k[1]) == 0
        return False

    def resolve_chinese_move(
            self, token: str, side: str
    ) -> Tuple[int, int, int, int, str, str]:
        """
        Resolve a 4-character Chinese move token for the given side ('r' or 'b').
        Returns (sr, sc, er, ec, piece_type, sgk_notation).
        """
        if len(token) != 4:
            raise ValueError(f"Expected 4-char Chinese move token, got: {token!r}")

        ch0, ch1, action, ch3 = token[0], token[1], token[2], token[3]
        if ch3 not in ALL_DIGITS:
            raise ValueError(f"Invalid target digit in move {token!r}")
        target_num = ALL_DIGITS[ch3]

        target_piece = lambda pt: pt.upper() if side == "r" else pt.lower()
        candidates: List[Tuple[int, int]] = []
        prefix_kind: Optional[str] = None
        src_file_display: Optional[int] = None

        # Case 1: Prefixed disambiguation (e.g. 前炮平7, 后马进七, 中兵进一, 二兵平五, 前七进一).
        if ch0 in PREFIX_MAP or (ch0 in ORDINAL_PAWN_PREFIX and ch1 in ("兵", "卒")):
            if ch1 in PIECE_CHAR_TO_TYPE:
                piece_type = PIECE_CHAR_TO_TYPE[ch1]
                expected_char = target_piece(piece_type)
                # Group pieces of this type by column.
                cols_with_multi: List[Tuple[int, List[int]]] = []
                for c in range(9):
                    rows = [r for r in range(10) if self.grid[r][c] == expected_char]
                    if len(rows) >= 2:
                        # Front is smaller row for Red, larger row for Black.
                        rows.sort(reverse=(side == "b"))
                        cols_with_multi.append((c, rows))

                if ch0 in PREFIX_MAP:
                    prefix_kind = PREFIX_MAP[ch0]
                    for c, rows in cols_with_multi:
                        if prefix_kind == "front":
                            candidates.append((rows[0], c))
                        elif prefix_kind == "back":
                            candidates.append((rows[-1], c))
                        elif prefix_kind == "mid" and len(rows) >= 3:
                            candidates.append((rows[len(rows) // 2], c))
                else:
                    # Ordinal pawn notation (一兵..五兵): order columns by file 1..9, then front-to-back.
                    idx = ORDINAL_PAWN_PREFIX[ch0]
                    cols_with_multi.sort(key=lambda item: self.col_to_file(side, item[0]))
                    flat_pawns = [(r, c) for c, rows in cols_with_multi for r in rows]
                    if idx < len(flat_pawns):
                        candidates.append(flat_pawns[idx])
                        prefix_kind = "front" if idx == 0 else "back"
            elif ch1 in ALL_DIGITS:
                # Shorthand stacked pawn notation like 前七进一 (implicit Pawn).
                piece_type = "p"
                expected_char = target_piece("p")
                sc = self.file_to_col(side, ALL_DIGITS[ch1])
                rows = [r for r in range(10) if self.grid[r][sc] == expected_char]
                rows.sort(reverse=(side == "b"))
                prefix_kind = PREFIX_MAP[ch0]
                if rows:
                    if prefix_kind == "front":
                        candidates.append((rows[0], sc))
                    elif prefix_kind == "back":
                        candidates.append((rows[-1], sc))
                    elif prefix_kind == "mid" and len(rows) >= 3:
                        candidates.append((rows[len(rows) // 2], sc))
            else:
                raise ValueError(f"Unsupported prefixed move format: {token!r}")

        # Case 2: Standard [Piece][File][Action][Target] notation (e.g. 炮二平五, 车1进1).
        else:
            if ch0 not in PIECE_CHAR_TO_TYPE or ch1 not in ALL_DIGITS:
                raise ValueError(f"Unrecognized move token: {token!r}")
            piece_type = PIECE_CHAR_TO_TYPE[ch0]
            expected_char = target_piece(piece_type)
            src_file_display = ALL_DIGITS[ch1]
            sc = self.file_to_col(side, src_file_display)
            for r in range(10):
                if self.grid[r][sc] == expected_char:
                    candidates.append((r, sc))

        # Compute destination coordinates and filter by piece movement rules.
        dir_sign = -1 if side == "r" else 1
        valid_moves: List[Tuple[int, int, int, int]] = []

        for sr, sc in candidates:
            if action == "平":
                er = sr
                ec = self.file_to_col(side, target_num)
            else:
                step_sign = dir_sign if action in ("进", "進") else -dir_sign
                if piece_type in ("r", "c", "p", "k"):
                    er = sr + step_sign * target_num
                    ec = sc
                elif piece_type == "n":
                    ec = self.file_to_col(side, target_num)
                    dc = abs(ec - sc)
                    if dc == 1:
                        er = sr + step_sign * 2
                    elif dc == 2:
                        er = sr + step_sign * 1
                    else:
                        continue
                elif piece_type == "b":
                    ec = self.file_to_col(side, target_num)
                    if abs(ec - sc) != 2:
                        continue
                    er = sr + step_sign * 2
                elif piece_type == "a":
                    ec = self.file_to_col(side, target_num)
                    if abs(ec - sc) != 1:
                        continue
                    er = sr + step_sign * 1
                else:
                    continue

            if self.is_pseudo_legal(side, piece_type, sr, sc, er, ec):
                valid_moves.append((sr, sc, er, ec))

        if len(valid_moves) > 1:
            # Disambiguate rare edge cases by eliminating moves that expose facing kings.
            filtered = [
                m for m in valid_moves if not self.apply_move(*m).is_kings_facing()
            ]
            if filtered:
                valid_moves = filtered

        if not valid_moves:
            raise ValueError(
                f"Move {token!r} (side={side}) resolves to 0 legal pieces on FEN: {self.to_fen()}"
            )

        sr, sc, er, ec = valid_moves[0]
        sgk_piece = SGK_PIECE_MAP[piece_type]
        sgk_action = SGK_ACTION_MAP[action]
        if prefix_kind is not None:
            sgk = f"{sgk_piece}{SGK_PREFIX_MAP[prefix_kind]}{sgk_action}{target_num}"
        else:
            file_no = src_file_display if src_file_display is not None else self.col_to_file(side, sc)
            sgk = f"{sgk_piece}{file_no}{sgk_action}{target_num}"

        return sr, sc, er, ec, piece_type, sgk


def coords_to_ucci(sr: int, sc: int, er: int, ec: int) -> str:
    """Convert internal (row, col) coordinates to UCCI/ICCS notation (e.g. h2e2)."""
    files = "abcdefghi"
    return f"{files[sc]}{9 - sr}{files[ec]}{9 - er}"


def coords_to_dhtmlxq(sr: int, sc: int, er: int, ec: int) -> str:
    """Convert internal (row, col) coordinates to DhtmlXQ 4-digit format (x1y1x2y2)."""
    return f"{sc}{sr}{ec}{er}"


def detect_explicit_side(token: str) -> Optional[str]:
    """
    Infer side directly from Chinese notation characters.
    Red uses Chinese digits (一..九) and Red-specific pieces (兵/相/仕/帅);
    Black uses Arabic digits (1..9 / １..９) and Black-specific pieces (卒/象/士/将).
    """
    ch0, ch1, ch3 = token[0], token[1], token[3]
    if ch0 in RED_ONLY_PIECES or ch1 in RED_ONLY_PIECES:
        return "r"
    if ch0 in BLACK_ONLY_PIECES or ch1 in BLACK_ONLY_PIECES:
        return "b"
    if ch3 in RED_DIGITS:
        return "r"
    if ch3 in BLACK_DIGITS:
        return "b"
    return None


@dataclass
class MoveNode:
    """Single node in the Xiangqi move tree (root has move=None)."""

    ply: int
    move_num: int
    side: Optional[str]  # Side that played this move ('r' or 'b'), None for root
    chinese: Optional[str] = None
    sgk: Optional[str] = None
    ucci: Optional[str] = None
    dhtmlxq: Optional[str] = None
    from_pos: Optional[tuple] = None
    to_pos: Optional[tuple] = None
    comment: str = ""
    nags: List[str] = field(default_factory=list)
    children: List["MoveNode"] = field(default_factory=list)
    parent: Optional["MoveNode"] = field(default=None, repr=False)
    board: Optional[XiangqiBoard] = field(default=None, repr=False)

    def find_child_by_ucci(self, ucci: str) -> Optional["MoveNode"]:
        for child in self.children:
            if child.ucci == ucci:
                return child
        return None

    def count_nodes(self) -> int:
        return (1 if self.chinese else 0) + sum(c.count_nodes() for c in self.children)

    def count_variations(self) -> int:
        # Count extra branch points (each sibling beyond the main line counts as 1 variation).
        extra = max(0, len(self.children) - 1)
        return extra + sum(c.count_variations() for c in self.children)

    def to_dict(self) -> Dict[str, Any]:
        data: Dict[str, Any] = {
            "ply": self.ply,
            "move_num": self.move_num,
            "side": self.side,
            "chinese": self.chinese,
            "sgk": self.sgk,
            "ucci": self.ucci,
            "dhtmlxq": self.dhtmlxq,
        }
        if self.comment:
            data["comment"] = self.comment
        if self.nags:
            data["nags"] = self.nags
        if self.children:
            data["children"] = [c.to_dict() for c in self.children]
        return data


@dataclass
class ParsedGame:
    headers: Dict[str, str]
    initial_fen: str
    result: str
    root: MoveNode

    def to_dict(self) -> Dict[str, Any]:
        return {
            "headers": self.headers,
            "initial_fen": self.initial_fen,
            "result": self.result,
            "total_moves": self.root.count_nodes(),
            "total_variations": self.root.count_variations(),
            "tree": self.root.to_dict(),
        }

    def to_flat_dict(self) -> Dict[str, Any]:
        nodes: List[Dict[str, Any]] = []
        pending: List[tuple[MoveNode, Optional[int]]] = [(self.root, None)]
        while pending:
            node, parent_id = pending.pop()
            node_id = len(nodes)
            nodes.append({
                "id": node_id,
                "parent_id": parent_id,
                "ply": node.ply,
                "move_num": node.move_num,
                "side": node.side,
                "chinese": node.chinese,
                "sgk": node.sgk,
                "ucci": node.ucci,
                "dhtmlxq": node.dhtmlxq,
                "comment": node.comment or None,
                "nags": list(node.nags),
            })
            pending.extend((child, node_id) for child in reversed(node.children))
        return {
            "headers": dict(self.headers),
            "initial_fen": self.initial_fen,
            "result": self.result,
            "total_moves": self.root.count_nodes(),
            "total_variations": self.root.count_variations(),
            "nodes": nodes,
        }


def decode_pgn_bytes(raw: bytes) -> str:
    """Decode PGN bytes using UTF-8 (with BOM) first, then fallback to GB18030 for CCBridge files."""
    for encoding in ("utf-8-sig", "gb18030", "gbk"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def parse_pgn_text(text: str) -> List[ParsedGame]:
    """
    Parse one or more Xiangqi games from PGN text.
    Correctly handles CCBridge nested sibling parentheses:
        5. 兵七进一 马７进６ ( 5. 象３进５ ( 5. 车1进1 ... ) ... ) ...
    """
    games: List[ParsedGame] = []

    headers: Dict[str, str] = {}
    root: Optional[MoveNode] = None
    current: Optional[MoveNode] = None
    stack: List[MoveNode] = []
    seen_moves_or_result = False
    result_str = "*"
    pending_move_num: Optional[int] = None
    at_variation_start = False

    def ensure_root() -> MoveNode:
        nonlocal root, current
        if root is None:
            fen = headers.get("FEN", INITIAL_FEN)
            board = XiangqiBoard.from_fen(fen)
            root = MoveNode(ply=0, move_num=0, side=None, board=board)
            current = root
        return root

    def finalize_game() -> None:
        nonlocal headers, root, current, stack, seen_moves_or_result
        nonlocal result_str, pending_move_num, at_variation_start
        if root is not None or headers:
            r = ensure_root()
            games.append(
                ParsedGame(
                    headers=dict(headers),
                    initial_fen=headers.get("FEN", INITIAL_FEN),
                    result=headers.get("Result", result_str),
                    root=r,
                )
            )
        headers = {}
        root = None
        current = None
        stack = []
        seen_moves_or_result = False
        result_str = "*"
        pending_move_num = None
        at_variation_start = False

    for match in TOKEN_PATTERN.finditer(text):
        kind = match.lastgroup

        if kind == "header":
            # A new header block after moves/result signals the start of the next game.
            if seen_moves_or_result:
                finalize_game()
            hkey = match.group("hkey")
            hval = match.group("hval").replace('\\"', '"').strip()
            headers[hkey] = hval
            continue

        if kind == "brace_comment":
            ensure_root()
            assert current is not None
            comment_text = match.group("brace_comment")[1:-1].strip()
            if comment_text:
                current.comment = (
                    f"{current.comment}\n{comment_text}" if current.comment else comment_text
                )
            continue

        if kind == "line_comment":
            ensure_root()
            assert current is not None
            comment_text = match.group("line_comment")[1:].strip()
            if comment_text:
                current.comment = (
                    f"{current.comment}\n{comment_text}" if current.comment else comment_text
                )
            continue

        if kind == "nag":
            ensure_root()
            assert current is not None
            current.nags.append(match.group("nag"))
            continue

        if kind == "movenum":
            num_str = re.match(r"\d+", match.group("movenum"))
            if num_str:
                pending_move_num = int(num_str.group(0))
            continue

        if kind == "lparen":
            ensure_root()
            assert current is not None
            stack.append(current)
            at_variation_start = True
            pending_move_num = None
            continue

        if kind == "rparen":
            if stack:
                current = stack.pop()
            at_variation_start = False
            pending_move_num = None
            continue

        if kind == "result":
            result_str = match.group("result")
            seen_moves_or_result = True
            continue

        if kind == "move":
            ensure_root()
            assert current is not None and current.board is not None
            token = match.group("move")
            seen_moves_or_result = True

            explicit_side = detect_explicit_side(token)

            # At the start of a variation '(', verify we are at the exact parent ply/side.
            if at_variation_start:
                # If a variation branches off Red's move after Black already replied,
                # unwind one extra ply so side_to_move matches the explicit move color.
                while (
                        explicit_side is not None
                        and current.board.side_to_move != explicit_side
                        and current.parent is not None
                ):
                    current = current.parent

                # If an explicit move number targets an even earlier ply, unwind to match it.
                if pending_move_num is not None and explicit_side is not None:
                    while current.parent is not None:
                        if explicit_side == "r" and current.move_num >= pending_move_num:
                            current = current.parent
                        elif explicit_side == "b" and current.move_num > pending_move_num:
                            current = current.parent
                        else:
                            break
                        while (
                                current.board.side_to_move != explicit_side
                                and current.parent is not None
                        ):
                            current = current.parent

                at_variation_start = False

            side = current.board.side_to_move
            sr, sc, er, ec, _piece_type, sgk = current.board.resolve_chinese_move(token, side)
            ucci = coords_to_ucci(sr, sc, er, ec)
            dhtmlxq = coords_to_dhtmlxq(sr, sc, er, ec)

            # Avoid duplicating identical sibling variations.
            existing = current.find_child_by_ucci(ucci)
            if existing is not None:
                current = existing
                pending_move_num = None
                continue

            next_board = current.board.apply_move(sr, sc, er, ec)
            next_ply = current.ply + 1
            if pending_move_num is not None:
                move_num = pending_move_num
            else:
                move_num = current.move_num + (1 if side == "r" or current.move_num == 0 else 0)

            node = MoveNode(
                ply=next_ply,
                move_num=move_num,
                side=side,
                chinese=token,
                sgk=sgk,
                ucci=ucci,
                dhtmlxq=dhtmlxq,
                from_pos=(sr, sc),
                to_pos=(er, ec),
                parent=current,
                board=next_board,
            )
            current.children.append(node)
            current = node
            pending_move_num = None

    if root is not None or headers:
        finalize_game()

    return games


def parse_pgn_file(path: str | Path) -> List[ParsedGame]:
    raw = Path(path).read_bytes()
    text = decode_pgn_bytes(raw)
    return parse_pgn_text(text)
