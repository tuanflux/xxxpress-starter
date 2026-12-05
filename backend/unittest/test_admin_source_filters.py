import unittest
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy import text

from backend import admin


class CapturedResult:
    def mappings(self):
        return self

    def all(self):
        return []


class CapturedConnection:
    def __init__(self):
        self.calls = []

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def execute(self, statement, params=None):
        self.calls.append((str(statement), params or {}))
        return CapturedResult()


class CapturedEngine:
    def __init__(self):
        self.connection = CapturedConnection()

    def connect(self):
        return self.connection


class AdminSourceFilterTests(unittest.TestCase):
    def test_match_query_filters_each_supported_source(self):
        for source in ("01xq", "kydao", "dhtmlxq_json", "pgn_book"):
            where, params = admin._match_where(source_type=source)
            self.assertIn("g.source_type=:source_type", where)
            self.assertEqual(params["source_type"], source)
        with self.assertRaises(HTTPException) as error:
            admin._match_where(source_type="invalid-source!")
        self.assertEqual(error.exception.status_code, 422)

    def test_group_and_library_queries_apply_selected_source(self):
        engine = CapturedEngine()
        with patch.object(admin, "get_engine", return_value=engine):
            admin.admin_match_groups(by="event", source_type="kydao")
            admin._library_game_rows(engine.connection, None, None, None, "", "pgn_book")
        self.assertIn("g.source_type=:source_type", engine.connection.calls[0][0])
        self.assertEqual(engine.connection.calls[0][1]["source_type"], "kydao")
        self.assertIn("g.source_type=:source_type", engine.connection.calls[1][0])
        self.assertEqual(engine.connection.calls[1][1]["source_type"], "pgn_book")


if __name__ == "__main__":
    unittest.main()
