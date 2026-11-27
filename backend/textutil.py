"""Shared slug helper. Matches the slugs the reader already uses in the URL hash."""

from __future__ import annotations

import re
import unicodedata
from pathlib import Path


def slugify(text: str) -> str:
    """ASCII slug: lowercase, hyphenated, Vietnamese diacritics stripped."""
    s = unicodedata.normalize("NFD", text or "")
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = s.replace("đ", "d").replace("Đ", "d")
    s = s.lower()
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s or "item"


def unique_slug(base: str, used: set[str]) -> str:
    slug = base
    n = 2
    while slug in used:
        slug = f"{base}-{n}"
        n += 1
    used.add(slug)
    return slug


def humanize_stem(name: str) -> str:
    """Fallback display name from a folder or file stem."""
    stem = Path(name).stem
    return re.sub(r"\s+", " ", stem.replace("_", " ").replace("-", " ")).strip()
