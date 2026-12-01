import unittest
from pathlib import Path

from pydantic import TypeAdapter

from backend.importers.pgn_book_importer import decode_pgn, parse_pgn


FIXTURE = Path(__file__).resolve().parent / "1 PD tam binh BPM tam binh.pgn"


class CcbridgePgnImportTests(unittest.TestCase):
    def test_real_ccbridge_game_serializes_full_variation_tree(self):
        self.assertTrue(FIXTURE.is_file(), f"Missing PGN fixture: {FIXTURE}")
        games = parse_pgn(decode_pgn(FIXTURE.read_bytes()), FIXTURE.name)

        self.assertEqual(len(games), 1)
        game = games[0]
        self.assertEqual(len(game.moves_data["DhtmlXQ_binit"]), 64)
        self.assertEqual(game.moves_data["DhtmlXQ_movelist"][:8], "77477062")
        self.assertEqual(len(game.moves_data["DhtmlXQ_movelist"]) // 4, game.move_count)
        self.assertEqual(game.move_count, 35)
        self.assertEqual(game.variation_count, 69)

        branches = {
            key: value
            for key, value in game.moves_data.items()
            if key.startswith("DhtmlXQ_move_")
        }
        self.assertEqual(len(branches), 69)
        self.assertIn("DhtmlXQ_move_0_10_1", branches)
        self.assertTrue(branches["DhtmlXQ_move_0_10_1"].startswith("0001"))
        for key, line in branches.items():
            self.assertTrue(line)
            self.assertEqual(len(line) % 4, 0, key)
            self.assertTrue(all(char in "0123456789" for char in line), key)

    def test_comments_and_nags_use_viewer_comment_keys(self):
        text = "1. 炮二平五! {Opening idea} 马８进７$1 *"
        game = parse_pgn(text, "annotations.pgn")[0]

        self.assertIn("DhtmlXQ_comment1", game.moves_data)
        self.assertIn("Opening idea", game.moves_data["DhtmlXQ_comment1"])
        self.assertIn("!", game.moves_data["DhtmlXQ_comment1"])
        self.assertEqual(game.moves_data["DhtmlXQ_comment2"], "$1")

        branch_game = parse_pgn(
            "1. 炮二平五 (1. 炮八平五 {Branch idea}!) 马８进７ *",
            "branch-annotations.pgn",
        )[0]
        branch_id = next(
            key.rsplit("_", 1)[1]
            for key in branch_game.moves_data
            if key.startswith("DhtmlXQ_move_")
        )
        self.assertEqual(
            branch_game.moves_data[f"DhtmlXQ_comment{branch_id}_1"],
            "Branch idea\n!",
        )

    def test_pipeline_log_is_json_serializable_for_api_response(self):
        games = parse_pgn(decode_pgn(FIXTURE.read_bytes()), FIXTURE.name)
        pipeline_log = games[0].pipeline_log
        converter_output = pipeline_log["step2_parser"]["converter_output"]

        self.assertIn("nodes", converter_output)
        self.assertNotIn("tree", converter_output)
        self.assertEqual(
            len(converter_output["nodes"]),
            converter_output["total_moves"] + 1,
        )
        TypeAdapter(dict).dump_python(
            {"games": [{"pipeline_log": pipeline_log}]},
            mode="json",
        )


if __name__ == "__main__":
    unittest.main()
