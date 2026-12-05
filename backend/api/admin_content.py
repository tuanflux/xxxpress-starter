from __future__ import annotations

from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import text

from backend.db import get_engine

router = APIRouter(tags=["admin-content"])


class MenuItemPayload(BaseModel):
    label: str = Field(min_length=1, max_length=100)
    href: str = Field(min_length=2, max_length=500)
    purpose: str = Field(default="", max_length=500)
    sort_order: int = Field(default=0, ge=0, le=100000)
    is_published: bool = True

    @field_validator("label", "href", "purpose")
    @classmethod
    def trim_text(cls, value: str) -> str:
        return value.strip()

    @field_validator("href")
    @classmethod
    def validate_href(cls, value: str) -> str:
        parts = urlsplit(value)
        if value.startswith("#/"):
            if parts.scheme or parts.netloc or value.startswith("#//"):
                raise ValueError("Menu routes must use a safe local hash path")
        elif value.startswith("/"):
            if value.startswith("//") or parts.scheme or parts.netloc:
                raise ValueError("Menu paths must be local and root-relative")
        elif parts.scheme != "https" or not parts.netloc:
            raise ValueError("Menu links must use a local path, a hash route, or HTTPS")
        return value


def _require_admin(request: Request) -> dict[str, Any]:
    user = getattr(request.state, "admin_user", None)
    if not user or user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Yêu cầu quyền quản trị viên.")
    return user


def _menu_item(row: Any) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "label": row["label"],
        "href": row["href"],
        "purpose": row["purpose"],
        "sort_order": int(row["sort_order"]),
        "is_published": bool(row["is_published"]),
    }


@router.get("/api/menu/main")
def public_main_menu() -> dict[str, Any]:
    with get_engine().connect() as conn:
        rows = conn.execute(text("""SELECT label,href
            FROM site_menu_items WHERE is_published=TRUE ORDER BY sort_order,id""")).mappings().all()
    return {"items": [dict(row) for row in rows]}


@router.get("/api/admin/menu-items")
def list_menu_items(request: Request) -> dict[str, Any]:
    _require_admin(request)
    with get_engine().connect() as conn:
        rows = conn.execute(text("""SELECT id,label,href,purpose,sort_order,is_published
            FROM site_menu_items ORDER BY sort_order,id""")).mappings().all()
    return {"items": [_menu_item(row) for row in rows]}


@router.post("/api/admin/menu-items", status_code=201)
def create_menu_item(payload: MenuItemPayload, request: Request) -> dict[str, Any]:
    _require_admin(request)
    if not payload.label or not payload.href:
        raise HTTPException(status_code=422, detail="Nhãn và đường dẫn là bắt buộc.")
    with get_engine().begin() as conn:
        row = conn.execute(text("""INSERT INTO site_menu_items(label,href,purpose,sort_order,is_published)
            VALUES(:label,:href,:purpose,:sort_order,:is_published)
            RETURNING id,label,href,purpose,sort_order,is_published"""), payload.model_dump()).mappings().one()
    return {"item": _menu_item(row)}


@router.put("/api/admin/menu-items/{item_id}")
def update_menu_item(item_id: int, payload: MenuItemPayload, request: Request) -> dict[str, Any]:
    _require_admin(request)
    if not payload.label or not payload.href:
        raise HTTPException(status_code=422, detail="Nhãn và đường dẫn là bắt buộc.")
    with get_engine().begin() as conn:
        row = conn.execute(text("""UPDATE site_menu_items SET label=:label,href=:href,purpose=:purpose,
            sort_order=:sort_order,is_published=:is_published,updated_at=now()
            WHERE id=:id RETURNING id,label,href,purpose,sort_order,is_published"""), {
            **payload.model_dump(), "id": item_id,
        }).mappings().first()
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy mục menu.")
    return {"item": _menu_item(row)}


@router.patch("/api/admin/menu-items/{item_id}/publish")
def publish_menu_item(item_id: int, payload: dict[str, bool], request: Request) -> dict[str, Any]:
    _require_admin(request)
    if set(payload) != {"is_published"} or not isinstance(payload["is_published"], bool):
        raise HTTPException(status_code=422, detail="is_published phải là true hoặc false.")
    with get_engine().begin() as conn:
        row = conn.execute(text("""UPDATE site_menu_items SET is_published=:is_published,updated_at=now()
            WHERE id=:id RETURNING id,label,href,purpose,sort_order,is_published"""), {
            "id": item_id, "is_published": payload["is_published"],
        }).mappings().first()
    if not row:
        raise HTTPException(status_code=404, detail="Không tìm thấy mục menu.")
    return {"item": _menu_item(row)}


@router.delete("/api/admin/menu-items/{item_id}")
def delete_menu_item(item_id: int, request: Request) -> dict[str, bool]:
    _require_admin(request)
    with get_engine().begin() as conn:
        result = conn.execute(text("DELETE FROM site_menu_items WHERE id=:id"), {"id": item_id})
    if result.rowcount != 1:
        raise HTTPException(status_code=404, detail="Không tìm thấy mục menu.")
    return {"deleted": True}
