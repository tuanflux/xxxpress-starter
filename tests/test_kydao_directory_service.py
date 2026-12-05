import unittest
import threading
from unittest.mock import ANY, patch

from backend.importers.kydao_converter import build_player_index
from backend.services.kydao_directory_service import (
    _crawl_player_games,
    run_kydao_directory_crawl,
)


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


class _BrokenMiddleGameClient:
    def __init__(self):
        self.detail_requests = []

    def fetch_player_game_page(self, profile_url, page):
        if page > 1:
            return []
        return [
            {
                "source_ref": "ambiguous-game",
                "detail_url": "https://kydao.net/xem/ambiguous-game",
                "red_player_raw": "Lại Lý Huynh",
                "black_player_raw": "Đảng Phì",
            },
            {
                "source_ref": "next-game",
                "detail_url": "https://kydao.net/xem/next-game",
                "red_player_raw": "Lại Lý Huynh",
                "black_player_raw": "Other",
            },
        ]

    def fetch_detail(self, listing):
        self.detail_requests.append(listing["source_ref"])
        return {
            **listing,
            "beginFEN": "unused-by-mocked-converter",
            "startColor": "r",
            "strMoveList": "unused",
            "salt_offset": 0,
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
            patch("backend.services.kydao_directory_service.normalized_game"),
            patch("backend.services.kydao_directory_service.import_kydao_game", return_value={
                "imported": True,
                "game_id": 5,
            }),
            patch("backend.services.kydao_directory_service.mark_failed_game_retried_ok"),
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

    def test_ambiguous_game_is_recorded_and_checkpoint_advances_to_next_game(self):
        client = _BrokenMiddleGameClient()
        record = {
            "kydao_player_id": "1013",
            "profile_url": "https://kydao.net/ky-vuong/Lai-Ly-Huynh/1013",
            "clean_name": "Lại Lý Huynh",
            "games_expected": 2,
        }
        player_index = build_player_index([
            {"id": 117, "name": "Lại Lý Huynh", "name_verified": True},
            {"id": 1, "name": "Player One", "aliases": ["Đảng Phì"]},
            {"id": 2, "name": "Player Two", "aliases": ["Đảng Phì"]},
            {"id": 3, "name": "Other"},
        ])
        progress = []
        engine = object()
        stats = {
            "pages_scanned": 0,
            "listings_seen": 0,
            "failed": 0,
            "imported": 0,
            "skipped_existing": 0,
            "skipped_filter": 0,
            "games_processed": 0,
        }
        with (
            patch(
                "backend.services.kydao_directory_service._get_player_checkpoint",
                return_value={"last_game_page": 0, "games_processed": 0},
            ),
            patch("backend.services.kydao_directory_service._set_player_progress",
                  side_effect=lambda *args: progress.append(args)),
            patch("backend.services.kydao_directory_service._existing_refs", return_value=set()),
            patch("backend.services.kydao_directory_service.stage_raw_listing"),
            patch("backend.services.kydao_directory_service.stage_raw_game"),
            patch("backend.services.kydao_directory_service.normalized_game"),
            patch("backend.services.kydao_directory_service.import_kydao_game", return_value={
                "imported": True,
                "game_id": 9,
            }),
            patch("backend.services.kydao_directory_service.mark_raw_game_failed") as mark_raw_failed,
            patch("backend.services.kydao_directory_service.record_failed_game") as record_failed,
            patch("backend.services.kydao_directory_service.mark_failed_game_retried_ok"),
        ):
            completed = _crawl_player_games(
                engine,
                client,
                "directory",
                "vietnam",
                record,
                set(),
                set(),
                player_index,
                0,
                threading.Event(),
                lambda _message: None,
                stats,
            )

        self.assertTrue(completed)
        self.assertEqual(client.detail_requests, ["ambiguous-game", "next-game"])
        self.assertEqual(stats["failed"], 1)
        self.assertEqual(stats["imported"], 1)
        mark_raw_failed.assert_called_once_with(engine, "ambiguous-game", ANY)
        self.assertEqual(record_failed.call_args.args[1]["source_ref"], "ambiguous-game")
        self.assertEqual(record_failed.call_args.args[3], "resolve_player")
        self.assertIn((engine, "directory", "vietnam", "1013", "completed", 1, 2), progress)


if __name__ == "__main__":
    unittest.main()
