from __future__ import annotations

import json
import math
import threading
from typing import Any, Callable

from sqlalchemy import text
from sqlalchemy.engine import Engine

from backend.crawlers.kydao_crawler import (
    KydaoClient,
    mark_raw_game_duplicate,
    mark_raw_game_failed,
    mark_failed_game_retried_ok,
    record_failed_game,
    retry_fetch,
    stage_raw_game,
    stage_raw_listing,
)
from backend.db import get_engine
from backend.importers.kydao_converter import (
    build_player_index,
    import_kydao_game,
    normalize_player_name,
    normalized_game,
    resolve_player_id,
)
from backend.services.kydao_crawl_service import (
    _existing_refs,
    _load_player_dictionary,
    _matches_player,
    _player_rows,
    _target_keys,
)

GAMES_PER_PROFILE_PAGE = 20


def _state_key(scope: str, directory_filter: str) -> str:
    return f"{scope}:{directory_filter}"


def _load_state(engine: Engine, key: str) -> dict[str, Any]:
    with engine.connect() as conn:
        row = conn.execute(
            text("""
                SELECT state_key,scope,directory_filter,directory_page,directory_index,
                       current_player_id,current_player_name,completed,meta,updated_at
                FROM kydao_crawl_state WHERE state_key=:state_key
            """),
            {"state_key": key},
        ).mappings().one_or_none()
    if row is None:
        return {
            "state_key": key,
            "directory_page": 1,
            "directory_index": 0,
            "current_player_id": None,
            "current_player_name": None,
            "completed": False,
            "meta": {},
        }
    return dict(row)


def _save_state(
    engine: Engine,
    scope: str,
    directory_filter: str,
    page: int,
    index: int,
    current_player_id: str | None,
    current_player_name: str | None,
    completed: bool,
    meta: dict[str, Any],
) -> None:
    key = _state_key(scope, directory_filter)
    with engine.begin() as conn:
        conn.execute(
            text("""
                INSERT INTO kydao_crawl_state (
                    state_key,scope,directory_filter,directory_page,directory_index,
                    current_player_id,current_player_name,completed,meta,updated_at
                ) VALUES (
                    :state_key,:scope,:directory_filter,:directory_page,:directory_index,
                    :current_player_id,:current_player_name,:completed,CAST(:meta AS jsonb),now()
                )
                ON CONFLICT (state_key) DO UPDATE SET
                    directory_page=EXCLUDED.directory_page,
                    directory_index=EXCLUDED.directory_index,
                    current_player_id=EXCLUDED.current_player_id,
                    current_player_name=EXCLUDED.current_player_name,
                    completed=EXCLUDED.completed,
                    meta=EXCLUDED.meta,
                    updated_at=now()
            """),
            {
                "state_key": key,
                "scope": scope,
                "directory_filter": directory_filter,
                "directory_page": page,
                "directory_index": index,
                "current_player_id": current_player_id,
                "current_player_name": current_player_name,
                "completed": completed,
                "meta": json.dumps(meta, ensure_ascii=False),
            },
        )


def _reset_checkpoint(engine: Engine, scope: str, directory_filter: str) -> None:
    with engine.begin() as conn:
        conn.execute(
            text("""
                DELETE FROM kydao_crawl_players
                WHERE scope=:scope AND directory_filter=:directory_filter
            """),
            {"scope": scope, "directory_filter": directory_filter},
        )
        conn.execute(
            text("DELETE FROM kydao_crawl_state WHERE state_key=:state_key"),
            {"state_key": _state_key(scope, directory_filter)},
        )


def _find_existing_player(rows: list[dict[str, Any]], clean_name: str) -> list[dict[str, Any]]:
    target = normalize_player_name(clean_name)
    matches = []
    for row in rows:
        aliases = row.get("aliases") or []
        if isinstance(aliases, str):
            try:
                aliases = json.loads(aliases)
            except json.JSONDecodeError:
                aliases = []
        names = [row.get("name"), *(aliases if isinstance(aliases, list) else [])]
        if target and target in {normalize_player_name(name) for name in names if name}:
            matches.append(row)
    return matches


def upsert_directory_player(engine: Engine, record: dict[str, Any]) -> dict[str, Any]:
    clean_name = str(record.get("clean_name") or "").strip()
    if not clean_name:
        raise ValueError("Kydao directory player name is empty")
    nickname = str(record.get("nickname") or "").strip() or None
    country = str(record.get("country") or "").strip() or None
    with engine.begin() as conn:
        rows = [
            dict(row)
            for row in conn.execute(
                text("SELECT id,name,pinyin,nickname,country,aliases,name_verified FROM players ORDER BY id")
            ).mappings()
        ]
        matches = _find_existing_player(rows, clean_name)
        if len(matches) > 1:
            raise ValueError(f"Player name {clean_name!r} matches multiple database players")
        if matches:
            player = matches[0]
            updates: dict[str, Any] = {}
            if not str(player.get("name") or "").strip():
                updates["name"] = clean_name
            if not str(player.get("nickname") or "").strip() and nickname:
                updates["nickname"] = nickname
            if (
                not bool(player.get("name_verified"))
                and not str(player.get("country") or "").strip()
                and country
            ):
                updates["country"] = country
            if updates:
                assignments = ",".join(f"{column}=:{column}" for column in updates)
                conn.execute(
                    text(f"UPDATE players SET {assignments} WHERE id=:player_id"),
                    {**updates, "player_id": int(player["id"])},
                )
                player.update(updates)
            player_id = int(player["id"])
        else:
            player_id = int(conn.execute(
                text("""
                    INSERT INTO players(name,nickname,country,aliases)
                    VALUES(:name,:nickname,:country,'[]'::jsonb)
                    RETURNING id
                """),
                {"name": clean_name, "nickname": nickname, "country": country},
            ).scalar_one())
            player = {
                "id": player_id,
                "name": clean_name,
                "pinyin": None,
                "nickname": nickname,
                "country": country,
                "aliases": [],
                "name_verified": False,
            }
    return {**player, "id": player_id}


def _add_player_to_index(index: dict[str, dict[int, bool]], player: dict[str, Any]) -> None:
    aliases = player.get("aliases") or []
    if isinstance(aliases, str):
        try:
            aliases = json.loads(aliases)
        except json.JSONDecodeError:
            aliases = []
    exact_index = getattr(index, "exact", None)
    if exact_index is not None:
        for name in (player.get("name"), player.get("pinyin")):
            key = normalize_player_name(name)
            if key:
                exact_index.setdefault(key, set()).add(int(player["id"]))
    for name in (
        player.get("name"),
        player.get("pinyin"),
        player.get("nickname"),
        *(aliases if isinstance(aliases, list) else []),
    ):
        key = normalize_player_name(name)
        if key:
            index.setdefault(key, {})[int(player["id"])] = bool(player.get("name_verified"))


def _save_player_checkpoint(
    engine: Engine,
    scope: str,
    directory_filter: str,
    record: dict[str, Any],
    player_id: int,
) -> None:
    with engine.begin() as conn:
        conn.execute(
            text("""
                INSERT INTO kydao_crawl_players (
                    scope,directory_filter,kydao_player_id,profile_url,player_name,nickname,
                    player_id,expected_games,status,last_game_page,games_processed,updated_at
                ) VALUES (
                    :scope,:directory_filter,:kydao_player_id,:profile_url,:player_name,:nickname,
                    :player_id,:expected_games,'pending',0,0,now()
                )
                ON CONFLICT (scope,directory_filter,kydao_player_id) DO UPDATE SET
                    profile_url=EXCLUDED.profile_url,
                    player_name=EXCLUDED.player_name,
                    nickname=COALESCE(NULLIF(kydao_crawl_players.nickname,''),EXCLUDED.nickname),
                    player_id=EXCLUDED.player_id,
                    expected_games=EXCLUDED.expected_games,
                    updated_at=now()
            """),
            {
                "scope": scope,
                "directory_filter": directory_filter,
                "kydao_player_id": str(record["kydao_player_id"]),
                "profile_url": record["profile_url"],
                "player_name": record["clean_name"],
                "nickname": record.get("nickname"),
                "player_id": player_id,
                "expected_games": record.get("games_expected"),
            },
        )


def _get_player_checkpoint(
    engine: Engine,
    scope: str,
    directory_filter: str,
    kydao_player_id: str,
) -> dict[str, Any]:
    with engine.connect() as conn:
        row = conn.execute(
            text("""
                SELECT scope,directory_filter,kydao_player_id,profile_url,player_name,nickname,
                       player_id,expected_games,status,last_game_page,games_processed
                FROM kydao_crawl_players
                WHERE scope=:scope AND directory_filter=:directory_filter
                  AND kydao_player_id=:kydao_player_id
            """),
            {
                "scope": scope,
                "directory_filter": directory_filter,
                "kydao_player_id": str(kydao_player_id),
            },
        ).mappings().one_or_none()
    return dict(row) if row else {}


def _set_player_progress(
    engine: Engine,
    scope: str,
    directory_filter: str,
    kydao_player_id: str,
    status: str,
    last_game_page: int,
    games_processed: int,
) -> None:
    with engine.begin() as conn:
        conn.execute(
            text("""
                UPDATE kydao_crawl_players
                SET status=:status,last_game_page=:last_game_page,
                    games_processed=:games_processed,updated_at=now()
                WHERE scope=:scope AND directory_filter=:directory_filter
                  AND kydao_player_id=:kydao_player_id
            """),
            {
                "scope": scope,
                "directory_filter": directory_filter,
                "kydao_player_id": str(kydao_player_id),
                "status": status,
                "last_game_page": last_game_page,
                "games_processed": games_processed,
            },
        )


def _unfinished_players(
    engine: Engine,
    scope: str,
    directory_filter: str,
) -> list[dict[str, Any]]:
    with engine.connect() as conn:
        return [
            dict(row)
            for row in conn.execute(
                text("""
                    SELECT kydao_player_id,profile_url,player_name,nickname,player_id,
                           expected_games,status,last_game_page,games_processed
                    FROM kydao_crawl_players
                    WHERE scope=:scope AND directory_filter=:directory_filter
                      AND status IN ('pending','in_progress')
                    ORDER BY CASE status WHEN 'in_progress' THEN 0 ELSE 1 END,
                             updated_at,kydao_player_id
                """),
                {"scope": scope, "directory_filter": directory_filter},
            ).mappings()
        ]


def _all_player_checkpoints(
    engine: Engine,
    scope: str,
    directory_filter: str,
) -> list[dict[str, Any]]:
    with engine.connect() as conn:
        return [
            dict(row)
            for row in conn.execute(
                text("""
                    SELECT kydao_player_id,profile_url,player_name,nickname,player_id,
                           expected_games,status,last_game_page,games_processed
                    FROM kydao_crawl_players
                    WHERE scope=:scope AND directory_filter=:directory_filter
                """),
                {"scope": scope, "directory_filter": directory_filter},
            ).mappings()
        ]


def _selected_record(
    player: dict[str, Any],
    target_ids: set[int],
    target_keys: set[str],
    player_index: dict[str, dict[int, bool]],
) -> bool:
    name = str(player.get("clean_name") or player.get("player_name") or "")
    candidates = player_index.get(normalize_player_name(name), {})
    verified = [player_id for player_id, is_verified in candidates.items() if is_verified]
    if len(verified) == 1:
        matched_id = verified[0]
    elif len(candidates) == 1:
        matched_id = next(iter(candidates))
    else:
        matched_id = player.get("player_id")
    return matched_id in target_ids or normalize_player_name(name) in target_keys


def _crawl_player_games(
    engine: Engine,
    client: KydaoClient,
    scope: str,
    directory_filter: str,
    record: dict[str, Any],
    target_ids: set[int],
    target_keys: set[str],
    player_index: dict[str, dict[int, bool]],
    max_pages: int,
    stop_event: threading.Event,
    emit: Callable[[str], None],
    stats: dict[str, int],
) -> bool:
    checkpoint = _get_player_checkpoint(
        engine, scope, directory_filter, str(record["kydao_player_id"])
    )
    last_game_page = int(checkpoint.get("last_game_page") or 0)
    games_processed = int(checkpoint.get("games_processed") or 0)
    expected_games = record.get("games_expected")
    if expected_games is None:
        expected_games = checkpoint.get("expected_games")
    expected_games = int(expected_games) if expected_games is not None else None
    if expected_games == 0:
        _set_player_progress(
            engine, scope, directory_filter, str(record["kydao_player_id"]),
            "completed", last_game_page, games_processed,
        )
        return True

    total_pages = math.ceil(expected_games / GAMES_PER_PROFILE_PAGE) if expected_games else None
    page = last_game_page + 1
    if total_pages is not None and page > total_pages:
        _set_player_progress(
            engine, scope, directory_filter, str(record["kydao_player_id"]),
            "completed", last_game_page, games_processed,
        )
        return True
    if max_pages and page > max_pages:
        _set_player_progress(
            engine, scope, directory_filter, str(record["kydao_player_id"]),
            "in_progress", last_game_page, games_processed,
        )
        return False

    _set_player_progress(
        engine, scope, directory_filter, str(record["kydao_player_id"]),
        "in_progress", last_game_page, games_processed,
    )
    while not stop_event.is_set():
        if max_pages and page > max_pages:
            return False
        if total_pages is not None and page > total_pages:
            _set_player_progress(
                engine, scope, directory_filter, str(record["kydao_player_id"]),
                "completed", last_game_page, games_processed,
            )
            return True
        try:
            listings, _page_retries = retry_fetch(
                lambda: client.fetch_player_game_page(str(record["profile_url"]), page)
            )
        except Exception as exc:
            stats["failed"] += 1
            emit(f"ERROR: profile {record['clean_name']!r} page={page}: {exc}")
            return False
        stats["pages_scanned"] += 1
        stats["listings_seen"] += len(listings)
        if not listings:
            _set_player_progress(
                engine, scope, directory_filter, str(record["kydao_player_id"]),
                "completed", last_game_page, games_processed,
            )
            return True

        refs = [str(item["source_ref"]) for item in listings]
        existing_refs = _existing_refs(engine, refs)
        for listing in listings:
            if stop_event.is_set():
                return False
            source_ref = str(listing["source_ref"])
            if scope == "selected" and not _matches_player(
                listing, target_ids, target_keys, player_index
            ):
                stats["skipped_filter"] += 1
                continue
            if source_ref in existing_refs:
                stats["skipped_existing"] += 1
                mark_raw_game_duplicate(engine, listing)
                mark_failed_game_retried_ok(engine, source_ref)
                continue
            stage_raw_listing(engine, listing)
            stage = "fetch_detail"
            retry_count = 0
            try:
                detail, retry_count = retry_fetch(lambda: client.fetch_detail(listing))
                stage = "resolve_player"
                detail["red_player_id"] = resolve_player_id(
                    detail.get("red_player_raw"), player_index
                )
                detail["black_player_id"] = resolve_player_id(
                    detail.get("black_player_raw"), player_index
                )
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
                    str(record.get("clean_name") or record.get("player_name") or ""),
                    stage,
                    exc,
                    retry_count,
                )
                emit(f"ERROR: {source_ref}: {exc}")

        last_game_page = page
        games_processed = max(
            games_processed,
            (page - 1) * GAMES_PER_PROFILE_PAGE + len(listings),
        )
        stats["games_processed"] += len(listings)
        if (
            total_pages is not None and page >= total_pages
        ) or (
            total_pages is None and len(listings) < GAMES_PER_PROFILE_PAGE
        ):
            _set_player_progress(
                engine, scope, directory_filter, str(record["kydao_player_id"]),
                "completed", last_game_page, games_processed,
            )
            return True
        _set_player_progress(
            engine, scope, directory_filter, str(record["kydao_player_id"]),
            "in_progress", last_game_page, games_processed,
        )
        page += 1
    return False


def _player_record_from_checkpoint(row: dict[str, Any], directory_filter: str) -> dict[str, Any]:
    return {
        "kydao_player_id": str(row["kydao_player_id"]),
        "profile_url": row["profile_url"],
        "clean_name": row["player_name"],
        "nickname": row.get("nickname"),
        "games_expected": row.get("expected_games"),
        "directory_filter": directory_filter,
    }


def run_kydao_directory_crawl(
    mode: str,
    options: dict[str, Any],
    engine: Engine | None = None,
    client: KydaoClient | None = None,
    stop_event: threading.Event | None = None,
    emit: Callable[[str], None] | None = None,
) -> dict[str, int]:
    if mode not in {"by-players", "directory"}:
        raise ValueError(f"Unsupported directory crawl mode: {mode}")
    engine = engine or get_engine()
    client = client or KydaoClient(min_delay=float(options.get("min_delay", 1.0)))
    stop_event = stop_event or threading.Event()
    emit = emit or (lambda _message: None)
    scope = "selected" if mode == "by-players" else "directory"
    directory_filter = str(options.get("directory_filter") or "vietnam")
    if directory_filter not in {"vietnam", "champions", "all"}:
        raise ValueError(f"Unsupported Kydao directory filter: {directory_filter}")
    max_pages = int(options.get("max_pages", 0))
    max_directory_pages = int(options.get("max_directory_pages", 0))
    max_players = int(options.get("max_players", 0)) if scope == "directory" else 0
    if max_pages < 0 or max_directory_pages < 0 or max_players < 0:
        raise ValueError("Page limits must be zero or greater")

    rows = _player_rows(engine)
    target_ids: set[int] = set()
    target_keys: set[str] = set()
    if scope == "selected":
        requested_ids = options.get("player_ids")
        if requested_ids is None:
            requested_ids = [int(player["id"]) for player in rows if player.get("country") == "Việt Nam"]
        target_ids, target_keys, player_index = _target_keys(
            engine,
            [int(value) for value in requested_ids],
            [str(value) for value in options.get("player_names", [])],
        )
        if not target_ids and not target_keys:
            raise ValueError("Select at least one player or enter a player name")
    else:
        dictionary = _load_player_dictionary()
        player_index = build_player_index(rows, dictionary)

    state_key = _state_key(scope, directory_filter)
    target_signature = json.dumps(
        {
            "ids": sorted(target_ids),
            "keys": sorted(target_keys),
        },
        ensure_ascii=False,
        sort_keys=True,
    )
    if options.get("reset_checkpoint"):
        _reset_checkpoint(engine, scope, directory_filter)
    state = _load_state(engine, state_key)
    meta = state.get("meta") if isinstance(state.get("meta"), dict) else {}
    if scope == "selected" and meta.get("target_signature") != target_signature:
        state.update({"directory_page": 1, "directory_index": 0, "completed": False})
        meta["target_signature"] = target_signature
        _save_state(
            engine, scope, directory_filter, 1, 0, None, None, False, meta
        )
    elif "target_signature" not in meta and scope == "selected":
        meta["target_signature"] = target_signature

    stats = {
        "pages_scanned": 0,
        "listings_seen": 0,
        "players_seen": 0,
        "players_completed": 0,
        "games_processed": 0,
        "imported": 0,
        "skipped_existing": 0,
        "skipped_filter": 0,
        "failed": 0,
    }
    all_checkpoints = _all_player_checkpoints(engine, scope, directory_filter)
    found_ids = {
        int(row["player_id"])
        for row in all_checkpoints
        if row.get("player_id") is not None
    }
    found_names = {
        normalize_player_name(row.get("player_name"))
        for row in all_checkpoints
        if normalize_player_name(row.get("player_name"))
    }
    manually_requested = {
        normalize_player_name(name)
        for name in options.get("player_names", [])
        if normalize_player_name(name)
        and not player_index.get(normalize_player_name(name))
    }

    for row in _unfinished_players(engine, scope, directory_filter):
        if max_players and stats["players_completed"] >= max_players:
            break
        if stop_event.is_set():
            return stats
        if scope == "selected" and not _selected_record(row, target_ids, target_keys, player_index):
            continue
        record = _player_record_from_checkpoint(row, directory_filter)
        emit(f"Resuming {record['clean_name']} at game page {int(row['last_game_page'] or 0) + 1}.")
        completed = _crawl_player_games(
            engine, client, scope, directory_filter, record,
            target_ids, target_keys, player_index, max_pages, stop_event, emit, stats,
        )
        if completed:
            stats["players_completed"] += 1
            limit_label = str(max_players) if max_players else "all"
            emit(
                f"Finished player {record['clean_name']} "
                f"({stats['players_completed']}/{limit_label})."
            )
        elif stop_event.is_set():
            return stats

    if max_players and stats["players_completed"] >= max_players:
        return stats

    state = _load_state(engine, state_key)
    if state.get("completed"):
        return stats
    page = int(state.get("directory_page") or 1)
    start_index = int(state.get("directory_index") or 0)
    scanned_directory_pages = 0
    while not stop_event.is_set():
        if max_players and stats["players_completed"] >= max_players:
            break
        if max_directory_pages and page > max_directory_pages:
            break
        try:
            listings, _directory_retries = retry_fetch(
                lambda: client.fetch_directory_page(directory_filter, page)
            )
        except Exception as exc:
            stats["failed"] += 1
            emit(f"ERROR: directory {directory_filter} page={page}: {exc}")
            _save_state(
                engine, scope, directory_filter, page, start_index,
                None, None, False, meta,
            )
            break
        stats["pages_scanned"] += 1
        scanned_directory_pages += 1
        if not listings:
            _save_state(
                engine, scope, directory_filter, page, 0, None, None, True, meta
            )
            emit(f"Directory {directory_filter} ended at page {page - 1}.")
            break

        for index, record in enumerate(listings):
            if index < start_index:
                continue
            if stop_event.is_set():
                _save_state(
                    engine, scope, directory_filter, page, index, None, None, False, meta
                )
                return stats
            stats["players_seen"] += 1
            matching = scope == "directory" or _selected_record(
                record, target_ids, target_keys, player_index
            )
            if not matching:
                _save_state(
                    engine, scope, directory_filter, page, index + 1,
                    None, None, False, meta,
                )
                continue

            checkpoint = _get_player_checkpoint(
                engine, scope, directory_filter, str(record["kydao_player_id"])
            )
            if checkpoint.get("status") == "completed":
                _save_state(
                    engine, scope, directory_filter, page, index + 1,
                    None, None, False, meta,
                )
                continue

            player = upsert_directory_player(engine, record)
            record["player_id"] = int(player["id"])
            _add_player_to_index(player_index, player)
            if scope == "selected":
                found_ids.add(int(player["id"]))
                found_names.add(normalize_player_name(record["clean_name"]))
            _save_player_checkpoint(
                engine, scope, directory_filter, record, int(player["id"])
            )
            checkpoint = _get_player_checkpoint(
                engine, scope, directory_filter, str(record["kydao_player_id"])
            )
            _save_state(
                engine, scope, directory_filter, page, index,
                str(record["kydao_player_id"]), str(record["clean_name"]), False, meta,
            )
            if checkpoint.get("status") != "completed":
                completed = _crawl_player_games(
                    engine, client, scope, directory_filter, record,
                    target_ids, target_keys, player_index, max_pages, stop_event, emit, stats,
                )
                if completed:
                    stats["players_completed"] += 1
                    limit_label = str(max_players) if max_players else "all"
                    emit(
                        f"Finished player {record['clean_name']} "
                        f"({stats['players_completed']}/{limit_label})."
                    )
                if not completed and stop_event.is_set():
                    return stats
            _save_state(
                engine, scope, directory_filter, page, index + 1,
                None, None, False, meta,
            )
            emit(
                f"Directory page {page}: {record['clean_name']} "
                f"({record.get('games_expected') or 0} games), "
                f"profile checkpoint page {checkpoint.get('last_game_page', 0)}."
            )
            if max_players and stats["players_completed"] >= max_players:
                return stats

        start_index = 0
        page += 1
        _save_state(
            engine, scope, directory_filter, page, 0, None, None, False, meta
        )
        if scope == "selected":
            if target_ids.issubset(found_ids) and manually_requested.issubset(found_names):
                _save_state(
                    engine, scope, directory_filter, page - 1, len(listings),
                    None, None, True, meta,
                )
                break

    return stats


def directory_checkpoint(
    engine: Engine | None = None,
    scope: str = "directory",
    directory_filter: str = "vietnam",
) -> dict[str, Any]:
    if scope not in {"directory", "selected"}:
        raise ValueError("scope must be directory or selected")
    if directory_filter not in {"vietnam", "champions", "all"}:
        raise ValueError("Unsupported Kydao directory filter")
    engine = engine or get_engine()
    state = _load_state(engine, _state_key(scope, directory_filter))
    with engine.connect() as conn:
        counts = {
            str(row["status"]): int(row["count"])
            for row in conn.execute(
                text("""
                    SELECT status,count(*) AS count FROM kydao_crawl_players
                    WHERE scope=:scope AND directory_filter=:directory_filter
                    GROUP BY status
                """),
                {"scope": scope, "directory_filter": directory_filter},
            ).mappings()
        }
        active = conn.execute(
            text("""
                SELECT player_name,status,last_game_page,games_processed,expected_games,updated_at
                FROM kydao_crawl_players
                WHERE scope=:scope AND directory_filter=:directory_filter
                  AND status='in_progress'
                ORDER BY updated_at DESC LIMIT 1
            """),
            {"scope": scope, "directory_filter": directory_filter},
        ).mappings().one_or_none()
    return {
        "scope": scope,
        "directory_filter": directory_filter,
        "directory_page": int(state.get("directory_page") or 1),
        "directory_index": int(state.get("directory_index") or 0),
        "current_player_name": state.get("current_player_name"),
        "completed": bool(state.get("completed")),
        "players": {
            "pending": counts.get("pending", 0),
            "in_progress": counts.get("in_progress", 0),
            "completed": counts.get("completed", 0),
        },
        "active_player": dict(active) if active else None,
        "updated_at": state.get("updated_at"),
    }
