from __future__ import annotations

import hashlib
import hmac
import logging
import os
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import Request
from sqlalchemy import text
from sqlalchemy.engine import Engine

from backend.db import get_engine

SESSION_COOKIE_NAME = "chesspress_admin_session"
SESSION_TTL = timedelta(days=14)
SESSION_REFRESH_INTERVAL = timedelta(minutes=5)
_PASSWORD_ITERATIONS = 600_000
_logger = logging.getLogger(__name__)


class AuthConfigurationError(RuntimeError):
    pass


def _session_secret() -> bytes:
    secret = os.environ.get("ADMIN_SESSION_SECRET", "").strip()
    if len(secret.encode("utf-8")) < 32:
        raise AuthConfigurationError("ADMIN_SESSION_SECRET must contain at least 32 characters")
    return secret.encode("utf-8")


def _token_fingerprint(token: str) -> str:
    return hmac.new(_session_secret(), token.encode("utf-8"), hashlib.sha256).hexdigest()


def hash_password(password: str) -> str:
    if len(password) < 12:
        raise ValueError("Password must contain at least 12 characters")
    salt = secrets.token_bytes(16)
    derived = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, _PASSWORD_ITERATIONS)
    return f"pbkdf2_sha256${_PASSWORD_ITERATIONS}${salt.hex()}${derived.hex()}"


def verify_password(password: str, password_hash: str) -> bool:
    try:
        algorithm, rounds, salt_hex, digest_hex = password_hash.split("$", 3)
        if algorithm != "pbkdf2_sha256":
            return False
        iterations = int(rounds)
        if not 100_000 <= iterations <= 2_000_000:
            return False
        expected = bytes.fromhex(digest_hex)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), iterations)
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(actual, expected)


def ensure_bootstrap_admin(engine: Engine | None = None) -> bool:
    engine = engine or get_engine()
    try:
        _session_secret()
    except AuthConfigurationError as error:
        _logger.warning("Admin authentication is unavailable: %s", error)
        return False
    username = os.environ.get("ADMIN_BOOTSTRAP_USERNAME", "").strip()
    password = os.environ.get("ADMIN_BOOTSTRAP_PASSWORD", "")
    display_name = os.environ.get("ADMIN_BOOTSTRAP_DISPLAY_NAME", "Administrator").strip() or "Administrator"
    with engine.begin() as conn:
        user_count = int(conn.execute(text("SELECT count(*) FROM admin_users")).scalar_one())
        if user_count:
            return False
        if not username and not password:
            _logger.warning("No admin account exists; configure ADMIN_BOOTSTRAP_USERNAME and ADMIN_BOOTSTRAP_PASSWORD to create one")
            return False
        if not username or not password:
            raise AuthConfigurationError("Set both ADMIN_BOOTSTRAP_USERNAME and ADMIN_BOOTSTRAP_PASSWORD")
        if len(username) > 64 or len(password) < 12:
            raise AuthConfigurationError("Bootstrap username must be at most 64 characters and password at least 12 characters")
        conn.execute(
            text("""INSERT INTO admin_users(username,display_name,role,is_active,password_hash)
                   VALUES(:username,:display_name,'admin',TRUE,:password_hash)
                   ON CONFLICT DO NOTHING"""),
            {"username": username, "display_name": display_name, "password_hash": hash_password(password)},
        )
        _logger.info("Created the initial Admin account from environment configuration")
        return True


def authenticate_user(username: str, password: str) -> dict[str, Any] | None:
    _session_secret()
    normalized = username.strip()
    with get_engine().connect() as conn:
        row = conn.execute(
            text("""SELECT id,username,display_name,role,is_active,password_hash
                   FROM admin_users WHERE lower(username)=lower(:username)"""),
            {"username": normalized},
        ).mappings().first()
    if not row or not row["is_active"] or not verify_password(password, row["password_hash"]):
        return None
    return {key: row[key] for key in ("id", "username", "display_name", "role")}


def create_session(user_id: int) -> str:
    token = secrets.token_urlsafe(48)
    fingerprint = _token_fingerprint(token)
    expires_at = datetime.now(timezone.utc) + SESSION_TTL
    with get_engine().begin() as conn:
        user = conn.execute(
            text("SELECT id FROM admin_users WHERE id=:id AND is_active=TRUE"), {"id": user_id}
        ).scalar_one_or_none()
        if user is None:
            raise AuthConfigurationError("The account is no longer active")
        conn.execute(
            text("INSERT INTO admin_sessions(user_id,token_hash,expires_at) VALUES(:user_id,:token_hash,:expires_at)"),
            {"user_id": user_id, "token_hash": fingerprint, "expires_at": expires_at},
        )
        conn.execute(text("UPDATE admin_users SET last_login_at=now() WHERE id=:id"), {"id": user_id})
    return token


def resolve_session(token: str | None) -> dict[str, Any] | None:
    if not token:
        return None
    fingerprint = _token_fingerprint(token)
    now = datetime.now(timezone.utc)
    engine = get_engine()
    with engine.connect() as conn:
        row = conn.execute(
            text("""SELECT u.id,u.username,u.display_name,u.role,s.expires_at,s.last_seen_at
                   FROM admin_sessions s JOIN admin_users u ON u.id=s.user_id
                   WHERE s.token_hash=:token_hash AND u.is_active=TRUE"""),
            {"token_hash": fingerprint},
        ).mappings().first()
    if not row or _as_utc_datetime(row["expires_at"]) <= now:
        return None

    last_seen_at = _as_utc_datetime(row["last_seen_at"])
    if last_seen_at <= now - SESSION_REFRESH_INTERVAL:
        with engine.begin() as conn:
            conn.execute(
                text("""UPDATE admin_sessions SET expires_at=:expires_at,last_seen_at=:now
                       WHERE token_hash=:token_hash AND expires_at>:now AND last_seen_at<=:refresh_before"""),
                {
                    "token_hash": fingerprint,
                    "expires_at": now + SESSION_TTL,
                    "now": now,
                    "refresh_before": now - SESSION_REFRESH_INTERVAL,
                },
            )
    return {key: row[key] for key in ("id", "username", "display_name", "role")}


def _as_utc_datetime(value: datetime | str) -> datetime:
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def revoke_session(token: str | None) -> None:
    if not token:
        return
    fingerprint = _token_fingerprint(token)
    with get_engine().begin() as conn:
        conn.execute(text("DELETE FROM admin_sessions WHERE token_hash=:token_hash"), {"token_hash": fingerprint})


def cookie_secure(request: Request | None = None) -> bool:
    setting = os.environ.get("ADMIN_COOKIE_SECURE", "auto").strip().lower()
    if setting in {"0", "false", "no", "off"}:
        return False

    if request:
        forwarded_proto = request.headers.get("x-forwarded-proto", "").split(",", 1)[0].strip().lower()
        if forwarded_proto in {"http", "https"}:
            return forwarded_proto == "https"
        return request.url.scheme.lower() == "https"
    return setting in {"1", "true", "yes", "on"}
