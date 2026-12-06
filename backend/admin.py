from __future__ import annotations

import contextlib
import hashlib
import io
import json
import re
import sys
import threading
import time
import zipfile
from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import text
from starlette.concurrency import run_in_threadpool

from backend.crawlers.xq01_crawler import (
    CrawlStopped,
    Xq01Crawler,
    load_whitelist,
    run_by_players,
    run_sync_new,
    whitelist_names,
)
from backend.db import ROOT, apply_schema, get_engine
from backend.importers.dhtmlxq_pgn_exporter import export_chapter_pgn
from backend.importers.game_hygiene import scan_move_data
from backend.importers.pgn_book_importer import decode_pgn_with_encoding, import_games, parse_pgn
from backend.importers.xq01_converter import allocate_public_slug, convert_pending
from backend.services.game_evaluator import (
    ScoredGameConflict,
    has_saved_score,
    recompute_missing_pikafish_summaries,
    selected_game_evaluator,
)
from backend.textutil import slugify

router = APIRouter(prefix="/api/admin", tags=["admin"])
page_router = APIRouter(tags=["admin-pages"])
_invalid_scan_lock = threading.Lock()
_invalid_scan_state: dict[str, Any] = {
    "running": False, "scanned": 0, "total": 0, "started_at": None, "finished_at": None, "error": None,
}
WHITELIST_PATH = ROOT / "backend" / "data" / "kythu.json"
MAX_UPLOAD_BYTES = 20 * 1024 * 1024


class TaxonomyCreate(BaseModel):
    type: str
    name: str | None = None
    title: str | None = None
    parent_id: int | None = None
    menu_group: str = "ky_pho"
    description: str = ""


class SyncRequest(BaseModel):
    limit: int = Field(default=100, ge=1, le=5000)
    lookback: int = Field(default=50, ge=1, le=10000)
    filter_whitelist: bool = True
    both_players: bool = False
    min_draw_ply: int = Field(default=0, ge=0, le=2000)


class ByPlayersRequest(BaseModel):
    players: list[str] = Field(min_length=1, max_length=500)
    max_pages: int = Field(default=10, ge=1, le=500)
    limit: int = Field(default=100, ge=1, le=5000)
    save_manual_players: bool = False
    min_draw_ply: int = Field(default=0, ge=0, le=2000)


class LibraryNodeUpdate(BaseModel):
    name: str | None = None
    title: str | None = None
    sort_order: int | None = None
    parent_id: int | None = None
    category_id: int | None = None
    book_id: int | None = None
    chapter_id: int | None = None


class LibraryGamesMove(BaseModel):
    game_ids: list[int] = Field(min_length=1, max_length=500)
    target_chapter_id: int


class LibraryGamesDelete(BaseModel):
    game_ids: list[int] = Field(min_length=1, max_length=500)
    chapter_id: int | None = None


class LibraryGamesRestore(BaseModel):
    game_ids: list[int] = Field(min_length=1, max_length=500)
    target_chapter_id: int | None = None


class LibraryGamesPurge(BaseModel):
    game_ids: list[int] = Field(default_factory=list, max_length=500)


class LibraryPublish(BaseModel):
    is_published: bool


class LibraryBulkPublish(LibraryPublish):
    game_ids: list[int] = Field(min_length=1, max_length=500)


class LibraryNodeDrop(BaseModel):
    source_type: str
    source_id: int
    target_type: str
    target_id: int
    position: str = "inside"


class LibraryGamesReorder(BaseModel):
    chapter_id: int
    ordered_game_ids: list[int] = Field(min_length=1, max_length=500)


class ChapterMerge(BaseModel):
    target_chapter_id: int
    delete_source: bool = False


class MatchIds(BaseModel):
    game_ids: list[int] = Field(min_length=1, max_length=500)


class ScoreSelectedGames(BaseModel):
    game_ids: list[int] = Field(min_length=1, max_length=500)
    movetime_ms: int = Field(default=400, ge=150, le=1500)


class MatchMetadataUpdate(BaseModel):
    event_id: int | None = None
    played_year: int | None = None
    played_date_text: str | None = None
    red_player_id: int | None = None
    black_player_id: int | None = None
    red_player_raw: str | None = None
    black_player_raw: str | None = None
    result: str | None = None
    opening_id: int | None = None


class EntityMerge(BaseModel):
    entity_type: str
    source_ids: list[int] = Field(min_length=1, max_length=100)
    target_id: int


class PromoteMatch(BaseModel):
    chapter_id: int


def merge_chapter_game_ids(source_game_ids: list[int], target_game_ids: list[int]) -> list[int]:
    existing = set(target_game_ids)
    return [game_id for game_id in dict.fromkeys(source_game_ids) if game_id not in existing]


class CrawlerManager:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.thread: threading.Thread | None = None
        self.crawler: Xq01Crawler | None = None
        self.stop_requested = False
        self.state: dict[str, Any] = {"running": False, "mode": None, "started_at": None, "finished_at": None,
                                      "error": None, "stats": {}, "logs": [], "next_log_id": 1}
        self.log_lock = threading.Lock()

    def log(self, message: str) -> None:
        with self.log_lock:
            self.state["logs"].append({"id": self.state["next_log_id"], "text": message.rstrip()})
            self.state["next_log_id"] += 1
            self.state["logs"] = self.state["logs"][-1500:]

    def snapshot(self, after: int = 0) -> dict[str, Any]:
        with self.log_lock:
            return {**{key: value for key, value in self.state.items() if key != "logs"},
                    "logs": [row for row in self.state["logs"] if row["id"] > after]}

    def start(self, mode: str, config: dict[str, Any]) -> None:
        if not self.lock.acquire(blocking=False):
            raise HTTPException(status_code=409, detail="A crawler job is already running")
        self.state.update({"running": True, "mode": mode, "started_at": time.time(), "finished_at": None,
                           "error": None, "stats": {}, "logs": [], "next_log_id": 1})
        self.stop_requested = False
        self.thread = threading.Thread(target=self._run, args=(mode, config), name="xq01-admin-crawler", daemon=True)
        self.thread.start()

    def stop(self) -> None:
        if self.state.get("running"):
            self.log("Stop requested; current request will finish, state will be saved, then pending games will be converted.")
            self.stop_requested = True
            if self.crawler:
                self.crawler.stop = True
        else:
            raise HTTPException(status_code=409, detail="No crawler job is running")

    def _run(self, mode: str, config: dict[str, Any]) -> None:
        engine = None
        lock_connection = None
        database_lock_acquired = False
        crawler: Xq01Crawler | None = None
        requested: list[dict[str, Any]] = []
        try:
            engine = get_engine()
            lock_connection = engine.connect()
            acquired = lock_connection.execute(text("SELECT pg_try_advisory_lock(73190421)")).scalar_one()
            if not acquired:
                raise RuntimeError("A crawler job is already running in another server worker")
            database_lock_acquired = True
            apply_schema(engine)
            if mode == "sync-new":
                roster = load_whitelist() if config["filter_whitelist"] else []
                whitelist = whitelist_names(roster) if roster else None
                crawler = Xq01Crawler(engine, 1.2, 2.5, False, whitelist=whitelist,
                                      both_players=config["both_players"],
                                      min_draw_ply=config["min_draw_ply"])
            else:
                roster = load_whitelist()
                known = {str(item.get("zh", "")): item for item in roster}
                by_name = {}
                for roster_player in roster:
                    for field in ("zh", "vi", "pinyin"):
                        key = re.sub(r"\s+", "", str(roster_player.get(field) or "")).casefold()
                        if key:
                            by_name[key] = roster_player
                for name in config["players"]:
                    lookup = re.sub(r"\s+", "", name).casefold()
                    player = known.get(name) or by_name.get(lookup)
                    if player is None:
                        player = {"zh": name, "vi": name, "pinyin": name, "nickname": None}
                        if config["save_manual_players"]:
                            roster.append(player)
                            known[name] = player
                            by_name[lookup] = player
                    requested.append(player)
                if config["save_manual_players"]:
                    _save_roster(roster)
                selected_whitelist = {re.sub(r"\s+", "", str(p.get("zh", ""))).casefold() for p in requested}
                crawler = Xq01Crawler(
                    engine, 1.2, 2.5, False, whitelist=selected_whitelist,
                    min_draw_ply=config["min_draw_ply"],
                )
            self.crawler = crawler
            if self.stop_requested:
                crawler.stop = True
            self.log(f"Starting {mode} crawler.")
            output = _ThreadOutput(self, sys.stdout)
            error_output = _ThreadOutput(self, sys.stderr)
            with contextlib.redirect_stdout(output), contextlib.redirect_stderr(error_output):
                try:
                    if mode == "sync-new":
                        run_sync_new(crawler, config["lookback"], 30, 122820, config["limit"])
                    else:
                        run_by_players(crawler, requested, config["max_pages"], config["limit"])
                except CrawlStopped as exc:
                    self.log(f"Crawler stopped safely: {exc}")
                finally:
                    self.log("Converting pending games...")
                    report = convert_pending(engine, reconvert=False)
                    self.log(f"convert: converted={report['converted']} failed={report['failed']} with_analysis={report['with_analysis']}")
            self.state["stats"] = {
                "scanned": crawler.scanned, "saved": crawler.saved,
                "skipped_existing": crawler.skipped_existing,
                "skipped_filter": crawler.skipped_filter,
                "skipped_short_draws": crawler.skipped_short_draws,
            }
        except Exception as exc:
            self.state["error"] = str(exc)
            self.log(f"ERROR: {exc}")
        finally:
            if crawler is not None:
                self.state["stats"] = {
                    "scanned": crawler.scanned,
                    "saved": crawler.saved,
                    "skipped_existing": crawler.skipped_existing,
                    "skipped_filter": crawler.skipped_filter,
                    "skipped_short_draws": crawler.skipped_short_draws,
                }
            self.crawler = None
            self.state["running"] = False
            self.state["finished_at"] = time.time()
            if lock_connection is not None:
                try:
                    if database_lock_acquired:
                        lock_connection.execute(text("SELECT pg_advisory_unlock(73190421)"))
                except Exception as exc:
                    self.log(f"ERROR: failed to release database crawler lock: {exc}")
                finally:
                    try:
                        lock_connection.close()
                    except Exception as exc:
                        self.log(f"ERROR: failed to close crawler lock connection: {exc}")
            self.lock.release()


class _ThreadOutput(io.TextIOBase):
    def __init__(self, manager: CrawlerManager, fallback: Any) -> None:
        self.manager = manager
        self.fallback = fallback
        self.buffer = ""
        self.thread_id = threading.get_ident()

    def write(self, value: str) -> int:
        if threading.get_ident() != self.thread_id:
            self.fallback.write(value)
            self.fallback.flush()
            return len(value)
        self.buffer += value
        while "\n" in self.buffer:
            line, self.buffer = self.buffer.split("\n", 1)
            if line.strip():
                self.manager.log(line)
        return len(value)

    def flush(self) -> None:
        if self.buffer.strip():
            self.manager.log(self.buffer)
        self.buffer = ""


crawler_manager = CrawlerManager()


def _save_roster(roster: list[dict[str, Any]]) -> None:
    temp = WHITELIST_PATH.with_suffix(".json.tmp")
    temp.write_text(json.dumps(roster, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temp.replace(WHITELIST_PATH)


def _unique_slug(conn: Any, table: str, base: str) -> str:
    used = {str(row[0]) for row in conn.execute(text(f"SELECT slug FROM {table}"))}
    candidate = slugify(base)
    n = 2
    while candidate in used:
        candidate = f"{slugify(base)}-{n}"
        n += 1
    return candidate


def _taxonomy_tree(conn: Any) -> list[dict[str, Any]]:
    categories = conn.execute(text("SELECT id,parent_id,name,slug,menu_group,description,sort_order,is_active FROM categories ORDER BY sort_order,id")).mappings().all()
    books = conn.execute(text("SELECT id,category_id,title,slug,description,sort_order FROM books ORDER BY sort_order,id")).mappings().all()
    chapters = conn.execute(text("""SELECT c.id,c.book_id,c.title,c.slug,c.sort_order,count(cg.game_id) AS games_count
                                  FROM chapters c LEFT JOIN chapter_games cg ON cg.chapter_id=c.id
                                  GROUP BY c.id ORDER BY c.sort_order,c.id""")).mappings().all()
    chapters_by_book: dict[int, list[dict[str, Any]]] = {}
    for row in chapters:
        chapters_by_book.setdefault(int(row["book_id"]), []).append(dict(row))
    books_by_category: dict[int, list[dict[str, Any]]] = {}
    for row in books:
        books_by_category.setdefault(int(row["category_id"]), []).append({**dict(row), "chapters": chapters_by_book.get(int(row["id"]), [])})
    category_by_id: dict[int, dict[str, Any]] = {}
    for row in categories:
        category_by_id[int(row["id"])] = {**dict(row), "books": books_by_category.get(int(row["id"]), []), "children": []}
    roots: list[dict[str, Any]] = []
    for row in categories:
        node = category_by_id[int(row["id"])]
        parent = row["parent_id"]
        if parent is None:
            roots.append(node)
        elif int(parent) in category_by_id:
            category_by_id[int(parent)]["children"].append(node)
        else:
            roots.append(node)
    return roots


@router.get("/taxonomy")
def get_taxonomy() -> dict[str, Any]:
    with get_engine().connect() as conn:
        return {"categories": _taxonomy_tree(conn)}


@router.post("/taxonomy")
def create_taxonomy_node(payload: TaxonomyCreate) -> dict[str, Any]:
    node_type = payload.type.strip().lower()
    title = (payload.name if node_type == "category" else payload.title or payload.name or "").strip()
    if node_type not in {"category", "book", "chapter"} or not title:
        raise HTTPException(status_code=422, detail="type must be category, book, or chapter and a name is required")
    with get_engine().begin() as conn:
        if node_type == "category":
            if payload.parent_id is not None and not conn.execute(text("SELECT 1 FROM categories WHERE id=:id"), {"id": payload.parent_id}).first():
                raise HTTPException(status_code=404, detail="Parent category not found")
            slug = _unique_slug(conn, "categories", title)
            row = conn.execute(text("""INSERT INTO categories(parent_id,menu_group,name,slug,description,sort_order)
                                      VALUES(:parent,:group,:name,:slug,:description,
                                      COALESCE((SELECT MAX(sort_order)+1 FROM categories WHERE parent_id IS NOT DISTINCT FROM :parent),1))
                                      RETURNING id,parent_id,name,slug,menu_group,description,sort_order,is_active"""),
                               {"parent": payload.parent_id, "group": payload.menu_group, "name": title,
                                "slug": slug, "description": payload.description}).mappings().one()
        elif node_type == "book":
            if payload.parent_id is None or not conn.execute(text("SELECT 1 FROM categories WHERE id=:id"), {"id": payload.parent_id}).first():
                raise HTTPException(status_code=404, detail="A valid category parent_id is required")
            slug = _unique_slug(conn, "books", title)
            row = conn.execute(text("""INSERT INTO books(category_id,title,slug,description,sort_order)
                                      VALUES(:parent,:title,:slug,:description,
                                      COALESCE((SELECT MAX(sort_order)+1 FROM books WHERE category_id=:parent),1))
                                      RETURNING id,category_id,title,slug,description,sort_order"""),
                               {"parent": payload.parent_id, "title": title, "slug": slug, "description": payload.description}).mappings().one()
        else:
            if payload.parent_id is None or not conn.execute(text("SELECT 1 FROM books WHERE id=:id"), {"id": payload.parent_id}).first():
                raise HTTPException(status_code=404, detail="A valid book parent_id is required")
            slug = _unique_slug(conn, "chapters", title)
            row = conn.execute(text("""INSERT INTO chapters(book_id,title,slug,sort_order)
                                      VALUES(:parent,:title,:slug,
                                      COALESCE((SELECT MAX(sort_order)+1 FROM chapters WHERE book_id=:parent),1))
                                      RETURNING id,book_id,title,slug,sort_order"""),
                               {"parent": payload.parent_id, "title": title, "slug": slug}).mappings().one()
        return {"type": node_type, "node": dict(row)}


def _library_tree(conn: Any) -> list[dict[str, Any]]:
    category_rows = conn.execute(
        text("SELECT id,parent_id,name,slug,sort_order,is_published FROM categories WHERE menu_group='ky_pho' AND is_active ORDER BY sort_order,id")
    ).mappings().all()
    book_rows = conn.execute(
        text("SELECT id,category_id,title,slug,sort_order,is_published FROM books ORDER BY sort_order,id")
    ).mappings().all()
    chapter_rows = conn.execute(
        text("""SELECT c.id,c.book_id,c.title,c.slug,c.sort_order,c.is_published,count(DISTINCT g.id)::integer AS game_count
                FROM chapters c LEFT JOIN chapter_games cg ON cg.chapter_id=c.id
                LEFT JOIN games g ON g.id=cg.game_id AND g.deleted_at IS NULL AND g.game_type='ky_pho'
                GROUP BY c.id ORDER BY c.sort_order,c.id""")
    ).mappings().all()

    chapters_by_book: dict[int, list[dict[str, Any]]] = {}
    book_game_counts: dict[int, int] = {}
    for row in chapter_rows:
        chapter = {
            "id": int(row["id"]), "type": "chapter", "name": row["title"], "title": row["title"],
            "slug": row["slug"], "book_id": int(row["book_id"]), "sort_order": int(row["sort_order"]),
            "game_count": int(row["game_count"]), "is_published": bool(row["is_published"]), "children": [],
        }
        chapters_by_book.setdefault(chapter["book_id"], []).append(chapter)
        book_game_counts[chapter["book_id"]] = book_game_counts.get(chapter["book_id"], 0) + chapter["game_count"]

    books_by_category: dict[int, list[dict[str, Any]]] = {}
    for row in book_rows:
        book = {
            "id": int(row["id"]), "type": "book", "name": row["title"], "title": row["title"],
            "slug": row["slug"], "category_id": int(row["category_id"]), "sort_order": int(row["sort_order"]),
            "game_count": book_game_counts.get(int(row["id"]), 0), "is_published": bool(row["is_published"]),
            "children": chapters_by_book.get(int(row["id"]), []),
        }
        books_by_category.setdefault(book["category_id"], []).append(book)

    categories: dict[int, dict[str, Any]] = {}
    for row in category_rows:
        categories[int(row["id"])] = {
            "id": int(row["id"]), "type": "category", "name": row["name"], "title": row["name"],
            "slug": row["slug"], "parent_id": int(row["parent_id"]) if row["parent_id"] is not None else None,
            "sort_order": int(row["sort_order"]), "game_count": 0, "children": [],
            "is_published": bool(row["is_published"]),
        }
    roots: list[dict[str, Any]] = []
    for row in category_rows:
        node = categories[int(row["id"])]
        parent_id = node["parent_id"]
        if parent_id in categories:
            categories[parent_id]["children"].append(node)
        else:
            roots.append(node)
    for category_id, books in books_by_category.items():
        if category_id in categories:
            categories[category_id]["children"].extend(books)

    def count_games(node: dict[str, Any]) -> int:
        if node["type"] == "chapter":
            return node["game_count"]
        node["children"].sort(key=lambda child: (child["sort_order"], child["name"].casefold(), child["id"]))
        node["game_count"] = sum(count_games(child) for child in node["children"])
        return node["game_count"]

    for root in roots:
        count_games(root)
    roots.sort(key=lambda node: (node["sort_order"], node["name"].casefold(), node["id"]))
    return roots


@router.get("/library/tree")
def library_tree() -> dict[str, Any]:
    with get_engine().connect() as conn:
        return {"categories": _library_tree(conn)}


def _library_game_rows(conn: Any, category_id: int | None, book_id: int | None, chapter_id: int | None, q: str, source_type: str = "all") -> list[dict[str, Any]]:
    filters = ["cat.menu_group='ky_pho'", "g.deleted_at IS NULL", "g.game_type='ky_pho'"]
    params: dict[str, Any] = {}
    if source_type != "all":
        filters.append("g.source_type=:source_type")
        params["source_type"] = source_type
    if category_id is not None:
        filters.append("""EXISTS (
            WITH RECURSIVE category_tree AS (
                SELECT id FROM categories WHERE id=:category_id
                UNION ALL SELECT child.id FROM categories child JOIN category_tree parent ON child.parent_id=parent.id
            )
            SELECT 1 FROM category_tree WHERE id=cat.id
        )""")
        params["category_id"] = category_id
    if book_id is not None:
        filters.append("b.id=:book_id")
        params["book_id"] = book_id
    if chapter_id is not None:
        filters.append("c.id=:chapter_id")
        params["chapter_id"] = chapter_id
    if q.strip():
        filters.append("(g.title ILIKE :query OR COALESCE(g.source_ref,'') ILIKE :query OR COALESCE(log.filename,'') ILIKE :query)")
        params["query"] = f"%{q.strip()}%"
    return [dict(row) for row in conn.execute(
        text(f"""SELECT g.id AS game_id,g.slug,g.title,g.source_ref,
                        g.total_main_moves AS main_moves_count,g.is_published,
                        (g.is_published AND c.is_published AND b.is_published AND NOT EXISTS (
                            WITH RECURSIVE ancestors AS (
                                SELECT id,parent_id,is_published FROM categories WHERE id=cat.id
                                UNION ALL SELECT parent.id,parent.parent_id,parent.is_published
                                FROM categories parent JOIN ancestors child ON parent.id=child.parent_id
                            )
                            SELECT 1 FROM ancestors WHERE NOT is_published
                        )) AS is_public_visible,
                        (SELECT count(*)::integer FROM jsonb_each_text(g.moves_data) AS annotation(key,value)
                         WHERE annotation.key LIKE 'DhtmlXQ_comment%' AND btrim(annotation.value)<>'') AS comment_count,
                        COALESCE(log.variations_count, CASE WHEN g.has_variations THEN 1 ELSE 0 END)::integer AS variations_count,
                        cat.id AS category_id,cat.name AS category_name,
                        b.id AS book_id,b.title AS book_name,b.slug AS book_slug,
                        c.id AS chapter_id,c.title AS chapter_name,c.slug AS chapter_slug,
                        cg.sort_order,
                        COALESCE(log.filename,g.source_ref,'') AS filename,
                        ('/#/ky-pho/' || b.slug || '/' || c.slug || '/games/' || g.slug) AS viewer_url
                 FROM chapter_games cg JOIN games g ON g.id=cg.game_id
                 JOIN chapters c ON c.id=cg.chapter_id JOIN books b ON b.id=c.book_id
                 JOIN categories cat ON cat.id=b.category_id
                 LEFT JOIN LATERAL (
                     SELECT filename,variations_count FROM pgn_import_logs WHERE game_id=g.id
                     ORDER BY created_at DESC,id DESC LIMIT 1
                 ) log ON TRUE
                 WHERE {' AND '.join(filters)}
                 ORDER BY cat.sort_order,cat.id,b.sort_order,b.id,c.sort_order,c.id,cg.sort_order,g.id"""),
        params,
    ).mappings().all()]


@router.get("/library/games")
def library_games(
    category_id: int | None = None,
    book_id: int | None = None,
    chapter_id: int | None = None,
    q: str = "",
    source_type: str = "all",
) -> dict[str, Any]:
    if source_type != "all" and not re.fullmatch(r"[a-z0-9_]{1,40}", source_type):
        raise HTTPException(status_code=422, detail="Invalid source_type")
    with get_engine().connect() as conn:
        rows = _library_game_rows(conn, category_id, book_id, chapter_id, q, source_type)
    return {"items": rows, "count": len(rows)}


@router.patch("/library/{node_type}/{node_id}/publish")
def publish_library_node(node_type: str, node_id: int, payload: LibraryPublish) -> dict[str, Any]:
    tables = {"category": ("categories", "menu_group='ky_pho'"), "book": ("books", "TRUE"),
              "chapter": ("chapters", "TRUE"), "game": ("games", "game_type='ky_pho'")}
    if node_type not in tables:
        raise HTTPException(status_code=404, detail="Unknown library node type")
    table, scope = tables[node_type]
    with get_engine().begin() as conn:
        if node_type == "book":
            exists = conn.execute(text("""SELECT 1 FROM books b JOIN categories cat ON cat.id=b.category_id
                WHERE b.id=:id AND cat.menu_group='ky_pho'"""), {"id": node_id}).first()
        elif node_type == "chapter":
            exists = conn.execute(text("""SELECT 1 FROM chapters c JOIN books b ON b.id=c.book_id
                JOIN categories cat ON cat.id=b.category_id WHERE c.id=:id AND cat.menu_group='ky_pho'"""),
                                  {"id": node_id}).first()
        elif node_type == "game":
            exists = conn.execute(text("""SELECT 1 FROM games g WHERE g.id=:id AND g.game_type='ky_pho'
                AND EXISTS (SELECT 1 FROM chapter_games cg JOIN chapters c ON c.id=cg.chapter_id
                            JOIN books b ON b.id=c.book_id JOIN categories cat ON cat.id=b.category_id
                            WHERE cg.game_id=g.id AND cat.menu_group='ky_pho')"""), {"id": node_id}).first()
        else:
            exists = conn.execute(text("SELECT 1 FROM categories WHERE id=:id AND menu_group='ky_pho'"),
                                  {"id": node_id}).first()
        if not exists:
            raise HTTPException(status_code=404, detail=f"{node_type.title()} not found")
        conn.execute(text(f"UPDATE {table} SET is_published=:published WHERE id=:id AND {scope}"),
                     {"published": payload.is_published, "id": node_id})
    return {"node_type": node_type, "id": node_id, "is_published": payload.is_published}


@router.post("/library/games/publish")
def publish_library_games(payload: LibraryBulkPublish) -> dict[str, Any]:
    ids = list(dict.fromkeys(payload.game_ids))
    with get_engine().begin() as conn:
        found = [int(value) for value in conn.execute(text("""SELECT DISTINCT g.id FROM games g
            JOIN chapter_games cg ON cg.game_id=g.id JOIN chapters c ON c.id=cg.chapter_id
            JOIN books b ON b.id=c.book_id JOIN categories cat ON cat.id=b.category_id
            WHERE g.id=ANY(:ids) AND g.game_type='ky_pho' AND cat.menu_group='ky_pho'"""),
                                                     {"ids": ids}).scalars().all()]
        if len(found) != len(ids):
            raise HTTPException(status_code=404, detail="One or more library games were not found")
        conn.execute(text("UPDATE games SET is_published=:published WHERE id=ANY(:ids)"),
                     {"published": payload.is_published, "ids": ids})
    return {"updated": len(ids), "game_ids": ids, "is_published": payload.is_published}


@router.put("/library/games/{game_id}")
def update_library_game(game_id: int, payload: LibraryNodeUpdate) -> dict[str, Any]:
    return update_library_node("games", game_id, payload)


@router.put("/library/{node_type}/{node_id}")
def update_library_node(node_type: str, node_id: int, payload: LibraryNodeUpdate) -> dict[str, Any]:
    if node_type == "games":
        with get_engine().begin() as conn:
            game = conn.execute(text("""SELECT g.id FROM games g
                WHERE g.id=:id AND g.game_type='ky_pho' AND g.deleted_at IS NULL
                  AND EXISTS (SELECT 1 FROM chapter_games cg JOIN chapters c ON c.id=cg.chapter_id
                              JOIN books b ON b.id=c.book_id JOIN categories cat ON cat.id=b.category_id
                              WHERE cg.game_id=g.id AND cat.menu_group='ky_pho')"""),
                                {"id": node_id}).scalar_one_or_none()
            if game is None:
                raise HTTPException(status_code=404, detail="PGN library game not found")
            title = payload.title if payload.title is not None else payload.name
            if title is not None:
                title = title.strip()
                if not title:
                    raise HTTPException(status_code=422, detail="Game title cannot be empty")
                conn.execute(text("UPDATE games SET title=:title,updated_at=now() WHERE id=:id"), {"title": title, "id": node_id})
                conn.execute(text("UPDATE pgn_import_logs SET title=:title WHERE game_id=:id"), {"title": title, "id": node_id})
            if payload.chapter_id is not None:
                linked = conn.execute(text("SELECT 1 FROM chapter_games WHERE game_id=:game AND chapter_id=:chapter"), {"game": node_id, "chapter": payload.chapter_id}).first()
                if not linked:
                    raise HTTPException(status_code=404, detail="Game is not linked to the requested chapter")
            if payload.sort_order is not None:
                chapter_id = payload.chapter_id or conn.execute(text("SELECT chapter_id FROM chapter_games WHERE game_id=:id ORDER BY sort_order LIMIT 1"), {"id": node_id}).scalar_one_or_none()
                if chapter_id is None:
                    raise HTTPException(status_code=404, detail="Game has no chapter link")
                conn.execute(text("UPDATE chapter_games SET sort_order=:sort WHERE game_id=:game AND chapter_id=:chapter"), {"sort": payload.sort_order, "game": node_id, "chapter": chapter_id})
        return {"updated": True, "game_id": node_id}
    if node_type not in {"category", "book", "chapter"}:
        raise HTTPException(status_code=404, detail="Unknown library node type")
    fields = payload.model_fields_set
    with get_engine().begin() as conn:
        old_parent_id: int | None = None
        parent_changed = False
        if node_type == "category":
            current = conn.execute(text("SELECT id,parent_id FROM categories WHERE id=:id AND menu_group='ky_pho'"), {"id": node_id}).mappings().first()
            if not current:
                raise HTTPException(status_code=404, detail="Category not found")
            updates: dict[str, Any] = {}
            name = payload.name if payload.name is not None else payload.title
            if name is not None:
                name = name.strip()
                if not name:
                    raise HTTPException(status_code=422, detail="Category name cannot be empty")
                updates["name"] = name
            if payload.sort_order is not None:
                updates["sort_order"] = payload.sort_order
            if "parent_id" in fields:
                parent_id = payload.parent_id
                if parent_id == node_id:
                    raise HTTPException(status_code=422, detail="A category cannot be its own parent")
                if parent_id is not None:
                    valid = conn.execute(text("SELECT 1 FROM categories WHERE id=:id AND menu_group='ky_pho'"), {"id": parent_id}).first()
                    if not valid:
                        raise HTTPException(status_code=404, detail="Parent category not found")
                    descendant = conn.execute(text("""WITH RECURSIVE descendants AS (
                        SELECT id FROM categories WHERE parent_id=:id AND menu_group='ky_pho'
                        UNION ALL SELECT c.id FROM categories c JOIN descendants d ON c.parent_id=d.id AND c.menu_group='ky_pho'
                    ) SELECT 1 FROM descendants WHERE id=:parent"""), {"id": node_id, "parent": parent_id}).first()
                    if descendant:
                        raise HTTPException(status_code=422, detail="Cannot move a category under one of its descendants")
                updates["parent_id"] = parent_id
                parent_changed = parent_id != current["parent_id"]
                if parent_changed:
                    old_parent_id = int(current["parent_id"]) if current["parent_id"] is not None else None
                    if payload.sort_order is None:
                        updates["sort_order"] = int(conn.execute(text("""SELECT COALESCE(MAX(sort_order),0)+1
                            FROM categories WHERE parent_id IS NOT DISTINCT FROM :parent AND menu_group='ky_pho'"""),
                            {"parent": parent_id}).scalar_one())
            if updates:
                sets = ", ".join(f"{key}=:{key}" for key in updates)
                conn.execute(text(f"UPDATE categories SET {sets} WHERE id=:id"), {**updates, "id": node_id})
        elif node_type == "book":
            current = conn.execute(text("""SELECT b.id,b.category_id FROM books b JOIN categories cat ON cat.id=b.category_id
                                         WHERE b.id=:id AND cat.menu_group='ky_pho'"""), {"id": node_id}).mappings().first()
            if not current:
                raise HTTPException(status_code=404, detail="Book not found")
            updates = {}
            title = payload.title if payload.title is not None else payload.name
            if title is not None:
                title = title.strip()
                if not title:
                    raise HTTPException(status_code=422, detail="Book title cannot be empty")
                updates["title"] = title
            if payload.sort_order is not None:
                updates["sort_order"] = payload.sort_order
            if "category_id" in fields or "parent_id" in fields:
                target = payload.category_id if "category_id" in fields else payload.parent_id
                if target is None or not conn.execute(text("SELECT 1 FROM categories WHERE id=:id AND menu_group='ky_pho'"), {"id": target}).first():
                    raise HTTPException(status_code=404, detail="Target category not found")
                updates["category_id"] = target
                parent_changed = int(target) != int(current["category_id"])
                if parent_changed:
                    old_parent_id = int(current["category_id"])
                    if payload.sort_order is None:
                        updates["sort_order"] = int(conn.execute(text("""SELECT COALESCE(MAX(sort_order),0)+1
                            FROM books WHERE category_id=:parent"""), {"parent": target}).scalar_one())
            if updates:
                sets = ", ".join(f"{key}=:{key}" for key in updates)
                conn.execute(text(f"UPDATE books SET {sets} WHERE id=:id"), {**updates, "id": node_id})
        else:
            current = conn.execute(text("""SELECT c.id,c.book_id FROM chapters c JOIN books b ON b.id=c.book_id
                                         JOIN categories cat ON cat.id=b.category_id
                                         WHERE c.id=:id AND cat.menu_group='ky_pho'"""), {"id": node_id}).mappings().first()
            if not current:
                raise HTTPException(status_code=404, detail="Chapter not found")
            updates = {}
            title = payload.title if payload.title is not None else payload.name
            if title is not None:
                title = title.strip()
                if not title:
                    raise HTTPException(status_code=422, detail="Chapter title cannot be empty")
                updates["title"] = title
                current_title = conn.execute(text("SELECT title FROM chapters WHERE id=:id"), {"id": node_id}).scalar_one()
                updates["slug"] = _unique_slug(conn, "chapters", title) if title != current_title else conn.execute(text("SELECT slug FROM chapters WHERE id=:id"), {"id": node_id}).scalar_one()
            if payload.sort_order is not None:
                updates["sort_order"] = payload.sort_order
            if "book_id" in fields or "parent_id" in fields:
                target = payload.book_id if "book_id" in fields else payload.parent_id
                if target is None or not conn.execute(text("""SELECT 1 FROM books b JOIN categories cat ON cat.id=b.category_id
                                                             WHERE b.id=:id AND cat.menu_group='ky_pho'"""), {"id": target}).first():
                    raise HTTPException(status_code=404, detail="Target book not found")
                if int(target) != int(current["book_id"]) and "slug" not in updates:
                    old_slug = conn.execute(text("SELECT slug FROM chapters WHERE id=:id"), {"id": node_id}).scalar_one()
                    collision = conn.execute(text("SELECT 1 FROM chapters WHERE book_id=:book_id AND slug=:slug AND id<>:id"),
                                             {"book_id": target, "slug": old_slug, "id": node_id}).first()
                    if collision:
                        updates["slug"] = _unique_slug(conn, "chapters", updates.get("title") or current_title)
                updates["book_id"] = target
                parent_changed = int(target) != int(current["book_id"])
                if parent_changed:
                    old_parent_id = int(current["book_id"])
                    if payload.sort_order is None:
                        updates["sort_order"] = int(conn.execute(text("""SELECT COALESCE(MAX(sort_order),0)+1
                            FROM chapters WHERE book_id=:parent"""), {"parent": target}).scalar_one())
            if updates:
                sets = ", ".join(f"{key}=:{key}" for key in updates)
                conn.execute(text(f"UPDATE chapters SET {sets} WHERE id=:id"), {**updates, "id": node_id})
        if parent_changed:
            _reorder_library_siblings(conn, node_type, old_parent_id)
        log_filter = {
            "category": """cat.id IN (WITH RECURSIVE descendants AS (
                SELECT id FROM categories WHERE id=:id
                UNION ALL SELECT child.id FROM categories child JOIN descendants d ON child.parent_id=d.id
            ) SELECT id FROM descendants)""",
            "book": "b.id=:id",
            "chapter": "c.id=:id",
        }[node_type]
        conn.execute(text(f"""UPDATE pgn_import_logs l
            SET category_name=cat.name,book_name=b.title,chapter_name=c.title,
                viewer_url='/' || '#/ky-pho/' || b.slug || '/' || c.slug || '/games/' || g.slug
            FROM chapters c JOIN books b ON b.id=c.book_id
            JOIN categories cat ON cat.id=b.category_id
            JOIN chapter_games cg ON cg.chapter_id=c.id
            JOIN games g ON g.id=cg.game_id
            WHERE l.game_id=g.id AND g.deleted_at IS NULL AND {log_filter}"""), {"id": node_id})
        return {"updated": True, "node_type": node_type, "id": node_id}


def _library_node_parent(conn: Any, node_type: str, node_id: int) -> int | None:
    queries = {
        "category": "SELECT parent_id FROM categories WHERE id=:id AND menu_group='ky_pho'",
        "book": """SELECT b.category_id FROM books b JOIN categories cat ON cat.id=b.category_id
                   WHERE b.id=:id AND cat.menu_group='ky_pho'""",
        "chapter": """SELECT c.book_id FROM chapters c JOIN books b ON b.id=c.book_id
                      JOIN categories cat ON cat.id=b.category_id WHERE c.id=:id AND cat.menu_group='ky_pho'""",
    }
    value = conn.execute(text(queries[node_type]), {"id": node_id}).scalar_one_or_none()
    return int(value) if value is not None else None


def _reorder_library_siblings(conn: Any, node_type: str, parent_id: int | None) -> None:
    config = {
        "category": ("categories", "parent_id", "menu_group='ky_pho'"),
        "book": ("books", "category_id", "category_id IN (SELECT id FROM categories WHERE menu_group='ky_pho')"),
        "chapter": ("chapters", "book_id", "book_id IN (SELECT b.id FROM books b JOIN categories cat ON cat.id=b.category_id WHERE cat.menu_group='ky_pho')"),
    }
    table, parent_column, scope = config[node_type]
    ids = conn.execute(text(f"""SELECT id FROM {table} WHERE {parent_column} IS NOT DISTINCT FROM :parent
        AND {scope} ORDER BY sort_order,id"""), {"parent": parent_id}).scalars().all()
    for sort_order, item_id in enumerate(ids, 1):
        conn.execute(text(f"UPDATE {table} SET sort_order=:sort WHERE id=:id"),
                     {"sort": sort_order, "id": item_id})


@router.post("/library/node-drop")
def drop_library_node(payload: LibraryNodeDrop) -> dict[str, Any]:
    node_types = {"category", "book", "chapter"}
    if payload.source_type not in node_types or payload.target_type not in node_types:
        raise HTTPException(status_code=422, detail="Only category, book, and chapter nodes can be moved")
    if payload.position not in {"inside", "before", "after"}:
        raise HTTPException(status_code=422, detail="position must be inside, before, or after")
    if payload.source_type == payload.target_type and payload.source_id == payload.target_id:
        raise HTTPException(status_code=422, detail="A node cannot be dropped onto itself")

    parent_column = {"category": "parent_id", "book": "category_id", "chapter": "book_id"}
    table_name = {"category": "categories", "book": "books", "chapter": "chapters"}
    sibling_scope = {
        "category": "menu_group='ky_pho'",
        "book": "category_id IN (SELECT id FROM categories WHERE menu_group='ky_pho')",
        "chapter": "book_id IN (SELECT b.id FROM books b JOIN categories cat ON cat.id=b.category_id WHERE cat.menu_group='ky_pho')",
    }
    with get_engine().begin() as conn:
        old_parent = _library_node_parent(conn, payload.source_type, payload.source_id)
        target_parent = _library_node_parent(conn, payload.target_type, payload.target_id)
        if old_parent is None and payload.source_type != "category":
            raise HTTPException(status_code=404, detail="Source node not found")
        if target_parent is None and payload.target_type != "category":
            raise HTTPException(status_code=404, detail="Target node not found")
        target_exists = conn.execute(text({
            "category": "SELECT 1 FROM categories WHERE id=:id AND menu_group='ky_pho'",
            "book": """SELECT 1 FROM books b JOIN categories cat ON cat.id=b.category_id
                       WHERE b.id=:id AND cat.menu_group='ky_pho'""",
            "chapter": """SELECT 1 FROM chapters c JOIN books b ON b.id=c.book_id
                          JOIN categories cat ON cat.id=b.category_id
                          WHERE c.id=:id AND cat.menu_group='ky_pho'""",
        }[payload.target_type]), {"id": payload.target_id}).first()
        source_exists = conn.execute(text({
            "category": "SELECT 1 FROM categories WHERE id=:id AND menu_group='ky_pho'",
            "book": """SELECT 1 FROM books b JOIN categories cat ON cat.id=b.category_id
                       WHERE b.id=:id AND cat.menu_group='ky_pho'""",
            "chapter": """SELECT 1 FROM chapters c JOIN books b ON b.id=c.book_id
                          JOIN categories cat ON cat.id=b.category_id
                          WHERE c.id=:id AND cat.menu_group='ky_pho'""",
        }[payload.source_type]), {"id": payload.source_id}).first()
        if not source_exists or not target_exists:
            raise HTTPException(status_code=404, detail="Source or target node not found")

        if payload.position == "inside":
            valid_parent = {
                ("category", "category"): payload.target_id,
                ("book", "category"): payload.target_id,
                ("chapter", "book"): payload.target_id,
            }.get((payload.source_type, payload.target_type))
            if valid_parent is None:
                raise HTTPException(status_code=422, detail="Drop this node inside a valid parent or beside a sibling")
            new_parent = valid_parent
            insertion_index = None
        else:
            if payload.source_type != payload.target_type:
                raise HTTPException(status_code=422, detail="Nodes can only be placed before or after a sibling of the same type")
            new_parent = target_parent
            siblings = conn.execute(text(f"""SELECT id FROM {table_name[payload.source_type]}
                WHERE {parent_column[payload.source_type]} IS NOT DISTINCT FROM :parent
                  AND {sibling_scope[payload.source_type]} ORDER BY sort_order,id"""),
                {"parent": new_parent}).scalars().all()
            ordered = [int(value) for value in siblings if int(value) != payload.source_id]
            target_index = ordered.index(payload.target_id)
            insertion_index = target_index + (1 if payload.position == "after" else 0)

        if payload.source_type == "category" and new_parent is not None:
            cycle = conn.execute(text("""WITH RECURSIVE descendants AS (
                    SELECT id FROM categories WHERE id=:source
                    UNION ALL SELECT child.id FROM categories child JOIN descendants d ON child.parent_id=d.id
                ) SELECT 1 FROM descendants WHERE id=:target"""),
                {"source": payload.source_id, "target": new_parent}).first()
            if cycle:
                raise HTTPException(status_code=422, detail="Cannot move a category under one of its descendants")

        if payload.source_type == "chapter" and old_parent != new_parent:
            chapter = conn.execute(text("SELECT slug,title FROM chapters WHERE id=:id"),
                                   {"id": payload.source_id}).mappings().one()
            collision = conn.execute(text("SELECT 1 FROM chapters WHERE book_id=:book AND slug=:slug AND id<>:id"),
                                     {"book": new_parent, "slug": chapter["slug"], "id": payload.source_id}).first()
            if collision:
                conn.execute(text("UPDATE chapters SET slug=:slug WHERE id=:id"),
                             {"slug": _unique_slug(conn, "chapters", chapter["title"]), "id": payload.source_id})
        conn.execute(text(f"UPDATE {table_name[payload.source_type]} SET {parent_column[payload.source_type]}=:parent WHERE id=:id"),
                     {"parent": new_parent, "id": payload.source_id})
        if insertion_index is None:
            destination_ids = conn.execute(text(f"""SELECT id FROM {table_name[payload.source_type]}
                WHERE {parent_column[payload.source_type]} IS NOT DISTINCT FROM :parent
                  AND {sibling_scope[payload.source_type]} ORDER BY sort_order,id"""),
                {"parent": new_parent}).scalars().all()
            ordered = [int(value) for value in destination_ids if int(value) != payload.source_id] + [payload.source_id]
        else:
            ordered.insert(insertion_index, payload.source_id)
        for sort_order, item_id in enumerate(ordered, 1):
            conn.execute(text(f"UPDATE {table_name[payload.source_type]} SET sort_order=:sort WHERE id=:id"),
                         {"sort": sort_order, "id": item_id})
        if old_parent != new_parent:
            _reorder_library_siblings(conn, payload.source_type, old_parent)

        conn.execute(text("""UPDATE pgn_import_logs l
            SET category_name=cat.name,book_name=b.title,chapter_name=c.title,
                viewer_url='/' || '#/ky-pho/' || b.slug || '/' || c.slug || '/games/' || g.slug
            FROM chapters c JOIN books b ON b.id=c.book_id JOIN categories cat ON cat.id=b.category_id
            JOIN chapter_games cg ON cg.chapter_id=c.id JOIN games g ON g.id=cg.game_id
            WHERE l.game_id=g.id AND g.deleted_at IS NULL AND cat.menu_group='ky_pho'"""))
    return {"moved": True, "node_type": payload.source_type, "id": payload.source_id}


@router.post("/library/games/reorder")
def reorder_library_games(payload: LibraryGamesReorder) -> dict[str, Any]:
    ids = list(dict.fromkeys(payload.ordered_game_ids))
    with get_engine().begin() as conn:
        found = [int(value) for value in conn.execute(text("""SELECT g.id FROM games g
            JOIN chapter_games cg ON cg.game_id=g.id
            WHERE cg.chapter_id=:chapter AND g.id=ANY(:ids) AND g.deleted_at IS NULL AND g.game_type='ky_pho'"""),
            {"chapter": payload.chapter_id, "ids": ids}).scalars().all()]
        if len(found) != len(ids):
            raise HTTPException(status_code=404, detail="All reordered games must be active in the specified chapter")
        for sort_order, game_id in enumerate(ids, 1):
            conn.execute(text("UPDATE chapter_games SET sort_order=:sort WHERE chapter_id=:chapter AND game_id=:game"),
                         {"sort": sort_order, "chapter": payload.chapter_id, "game": game_id})
    return {"reordered": len(ids), "chapter_id": payload.chapter_id}


@router.post("/library/chapters/{source_id}/merge")
def merge_library_chapters(source_id: int, payload: ChapterMerge) -> dict[str, Any]:
    if source_id == payload.target_chapter_id:
        raise HTTPException(status_code=422, detail="Source and target chapters must be different")
    with get_engine().begin() as conn:
        chapter_rows = conn.execute(text("""SELECT c.id,c.title,c.slug,c.book_id,b.title AS book_name,
                    b.slug AS book_slug,cat.name AS category_name,cat.menu_group
            FROM chapters c JOIN books b ON b.id=c.book_id JOIN categories cat ON cat.id=b.category_id
            WHERE c.id=ANY(:ids) FOR UPDATE OF c"""),
            {"ids": [source_id, payload.target_chapter_id]}).mappings().all()
        chapters = {int(row["id"]): dict(row) for row in chapter_rows}
        if len(chapters) != 2 or any(row["menu_group"] != "ky_pho" for row in chapters.values()):
            raise HTTPException(status_code=404, detail="Source or target chapter not found")
        source = chapters[source_id]
        target = chapters[payload.target_chapter_id]
        source_ids = [int(value) for value in conn.execute(text("""SELECT cg.game_id FROM chapter_games cg
            JOIN games g ON g.id=cg.game_id WHERE cg.chapter_id=:chapter AND g.deleted_at IS NULL
            ORDER BY cg.sort_order,g.id"""), {"chapter": source_id}).scalars().all()]
        target_ids = [int(value) for value in conn.execute(text("""SELECT cg.game_id FROM chapter_games cg
            JOIN games g ON g.id=cg.game_id WHERE cg.chapter_id=:chapter AND g.deleted_at IS NULL
            ORDER BY cg.sort_order,g.id"""), {"chapter": payload.target_chapter_id}).scalars().all()]
        moving_ids = merge_chapter_game_ids(source_ids, target_ids)
        target_game_ids = set(target_ids)
        order = int(conn.execute(text("SELECT COALESCE(MAX(sort_order),0) FROM chapter_games WHERE chapter_id=:id"),
                                 {"id": payload.target_chapter_id}).scalar_one())
        for game_id in dict.fromkeys(source_ids):
            if game_id in target_game_ids:
                conn.execute(text("DELETE FROM chapter_games WHERE chapter_id=:chapter AND game_id=:game"),
                             {"chapter": source_id, "game": game_id})
                continue
            order += 1
            conn.execute(text("UPDATE chapter_games SET chapter_id=:target,sort_order=:sort WHERE chapter_id=:source AND game_id=:game"),
                         {"target": payload.target_chapter_id, "sort": order, "source": source_id, "game": game_id})
        conn.execute(text("""UPDATE pgn_import_logs SET chapter_id=:chapter,category_name=:category,
                book_name=:book,chapter_name=:chapter_name,
                viewer_url='/' || '#/ky-pho/' || :book_slug || '/' || :chapter_slug || '/games/' || g.slug
            FROM games g WHERE pgn_import_logs.game_id=g.id AND g.deleted_at IS NULL
              AND g.id=ANY(:games)"""),
            {"chapter": payload.target_chapter_id, "category": target["category_name"],
             "book": target["book_name"], "chapter_name": target["title"],
             "book_slug": target["book_slug"], "chapter_slug": target["slug"], "games": source_ids})
        if payload.delete_source:
            conn.execute(text("DELETE FROM chapters WHERE id=:id"), {"id": source_id})
    return {"merged": len(moving_ids), "source_chapter_id": source_id,
            "target_chapter_id": payload.target_chapter_id, "source_deleted": payload.delete_source}


def _export_games(conn: Any, chapter_ids: list[int]) -> list[dict[str, Any]]:
    return [dict(row) for row in conn.execute(text("""SELECT g.moves_data,g.title,g.result,c.sort_order AS chapter_order,
                cg.sort_order AS game_order,g.id
            FROM chapter_games cg JOIN games g ON g.id=cg.game_id JOIN chapters c ON c.id=cg.chapter_id
            WHERE cg.chapter_id=ANY(:chapters) AND g.deleted_at IS NULL
            ORDER BY c.sort_order,c.id,cg.sort_order,g.id"""), {"chapters": chapter_ids}).mappings().all()]


@router.get("/library/chapters/{chapter_id}/export-pgn")
def export_library_chapter(chapter_id: int) -> Response:
    with get_engine().connect() as conn:
        chapter = conn.execute(text("""SELECT c.title,c.slug FROM chapters c
            JOIN books b ON b.id=c.book_id JOIN categories cat ON cat.id=b.category_id
            WHERE c.id=:id AND cat.menu_group='ky_pho'"""), {"id": chapter_id}).mappings().first()
        if not chapter:
            raise HTTPException(status_code=404, detail="Chapter not found")
        games = _export_games(conn, [chapter_id])
    content = export_chapter_pgn(games)
    return Response(content=content.encode("utf-8"), media_type="application/x-chess-pgn",
                    headers={"Content-Disposition": f'attachment; filename="{chapter["slug"]}.pgn"'})


@router.get("/library/books/{book_id}/export-zip")
def export_library_book(book_id: int) -> Response:
    with get_engine().connect() as conn:
        book = conn.execute(text("""SELECT b.title,b.slug FROM books b JOIN categories cat ON cat.id=b.category_id
            WHERE b.id=:id AND cat.menu_group='ky_pho'"""), {"id": book_id}).mappings().first()
        if not book:
            raise HTTPException(status_code=404, detail="Book not found")
        chapters = conn.execute(text("SELECT id,slug,title,sort_order FROM chapters WHERE book_id=:id ORDER BY sort_order,id"),
                                {"id": book_id}).mappings().all()
        games_by_chapter = {int(chapter["id"]): _export_games(conn, [int(chapter["id"])]) for chapter in chapters}
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as zipped:
        for index, chapter in enumerate(chapters, 1):
            filename = f"{index:02d}-{chapter['slug']}.pgn"
            zipped.writestr(filename, export_chapter_pgn(games_by_chapter[int(chapter["id"])]).encode("utf-8"))
    return Response(content=archive.getvalue(), media_type="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="{book["slug"]}.zip"'})


def _library_node_impact(conn: Any, node_type: str, node_id: int) -> dict[str, Any]:
    if node_type == "category":
        ids = conn.execute(text("""WITH RECURSIVE descendants AS (
            SELECT id FROM categories WHERE id=:id AND menu_group='ky_pho'
            UNION ALL SELECT c.id FROM categories c JOIN descendants d ON c.parent_id=d.id AND c.menu_group='ky_pho'
        ) SELECT id FROM descendants"""), {"id": node_id}).scalars().all()
        category_ids = [int(value) for value in ids]
        book_ids = [int(value) for value in conn.execute(text("SELECT id FROM books WHERE category_id=ANY(:ids)"), {"ids": category_ids}).scalars().all()] if category_ids else []
    elif node_type == "book":
        category_ids = []
        book_ids = [node_id] if conn.execute(text("""SELECT 1 FROM books b JOIN categories cat ON cat.id=b.category_id
                                                     WHERE b.id=:id AND cat.menu_group='ky_pho'"""), {"id": node_id}).first() else []
    else:
        category_ids = []
        book_ids = []
    if node_type == "chapter":
        chapter_ids = [node_id] if conn.execute(text("""SELECT 1 FROM chapters c JOIN books b ON b.id=c.book_id
                                                       JOIN categories cat ON cat.id=b.category_id
                                                       WHERE c.id=:id AND cat.menu_group='ky_pho'"""), {"id": node_id}).first() else []
    elif book_ids:
        chapter_ids = [int(value) for value in conn.execute(text("SELECT id FROM chapters WHERE book_id=ANY(:ids)"), {"ids": book_ids}).scalars().all()]
    else:
        chapter_ids = []
    game_count = int(conn.execute(text("""SELECT count(DISTINCT cg.game_id)
        FROM chapter_games cg JOIN games g ON g.id=cg.game_id
        WHERE cg.chapter_id=ANY(:ids) AND g.deleted_at IS NULL"""), {"ids": chapter_ids}).scalar_one()) if chapter_ids else 0
    return {
        "category_ids": category_ids,
        "book_ids": book_ids,
        "chapter_ids": chapter_ids,
        "counts": {
            "categories": max(0, len(category_ids) - 1) if node_type == "category" else 0,
            "books": len(book_ids),
            "chapters": len(chapter_ids) if node_type == "book" else 0,
            "games": game_count if node_type == "chapter" else 0,
        },
    }


@router.delete("/library/{node_type}/{node_id}")
def delete_library_node(node_type: str, node_id: int) -> dict[str, Any]:
    if node_type not in {"category", "book", "chapter"}:
        raise HTTPException(status_code=404, detail="Unknown library node type")
    with get_engine().begin() as conn:
        impact = _library_node_impact(conn, node_type, node_id)
        exists_query = {
            "category": "SELECT 1 FROM categories WHERE id=:id AND menu_group='ky_pho'",
            "book": "SELECT 1 FROM books b JOIN categories cat ON cat.id=b.category_id WHERE b.id=:id AND cat.menu_group='ky_pho'",
            "chapter": """SELECT 1 FROM chapters c JOIN books b ON b.id=c.book_id
                          JOIN categories cat ON cat.id=b.category_id WHERE c.id=:id AND cat.menu_group='ky_pho'""",
        }[node_type]
        if not conn.execute(text(exists_query), {"id": node_id}).first():
            raise HTTPException(status_code=404, detail=f"{node_type.title()} not found")
        counts = impact["counts"]
        if node_type == "category" and (counts["categories"] or counts["books"]):
            detail = f"Không thể xóa danh mục này vì còn {counts['categories']} danh mục con và {counts['books']} sách bên trong. Hãy xử lý hết mục con trước."
            raise HTTPException(status_code=409, detail=detail)
        if node_type == "book" and counts["chapters"]:
            raise HTTPException(status_code=409, detail=f"Không thể xóa sách này vì còn {counts['chapters']} chương bên trong. Hãy xử lý hết chương trước.")
        if node_type == "chapter" and counts["games"]:
            raise HTTPException(status_code=409, detail=f"Không thể xóa chương này vì còn {counts['games']} ván đang hoạt động. Hãy chuyển hoặc đưa các ván vào thùng rác trước.")
        table = {"category": "categories", "book": "books", "chapter": "chapters"}[node_type]
        conn.execute(text(f"DELETE FROM {table} WHERE id=:id"), {"id": node_id})
    return {"deleted": True, **counts}


@router.post("/library/games/move")
def move_library_games(payload: LibraryGamesMove) -> dict[str, Any]:
    ids = list(dict.fromkeys(payload.game_ids))
    with get_engine().begin() as conn:
        target = conn.execute(text("""SELECT c.id,c.title AS chapter_name,c.slug AS chapter_slug,
                                      b.title AS book_name,b.slug AS book_slug,cat.name AS category_name
                                      FROM chapters c JOIN books b ON b.id=c.book_id
                                      JOIN categories cat ON cat.id=b.category_id
                                      WHERE c.id=:id AND cat.menu_group='ky_pho'"""),
                              {"id": payload.target_chapter_id}).mappings().first()
        if not target:
            raise HTTPException(status_code=404, detail="Target chapter not found")
        found = [int(value) for value in conn.execute(text("""SELECT g.id FROM games g
                    WHERE g.id=ANY(:ids) AND g.game_type='ky_pho' AND g.deleted_at IS NULL
                      AND EXISTS (SELECT 1 FROM chapter_games cg JOIN chapters c ON c.id=cg.chapter_id
                                  JOIN books b ON b.id=c.book_id JOIN categories cat ON cat.id=b.category_id
                                  WHERE cg.game_id=g.id AND cat.menu_group='ky_pho')"""), {"ids": ids}).scalars().all()]
        if len(found) != len(ids):
            raise HTTPException(status_code=404, detail="One or more active library games were not found")
        order = int(conn.execute(text("SELECT COALESCE(MAX(sort_order),0) FROM chapter_games WHERE chapter_id=:id"), {"id": payload.target_chapter_id}).scalar_one())
        for game_id in ids:
            conn.execute(text("DELETE FROM chapter_games WHERE game_id=:id"), {"id": game_id})
            order += 1
            conn.execute(text("INSERT INTO chapter_games(chapter_id,game_id,sort_order) VALUES(:chapter,:game,:sort)"), {"chapter": payload.target_chapter_id, "game": game_id, "sort": order})
            slug = conn.execute(text("SELECT slug FROM games WHERE id=:id"), {"id": game_id}).scalar_one()
            viewer_url = f"/#/ky-pho/{target['book_slug']}/{target['chapter_slug']}/games/{slug}"
            conn.execute(text("""UPDATE pgn_import_logs SET chapter_id=:chapter,category_name=:category,
                                 book_name=:book,chapter_name=:chapter_name,viewer_url=:url
                                 WHERE game_id=:game"""),
                         {"chapter": payload.target_chapter_id, "category": target["category_name"], "book": target["book_name"], "chapter_name": target["chapter_name"], "url": viewer_url, "game": game_id})
        return {"moved": len(ids), "game_ids": ids, "target_chapter_id": payload.target_chapter_id}


@router.post("/library/games/delete")
def delete_library_games(payload: LibraryGamesDelete) -> dict[str, Any]:
    ids = list(dict.fromkeys(payload.game_ids))
    with get_engine().begin() as conn:
        rows = conn.execute(text("""SELECT g.id,c.id AS chapter_id,cat.name AS category_name,
                    b.title AS book_name,c.title AS chapter_name
                FROM games g JOIN chapter_games cg ON cg.game_id=g.id
                JOIN chapters c ON c.id=cg.chapter_id JOIN books b ON b.id=c.book_id
                JOIN categories cat ON cat.id=b.category_id
                WHERE g.id=ANY(:ids) AND g.game_type='ky_pho' AND g.deleted_at IS NULL
                  AND cat.menu_group='ky_pho'
                ORDER BY g.id,cg.sort_order,c.id"""), {"ids": ids}).mappings().all()
        memberships: dict[int, list[dict[str, Any]]] = {}
        for row in rows:
            memberships.setdefault(int(row["id"]), []).append(dict(row))
        found = list(memberships)
        if len(found) != len(ids):
            raise HTTPException(status_code=404, detail="One or more active library games were not found")
        for game_id in ids:
            links = memberships[game_id]
            selected = next((row for row in links if row["chapter_id"] == payload.chapter_id), None) if payload.chapter_id else None
            selected = selected or links[0]
            old_path = " > ".join((selected["category_name"], selected["book_name"], selected["chapter_name"]))
            conn.execute(text("""UPDATE games SET deleted_at=now(),deleted_from_chapter_id=:chapter,
                                 deleted_from_path=:path,updated_at=now() WHERE id=:id"""),
                         {"chapter": selected["chapter_id"], "path": old_path, "id": game_id})
        conn.execute(text("DELETE FROM chapter_games WHERE game_id=ANY(:ids)"), {"ids": ids})
        conn.execute(text("UPDATE pgn_import_logs SET viewer_url='' WHERE game_id=ANY(:ids)"), {"ids": ids})
    return {"trashed": len(ids), "game_ids": ids}


@router.get("/library/games/trash")
def library_game_trash(q: str = "") -> dict[str, Any]:
    filters = ["g.deleted_at IS NOT NULL", "g.game_type='ky_pho'"]
    params: dict[str, Any] = {}
    if q.strip():
        filters.append("(g.title ILIKE :query OR g.deleted_from_path ILIKE :query OR COALESCE(g.source_ref,'') ILIKE :query)")
        params["query"] = f"%{q.strip()}%"
    with get_engine().connect() as conn:
        rows = conn.execute(text(f"""SELECT g.id AS game_id,g.slug,g.title,g.source_ref,
                    g.total_main_moves AS main_moves_count,
                    COALESCE(log.variations_count,CASE WHEN g.has_variations THEN 1 ELSE 0 END)::integer AS variations_count,
                    COALESCE(log.filename,g.source_ref,'') AS filename,g.deleted_at,
                    g.deleted_from_chapter_id,g.deleted_from_path
                FROM games g LEFT JOIN LATERAL (
                    SELECT filename,variations_count FROM pgn_import_logs
                    WHERE game_id=g.id ORDER BY created_at DESC,id DESC LIMIT 1
                ) log ON TRUE
                WHERE {' AND '.join(filters)}
                ORDER BY g.deleted_at DESC,g.id"""), params).mappings().all()
    return {"items": [dict(row) for row in rows], "count": len(rows)}


@router.get("/library/games/trash/count")
def library_game_trash_count() -> dict[str, int]:
    with get_engine().connect() as conn:
        count = int(conn.execute(text("SELECT count(*) FROM games WHERE deleted_at IS NOT NULL AND game_type='ky_pho'")).scalar_one())
    return {"count": count}


def _library_chapter_details(conn: Any, chapter_id: int) -> dict[str, Any] | None:
    row = conn.execute(text("""SELECT c.id AS chapter_id,c.title AS chapter_name,c.slug AS chapter_slug,
                b.title AS book_name,b.slug AS book_slug,cat.name AS category_name
            FROM chapters c JOIN books b ON b.id=c.book_id JOIN categories cat ON cat.id=b.category_id
            WHERE c.id=:id AND cat.menu_group='ky_pho' AND cat.is_active"""), {"id": chapter_id}).mappings().first()
    return dict(row) if row else None


@router.post("/library/games/trash/restore")
def restore_library_games(payload: LibraryGamesRestore) -> dict[str, Any]:
    ids = list(dict.fromkeys(payload.game_ids))
    with get_engine().begin() as conn:
        rows = conn.execute(text("""SELECT id,deleted_from_chapter_id FROM games
                WHERE id=ANY(:ids) AND game_type='ky_pho' AND deleted_at IS NOT NULL FOR UPDATE"""),
                            {"ids": ids}).mappings().all()
        games = {int(row["id"]): dict(row) for row in rows}
        if len(games) != len(ids):
            raise HTTPException(status_code=404, detail="One or more trashed library games were not found")
        chapters: dict[int, dict[str, Any]] = {}
        missing: list[int] = []
        for game_id in ids:
            chapter_id = payload.target_chapter_id or games[game_id]["deleted_from_chapter_id"]
            chapter = _library_chapter_details(conn, int(chapter_id)) if chapter_id is not None else None
            if chapter is None:
                missing.append(game_id)
            else:
                chapters[game_id] = chapter
        if missing:
            raise HTTPException(status_code=409, detail={
                "message": "Chương cũ không còn tồn tại hoặc không hoạt động. Chọn Danh mục, Sách và Chương mới để khôi phục.",
                "game_ids_needing_target": missing,
                "needs_target_chapter": True,
            })
        next_orders: dict[int, int] = {}
        for game_id in ids:
            chapter = chapters[game_id]
            chapter_id = chapter["chapter_id"]
            if chapter_id not in next_orders:
                next_orders[chapter_id] = int(conn.execute(text("SELECT COALESCE(MAX(sort_order),0) FROM chapter_games WHERE chapter_id=:id"), {"id": chapter_id}).scalar_one())
            next_orders[chapter_id] += 1
            conn.execute(text("UPDATE games SET deleted_at=NULL,deleted_from_chapter_id=NULL,deleted_from_path='',updated_at=now() WHERE id=:id"), {"id": game_id})
            conn.execute(text("INSERT INTO chapter_games(chapter_id,game_id,sort_order) VALUES(:chapter,:game,:sort)"),
                         {"chapter": chapter_id, "game": game_id, "sort": next_orders[chapter_id]})
            slug = conn.execute(text("SELECT slug FROM games WHERE id=:id"), {"id": game_id}).scalar_one()
            viewer_url = f"/#/ky-pho/{chapter['book_slug']}/{chapter['chapter_slug']}/games/{slug}"
            conn.execute(text("""UPDATE pgn_import_logs SET chapter_id=:chapter,category_name=:category,
                    book_name=:book,chapter_name=:chapter_name,viewer_url=:url WHERE game_id=:game"""),
                         {"chapter": chapter_id, "category": chapter["category_name"], "book": chapter["book_name"],
                          "chapter_name": chapter["chapter_name"], "url": viewer_url, "game": game_id})
    return {"restored": len(ids), "game_ids": ids}


@router.post("/library/games/trash/permanent-delete")
def permanently_delete_trashed_games(payload: LibraryGamesDelete) -> dict[str, Any]:
    ids = list(dict.fromkeys(payload.game_ids))
    with get_engine().begin() as conn:
        found = [int(value) for value in conn.execute(text("""SELECT id FROM games WHERE id=ANY(:ids)
                    AND game_type='ky_pho' AND deleted_at IS NOT NULL"""), {"ids": ids}).scalars().all()]
        if len(found) != len(ids):
            raise HTTPException(status_code=404, detail="One or more trashed library games were not found")
        conn.execute(text("DELETE FROM chapter_games WHERE game_id=ANY(:ids)"), {"ids": ids})
        conn.execute(text("DELETE FROM pgn_import_logs WHERE game_id=ANY(:ids)"), {"ids": ids})
        conn.execute(text("DELETE FROM games WHERE id=ANY(:ids) AND source_type='pgn_book' AND deleted_at IS NOT NULL"), {"ids": ids})
        conn.execute(text("""UPDATE games SET deleted_at=NULL,deleted_from_chapter_id=NULL,deleted_from_path=''
                             WHERE id=ANY(:ids) AND source_type<>'pgn_book' AND deleted_at IS NOT NULL"""), {"ids": ids})
    return {"permanently_deleted": len(ids), "game_ids": ids}


@router.post("/library/games/trash/purge")
def purge_library_game_trash(payload: LibraryGamesPurge) -> dict[str, int]:
    with get_engine().begin() as conn:
        ids = payload.game_ids or [int(value) for value in conn.execute(text("""SELECT id FROM games
                WHERE game_type='ky_pho' AND deleted_at IS NOT NULL ORDER BY deleted_at""")).scalars().all()]
        if not ids:
            return {"permanently_deleted": 0}
        found = [int(value) for value in conn.execute(text("""SELECT id FROM games WHERE id=ANY(:ids)
                    AND game_type='ky_pho' AND deleted_at IS NOT NULL"""), {"ids": ids}).scalars().all()]
        if len(found) != len(set(ids)):
            raise HTTPException(status_code=404, detail="One or more trashed library games were not found")
        conn.execute(text("DELETE FROM chapter_games WHERE game_id=ANY(:ids)"), {"ids": ids})
        conn.execute(text("DELETE FROM pgn_import_logs WHERE game_id=ANY(:ids)"), {"ids": ids})
        result = conn.execute(text("""DELETE FROM games WHERE id=ANY(:ids) AND source_type='pgn_book'
                    AND deleted_at IS NOT NULL RETURNING id"""), {"ids": ids})
        count = len(result.fetchall())
        conn.execute(text("""UPDATE games SET deleted_at=NULL,deleted_from_chapter_id=NULL,deleted_from_path=''
                             WHERE id=ANY(:ids) AND source_type<>'pgn_book' AND deleted_at IS NOT NULL"""), {"ids": ids})
    return {"permanently_deleted": len(ids), "game_rows_deleted": count}


@router.post("/import-pgn")
async def import_pgn(chapter_id: int = Form(...), dry_run: bool = Form(True), files: list[UploadFile] = File(...)) -> dict[str, Any]:
    if not files:
        raise HTTPException(status_code=422, detail="Upload at least one .pgn file")
    if len(files) > 10:
        raise HTTPException(status_code=413, detail="Upload no more than 10 PGN files at once")
    parsed = []
    parse_errors: list[dict[str, Any]] = []
    total_bytes = 0
    for upload in files:
        filename = Path(upload.filename or "game.pgn").name
        if Path(filename).suffix.lower() != ".pgn":
            raise HTTPException(status_code=422, detail=f"Only .pgn files are accepted: {filename}")
        content = await upload.read(MAX_UPLOAD_BYTES + 1)
        total_bytes += len(content)
        if total_bytes > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="Combined PGN upload exceeds 20 MiB")
        stage1 = {
            "filename": filename,
            "size_bytes": len(content),
        }
        started = time.perf_counter()
        try:
            decoded, encoding = decode_pgn_with_encoding(content)
            stage1["encoding"] = encoding
            stage1["raw_first_lines"] = decoded.splitlines()[:8]
            file_games = parse_pgn(decoded, filename)
            elapsed_ms = round((time.perf_counter() - started) * 1000, 3)
            for game in file_games:
                game.pipeline_log["step1_file"] = stage1
                game.pipeline_log.setdefault("step2_parser", {})["duration_ms"] = elapsed_ms
            parsed.extend(file_games)
        except (UnicodeDecodeError, ValueError, json.JSONDecodeError) as exc:
            stage1.setdefault("encoding", "unknown")
            stage1.setdefault("raw_first_lines", content[:4096].decode("utf-8", errors="replace").splitlines()[:8])
            failing_move = re.search(r"Move\s+(.+?)\s+\(side=", str(exc))
            failing_fen = re.search(r"FEN:\s*(.+)$", str(exc))
            parse_errors.append({
                "filename": filename,
                "title": Path(filename).stem,
                "detail": str(exc),
                "pipeline_log": {
                    "step1_file": stage1,
                    "step2_parser": {
                        "status": "error",
                        "duration_ms": round((time.perf_counter() - started) * 1000, 3),
                        "error": str(exc),
                        "failing_move": failing_move.group(1) if failing_move else None,
                        "fen": failing_fen.group(1) if failing_fen else None,
                    },
                    "step3_flatten": {"status": "not_reached"},
                    "step4_database": {"status": "error"},
                },
            })
    try:
        def save() -> dict[str, Any]:
            with get_engine().begin() as conn:
                result = import_games(conn, chapter_id, parsed, dry_run)
                if not dry_run:
                    chapter = conn.execute(
                        text("""SELECT cat.id AS category_id,cat.name AS category_name,b.id AS book_id,
                                    b.title AS book_name,c.id AS chapter_id,c.title AS chapter_name
                                FROM chapters c JOIN books b ON b.id=c.book_id
                                JOIN categories cat ON cat.id=b.category_id WHERE c.id=:id"""),
                        {"id": chapter_id},
                    ).mappings().first()
                    if not chapter:
                        raise ValueError("Chapter not found")
                    for failure in parse_errors:
                        pipeline = failure["pipeline_log"]
                        failure.update({
                            "category_name": chapter["category_name"],
                            "book_name": chapter["book_name"],
                            "chapter_name": chapter["chapter_name"],
                            "main_moves_count": 0,
                            "variations_count": 0,
                            "viewer_url": "",
                            "game_id": None,
                        })
                        pipeline["step4_database"] = {
                            "action": "INSERT_ERROR_LOG",
                            "category_id": int(chapter["category_id"]),
                            "book_id": int(chapter["book_id"]),
                            "chapter_id": int(chapter["chapter_id"]),
                            "game_id": None,
                            "viewer_url": "",
                        }
                        log_id = conn.execute(
                            text("""INSERT INTO pgn_import_logs
                                    (chapter_id,category_name,book_name,chapter_name,filename,title,status,
                                     viewer_url,pipeline_log)
                                    VALUES(:chapter_id,:category,:book,:chapter,:filename,:title,'error','',
                                           CAST(:pipeline AS jsonb)) RETURNING id"""),
                            {
                                "chapter_id": chapter_id,
                                "category": chapter["category_name"],
                                "book": chapter["book_name"],
                                "chapter": chapter["chapter_name"],
                                "filename": failure["filename"],
                                "title": failure["title"],
                                "pipeline": json.dumps(pipeline, ensure_ascii=False),
                            },
                        ).scalar_one()
                        failure.update({"import_log_id": int(log_id), "status": "error"})
                result["errors"] = parse_errors
                return result
        return await run_in_threadpool(save)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/import-history")
def import_history(
    q: str = "",
    status: str = "all",
    chapter_id: int | None = None,
    page: int = 1,
    page_size: int = 25,
) -> dict[str, Any]:
    page = max(1, page)
    page_size = min(100, max(1, page_size))
    status = status.lower()
    if status not in {"all", "success", "error"}:
        raise HTTPException(status_code=422, detail="status must be all, success, or error")
    filters: list[str] = []
    params: dict[str, Any] = {"limit": page_size, "offset": (page - 1) * page_size}
    if q.strip():
        filters.append("(title ILIKE :search OR filename ILIKE :search)")
        params["search"] = f"%{q.strip()}%"
    if status != "all":
        filters.append("status=:status")
        params["status"] = status
    if chapter_id is not None:
        filters.append("chapter_id=:chapter_id")
        params["chapter_id"] = chapter_id
    where_sql = f"WHERE {' AND '.join(filters)}" if filters else ""
    union_sql = """
        SELECT l.id::text AS history_id,l.id AS import_log_id,l.game_id,l.chapter_id,
               l.category_name,l.book_name,l.chapter_name,l.filename,l.title,l.status,
               l.main_moves_count,l.variations_count,
               COALESCE((SELECT '/#/ky-pho/' || b.slug || '/' || c.slug || '/games/' || g.slug
                         FROM games g JOIN chapters c ON c.id=l.chapter_id
                         JOIN books b ON b.id=c.book_id WHERE g.id=l.game_id AND g.deleted_at IS NULL),l.viewer_url) AS viewer_url,
               l.created_at,
               false AS legacy
        FROM pgn_import_logs l
        UNION ALL
        SELECT ('legacy-' || cg.chapter_id || '-' || g.id) AS history_id,NULL::bigint AS import_log_id,
               g.id AS game_id,cg.chapter_id,cat.name AS category_name,b.title AS book_name,
               c.title AS chapter_name,COALESCE(g.source_ref,'') AS filename,g.title,'success' AS status,
               g.total_main_moves AS main_moves_count,
               COALESCE((SELECT count(*) FROM jsonb_object_keys(g.moves_data) AS move_key(key) WHERE key LIKE 'DhtmlXQ_move_%'),0)::integer AS variations_count,
               ('/#/ky-pho/' || b.slug || '/' || c.slug || '/games/' || g.slug) AS viewer_url,
               g.updated_at AS created_at,true AS legacy
        FROM chapter_games cg JOIN games g ON g.id=cg.game_id
        JOIN chapters c ON c.id=cg.chapter_id JOIN books b ON b.id=c.book_id
        JOIN categories cat ON cat.id=b.category_id
        WHERE g.source_type='pgn_book' AND g.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM pgn_import_logs l WHERE l.game_id=g.id)
    """
    with get_engine().connect() as conn:
        rows = conn.execute(
            text(f"SELECT * FROM ({union_sql}) history {where_sql} ORDER BY created_at DESC,history_id LIMIT :limit OFFSET :offset"),
            params,
        ).mappings().all()
        total = conn.execute(
            text(f"SELECT count(*) FROM ({union_sql}) history {where_sql}"),
            {key: value for key, value in params.items() if key not in {"limit", "offset"}},
        ).scalar_one()
    return {
        "items": [dict(row) for row in rows],
        "page": page,
        "page_size": page_size,
        "total": int(total),
        "pages": max(1, (int(total) + page_size - 1) // page_size),
    }


@router.get("/import-history/{history_id}/log")
def import_history_log(history_id: str) -> dict[str, Any]:
    if history_id.startswith("legacy-"):
        return {"available": False, "message": "Pipeline logs were not stored for this earlier PGN import."}
    if not history_id.isdigit():
        raise HTTPException(status_code=422, detail="Invalid import history id")
    with get_engine().connect() as conn:
        row = conn.execute(
            text("SELECT id,pipeline_log FROM pgn_import_logs WHERE id=:id"),
            {"id": int(history_id)},
        ).mappings().first()
    if not row:
        raise HTTPException(status_code=404, detail="Import history record not found")
    return {"available": True, "id": int(row["id"]), "pipeline_log": row["pipeline_log"]}


@router.delete("/import-history/{history_id}")
def delete_import_history(history_id: str) -> dict[str, Any]:
    legacy = re.fullmatch(r"legacy-(\d+)-(\d+)", history_id)
    with get_engine().begin() as conn:
        if legacy:
            chapter_id, game_id = map(int, legacy.groups())
            source_type = conn.execute(
                text("SELECT source_type FROM games WHERE id=:id"),
                {"id": game_id},
            ).scalar_one_or_none()
            conn.execute(
                text("DELETE FROM chapter_games WHERE chapter_id=:chapter AND game_id=:game"),
                {"chapter": chapter_id, "game": game_id},
            )
            if source_type == "pgn_book":
                conn.execute(
                    text("""DELETE FROM games WHERE id=:id AND source_type='pgn_book'
                            AND NOT EXISTS (SELECT 1 FROM chapter_games WHERE game_id=:id)"""),
                    {"id": game_id},
                )
            return {"deleted": True}
        if not history_id.isdigit():
            raise HTTPException(status_code=422, detail="Invalid import history id")
        record = conn.execute(
            text("SELECT game_id,chapter_id FROM pgn_import_logs WHERE id=:id FOR UPDATE"),
            {"id": int(history_id)},
        ).mappings().first()
        if not record:
            raise HTTPException(status_code=404, detail="Import history record not found")
        game_id = record["game_id"]
        if game_id is not None:
            conn.execute(
                text("DELETE FROM chapter_games WHERE chapter_id=:chapter AND game_id=:game"),
                {"chapter": record["chapter_id"], "game": game_id},
            )
        conn.execute(text("DELETE FROM pgn_import_logs WHERE id=:id"), {"id": int(history_id)})
        if game_id is not None:
            conn.execute(
                text("""DELETE FROM games WHERE id=:id AND source_type='pgn_book'
                        AND NOT EXISTS (SELECT 1 FROM chapter_games WHERE game_id=:id)"""),
                {"id": game_id},
            )
    return {"deleted": True}


@router.get("/crawler/status")
def crawler_status(after: int = 0) -> dict[str, Any]:
    return crawler_manager.snapshot(after)


@router.get("/crawler/players-status")
def crawler_players_status() -> dict[str, Any]:
    try:
        roster = load_whitelist()
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=500, detail=f"Could not load player roster: {exc}") from exc
    engine = get_engine()
    with engine.connect() as conn:
        player_rows = conn.execute(text("SELECT id,name,aliases,pinyin,nickname FROM players ORDER BY id")).mappings().all()
        game_rows = conn.execute(text("""SELECT p.id,count(g.id) AS games_count FROM players p LEFT JOIN games g
                                        ON g.red_player_id=p.id OR g.black_player_id=p.id GROUP BY p.id""")).mappings().all()
        state_rows = conn.execute(text("SELECT source_name,meta FROM crawler_state WHERE source_name LIKE '01xq:player:%'")).mappings().all()
    counts = {int(row["id"]): int(row["games_count"]) for row in game_rows}
    states = {}
    for row in state_rows:
        meta = row["meta"] if isinstance(row["meta"], dict) else json.loads(row["meta"] or "{}")
        states[str(meta.get("player", ""))] = {"page": meta.get("page", 0), "exhausted": bool(meta.get("exhausted")), "stopped": bool(meta.get("stopped"))}
    by_key: dict[str, dict[str, Any]] = {}
    for row in player_rows:
        aliases = row["aliases"] if isinstance(row["aliases"], list) else []
        for name in [row["name"], row["pinyin"], *aliases]:
            key = re.sub(r"\s+", "", str(name or "")).casefold()
            if key:
                by_key[key] = {"games_count": counts.get(int(row["id"]), 0)}
    result = []
    for item in roster:
        zh = str(item.get("zh", ""))
        existing = by_key.get(re.sub(r"\s+", "", zh).casefold(), {"games_count": 0})
        progress = states.get(zh, {})
        result.append({**item, "games_count": existing["games_count"], "crawl_page": progress.get("page", 0),
                       "exhausted": progress.get("exhausted", False), "stopped": progress.get("stopped", False)})
    return {"count": len(result), "players": result}


@router.post("/crawler/sync-new")
def start_sync_new(payload: SyncRequest) -> dict[str, Any]:
    if payload.both_players and not payload.filter_whitelist:
        raise HTTPException(status_code=422, detail="both_players requires filter_whitelist")
    crawler_manager.start("sync-new", payload.model_dump())
    return {"ok": True, "mode": "sync-new"}


@router.post("/crawler/by-players")
def start_by_players(payload: ByPlayersRequest) -> dict[str, Any]:
    crawler_manager.start("by-players", payload.model_dump())
    return {"ok": True, "mode": "by-players", "players": payload.players}


@router.post("/crawler/stop")
def stop_crawler() -> dict[str, Any]:
    crawler_manager.stop()
    return {"ok": True, "stopping": True}


def _match_where(
    *, q: str = "", event_id: int | None = None, player_id: int | None = None,
    player_side: str = "any", opponent_id: int | None = None,
    year_from: int | None = None, year_to: int | None = None, missing_year: bool = False,
    opening_id: int | None = None, result: str | None = None, hygiene: str = "all",
    score_status: str = "", game_ids: list[int] | None = None,
    exclude_short_draws: bool = False, source_type: str = "all",
) -> tuple[str, dict[str, Any]]:
    clauses = []
    params: dict[str, Any] = {}
    if source_type != "all":
        if not re.fullmatch(r"[a-z0-9_]{1,40}", source_type):
            raise HTTPException(status_code=422, detail="Invalid source_type")
        clauses.append("g.source_type=:source_type")
        params["source_type"] = source_type
    if game_ids is not None:
        clauses.append("g.id=ANY(:game_ids)")
        params["game_ids"] = list(dict.fromkeys(game_ids))
    if hygiene == "trash":
        clauses.append("g.deleted_at IS NOT NULL")
    else:
        clauses.append("g.deleted_at IS NULL")
    if q.strip():
        clauses.append("""(COALESCE(rp.name,'') ILIKE :q OR COALESCE(bp.name,'') ILIKE :q
            OR COALESCE(e.name,'') ILIKE :q OR g.title ILIKE :q OR COALESCE(g.source_ref,'') ILIKE :q)""")
        params["q"] = f"%{q.strip()}%"
    if event_id is not None:
        clauses.append("g.event_id=:event_id")
        params["event_id"] = event_id
    if player_id is not None:
        if player_side == "red":
            clauses.append("g.red_player_id=:player_id")
        elif player_side == "black":
            clauses.append("g.black_player_id=:player_id")
        elif opponent_id is not None:
            clauses.append("""((g.red_player_id=:player_id AND g.black_player_id=:opponent_id)
                            OR (g.black_player_id=:player_id AND g.red_player_id=:opponent_id))""")
            params["opponent_id"] = opponent_id
        else:
            clauses.append("(g.red_player_id=:player_id OR g.black_player_id=:player_id)")
        params["player_id"] = player_id
    if opponent_id is not None and player_id is None:
        clauses.append("(g.red_player_id=:opponent_id OR g.black_player_id=:opponent_id)")
        params["opponent_id"] = opponent_id
    if missing_year:
        clauses.append("g.played_year IS NULL")
    else:
        if year_from is not None:
            clauses.append("g.played_year>=:year_from")
            params["year_from"] = year_from
        if year_to is not None:
            clauses.append("g.played_year<=:year_to")
            params["year_to"] = year_to
    if opening_id is not None:
        clauses.append("g.opening_id=:opening_id")
        params["opening_id"] = opening_id
    result_map = {"1-0": "red_win", "0-1": "black_win", "1/2-1/2": "draw", "*": "unknown"}
    if result in result_map:
        clauses.append("g.result=:result")
        params["result"] = result_map[result]
    if exclude_short_draws:
        clauses.append("NOT (g.result='draw' AND COALESCE(g.total_main_moves,0)<40)")
    if hygiene == "invalid_moves":
        clauses.append("g.hygiene_issues @> '[{\"code\":\"invalid_moves\"}]'::jsonb")
    elif hygiene == "empty_or_short":
        clauses.append("g.hygiene_issues @> '[{\"code\":\"empty_or_short\"}]'::jsonb")
    elif hygiene == "duplicate":
        clauses.append("g.hygiene_issues @> '[{\"code\":\"duplicate\"}]'::jsonb")
    elif hygiene == "missing_meta":
        clauses.append("g.hygiene_issues @> '[{\"code\":\"missing_meta\"}]'::jsonb")
    elif hygiene != "all" and hygiene != "trash":
        raise HTTPException(status_code=422, detail="Unknown hygiene filter")
    if score_status not in {"", "scored", "unscored"}:
        raise HTTPException(status_code=422, detail="Unknown score status filter")
    has_score = """(
        CASE WHEN jsonb_typeof(g.ai_analysis->'red_scores')='array'
             THEN jsonb_array_length(g.ai_analysis->'red_scores') > 0 ELSE FALSE END
        OR NULLIF(g.ai_analysis->>'evaluated_at','') IS NOT NULL
        OR CASE WHEN jsonb_typeof(g.ai_analysis->'eval_curve') IN ('array','object')
                THEN g.ai_analysis->'eval_curve' NOT IN ('[]'::jsonb,'{}'::jsonb) ELSE FALSE END
        OR CASE WHEN jsonb_typeof(g.ai_analysis->'eval_data') IN ('array','object')
                THEN g.ai_analysis->'eval_data' NOT IN ('[]'::jsonb,'{}'::jsonb) ELSE FALSE END
        OR CASE WHEN jsonb_typeof(g.ai_analysis->'evaluations') IN ('array','object')
                THEN g.ai_analysis->'evaluations' NOT IN ('[]'::jsonb,'{}'::jsonb) ELSE FALSE END
        OR CASE WHEN jsonb_typeof(g.ai_analysis->'score')='object'
                THEN g.ai_analysis->'score' <> '{}'::jsonb ELSE FALSE END
        OR CASE WHEN jsonb_typeof(g.ai_analysis->'pikafish'->'red_scores')='array'
                THEN jsonb_array_length(g.ai_analysis->'pikafish'->'red_scores') > 0 ELSE FALSE END
        OR NULLIF(g.ai_analysis->'pikafish'->>'evaluated_at','') IS NOT NULL
        OR CASE WHEN jsonb_typeof(g.ai_analysis->'pikafish'->'eval_curve') IN ('array','object')
                THEN g.ai_analysis->'pikafish'->'eval_curve' NOT IN ('[]'::jsonb,'{}'::jsonb) ELSE FALSE END
    )"""
    if score_status == "scored":
        clauses.append(has_score)
    elif score_status == "unscored":
        clauses.append(f"NOT {has_score}")
    return " AND ".join(clauses), params


def _is_early_draw(result: str | None, ply_count: int | None) -> bool:
    return result == "draw" and ply_count is not None and int(ply_count) < 40


def _has_saved_game_score(analysis: Any) -> bool:
    return has_saved_score(analysis)


def _game_evaluated_at(analysis: Any) -> str | None:
    if not isinstance(analysis, dict):
        return None
    pikafish = analysis.get("pikafish")
    return analysis.get("evaluated_at") or (pikafish.get("evaluated_at") if isinstance(pikafish, dict) else None)


def _game_score_summary(analysis: Any) -> int | float | None:
    if not isinstance(analysis, dict):
        return None
    pikafish = analysis.get("pikafish")
    curve = pikafish.get("eval_curve") if isinstance(pikafish, dict) else analysis.get("eval_curve")
    if isinstance(curve, list) and curve:
        last = curve[-1]
        if isinstance(last, dict):
            if last.get("mate") is not None:
                return int(last["mate"]) * 10000
            if last.get("score_cp") is not None:
                return int(last["score_cp"])
    scores = analysis.get("red_scores")
    return scores[-1] if isinstance(scores, list) and scores else None


def _game_score_label(analysis: Any) -> str:
    if not isinstance(analysis, dict):
        return ""
    pikafish = analysis.get("pikafish")
    curve = pikafish.get("eval_curve") if isinstance(pikafish, dict) else analysis.get("eval_curve")
    if isinstance(curve, list) and curve and isinstance(curve[-1], dict):
        last = curve[-1]
        if last.get("mate") is not None:
            mate = int(last["mate"])
            return f"{'Đỏ' if mate > 0 else 'Đen'} sát M{abs(mate)}"
        if last.get("score_cp") is not None:
            pawns = int(last["score_cp"]) / 100
            return f"{pawns:+.2f}"
    score = _game_score_summary(analysis)
    if score is None:
        return ""
    value = float(score)
    return f"{value:+g}"

_ADMIN_MATCH_FROM = """FROM games g
    LEFT JOIN players rp ON rp.id=g.red_player_id
    LEFT JOIN players bp ON bp.id=g.black_player_id
    LEFT JOIN events e ON e.id=g.event_id
    LEFT JOIN openings o ON o.id=g.opening_id"""


@router.post("/matches/scan-hygiene")
def scan_match_hygiene() -> dict[str, Any]:
    with get_engine().begin() as conn:
        rows = conn.execute(text("""SELECT id,source_ref,red_player_id,black_player_id,red_player_raw,
                black_player_raw,played_year,event_id,initial_fen,mainline_moves,deleted_at
            FROM games WHERE source_type='01xq' AND deleted_at IS NULL ORDER BY id""")).mappings().all()
        duplicate_groups: dict[tuple[Any, ...], list[int]] = {}
        source_groups: dict[str, list[int]] = {}
        for row in rows:
            key = (row["red_player_id"], row["black_player_id"], row["mainline_moves"])
            duplicate_groups.setdefault(key, []).append(int(row["id"]))
            if row["source_ref"]:
                source_groups.setdefault(str(row["source_ref"]), []).append(int(row["id"]))
        scanned = 0
        totals = {"invalid_moves": 0, "empty_or_short": 0, "duplicate": 0, "missing_meta": 0, "clean": 0}
        for row in rows:
            issues = scan_move_data(row["initial_fen"], row["mainline_moves"])
            game_id = int(row["id"])
            if len(duplicate_groups[(row["red_player_id"], row["black_player_id"], row["mainline_moves"])]) > 1:
                duplicates = duplicate_groups[(row["red_player_id"], row["black_player_id"], row["mainline_moves"])]
                if game_id != min(duplicates):
                    issues.append({"code": "duplicate", "detail": f"Trùng nội dung với game nội bộ {min(duplicates)}."})
            same_sources = source_groups.get(str(row["source_ref"]), [])
            if len(same_sources) > 1 and game_id != min(same_sources):
                issues.append({"code": "duplicate", "detail": f"Trùng source_game_id với game nội bộ {min(same_sources)}."})
            if (not row["event_id"] or not row["played_year"]
                    or str(row["red_player_raw"] or "").strip() in {"", "?", "未知"}
                    or str(row["black_player_raw"] or "").strip() in {"", "?", "未知"}):
                issues.append({"code": "missing_meta", "detail": "Thiếu giải, năm đấu hoặc tên kỳ thủ hợp lệ."})
            codes = {issue["code"] for issue in issues}
            status = "error" if codes.intersection({"invalid_moves", "empty_or_short"}) else "warning" if codes else "clean"
            conn.execute(text("""UPDATE games SET hygiene_status=:status,hygiene_issues=CAST(:issues AS jsonb)
                WHERE id=:id"""), {"status": status, "issues": json.dumps(issues, ensure_ascii=False), "id": game_id})
            scanned += 1
            if not codes:
                totals["clean"] += 1
            else:
                for code in codes:
                    totals[code] += 1
    return {"scanned": scanned, "counts": totals, "scanned_at": time.time()}


@router.get("/matches")
def admin_matches(
    q: str = "", event_id: int | None = None, player_id: int | None = None,
    player_side: str = "any", opponent_id: int | None = None,
    year_from: int | None = None, year_to: int | None = None, missing_year: bool = False,
    opening_id: int | None = None, result: str | None = None, hygiene: str = "all",
    score_status: str = "", game_ids: list[int] | None = Query(default=None),
    exclude_short_draws: bool = False, source_type: str = "all",
    page: int = Query(default=1, ge=1), page_size: int = Query(default=50, ge=1, le=200),
    sort: str = "created_at",
) -> dict[str, Any]:
    if player_side not in {"any", "red", "black"}:
        raise HTTPException(status_code=422, detail="player_side must be any, red, or black")
    where, params = _match_where(
        q=q, event_id=event_id, player_id=player_id, player_side=player_side,
        opponent_id=opponent_id, year_from=year_from, year_to=year_to,
        missing_year=missing_year, opening_id=opening_id, result=result, hygiene=hygiene,
        score_status=score_status, game_ids=game_ids, exclude_short_draws=exclude_short_draws,
        source_type=source_type,
    )
    order = {"year": "g.played_year DESC NULLS LAST,g.id DESC",
             "moves_count": "g.total_main_moves DESC,g.id DESC",
             "created_at": "g.created_at DESC,g.id DESC"}.get(sort)
    if not order:
        raise HTTPException(status_code=422, detail="sort must be year, moves_count, or created_at")
    page_params = {**params, "limit": page_size, "offset": (page - 1) * page_size}
    with get_engine().connect() as conn:
        total = int(conn.execute(text(f"SELECT count(*) {_ADMIN_MATCH_FROM} WHERE {where}"), params).scalar_one())
        rows = conn.execute(text(f"""SELECT g.id AS game_id,g.slug,g.title,g.source_type,g.source_ref AS source_game_id,
                g.red_player_id,COALESCE(rp.name,g.red_player_raw,'') AS red_name,
                g.black_player_id,COALESCE(bp.name,g.black_player_raw,'') AS black_name,
                g.event_id,e.name AS event_name,g.played_year,g.played_date_text,
                g.opening_id,o.name_vi AS opening_name,g.result,g.total_main_moves AS moves_count,
                g.hygiene_status,g.hygiene_issues,g.deleted_at,g.created_at,g.ai_analysis,
                '/#/van-co/' || g.slug AS viewer_url
            {_ADMIN_MATCH_FROM} WHERE {where} ORDER BY {order} LIMIT :limit OFFSET :offset"""),
            page_params).mappings().all()
    items = [dict(row) for row in rows]
    for item in items:
        analysis = item.pop("ai_analysis")
        item["is_early_draw"] = _is_early_draw(item["result"], item["moves_count"])
        item["has_score"] = _has_saved_game_score(analysis)
        item["evaluated_at"] = _game_evaluated_at(analysis)
        item["score_summary"] = _game_score_summary(analysis)
        item["score_label"] = _game_score_label(analysis)
    return {"items": items, "page": page, "page_size": page_size, "total": total,
            "pages": max(1, (total + page_size - 1) // page_size)}


@router.post("/evaluator/score-selected")
async def score_selected_games(payload: ScoreSelectedGames) -> dict[str, Any]:
    try:
        return await selected_game_evaluator.start(payload.game_ids, payload.movetime_ms)
    except ScoredGameConflict as error:
        games = error.games
        names = [
            f"{game['title']} ({game['red_name'] or 'Chưa rõ'} vs {game['black_name'] or 'Chưa rõ'})"
            for game in games
        ]
        raise HTTPException(status_code=409, detail={
            "message": f"Từ chối toàn bộ lô: {len(games)} ván đã có điểm. Bỏ chọn các ván này rồi thử lại.",
            "has_score_count": len(games),
            "games": games,
            "game_names": names,
        }) from error
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except RuntimeError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@router.get("/evaluator/score-selected/status")
def score_selected_status() -> dict[str, Any]:
    return selected_game_evaluator.status()


@router.post("/evaluator/score-selected/stop")
async def stop_score_selected() -> dict[str, Any]:
    return await selected_game_evaluator.stop()


@router.post("/evaluator/recompute-summary")
def recompute_evaluator_summaries(limit: int = Query(default=5000, ge=1, le=10000)) -> dict[str, Any]:
    updated = recompute_missing_pikafish_summaries(limit)
    return {"updated": updated}


@router.get("/matches/facets")
def admin_match_facets(source_type: str = "all") -> dict[str, Any]:
    if source_type != "all" and not re.fullmatch(r"[a-z0-9_]{1,40}", source_type):
        raise HTTPException(status_code=422, detail="Invalid source_type")
    params = {"source_type": source_type}
    with get_engine().connect() as conn:
        events = conn.execute(text("""SELECT e.id,e.name,count(g.id)::integer AS count,
            count(g.id)::integer AS games_count,max(g.played_year) AS latest_year FROM events e
            JOIN games g ON g.event_id=e.id AND g.deleted_at IS NULL
            WHERE (:source_type='all' OR g.source_type=:source_type)
            GROUP BY e.id ORDER BY latest_year DESC NULLS LAST,games_count DESC,e.name"""), params).mappings().all()
        players = conn.execute(text("""SELECT p.id,p.name,count(DISTINCT g.id)::integer AS count,
            count(DISTINCT g.id)::integer AS games_count FROM players p
            JOIN games g ON g.deleted_at IS NULL AND (:source_type='all' OR g.source_type=:source_type)
            JOIN LATERAL (VALUES(g.red_player_id),(g.black_player_id)) side(player_id) ON side.player_id=p.id
            GROUP BY p.id ORDER BY games_count DESC,p.name"""), params).mappings().all()
        years = conn.execute(text("""SELECT played_year AS year,count(*)::integer AS count FROM games
            WHERE (:source_type='all' OR source_type=:source_type) AND deleted_at IS NULL AND played_year IS NOT NULL
            GROUP BY played_year ORDER BY played_year DESC"""), params).mappings().all()
        openings = conn.execute(text("""SELECT o.id,COALESCE(o.name_vi,o.ecco_code,'Chưa rõ') AS name,
            count(g.id)::integer AS count,count(g.id)::integer AS games_count FROM openings o JOIN games g ON g.opening_id=o.id
            WHERE (:source_type='all' OR g.source_type=:source_type) AND g.deleted_at IS NULL GROUP BY o.id
            ORDER BY games_count DESC,name"""), params).mappings().all()
        source_types = conn.execute(text("SELECT DISTINCT source_type FROM games WHERE source_type IS NOT NULL ORDER BY source_type")).scalars().all()
        counts = _hygiene_counts(conn)
        blacklist_count = int(conn.execute(text("""SELECT count(*) FROM ignored_01xq_games i
            WHERE NOT EXISTS (SELECT 1 FROM games g WHERE g.source_type='01xq'
                AND g.source_ref=i.source_game_id::text AND g.deleted_at IS NOT NULL)""")).scalar_one())
    return {"events": [dict(row) for row in events], "players": [dict(row) for row in players],
            "years": [dict(row) for row in years], "openings": [dict(row) for row in openings],
            "source_types": list(source_types),
            "counts": {**dict(counts), "blacklist_count": blacklist_count}}


def _hygiene_counts(conn: Any) -> dict[str, int]:
    row = conn.execute(text("""WITH active AS (
        SELECT g.id,g.source_ref,g.mainline_moves,g.total_main_moves,g.played_year,g.event_id,
            COALESCE(NULLIF(btrim(rp.name),''),NULLIF(btrim(g.red_player_raw),'')) AS red_name,
            COALESCE(NULLIF(btrim(bp.name),''),NULLIF(btrim(g.black_player_raw),'')) AS black_name,
            NULLIF(btrim(e.name),'') AS event_name,
            CASE WHEN g.mainline_moves IS NOT NULL
                THEN char_length(regexp_replace(g.mainline_moves,'[[:space:]]','','g'))/4
                ELSE COALESCE(g.total_main_moves,0) END AS ply_count,
            g.hygiene_issues
        FROM games g
        LEFT JOIN players rp ON rp.id=g.red_player_id
        LEFT JOIN players bp ON bp.id=g.black_player_id
        LEFT JOIN events e ON e.id=g.event_id
        WHERE g.source_type='01xq' AND g.deleted_at IS NULL
    ), duplicate_content AS (
        SELECT id,min(id) OVER (PARTITION BY lower(btrim(red_name)),lower(btrim(black_name)),mainline_moves) AS keep_id
        FROM active
        WHERE NULLIF(btrim(red_name),'') IS NOT NULL AND NULLIF(btrim(black_name),'') IS NOT NULL
            AND NULLIF(btrim(mainline_moves),'') IS NOT NULL
    ), duplicate_source AS (
        SELECT id,min(id) OVER (PARTITION BY source_ref) AS keep_id
        FROM active WHERE NULLIF(btrim(source_ref),'') IS NOT NULL
    ), duplicates AS (
        SELECT id FROM duplicate_content WHERE id<>keep_id
        UNION
        SELECT id FROM duplicate_source WHERE id<>keep_id
    )
    SELECT count(*)::integer AS all_count,
        (SELECT count(*)::integer FROM games WHERE source_type='01xq' AND deleted_at IS NOT NULL) AS trash_count,
        count(*) FILTER(WHERE ply_count<6)::integer AS empty_or_short,
        count(*) FILTER(WHERE hygiene_issues @> '[{"code":"invalid_moves"}]'::jsonb)::integer AS invalid_moves,
        count(DISTINCT duplicates.id)::integer AS duplicate,
        count(*) FILTER(WHERE event_name IS NULL OR played_year IS NULL
            OR lower(btrim(COALESCE(red_name,''))) IN ('','?','未知')
            OR lower(btrim(COALESCE(black_name,''))) IN ('','?','未知'))::integer AS missing_meta
    FROM active LEFT JOIN duplicates ON duplicates.id=active.id""")).mappings().one()
    return {key: int(value or 0) for key, value in row.items()}


@router.get("/matches/hygiene-summary")
def admin_match_hygiene_summary() -> dict[str, Any]:
    with get_engine().connect() as conn:
        counts = _hygiene_counts(conn)
        blacklist_count = int(conn.execute(text("""SELECT count(*) FROM ignored_01xq_games i
            WHERE NOT EXISTS (SELECT 1 FROM games g WHERE g.source_type='01xq'
                AND g.source_ref=i.source_game_id::text AND g.deleted_at IS NOT NULL)""")).scalar_one())
    with _invalid_scan_lock:
        scan = dict(_invalid_scan_state)
    return {"counts": {**counts, "blacklist_count": blacklist_count}, "scan": scan}


def _run_invalid_move_scan() -> None:
    try:
        with get_engine().connect() as conn:
            rows = conn.execute(text("""SELECT id,initial_fen,mainline_moves,hygiene_issues
                FROM games WHERE source_type='01xq' AND deleted_at IS NULL ORDER BY id""")).mappings().all()
        with _invalid_scan_lock:
            _invalid_scan_state.update(total=len(rows), scanned=0, started_at=time.time(), error=None)
        batch: list[dict[str, Any]] = []
        for row in rows:
            stored = row["hygiene_issues"]
            if isinstance(stored, str):
                stored = json.loads(stored or "[]")
            issues = [item for item in (stored or []) if item.get("code") != "invalid_moves"]
            issues.extend(item for item in scan_move_data(row["initial_fen"], row["mainline_moves"])
                          if item["code"] == "invalid_moves")
            codes = {item["code"] for item in issues}
            status = "error" if codes.intersection({"invalid_moves", "empty_or_short"}) else "warning" if codes else "clean"
            batch.append({
                "id": int(row["id"]), "status": status,
                "issues": json.dumps(issues, ensure_ascii=False),
            })
            if len(batch) == 100:
                _save_invalid_scan_batch(batch)
                batch = []
                with _invalid_scan_lock:
                    _invalid_scan_state["scanned"] += 100
        if batch:
            _save_invalid_scan_batch(batch)
            with _invalid_scan_lock:
                _invalid_scan_state["scanned"] += len(batch)
        with _invalid_scan_lock:
            _invalid_scan_state.update(running=False, finished_at=time.time())
    except Exception as exc:
        with _invalid_scan_lock:
            _invalid_scan_state.update(running=False, finished_at=time.time(), error=str(exc))


def _save_invalid_scan_batch(batch: list[dict[str, Any]]) -> None:
    with get_engine().begin() as conn:
        conn.execute(text("""UPDATE games SET hygiene_status=:status,hygiene_issues=CAST(:issues AS jsonb)
            WHERE id=:id AND source_type='01xq' AND deleted_at IS NULL"""), batch)


@router.post("/matches/scan-invalid")
def start_invalid_move_scan() -> dict[str, Any]:
    with _invalid_scan_lock:
        if _invalid_scan_state["running"]:
            return {**_invalid_scan_state, "already_running": True}
        _invalid_scan_state.update(
            running=True, scanned=0, total=0, started_at=time.time(), finished_at=None, error=None,
        )
        response = dict(_invalid_scan_state)
    threading.Thread(target=_run_invalid_move_scan, name="01xq-invalid-move-scan", daemon=True).start()
    return response


@router.get("/matches/scan-invalid/status")
def invalid_move_scan_status() -> dict[str, Any]:
    with _invalid_scan_lock:
        return dict(_invalid_scan_state)


@router.get("/matches/groups")
def admin_match_groups(by: str = "event", q: str = "", sort: str = "games", source_type: str = "all") -> dict[str, Any]:
    if by not in {"event", "player", "year"} or sort not in {"games", "errors"}:
        raise HTTPException(status_code=422, detail="Unsupported group or sort")
    if source_type != "all" and not re.fullmatch(r"[a-z0-9_]{1,40}", source_type):
        raise HTTPException(status_code=422, detail="Invalid source_type")
    if by == "event":
        name_expr, id_expr, join_expr = "e.name", "e.id", "LEFT JOIN events e ON e.id=g.event_id"
        group_expr = "e.id,e.name"
    elif by == "player":
        name_expr, id_expr, join_expr = "p.name", "p.id", "JOIN players p ON p.id=ANY(ARRAY[g.red_player_id,g.black_player_id])"
        group_expr = "p.id,p.name"
    else:
        name_expr, id_expr, join_expr = "COALESCE(g.played_year::text,'Chưa rõ năm')", "g.played_year", ""
        group_expr = "g.played_year"
    filters = ["g.deleted_at IS NULL"]
    params: dict[str, Any] = {}
    if source_type != "all":
        filters.append("g.source_type=:source_type")
        params["source_type"] = source_type
    if q.strip():
        params["q"] = f"%{q.strip()}%"
    search = "AND name_value ILIKE :q" if q.strip() else ""
    order = "error_count DESC,name_value" if sort == "errors" else "games_count DESC,name_value"
    with get_engine().connect() as conn:
        rows = conn.execute(text(f"""WITH grouped AS (
            SELECT {id_expr} AS entity_id,{name_expr} AS name_value,count(DISTINCT g.id)::integer AS games_count,
                count(DISTINCT g.id) FILTER(WHERE g.hygiene_status IN ('error','warning'))::integer AS error_count,
                min(g.played_year) AS year_from,max(g.played_year) AS year_to
            FROM games g {join_expr}
            WHERE {' AND '.join(filters)}
            GROUP BY {group_expr})
            SELECT * FROM grouped WHERE name_value IS NOT NULL {search} ORDER BY {order} LIMIT 500"""),
            params).mappings().all()
    return {"items": [dict(row) for row in rows], "by": by}


@router.post("/matches/entities/merge")
def merge_match_entities(payload: EntityMerge) -> dict[str, Any]:
    if payload.entity_type not in {"event", "player"}:
        raise HTTPException(status_code=422, detail="entity_type must be event or player")
    ids = list(dict.fromkeys([*payload.source_ids, payload.target_id]))
    if len(ids) < 2:
        raise HTTPException(status_code=422, detail="Select at least two entities")
    table, columns = ("events", ["event_id"]) if payload.entity_type == "event" else ("players", ["red_player_id", "black_player_id"])
    with get_engine().begin() as conn:
        found = conn.execute(text(f"SELECT id FROM {table} WHERE id=ANY(:ids) FOR UPDATE"), {"ids": ids}).scalars().all()
        if len(found) != len(ids):
            raise HTTPException(status_code=404, detail="One or more entities were not found")
        moved = 0
        for column in columns:
            result = conn.execute(text(f"UPDATE games SET {column}=:target WHERE {column}=ANY(:sources) AND source_type='01xq'"),
                                  {"target": payload.target_id, "sources": [value for value in ids if value != payload.target_id]})
            moved = max(moved, result.rowcount or 0)
        conn.execute(text(f"DELETE FROM {table} WHERE id=ANY(:ids) AND id<>:target"),
                     {"ids": ids, "target": payload.target_id})
    return {"merged": len(ids) - 1, "games_updated": moved, "target_id": payload.target_id}


@router.put("/matches/{game_id}")
def update_admin_match(game_id: int, payload: MatchMetadataUpdate) -> dict[str, Any]:
    updates = payload.model_dump(exclude_unset=True)
    if not updates:
        return {"updated": False, "game_id": game_id}
    if "result" in updates and updates["result"] not in {"red_win", "black_win", "draw", "unknown"}:
        raise HTTPException(status_code=422, detail="Invalid match result")
    allowed_refs = {"event_id": "events", "opening_id": "openings", "red_player_id": "players", "black_player_id": "players"}
    with get_engine().begin() as conn:
        exists = conn.execute(text("SELECT 1 FROM games WHERE id=:id AND source_type='01xq'"), {"id": game_id}).first()
        if not exists:
            raise HTTPException(status_code=404, detail="01xq match not found")
        for column, table in allowed_refs.items():
            if updates.get(column) is not None and not conn.execute(text(f"SELECT 1 FROM {table} WHERE id=:id"), {"id": updates[column]}).first():
                raise HTTPException(status_code=404, detail=f"{column} target not found")
        setters = ", ".join(f"{key}=:{key}" for key in updates)
        conn.execute(text(f"UPDATE games SET {setters},updated_at=now() WHERE id=:id"), {**updates, "id": game_id})
    return {"updated": True, "game_id": game_id}


@router.post("/matches/trash")
def trash_admin_matches(payload: MatchIds) -> dict[str, Any]:
    ids = list(dict.fromkeys(payload.game_ids))
    with get_engine().begin() as conn:
        rows = conn.execute(text("""SELECT id,source_ref FROM games WHERE id=ANY(:ids)
            AND source_type='01xq' AND deleted_at IS NULL FOR UPDATE"""), {"ids": ids}).mappings().all()
        if len(rows) != len(ids):
            raise HTTPException(status_code=404, detail="One or more active 01xq matches were not found")
        for row in rows:
            conn.execute(text("""UPDATE games SET deleted_at=now(),updated_at=now() WHERE id=:id"""), {"id": row["id"]})
            if str(row["source_ref"] or "").isdigit():
                conn.execute(text("""INSERT INTO ignored_01xq_games(source_game_id,reason)
                    VALUES(:source_id,'Removed from match archive') ON CONFLICT(source_game_id)
                    DO UPDATE SET reason=EXCLUDED.reason,rejected_at=now()"""), {"source_id": int(row["source_ref"])})
                conn.execute(text("""UPDATE raw_01xq_games SET convert_status='skipped',
                    convert_error='Blacklisted by administrator' WHERE source_id=:source_id"""),
                    {"source_id": int(row["source_ref"])})
    return {"trashed": len(rows), "game_ids": ids}


@router.post("/matches/restore")
def restore_admin_matches(payload: MatchIds) -> dict[str, Any]:
    ids = list(dict.fromkeys(payload.game_ids))
    with get_engine().begin() as conn:
        rows = conn.execute(text("""SELECT id,source_ref FROM games WHERE id=ANY(:ids)
            AND source_type='01xq' AND deleted_at IS NOT NULL FOR UPDATE"""), {"ids": ids}).mappings().all()
        if len(rows) != len(ids):
            raise HTTPException(status_code=404, detail="One or more trashed 01xq matches were not found")
        for row in rows:
            conn.execute(text("UPDATE games SET deleted_at=NULL,updated_at=now() WHERE id=:id"), {"id": row["id"]})
            if str(row["source_ref"] or "").isdigit():
                conn.execute(text("DELETE FROM ignored_01xq_games WHERE source_game_id=:source_id"),
                             {"source_id": int(row["source_ref"])})
                conn.execute(text("""UPDATE raw_01xq_games SET convert_status='converted',convert_error=NULL
                    WHERE source_id=:source_id"""), {"source_id": int(row["source_ref"])})
    return {"restored": len(rows), "game_ids": ids}


@router.post("/matches/purge")
def purge_admin_matches(payload: MatchIds) -> dict[str, Any]:
    ids = list(dict.fromkeys(payload.game_ids))
    with get_engine().begin() as conn:
        rows = conn.execute(text("""SELECT id,source_ref FROM games WHERE id=ANY(:ids)
            AND source_type='01xq' AND deleted_at IS NOT NULL FOR UPDATE"""), {"ids": ids}).mappings().all()
        if len(rows) != len(ids):
            raise HTTPException(status_code=404, detail="One or more trashed 01xq matches were not found")
        conn.execute(text("DELETE FROM games WHERE id=ANY(:ids) AND source_type='01xq' AND deleted_at IS NOT NULL"), {"ids": ids})
    return {"purged": len(rows), "blocked_source_ids": [int(row["source_ref"]) for row in rows if str(row["source_ref"] or "").isdigit()]}


@router.post("/matches/{game_id}/promote-to-book")
def promote_match_to_book(game_id: int, payload: PromoteMatch) -> dict[str, Any]:
    with get_engine().begin() as conn:
        source = conn.execute(text("""SELECT g.* FROM games g WHERE g.id=:id
            AND g.source_type='01xq' AND g.deleted_at IS NULL FOR UPDATE"""), {"id": game_id}).mappings().first()
        chapter = conn.execute(text("""SELECT c.id,c.title,c.slug,b.slug AS book_slug FROM chapters c
            JOIN books b ON b.id=c.book_id JOIN categories cat ON cat.id=b.category_id
            WHERE c.id=:id AND cat.menu_group='ky_pho' AND cat.is_active"""), {"id": payload.chapter_id}).mappings().first()
        if not source or not chapter:
            raise HTTPException(status_code=404, detail="Active match or target library chapter not found")
        title = f"{source['red_player_raw'] or 'Chưa rõ'} vs {source['black_player_raw'] or 'Chưa rõ'}"
        if source["event_id"]:
            event_name = conn.execute(text("SELECT name FROM events WHERE id=:id"), {"id": source["event_id"]}).scalar_one_or_none()
            if event_name:
                title += f" · {event_name}"
        if source["played_year"]:
            title += f" · {source['played_year']}"
        digest = hashlib.sha256(f"promoted:{game_id}:{chapter['id']}:{source['content_hash']}".encode()).hexdigest()
        new_id = conn.execute(text("""INSERT INTO games
            (slug,title,game_type,event_id,red_player_id,black_player_id,red_player_raw,black_player_raw,
             round_name,played_year,played_date_text,result,opening_id,initial_fen,mainline_moves,moves_data,
             total_main_moves,has_variations,has_comments,source_type,source_ref,content_hash,hygiene_status)
            VALUES(:slug,:title,'ky_pho',:event_id,:red_player_id,:black_player_id,:red_player_raw,:black_player_raw,
             :round_name,:played_year,:played_date_text,:result,:opening_id,:initial_fen,:mainline_moves,:moves_data,
             :total_main_moves,:has_variations,:has_comments,'dhtmlxq_json',:source_ref,:content_hash,'unchecked')
            RETURNING id"""), {
                "slug": allocate_public_slug(conn), "title": title, "event_id": source["event_id"],
                "red_player_id": source["red_player_id"], "black_player_id": source["black_player_id"],
                "red_player_raw": source["red_player_raw"], "black_player_raw": source["black_player_raw"],
                "round_name": source["round_name"], "played_year": source["played_year"],
                "played_date_text": source["played_date_text"], "result": source["result"],
                "opening_id": source["opening_id"], "initial_fen": source["initial_fen"],
                "mainline_moves": source["mainline_moves"], "moves_data": json.dumps(source["moves_data"], ensure_ascii=False),
                "total_main_moves": source["total_main_moves"], "has_variations": source["has_variations"],
                "has_comments": source["has_comments"], "source_ref": f"promoted:{source['slug']}",
                "content_hash": digest,
            }).scalar_one()
        new_slug = conn.execute(text("SELECT slug FROM games WHERE id=:id"), {"id": new_id}).scalar_one()
        order = int(conn.execute(text("SELECT COALESCE(MAX(sort_order),0)+1 FROM chapter_games WHERE chapter_id=:id"),
                                    {"id": chapter["id"]}).scalar_one())
        conn.execute(text("INSERT INTO chapter_games(chapter_id,game_id,sort_order) VALUES(:chapter,:game,:sort)"),
                        {"chapter": chapter["id"], "game": new_id, "sort": order})
    return {"promoted": True, "game_id": int(new_id), "slug": new_slug}
