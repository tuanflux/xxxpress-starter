import unittest
from unittest.mock import patch

from sqlalchemy import create_engine, text

from backend.importers.game_hygiene import (
    is_ignored_source,
    quarantine_invalid_01xq_games,
    scan_move_data,
)
from backend.crawlers.xq01_crawler import GameSearchParser, Xq01Crawler

STANDARD_BINIT = "8979695949392919097717866646260600102030405060708012720323436383"


class GameHygieneTests(unittest.TestCase):
    def test_empty_and_short_games_are_flagged(self):
        self.assertIn("empty_or_short", {item["code"] for item in scan_move_data(STANDARD_BINIT, "")})
        issues = scan_move_data(STANDARD_BINIT, "7747")
        self.assertIn("empty_or_short", {item["code"] for item in issues})
        self.assertNotIn("invalid_moves", {item["code"] for item in issues})

    def test_invalid_coordinate_move_is_reported_at_first_ply(self):
        issues = scan_move_data(STANDARD_BINIT, "9947" + "7747")
        invalid = next(item for item in issues if item["code"] == "invalid_moves")
        self.assertEqual(invalid["ply"], 1)

    def test_quarantine_dry_run_and_apply_preserve_invalid_game_data(self):
        engine = create_engine("sqlite://")
        with engine.begin() as conn:
            conn.execute(text("""CREATE TABLE games (
                id INTEGER PRIMARY KEY, source_type TEXT, deleted_at TEXT, initial_fen TEXT,
                mainline_moves TEXT, is_published BOOLEAN, hygiene_status TEXT, hygiene_issues TEXT
            )"""))
            conn.execute(text("""INSERT INTO games
                (id,source_type,initial_fen,mainline_moves,is_published,hygiene_status,hygiene_issues)
                VALUES (1,'01xq',:binit,'4141',TRUE,'unchecked','[]')"""), {"binit": STANDARD_BINIT})

        dry_run = quarantine_invalid_01xq_games(engine)
        self.assertEqual(dry_run["invalid"], 1)
        self.assertEqual(dry_run["would_unpublish"], 1)
        self.assertFalse(dry_run["applied"])

        applied = quarantine_invalid_01xq_games(engine, apply=True)
        self.assertEqual(applied["unpublished"], 1)
        with engine.connect() as conn:
            row = conn.execute(text("SELECT * FROM games WHERE id=1")).mappings().one()
        self.assertFalse(row["is_published"])
        self.assertEqual(row["hygiene_status"], "error")
        self.assertEqual(row["mainline_moves"], "4141")

    def test_crawler_blacklist_lookup_uses_source_game_id(self):
        engine = create_engine("sqlite://")
        with engine.begin() as conn:
            conn.execute(text("CREATE TABLE ignored_01xq_games (source_game_id INTEGER PRIMARY KEY)"))
            conn.execute(text("INSERT INTO ignored_01xq_games(source_game_id) VALUES (812345)"))
            self.assertTrue(is_ignored_source(conn, "812345"))
            self.assertFalse(is_ignored_source(conn, "812346"))

    def test_crawler_skips_blacklisted_id_before_fetching(self):
        engine = create_engine("sqlite://")
        with engine.begin() as conn:
            conn.execute(text("CREATE TABLE ignored_01xq_games (source_game_id INTEGER PRIMARY KEY)"))
            conn.execute(text("INSERT INTO ignored_01xq_games(source_game_id) VALUES (812345)"))
        crawler = Xq01Crawler(engine, 0, 0, force=True)
        with patch.object(crawler, "fetch_game", side_effect=AssertionError("blacklisted source must not be fetched")):
            self.assertEqual(crawler.ingest(812345), "ignored")
        self.assertEqual(crawler.scanned, 1)
        self.assertEqual(crawler.skipped_existing, 1)

    def test_search_parser_discards_non_numeric_game_ids(self):
        parser = GameSearchParser()
        parser.feed(
            '<a href="gview.asp?id=04411906712D26">Bad result</a>'
            '<a href="gview.asp?id=123456">Red vs Black</a>'
        )

        self.assertEqual([game["did"] for game in parser.games], ["123456"])
        self.assertEqual(parser.invalid_ids, ["04411906712D26"])

    def test_ingest_skips_non_numeric_id_without_aborting_crawl(self):
        engine = create_engine("sqlite://")
        with engine.begin() as conn:
            conn.execute(text("CREATE TABLE ignored_01xq_games (source_game_id INTEGER PRIMARY KEY)"))
        crawler = Xq01Crawler(engine, 0, 0, force=True)
        with patch.object(crawler, "fetch_game", side_effect=AssertionError("invalid id must not be fetched")):
            self.assertEqual(crawler.ingest("04411906712D26"), "missing")
        self.assertEqual(crawler.scanned, 0)
        self.assertEqual(crawler.skipped_missing, 1)


if __name__ == "__main__":
    unittest.main()
