import unittest

from backend.importers.pgn_book_importer import _board_from_binit, decode_pgn, parse_fen, parse_pgn, resolve_chinese_move


class PgnBookImporterTests(unittest.TestCase):
    def test_decodes_utf8_and_gb18030(self):
        value = "[Game \"紅方\"]\n"
        self.assertIn("紅方", decode_pgn(value.encode("utf-8-sig")))
        self.assertIn("紅方", decode_pgn(value.encode("gb18030")))

    def test_parses_full_width_moves_and_sibling_variations(self):
        pgn = '''[Game "開局測試"]
[Red "紅方"]
[Black "黑方"]
[Result "*"]

1. 炮二平五！ (1. 炮八平五) (1. 兵七進一) 炮８平５ (1... 炮２平５) (1... 馬８進７) 2. 馬二進三 {main note} *'''
        game = parse_pgn(pgn, "opening.pgn")[0]
        self.assertEqual(game.title, "opening")
        self.assertEqual(game.move_count, 3)
        self.assertEqual(game.variation_count, 4)
        self.assertEqual(game.moves_data["DhtmlXQ_movelist"], "774772427967")
        self.assertEqual(len([key for key in game.moves_data if key.startswith("DhtmlXQ_move_")]), 4)
        self.assertIn("main note", game.moves_data["DhtmlXQ_comment3"])

    def test_title_priority_ignores_default_game_header_and_suffixes_multi_game_files(self):
        pgn = '''[Game "Chinese Chess"]
[Event "Opening study"]

1. 炮二平五 *

[Game "Chinese Chess"]
[Event "?"]

1. 炮二平五 *'''
        games = parse_pgn(pgn, "study.pgn")
        self.assertEqual([game.title for game in games], ["Opening study #1", "study #2"])
        titled = parse_pgn('[Title "Preferred"]\n[Event "Fallback"]\n\n1. 炮二平五 *', "other.pgn")[0]
        self.assertEqual(titled.title, "Preferred")

    def test_nested_variations_attach_to_move_number_and_side(self):
        pgn = "1. 炮二平五 (1. 炮八平五 (1... 炮２平５)) 炮８平５ *"
        game = parse_pgn(pgn, "nested.pgn")[0]
        branch_keys = [key for key in game.moves_data if key.startswith("DhtmlXQ_move_")]
        self.assertEqual(game.variation_count, 1)
        self.assertIn("DhtmlXQ_move_0_1_1", branch_keys)
        self.assertEqual(game.moves_data["DhtmlXQ_move_0_1_1"], "17471242")

    def test_ccbridge_black_move_number_and_nested_sibling_variations(self):
        fen = "r8/9/9/9/9/9/9/9/9/R8 b - - 0 5"
        pgn = f'''[FEN "{fen}"]

5. 车1进1
(
  5. 车1进2
(
  5. 车１进３
))
'''
        game = parse_pgn(pgn, "ccbridge-black-branches.pgn")[0]
        branch_moves = {
            key: value
            for key, value in game.moves_data.items()
            if key.startswith("DhtmlXQ_move_")
        }
        self.assertEqual(game.mainline_moves, "0001")
        self.assertEqual(game.variation_count, 2)
        self.assertEqual(branch_moves["DhtmlXQ_move_0_1_1"], "0002")
        self.assertEqual(branch_moves["DhtmlXQ_move_0_1_2"], "0003")

    def test_fen_position_is_serialized_for_viewer(self):
        fen = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"
        self.assertEqual(parse_fen(fen), parse_fen(None))

    def test_front_cannon_without_source_file(self):
        binit = parse_fen("9/9/9/9/9/4C4/4C4/9/9/9 w - - 0 1")
        self.assertEqual(resolve_chinese_move("前炮平３", _board_from_binit(binit), "red"), "4565")

    def test_fen_black_to_move_uses_fullmove_and_side(self):
        fen = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR b - - 0 1"
        game = parse_pgn(f'[FEN "{fen}"]\n1... 炮８平５ 2. 炮二平五 *', "fen.pgn")[0]
        self.assertEqual(game.mainline_moves, "72427747")

    def test_rejects_unresolvable_moves(self):
        with self.assertRaisesRegex(ValueError, "resolves to"):
            parse_pgn("1. 車一平五 *", "invalid.pgn")


if __name__ == "__main__":
    unittest.main()
