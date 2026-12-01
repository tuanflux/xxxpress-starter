import unittest

from backend.api.admin_editor import (
    STANDARD_BINIT,
    _board_to_fen,
    _fen_to_board,
    dhtmlxq_to_tree,
    tree_to_dhtmlxq,
)
from backend.importers.dhtmlxq_pgn_exporter import export_game_pgn
from backend.importers.ccbridge_pgn_parser import parse_pgn_text
from backend.importers.pgn_book_importer import parse_pgn


def move(node_id, coord, children=None, comment="", nag=""):
    return {
        "id": node_id,
        "parent_id": None,
        "ply": 1,
        "move_uci": coord,
        "move_coord": coord,
        "move_notation": "",
        "comment": comment,
        "nag": nag,
        "eval_badge": nag,
        "children": children or [],
    }


class AdminEditorTreeTests(unittest.TestCase):
    def make_tree(self):
        red_reply = move("red-reply", "1727", comment="Bình chú chính", nag="!")
        black_reply = move("black-reply", "1022", comment="Nước tiếp theo")
        black_alt = move("black-alt", "7072", comment="Biến đen", nag="?")
        red_reply["children"] = [black_reply, black_alt]
        red_alt = move("red-alt", "7776", comment="Biến đỏ")
        return {
            "id": "root",
            "comment": "Thế trận mở đầu",
            "children": [red_reply, red_alt],
        }

    def test_variations_comments_and_evaluation_round_trip(self):
        tree = self.make_tree()
        data, mainline, variation_count = tree_to_dhtmlxq(tree, STANDARD_BINIT)

        self.assertEqual(mainline, "17271022")
        self.assertEqual(variation_count, 2)
        self.assertEqual(data["DhtmlXQ_comment0"], "Thế trận mở đầu")
        self.assertEqual(data["DhtmlXQ_comment1"], "Bình chú chính")
        self.assertIn("DhtmlXQ_move_0_0_", " ".join(data))

        restored = dhtmlxq_to_tree({**data, "DhtmlXQ_movelist": mainline})
        restored_data, restored_mainline, restored_variations = tree_to_dhtmlxq(restored, STANDARD_BINIT)

        self.assertEqual(restored_mainline, mainline)
        self.assertEqual(restored_variations, variation_count)
        self.assertEqual(
            {key: value for key, value in data.items() if key.startswith("DhtmlXQ_")},
            {key: value for key, value in restored_data.items() if key.startswith("DhtmlXQ_")},
        )
        self.assertEqual(restored["children"][0]["comment"], "Bình chú chính")
        self.assertEqual(restored["children"][0]["nag"], "")
        self.assertEqual(restored["children"][0]["children"][1]["comment"], "Biến đen")

    def test_exported_pgn_keeps_root_variation_and_comments(self):
        parsed_game = parse_pgn(
            """[Title "Editor variation test"]
[FEN "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"]

{Opening note} 1. 炮二平五 {Main note} (1. 炮八平五 {Alternate note} 馬８進７)
炮８平５ 2. 馬二進三 *
""",
            "editor.pgn",
        )[0]
        data = parsed_game.moves_data
        data["DhtmlXQ_comment0"] = "Opening note"
        exported = export_game_pgn(data, "Editor variation test")
        parsed = parse_pgn_text(exported)

        self.assertEqual(len(parsed), 1)
        self.assertEqual(parsed[0].root.count_variations(), parsed_game.variation_count)
        self.assertIn("{Opening note}", exported)
        self.assertIn("{Main note}", exported)
        self.assertIn("{Alternate note}", exported)

    def test_invalid_coordinate_is_rejected(self):
        with self.assertRaises(ValueError):
            tree_to_dhtmlxq({"id": "root", "children": [move("bad", "9999")]}, STANDARD_BINIT)

    def test_fen_round_trip_preserves_standard_xiangqi_position_and_turn(self):
        fen = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR b - - 0 1"
        board, normalized = _fen_to_board(fen)

        self.assertEqual(normalized.split()[1], "b")
        self.assertEqual(_board_to_fen(board, "b"), fen)


if __name__ == "__main__":
    unittest.main()
