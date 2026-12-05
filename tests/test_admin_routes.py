import unittest
from pathlib import Path

from fastapi import HTTPException

from backend.api.admin_kydao import router as kydao_admin_router
from backend.main import admin_studio_fallback, app


class AdminRouteTests(unittest.TestCase):
    def test_deep_admin_routes_return_the_admin_shell(self):
        route = next(route for route in app.routes if getattr(route, "path", None) == "/admin/{admin_path:path}")
        self.assertIsNotNone(route)
        self.assertEqual(route.endpoint, admin_studio_fallback)
        response = admin_studio_fallback("crawl/kydao")
        html = Path(response.path).read_text(encoding="utf-8")
        self.assertIn("/admin-assets/admin.js", html)
        self.assertIn("/admin-assets/admin-routing.css", html)

    def test_api_routes_are_not_captured_by_admin_fallback(self):
        status_route = next(route for route in kydao_admin_router.routes if getattr(route, "path", None) == "/api/admin/kydao/sync-new/status")
        fallback_route = next(route for route in app.routes if getattr(route, "path", None) == "/admin/{admin_path:path}")
        self.assertTrue(status_route.path.startswith("/api/"))
        self.assertNotEqual(status_route.path, fallback_route.path)

    def test_admin_static_asset_paths_are_not_rewritten_to_the_shell(self):
        with self.assertRaises(HTTPException) as raised:
            admin_studio_fallback("not-found.css")
        self.assertEqual(raised.exception.status_code, 404)


if __name__ == "__main__":
    unittest.main()
