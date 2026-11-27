"""
Xiangqi library API.

Ky pho reads are served from PostgreSQL. Datas/ is not exposed and is not
read on each request. The viewer still receives one DhtmlXQ game object.
"""

from __future__ import annotations

import os
from typing import Any

from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text
from sqlalchemy.engine import Connection

from backend.db import ROOT, apply_schema, get_engine

@asynccontextmanager
async def lifespan(_app: FastAPI):
    apply_schema(get_engine())
    yield
    get_engine().dispose()


app = FastAPI(title="Xiangqi Ky Pho API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


def _books(conn: Connection) -> list[dict[str, Any]]:
    book_rows = conn.execute(
        text(
            """
            SELECT id, slug, title, description, sort_order
            FROM books
            ORDER BY sort_order, title
            """
        )
    ).mappings().all()
    chapter_rows = conn.execute(
        text(
            """
            SELECT book_id, slug, title, sort_order
            FROM chapters
            ORDER BY book_id, sort_order, id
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
            SELECT id, parent_id, name, slug, sort_order
            FROM categories
            WHERE menu_group = 'ky_pho' AND is_active
            ORDER BY sort_order, id
            """
        )
    ).mappings().all()
    books = conn.execute(
        text(
            """
            SELECT b.category_id, b.slug, b.title, b.sort_order,
                   (
                       SELECT c.slug
                       FROM chapters c
                       WHERE c.book_id = b.id
                       ORDER BY c.sort_order, c.id
                       LIMIT 1
                   ) AS first_chapter
            FROM books b
            ORDER BY b.sort_order, b.title
            """
        )
    ).mappings().all()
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
                "children": [],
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
                SELECT id, name, slug, description
                FROM categories
                WHERE slug = :slug AND menu_group = 'ky_pho' AND is_active
                """
            ),
            {"slug": slug},
        ).mappings().first()
        if not category:
            raise HTTPException(status_code=404, detail="Category not found")
        owned = {
            row["slug"]
            for row in conn.execute(
                text("SELECT slug FROM books WHERE category_id = :category_id"),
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
                WHERE b.slug = :book_slug AND c.slug = :chapter_slug
                """
            ),
            {"book_slug": book_slug, "chapter_slug": chapter_slug},
        ).mappings().first()
        if not chapter:
            raise HTTPException(status_code=404, detail="Chapter not found")
        rows = conn.execute(
            text(
                """
                SELECT g.id, g.title, g.total_main_moves, g.has_variations, g.has_comments
                FROM chapters c
                JOIN books b ON b.id = c.book_id
                JOIN chapter_games cg ON cg.chapter_id = c.id
                JOIN games g ON g.id = cg.game_id
                WHERE b.slug = :book_slug AND c.slug = :chapter_slug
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
                "id": int(row["id"]),
                "title": row["title"],
                "totalMainMoves": int(row["total_main_moves"]),
                "hasVariations": bool(row["has_variations"]),
                "hasComments": bool(row["has_comments"]),
            }
            for row in rows
        ],
    }


@app.get("/api/ky-pho/{book_slug}/{chapter_slug}/games/{game_id}")
def chapter_game(book_slug: str, chapter_slug: str, game_id: int) -> JSONResponse:
    """One stored DhtmlXQ object, wrapped the same way the JSON files were."""
    with get_engine().connect() as conn:
        row = conn.execute(
            text(
                """
                SELECT g.moves_data, c.title AS chapter_title
                FROM games g
                JOIN chapter_games cg ON cg.game_id = g.id
                JOIN chapters c ON c.id = cg.chapter_id
                JOIN books b ON b.id = c.book_id
                WHERE g.id = :game_id AND b.slug = :book_slug AND c.slug = :chapter_slug
                """
            ),
            {"game_id": game_id, "book_slug": book_slug, "chapter_slug": chapter_slug},
        ).mappings().first()
    if not row:
        raise HTTPException(status_code=404, detail="Game not found")
    return JSONResponse(
        {
            "data": {
                "title": row["chapter_title"],
                "DhtmlXQ": [row["moves_data"]],
            }
        }
    )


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


app.mount("/css", StaticFiles(directory=ROOT / "css"), name="css")
app.mount("/js", StaticFiles(directory=ROOT / "js"), name="js")


if __name__ == "__main__":
    import uvicorn

    from backend.db import load_env

    load_env()
    uvicorn.run(
        "backend.main:app",
        host=os.environ.get("APP_HOST", "0.0.0.0"),
        port=int(os.environ.get("APP_PORT", "8787")),
    )
