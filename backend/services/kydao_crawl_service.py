from __future__ import annotations

import json
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from sqlalchemy import text
from sqlalchemy.engine import Engine

from backend.crawlers.kydao_crawler import (
    KydaoClient,
    mark_failed_game_retried_ok,
    mark_raw_game_failed,
    record_failed_game,
    retry_fetch,
    stage_raw_game,
    stage_raw_listing,
)
from backend.importers.kydao_converter import (
    build_player_index,
    import_kydao_game,
    load_player_index,
    normalized_game,
    normalize_player_name,
    resolve_player_id,
)
from backend.db import get_engine

SEED_PLAYER_IDS = {88, 92, 98, 117, 505}
PLAYER_DICTIONARY_PATH = Path(__file__).resolve().parents[1] / "data" / "kythu.json"


def _load_player_dictionary() -> list[dict[str, Any]]:
    payload = json.loads(PLAYER_DICTIONARY_PATH.read_text(encoding="utf-8"))
    if not isinstance(payload, list) or any(not isinstance(item, dict) for item in payload):
        raise ValueError(f"{PLAYER_DICTIONARY_PATH} must contain a JSON array of objects")
    return payload


def _player_rows(engine: Engine) -> list[dict[str, Any]]:
    with engine.connect() as conn:
        return [
            dict(row)
            for row in conn.execute(
                text("SELECT id,name,pinyin,nickname,aliases,country,name_verified FROM players ORDER BY id")
            ).mappings()
        ]


def player_roster(
    engine: Engine | None = None,
    directory_filter: str = "vietnam",
) -> list[dict[str, Any]]:
    if directory_filter not in {"vietnam", "champions", "all"}:
        raise ValueError("Unsupported Kydao directory filter")
    engine = engine or get_engine()
    rows = _player_rows(engine)
    chosen = [
        row for row in rows
        if int(row["id"]) in SEED_PLAYER_IDS
        or normalize_player_name(row.get("country")) in {"vietnam", "viet nam"}
    ]
    with engine.connect() as conn:
        counts = {
            int(row["id"]): int(row["games_count"] or 0)
            for row in conn.execute(
                text("""
                    SELECT p.id,count(g.id) AS games_count
                    FROM players p LEFT JOIN games g
                      ON g.source_type='kydao'
                     AND (g.red_player_id=p.id OR g.black_player_id=p.id)
                    GROUP BY p.id
                """)
            ).mappings()
        }
        checkpoints = conn.execute(
            text("""
                SELECT player_id,status,expected_games,games_processed
                FROM kydao_crawl_players
                WHERE scope='directory' AND directory_filter=:directory_filter
                  AND player_id IS NOT NULL
                ORDER BY CASE status
                    WHEN 'in_progress' THEN 0
                    WHEN 'pending' THEN 1
                    ELSE 2
                END, updated_at DESC
            """),
            {"directory_filter": directory_filter},
        ).mappings()
        crawl_status: dict[int, dict[str, Any]] = {}
        for checkpoint in checkpoints:
            player_id = int(checkpoint["player_id"])
            crawl_status.setdefault(player_id, {
                "status": str(checkpoint["status"]),
                "expected_games": checkpoint["expected_games"],
                "games_processed": int(checkpoint["games_processed"] or 0),
            })
    return [
        {
            "id": int(row["id"]),
            "name": row["name"],
            "pinyin": row.get("pinyin"),
            "country": row.get("country"),
            "aliases": row.get("aliases") if isinstance(row.get("aliases"), list) else [],
            "name_verified": bool(row.get("name_verified")),
            "games_count": counts.get(int(row["id"]), 0),
            "crawl_status": crawl_status.get(int(row["id"]), {}).get("status", "not_crawled"),
            "crawl_expected_games": crawl_status.get(int(row["id"]), {}).get("expected_games"),
            "crawl_games_processed": crawl_status.get(int(row["id"]), {}).get("games_processed", 0),
        }
        for row in chosen
    ]


def _target_keys(
    engine: Engine,
    player_ids: list[int],
    player_names: list[str],
) -> tuple[set[int], set[str], dict[str, dict[int, bool]]]:
    rows = _player_rows(engine)
    available = {int(row["id"]): row for row in rows}
    unknown_ids = set(player_ids) - set(available)
    if unknown_ids:
        raise ValueError(f"Unknown player IDs: {', '.join(map(str, sorted(unknown_ids)))}")

    dictionary = _load_player_dictionary()
    index = build_player_index(rows, dictionary)
    target_ids = set(player_ids)
    keys: set[str] = set()
    for row in rows:
        player_id = int(row["id"])
        if player_id in target_ids:
            for name in (row.get("name"), row.get("pinyin"), row.get("nickname")):
                key = normalize_player_name(name)
                if key:
                    keys.add(key)
            aliases = row.get("aliases")
            if isinstance(aliases, list):
                keys.update(
                    key for alias in aliases
                    if (key := normalize_player_name(alias))
                )
    for entry in dictionary:
        names = [entry.get("zh"), entry.get("vi"), entry.get("pinyin")]
        aliases = entry.get("aliases")
        if isinstance(aliases, list):
            names.extend(aliases)
        if any(
            target_id in index.get(normalize_player_name(name), {})
            for name in names if name
            for target_id in target_ids
        ):
            keys.update(key for name in names if (key := normalize_player_name(name)))

    for name in player_names:
        key = normalize_player_name(name)
        if not key:
            continue
        keys.add(key)
        candidates = index.get(key, {})
        verified = [player_id for player_id, is_verified in candidates.items() if is_verified]
        if len(verified) == 1:
            target_ids.add(verified[0])
        elif len(candidates) == 1:
            target_ids.update(candidates)
        elif len(candidates) > 1:
            raise ValueError(f"Player name {name!r} matches multiple database players")
    return target_ids, keys, index


def _matches_player(
    listing: dict[str, Any],
    target_ids: set[int],
    target_keys: set[str],
    index: dict[str, dict[int, bool]],
) -> bool:
    for side in ("red_player_raw", "black_player_raw"):
        name = str(listing.get(side) or "")
        key = normalize_player_name(name)
        candidates = index.get(key, {})
        verified = [player_id for player_id, is_verified in candidates.items() if is_verified]
        if len(verified) == 1:
            matched_id = verified[0]
        elif len(candidates) == 1:
            matched_id = next(iter(candidates))
        elif len(candidates) > 1:
            continue
        else:
            matched_id = None
        if matched_id in target_ids or (matched_id is None and key in target_keys):
            return True
    return False


def _existing_refs(engine: Engine, refs: list[str]) -> set[str]:
    if not refs:
        return set()
    with engine.connect() as conn:
        game_refs = conn.execute(
            text("SELECT source_ref FROM games WHERE source_type='kydao' AND source_ref=ANY(:refs)"),
            {"refs": refs},
        ).scalars().all()
        raw_refs = conn.execute(
            text("""SELECT source_ref FROM raw_kydao_games
                    WHERE source_ref=ANY(:refs) AND convert_status IN ('converted','duplicate')"""),
            {"refs": refs},
        ).scalars().all()
    return {str(value) for value in (*game_refs, *raw_refs)}


def preview_kydao_page(
    engine: Engine,
    client: KydaoClient,
    page: int = 1,
) -> dict[str, Any]:
    if page != 1:
        raise ValueError("the read-only preview is restricted to page one")
    listings = client.fetch_list_page(page)
    dictionary = _load_player_dictionary()
    with engine.connect() as conn:
        transaction = conn.begin()
        try:
            conn.execute(text("SET TRANSACTION READ ONLY"))
            player_index = load_player_index(conn, dictionary)
            mapped_listings = [
                {
                    **item,
                    "red_player_id": resolve_player_id(item.get("red_player_raw"), player_index),
                    "black_player_id": resolve_player_id(item.get("black_player_raw"), player_index),
                }
                for item in listings
            ]
            details = []
            for listing in mapped_listings[:1]:
                detail = client.fetch_detail(listing)
                normalized = normalized_game(detail)
                details.append({
                    "source_ref": detail["source_ref"],
                    "players": {
                        "red": detail.get("red_player_raw"),
                        "red_player_id": listing["red_player_id"],
                        "black": detail.get("black_player_raw"),
                        "black_player_id": listing["black_player_id"],
                    },
                    "event": detail.get("event_raw"),
                    "salt_offset": detail.get("salt_offset"),
                    "decoded_move_count": normalized["total_main_moves"],
                    "coordinate_length": len(normalized["mainline_moves"]),
                    "coordinate_sequence_valid": bool(normalized["mainline_moves"])
                    and len(normalized["mainline_moves"]) == normalized["total_main_moves"] * 4
                    and normalized["mainline_moves"].isdigit(),
                    "normalized": normalized,
                })
        finally:
            transaction.rollback()
    return {"page": page, "listing_count": len(listings), "listings": mapped_listings, "details": details}


def _save_checkpoint(
    engine: Engine,
    mode: str,
    page: int,
    stats: dict[str, int],
    player_name: str | None = None,
) -> None:
    source_name = f"kydao:by-players:{normalize_player_name(player_name)}" if player_name else f"kydao:{mode}"
    with engine.begin() as conn:
        conn.execute(
            text("""
                INSERT INTO crawler_state(source_name,last_run_at,meta)
                VALUES(:source_name,now(),CAST(:meta AS jsonb))
                ON CONFLICT(source_name) DO UPDATE SET
                    last_run_at=now(),meta=EXCLUDED.meta
            """),
            {
                "source_name": source_name,
                "meta": json.dumps({"mode": mode, "player": player_name, "last_page": page, "stats": stats}),
            },
        )


def _save_sync_new_checkpoint(
    engine: Engine,
    page: int,
    stats: dict[str, int],
    *,
    started_at: str,
    max_pages: int,
    consecutive_known: int,
    running: bool,
    stop_reason: str | None = None,
) -> None:
    meta = {
        "last_run_at": started_at,
        "finished_at": None if running else datetime.now(timezone.utc).isoformat(),
        "running": running,
        "new_games": stats["imported"],
        "duplicates": stats["skipped_existing"],
        "errors": stats["failed"],
        "pages_scanned": stats["pages_scanned"],
        "stopped_page": page or None,
        "max_pages": max_pages,
        "consecutive_known": consecutive_known,
        "stop_reason": stop_reason,
    }
    with engine.begin() as conn:
        conn.execute(
            text("""
                INSERT INTO kydao_crawl_state (
                    state_key,scope,directory_filter,directory_page,directory_index,
                    current_player_id,current_player_name,completed,meta,updated_at
                ) VALUES (
                    'sync-new','selected','vietnam',:page,0,NULL,NULL,:completed,
                    CAST(:meta AS jsonb),now()
                )
                ON CONFLICT (state_key) DO UPDATE SET
                    scope=EXCLUDED.scope,
                    directory_filter=EXCLUDED.directory_filter,
                    directory_page=EXCLUDED.directory_page,
                    directory_index=EXCLUDED.directory_index,
                    current_player_id=NULL,
                    current_player_name=NULL,
                    completed=EXCLUDED.completed,
                    meta=EXCLUDED.meta,
                    updated_at=now()
            """),
            {
                "page": max(1, page),
                "completed": not running,
                "meta": json.dumps(meta),
            },
        )


def sync_new_checkpoint(engine: Engine | None = None) -> dict[str, Any]:
    engine = engine or get_engine()
    with engine.connect() as conn:
        row = conn.execute(
            text("SELECT meta,updated_at FROM kydao_crawl_state WHERE state_key='sync-new'")
        ).mappings().one_or_none()
    if row is None:
        return {"meta": {}}
    return {"meta": row["meta"], "updated_at": row["updated_at"].isoformat()}


def run_kydao_crawl(
    mode: str,
    options: dict[str, Any],
    engine: Engine | None = None,
    client: KydaoClient | None = None,
    stop_event: threading.Event | None = None,
    emit: Callable[[str], None] | None = None,
) -> dict[str, int]:
    if mode in {"by-players", "directory"}:
        from backend.services.kydao_directory_service import run_kydao_directory_crawl

        return run_kydao_directory_crawl(
            mode,
            options,
            engine=engine,
            client=client,
            stop_event=stop_event,
            emit=emit,
        )
    if mode not in {"sync-new", "backfill", "by-players"}:
        raise ValueError(f"Unsupported kydao crawl mode: {mode}")
    engine = engine or get_engine()
    client = client or KydaoClient(min_delay=float(options.get("min_delay", 1.0)))
    stop_event = stop_event or threading.Event()
    emit = emit or (lambda _message: None)
    filter_players = bool(options.get("filter_players", True))
    requested_ids = options.get("player_ids")
    if requested_ids is None:
        requested_ids = [int(player["id"]) for player in player_roster(engine)] if filter_players else []
    if filter_players:
        target_ids, target_keys, player_index = _target_keys(
            engine,
            [int(value) for value in requested_ids],
            [str(value) for value in options.get("player_names", [])],
        )
    else:
        target_ids, target_keys, player_index = set(), set(), {}
    if filter_players and not target_ids and not target_keys:
        raise ValueError("Player filtering is enabled but no target players were selected")

    if mode == "backfill":
        start_page = int(options.get("start_page", 2))
        end_page = int(options.get("end_page", 10))
        if start_page < 1 or end_page < start_page:
            raise ValueError("backfill requires 1 <= start_page <= end_page")
        page_specs: list[tuple[str | None, int]] = [(None, page) for page in range(start_page, end_page + 1)]
    elif mode == "by-players":
        max_pages = int(options.get("max_pages", 100))
        if max_pages < 1:
            raise ValueError("max_pages must be at least one")
        rows_by_id = {int(row["id"]): row for row in _player_rows(engine)}
        search_names: list[str] = []
        seen_names: set[str] = set()
        for player_id in sorted(target_ids):
            row = rows_by_id.get(player_id)
            name = str(row.get("name") or "").strip() if row else ""
            key = normalize_player_name(name)
            if name and key not in seen_names:
                search_names.append(name)
                seen_names.add(key)
        for name in options.get("player_names", []):
            value = str(name).strip()
            key = normalize_player_name(value)
            if value and key not in seen_names:
                search_names.append(value)
                seen_names.add(key)
        if not search_names:
            raise ValueError("by-players requires a searchable player name")
        page_specs = [(name, page) for name in search_names for page in range(1, max_pages + 1)]
    else:
        max_pages = int(options.get("max_pages", 100))
        if max_pages < 1:
            raise ValueError("max_pages must be at least one")
        page_specs = [(None, page) for page in range(1, max_pages + 1)]

    stats = {
        "pages_scanned": 0,
        "listings_seen": 0,
        "imported": 0,
        "skipped_existing": 0,
        "skipped_filter": 0,
        "failed": 0,
    }
    consecutive_existing = 0
    known_limit = int(options.get("consecutive_known", 30))
    if mode == "sync-new" and known_limit < 1:
        raise ValueError("consecutive_known must be at least one")
    stop_after_page = False
    stop_reason = "max_pages"
    sync_started_at = datetime.now(timezone.utc).isoformat()
    profile_urls: dict[str, str] = {}
    exhausted_players: set[str] = set()

    if mode == "sync-new":
        _save_sync_new_checkpoint(
            engine,
            0,
            stats,
            started_at=sync_started_at,
            max_pages=int(options.get("max_pages", 100)),
            consecutive_known=known_limit,
            running=True,
        )

    for player_name, page in page_specs:
        if stop_event.is_set():
            break
        if player_name:
            if player_name in exhausted_players:
                continue
            try:
                (listings, profile_urls[player_name]), _search_retries = retry_fetch(
                    lambda: client.fetch_player_page(
                        player_name,
                        page,
                        profile_urls.get(player_name),
                    )
                )
            except Exception as exc:
                stats["failed"] += 1
                emit(f"ERROR: player search {player_name!r} page={page}: {exc}")
                exhausted_players.add(player_name)
                continue
            if not listings:
                exhausted_players.add(player_name)
                _save_checkpoint(engine, mode, page, stats, player_name)
                emit(f"No further games for {player_name!r}; checkpoint saved at page={page}.")
                continue
        else:
            try:
                listings, _list_retries = retry_fetch(
                    lambda: client.fetch_list_page(page)
                )
            except Exception as exc:
                stats["failed"] += 1
                emit(f"ERROR: game list page={page}: {exc}")
                stop_reason = "list_page_error"
                if mode == "sync-new":
                    _save_sync_new_checkpoint(
                        engine, page, stats, started_at=sync_started_at,
                        max_pages=int(options.get("max_pages", 100)),
                        consecutive_known=known_limit, running=False,
                        stop_reason=stop_reason,
                    )
                else:
                    _save_checkpoint(engine, mode, page, stats)
                break
        stats["pages_scanned"] += 1
        stats["listings_seen"] += len(listings)
        refs = [str(item["source_ref"]) for item in listings]
        existing_refs = _existing_refs(engine, refs)
        eligible = [
            item for item in listings
            if not filter_players or _matches_player(item, target_ids, target_keys, player_index)
        ]
        stats["skipped_filter"] += len(listings) - len(eligible)
        label = f"{player_name} page={page}" if player_name else f"page={page}"
        emit(f"{label} listings={len(listings)} eligible={len(eligible)}")
        for listing in eligible:
            if stop_event.is_set():
                break
            source_ref = str(listing["source_ref"])
            if source_ref in existing_refs:
                stats["skipped_existing"] += 1
                consecutive_existing += 1
                mark_failed_game_retried_ok(engine, source_ref)
                if mode == "sync-new" and consecutive_existing >= known_limit:
                    emit(f"Stopping after {consecutive_existing} consecutive known matching games.")
                    stop_after_page = True
                    stop_reason = "consecutive_known"
                    break
                continue
            consecutive_existing = 0
            stage = "fetch_detail"
            retry_count = 0
            try:
                stage_raw_listing(engine, listing)
                detail, retry_count = retry_fetch(lambda: client.fetch_detail(listing))
                stage = "resolve_player"
                detail["red_player_id"] = resolve_player_id(detail.get("red_player_raw"), player_index)
                detail["black_player_id"] = resolve_player_id(detail.get("black_player_raw"), player_index)
                stage = "convert"
                normalized_game(detail)
                stage_raw_game(engine, detail)
                stage = "import"
                result = import_kydao_game(engine, detail)
                mark_failed_game_retried_ok(engine, source_ref)
                if result["imported"]:
                    stats["imported"] += 1
                    existing_refs.add(source_ref)
                    emit(f"Imported {source_ref} as game {result['game_id']}.")
                else:
                    stats["skipped_existing"] += 1
                    existing_refs.add(source_ref)
            except Exception as exc:
                stats["failed"] += 1
                mark_raw_game_failed(engine, source_ref, str(exc))
                record_failed_game(
                    engine,
                    listing,
                    ", ".join(str(name) for name in options.get("player_names", [])) or None,
                    stage,
                    exc,
                    retry_count,
                )
                emit(f"ERROR: {source_ref}: {exc}")
        if mode == "sync-new":
            _save_sync_new_checkpoint(
                engine, page, stats, started_at=sync_started_at,
                max_pages=int(options.get("max_pages", 100)),
                consecutive_known=known_limit, running=True,
            )
        else:
            _save_checkpoint(engine, mode, page, stats, player_name)
        emit(f"checkpoint saved at {label}")
        if stop_after_page or stop_event.is_set():
            if stop_event.is_set() and not stop_after_page:
                stop_reason = "stopped"
            break
    if mode == "sync-new":
        _save_sync_new_checkpoint(
            engine,
            page if "page" in locals() else 0,
            stats,
            started_at=sync_started_at,
            max_pages=int(options.get("max_pages", 100)),
            consecutive_known=known_limit,
            running=False,
            stop_reason=stop_reason,
        )
    return stats


class KydaoCrawlManager:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._next_log_id = 1
        self._state: dict[str, Any] = self._empty_state()

    @staticmethod
    def _empty_state() -> dict[str, Any]:
        return {
            "running": False,
            "mode": None,
            "started_at": None,
            "finished_at": None,
            "error": None,
            "stats": {},
            "logs": [],
        }

    def _log(self, message: str) -> None:
        with self._lock:
            self._state["logs"].append({"id": self._next_log_id, "text": message})
            self._next_log_id += 1
            self._state["logs"] = self._state["logs"][-1000:]

    def start(self, mode: str, options: dict[str, Any]) -> None:
        with self._lock:
            if self._state["running"]:
                raise RuntimeError("A kydao crawl is already running")
            self._stop = threading.Event()
            self._next_log_id = 1
            self._state = self._empty_state()
            self._state.update({"running": True, "mode": mode, "started_at": time.time()})
            self._thread = threading.Thread(
                target=self._run,
                args=(mode, options, self._stop),
                name="kydao-crawler",
                daemon=True,
            )
            self._thread.start()

    def _run(self, mode: str, options: dict[str, Any], stop_event: threading.Event) -> None:
        try:
            stats = run_kydao_crawl(mode, options, stop_event=stop_event, emit=self._log)
            with self._lock:
                self._state["stats"] = stats
        except Exception as exc:
            with self._lock:
                self._state["error"] = str(exc)
            self._log(f"ERROR: {exc}")
        finally:
            with self._lock:
                self._state["running"] = False
                self._state["finished_at"] = time.time()

    def stop(self) -> bool:
        with self._lock:
            if not self._state["running"]:
                return False
            self._stop.set()
            return True

    def snapshot(self, after: int = 0) -> dict[str, Any]:
        with self._lock:
            state = dict(self._state)
            state["logs"] = [item for item in self._state["logs"] if item["id"] > after]
            state["log_id"] = self._next_log_id - 1
            return state


kydao_crawl_manager = KydaoCrawlManager()
