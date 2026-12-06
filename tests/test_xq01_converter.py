import unittest

from backend.importers.xq01_converter import STANDARD_BINIT, _game_record, flip_movelist, initial_binit


class Xq01ConverterTests(unittest.TestCase):
    def test_decodes_90_square_cinit_board(self):
        cinit = (
            "rnbakabnr" + "*********" + "*c*****c*" + "p*p*p*p*p"
            + "******************" + "P*P*P*P*P" + "*C*****C*"
            + "*********" + "RNBAKABNR"
        )

        self.assertEqual(len(cinit), 90)
        self.assertEqual(initial_binit(cinit), STANDARD_BINIT)

    def test_rejects_malformed_coordinate_contents_without_stripping_characters(self):
        with self.assertRaisesRegex(ValueError, "4-digit moves"):
            flip_movelist("23241727.969")
        with self.assertRaisesRegex(ValueError, "move out of range"):
            flip_movelist("1495")

    def test_rejects_unknown_cinit_formats(self):
        with self.assertRaisesRegex(ValueError, "90-square board"):
            initial_binit("invalid")

    def test_game_record_rejects_a_move_from_an_empty_square(self):
        row = {
            "source_id": 123,
            "game_json": {"Contents": "4848", "title": "Invalid move"},
            "analysis_json": None,
        }

        with self.assertRaisesRegex(ValueError, "invalid 01xq move at ply 1"):
            _game_record(row)


if __name__ == "__main__":
    unittest.main()
