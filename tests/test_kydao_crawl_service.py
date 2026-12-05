import unittest
from unittest.mock import patch

from backend.services.kydao_crawl_service import run_kydao_crawl


class _PageClient:
    def __init__(self, pages):
        self.pages = pages
        self.requested_pages = []
        self.detail_requests = []

    def fetch_list_page(self, page):
        self.requested_pages.append(page)
        return self.pages.get(page, [])

    def fetch_player_page(self, player_name, page, profile_url=None):
        self.requested_pages.append((player_name, page, profile_url))
        return self.pages.get(page, []), profile_url or f"/ky-thu/{player_name}/505"

    def fetch_detail(self, listing):
        self.detail_requests.append(listing["source_ref"])
        raise AssertionError("Known or filtered listings must not fetch detail pages")


class KydaoCrawlServiceTests(unittest.TestCase):
    def test_filter_and_dedupe_happen_before_detail_fetch(self):
        client = _PageClient(
            {
                1: [
                    {"source_ref": "old-vn", "red_player_raw": "Nguyễn Thành Bảo", "black_player_raw": "Other"},
                    {"source_ref": "chinese", "red_player_raw": "Chinese", "black_player_raw": "Other"},
                ]
            }
        )

        with (
            patch("backend.services.kydao_crawl_service._target_keys", return_value=({505}, {"nguyenthanhbao"}, {})),
            patch("backend.services.kydao_crawl_service._player_rows", return_value=[{"id": 505, "name": "Nguyễn Thành Bảo"}]),
            patch("backend.services.kydao_crawl_service._existing_refs", return_value={"old-vn"}),
            patch("backend.services.kydao_crawl_service._save_checkpoint"),
            patch("backend.services.kydao_crawl_service.mark_failed_game_retried_ok"),
        ):
            stats = run_kydao_crawl(
                "sync-new",
                {"player_ids": [505], "filter_players": True, "max_pages": 1},
                engine=object(),
                client=client,
            )

        self.assertEqual(client.requested_pages, [1])
        self.assertEqual(client.detail_requests, [])
        self.assertEqual(stats["skipped_existing"], 1)
        self.assertEqual(stats["skipped_filter"], 1)

    def test_sync_new_stops_after_consecutive_known_matching_games(self):
        known_games = [
            {"source_ref": f"old-{index}", "red_player_raw": "Nguyễn Thành Bảo", "black_player_raw": "Other"}
            for index in range(2)
        ]
        client = _PageClient({1: known_games, 2: []})

        with (
            patch("backend.services.kydao_crawl_service._target_keys", return_value=({505}, {"nguyenthanhbao"}, {})),
            patch("backend.services.kydao_crawl_service._existing_refs", return_value={game["source_ref"] for game in known_games}),
            patch("backend.services.kydao_crawl_service._save_checkpoint"),
            patch("backend.services.kydao_crawl_service.mark_failed_game_retried_ok"),
        ):
            stats = run_kydao_crawl(
                "sync-new",
                {
                    "player_ids": [505],
                    "filter_players": True,
                    "max_pages": 5,
                    "consecutive_known": 2,
                },
                engine=object(),
                client=client,
            )

        self.assertEqual(client.requested_pages, [1])
        self.assertEqual(client.detail_requests, [])
        self.assertEqual(stats["skipped_existing"], 2)


if __name__ == "__main__":
    unittest.main()
