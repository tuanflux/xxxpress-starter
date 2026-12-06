import unittest

from backend.main import _match_filters


class MatchRoundFilterTests(unittest.TestCase):
    def build_filters(self, round_name="", round_date=""):
        return _match_filters(
            "", "", "", event="abcdefgh", round_name=round_name, round_date=round_date
        )

    def test_vietnamese_round_prefix_matches_stored_chinese_round(self):
        where, params = self.build_filters("Vòng 5")

        self.assertIn("e.slug = :event_slug", where)
        self.assertIn("left(COALESCE(g.round_name", where)
        self.assertEqual(params["event_slug"], "abcdefgh")
        self.assertEqual(params["round_stored_prefix"], "5轮")
        self.assertEqual(params["round_display_prefix"], "Vòng 5")
        self.assertNotIn("round_date", params)

    def test_untranslated_round_prefix_is_matched_as_stored(self):
        _, params = self.build_filters("Bảng A")

        self.assertEqual(params["round_stored_prefix"], "Bảng A")
        self.assertEqual(params["round_display_prefix"], "Bảng A")

    def test_date_is_used_only_when_round_is_missing(self):
        where, params = self.build_filters(round_date="2026-11-28")

        self.assertIn("g.played_date_text = :round_date", where)
        self.assertEqual(params["round_date"], "2026-11-28")

    def test_round_filter_requires_a_public_event_slug(self):
        where, _ = _match_filters("", "", "", round_name="Vòng 5")

        self.assertIn("1 = 0", where)

    def test_public_match_queries_exclude_unpublished_and_deleted_games(self):
        where, _ = _match_filters("", "", "")

        self.assertIn("g.is_published IS TRUE", where)
        self.assertIn("g.deleted_at IS NULL", where)


if __name__ == "__main__":
    unittest.main()
