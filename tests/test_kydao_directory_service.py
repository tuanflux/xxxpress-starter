import unittest
from unittest.mock import patch

from backend.services.kydao_directory_service import run_kydao_directory_crawl


class _DirectoryClient:
    def __init__(self):
        self.directory_pages = []
        self.profile_pages = []
        self.detail_requests = []

    def fetch_directory_page(self, directory_filter, page):
        self.directory_pages.append((directory_filter, page))
        if page == 1:
            return [{
                "kydao_player_id": "1013",
                "profile_url": "https://kydao.net/ky-vuong/Lại Lý Huynh/1013",
                "clean_name": "Lại Lý Huynh",
                "nickname": "Âu dương công tử",
                "games_expected": 2,
                "country": "Việt Nam",
            }]
        return []

    def fetch_player_game_page(self, profile_url, page):
        self.profile_pages.append((profile_url, page))
        return [
            {"source_ref": "known-game", "red_player_raw": "Lại Lý Huynh", "black_player_raw": "Other"},
            {"source_ref": "new-game", "red_player_raw": "Lại Lý Huynh", "black_player_raw": "Other"},
        ]

    def fetch_detail(self, listing):
        self.detail_requests.append(listing["source_ref"])
        return {
            **listing,
            "red_player_raw": "Lại Lý Huynh",
            "black_player_raw": "Other",
        }


class KydaoDirectoryServiceTests(unittest.TestCase):
    def test_selected_player_uses_directory_checkpoint_and_skips_known_detail(self):
        client = _DirectoryClient()
        player_index = {
            "lailyhuynh": {117: True},
            "other": {82: False},
        }
        with (
            patch("backend.services.kydao_directory_service._player_rows", return_value=[
                {"id": 117, "name": "Lại Lý Huynh", "country": "Việt Nam"},
            ]),
            patch("backend.services.kydao_directory_service._target_keys", return_value=(
                {117}, {"lailyhuynh"}, player_index,
            )),
            patch("backend.services.kydao_directory_service._load_state", return_value={
                "directory_page": 1,
                "directory_index": 0,
                "completed": False,
                "meta": {"target_signature": "old"},
            }),
            patch("backend.services.kydao_directory_service._all_player_checkpoints", return_value=[]),
            patch("backend.services.kydao_directory_service._unfinished_players", return_value=[]),
            patch("backend.services.kydao_directory_service._save_state"),
            patch("backend.services.kydao_directory_service.upsert_directory_player", return_value={
                "id": 117,
                "name": "Lại Lý Huynh",
                "nickname": "Âu dương công tử",
                "country": "Việt Nam",
                "aliases": [],
                "name_verified": True,
            }),
            patch("backend.services.kydao_directory_service._save_player_checkpoint"),
            patch("backend.services.kydao_directory_service._get_player_checkpoint", return_value={
                "status": "pending",
                "last_game_page": 0,
            }),
            patch("backend.services.kydao_directory_service._set_player_progress"),
            patch("backend.services.kydao_directory_service._existing_refs", return_value={"known-game"}),
            patch("backend.services.kydao_directory_service.mark_raw_game_duplicate") as mark_duplicate,
            patch("backend.services.kydao_directory_service.stage_raw_listing"),
            patch("backend.services.kydao_directory_service.stage_raw_game"),
            patch("backend.services.kydao_directory_service.import_kydao_game", return_value={
                "imported": True,
                "game_id": 5,
            }),
        ):
            stats = run_kydao_directory_crawl(
                "by-players",
                {
                    "directory_filter": "vietnam",
                    "player_ids": [117],
                    "player_names": [],
                    "max_pages": 0,
                    "max_directory_pages": 0,
                },
                engine=object(),
                client=client,
            )

        self.assertEqual(client.directory_pages, [("vietnam", 1)])
        self.assertEqual(client.profile_pages, [(
            "https://kydao.net/ky-vuong/Lại Lý Huynh/1013",
            1,
        )])
        self.assertEqual(client.detail_requests, ["new-game"])
        mark_duplicate.assert_called_once()
        self.assertEqual(stats["skipped_existing"], 1)
        self.assertEqual(stats["imported"], 1)
        self.assertEqual(stats["failed"], 0)


if __name__ == "__main__":
    unittest.main()
