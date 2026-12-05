import unittest
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError

from backend.api.admin_kydao import (
    KydaoStartRequest,
    KydaoSyncNewRequest,
    kydao_players,
    start_kydao_crawl,
    start_kydao_sync_new,
)


class KydaoAdminApiTests(unittest.TestCase):
    def test_directory_mode_allows_unfiltered_crawl(self):
        payload = KydaoStartRequest(
            mode="directory",
            player_ids=[],
            player_names=[],
            max_players=5,
        )
        with patch("backend.api.admin_kydao.kydao_crawl_manager.start") as start:
            response = start_kydao_crawl(payload)

        self.assertEqual(response, {"ok": True, "mode": "directory"})
        options = start.call_args.args[1]
        self.assertEqual(options["max_players"], 5)

    def test_max_players_defaults_to_all_and_rejects_negative_values(self):
        self.assertEqual(KydaoStartRequest(mode="directory").max_players, 0)
        with self.assertRaises(ValidationError):
            KydaoStartRequest(mode="directory", max_players=-1)

    def test_players_endpoint_requests_status_for_selected_directory_tab(self):
        expected = [{"id": 117, "crawl_status": "in_progress", "crawl_games_processed": 2}]
        with patch("backend.api.admin_kydao.player_roster", return_value=expected) as roster:
            response = kydao_players(directory_filter="champions")

        roster.assert_called_once_with(directory_filter="champions")
        self.assertEqual(response["items"][0]["crawl_status"], "in_progress")

    def test_by_players_still_requires_a_selection(self):
        payload = KydaoStartRequest(
            mode="by-players",
            player_ids=[],
            player_names=[],
        )
        with patch("backend.api.admin_kydao.kydao_crawl_manager.start") as start:
            with self.assertRaises(HTTPException) as raised:
                start_kydao_crawl(payload)

        self.assertEqual(raised.exception.status_code, 422)
        start.assert_not_called()

    def test_sync_new_uses_unfiltered_latest_list_and_safe_defaults(self):
        payload = KydaoSyncNewRequest()
        with patch("backend.api.admin_kydao.kydao_crawl_manager.start") as start:
            response = start_kydao_sync_new(payload)

        self.assertEqual(response, {"ok": True, "mode": "sync-new"})
        start.assert_called_once_with("sync-new", {
            "max_pages": 8,
            "consecutive_known": 5,
            "min_delay": 1.0,
            "filter_players": False,
            "player_ids": [],
            "player_names": [],
        })


if __name__ == "__main__":
    unittest.main()
