from __future__ import annotations

import threading
import time
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from backend.db import get_engine
from backend.services.admin_auth import (
    AuthConfigurationError,
    SESSION_COOKIE_NAME,
    SESSION_TTL,
    authenticate_user,
    cookie_secure,
    create_session,
    hash_password,
    revoke_session,
)

router = APIRouter(tags=["admin-auth"])
_login_guard = threading.Lock()
_login_attempts: dict[str, tuple[int, float]] = {}
_LOGIN_WINDOW_SECONDS = 300
_LOGIN_MAX_ATTEMPTS = 10


class LoginPayload(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=1024)


class UserCreatePayload(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    display_name: str = Field(min_length=1, max_length=120)
    role: Literal["admin", "editor", "viewer"]
    is_active: bool = True
    password: str = Field(min_length=12, max_length=1024)

    @field_validator("username", "display_name")
    @classmethod
    def trim_required_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Value cannot be empty")
        return value


class UserUpdatePayload(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=120)
    role: Literal["admin", "editor", "viewer"] | None = None
    is_active: bool | None = None

    @field_validator("display_name")
    @classmethod
    def trim_display_name(cls, value: str | None) -> str | None:
        if value is None:
            raise ValueError("Display name cannot be null")
        value = value.strip()
        if not value:
            raise ValueError("Display name cannot be empty")
        return value

    @field_validator("role", "is_active")
    @classmethod
    def reject_null_updates(cls, value: Any) -> Any:
        if value is None:
            raise ValueError("Update values cannot be null")
        return value


class PasswordPayload(BaseModel):
    password: str = Field(min_length=12, max_length=1024)


def _attempt_key(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _check_login_rate(key: str) -> None:
    now = time.monotonic()
    with _login_guard:
        attempts, started = _login_attempts.get(key, (0, now))
        if now - started >= _LOGIN_WINDOW_SECONDS:
            attempts, started = 0, now
        if attempts >= _LOGIN_MAX_ATTEMPTS:
            raise HTTPException(status_code=429, detail="Quá nhiều lần đăng nhập thất bại. Hãy thử lại sau vài phút.")
        _login_attempts[key] = (attempts, started)


def _record_login_failure(key: str) -> None:
    now = time.monotonic()
    with _login_guard:
        attempts, started = _login_attempts.get(key, (0, now))
        if now - started >= _LOGIN_WINDOW_SECONDS:
            attempts, started = 0, now
        _login_attempts[key] = (attempts + 1, started)
        if len(_login_attempts) > 2048:
            expired = [item for item, (_, timestamp) in _login_attempts.items() if now - timestamp >= _LOGIN_WINDOW_SECONDS]
            for item in expired:
                _login_attempts.pop(item, None)


def _clear_login_failures(key: str) -> None:
    with _login_guard:
        _login_attempts.pop(key, None)


def _public_user(row: Any) -> dict[str, Any]:
    def as_iso(value: Any) -> str | None:
        return value.isoformat() if hasattr(value, "isoformat") else str(value) if value else None

    return {
        "id": int(row["id"]),
        "username": row["username"],
        "display_name": row["display_name"],
        "role": row["role"],
        "is_active": bool(row["is_active"]),
        "created_at": as_iso(row["created_at"]),
        "last_login_at": as_iso(row["last_login_at"]),
    }


def _require_admin(request: Request) -> dict[str, Any]:
    user = getattr(request.state, "admin_user", None)
    if not user or user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Yêu cầu quyền quản trị viên.")
    return user


def _lock_admin_accounts(conn: Any) -> None:
    conn.execute(text("SELECT id FROM admin_users ORDER BY id FOR UPDATE")).all()


def _active_admin_count(conn: Any) -> int:
    return int(conn.execute(text("SELECT count(*) FROM admin_users WHERE role='admin' AND is_active=TRUE")).scalar_one())


@router.post("/api/admin/auth/login")
def login(payload: LoginPayload, request: Request, response: Response) -> dict[str, Any]:
    key = _attempt_key(request)
    _check_login_rate(key)
    try:
        user = authenticate_user(payload.username, payload.password)
    except AuthConfigurationError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    if not user:
        _record_login_failure(key)
        raise HTTPException(status_code=401, detail="Tên đăng nhập hoặc mật khẩu không đúng.")
    _clear_login_failures(key)
    try:
        token = create_session(int(user["id"]))
    except AuthConfigurationError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=int(SESSION_TTL.total_seconds()),
        httponly=True,
        secure=cookie_secure(request),
        samesite="lax",
        path="/",
    )
    return {"user": user}


@router.post("/api/admin/auth/logout")
def logout(request: Request, response: Response) -> dict[str, bool]:
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if token:
        try:
            revoke_session(token)
        except AuthConfigurationError:
            pass
    response.delete_cookie(SESSION_COOKIE_NAME, path="/", httponly=True, secure=cookie_secure(request), samesite="lax")
    return {"ok": True}


@router.get("/api/admin/auth/me")
def session_user(request: Request) -> dict[str, Any]:
    user = getattr(request.state, "admin_user", None)
    if not user:
        raise HTTPException(status_code=401, detail="Authentication required")
    return {"user": user}


@router.get("/api/admin/users")
def list_users(request: Request) -> dict[str, Any]:
    _require_admin(request)
    with get_engine().connect() as conn:
        rows = conn.execute(text("""SELECT id,username,display_name,role,is_active,created_at,last_login_at
            FROM admin_users ORDER BY created_at,id""")).mappings().all()
    return {"items": [_public_user(row) for row in rows]}


@router.post("/api/admin/users", status_code=201)
def create_user(payload: UserCreatePayload, request: Request) -> dict[str, Any]:
    _require_admin(request)
    username = payload.username.strip().lower()
    try:
        with get_engine().begin() as conn:
            row = conn.execute(text("""INSERT INTO admin_users(username,display_name,role,is_active,password_hash)
                VALUES(:username,:display_name,:role,:is_active,:password_hash)
                RETURNING id,username,display_name,role,is_active,created_at,last_login_at"""), {
                "username": username,
                "display_name": payload.display_name.strip(),
                "role": payload.role,
                "is_active": payload.is_active,
                "password_hash": hash_password(payload.password),
            }).mappings().one()
    except IntegrityError as error:
        raise HTTPException(status_code=409, detail="Tên đăng nhập đã tồn tại.") from error
    return {"user": _public_user(row)}


@router.put("/api/admin/users/{user_id}")
def update_user(user_id: int, payload: UserUpdatePayload, request: Request) -> dict[str, Any]:
    actor = _require_admin(request)
    updates = payload.model_dump(exclude_unset=True)
    if not updates:
        raise HTTPException(status_code=422, detail="Cần ít nhất một trường để cập nhật.")
    assignments = ",".join(f"{field}=:{field}" for field in updates)
    updates["user_id"] = user_id
    with get_engine().begin() as conn:
        _lock_admin_accounts(conn)
        current = conn.execute(text("SELECT id,role,is_active FROM admin_users WHERE id=:user_id FOR UPDATE"), updates).mappings().first()
        if not current:
            raise HTTPException(status_code=404, detail="Không tìm thấy tài khoản.")
        next_role = updates.get("role", current["role"])
        next_active = updates.get("is_active", current["is_active"])
        if int(actor["id"]) == user_id and not next_active:
            raise HTTPException(status_code=409, detail="Không thể tự vô hiệu hóa tài khoản đang đăng nhập.")
        if current["role"] == "admin" and current["is_active"] and (next_role != "admin" or not next_active):
            if _active_admin_count(conn) <= 1:
                raise HTTPException(status_code=409, detail="Không thể vô hiệu hóa hoặc hạ quyền quản trị viên cuối cùng.")
        row = conn.execute(text(f"""UPDATE admin_users SET {assignments},updated_at=now()
            WHERE id=:user_id
            RETURNING id,username,display_name,role,is_active,created_at,last_login_at"""), updates).mappings().one()
    return {"user": _public_user(row)}


@router.post("/api/admin/users/{user_id}/password")
def reset_password(user_id: int, payload: PasswordPayload, request: Request) -> dict[str, bool]:
    _require_admin(request)
    with get_engine().begin() as conn:
        result = conn.execute(text("UPDATE admin_users SET password_hash=:password_hash,updated_at=now() WHERE id=:id"), {
            "password_hash": hash_password(payload.password), "id": user_id,
        })
        if result.rowcount != 1:
            raise HTTPException(status_code=404, detail="Không tìm thấy tài khoản.")
        conn.execute(text("DELETE FROM admin_sessions WHERE user_id=:id"), {"id": user_id})
    return {"updated": True}


@router.delete("/api/admin/users/{user_id}")
def delete_user(user_id: int, request: Request) -> dict[str, bool]:
    actor = _require_admin(request)
    if int(actor["id"]) == user_id:
        raise HTTPException(status_code=409, detail="Không thể xóa tài khoản đang đăng nhập.")
    with get_engine().begin() as conn:
        _lock_admin_accounts(conn)
        current = conn.execute(text("SELECT id,role,is_active FROM admin_users WHERE id=:id FOR UPDATE"), {"id": user_id}).mappings().first()
        if not current:
            raise HTTPException(status_code=404, detail="Không tìm thấy tài khoản.")
        if current["role"] == "admin" and current["is_active"] and _active_admin_count(conn) <= 1:
            raise HTTPException(status_code=409, detail="Không thể xóa quản trị viên cuối cùng đang hoạt động.")
        conn.execute(text("DELETE FROM admin_users WHERE id=:id"), {"id": user_id})
    return {"deleted": True}
