import unittest
from unittest.mock import Mock, patch

from backend.crawlers import xq01_crawler
from backend.crawlers.xq01_crawler import Xq01Crawler, is_short_draw


def game(source_id: int, result: int, ply_count: int) -> dict[str, object]:
    return {
        "nId": source_id,
        "nResult": result,
        "title": "",
        "Contents": "0000" * ply_count,
        "RName": "Red",
        "BName": "Black",
        "cCommId": "",
    }


class ShortDrawCrawlerTests(unittest.TestCase):
    def test_short_draw_is_detected_below_threshold_only(self):
        self.assertTrue(is_short_draw(game(1, 1, 39), 40))
        self.assertFalse(is_short_draw(game(2, 1, 40), 40))
        self.assertFalse(is_short_draw(game(3, 1, 39), 0))

    def make_crawler(self, source_game):
        crawler = Xq01Crawler(Mock(), 0, 0, False, min_draw_ply=40)
        crawler.is_ignored = Mock(return_value=False)
        crawler.already_stored = Mock(return_value=False)
        crawler.fetch_game = Mock(return_value=source_game)
        crawler.fetch_analysis = Mock(return_value=None)
        crawler.store = Mock()
        return crawler

    def test_ingest_skips_short_draw_before_analysis_or_storage(self):
        crawler = self.make_crawler(game(10, 1, 39))

        outcome = crawler.ingest(10)

        self.assertEqual(outcome, "short_draw")
        self.assertEqual(crawler.skipped_short_draws, 1)
        crawler.fetch_analysis.assert_not_called()
        crawler.store.assert_not_called()

    def test_ingest_keeps_short_decisive_game(self):
        crawler = self.make_crawler(game(11, 2, 12))

        outcome = crawler.ingest(11)

        self.assertEqual(outcome, "saved")
        self.assertEqual(crawler.skipped_short_draws, 0)
        crawler.store.assert_called_once()

    def test_ingest_keeps_draw_at_or_above_threshold(self):
        crawler = self.make_crawler(game(12, 1, 40))

        outcome = crawler.ingest(12)

        self.assertEqual(outcome, "saved")
        self.assertEqual(crawler.skipped_short_draws, 0)
        crawler.store.assert_called_once()

    @patch("backend.crawlers.xq01_crawler.print_acceptance")
    @patch("backend.crawlers.xq01_crawler.run_sync_new")
    @patch("backend.crawlers.xq01_crawler.Xq01Crawler")
    @patch("backend.crawlers.xq01_crawler.apply_schema")
    @patch("backend.crawlers.xq01_crawler.get_engine")
    @patch("backend.crawlers.xq01_crawler.signal.signal")
    def test_cli_passes_min_draw_ply_to_crawler(
        self, _signal, get_engine, _apply_schema, crawler_class, _run_sync, _acceptance
    ):
        crawler_class.return_value.stop = False

        result = xq01_crawler.main(["--mode", "sync-new", "--min-draw-ply", "40"])

        self.assertEqual(result, 0)
        self.assertEqual(crawler_class.call_args.kwargs["min_draw_ply"], 40)


if __name__ == "__main__":
    unittest.main()
