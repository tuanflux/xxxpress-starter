import unittest
from unittest.mock import patch

from fastapi import HTTPException

from backend.api.admin_kydao import KydaoStartRequest, start_kydao_crawl


class KydaoAdminApiTests(unittest.TestCase):
    def test_directory_mode_allows_unfiltered_crawl(self):
        payload = KydaoStartRequest(
            mode="directory",
            player_ids=[],
            player_names=[],
        )
        with patch("backend.api.admin_kydao.kydao_crawl_manager.start") as start:
            response = start_kydao_crawl(payload)

        self.assertEqual(response, {"ok": True, "mode": "directory"})
        start.assert_called_once()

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


if __name__ == "__main__":
    unittest.main()
