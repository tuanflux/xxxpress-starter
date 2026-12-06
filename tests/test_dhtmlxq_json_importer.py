import unittest

from backend.importers.dhtmlxq_json_importer import validate_dhtmlxq_game


STANDARD_BINIT = "8979695949392919097717866646260600102030405060708012720323436383"


class DhtmlxqJsonImporterTests(unittest.TestCase):
    def test_accepts_legal_mainline_and_well_formed_variation(self):
        validate_dhtmlxq_game({
            "DhtmlXQ_binit": STANDARD_BINIT,
            "DhtmlXQ_movelist": "77477062",
            "DhtmlXQ_move_0_1_1": "0605",
        })

    def test_rejects_illegal_mainline(self):
        with self.assertRaisesRegex(ValueError, "invalid mainline at ply 1"):
            validate_dhtmlxq_game({
                "DhtmlXQ_binit": STANDARD_BINIT,
                "DhtmlXQ_movelist": "4030",
            })

    def test_rejects_malformed_or_out_of_board_variation(self):
        for moves in ("403", "9947"):
            with self.subTest(moves=moves), self.assertRaises(ValueError):
                validate_dhtmlxq_game({
                    "DhtmlXQ_binit": STANDARD_BINIT,
                    "DhtmlXQ_movelist": "77477062",
                    "DhtmlXQ_move_0_1_1": moves,
                })


if __name__ == "__main__":
    unittest.main()
