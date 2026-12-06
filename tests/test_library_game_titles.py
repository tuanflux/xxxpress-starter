import json
import unittest
from unittest.mock import MagicMock, patch

from backend.admin import LibraryNodeUpdate, update_library_node
from backend.main import chapter_game


class LibraryGameTitleTests(unittest.TestCase):
    def test_rename_persists_title_to_game_and_import_log(self):
        connection = MagicMock()
        connection.execute.return_value.scalar_one_or_none.return_value = 42
        engine = MagicMock()
        engine.begin.return_value.__enter__.return_value = connection

        with patch("backend.admin.get_engine", return_value=engine):
            result = update_library_node("games", 42, LibraryNodeUpdate(title="  Tên mới  "))

        self.assertEqual(result, {"updated": True, "game_id": 42})
        self.assertEqual(connection.execute.call_count, 3)
        self.assertEqual(connection.execute.call_args_list[1].args[1], {"title": "Tên mới", "id": 42})
        self.assertEqual(connection.execute.call_args_list[2].args[1], {"title": "Tên mới", "id": 42})

    def test_public_game_payload_uses_database_title_without_changing_moves(self):
        stored_moves = {
            "DhtmlXQ_title": "Tên cũ",
            "DhtmlXQ_movelist": "0000",
            "DhtmlXQ_comment1": "Giữ nguyên lời bình",
        }
        connection = MagicMock()
        query_result = MagicMock()
        query_result.mappings.return_value.first.return_value = {
            "moves_data": stored_moves,
            "game_title": "Tên mới",
            "chapter_title": "Chương",
        }
        connection.execute.return_value = query_result
        engine = MagicMock()
        engine.connect.return_value.__enter__.return_value = connection

        with patch("backend.main.get_engine", return_value=engine):
            response = chapter_game("book", "chapter", "game")

        payload = json.loads(response.body)
        game_data = payload["data"]["DhtmlXQ"][0]
        self.assertEqual(game_data["DhtmlXQ_title"], "Tên mới")
        self.assertEqual(game_data["DhtmlXQ_movelist"], "0000")
        self.assertEqual(game_data["DhtmlXQ_comment1"], "Giữ nguyên lời bình")
        self.assertEqual(stored_moves["DhtmlXQ_title"], "Tên cũ")


if __name__ == "__main__":
    unittest.main()
