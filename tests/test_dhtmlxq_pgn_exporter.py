import unittest

from backend.importers.ccbridge_pgn_parser import parse_pgn_text
from backend.importers.dhtmlxq_pgn_exporter import export_game_pgn
from backend.importers.pgn_book_importer import parse_pgn


class DhtmlxqPgnExporterTests(unittest.TestCase):
    def test_round_trip_preserves_variations_and_comments(self):
        source = """[Title "Round trip study"]
[FEN "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"]

{Opening note} 1. 炮二平五 {Main note} (1. 炮八平五 {Alternate note} 馬８進７)
炮８平５ 2. 馬二進三 *
"""
        parsed = parse_pgn(source, "source.pgn")[0]
        parsed.moves_data["DhtmlXQ_comment0"] = "Opening note"
        exported = export_game_pgn(parsed.moves_data, parsed.title)
        reparsed = parse_pgn(exported, "exported.pgn")[0]
        tokens = parse_pgn_text(exported)

        self.assertIn("[Title \"Round trip study\"]", exported)
        self.assertEqual(len(tokens), 1)
        self.assertEqual(tokens[0].root.count_variations(), parsed.variation_count)
        self.assertEqual(reparsed.variation_count, parsed.variation_count)
        self.assertTrue(any(key.startswith("DhtmlXQ_move_") for key in reparsed.moves_data))
        self.assertIn("{Opening note}", exported)
        comments = [value for key, value in reparsed.moves_data.items() if key.startswith("DhtmlXQ_comment")]
        self.assertTrue(any("Main note" in value for value in comments))
        self.assertTrue(any("Alternate note" in value for value in comments))

    def test_comments_containing_closing_braces_are_exported_as_line_comments(self):
        parsed = parse_pgn("{A comment} 1. 炮二平五 *", "comment.pgn")[0]
        parsed.moves_data["DhtmlXQ_comment1"] = "brace } survives"
        exported = export_game_pgn(parsed.moves_data, "Comment test")
        self.assertIn("; brace } survives", exported)
        self.assertEqual(parse_pgn_text(exported)[0].root.count_nodes(), 1)


if __name__ == "__main__":
    unittest.main()
