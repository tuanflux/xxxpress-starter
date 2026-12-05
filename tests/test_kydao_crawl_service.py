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


class _ImportingPageClient(_PageClient):
    def __init__(self, pages, failing_refs=()):
        super().__init__(pages)
        self.failing_refs = set(failing_refs)

    def fetch_detail(self, listing):
        source_ref = listing["source_ref"]
        self.detail_requests.append(source_ref)
        if source_ref in self.failing_refs:
            raise ValueError("invalid game data")
        return {**listing, "red_player_raw": "Player A", "black_player_raw": "Player B"}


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
            patch("backend.services.kydao_crawl_service._save_sync_new_checkpoint"),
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
            patch("backend.services.kydao_crawl_service._save_sync_new_checkpoint"),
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

    def test_sync_new_scans_past_short_duplicate_runs_and_stops_at_threshold(self):
        pages = {
            1: [
                {"source_ref": "known-1"}, {"source_ref": "new-1"},
                {"source_ref": "known-2"}, {"source_ref": "new-2"},
                {"source_ref": "known-3"},
            ],
            2: [{"source_ref": f"known-{index}"} for index in range(4, 7)],
        }
        client = _ImportingPageClient(pages)
        known_refs = {f"known-{index}" for index in range(1, 7)}

        with (
            patch("backend.services.kydao_crawl_service._target_keys", return_value=(set(), set(), {})),
            patch("backend.services.kydao_crawl_service._existing_refs", side_effect=lambda _engine, refs: known_refs.intersection(refs)),
            patch("backend.services.kydao_crawl_service._save_sync_new_checkpoint"),
            patch("backend.services.kydao_crawl_service._save_checkpoint") as save_by_player_checkpoint,
            patch("backend.services.kydao_crawl_service.stage_raw_listing"),
            patch("backend.services.kydao_crawl_service.retry_fetch", side_effect=lambda fetch: (fetch(), 0)),
            patch("backend.services.kydao_crawl_service.resolve_player_id", return_value=None),
            patch("backend.services.kydao_crawl_service.normalized_game", return_value={"mainline_moves": ""}),
            patch("backend.services.kydao_crawl_service.stage_raw_game"),
            patch("backend.services.kydao_crawl_service.import_kydao_game", return_value={"imported": True, "game_id": 1}),
            patch("backend.services.kydao_crawl_service.mark_failed_game_retried_ok"),
        ):
            stats = run_kydao_crawl(
                "sync-new",
                {"filter_players": False, "max_pages": 5, "consecutive_known": 3},
                engine=object(),
                client=client,
            )

        self.assertEqual(client.requested_pages, [1, 2])
        self.assertEqual(client.detail_requests, ["new-1", "new-2"])
        self.assertEqual(stats["imported"], 2)
        self.assertEqual(stats["skipped_existing"], 5)
        save_by_player_checkpoint.assert_not_called()

    def test_sync_new_records_a_bad_game_and_continues_without_by_player_checkpoint(self):
        listings = [{"source_ref": "bad"}, {"source_ref": "good"}]
        client = _ImportingPageClient({1: listings}, failing_refs={"bad"})

        with (
            patch("backend.services.kydao_crawl_service._target_keys", return_value=(set(), set(), {})),
            patch("backend.services.kydao_crawl_service._existing_refs", return_value=set()),
            patch("backend.services.kydao_crawl_service._save_sync_new_checkpoint"),
            patch("backend.services.kydao_crawl_service._save_checkpoint") as save_by_player_checkpoint,
            patch("backend.services.kydao_crawl_service.stage_raw_listing"),
            patch("backend.services.kydao_crawl_service.retry_fetch", side_effect=lambda fetch: (fetch(), 0)),
            patch("backend.services.kydao_crawl_service.mark_raw_game_failed"),
            patch("backend.services.kydao_crawl_service.record_failed_game") as record_failed,
            patch("backend.services.kydao_crawl_service.resolve_player_id", return_value=None),
            patch("backend.services.kydao_crawl_service.normalized_game", return_value={"mainline_moves": ""}),
            patch("backend.services.kydao_crawl_service.stage_raw_game"),
            patch("backend.services.kydao_crawl_service.import_kydao_game", return_value={"imported": True, "game_id": 9}),
            patch("backend.services.kydao_crawl_service.mark_failed_game_retried_ok"),
        ):
            stats = run_kydao_crawl(
                "sync-new",
                {"filter_players": False, "max_pages": 1, "consecutive_known": 5},
                engine=object(),
                client=client,
            )

        self.assertEqual(client.detail_requests, ["bad", "good"])
        self.assertEqual(stats["failed"], 1)
        self.assertEqual(stats["imported"], 1)
        record_failed.assert_called_once()
        save_by_player_checkpoint.assert_not_called()


if __name__ == "__main__":
    unittest.main()
