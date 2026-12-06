from __future__ import annotations

from typing import Any
from urllib.parse import quote, urlsplit

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import text

from backend.db import get_engine

router = APIRouter(tags=["admin-content"])


class MenuItemPayload(BaseModel):
    label: str = Field(min_length=1, max_length=100)
    href: str = Field(default="", max_length=500)
    purpose: str = Field(default="", max_length=500)
    sort_order: int = Field(default=0, ge=0, le=100000)
    is_published: bool = True
    is_clickable: bool = True
    parent_id: int | None = Field(default=None, gt=0, strict=True)

    @field_validator("label", "href", "purpose")
    @classmethod
    def trim_text(cls, value: str) -> str:
        return value.strip()

    @model_validator(mode="after")
    def validate_menu_destination(self) -> MenuItemPayload:
        if not self.label:
            raise ValueError("Nhãn menu không được để trống.")
        if not self.is_clickable and self.href in {"", "#"}:
            self.href = "#"
            return self
        if not self.href:
            if self.is_clickable:
                raise ValueError("Đường dẫn là bắt buộc với mục có thể điều hướng.")
            self.href = "#"
            return self
        parts = urlsplit(self.href)
        if self.href.startswith("#/"):
            if parts.scheme or parts.netloc or self.href.startswith("#//"):
                raise ValueError("Menu routes must use a safe local hash path")
        elif self.href.startswith("/"):
            if self.href.startswith("//") or parts.scheme or parts.netloc:
                raise ValueError("Menu paths must be local and root-relative")
        elif parts.scheme != "https" or not parts.netloc:
            raise ValueError("Menu links must use a local path, a hash route, or HTTPS")
        return self


class CategoryImportPayload(BaseModel):
    category_id: int = Field(gt=0, strict=True)
    parent_id: int | None = Field(default=None, gt=0, strict=True)
    include_children: bool = True


class BookImportPayload(BaseModel):
    book_id: int = Field(gt=0, strict=True)
    parent_id: int | None = Field(default=None, gt=0, strict=True)
    is_published: bool = True


def _require_admin(request: Request) -> dict[str, Any]:
    user = getattr(request.state, "admin_user", None)
    if not user or user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Yêu cầu quyền quản trị viên.")
    return user


def _menu_rows(conn: Any) -> list[dict[str, Any]]:
    rows = conn.execute(text("""SELECT id,parent_id,label,href,purpose,sort_order,is_published,is_clickable
        FROM site_menu_items ORDER BY parent_id NULLS FIRST,sort_order,id""")).mappings().all()
    return [dict(row) for row in rows]


def _menu_tree(rows: list[dict[str, Any]], public_only: bool, include_ids: bool) -> list[dict[str, Any]]:
    children_by_parent: dict[int | None, list[dict[str, Any]]] = {}
    for row in rows:
        parent_id = int(row["parent_id"]) if row["parent_id"] is not None else None
        children_by_parent.setdefault(parent_id, []).append(row)
    for children in children_by_parent.values():
        children.sort(key=lambda row: (int(row["sort_order"]), int(row["id"])))

    def build(parent_id: int | None, depth: int, ancestors: frozenset[int]) -> list[dict[str, Any]]:
        result = []
        for row in children_by_parent.get(parent_id, []):
            item_id = int(row["id"])
            if public_only and not bool(row["is_published"]):
                continue
            if item_id in ancestors:
                raise HTTPException(status_code=500, detail="Phát hiện vòng lặp trong cấu trúc menu.")
            children = build(item_id, depth + 1, ancestors | {item_id})
            item = {
                "label": row["label"],
                "href": row["href"],
                "sort_order": int(row["sort_order"]),
                "is_published": bool(row["is_published"]),
                "is_clickable": bool(row["is_clickable"]),
                "depth": depth,
                "has_children": bool(children),
                "children": children,
            }
            if include_ids:
                item["purpose"] = row["purpose"]
                item["id"] = item_id
                item["parent_id"] = int(row["parent_id"]) if row["parent_id"] is not None else None
            result.append(item)
        return result

    return build(None, 0, frozenset())


def _find_menu_item(items: list[dict[str, Any]], item_id: int) -> dict[str, Any] | None:
    for item in items:
        if item.get("id") == item_id:
            return item
        found = _find_menu_item(item["children"], item_id)
        if found:
            return found
    return None


def _validate_menu_parent(conn: Any, item_id: int | None, parent_id: int | None) -> None:
    rows = conn.execute(text("SELECT id,parent_id FROM site_menu_items ORDER BY id FOR UPDATE")).mappings().all()
    parents = {
        int(row["id"]): int(row["parent_id"]) if row["parent_id"] is not None else None
        for row in rows
    }
    if item_id is not None and item_id not in parents:
        raise HTTPException(status_code=404, detail="Không tìm thấy mục menu.")
    if parent_id is not None and parent_id not in parents:
        raise HTTPException(status_code=422, detail="Menu cha không tồn tại.")
    if item_id is not None and parent_id == item_id:
        raise HTTPException(status_code=422, detail="Mục menu không thể là cha của chính nó.")

    children_by_parent: dict[int | None, list[int]] = {}
    for child_id, current_parent in parents.items():
        children_by_parent.setdefault(current_parent, []).append(child_id)

    subtree_height = 1
    if item_id is not None:
        def measure_subtree(node_id: int, ancestors: frozenset[int]) -> int:
            if node_id in ancestors:
                raise HTTPException(status_code=409, detail="Cấu trúc menu hiện tại có vòng lặp.")
            child_heights = [
                measure_subtree(child_id, ancestors | {node_id})
                for child_id in children_by_parent.get(node_id, [])
            ]
            return 1 + max(child_heights, default=0)

        subtree_height = measure_subtree(item_id, frozenset())

    parent_depth = 0
    current_id = parent_id
    visited: set[int] = set()
    while current_id is not None:
        if current_id == item_id:
            raise HTTPException(status_code=422, detail="Không thể tạo vòng lặp cha–con trong menu.")
        if current_id in visited:
            raise HTTPException(status_code=409, detail="Cấu trúc menu hiện tại có vòng lặp.")
        if current_id not in parents:
            raise HTTPException(status_code=422, detail="Menu cha không tồn tại.")
        visited.add(current_id)
        parent_depth += 1
        current_id = parents[current_id]

    if parent_depth + subtree_height > 3:
        raise HTTPException(status_code=422, detail="Menu chỉ hỗ trợ tối đa 3 cấp.")


def _admin_menu_item(conn: Any, item_id: int) -> dict[str, Any]:
    items = _menu_tree(_menu_rows(conn), public_only=False, include_ids=True)
    item = _find_menu_item(items, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy mục menu.")
    return item


def _kypho_books(conn: Any) -> list[dict[str, Any]]:
    rows = conn.execute(text("""SELECT b.id,b.title,b.slug,b.category_id,cat.name AS category_name,
            cat.slug AS category_slug,b.sort_order,b.is_published,
            (SELECT c.slug FROM chapters c WHERE c.book_id=b.id AND c.is_published
                ORDER BY c.sort_order,c.id LIMIT 1) AS first_chapter_slug,
            (SELECT count(DISTINCT cg.game_id) FROM chapters c
                JOIN chapter_games cg ON cg.chapter_id=c.id
                JOIN games g ON g.id=cg.game_id
                WHERE c.book_id=b.id AND c.is_published AND g.is_published AND g.deleted_at IS NULL)
                AS game_count,
            EXISTS(SELECT 1 FROM site_menu_items menu WHERE menu.source_book_id=b.id) AS is_imported
        FROM books b
        JOIN categories cat ON cat.id=b.category_id
        WHERE cat.menu_group='ky_pho'
        ORDER BY cat.sort_order,cat.id,b.sort_order,b.title,b.id""")).mappings().all()
    books = []
    for row in rows:
        href = ""
        if row["first_chapter_slug"]:
            href = f"#/ky-pho/{quote(str(row['slug']), safe='')}/{quote(str(row['first_chapter_slug']), safe='')}"
        books.append({
            "id": int(row["id"]),
            "title": row["title"],
            "slug": row["slug"],
            "category_id": int(row["category_id"]),
            "category_name": row["category_name"],
            "category_slug": row["category_slug"],
            "sort_order": int(row["sort_order"]),
            "is_published": bool(row["is_published"]),
            "first_chapter_slug": row["first_chapter_slug"],
            "game_count": int(row["game_count"] or 0),
            "href": href,
            "is_imported": bool(row["is_imported"]),
        })
    return books


def _kypho_category_tree(conn: Any) -> list[dict[str, Any]]:
    rows = conn.execute(text("""SELECT id,parent_id,name,slug,sort_order,is_active,is_published
        FROM categories WHERE menu_group='ky_pho' ORDER BY sort_order,id""")).mappings().all()
    imported_rows = conn.execute(text("""SELECT source_category_id FROM site_menu_items
        WHERE source_category_id IS NOT NULL""")).mappings().all()
    imported = {int(row["source_category_id"]) for row in imported_rows}
    category_ids = {int(row["id"]) for row in rows}
    children_by_parent: dict[int | None, list[dict[str, Any]]] = {}
    for row in rows:
        source_parent = row["parent_id"]
        parent_id = int(source_parent) if source_parent is not None and int(source_parent) in category_ids else None
        children_by_parent.setdefault(parent_id, []).append(dict(row))
    books_by_category: dict[int, list[dict[str, Any]]] = {}
    for book in _kypho_books(conn):
        books_by_category.setdefault(book["category_id"], []).append(book)

    visited: set[int] = set()

    def build(parent_id: int | None, depth: int, ancestors: frozenset[int]) -> list[dict[str, Any]]:
        result = []
        for row in children_by_parent.get(parent_id, []):
            category_id = int(row["id"])
            if category_id in ancestors:
                raise HTTPException(status_code=409, detail="Cây danh mục Kỳ phổ có vòng lặp.")
            visited.add(category_id)
            children = build(category_id, depth + 1, ancestors | {category_id})
            result.append({
                "id": category_id,
                "parent_id": int(row["parent_id"]) if row["parent_id"] is not None else None,
                "name": row["name"],
                "slug": row["slug"],
                "href": f"#/ky-pho/muc/{quote(str(row['slug']), safe='')}",
                "sort_order": int(row["sort_order"]),
                "is_active": bool(row["is_active"]),
                "is_published": bool(row["is_published"]),
                "depth": depth,
                "is_imported": category_id in imported,
                "books": books_by_category.get(category_id, []),
                "children": children,
            })
        return result

    tree = build(None, 0, frozenset())
    if len(visited) != len(rows):
        raise HTTPException(status_code=409, detail="Cây danh mục Kỳ phổ không hợp lệ.")
    return tree


@router.get("/api/menu/main")
def public_main_menu() -> dict[str, Any]:
    with get_engine().connect() as conn:
        rows = _menu_rows(conn)
    return {"items": _menu_tree(rows, public_only=True, include_ids=False)}


@router.get("/api/admin/menu-items")
def list_menu_items(request: Request) -> dict[str, Any]:
    _require_admin(request)
    with get_engine().connect() as conn:
        rows = _menu_rows(conn)
    return {"items": _menu_tree(rows, public_only=False, include_ids=True)}


@router.get("/api/admin/menu-categories")
def list_kypho_categories(request: Request) -> dict[str, Any]:
    _require_admin(request)
    with get_engine().connect() as conn:
        categories = _kypho_category_tree(conn)
    return {"categories": categories}


@router.get("/api/admin/menu-books")
def list_kypho_books(request: Request) -> dict[str, Any]:
    _require_admin(request)
    with get_engine().connect() as conn:
        books = _kypho_books(conn)
    return {"books": books}


@router.post("/api/admin/menu-items/import-books", status_code=201)
def import_kypho_book(payload: BookImportPayload, request: Request) -> dict[str, Any]:
    _require_admin(request)
    with get_engine().begin() as conn:
        _validate_menu_parent(conn, None, payload.parent_id)
        book = conn.execute(text("""SELECT b.id,b.title,b.slug,b.sort_order,
                (SELECT c.slug FROM chapters c WHERE c.book_id=b.id AND c.is_published
                    ORDER BY c.sort_order,c.id LIMIT 1) AS first_chapter_slug
            FROM books b JOIN categories cat ON cat.id=b.category_id
            WHERE b.id=:book_id AND cat.menu_group='ky_pho'"""),
            {"book_id": payload.book_id}).mappings().first()
        if book is None:
            raise HTTPException(status_code=404, detail="Không tìm thấy sách trong thư viện Kỳ phổ.")
        if not book["first_chapter_slug"]:
            raise HTTPException(
                status_code=409,
                detail="Sách chưa có chương công khai để mở. Hãy xuất bản ít nhất một chương trước khi thêm vào menu.",
            )
        duplicate = conn.execute(text("""SELECT id FROM site_menu_items
            WHERE source_book_id=:book_id AND parent_id IS NOT DISTINCT FROM :parent_id"""),
            {"book_id": payload.book_id, "parent_id": payload.parent_id}).scalar_one_or_none()
        if duplicate is not None:
            raise HTTPException(
                status_code=409,
                detail="Sách này đã có trong menu cha đã chọn. Hãy chọn menu cha khác.",
            )
        href = f"#/ky-pho/{quote(str(book['slug']), safe='')}/{quote(str(book['first_chapter_slug']), safe='')}"
        item_id = conn.execute(text("""INSERT INTO site_menu_items
            (parent_id,source_book_id,label,href,purpose,sort_order,is_published,is_clickable)
            VALUES(:parent_id,:book_id,:label,:href,:purpose,:sort_order,:is_published,TRUE)
            RETURNING id"""), {
            "parent_id": payload.parent_id,
            "book_id": payload.book_id,
            "label": book["title"],
            "href": href,
            "purpose": f"Sách Kỳ phổ: {book['slug']}",
            "sort_order": int(book["sort_order"]),
            "is_published": payload.is_published,
        }).scalar_one()
        item = _admin_menu_item(conn, int(item_id))
    return {"item": item}


@router.post("/api/admin/menu-items/import-categories", status_code=201)
def import_kypho_category(payload: CategoryImportPayload, request: Request) -> dict[str, Any]:
    _require_admin(request)
    with get_engine().begin() as conn:
        _validate_menu_parent(conn, None, payload.parent_id)
        category_rows = conn.execute(text("""SELECT id,parent_id,name,slug,sort_order,is_published
            FROM categories WHERE menu_group='ky_pho' ORDER BY sort_order,id""")).mappings().all()
        categories = {int(row["id"]): dict(row) for row in category_rows}
        selected = categories.get(payload.category_id)
        if selected is None:
            raise HTTPException(status_code=404, detail="Không tìm thấy danh mục Kỳ phổ.")

        children_by_parent: dict[int | None, list[int]] = {}
        for row in category_rows:
            source_parent = row["parent_id"]
            parent_id = int(source_parent) if source_parent is not None and int(source_parent) in categories else None
            children_by_parent.setdefault(parent_id, []).append(int(row["id"]))

        branch: list[tuple[int, int]] = []

        def collect(category_id: int, depth: int, ancestors: frozenset[int]) -> None:
            if category_id in ancestors:
                raise HTTPException(status_code=409, detail="Cây danh mục Kỳ phổ có vòng lặp.")
            branch.append((category_id, depth))
            if payload.include_children:
                for child_id in children_by_parent.get(category_id, []):
                    collect(child_id, depth + 1, ancestors | {category_id})

        collect(payload.category_id, 0, frozenset())
        menu_parents = {
            int(row["id"]): int(row["parent_id"]) if row["parent_id"] is not None else None
            for row in conn.execute(text("SELECT id,parent_id FROM site_menu_items")).mappings().all()
        }
        parent_depth = 0
        current_id = payload.parent_id
        visited: set[int] = set()
        while current_id is not None:
            if current_id in visited:
                raise HTTPException(status_code=409, detail="Cấu trúc menu hiện tại có vòng lặp.")
            visited.add(current_id)
            parent_depth += 1
            current_id = menu_parents[current_id]
        category_height = max(depth for _category_id, depth in branch) + 1
        if parent_depth + category_height > 3:
            raise HTTPException(status_code=422, detail="Menu chỉ hỗ trợ tối đa 3 cấp.")

        existing_rows = conn.execute(text("""SELECT id,source_category_id,parent_id FROM site_menu_items
            WHERE source_category_id IS NOT NULL""")).mappings().all()
        menu_ids = {
            (
                int(row["source_category_id"]),
                int(row["parent_id"]) if row["parent_id"] is not None else None,
            ): int(row["id"])
            for row in existing_rows
        }
        if (payload.category_id, payload.parent_id) in menu_ids:
            raise HTTPException(
                status_code=409,
                detail="Danh mục này đã có trong menu cha đã chọn. Hãy chọn menu cha khác.",
            )

        imported_count = 0
        branch_by_parent: dict[int | None, list[int]] = {}
        branch_ids = {category_id for category_id, _depth in branch}
        for category_id, _depth in branch:
            source_parent = categories[category_id]["parent_id"]
            parent_category_id = int(source_parent) if source_parent is not None and int(source_parent) in branch_ids else None
            if category_id != payload.category_id:
                branch_by_parent.setdefault(parent_category_id, []).append(category_id)

        def create_branch(category_id: int, menu_parent_id: int | None, depth: int) -> int:
            nonlocal imported_count
            menu_key = (category_id, menu_parent_id)
            menu_id = menu_ids.get(menu_key)
            if menu_id is None:
                category = categories[category_id]
                menu_id = int(conn.execute(text("""INSERT INTO site_menu_items
                    (parent_id,source_category_id,label,href,purpose,sort_order,is_published,is_clickable)
                    VALUES(:parent_id,:source_category_id,:label,:href,:purpose,:sort_order,:is_published,TRUE)
                    RETURNING id"""), {
                    "parent_id": menu_parent_id,
                    "source_category_id": category_id,
                    "label": category["name"],
                    "href": f"#/ky-pho/muc/{quote(str(category['slug']), safe='')}",
                    "purpose": f"Danh mục Kỳ phổ: {category['slug']}",
                    "sort_order": int(category["sort_order"]),
                    "is_published": bool(category["is_published"]),
                }).scalar_one())
                menu_ids[menu_key] = menu_id
                imported_count += 1
            for child_id in branch_by_parent.get(category_id, []):
                create_branch(child_id, menu_id, depth + 1)
            return menu_id

        root_menu_id = create_branch(payload.category_id, payload.parent_id, 0)
        item = _admin_menu_item(conn, root_menu_id)
    return {"item": item, "imported_count": imported_count}


@router.post("/api/admin/menu-items", status_code=201)
def create_menu_item(payload: MenuItemPayload, request: Request) -> dict[str, Any]:
    _require_admin(request)
    with get_engine().begin() as conn:
        _validate_menu_parent(conn, None, payload.parent_id)
        item_id = conn.execute(text("""INSERT INTO site_menu_items
            (parent_id,label,href,purpose,sort_order,is_published,is_clickable)
            VALUES(:parent_id,:label,:href,:purpose,:sort_order,:is_published,:is_clickable)
            RETURNING id"""), payload.model_dump()).scalar_one()
        item = _admin_menu_item(conn, int(item_id))
    return {"item": item}


@router.put("/api/admin/menu-items/{item_id}")
def update_menu_item(item_id: int, payload: MenuItemPayload, request: Request) -> dict[str, Any]:
    _require_admin(request)
    with get_engine().begin() as conn:
        _validate_menu_parent(conn, item_id, payload.parent_id)
        conn.execute(text("""UPDATE site_menu_items SET parent_id=:parent_id,label=:label,href=:href,
            purpose=:purpose,sort_order=:sort_order,is_published=:is_published,is_clickable=:is_clickable,
            updated_at=now() WHERE id=:id"""), {**payload.model_dump(), "id": item_id})
        item = _admin_menu_item(conn, item_id)
    return {"item": item}


@router.patch("/api/admin/menu-items/{item_id}/publish")
def publish_menu_item(item_id: int, payload: dict[str, bool], request: Request) -> dict[str, Any]:
    _require_admin(request)
    if set(payload) != {"is_published"} or not isinstance(payload["is_published"], bool):
        raise HTTPException(status_code=422, detail="is_published phải là true hoặc false.")
    with get_engine().begin() as conn:
        result = conn.execute(text("""UPDATE site_menu_items SET is_published=:is_published,updated_at=now()
            WHERE id=:id"""), {"id": item_id, "is_published": payload["is_published"]})
        if result.rowcount != 1:
            raise HTTPException(status_code=404, detail="Không tìm thấy mục menu.")
        item = _admin_menu_item(conn, item_id)
    return {"item": item}


@router.delete("/api/admin/menu-items/{item_id}")
def delete_menu_item(item_id: int, request: Request) -> dict[str, bool]:
    _require_admin(request)
    with get_engine().begin() as conn:
        result = conn.execute(text("DELETE FROM site_menu_items WHERE id=:id"), {"id": item_id})
    if result.rowcount != 1:
        raise HTTPException(status_code=404, detail="Không tìm thấy mục menu.")
    return {"deleted": True}
