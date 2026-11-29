"""Vietnamese names for Xiangqi events and round labels.

Layer 1 reads backend/data/events_dict.json. Layer 2 rewrites known
competition phrases when a later crawl meets an unknown title. The Chinese
form stays in events.name_cn so the converter can find the same row again.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine

from backend.db import apply_schema, get_engine

DATA_PATH = Path(__file__).resolve().parent.parent / "data" / "events_dict.json"
_CJK = re.compile(r"[\u3400-\u9fff]")
_YEAR = re.compile(r"(\d{4})年")
_ROUND = re.compile(r"^(?:第)?(\d+)轮(?:(\d+)台)?(?:(\d+)局)?$")

# Longer phrases first so a short token does not eat part of a longer one.
_PHRASES = (
    ("全国象棋个人赛", "base", "Giải Vô địch Cá nhân Trung Quốc"),
    ("象棋公开赛", "base", "Giải Cờ tướng Mở rộng"),
    ("甲级联赛", "base", "Giáp Cấp Liên Tái"),
    ("半决赛", "stage", "Bán kết"),
    ("决赛", "stage", "Chung kết"),
    ("预赛", "stage", "Vòng loại"),
    ("男子组", "group", "Bảng Nam"),
    ("女子组", "group", "Bảng Nữ"),
    ("杯", "tail", "Cúp"),
)


def _load() -> dict[str, str]:
    if not DATA_PATH.is_file():
        return {}
    payload = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    found: dict[str, str] = {}
    if not isinstance(payload, list):
        return found
    for entry in payload:
        zh = str(entry.get("zh") or "").strip()
        vi = str(entry.get("vi") or "").strip()
        if zh and vi:
            found[zh] = vi
    return found


def _fallback(zh: str) -> str:
    year = ""
    rest = zh.strip()
    matched = _YEAR.search(rest)
    if matched and matched.start() == 0:
        year = matched.group(1)
        rest = rest[matched.end():]
    roles: dict[str, str] = {}
    for token, role, label in _PHRASES:
        if token in rest:
            rest = rest.replace(token, " ", 1)
            roles.setdefault(role, label)
    base = roles.get("base")
    if not base:
        return zh
    label = f"{base} {year}".strip() if year else base
    group = roles.get("group")
    stage = roles.get("stage")
    if group and stage:
        label = f"{label} - {group} ({stage})"
    elif group or stage:
        label = f"{label} - {group or stage}"
    if roles.get("tail") and "Cúp" not in label:
        label = f"Cúp {label}"
    return re.sub(r"\s+", " ", label).strip()


def translate_event(name: str) -> dict[str, Any]:
    """Resolve one Chinese event title. Dictionary hits are verified."""
    zh = (name or "").strip()
    if not zh:
        return {"zh": "", "name_vi": "", "verified": False}
    vi = _load().get(zh)
    if vi:
        return {"zh": zh, "name_vi": vi, "verified": True}
    if _CJK.search(zh):
        return {"zh": zh, "name_vi": _fallback(zh), "verified": False}
    return {"zh": zh, "name_vi": zh, "verified": False}


def translate_round(value: str | None) -> str:
    """Turn 5轮1台2局 into Vòng 5 - Bàn 1 - Ván 2. Unknown text is unchanged."""
    text_value = (value or "").strip()
    matched = _ROUND.match(text_value)
    if not matched:
        return text_value
    parts = [f"Vòng {int(matched.group(1))}"]
    if matched.group(2):
        parts.append(f"Bàn {int(matched.group(2))}")
    if matched.group(3):
        parts.append(f"Ván {int(matched.group(3))}")
    return " - ".join(parts)


def chinese_event(name: str, name_cn: str | None, aliases: Any) -> str:
    """Prefer a stored Chinese title over a name that was already translated."""
    stored = (name_cn or "").strip()
    if _CJK.search(stored):
        return stored
    for alias in aliases if isinstance(aliases, list) else []:
        text_value = str(alias or "").strip()
        if _CJK.search(text_value):
            return text_value
    if _CJK.search(name or ""):
        return name.strip()
    return (name or "").strip()


def _ensure_slug(conn: Connection, table: str, current: str | None) -> str:
    from backend.importers.xq01_converter import PUBLIC_SLUG, allocate_public_slug

    if current and PUBLIC_SLUG.fullmatch(current):
        return current
    return allocate_public_slug(conn, table)


def sync_events(engine: Engine) -> list[dict[str, str]]:
    """Fill Vietnamese event names and public slugs. Chinese titles are kept."""
    apply_schema(engine)
    report: list[dict[str, str]] = []
    with engine.begin() as conn:
        rows = conn.execute(
            text("SELECT id, name, name_cn, aliases, slug FROM events ORDER BY id")
        ).mappings().all()
        for row in rows:
            zh = chinese_event(str(row["name"] or ""), row["name_cn"], row["aliases"])
            info = translate_event(zh)
            aliases = list(row["aliases"]) if isinstance(row["aliases"], list) else []
            if zh and zh not in aliases:
                aliases.append(zh)
            slug = _ensure_slug(conn, "events", row["slug"])
            conn.execute(
                text(
                    """
                    UPDATE events
                    SET name = :name,
                        name_cn = :name_cn,
                        name_verified = :verified,
                        slug = :slug,
                        aliases = CAST(:aliases AS jsonb)
                    WHERE id = :id
                    """
                ),
                {
                    "id": row["id"],
                    "name": info["name_vi"] or zh,
                    "name_cn": zh,
                    "verified": bool(info["verified"]),
                    "slug": slug,
                    "aliases": json.dumps(aliases, ensure_ascii=False),
                },
            )
            report.append({"name_cn": zh, "name": info["name_vi"] or zh, "slug": slug})
        players = conn.execute(text("SELECT id, slug FROM players ORDER BY id")).mappings().all()
        for row in players:
            slug = _ensure_slug(conn, "players", row["slug"])
            if slug != (row["slug"] or ""):
                conn.execute(
                    text("UPDATE players SET slug = :slug WHERE id = :id"),
                    {"id": row["id"], "slug": slug},
                )
    return report


def main() -> int:
    rows = sync_events(get_engine())
    for row in rows:
        print(f"{row['name_cn']} -> {row['name']}")
    print(f"events={len(rows)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
