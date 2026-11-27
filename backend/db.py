"""PostgreSQL engine and idempotent schema apply."""

from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine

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
    """Create tables, indexes, and the Ky pho category tree. Safe to run again."""
    engine = engine or get_engine()
    statements = split_sql(SCHEMA_PATH.read_text(encoding="utf-8"))
    with engine.begin() as conn:
        for statement in statements:
            conn.execute(text(statement))


def check_connection(engine: Engine | None = None) -> str:
    engine = engine or get_engine()
    with engine.connect() as conn:
        version = conn.execute(text("SELECT version()")).scalar_one()
    return str(version)
