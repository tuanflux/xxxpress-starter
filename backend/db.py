"""PostgreSQL engine and idempotent schema apply."""

from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path
from typing import Any
from urllib.parse import quote

from sqlalchemy import create_engine, text
from sqlalchemy.engine import Connection, Engine

ROOT = Path(__file__).resolve().parent.parent
SCHEMA_PATH = Path(__file__).resolve().parent / "schema.sql"


def load_env() -> None:
    """Load project .env without overriding variables already set in the process."""
    path = ROOT / ".env"
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def split_sql(sql: str) -> list[str]:
    """Split a script on semicolons. Statements here do not contain nested semicolons."""
    statements: list[str] = []
    buffer: list[str] = []
    for line in sql.splitlines():
        if line.strip().startswith("--"):
            continue
        buffer.append(line)
        if line.rstrip().endswith(";"):
            statement = "\n".join(buffer).strip()
            statement = statement[:-1].strip()
            if statement:
                statements.append(statement)
            buffer = []
    tail = "\n".join(buffer).strip()
    if tail:
        statements.append(tail)
    return statements


@lru_cache(maxsize=1)
def get_engine() -> Engine:
    load_env()
    url = os.environ.get("DATABASE_URL", "").strip()
    if not url:
        raise RuntimeError("DATABASE_URL is missing. Copy .env.example to .env.")
    return create_engine(url, pool_pre_ping=True)


def apply_schema(engine: Engine | None = None) -> None:
    """Apply the schema and seed the Ky pho menu tree once."""
    engine = engine or get_engine()
    statements = split_sql(SCHEMA_PATH.read_text(encoding="utf-8"))
    with engine.begin() as conn:
        for statement in statements:
            conn.execute(text(statement))
        seed_kypho_menu_once(conn)
        seed_kypho_books_once(conn)


def seed_kypho_menu_once(conn: Connection) -> None:
    state = conn.execute(text(
        "SELECT seeded FROM site_menu_kypho_seed_state WHERE id=1 FOR UPDATE"
    )).scalar_one_or_none()
    if state is None or bool(state):
        return
    conn.execute(text("UPDATE site_menu_kypho_seed_state SET seeded=TRUE WHERE id=1"))

    root_id = conn.execute(text("""SELECT id FROM site_menu_items
        WHERE parent_id IS NULL AND (href='#/ky-pho' OR label='Kỳ phổ')
        ORDER BY CASE WHEN href='#/ky-pho' THEN 0 ELSE 1 END,sort_order,id LIMIT 1""")).scalar_one_or_none()
    if root_id is None:
        return

    categories = conn.execute(text("""SELECT id,parent_id,name,slug,sort_order,is_published
        FROM categories WHERE menu_group='ky_pho' ORDER BY sort_order,id""")).mappings().all()
    if not categories:
        return

    category_ids = {int(row["id"]) for row in categories}
    children_by_parent: dict[int | None, list[dict[str, Any]]] = {}
    for row in categories:
        source_parent = row["parent_id"]
        parent_id = int(source_parent) if source_parent is not None and int(source_parent) in category_ids else None
        children_by_parent.setdefault(parent_id, []).append(dict(row))

    existing = conn.execute(text("""SELECT id,source_category_id FROM site_menu_items
        WHERE source_category_id IS NOT NULL""")).mappings().all()
    menu_ids = {int(row["source_category_id"]): int(row["id"]) for row in existing}

    def insert_branch(category: dict, menu_parent_id: int, depth: int) -> None:
        if depth > 2:
            return
        source_id = int(category["id"])
        menu_id = menu_ids.get(source_id)
        if menu_id is None:
            menu_id = int(conn.execute(text("""INSERT INTO site_menu_items
                (parent_id,source_category_id,label,href,purpose,sort_order,is_published,is_clickable)
                VALUES(:parent_id,:source_category_id,:label,:href,:purpose,:sort_order,:is_published,TRUE)
                RETURNING id"""), {
                "parent_id": menu_parent_id,
                "source_category_id": source_id,
                "label": category["name"],
                "href": f"#/ky-pho/muc/{quote(str(category['slug']), safe='')}",
                "purpose": f"Danh mục Kỳ phổ: {category['slug']}",
                "sort_order": int(category["sort_order"]),
                "is_published": bool(category["is_published"]),
            }).scalar_one())
            menu_ids[source_id] = menu_id
        for child in children_by_parent.get(source_id, []):
            insert_branch(child, menu_id, depth + 1)

    for category in children_by_parent.get(None, []):
        insert_branch(category, int(root_id), 1)


def seed_kypho_books_once(conn: Connection) -> None:
    state = conn.execute(text(
        "SELECT seeded FROM site_menu_kypho_books_seed_state WHERE id=1 FOR UPDATE"
    )).scalar_one_or_none()
    if state is None or bool(state):
        return

    menu_rows = conn.execute(text(
        "SELECT id,parent_id,source_category_id FROM site_menu_items"
    )).mappings().all()
    parent_by_id = {
        int(row["id"]): int(row["parent_id"]) if row["parent_id"] is not None else None
        for row in menu_rows
    }
    category_menu_ids: dict[int, list[int]] = {}
    for row in menu_rows:
        if row["source_category_id"] is None:
            continue
        menu_id = int(row["id"])
        depth = 0
        current_id: int | None = menu_id
        ancestors: set[int] = set()
        while current_id is not None:
            if current_id in ancestors:
                raise RuntimeError("Cycle detected in the site menu while seeding books.")
            ancestors.add(current_id)
            depth += 1
            current_id = parent_by_id.get(current_id)
        if depth <= 2:
            category_menu_ids.setdefault(int(row["source_category_id"]), []).append(menu_id)

    books = conn.execute(text("""SELECT b.id,b.category_id,b.title,b.slug,b.sort_order,
            (SELECT c.slug FROM chapters c WHERE c.book_id=b.id AND c.is_published
                ORDER BY c.sort_order,c.id LIMIT 1) AS first_chapter_slug
        FROM books b JOIN categories cat ON cat.id=b.category_id
        WHERE cat.menu_group='ky_pho' AND b.is_published
          AND EXISTS(SELECT 1 FROM chapters c WHERE c.book_id=b.id AND c.is_published)
        ORDER BY cat.sort_order,cat.id,b.sort_order,b.id""")).mappings().all()
    existing = {
        (int(row["source_book_id"]), int(row["parent_id"]) if row["parent_id"] is not None else None)
        for row in conn.execute(text("""SELECT source_book_id,parent_id FROM site_menu_items
            WHERE source_book_id IS NOT NULL""")).mappings().all()
    }

    for book in books:
        book_id = int(book["id"])
        for menu_parent_id in category_menu_ids.get(int(book["category_id"]), []):
            key = (book_id, menu_parent_id)
            if key in existing:
                continue
            href = f"#/ky-pho/{quote(str(book['slug']), safe='')}/{quote(str(book['first_chapter_slug']), safe='')}"
            result = conn.execute(text("""INSERT INTO site_menu_items
                (parent_id,source_book_id,label,href,purpose,sort_order,is_published,is_clickable)
                VALUES(:parent_id,:source_book_id,:label,:href,:purpose,:sort_order,TRUE,TRUE)
                ON CONFLICT DO NOTHING"""), {
                "parent_id": menu_parent_id,
                "source_book_id": book_id,
                "label": book["title"],
                "href": href,
                "purpose": f"Sách Kỳ phổ: {book['slug']}",
                "sort_order": int(book["sort_order"]),
            })
            if result.rowcount:
                existing.add(key)

    conn.execute(text(
        "UPDATE site_menu_kypho_books_seed_state SET seeded=TRUE WHERE id=1"
    ))


def check_connection(engine: Engine | None = None) -> str:
    engine = engine or get_engine()
    with engine.connect() as conn:
        version = conn.execute(text("SELECT version()")).scalar_one()
    return str(version)
