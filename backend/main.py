"""
Xiangqi library API.

Ky pho reads are served from PostgreSQL. Datas/ is not exposed and is not
read on each request. The viewer still receives one DhtmlXQ game object.
"""

from __future__ import annotations

import os
import re
import unicodedata
from typing import Any
from urllib.parse import quote

from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text
from sqlalchemy.engine import Connection

from backend.db import ROOT, apply_schema, get_engine
from backend.importers.event_translator import translate_round
from backend.importers.opening_translator import OPENING_GROUPS
from backend.admin import page_router as admin_page_router, router as admin_router
from backend.api.admin_editor import page_router as editor_page_router, router as editor_router
from backend.api.admin_kydao import router as kydao_admin_router
from backend.api.admin_auth import router as admin_auth_router
from backend.api.admin_content import router as admin_content_router
from backend.services.admin_auth import (
    AuthConfigurationError,
    SESSION_COOKIE_NAME,
    SESSION_TTL,
    cookie_secure,
    ensure_bootstrap_admin,
    resolve_session,
)
from backend.services.game_evaluator import selected_game_evaluator
from backend.services.pikafish_engine import engine as pikafish_engine

@asynccontextmanager
async def lifespan(_app: FastAPI):
    apply_schema(get_engine())
    ensure_bootstrap_admin(get_engine())
    try:
        yield
    finally:
        await selected_game_evaluator.stop()
        await pikafish_engine.close()
        get_engine().dispose()


app = FastAPI(title="Xiangqi Ky Pho API", lifespan=lifespan)


@app.middleware("http")
async def disable_static_cache(request, call_next):
    """Keep HTML, CSS, and JS fresh while the viewer is changing often."""
    response = await call_next(request)
    path = request.url.path
    if path == "/" or path.startswith("/js/") or path.startswith("/css/") or path.startswith("/admin-assets/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.middleware("http")
async def protect_admin(request: Request, call_next):
    path = request.url.path
    is_admin_page = path == "/admin" or path.startswith("/admin/") or path == "/admin-assets" or path.startswith("/admin-assets/")
    is_admin_api = path == "/api/admin" or path.startswith("/api/admin/")
    if not is_admin_page and not is_admin_api:
        return await call_next(request)
    if path == "/admin/login" or path in {"/api/admin/auth/login", "/api/admin/auth/logout"}:
        return await call_next(request)

    token = request.cookies.get(SESSION_COOKIE_NAME)
    try:
        user = resolve_session(token)
    except AuthConfigurationError as error:
        if is_admin_api:
            return JSONResponse(status_code=503, content={"detail": str(error)})
        return RedirectResponse(url="/admin/login", status_code=303)

    if not user:
        if is_admin_api:
            return JSONResponse(status_code=401, content={"detail": "Authentication required"})
        return RedirectResponse(url=f"/admin/login?next={quote(path, safe='')}", status_code=303)

    if request.method not in {"GET", "HEAD", "OPTIONS"} and user.get("role") == "viewer":
        response = JSONResponse(status_code=403, content={"detail": "This account has read-only access"})
        response.set_cookie(
            key=SESSION_COOKIE_NAME,
            value=token,
            max_age=int(SESSION_TTL.total_seconds()),
            httponly=True,
            secure=cookie_secure(request),
            samesite="lax",
            path="/",
        )
        response.headers["Cache-Control"] = "no-store"
        return response

    request.state.admin_user = user
    response = await call_next(request)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=int(SESSION_TTL.total_seconds()),
        httponly=True,
        secure=cookie_secure(request),
        samesite="lax",
        path="/",
    )
    response.headers["Cache-Control"] = "no-store"
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _books(conn: Connection) -> list[dict[str, Any]]:
    book_rows = conn.execute(
        text(
            """
            SELECT b.id,b.slug,b.title,b.description,b.sort_order
            FROM books b JOIN categories cat ON cat.id=b.category_id
            WHERE b.is_published AND cat.menu_group='ky_pho' AND cat.is_active
              AND NOT EXISTS (
                  WITH RECURSIVE ancestors AS (
                      SELECT id,parent_id,is_published FROM categories WHERE id=cat.id
                      UNION ALL
                      SELECT parent.id,parent.parent_id,parent.is_published
                      FROM categories parent JOIN ancestors child ON parent.id=child.parent_id
                  )
                  SELECT 1 FROM ancestors WHERE NOT is_published
              )
            ORDER BY b.sort_order,b.title
            """
        )
    ).mappings().all()
    chapter_rows = conn.execute(
        text(
            """
            SELECT c.book_id,c.slug,c.title,c.sort_order
            FROM chapters c JOIN books b ON b.id=c.book_id
            WHERE c.is_published AND b.is_published
            ORDER BY c.book_id,c.sort_order,c.id
            """
        )
    ).mappings().all()
    by_book: dict[int, list[dict[str, str]]] = {}
    for row in chapter_rows:
        by_book.setdefault(int(row["book_id"]), []).append(
            {"slug": row["slug"], "title": row["title"]}
        )
    return [
        {
            "slug": row["slug"],
            "title": row["title"],
            "description": row["description"] or "",
            "cover": False,
            "chapterCount": len(by_book.get(int(row["id"]), [])),
            "chapters": by_book.get(int(row["id"]), []),
        }
        for row in book_rows
    ]


def _menu_tree(conn: Connection) -> list[dict[str, Any]]:
    categories = conn.execute(
        text(
            """
            WITH RECURSIVE visible_categories AS (
                SELECT id,parent_id,name,slug,sort_order
                FROM categories
                WHERE menu_group='ky_pho' AND is_active AND is_published AND parent_id IS NULL
                UNION ALL
                SELECT child.id,child.parent_id,child.name,child.slug,child.sort_order
                FROM categories child JOIN visible_categories parent ON child.parent_id=parent.id
                WHERE child.menu_group='ky_pho' AND child.is_active AND child.is_published
            )
            SELECT id,parent_id,name,slug,sort_order
            FROM visible_categories
            ORDER BY sort_order, id
            """
        )
    ).mappings().all()
    books = conn.execute(
        text(
            """
            SELECT b.id, b.category_id, b.slug, b.title, b.sort_order,
                   (
                       SELECT c.slug
                       FROM chapters c
                       WHERE c.book_id = b.id AND c.is_published
                       ORDER BY c.sort_order, c.id
                       LIMIT 1
                   ) AS first_chapter
            FROM books b JOIN categories cat ON cat.id=b.category_id
            WHERE b.is_published AND cat.menu_group='ky_pho' AND cat.is_active
            ORDER BY b.sort_order, b.title
            """
        )
    ).mappings().all()
    chapters_by_book: dict[int, list[dict[str, Any]]] = {}
    for row in conn.execute(
        text("""SELECT c.book_id,c.slug,c.title,c.sort_order FROM chapters c
                JOIN books b ON b.id=c.book_id
                WHERE c.is_published AND b.is_published ORDER BY c.book_id,c.sort_order,c.id""")
    ).mappings():
        chapters_by_book.setdefault(int(row["book_id"]), []).append(dict(row))
    nodes: dict[int, dict[str, Any]] = {}
    for row in categories:
        nodes[int(row["id"])] = {
            "type": "category",
            "name": row["name"],
            "slug": row["slug"],
            "href": f"#/ky-pho/muc/{row['slug']}",
            "children": [],
            "_parent": row["parent_id"],
            "_sort": row["sort_order"],
        }
    roots: list[dict[str, Any]] = []
    for node in nodes.values():
        parent_id = node["_parent"]
        if parent_id is not None and int(parent_id) in nodes:
            nodes[int(parent_id)]["children"].append(node)
        else:
            roots.append(node)
    for row in books:
        parent = nodes.get(int(row["category_id"]))
        if not parent:
            continue
        href = f"#/ky-pho/{row['slug']}"
        if row["first_chapter"]:
            href = f"#/ky-pho/{row['slug']}/{row['first_chapter']}"
        parent["children"].append(
            {
                "type": "book",
                "name": row["title"],
                "slug": row["slug"],
                "href": href,
                "children": [
                    {
                        "type": "chapter",
                        "name": chapter["title"],
                        "slug": chapter["slug"],
                        "href": f"#/ky-pho/{row['slug']}/{chapter['slug']}",
                        "children": [],
                        "_sort": chapter["sort_order"],
                    }
                    for chapter in chapters_by_book.get(int(row["id"]), [])
                ],
                "_sort": 1000 + int(row["sort_order"] or 0),
            }
        )

    def clean(node: dict[str, Any]) -> dict[str, Any]:
        children = sorted(node["children"], key=lambda item: (item.get("_sort", 0), item["name"]))
        return {
            "type": node["type"],
            "name": node["name"],
            "slug": node["slug"],
            "href": node["href"],
            "children": [clean(child) for child in children],
        }

    return [clean(node) for node in sorted(roots, key=lambda item: (item.get("_sort", 0), item["name"]))]


@app.get("/api/menu/ky-pho")
def menu_ky_pho() -> dict[str, Any]:
    with get_engine().connect() as conn:
        return {"items": _menu_tree(conn)}


@app.get("/api/ky-pho/tree")
def ky_pho_library_tree() -> dict[str, Any]:
    with get_engine().connect() as conn:
        category_rows = conn.execute(
            text("""WITH RECURSIVE visible_categories AS (
                    SELECT id,parent_id,name,slug,sort_order FROM categories
                    WHERE menu_group='ky_pho' AND is_active AND is_published AND parent_id IS NULL
                    UNION ALL
                    SELECT child.id,child.parent_id,child.name,child.slug,child.sort_order
                    FROM categories child JOIN visible_categories parent ON child.parent_id=parent.id
                    WHERE child.menu_group='ky_pho' AND child.is_active AND child.is_published
                )
                SELECT id,parent_id,name,slug,sort_order FROM visible_categories ORDER BY sort_order,id""")
        ).mappings().all()
        book_rows = conn.execute(
            text("""SELECT b.id,b.category_id,b.title,b.slug,b.sort_order FROM books b
                JOIN categories cat ON cat.id=b.category_id
                WHERE b.is_published AND cat.menu_group='ky_pho' AND cat.is_active
                  AND NOT EXISTS (WITH RECURSIVE ancestors AS (
                      SELECT id,parent_id,is_published FROM categories WHERE id=cat.id
                      UNION ALL SELECT parent.id,parent.parent_id,parent.is_published
                      FROM categories parent JOIN ancestors child ON parent.id=child.parent_id
                  ) SELECT 1 FROM ancestors WHERE NOT is_published)
                ORDER BY b.sort_order,b.id""")
        ).mappings().all()
        chapter_rows = conn.execute(
            text("""SELECT c.id,c.book_id,c.title,c.slug,c.sort_order,g.slug AS game_slug,
                           g.title AS game_title,g.total_main_moves,cg.sort_order AS game_sort_order
                    FROM chapters c LEFT JOIN chapter_games cg ON cg.chapter_id=c.id
                    JOIN books b ON b.id=c.book_id JOIN categories cat ON cat.id=b.category_id
                    LEFT JOIN games g ON g.id=cg.game_id AND g.deleted_at IS NULL AND g.is_published
                    WHERE c.is_published AND b.is_published AND cat.menu_group='ky_pho' AND cat.is_active
                      AND NOT EXISTS (WITH RECURSIVE ancestors AS (
                          SELECT id,parent_id,is_published FROM categories WHERE id=cat.id
                          UNION ALL SELECT parent.id,parent.parent_id,parent.is_published
                          FROM categories parent JOIN ancestors child ON parent.id=child.parent_id
                      ) SELECT 1 FROM ancestors WHERE NOT is_published)
                    ORDER BY c.sort_order,c.id,cg.sort_order,g.id""")
        ).mappings().all()

    chapters_by_book: dict[int, list[dict[str, Any]]] = {}
    chapter_lookup: dict[int, dict[str, Any]] = {}
    for row in chapter_rows:
        book_id, chapter_id = int(row["book_id"]), int(row["id"])
        chapter = chapter_lookup.get(chapter_id)
        if chapter is None:
            chapter = {
                "id": chapter_id, "type": "chapter", "title": row["title"], "slug": row["slug"],
                "sort_order": int(row["sort_order"]), "games": [],
            }
            chapter_lookup[chapter_id] = chapter
            chapters_by_book.setdefault(book_id, []).append(chapter)
        if row["game_slug"]:
            chapter["games"].append({
                "slug": row["game_slug"], "title": row["game_title"],
                "total_main_moves": int(row["total_main_moves"] or 0),
                "sort_order": int(row["game_sort_order"] or 0),
            })

    books_by_category: dict[int, list[dict[str, Any]]] = {}
    for row in book_rows:
        book = {
            "id": int(row["id"]), "type": "book", "title": row["title"], "slug": row["slug"],
            "sort_order": int(row["sort_order"]), "chapters": chapters_by_book.get(int(row["id"]), []),
        }
        books_by_category.setdefault(int(row["category_id"]), []).append(book)

    categories: dict[int, dict[str, Any]] = {}
    for row in category_rows:
        categories[int(row["id"])] = {
            "id": int(row["id"]), "type": "category", "title": row["name"], "slug": row["slug"],
            "sort_order": int(row["sort_order"]), "children": [],
        }
    roots: list[dict[str, Any]] = []
    for row in category_rows:
        node = categories[int(row["id"])]
        parent_id = row["parent_id"]
        if parent_id is not None and int(parent_id) in categories:
            categories[int(parent_id)]["children"].append(node)
        else:
            roots.append(node)
    for category_id, books in books_by_category.items():
        if category_id in categories:
            categories[category_id]["books"] = books

    def add_counts(node: dict[str, Any]) -> int:
        count = sum(len(chapter["games"]) for book in node.get("books", []) for chapter in book["chapters"])
        for child in node["children"]:
            count += add_counts(child)
        node["game_count"] = count
        node["children"].sort(key=lambda item: (item["sort_order"], item["title"].casefold(), item["id"]))
        for book in node.get("books", []):
            book["game_count"] = sum(len(chapter["games"]) for chapter in book["chapters"])
            book["chapters"].sort(key=lambda item: (item["sort_order"], item["title"].casefold(), item["id"]))
            for chapter in book["chapters"]:
                chapter["book_slug"] = book["slug"]
                chapter["games"].sort(key=lambda item: (item["sort_order"], item["title"].casefold()))
        node.setdefault("books", []).sort(key=lambda item: (item["sort_order"], item["title"].casefold(), item["id"]))
        return count

    for root in roots:
        add_counts(root)
    roots.sort(key=lambda item: (item["sort_order"], item["title"].casefold(), item["id"]))
    return {"categories": roots}


@app.get("/api/ky-pho")
def list_books() -> dict[str, Any]:
    with get_engine().connect() as conn:
        return {"books": _books(conn)}


@app.get("/api/ky-pho/categories/{slug}")
def category_books(slug: str) -> dict[str, Any]:
    """Books inside one menu category. An empty category is a successful empty list."""
    with get_engine().connect() as conn:
        category = conn.execute(
            text(
                """
                SELECT cat.id,cat.name,cat.slug,cat.description
                    FROM categories cat
                    WHERE cat.slug = :slug AND cat.menu_group = 'ky_pho' AND cat.is_active AND cat.is_published
                      AND NOT EXISTS (WITH RECURSIVE ancestors AS (
                          SELECT id,parent_id,is_published FROM categories WHERE id=cat.id
                          UNION ALL SELECT parent.id,parent.parent_id,parent.is_published
                          FROM categories parent JOIN ancestors child ON parent.id=child.parent_id
                      ) SELECT 1 FROM ancestors WHERE NOT is_published)
                """
            ),
            {"slug": slug},
        ).mappings().first()
        if not category:
            raise HTTPException(status_code=404, detail="Category not found")
        owned = {
            row["slug"]
            for row in conn.execute(
                text("""WITH RECURSIVE category_tree AS (
                           SELECT id FROM categories WHERE id=:category_id AND is_published
                           UNION ALL
                           SELECT child.id FROM categories child
                           JOIN category_tree parent ON child.parent_id=parent.id
                           WHERE child.is_published AND child.is_active
                       )
                       SELECT b.slug FROM books b
                       JOIN category_tree ct ON ct.id=b.category_id"""),
                {"category_id": category["id"]},
            ).mappings()
        }
        books = [book for book in _books(conn) if book["slug"] in owned]
    return {
        "slug": category["slug"],
        "name": category["name"],
        "description": category["description"] or "",
        "books": books,
    }


@app.get("/api/ky-pho/{book_slug}/{chapter_slug}")
def chapter_games(book_slug: str, chapter_slug: str) -> dict[str, Any]:
    """Light game list. Move trees stay in the database until a game is opened."""
    with get_engine().connect() as conn:
        chapter = conn.execute(
            text(
                """
                SELECT c.title AS chapter_title, b.title AS book_title
                FROM chapters c
                JOIN books b ON b.id = c.book_id
                JOIN categories cat ON cat.id=b.category_id
                WHERE b.slug=:book_slug AND c.slug=:chapter_slug AND b.is_published
                  AND c.is_published AND cat.is_active AND cat.menu_group='ky_pho'
                  AND NOT EXISTS (WITH RECURSIVE ancestors AS (
                      SELECT id,parent_id,is_published FROM categories WHERE id=cat.id
                      UNION ALL SELECT parent.id,parent.parent_id,parent.is_published
                      FROM categories parent JOIN ancestors child ON parent.id=child.parent_id
                  ) SELECT 1 FROM ancestors WHERE NOT is_published)
                """
            ),
            {"book_slug": book_slug, "chapter_slug": chapter_slug},
        ).mappings().first()
        if not chapter:
            raise HTTPException(status_code=404, detail="Chapter not found")
        rows = conn.execute(
            text(
                """
                SELECT g.slug, g.title, g.total_main_moves, g.has_variations, g.has_comments
                FROM chapters c
                JOIN books b ON b.id = c.book_id
                JOIN chapter_games cg ON cg.chapter_id = c.id
                JOIN games g ON g.id = cg.game_id
                JOIN categories cat ON cat.id=b.category_id
                WHERE b.slug=:book_slug AND c.slug=:chapter_slug AND b.is_published
                  AND c.is_published AND g.is_published AND g.deleted_at IS NULL
                  AND cat.is_active AND cat.menu_group='ky_pho'
                  AND NOT EXISTS (WITH RECURSIVE ancestors AS (
                      SELECT id,parent_id,is_published FROM categories WHERE id=cat.id
                      UNION ALL SELECT parent.id,parent.parent_id,parent.is_published
                      FROM categories parent JOIN ancestors child ON parent.id=child.parent_id
                  ) SELECT 1 FROM ancestors WHERE NOT is_published)
                ORDER BY cg.sort_order, g.id
                """
            ),
            {"book_slug": book_slug, "chapter_slug": chapter_slug},
        ).mappings().all()
    return {
        "title": chapter["chapter_title"],
        "bookTitle": chapter["book_title"],
        "games": [
            {
                "slug": row["slug"],
                "title": row["title"],
                "totalMainMoves": int(row["total_main_moves"]),
                "hasVariations": bool(row["has_variations"]),
                "hasComments": bool(row["has_comments"]),
            }
            for row in rows
        ],
    }


@app.get("/api/ky-pho/{book_slug}/{chapter_slug}/games/{game_slug}")
def chapter_game(book_slug: str, chapter_slug: str, game_slug: str) -> JSONResponse:
    """One stored DhtmlXQ object, wrapped the same way the JSON files were."""
    with get_engine().connect() as conn:
        row = conn.execute(
            text(
                """
                SELECT g.moves_data, g.title AS game_title, c.title AS chapter_title
                FROM games g
                JOIN chapter_games cg ON cg.game_id = g.id
                JOIN chapters c ON c.id = cg.chapter_id
                JOIN books b ON b.id = c.book_id
                WHERE g.slug = :game_slug AND b.slug = :book_slug AND c.slug = :chapter_slug
                  AND g.deleted_at IS NULL AND g.is_published AND c.is_published AND b.is_published
                  AND EXISTS (SELECT 1 FROM categories cat WHERE cat.id=b.category_id
                      AND cat.menu_group='ky_pho' AND cat.is_active
                      AND NOT EXISTS (WITH RECURSIVE ancestors AS (
                          SELECT id,parent_id,is_published FROM categories WHERE id=cat.id
                          UNION ALL SELECT parent.id,parent.parent_id,parent.is_published
                          FROM categories parent JOIN ancestors child ON parent.id=child.parent_id
                      ) SELECT 1 FROM ancestors WHERE NOT is_published))
                """
            ),
            {"game_slug": game_slug, "book_slug": book_slug, "chapter_slug": chapter_slug},
        ).mappings().first()
    if not row:
        raise HTTPException(status_code=404, detail="Game not found")
    game_data = dict(row["moves_data"])
    game_data["DhtmlXQ_title"] = row["game_title"]
    return JSONResponse(
        {
            "data": {
                "title": row["chapter_title"],
                "DhtmlXQ": [game_data],
            }
        }
    )


def _num(value: Any) -> float | None:
    if value is None:
        return None
    return float(value)


def _opening(row: Any) -> dict[str, Any] | None:
    code = (row["ecco_code"] or "").strip()
    name = (row["name_vi"] or row["name_cn"] or "").strip()
    if not code and not name:
        return None
    return {
        "ecco_code": code,
        "name_cn": row["name_cn"] or "",
        "name": name,
        "category": row["opening_category"] or "",
        "sub_category": row["opening_sub_category"] or "",
    }


def _has_ai(value: Any) -> bool:
    return isinstance(value, dict) and isinstance(value.get("red_scores"), list) and len(value["red_scores"]) > 0


def _opening_slug(value: str) -> str:
    value = value.lower().replace("đ", "d")
    value = unicodedata.normalize("NFKD", value)
    value = "".join(char for char in value if not unicodedata.combining(char))
    return re.sub(r"[^a-z0-9]+", "-", value).strip("-")


@app.get("/api/openings/tree")
def openings_tree() -> dict[str, Any]:
    categories: dict[str, dict[str, Any]] = {}
    for name, subs in OPENING_GROUPS:
        categories[name] = {
            "name": name,
            "slug": _opening_slug(name),
            "games_count": 0,
            "ecco_codes": [],
            "sub_categories": [
                {
                    "name": sub,
                    "slug": _opening_slug(sub),
                    "games_count": 0,
                    "ecco_codes": [],
                }
                for sub in subs
            ],
        }

    with get_engine().connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT o.category, COALESCE(o.sub_category, '') AS sub_category,
                       o.ecco_code, o.name_vi, count(g.id) AS games_count
                FROM openings o
                LEFT JOIN games g
                  ON g.opening_id = o.id AND g.game_type = 'thuc_chien'
                GROUP BY o.id, o.category, o.sub_category, o.ecco_code, o.name_vi
                ORDER BY o.ecco_code NULLS LAST, o.name_vi
                """
            )
        ).mappings().all()

    for row in rows:
        category = categories.get(row["category"])
        if category is None:
            continue
        count = int(row["games_count"] or 0)
        category["games_count"] += count
        code = str(row["ecco_code"] or "").strip()
        if not code:
            continue
        item = {
            "ecco_code": code,
            "name_vi": row["name_vi"] or "",
            "games_count": count,
        }
        sub = next(
            (item for item in category["sub_categories"] if item["name"] == row["sub_category"]),
            None,
        )
        (sub["ecco_codes"] if sub else category["ecco_codes"]).append(item)
        if sub:
            sub["games_count"] += count

    return {"categories": list(categories.values())}


# Public match identity. Sequential ids and source keys are not accepted.
_PUBLIC_SLUG = re.compile(r"^[a-z0-9]{8}$")


def _match_summary(row: Any, include_ai: bool = False) -> dict[str, Any]:
    analysis = row["ai_analysis"] if isinstance(row["ai_analysis"], dict) else None
    has_ai = _has_ai(analysis)
    item = {
        "slug": row["slug"],
        "title": row["title"],
        "game_type": row["game_type"],
        "red_player": row["red_player"] or "",
        "black_player": row["black_player"] or "",
        "red_player_pinyin": row["red_pinyin"] or "",
        "black_player_pinyin": row["black_pinyin"] or "",
        "red_player_nickname": row["red_nickname"] or "",
        "black_player_nickname": row["black_nickname"] or "",
        "red_player_slug": row["red_slug"] or "",
        "black_player_slug": row["black_slug"] or "",
        "result": row["result"],
        "played_date_text": row["played_date_text"],
        "event_name": row["event_name"] or "",
        "event_slug": row["event_slug"] or "",
        "round_name": translate_round(row["round_name"]),
        "opening": _opening(row),
        "moves_count": int(row["total_main_moves"] or 0),
        "excitement": _num(row["excitement"]),
        "volatility": _num(row["volatility"]),
        "has_ai_analysis": has_ai,
    }
    if include_ai:
        item["ai_analysis"] = analysis if has_ai else None
    return item


_MATCH_FROM = """
    FROM games g
    LEFT JOIN players rp ON rp.id = g.red_player_id
    LEFT JOIN players bp ON bp.id = g.black_player_id
    LEFT JOIN events e ON e.id = g.event_id
    LEFT JOIN openings o ON o.id = g.opening_id
"""

_MATCH_COLUMNS = """
    g.slug, g.title, g.game_type, g.result, g.played_date_text, g.round_name,
    g.total_main_moves, g.excitement, g.volatility, g.ai_analysis, g.moves_data,
    COALESCE(NULLIF(rp.name, ''), g.red_player_raw, '') AS red_player,
    COALESCE(NULLIF(bp.name, ''), g.black_player_raw, '') AS black_player,
    COALESCE(rp.pinyin, '') AS red_pinyin,
    COALESCE(bp.pinyin, '') AS black_pinyin,
    COALESCE(rp.nickname, '') AS red_nickname,
    COALESCE(bp.nickname, '') AS black_nickname,
    COALESCE(rp.slug, '') AS red_slug,
    COALESCE(bp.slug, '') AS black_slug,
    e.name AS event_name,
    COALESCE(e.slug, '') AS event_slug,
    o.ecco_code, o.name_cn, o.name_vi,
    COALESCE(o.category, '') AS opening_category,
    COALESCE(o.sub_category, '') AS opening_sub_category
"""

_FOLD_FROM = "àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ"
_FOLD_TO = "a" * 17 + "e" * 11 + "i" * 5 + "o" * 17 + "u" * 11 + "y" * 5 + "d"


def _fold_vi(value: str) -> str:
    folded = value.lower()
    return folded.translate(str.maketrans(_FOLD_FROM, _FOLD_TO))


_MATCH_SORTS = {
    "newest": "g.played_date_text DESC NULLS LAST, g.id DESC",
    "excitement": "g.excitement DESC NULLS LAST, g.id DESC",
    "moves": "g.total_main_moves DESC, g.id DESC",
    "shortest": "g.total_main_moves ASC, g.id DESC",
}


def _match_filters(
    q: str,
    result: str,
    ecco: str,
    event: str = "",
    player: str = "",
    opening_category: str = "",
    opening_sub_category: str = "",
    round_name: str = "",
    round_date: str = "",
) -> tuple[str, dict[str, Any]]:
    clauses = ["g.game_type = 'thuc_chien'", "g.is_published IS TRUE", "g.deleted_at IS NULL"]
    params: dict[str, Any] = {}
    keyword = q.strip()
    if keyword:
        clauses.append(
            """
            (
                g.title ILIKE :like
                OR COALESCE(e.name, '') ILIKE :like
                OR COALESCE(rp.name, g.red_player_raw, '') ILIKE :like
                OR COALESCE(bp.name, g.black_player_raw, '') ILIKE :like
                OR COALESCE(g.red_player_raw, '') ILIKE :like
                OR COALESCE(g.black_player_raw, '') ILIKE :like
                OR COALESCE(rp.pinyin, '') ILIKE :like
                OR COALESCE(bp.pinyin, '') ILIKE :like
                OR COALESCE(rp.nickname, '') ILIKE :like
                OR COALESCE(bp.nickname, '') ILIKE :like
                OR translate(lower(COALESCE(rp.nickname, '')), :fold_from, :fold_to) ILIKE :folded
                OR translate(lower(COALESCE(bp.nickname, '')), :fold_from, :fold_to) ILIKE :folded
                OR COALESCE(rp.aliases::text, '') ILIKE :like
                OR COALESCE(bp.aliases::text, '') ILIKE :like
                OR translate(lower(COALESCE(rp.name, '')), :fold_from, :fold_to) ILIKE :folded
                OR translate(lower(COALESCE(bp.name, '')), :fold_from, :fold_to) ILIKE :folded
                OR translate(lower(COALESCE(e.name, '')), :fold_from, :fold_to) ILIKE :folded
                OR COALESCE(o.name_vi, '') ILIKE :like
                OR COALESCE(o.name_cn, '') ILIKE :like
                OR translate(lower(COALESCE(o.name_vi, '')), :fold_from, :fold_to) ILIKE :folded
            )
            """
        )
        params["like"] = f"%{keyword}%"
        params["folded"] = f"%{_fold_vi(keyword)}%"
        params["fold_from"] = _FOLD_FROM
        params["fold_to"] = _FOLD_TO
    if result in {"red_win", "black_win", "draw"}:
        clauses.append("g.result = :result")
        params["result"] = result
    code = ecco.strip()
    if code:
        clauses.append("o.ecco_code = :ecco")
        params["ecco"] = code
    category = opening_category.strip()
    if category:
        clauses.append("o.category = :opening_category")
        params["opening_category"] = category
    sub_category = opening_sub_category.strip()
    if sub_category:
        clauses.append("o.sub_category = :opening_sub_category")
        params["opening_sub_category"] = sub_category
    event_slug = event.strip()
    if event_slug:
        clauses.append("e.slug = :event_slug")
        params["event_slug"] = event_slug if _PUBLIC_SLUG.fullmatch(event_slug) else ""
    round_prefix = round_name.strip()
    if (round_prefix or round_date.strip()) and not _PUBLIC_SLUG.fullmatch(event_slug):
        clauses.append("1 = 0")
    if round_prefix:
        round_number = re.match(r"^Vòng\s*(\d+)(?:\s|$)", round_prefix, re.IGNORECASE)
        stored_prefix = f"{int(round_number.group(1))}轮" if round_number else round_prefix
        clauses.append(
            """
            (
                left(COALESCE(g.round_name, ''), length(:round_stored_prefix)) = :round_stored_prefix
                OR left(lower(COALESCE(g.round_name, '')), length(:round_display_prefix))
                    = lower(:round_display_prefix)
            )
            """
        )
        params["round_stored_prefix"] = stored_prefix
        params["round_display_prefix"] = round_prefix
    elif round_date.strip():
        clauses.append("g.played_date_text = :round_date")
        params["round_date"] = round_date.strip()
    player_slug = player.strip()
    if player_slug:
        clauses.append("(rp.slug = :player_slug OR bp.slug = :player_slug)")
        params["player_slug"] = player_slug if _PUBLIC_SLUG.fullmatch(player_slug) else ""
    return " WHERE " + " AND ".join(clauses), params


@app.get("/api/matches")
def list_matches(
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=50),
    q: str = "",
    result: str = "",
    ecco: str = "",
    event: str = "",
    player: str = "",
    opening_category: str = "",
    opening_sub_category: str = "",
    round: str = "",
    date: str = "",
    sort: str = "newest",
) -> dict[str, Any]:
    """Paginated practical games. Move trees and AI payloads stay out of the list."""
    order = _MATCH_SORTS.get(sort, _MATCH_SORTS["newest"])
    where, params = _match_filters(
        q, result, ecco, event, player, opening_category, opening_sub_category, round, date
    )
    page_params = {**params, "limit": limit, "offset": (page - 1) * limit}
    with get_engine().connect() as conn:
        total = int(
            conn.execute(text(f"SELECT count(*) {_MATCH_FROM} {where}"), params).scalar_one()
        )
        rows = conn.execute(
            text(
                f"""
                SELECT {_MATCH_COLUMNS}
                {_MATCH_FROM}
                {where}
                ORDER BY {order}
                LIMIT :limit OFFSET :offset
                """
            ),
            page_params,
        ).mappings().all()
    return {
        "page": page,
        "limit": limit,
        "total": total,
        "items": [_match_summary(row) for row in rows],
    }


@app.get("/api/matches/{slug}")
def match_detail(slug: str) -> JSONResponse:
    """One practical game, looked up only by its public 8-character slug."""
    if not _PUBLIC_SLUG.fullmatch(slug):
        raise HTTPException(status_code=404, detail="Match not found")
    with get_engine().connect() as conn:
        row = conn.execute(
            text(
                f"""
                SELECT {_MATCH_COLUMNS}
                {_MATCH_FROM}
                WHERE g.game_type = 'thuc_chien' AND g.slug = :slug
                    AND g.is_published IS TRUE AND g.deleted_at IS NULL
                """
            ),
            {"slug": slug},
        ).mappings().first()
    if not row:
        raise HTTPException(status_code=404, detail="Match not found")
    summary = _match_summary(row, include_ai=True)
    return JSONResponse(
        {
            "game": summary,
            "data": {
                "title": row["title"],
                "DhtmlXQ": [row["moves_data"]],
            },
        }
    )


_FOLD_SQL = "translate(lower({expr}), :fold_from, :fold_to) ILIKE :folded"


def _fold_params(keyword: str) -> dict[str, str]:
    return {
        "like": f"%{keyword}%",
        "folded": f"%{_fold_vi(keyword)}%",
        "fold_from": _FOLD_FROM,
        "fold_to": _FOLD_TO,
    }


@app.get("/api/events")
def list_events(
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=50),
    q: str = "",
    sort: str = "newest",
) -> dict[str, Any]:
    """Paginated events. Internal ids stay in the database."""
    order = "games_count DESC, latest_date DESC NULLS LAST" if sort == "games_count" else "latest_date DESC NULLS LAST, games_count DESC"
    keyword = q.strip()
    filters: dict[str, Any] = {}
    having = ""
    if keyword:
        having = f"""
            WHERE (
                e.name ILIKE :like
                OR COALESCE(e.name_cn, '') ILIKE :like
                OR {_FOLD_SQL.format(expr="COALESCE(e.name, '')")}
            )
        """
        filters.update(_fold_params(keyword))
    grouped = f"""
        SELECT e.slug, e.name,
               count(g.id) AS games_count,
               max(g.played_date_text) AS latest_date
        FROM events e
        LEFT JOIN games g ON g.event_id = e.id AND g.game_type = 'thuc_chien'
        {having}
        GROUP BY e.id
    """
    with get_engine().connect() as conn:
        total = int(conn.execute(text(f"SELECT count(*) FROM ({grouped}) s"), filters).scalar_one())
        rows = conn.execute(
            text(f"SELECT * FROM ({grouped}) s ORDER BY {order} LIMIT :limit OFFSET :offset"),
            {**filters, "limit": limit, "offset": (page - 1) * limit},
        ).mappings().all()
    return {
        "page": page,
        "limit": limit,
        "total": total,
        "items": [
            {
                "slug": row["slug"] or "",
                "name": row["name"] or "",
                "games_count": int(row["games_count"] or 0),
                "latest_date": row["latest_date"],
            }
            for row in rows
        ],
    }


@app.get("/api/events/{slug}")
def event_detail(slug: str) -> dict[str, Any]:
    """One event, looked up only by its public slug."""
    if not _PUBLIC_SLUG.fullmatch(slug):
        raise HTTPException(status_code=404, detail="Event not found")
    with get_engine().connect() as conn:
        row = conn.execute(
            text(
                """
                SELECT e.slug, e.name,
                       count(g.id) AS games_count,
                       min(g.played_date_text) AS first_date,
                       max(g.played_date_text) AS latest_date
                FROM events e
                LEFT JOIN games g ON g.event_id = e.id AND g.game_type = 'thuc_chien'
                WHERE e.slug = :slug
                GROUP BY e.id
                """
            ),
            {"slug": slug},
        ).mappings().first()
    if not row:
        raise HTTPException(status_code=404, detail="Event not found")
    return {
        "slug": row["slug"],
        "name": row["name"] or "",
        "games_count": int(row["games_count"] or 0),
        "first_date": row["first_date"],
        "latest_date": row["latest_date"],
    }


_PLAYER_STATS = """
    SELECT p.slug, p.name, p.pinyin, p.nickname,
           count(g.id) AS games_count,
           count(g.id) FILTER (
               WHERE (g.red_player_id = p.id AND g.result = 'red_win')
                  OR (g.black_player_id = p.id AND g.result = 'black_win')
           ) AS wins,
           count(g.id) FILTER (WHERE g.result = 'draw') AS draws,
           count(g.id) FILTER (
               WHERE (g.red_player_id = p.id AND g.result = 'black_win')
                  OR (g.black_player_id = p.id AND g.result = 'red_win')
           ) AS losses
    FROM players p
    LEFT JOIN games g
      ON g.game_type = 'thuc_chien'
     AND (g.red_player_id = p.id OR g.black_player_id = p.id)
"""


def _player_public(row: Any) -> dict[str, Any]:
    return {
        "slug": row["slug"] or "",
        "name": row["name"] or "",
        "pinyin": row["pinyin"] or "",
        "nickname": row["nickname"] or "",
        "games_count": int(row["games_count"] or 0),
        "wins": int(row["wins"] or 0),
        "draws": int(row["draws"] or 0),
        "losses": int(row["losses"] or 0),
    }


@app.get("/api/players")
def list_players(
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=50),
    q: str = "",
    sort: str = "games_count",
) -> dict[str, Any]:
    """Paginated players with practical-game records. Internal ids stay hidden."""
    order = {
        "wins": "wins DESC, games_count DESC, name ASC",
        "name": "name ASC",
    }.get(sort, "games_count DESC, wins DESC, name ASC")
    keyword = q.strip()
    filters: dict[str, Any] = {}
    where = ""
    if keyword:
        where = f"""
            WHERE (
                p.name ILIKE :like
                OR COALESCE(p.pinyin, '') ILIKE :like
                OR COALESCE(p.nickname, '') ILIKE :like
                OR COALESCE(p.aliases::text, '') ILIKE :like
                OR {_FOLD_SQL.format(expr="COALESCE(p.name, '')")}
                OR {_FOLD_SQL.format(expr="COALESCE(p.nickname, '')")}
            )
        """
        filters.update(_fold_params(keyword))
    grouped = f"{_PLAYER_STATS} {where} GROUP BY p.id"
    with get_engine().connect() as conn:
        total = int(conn.execute(text(f"SELECT count(*) FROM ({grouped}) s"), filters).scalar_one())
        rows = conn.execute(
            text(f"SELECT * FROM ({grouped}) s ORDER BY {order} LIMIT :limit OFFSET :offset"),
            {**filters, "limit": limit, "offset": (page - 1) * limit},
        ).mappings().all()
    return {
        "page": page,
        "limit": limit,
        "total": total,
        "items": [_player_public(row) for row in rows],
    }


@app.get("/api/players/{slug}")
def player_detail(slug: str) -> dict[str, Any]:
    """One player, looked up only by the public slug."""
    if not _PUBLIC_SLUG.fullmatch(slug):
        raise HTTPException(status_code=404, detail="Player not found")
    with get_engine().connect() as conn:
        row = conn.execute(
            text(f"{_PLAYER_STATS} WHERE p.slug = :slug GROUP BY p.id"),
            {"slug": slug},
        ).mappings().first()
    if not row:
        raise HTTPException(status_code=404, detail="Player not found")
    return _player_public(row)


@app.post("/api/ky-pho/refresh")
def refresh_catalog() -> dict[str, Any]:
    """Report current database counts. File import is a separate command."""
    with get_engine().connect() as conn:
        books = conn.execute(text("SELECT count(*) FROM books")).scalar_one()
        chapters = conn.execute(text("SELECT count(*) FROM chapters")).scalar_one()
    return {"ok": True, "bookCount": int(books), "chapterCount": int(chapters)}


@app.get("/")
def index() -> FileResponse:
    return FileResponse(ROOT / "index.html")


@app.get("/admin", include_in_schema=False)
def admin_studio() -> FileResponse:
    return FileResponse(ROOT / "admin" / "index.html")


@app.get("/admin/login", include_in_schema=False)
def admin_login_page() -> FileResponse:
    return FileResponse(ROOT / "admin" / "login.html")


app.include_router(admin_router)
app.include_router(admin_page_router)
app.include_router(editor_router)
app.include_router(editor_page_router)
app.include_router(kydao_admin_router)
app.include_router(admin_auth_router)
app.include_router(admin_content_router)


@app.get("/admin/{admin_path:path}", include_in_schema=False)
def admin_studio_fallback(admin_path: str) -> FileResponse:
    if os.path.splitext(admin_path)[1].lower() in {
        ".css", ".js", ".map", ".png", ".jpg", ".jpeg", ".gif", ".svg",
        ".ico", ".woff", ".woff2", ".ttf", ".wav", ".mp3",
    }:
        raise HTTPException(status_code=404, detail="Admin asset not found")
    return FileResponse(ROOT / "admin" / "index.html")


app.mount("/css", StaticFiles(directory=ROOT / "css"), name="css")
app.mount("/js", StaticFiles(directory=ROOT / "js"), name="js")
app.mount("/sounds", StaticFiles(directory=ROOT / "sounds"), name="sounds")
app.mount("/admin-assets", StaticFiles(directory=ROOT / "admin"), name="admin-assets")


if __name__ == "__main__":
    import uvicorn

    from backend.db import load_env

    load_env()
    uvicorn.run(
        "backend.main:app",
        host=os.environ.get("APP_HOST", "0.0.0.0"),
        port=int(os.environ.get("APP_PORT", "8787")),
    )
