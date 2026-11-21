"""
Xiangqi library API.

Scans Datas/ once at startup, caches book/chapter metadata in RAM,
and serves chapter JSON only by slug lookup (no path traversal, Datas is not public).
"""

from __future__ import annotations

import json
import re
import unicodedata
from pathlib import Path
from threading import Lock
from typing import Any

from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parent.parent
DATAS_DIR = ROOT / "Datas"

# In-memory catalog. Maps slugs to metadata and resolved Path objects that
# never leave this process.
_CACHE: dict[str, Any] = {"books": [], "by_slug": {}}
_LOCK = Lock()

@asynccontextmanager
async def lifespan(_app: FastAPI):
    refresh_cache()
    yield


app = FastAPI(title="Xiangqi Ky Pho API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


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


def load_info(book_dir: Path) -> dict[str, Any]:
    info_path = book_dir / "info.json"
    if not info_path.is_file():
        return {}
    try:
        data = json.loads(info_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def scan_datas() -> dict[str, Any]:
    """Walk Datas/<book>/*.json and build a slug catalog."""
    books: list[dict[str, Any]] = []
    by_slug: dict[str, dict[str, Any]] = {}
    book_slugs: set[str] = set()

    if not DATAS_DIR.is_dir():
        return {"books": books, "by_slug": by_slug}

    for book_dir in sorted(p for p in DATAS_DIR.iterdir() if p.is_dir()):
        info = load_info(book_dir)
        book_slug = unique_slug(slugify(info.get("title") or book_dir.name), book_slugs)
        chapter_slugs: set[str] = set()
        chapters_meta: list[dict[str, Any]] = []
        chapter_files: dict[str, Path] = {}

        json_files = sorted(
            p for p in book_dir.iterdir() if p.is_file() and p.suffix.lower() == ".json" and p.name.lower() != "info.json"
        )
        mapping = info.get("chapters") if isinstance(info.get("chapters"), dict) else {}

        for chapter_path in json_files:
            display = mapping.get(chapter_path.name) or humanize_stem(chapter_path.name)
            ch_slug = unique_slug(slugify(str(display) or chapter_path.stem), chapter_slugs)
            chapters_meta.append({"slug": ch_slug, "title": str(display)})
            chapter_files[ch_slug] = chapter_path.resolve()

        book_public = {
            "slug": book_slug,
            "title": str(info.get("title") or humanize_stem(book_dir.name)),
            "description": str(info.get("description") or ""),
            "cover": bool(info.get("cover")),
            "chapterCount": len(chapters_meta),
            "chapters": chapters_meta,
        }
        books.append(book_public)
        by_slug[book_slug] = {
            "public": book_public,
            "files": chapter_files,
        }

    return {"books": books, "by_slug": by_slug}


def refresh_cache() -> None:
    catalog = scan_datas()
    with _LOCK:
        _CACHE["books"] = catalog["books"]
        _CACHE["by_slug"] = catalog["by_slug"]


def public_books() -> list[dict[str, Any]]:
    with _LOCK:
        return list(_CACHE["books"])


def resolve_chapter(book_slug: str, chapter_slug: str) -> Path:
    """Return a cached Path only; never concatenate user input onto the filesystem."""
    with _LOCK:
        book = _CACHE["by_slug"].get(book_slug)
        if not book:
            raise HTTPException(status_code=404, detail="Book not found")
        path = book["files"].get(chapter_slug)
        if not path:
            raise HTTPException(status_code=404, detail="Chapter not found")
        return path


@app.get("/api/ky-pho")
def list_books() -> dict[str, Any]:
    return {"books": public_books()}


@app.get("/api/ky-pho/{book_slug}/{chapter_slug}")
def get_chapter(book_slug: str, chapter_slug: str) -> JSONResponse:
    path = resolve_chapter(book_slug, chapter_slug)
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=500, detail="Unable to read chapter") from exc
    return JSONResponse(payload)


@app.post("/api/ky-pho/refresh")
def refresh_catalog() -> dict[str, Any]:
    """Rescan Datas/ without restarting the process."""
    refresh_cache()
    books = public_books()
    return {"ok": True, "bookCount": len(books), "chapterCount": sum(b["chapterCount"] for b in books)}


@app.get("/")
def index() -> FileResponse:
    return FileResponse(ROOT / "index.html")


# Public static assets only — Datas/ is never mounted.
app.mount("/css", StaticFiles(directory=ROOT / "css"), name="css")
app.mount("/js", StaticFiles(directory=ROOT / "js"), name="js")
