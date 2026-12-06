import asyncio
import json
import os
import re
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from sqlalchemy import create_engine, event, text
from sqlalchemy.pool import StaticPool

from backend import db, main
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
            connection.execute("PRAGMA foreign_keys=ON")

        @event.listens_for(self.engine, "before_cursor_execute", retval=True)
        def remove_postgres_lock_clause(_connection, _cursor, statement, parameters, _context, _executemany):
            return re.sub(r"\s+FOR UPDATE\b", "", statement, flags=re.IGNORECASE), parameters

        with self.engine.begin() as conn:
            conn.execute(text("""CREATE TABLE categories (
                id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id INTEGER REFERENCES categories(id),
                menu_group TEXT NOT NULL, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
                sort_order INTEGER NOT NULL DEFAULT 0, is_active BOOLEAN NOT NULL DEFAULT TRUE,
                is_published BOOLEAN NOT NULL DEFAULT TRUE
            )"""))
            conn.execute(text("""CREATE TABLE books (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                category_id INTEGER NOT NULL REFERENCES categories(id),
                title TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, sort_order INTEGER NOT NULL DEFAULT 0,
                is_published BOOLEAN NOT NULL DEFAULT TRUE
            )"""))
            conn.execute(text("""CREATE TABLE chapters (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                book_id INTEGER NOT NULL REFERENCES books(id),
                title TEXT NOT NULL, slug TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0, is_published BOOLEAN NOT NULL DEFAULT TRUE
            )"""))
            conn.execute(text("""CREATE TABLE games (
                id INTEGER PRIMARY KEY AUTOINCREMENT, is_published BOOLEAN NOT NULL DEFAULT TRUE,
                deleted_at TEXT
            )"""))
            conn.execute(text("""CREATE TABLE chapter_games (
                chapter_id INTEGER NOT NULL REFERENCES chapters(id),
                game_id INTEGER NOT NULL REFERENCES games(id), sort_order INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(chapter_id,game_id)
            )"""))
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
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                parent_id INTEGER REFERENCES site_menu_items(id) ON DELETE CASCADE,
                source_category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
                source_book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
                is_clickable BOOLEAN NOT NULL DEFAULT TRUE,
                label TEXT NOT NULL, href TEXT NOT NULL,
                purpose TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0,
                is_published BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )"""))
            conn.execute(text("""CREATE TABLE site_menu_kypho_seed_state (
                id INTEGER PRIMARY KEY, seeded BOOLEAN NOT NULL DEFAULT FALSE
            )"""))
            conn.execute(text("""CREATE TABLE site_menu_kypho_books_seed_state (
                id INTEGER PRIMARY KEY, seeded BOOLEAN NOT NULL DEFAULT FALSE
            )"""))
            conn.execute(text("INSERT INTO site_menu_kypho_books_seed_state(id,seeded) VALUES(1,FALSE)"))
            conn.execute(text("INSERT INTO site_menu_kypho_seed_state(id,seeded) VALUES(1,FALSE)"))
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
        self.assertIn("depth", public_items[0])
        self.assertIn("has_children", public_items[0])
        self.assertIn("is_clickable", public_items[0])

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

    def test_hierarchical_menu_depth_cycles_holders_and_public_filtering(self):
        invalid_holder = self.request("POST", "/api/admin/menu-items", {
            "label": "Holder không hợp lệ", "href": "javascript:alert(1)", "is_clickable": False,
        }, cookie=self.admin_cookie)
        self.assertEqual(invalid_holder["status"], 422)

        root = self.request("POST", "/api/admin/menu-items", {
            "label": "Nhóm chính", "href": "#/nhom-chinh", "sort_order": 1,
        }, cookie=self.admin_cookie)
        self.assertEqual(root["status"], 201)
        root_id = root["json"]["item"]["id"]

        holder = self.request("POST", "/api/admin/menu-items", {
            "label": "Nhóm con", "href": "", "parent_id": root_id,
            "is_clickable": False, "sort_order": 1,
        }, cookie=self.admin_cookie)
        self.assertEqual(holder["status"], 201)
        holder_id = holder["json"]["item"]["id"]
        self.assertEqual(holder["json"]["item"]["href"], "#")
        self.assertEqual(holder["json"]["item"]["depth"], 1)

        leaf = self.request("POST", "/api/admin/menu-items", {
            "label": "Mục cuối", "href": "#/muc-cuoi", "parent_id": holder_id,
            "sort_order": 1,
        }, cookie=self.admin_cookie)
        self.assertEqual(leaf["status"], 201)
        leaf_id = leaf["json"]["item"]["id"]
        self.assertEqual(leaf["json"]["item"]["depth"], 2)

        with self.engine.connect() as conn:
            stored_href, stored_clickable = conn.execute(text(
                "SELECT href,is_clickable FROM site_menu_items WHERE id=:id"
            ), {"id": holder_id}).one()
        self.assertEqual(stored_href, "#")
        self.assertFalse(stored_clickable)

        other_root = self.request("POST", "/api/admin/menu-items", {
            "label": "Nhóm phụ", "href": "#/nhom-phu", "is_published": False,
        }, cookie=self.admin_cookie)
        other_root_id = other_root["json"]["item"]["id"]
        moved_holder = self.request("PUT", f"/api/admin/menu-items/{holder_id}", {
            "label": "Nhóm con", "href": "#", "parent_id": other_root_id,
            "is_clickable": False, "is_published": True,
        }, cookie=self.admin_cookie)
        self.assertEqual(moved_holder["status"], 200)
        self.assertEqual(moved_holder["json"]["item"]["parent_id"], other_root_id)
        restored_holder = self.request("PUT", f"/api/admin/menu-items/{holder_id}", {
            "label": "Nhóm con", "href": "#", "parent_id": root_id,
            "is_clickable": False, "is_published": True,
        }, cookie=self.admin_cookie)
        self.assertEqual(restored_holder["status"], 200)
        self.assertEqual(restored_holder["json"]["item"]["parent_id"], root_id)
        self.assertEqual(self.request("DELETE", f"/api/admin/menu-items/{other_root_id}", cookie=self.admin_cookie)["status"], 200)

        public = self.request("GET", "/api/menu/main")["json"]["items"]
        self.assertEqual(len(public), 1)
        self.assertTrue(public[0]["has_children"])
        self.assertNotIn("id", public[0])
        self.assertTrue(public[0]["children"][0]["has_children"])
        self.assertFalse(public[0]["children"][0]["is_clickable"])
        self.assertEqual(public[0]["children"][0]["depth"], 1)
        self.assertEqual(public[0]["children"][0]["children"][0]["depth"], 2)
        admin_items = self.request("GET", "/api/admin/menu-items", cookie=self.admin_cookie)["json"]["items"]
        self.assertEqual(admin_items[0]["children"][0]["parent_id"], root_id)
        self.assertEqual(admin_items[0]["children"][0]["children"][0]["id"], leaf_id)

        self.assertEqual(self.request("PUT", f"/api/admin/menu-items/{root_id}", {
            "label": "Nhóm chính", "href": "#/nhom-chinh", "parent_id": root_id,
        }, cookie=self.admin_cookie)["status"], 422)
        self.assertEqual(self.request("PUT", f"/api/admin/menu-items/{root_id}", {
            "label": "Nhóm chính", "href": "#/nhom-chinh", "parent_id": leaf_id,
        }, cookie=self.admin_cookie)["status"], 422)
        too_deep = self.request("POST", "/api/admin/menu-items", {
            "label": "Cấp bốn", "href": "#/cap-bon", "parent_id": leaf_id,
        }, cookie=self.admin_cookie)
        self.assertEqual(too_deep["status"], 422)

        hidden_root = self.request("PATCH", f"/api/admin/menu-items/{root_id}/publish", {
            "is_published": False,
        }, cookie=self.admin_cookie)
        self.assertEqual(hidden_root["status"], 200)
        self.assertEqual(self.request("GET", "/api/menu/main")["json"]["items"], [])

        self.request("PATCH", f"/api/admin/menu-items/{root_id}/publish", {
            "is_published": True,
        }, cookie=self.admin_cookie)
        self.request("PATCH", f"/api/admin/menu-items/{holder_id}/publish", {
            "is_published": False,
        }, cookie=self.admin_cookie)
        public_after_parent_hidden = self.request("GET", "/api/menu/main")["json"]["items"]
        self.assertEqual(len(public_after_parent_hidden), 1)
        self.assertFalse(public_after_parent_hidden[0]["has_children"])
        self.assertEqual(public_after_parent_hidden[0]["children"], [])

        deleted = self.request("DELETE", f"/api/admin/menu-items/{root_id}", cookie=self.admin_cookie)
        self.assertEqual(deleted["status"], 200)
        with self.engine.connect() as conn:
            remaining = conn.execute(text("SELECT count(*) FROM site_menu_items")).scalar_one()
        self.assertEqual(remaining, 0)

    def test_holder_keeps_destination_when_clickability_changes(self):
        created = self.request("POST", "/api/admin/menu-items", {
            "label": "Mục chờ", "href": "#", "is_clickable": False,
        }, cookie=self.admin_cookie)
        item_id = created["json"]["item"]["id"]
        held = self.request("PUT", f"/api/admin/menu-items/{item_id}", {
            "label": "Mục chờ", "href": "#/saved-destination", "is_clickable": False,
        }, cookie=self.admin_cookie)
        self.assertEqual(held["status"], 200)
        self.assertEqual(held["json"]["item"]["href"], "#/saved-destination")

        enabled = self.request("PUT", f"/api/admin/menu-items/{item_id}", {
            "label": "Mục chờ", "href": "#/saved-destination", "is_clickable": True,
        }, cookie=self.admin_cookie)
        self.assertEqual(enabled["status"], 200)
        self.assertEqual(enabled["json"]["item"]["href"], "#/saved-destination")

        with self.engine.connect() as conn:
            stored_href, stored_clickable = conn.execute(text(
                "SELECT href,is_clickable FROM site_menu_items WHERE id=:id"
            ), {"id": item_id}).one()
        self.assertEqual(stored_href, "#/saved-destination")
        self.assertTrue(stored_clickable)

    def test_kypho_category_import_preserves_source_data_and_public_tree(self):
        with self.engine.begin() as conn:
            root_id = conn.execute(text("""INSERT INTO site_menu_items
                (label,href,purpose,sort_order,is_published) VALUES('Kỳ phổ','#/ky-pho','',5,TRUE)
                RETURNING id""")).scalar_one()
            conn.execute(text("""INSERT INTO categories
                (id,parent_id,menu_group,name,slug,sort_order,is_active,is_published)
                VALUES(101,NULL,'ky_pho','Khai cuộc','khai-cuoc',1,TRUE,TRUE),
                      (102,101,'ky_pho','Pháo đầu','phao-dau',2,TRUE,FALSE)"""))

        category_tree = self.request("GET", "/api/admin/menu-categories", cookie=self.admin_cookie)
        self.assertEqual(category_tree["status"], 200)
        categories = category_tree["json"]["categories"]
        self.assertEqual(categories[0]["id"], 101)
        self.assertEqual(categories[0]["href"], "#/ky-pho/muc/khai-cuoc")
        self.assertEqual(categories[0]["children"][0]["href"], "#/ky-pho/muc/phao-dau")
        self.assertFalse(categories[0]["is_imported"])

        imported = self.request("POST", "/api/admin/menu-items/import-categories", {
            "category_id": 101, "parent_id": root_id, "include_children": True,
        }, cookie=self.admin_cookie)
        self.assertEqual(imported["status"], 201)
        self.assertEqual(imported["json"]["imported_count"], 2)
        item = imported["json"]["item"]
        self.assertEqual(item["parent_id"], root_id)
        self.assertEqual(item["href"], "#/ky-pho/muc/khai-cuoc")
        self.assertFalse(item["children"][0]["is_published"])
        imported_tree = self.request("GET", "/api/admin/menu-categories", cookie=self.admin_cookie)["json"]["categories"]
        self.assertTrue(imported_tree[0]["is_imported"])

        alternate_parent = self.request("POST", "/api/admin/menu-items", {
            "label": "Menu phụ", "href": "#/menu-phu", "sort_order": 6,
        }, cookie=self.admin_cookie)["json"]["item"]["id"]
        copied = self.request("POST", "/api/admin/menu-items/import-categories", {
            "category_id": 101, "parent_id": alternate_parent, "include_children": True,
        }, cookie=self.admin_cookie)
        self.assertEqual(copied["status"], 201)
        self.assertEqual(copied["json"]["imported_count"], 2)
        self.assertEqual(copied["json"]["item"]["parent_id"], alternate_parent)

        public = self.request("GET", "/api/menu/main")["json"]["items"]
        kypho_root = next(menu_item for menu_item in public if menu_item["label"] == "Kỳ phổ")
        self.assertEqual(kypho_root["children"][0]["href"], "#/ky-pho/muc/khai-cuoc")
        self.assertEqual(kypho_root["children"][0]["children"], [])
        self.assertEqual(
            self.request("POST", "/api/admin/menu-items/import-categories", {
                "category_id": 101, "parent_id": root_id, "include_children": True,
            }, cookie=self.admin_cookie)["status"],
            409,
        )
        with self.engine.connect() as conn:
            source_rows = conn.execute(text(
                "SELECT id,name,is_published FROM categories ORDER BY id"
            )).all()
            menu_source_rows = conn.execute(text("""SELECT source_category_id,href
                FROM site_menu_items WHERE source_category_id IS NOT NULL ORDER BY source_category_id""")).all()
        self.assertEqual(source_rows, [(101, "Khai cuộc", 1), (102, "Pháo đầu", 0)])
        self.assertEqual(menu_source_rows, [
            (101, "#/ky-pho/muc/khai-cuoc"),
            (101, "#/ky-pho/muc/khai-cuoc"),
            (102, "#/ky-pho/muc/phao-dau"),
            (102, "#/ky-pho/muc/phao-dau"),
        ])

    def test_kypho_book_import_uses_public_book_route_and_parent_scoped_duplicate(self):
        with self.engine.begin() as conn:
            category_id = conn.execute(text("""INSERT INTO categories
                (id,parent_id,menu_group,name,slug,sort_order,is_active,is_published)
                VALUES(301,NULL,'ky_pho','Tàn cuộc','tan-cuoc',1,TRUE,TRUE) RETURNING id""")).scalar_one()
            conn.execute(text("""INSERT INTO books(id,category_id,title,slug,sort_order,is_published)
                VALUES(401,:category_id,'Sách tàn cuộc','sach-tan-cuoc',4,TRUE)"""),
                {"category_id": category_id})
            conn.execute(text("""INSERT INTO chapters(id,book_id,title,slug,sort_order,is_published)
                VALUES(501,401,'Chương đầu','chuong-dau',1,TRUE)"""))
            conn.execute(text("INSERT INTO games(id,is_published) VALUES(601,TRUE)"))
            conn.execute(text("INSERT INTO chapter_games(chapter_id,game_id,sort_order) VALUES(501,601,1)"))

        category_tree = self.request("GET", "/api/admin/menu-categories", cookie=self.admin_cookie)
        self.assertEqual(category_tree["status"], 200)
        category = category_tree["json"]["categories"][0]
        self.assertEqual(category["name"], "Tàn cuộc")
        self.assertEqual(category["books"][0]["title"], "Sách tàn cuộc")
        self.assertEqual(category["books"][0]["href"], "#/ky-pho/sach-tan-cuoc/chuong-dau")

        listing = self.request("GET", "/api/admin/menu-books", cookie=self.admin_cookie)
        self.assertEqual(listing["status"], 200)
        book = listing["json"]["books"][0]
        self.assertEqual(book["category_name"], "Tàn cuộc")
        self.assertEqual(book["game_count"], 1)
        self.assertEqual(book["href"], "#/ky-pho/sach-tan-cuoc/chuong-dau")

        root_id = self.request("POST", "/api/admin/menu-items", {
            "label": "Kỳ phổ", "href": "#/ky-pho",
        }, cookie=self.admin_cookie)["json"]["item"]["id"]
        category_menu = self.request("POST", "/api/admin/menu-items/import-categories", {
            "category_id": 301, "parent_id": root_id, "include_children": False,
        }, cookie=self.admin_cookie)
        self.assertEqual(category_menu["status"], 201)
        parent_id = category_menu["json"]["item"]["id"]
        imported = self.request("POST", "/api/admin/menu-items/import-books", {
            "book_id": 401, "parent_id": parent_id, "is_published": True,
        }, cookie=self.admin_cookie)
        self.assertEqual(imported["status"], 201)
        item = imported["json"]["item"]
        self.assertEqual(item["label"], "Sách tàn cuộc")
        self.assertEqual(item["href"], "#/ky-pho/sach-tan-cuoc/chuong-dau")
        self.assertEqual(item["parent_id"], parent_id)
        self.assertTrue(item["is_published"])
        self.assertTrue(item["is_clickable"])

        public = self.request("GET", "/api/menu/main")["json"]["items"]
        kypho = next(menu_item for menu_item in public if menu_item["label"] == "Kỳ phổ")
        tan_cuoc = next(menu_item for menu_item in kypho["children"] if menu_item["label"] == "Tàn cuộc")
        self.assertTrue(tan_cuoc["has_children"])
        self.assertEqual(tan_cuoc["children"][0]["label"], "Sách tàn cuộc")

        duplicate = self.request("POST", "/api/admin/menu-items/import-books", {
            "book_id": 401, "parent_id": parent_id,
        }, cookie=self.admin_cookie)
        self.assertEqual(duplicate["status"], 409)

        alternate_parent = self.request("POST", "/api/admin/menu-items", {
            "label": "Sách khác", "href": "#/sach-khac",
        }, cookie=self.admin_cookie)["json"]["item"]["id"]
        copied = self.request("POST", "/api/admin/menu-items/import-books", {
            "book_id": 401, "parent_id": alternate_parent, "is_published": False,
        }, cookie=self.admin_cookie)
        self.assertEqual(copied["status"], 201)
        self.assertEqual(copied["json"]["item"]["parent_id"], alternate_parent)
        self.assertFalse(copied["json"]["item"]["is_published"])

        with self.engine.begin() as conn:
            conn.execute(text("INSERT INTO books(id,category_id,title,slug) VALUES(402,:category_id,'Chưa sẵn sàng','chua-san-sang')"),
                {"category_id": category_id})
        unavailable = self.request("POST", "/api/admin/menu-items/import-books", {
            "book_id": 402, "parent_id": parent_id,
        }, cookie=self.admin_cookie)
        self.assertEqual(unavailable["status"], 409)
        with self.engine.connect() as conn:
            source_book = conn.execute(text("SELECT title,slug FROM books WHERE id=401")).one()
        self.assertEqual(source_book, ("Sách tàn cuộc", "sach-tan-cuoc"))

    def test_kypho_menu_seed_runs_once_and_keeps_menu_depth_limit(self):
        with self.engine.begin() as conn:
            conn.execute(text("""INSERT INTO site_menu_items
                (label,href,purpose,sort_order,is_published) VALUES('Kỳ phổ','#/ky-pho','',5,TRUE)"""))
            conn.execute(text("""INSERT INTO categories
                (id,parent_id,menu_group,name,slug,sort_order,is_active,is_published)
                VALUES(201,NULL,'ky_pho','Gốc','goc',1,TRUE,TRUE),
                      (202,201,'ky_pho','Cấp hai','cap-hai',2,TRUE,FALSE),
                      (203,202,'ky_pho','Cấp bốn','cap-bon',3,TRUE,TRUE),
                      (204,203,'ky_pho','Ngoài giới hạn','cap-nam',4,TRUE,TRUE),
                      (206,NULL,'ky_pho','Mục sẽ xóa','muc-se-xoa',5,TRUE,TRUE)"""))
            conn.execute(text("""INSERT INTO books(id,category_id,title,slug,sort_order,is_published)
                VALUES(301,201,'Sách seed','sach-seed',3,TRUE)"""))
            conn.execute(text("""INSERT INTO chapters(id,book_id,title,slug,sort_order,is_published)
                VALUES(501,301,'Chương seed','chuong-seed',1,TRUE)"""))
            db.seed_kypho_menu_once(conn)
            db.seed_kypho_books_once(conn)
            conn.execute(text("UPDATE site_menu_items SET label='Nhãn menu đã sửa' WHERE source_book_id=301"))
            conn.execute(text("UPDATE books SET title='Tên sách đã đổi' WHERE id=301"))
            db.seed_kypho_books_once(conn)
            conn.execute(text("DELETE FROM site_menu_items WHERE source_category_id=206"))
            conn.execute(text("UPDATE categories SET name='Đã sửa nguồn' WHERE id=201"))
            conn.execute(text("""INSERT INTO categories
                (id,parent_id,menu_group,name,slug,sort_order,is_active,is_published)
                VALUES(205,NULL,'ky_pho','Thêm sau seed','them-sau-seed',6,TRUE,TRUE)"""))
            db.seed_kypho_menu_once(conn)
            imported = conn.execute(text("""SELECT source_category_id,label,href,is_published
                FROM site_menu_items WHERE source_category_id IS NOT NULL ORDER BY source_category_id""")).all()
            seeded = conn.execute(text(
                "SELECT seeded FROM site_menu_kypho_seed_state WHERE id=1"
            )).scalar_one()
            book_seeded = conn.execute(text(
                "SELECT seeded FROM site_menu_kypho_books_seed_state WHERE id=1"
            )).scalar_one()
            seeded_book = conn.execute(text("""SELECT label,href,is_clickable,is_published
                FROM site_menu_items WHERE source_book_id=301""")).one()
            source_rows = conn.execute(text("SELECT count(*) FROM categories")).scalar_one()
        self.assertTrue(seeded)
        self.assertTrue(book_seeded)
        self.assertEqual(seeded_book, ("Nhãn menu đã sửa", "#/ky-pho/sach-seed/chuong-seed", 1, 1))
        self.assertEqual(source_rows, 6)
        self.assertEqual(imported, [
            (201, "Gốc", "#/ky-pho/muc/goc", 1),
            (202, "Cấp hai", "#/ky-pho/muc/cap-hai", 0),
        ])


if __name__ == "__main__":
    unittest.main()
