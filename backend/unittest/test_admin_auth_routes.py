import asyncio
import json
import os
import re
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from sqlalchemy import create_engine, event, text
from sqlalchemy.pool import StaticPool

from backend import main
from backend.api import admin_auth as auth_api
from backend.api import admin_content
from backend.services import admin_auth


class AdminAuthRouteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._old_secret = os.environ.get("ADMIN_SESSION_SECRET")
        cls._old_cookie_secure = os.environ.get("ADMIN_COOKIE_SECURE")
        os.environ["ADMIN_SESSION_SECRET"] = "test-only-session-secret-that-is-long-enough"
        os.environ["ADMIN_COOKIE_SECURE"] = "auto"

    @classmethod
    def tearDownClass(cls):
        if cls._old_secret is None:
            os.environ.pop("ADMIN_SESSION_SECRET", None)
        else:
            os.environ["ADMIN_SESSION_SECRET"] = cls._old_secret
        if cls._old_cookie_secure is None:
            os.environ.pop("ADMIN_COOKIE_SECURE", None)
        else:
            os.environ["ADMIN_COOKIE_SECURE"] = cls._old_cookie_secure

    def setUp(self):
        self.engine = create_engine(
            "sqlite+pysqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )

        @event.listens_for(self.engine, "connect")
        def register_sqlite_functions(connection, _record):
            connection.create_function("now", 0, lambda: datetime.now(timezone.utc).isoformat())

        @event.listens_for(self.engine, "before_cursor_execute", retval=True)
        def remove_postgres_lock_clause(_connection, _cursor, statement, parameters, _context, _executemany):
            return re.sub(r"\s+FOR UPDATE\b", "", statement, flags=re.IGNORECASE), parameters

        with self.engine.begin() as conn:
            conn.execute(text("""CREATE TABLE admin_users (
                id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE,
                display_name TEXT NOT NULL, role TEXT NOT NULL, is_active BOOLEAN NOT NULL,
                password_hash TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, last_login_at TEXT
            )"""))
            conn.execute(text("""CREATE TABLE admin_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL,
                token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL,
                last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f+00:00','now')),
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )"""))
            conn.execute(text("""CREATE TABLE site_menu_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL, href TEXT NOT NULL,
                purpose TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0,
                is_published BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )"""))
            self.admin_id = conn.execute(text("""INSERT INTO admin_users
                (username,display_name,role,is_active,password_hash)
                VALUES('administrator','Administrator','admin',TRUE,:password_hash) RETURNING id"""),
                {"password_hash": admin_auth.hash_password("admin-password-123")}).scalar_one()

        for module in (admin_auth, auth_api, admin_content):
            mocked = patch.object(module, "get_engine", return_value=self.engine)
            mocked.start()
            self.addCleanup(mocked.stop)
        self.admin_token = admin_auth.create_session(self.admin_id)
        self.admin_cookie = f"{admin_auth.SESSION_COOKIE_NAME}={self.admin_token}"

    def tearDown(self):
        self.engine.dispose()

    def request(self, method, path, payload=None, cookie=None, forwarded_proto=None):
        body = b"" if payload is None else json.dumps(payload).encode("utf-8")
        path, _, query = path.partition("?")
        headers = [(b"host", b"testserver")]
        if payload is not None:
            headers.append((b"content-type", b"application/json"))
        if cookie:
            headers.append((b"cookie", cookie.encode("latin-1")))
        if forwarded_proto:
            headers.append((b"x-forwarded-proto", forwarded_proto.encode("ascii")))
        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
            "method": method, "scheme": "http", "path": path, "raw_path": path.encode(),
            "query_string": query.encode(), "root_path": "", "headers": headers,
            "client": ("127.0.0.1", 12345), "server": ("testserver", 80),
        }
        messages = []
        body_sent = False

        async def receive():
            nonlocal body_sent
            if not body_sent:
                body_sent = True
                return {"type": "http.request", "body": body, "more_body": False}
            return {"type": "http.disconnect"}

        async def send(message):
            messages.append(message)

        asyncio.run(main.app(scope, receive, send))
        start = next(message for message in messages if message["type"] == "http.response.start")
        response_body = b"".join(message.get("body", b"") for message in messages if message["type"] == "http.response.body")
        response_headers = [(key.decode("latin-1").lower(), value.decode("latin-1")) for key, value in start["headers"]]
        response = {"status": start["status"], "headers": response_headers, "body": response_body}
        try:
            response["json"] = json.loads(response_body or b"{}")
        except json.JSONDecodeError:
            response["json"] = {}
        return response

    @staticmethod
    def cookie_from(response):
        value = next(value for key, value in response["headers"] if key == "set-cookie")
        return value.split(";", 1)[0]

    def test_login_logout_http_only_sliding_cookie_and_auth_statuses(self):
        self.assertEqual(self.request("GET", "/admin/users")["status"], 303)
        self.assertEqual(self.request("GET", "/api/admin/users")["status"], 401)

        login = self.request("POST", "/api/admin/auth/login", {"username": "administrator", "password": "admin-password-123"})
        self.assertEqual(login["status"], 200)
        cookie_header = next(value for key, value in login["headers"] if key == "set-cookie")
        self.assertIn("HttpOnly", cookie_header)
        self.assertIn("Max-Age=1209600", cookie_header)
        self.assertNotIn("Secure", cookie_header)
        cookie = self.cookie_from(login)
        authenticated = self.request("GET", "/api/admin/auth/me", cookie=cookie)
        self.assertEqual(authenticated["status"], 200)
        self.assertIn("Max-Age=1209600", next(value for key, value in authenticated["headers"] if key == "set-cookie"))

        secure_login = self.request(
            "POST", "/api/admin/auth/login", {"username": "administrator", "password": "admin-password-123"},
            forwarded_proto="https",
        )
        secure_cookie_header = next(value for key, value in secure_login["headers"] if key == "set-cookie")
        self.assertIn("Secure", secure_cookie_header)
        with patch.dict(os.environ, {"ADMIN_COOKIE_SECURE": "true"}):
            local_login = self.request(
                "POST", "/api/admin/auth/login", {"username": "administrator", "password": "admin-password-123"},
            )
        self.assertNotIn("Secure", next(value for key, value in local_login["headers"] if key == "set-cookie"))

        logout = self.request("POST", "/api/admin/auth/logout", cookie=cookie)
        self.assertEqual(logout["status"], 200)
        self.assertIn("Max-Age=0", next(value for key, value in logout["headers"] if key == "set-cookie"))
        self.assertEqual(self.request("GET", "/api/admin/auth/me", cookie=cookie)["status"], 401)

    def test_session_database_refresh_is_throttled_and_sliding(self):
        token = admin_auth.create_session(self.admin_id)
        fingerprint = admin_auth._token_fingerprint(token)
        with self.engine.begin() as conn:
            before = conn.execute(text("SELECT last_seen_at FROM admin_sessions WHERE token_hash=:hash"), {"hash": fingerprint}).scalar_one()
        self.assertIsNotNone(admin_auth.resolve_session(token))
        with self.engine.begin() as conn:
            unchanged = conn.execute(text("SELECT last_seen_at FROM admin_sessions WHERE token_hash=:hash"), {"hash": fingerprint}).scalar_one()
            conn.execute(text("UPDATE admin_sessions SET last_seen_at='2000-01-01T00:00:00+00:00',expires_at='2099-01-01T00:00:00+00:00' WHERE token_hash=:hash"), {"hash": fingerprint})
        self.assertEqual(before, unchanged)
        self.assertIsNotNone(admin_auth.resolve_session(token))
        with self.engine.begin() as conn:
            row = conn.execute(text("SELECT last_seen_at,expires_at FROM admin_sessions WHERE token_hash=:hash"), {"hash": fingerprint}).one()
        self.assertGreater(datetime.fromisoformat(row.last_seen_at.replace("Z", "+00:00")).year, 2020)
        self.assertGreater(datetime.fromisoformat(row.expires_at.replace("Z", "+00:00")), datetime.now(timezone.utc))

    def test_user_management_is_admin_only_and_protects_last_admin(self):
        created = self.request("POST", "/api/admin/users", {
            "username": "editor", "display_name": "Editor", "role": "editor",
            "password": "editor-password-123", "is_active": True,
        }, cookie=self.admin_cookie)
        self.assertEqual(created["status"], 201)
        editor_id = created["json"]["user"]["id"]
        editor_token = admin_auth.create_session(editor_id)
        editor_cookie = f"{admin_auth.SESSION_COOKIE_NAME}={editor_token}"
        editor_list = self.request("GET", "/api/admin/users", cookie=editor_cookie)
        self.assertEqual(editor_list["status"], 403)
        self.assertTrue(any(key == "set-cookie" for key, _value in editor_list["headers"]))
        self.assertEqual(self.request("PUT", f"/api/admin/users/{editor_id}", {"role": "admin"}, cookie=editor_cookie)["status"], 403)
        self.assertEqual(self.request("POST", f"/api/admin/users/{editor_id}/password", {"password": "another-password-123"}, cookie=editor_cookie)["status"], 403)
        self.assertEqual(self.request("DELETE", f"/api/admin/users/{editor_id}", cookie=editor_cookie)["status"], 403)

        reset = self.request("POST", f"/api/admin/users/{editor_id}/password", {"password": "another-password-123"}, cookie=self.admin_cookie)
        self.assertEqual(reset["status"], 200)
        self.assertEqual(self.request("GET", "/api/admin/users", cookie=editor_cookie)["status"], 401)
        self.assertEqual(self.request("POST", "/api/admin/auth/login", {"username": "editor", "password": "another-password-123"})["status"], 200)

        promote = self.request("PUT", f"/api/admin/users/{editor_id}", {"role": "admin"}, cookie=self.admin_cookie)
        self.assertEqual(promote["status"], 200)
        demote = self.request("PUT", f"/api/admin/users/{editor_id}", {"role": "viewer"}, cookie=self.admin_cookie)
        self.assertEqual(demote["status"], 200)
        self.assertEqual(self.request("PUT", f"/api/admin/users/{self.admin_id}", {"role": "viewer"}, cookie=self.admin_cookie)["status"], 409)
        self.assertEqual(self.request("PUT", f"/api/admin/users/{self.admin_id}", {"is_active": False}, cookie=self.admin_cookie)["status"], 409)
        self.assertEqual(self.request("DELETE", f"/api/admin/users/{self.admin_id}", cookie=self.admin_cookie)["status"], 409)
        self.assertEqual(self.request("PUT", f"/api/admin/users/{editor_id}", {"is_active": None}, cookie=self.admin_cookie)["status"], 422)
        self.assertEqual(self.request("PUT", f"/api/admin/users/{editor_id}", {"is_active": False}, cookie=self.admin_cookie)["status"], 200)

    def test_main_menu_crud_publication_order_and_role_guard(self):
        with self.engine.begin() as conn:
            viewer_id = conn.execute(text("""INSERT INTO admin_users
                (username,display_name,role,is_active,password_hash)
                VALUES('viewer','Viewer','viewer',TRUE,:hash) RETURNING id"""),
                {"hash": admin_auth.hash_password("viewer-password-123")}).scalar_one()
        viewer_token = admin_auth.create_session(viewer_id)
        viewer_cookie = f"{admin_auth.SESSION_COOKIE_NAME}={viewer_token}"
        self.assertEqual(self.request("GET", "/api/admin/menu-items", cookie=viewer_cookie)["status"], 403)
        blocked_write = self.request("POST", "/api/admin/menu-items", {}, cookie=viewer_cookie)
        self.assertEqual(blocked_write["status"], 403)
        self.assertTrue(any(key == "set-cookie" for key, _value in blocked_write["headers"]))

        unpublished = self.request("POST", "/api/admin/menu-items", {
            "label": "Ẩn", "href": "#/tin-tuc", "purpose": "hidden", "sort_order": 9, "is_published": False,
        }, cookie=self.admin_cookie)
        first_id = unpublished["json"]["item"]["id"]
        self.assertEqual(self.request("GET", "/api/menu/main")["json"]["items"], [])
        second = self.request("POST", "/api/admin/menu-items", {
            "label": "Ván cờ", "href": "#/van-co", "purpose": "archive", "sort_order": 2, "is_published": True,
        }, cookie=self.admin_cookie)
        second_id = second["json"]["item"]["id"]
        public_items = self.request("GET", "/api/menu/main")["json"]["items"]
        self.assertEqual([item["label"] for item in public_items], ["Ván cờ"])
        self.assertNotIn("purpose", public_items[0])
        self.assertNotIn("id", public_items[0])

        updated = self.request("PUT", f"/api/admin/menu-items/{first_id}", {
            "label": "Tin tức", "href": "#/tin-tuc", "purpose": "news", "sort_order": 1, "is_published": True,
        }, cookie=self.admin_cookie)
        self.assertEqual(updated["status"], 200)
        self.assertEqual([item["label"] for item in self.request("GET", "/api/menu/main")["json"]["items"]], ["Tin tức", "Ván cờ"])
        unpublished_again = self.request("PATCH", f"/api/admin/menu-items/{second_id}/publish", {"is_published": False}, cookie=self.admin_cookie)
        self.assertEqual(unpublished_again["json"]["item"]["is_published"], False)
        self.assertEqual([item["label"] for item in self.request("GET", "/api/menu/main")["json"]["items"]], ["Tin tức"])
        self.assertEqual(self.request("DELETE", f"/api/admin/menu-items/{first_id}", cookie=self.admin_cookie)["status"], 200)
        self.assertEqual(self.request("GET", "/api/menu/main")["json"]["items"], [])


if __name__ == "__main__":
    unittest.main()
