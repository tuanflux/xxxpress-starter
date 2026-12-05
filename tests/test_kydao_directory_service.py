import unittest
import threading
from contextlib import ExitStack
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


class _RollingDirectoryClient:
    def __init__(self, directory_pages, profile_games, stop_event=None):
        self.directory_pages = directory_pages
        self.profile_games = profile_games
        self.stop_event = stop_event
        self.directory_requests = []
        self.profile_requests = []

    def fetch_directory_page(self, directory_filter, page):
        self.directory_requests.append((directory_filter, page))
        return self.directory_pages.get(page, [])

    def fetch_player_game_page(self, profile_url, page):
        self.profile_requests.append((profile_url, page))
        if self.stop_event:
            self.stop_event.set()
        return self.profile_games.get(profile_url, {}).get(page, [])

    def fetch_detail(self, listing):
        return {
            **listing,
            "red_player_raw": "Player A",
            "black_player_raw": "Player B",
        }


class KydaoDirectoryServiceTests(unittest.TestCase):
    def _run_rolling(
        self,
        client,
        records,
        checkpoints,
        *,
        max_players,
        max_directory_pages=0,
        stop_event=None,
        logs=None,
        saved_states=None,
        progress_calls=None,
    ):
        state = {
            "directory_page": 1,
            "directory_index": 0,
            "completed": False,
            "meta": {},
        }

        def save_state(_engine, _scope, _filter, page, index, player_id, player_name, completed, meta):
            state.update({
                "directory_page": page,
                "directory_index": index,
                "current_player_id": player_id,
                "current_player_name": player_name,
                "completed": completed,
                "meta": meta,
            })
            if saved_states is not None:
                saved_states.append(dict(state))

        def save_player_checkpoint(_engine, scope, directory_filter, record, player_id):
            key = str(record["kydao_player_id"])
            checkpoints.setdefault(key, {
                "kydao_player_id": key,
                "profile_url": record["profile_url"],
                "player_name": record["clean_name"],
                "player_id": player_id,
                "expected_games": record.get("games_expected"),
                "status": "pending",
                "last_game_page": 0,
                "games_processed": 0,
            })

        def set_player_progress(_engine, scope, directory_filter, player_id, status, page, processed):
            checkpoints[str(player_id)].update({
                "status": status,
                "last_game_page": page,
                "games_processed": processed,
            })
            if progress_calls is not None:
                progress_calls.append((str(player_id), status, page, processed))

        def upsert(_engine, record):
            return {
                "id": int(record["kydao_player_id"]),
                "name": record["clean_name"],
                "aliases": [],
                "name_verified": False,
            }

        player_rows = [
            {"id": int(record["kydao_player_id"]), "name": record["clean_name"]}
            for record in records
        ]
        uncompleted = [
            row for row in checkpoints.values()
            if row["status"] in {"pending", "in_progress"}
        ]
        uncompleted.sort(key=lambda row: (row["status"] != "in_progress", row["kydao_player_id"]))
        patches = [
            patch("backend.services.kydao_directory_service._player_rows", return_value=player_rows),
            patch("backend.services.kydao_directory_service._load_player_dictionary", return_value=[]),
            patch("backend.services.kydao_directory_service._load_state", return_value=state),
            patch("backend.services.kydao_directory_service._save_state", side_effect=save_state),
            patch("backend.services.kydao_directory_service._all_player_checkpoints", side_effect=lambda *_args: list(checkpoints.values())),
            patch("backend.services.kydao_directory_service._unfinished_players", return_value=uncompleted),
            patch("backend.services.kydao_directory_service._save_player_checkpoint", side_effect=save_player_checkpoint),
            patch("backend.services.kydao_directory_service._get_player_checkpoint", side_effect=lambda _engine, _scope, _filter, player_id: checkpoints.get(str(player_id), {})),
            patch("backend.services.kydao_directory_service._set_player_progress", side_effect=set_player_progress),
            patch("backend.services.kydao_directory_service.upsert_directory_player", side_effect=upsert),
            patch("backend.services.kydao_directory_service._existing_refs", return_value=set()),
            patch("backend.services.kydao_directory_service.stage_raw_listing"),
            patch("backend.services.kydao_directory_service.stage_raw_game"),
            patch("backend.services.kydao_directory_service.normalized_game"),
            patch("backend.services.kydao_directory_service.resolve_player_id", return_value=None),
            patch("backend.services.kydao_directory_service.import_kydao_game", return_value={"imported": True, "game_id": 1}),
            patch("backend.services.kydao_directory_service.mark_failed_game_retried_ok"),
        ]
        with ExitStack() as stack:
            for patcher in patches:
                stack.enter_context(patcher)
            stats = run_kydao_directory_crawl(
                "directory",
                {
                    "directory_filter": "vietnam",
                    "max_pages": 0,
                    "max_directory_pages": max_directory_pages,
                    "max_players": max_players,
                },
                engine=object(),
                client=client,
                stop_event=stop_event,
                emit=logs.append if logs is not None else (lambda _message: None),
            )
        return stats, state, checkpoints

    def test_rolling_limit_skips_completed_and_finishes_in_progress_first(self):
        records = [
            {"kydao_player_id": "1", "profile_url": "/p/completed", "clean_name": "Completed", "games_expected": 1},
            {"kydao_player_id": "2", "profile_url": "/p/resume", "clean_name": "Resume", "games_expected": 1},
            {"kydao_player_id": "3", "profile_url": "/p/pending", "clean_name": "Pending", "games_expected": 1},
        ]
        checkpoints = {
            "1": {
                "kydao_player_id": "1", "profile_url": "/p/completed", "player_name": "Completed",
                "player_id": 1, "expected_games": 1, "status": "completed", "last_game_page": 1, "games_processed": 1,
            },
            "2": {
                "kydao_player_id": "2", "profile_url": "/p/resume", "player_name": "Resume",
                "player_id": 2, "expected_games": 1, "status": "in_progress", "last_game_page": 0, "games_processed": 0,
            },
            "3": {
                "kydao_player_id": "3", "profile_url": "/p/pending", "player_name": "Pending",
                "player_id": 3, "expected_games": 1, "status": "pending", "last_game_page": 0, "games_processed": 0,
            },
        }
        client = _RollingDirectoryClient(
            {1: records},
            {
                "/p/resume": {1: [{"source_ref": "resume-game"}]},
                "/p/pending": {1: [{"source_ref": "pending-game"}]},
            },
        )
        logs = []

        stats, _state, checkpoints = self._run_rolling(
            client,
            records,
            checkpoints,
            max_players=2,
            logs=logs,
        )

        self.assertEqual(client.profile_requests, [("/p/resume", 1), ("/p/pending", 1)])
        self.assertEqual(stats["players_completed"], 2)
        self.assertEqual(checkpoints["1"]["status"], "completed")
        self.assertEqual(checkpoints["2"]["status"], "completed")
        self.assertEqual(checkpoints["3"]["status"], "completed")
        self.assertIn("Finished player Resume (1/2).", logs)
        self.assertIn("Finished player Pending (2/2).", logs)

    def test_unlimited_rolling_crawl_continues_across_pages_and_completes_empty_players(self):
        records = [
            {"kydao_player_id": "10", "profile_url": "/p/empty", "clean_name": "Empty", "games_expected": 0},
            {"kydao_player_id": "11", "profile_url": "/p/one", "clean_name": "One", "games_expected": 1},
            {"kydao_player_id": "12", "profile_url": "/p/two", "clean_name": "Two", "games_expected": 1},
        ]
        client = _RollingDirectoryClient(
            {1: records[:2], 2: records[2:]},
            {
                "/p/one": {1: [{"source_ref": "one-game"}]},
                "/p/two": {1: [{"source_ref": "two-game"}]},
            },
        )
        logs = []

        stats, state, checkpoints = self._run_rolling(
            client,
            records,
            {},
            max_players=0,
            logs=logs,
        )

        self.assertEqual(client.directory_requests, [("vietnam", 1), ("vietnam", 2), ("vietnam", 3)])
        self.assertEqual(client.profile_requests, [("/p/one", 1), ("/p/two", 1)])
        self.assertEqual(stats["players_completed"], 3)
        self.assertTrue(state["completed"])
        self.assertTrue(all(row["status"] == "completed" for row in checkpoints.values()))
        self.assertIn("Finished player Empty (1/all).", logs)

    def test_safe_stop_persists_current_in_progress_player_checkpoint(self):
        record = {
            "kydao_player_id": "20",
            "profile_url": "/p/stopping",
            "clean_name": "Stopping",
            "games_expected": 1,
        }
        stop_event = threading.Event()
        client = _RollingDirectoryClient(
            {1: [record]},
            {"/p/stopping": {1: [{"source_ref": "stop-game"}]}},
            stop_event=stop_event,
        )
        saved_states = []
        progress_calls = []

        stats, state, checkpoints = self._run_rolling(
            client,
            [record],
            {},
            max_players=0,
            stop_event=stop_event,
            saved_states=saved_states,
            progress_calls=progress_calls,
        )

        self.assertEqual(stats["players_completed"], 0)
        self.assertEqual(checkpoints["20"]["status"], "in_progress")
        self.assertIn(("20", "in_progress", 0, 0), progress_calls)
        self.assertTrue(any(
            saved.get("current_player_id") == "20"
            and saved.get("current_player_name") == "Stopping"
            for saved in saved_states
        ))
        self.assertEqual(state["current_player_id"], "20")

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
