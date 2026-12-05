"""Single-threaded crawler for the public 01xq game APIs.

Raw JSON is stored in raw_01xq_games. Normalization lives in the converter.
One requests.Session keeps the ASPSESSIONID cookie for the whole run.
"""

from __future__ import annotations

import argparse
import hashlib
import html.parser
import json
import random
import re
import signal
import time
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import requests
from sqlalchemy import text
from sqlalchemy.engine import Engine

from backend.db import apply_schema, get_engine
from backend.importers.xq01_converter import (
    convert_pending,
    parse_result,
    sample_converted,
    usable_analysis,
)
from backend.importers.game_hygiene import is_ignored_source

API_URL = "https://www.01xq.com/asp/api.asp"
SEARCH_URL = "https://www.01xq.com/search.asp"
SOURCE_NAME = "01xq"
WHITELIST_PATH = Path(__file__).resolve().parents[1] / "data" / "kythu.json"
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
    ),
    "Referer": "https://www.01xq.com/xqgame/analysis/Analysis.asp",
    "Origin": "https://www.01xq.com",
    "Accept": "application/json, text/javascript, */*; q=0.01",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
}


def is_short_draw(game: dict[str, Any], min_draw_ply: int) -> bool:
    if min_draw_ply <= 0 or parse_result(game.get("nResult"), str(game.get("title") or "")) != "draw":
        return False
    contents = re.sub(r"\s+", "", str(game.get("Contents") or ""))
    if not contents.isdigit() or len(contents) % 4:
        return False
    return len(contents) // 4 < min_draw_ply


def normalize_player_name(name: Any) -> str:
    return re.sub(r"\s+", "", str(name or "")).casefold()


def terminal_text(value: Any) -> str:
    return str(value).encode("ascii", "backslashreplace").decode("ascii")


def load_whitelist(only_nicknamed: bool = False) -> list[dict[str, Any]]:
    with open(WHITELIST_PATH, encoding="utf-8") as file:
        players = json.load(file)
    if not isinstance(players, list):
        raise ValueError(f"{WHITELIST_PATH} must contain a JSON array")
    selected = [
        player
        for player in players
        if isinstance(player, dict)
        and player.get("zh")
        and (not only_nicknamed or str(player.get("nickname") or "").strip())
    ]
    if not selected:
        raise ValueError(f"{WHITELIST_PATH} contains no usable players")
    return selected


def _player_name_values(player: dict[str, Any]) -> tuple[Any, ...]:
    aliases = player.get("aliases")
    return (
        player.get("zh"),
        player.get("vi"),
        player.get("pinyin"),
        *(aliases if isinstance(aliases, list) else ()),
    )


def whitelist_names(players: list[dict[str, Any]]) -> set[str]:
    return {
        normalized
        for player in players
        for value in _player_name_values(player)
        if (normalized := normalize_player_name(value))
    }


def matches_whitelist(red_name: Any, black_name: Any, names: set[str], both_players: bool) -> bool:
    red_matches = normalize_player_name(red_name) in names
    black_matches = normalize_player_name(black_name) in names
    return red_matches and black_matches if both_players else red_matches or black_matches


def resolve_players(tokens: list[str], players: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_name = {
        normalize_player_name(value): player
        for player in players
        for value in _player_name_values(player)
        if normalize_player_name(value)
    }
    resolved = []
    seen = set()
    for token in tokens:
        player = by_name.get(normalize_player_name(token))
        if player is None:
            raise ValueError(f"player not found in kythu.json: {terminal_text(token)}")
        if player["zh"] not in seen:
            resolved.append(player)
            seen.add(player["zh"])
    return resolved


class GameSearchParser(html.parser.HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.games: list[dict[str, str]] = []
        self.invalid_ids: list[str] = []
        self._href: str | None = None
        self._text: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() != "a":
            return
        href = dict(attrs).get("href")
        if href and "gview.asp" in href.lower():
            self._href = href
            self._text = []

    def handle_data(self, data: str) -> None:
        if self._href is not None:
            self._text.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() != "a" or self._href is None:
            return
        query = parse_qs(urlparse(self._href).query)
        did = next(iter(query.get("id", [])), "").strip()
        names = re.split(r"\s+vs\.?\s+", " ".join(self._text).strip(), maxsplit=1, flags=re.IGNORECASE)
        if did:
            if not re.fullmatch(r"[0-9]+", did):
                self.invalid_ids.append(did)
            else:
                self.games.append({
                    "did": did,
                    "red_name": names[0].strip() if len(names) == 2 else "",
                    "black_name": names[1].strip() if len(names) == 2 else "",
                })
        self._href = None
        self._text = []


class CrawlStopped(Exception):
    """Raised when the remote site answers 403 or 429 too many times."""


class Xq01Crawler:
    def __init__(
        self,
        engine: Engine,
        min_delay: float,
        max_delay: float,
        force: bool,
        skip_delay: float = 0.7,
        whitelist: set[str] | None = None,
        both_players: bool = False,
        min_draw_ply: int = 0,
    ) -> None:
        if min_draw_ply < 0:
            raise ValueError("min_draw_ply must be non-negative")
        self.engine = engine
        self.min_delay = min_delay
        self.max_delay = max_delay
        self.force = force
        self.skip_delay = skip_delay
        self.whitelist = whitelist or set()
        self.both_players = both_players
        self.min_draw_ply = min_draw_ply
        self.stop = False
        self.session = requests.Session()
        self.session.headers.update(HEADERS)
        self._calls = 0
        self._blocked = 0
        self._skip_delay_satisfied = False
        self.scanned = 0
        self.saved = 0
        self.skipped_existing = 0
        self.skipped_missing = 0
        self.skipped_filter = 0
        self.skipped_short_draws = 0
        self.valid_ids: list[int] = []

    def request_stop(self, *_args: Any) -> None:
        self.stop = True
        print("stop requested; finishing the current id and saving state", flush=True)

    def _pause(self, fast_skip: bool = False) -> None:
        if fast_skip and self._skip_delay_satisfied:
            self._skip_delay_satisfied = False
            return
        if self._calls == 0:
            self._calls += 1
            return
        self._calls += 1
        delay = random.uniform(self.min_delay, self.max_delay)
        deadline = time.monotonic() + delay
        while time.monotonic() < deadline:
            if self.stop:
                return
            time.sleep(0.1)

    def _get_json(
        self,
        *,
        params: dict[str, Any] | None = None,
        data: dict[str, Any] | None = None,
        fast_skip: bool = False,
    ) -> dict[str, Any] | None:
        """GET or POST one API call. Network blips retry; repeated 403/429 stops the run."""
        for attempt in range(4):
            if self.stop:
                return None
            self._pause(fast_skip=fast_skip)
            if self.stop:
                return None
            try:
                if data is None:
                    response = self.session.get(API_URL, params=params, timeout=30)
                else:
                    response = self.session.post(API_URL, data=data, timeout=30)
            except requests.RequestException as exc:
                wait = 2 ** attempt
                print(f"network retry in {wait}s: {exc}", flush=True)
                time.sleep(wait)
                continue
            if response.status_code in (403, 429):
                self._blocked += 1
                print(f"http {response.status_code} strike {self._blocked}", flush=True)
                if self._blocked >= 3:
                    raise CrawlStopped(f"HTTP {response.status_code} repeated")
                time.sleep(2 ** attempt)
                continue
            self._blocked = 0
            if response.status_code >= 500:
                time.sleep(2 ** attempt)
                continue
            response.encoding = response.encoding or "utf-8"
            try:
                payload = response.json()
            except ValueError:
                payload = json.loads(response.content.decode("utf-8", errors="replace"))
            return payload if isinstance(payload, dict) else None
        return None

    def fetch_game(self, source_id: int | str, fast_skip: bool = False) -> dict[str, Any] | None:
        payload = self._get_json(
            params={"type": "getGameData", "id": source_id},
            fast_skip=fast_skip,
        )
        if payload is None:
            return None
        if not payload.get("success"):
            message = str(payload.get("errMsg") or "")
            print(f"skip {source_id}: missing/unpublished {message}".strip(), flush=True)
            return None
        data = payload.get("data")
        if not isinstance(data, dict) or not str(data.get("Contents") or "").strip():
            print(f"skip {source_id}: missing/unpublished empty contents", flush=True)
            return None
        return data

    def fetch_analysis(self, comm_id: str) -> dict[str, Any] | None:
        payload = self._get_json(data={"type": "gameAnalysis", "cid": comm_id})
        if not payload or not payload.get("success"):
            return None
        return usable_analysis(payload.get("data"))

    def already_stored(self, source_id: int | str) -> bool:
        lookup_id = str(source_id).strip()
        with self.engine.connect() as conn:
            found = conn.execute(
                text(
                    """
                    SELECT 1
                    FROM raw_01xq_games
                    WHERE comm_id = :lookup_id
                       OR source_id = CASE
                            WHEN CAST(:lookup_id AS text) ~ '^[0-9]+$'
                            THEN CAST(:lookup_id AS bigint)
                            ELSE NULL
                          END
                    UNION ALL
                    SELECT 1 FROM games
                    WHERE source_type = '01xq' AND source_ref = :lookup_id
                    LIMIT 1
                    """
                ),
                {"lookup_id": lookup_id},
            ).scalar()
        return found is not None

    def is_ignored(self, source_id: int | str) -> bool:
        with self.engine.connect() as conn:
            return is_ignored_source(conn, source_id)

    def store(self, game: dict[str, Any], analysis: dict[str, Any] | None) -> None:
        source_id = int(game["nId"])
        analysis = usable_analysis(analysis)
        with self.engine.begin() as conn:
            if conn.execute(
                text("SELECT 1 FROM ignored_01xq_games WHERE source_game_id=:source_id FOR SHARE"),
                {"source_id": source_id},
            ).first():
                self.skipped_existing += 1
                print(f"skip {source_id}: blacklisted by administrator", flush=True)
                return
            conn.execute(
                text(
                    """
                    INSERT INTO raw_01xq_games (source_id, comm_id, game_json, analysis_json, convert_status, fetched_at)
                    VALUES (
                        :source_id, :comm_id, CAST(:game_json AS jsonb),
                        CAST(:analysis_json AS jsonb), 'pending', now()
                    )
                    ON CONFLICT (source_id) DO UPDATE SET
                        comm_id = EXCLUDED.comm_id,
                        game_json = EXCLUDED.game_json,
                        analysis_json = EXCLUDED.analysis_json,
                        convert_status = 'pending',
                        convert_error = NULL,
                        fetched_at = now(),
                        converted_at = NULL
                    """
                ),
                {
                    "source_id": source_id,
                    "comm_id": str(game.get("cCommId") or ""),
                    "game_json": json.dumps(game, ensure_ascii=False),
                    "analysis_json": json.dumps(analysis, ensure_ascii=False) if analysis is not None else None,
                },
            )
        self.saved += 1
        self.valid_ids.append(source_id)
        print(f"saved {source_id} analysis={'yes' if analysis else 'no'}", flush=True)

    def skip_filtered(
        self,
        source_id: int | str,
        red_name: str,
        black_name: str,
        reason: str = "outside whitelist",
    ) -> None:
        self.skipped_filter += 1
        print(
            f"fast-skip {source_id}: {reason} "
            f"({terminal_text(red_name)} vs {terminal_text(black_name)})",
            flush=True,
        )
        deadline = time.monotonic() + self.skip_delay
        while time.monotonic() < deadline and not self.stop:
            time.sleep(min(0.1, deadline - time.monotonic()))
        self._skip_delay_satisfied = True

    def ingest(
        self,
        source_id: int | str,
        already_checked: bool = False,
        dedupe_always: bool = False,
        required_players: set[str] | None = None,
    ) -> str:
        """Fetch one id. Returns 'saved', 'missing', 'exists', or 'stopped'."""
        if self.stop:
            return "stopped"
        if not re.fullmatch(r"[0-9]+", str(source_id).strip()):
            print(f"skip invalid 01xq game id: {terminal_text(source_id)}", flush=True)
            self.skipped_missing += 1
            return "missing"
        self.scanned += 1
        if self.is_ignored(source_id):
            self.skipped_existing += 1
            return "ignored"
        if not already_checked and (dedupe_always or not self.force) and self.already_stored(source_id):
            self.skipped_existing += 1
            return "exists"
        game = self.fetch_game(source_id, fast_skip=bool(self.whitelist))
        if game is None and self.stop:
            return "stopped"
        if not game:
            self.skipped_missing += 1
            return "missing"
        actual_source_id = str(game.get("nId") or "").strip()
        if not re.fullmatch(r"[0-9]+", actual_source_id):
            print(f"skip invalid game response id for {source_id}: {terminal_text(actual_source_id)}", flush=True)
            self.skipped_missing += 1
            return "missing"
        actual_id = int(actual_source_id)
        if actual_id != int(source_id) and self.is_ignored(actual_id):
            self.skipped_existing += 1
            return "ignored"
        if actual_id != source_id and (dedupe_always or not self.force) and self.already_stored(actual_id):
            self.skipped_existing += 1
            return "exists"
        red_name = str(game.get("RName") or "")
        black_name = str(game.get("BName") or "")
        if required_players and not (
            normalize_player_name(red_name) in required_players
            or normalize_player_name(black_name) in required_players
        ):
            self.skip_filtered(
                actual_id,
                red_name,
                black_name,
                reason="not the selected player",
            )
            return "filtered"
        if self.whitelist and not matches_whitelist(
            red_name, black_name, self.whitelist, self.both_players
        ):
            self.skip_filtered(actual_id, red_name, black_name)
            return "filtered"
        if is_short_draw(game, self.min_draw_ply):
            self.skipped_short_draws += 1
            short_draw_ply = len(re.sub(r"\s+", "", str(game.get("Contents") or ""))) // 4
            print(
                f"skip {actual_id}: short draw "
                f"({short_draw_ply} ply < {self.min_draw_ply})",
                flush=True,
            )
            return "short_draw"
        comm_id = str(game.get("cCommId") or "").strip()
        analysis = self.fetch_analysis(comm_id) if comm_id and not self.stop else None
        self.store(game, analysis)
        return "saved"

    def fetch_search_page(self, player_name: str, page: int) -> list[dict[str, str]] | None:
        for attempt in range(4):
            if self.stop:
                return None
            self._pause(fast_skip=True)
            if self.stop:
                return None
            try:
                response = self.session.get(
                    SEARCH_URL,
                    params={"q": player_name, "type": "game", "page": page},
                    headers={"Accept": "text/html,application/xhtml+xml"},
                    timeout=30,
                )
            except requests.RequestException as exc:
                wait = 2 ** attempt
                print(
                    f"search retry for {terminal_text(player_name)} page {page} in {wait}s: {exc}",
                    flush=True,
                )
                time.sleep(wait)
                continue
            if response.status_code in (403, 429):
                self._blocked += 1
                print(f"search http {response.status_code} strike {self._blocked}", flush=True)
                if self._blocked >= 3:
                    raise CrawlStopped(f"HTTP {response.status_code} repeated")
                time.sleep(2 ** attempt)
                continue
            self._blocked = 0
            if response.status_code >= 500:
                time.sleep(2 ** attempt)
                continue
            if response.status_code >= 400:
                print(
                    f"search http {response.status_code} for {terminal_text(player_name)} page {page}",
                    flush=True,
                )
                return None
            parser = GameSearchParser()
            parser.feed(response.text)
            for invalid_id in parser.invalid_ids:
                print(f"skip search result with invalid 01xq game id: {terminal_text(invalid_id)}", flush=True)
            unique: dict[str, dict[str, str]] = {}
            for game in parser.games:
                unique.setdefault(game["did"], game)
            return list(unique.values())
        return None


def load_state(engine: Engine, source_name: str = SOURCE_NAME) -> dict[str, Any]:
    with engine.connect() as conn:
        row = conn.execute(
            text("SELECT newest_id, oldest_id, meta FROM crawler_state WHERE source_name = :name"),
            {"name": source_name},
        ).mappings().first()
    if not row:
        return {"newest_id": None, "oldest_id": None, "meta": {}}
    meta = row["meta"] or {}
    if isinstance(meta, str):
        meta = json.loads(meta)
    return {"newest_id": row["newest_id"], "oldest_id": row["oldest_id"], "meta": meta}


def save_state(
    engine: Engine,
    newest: int | None,
    oldest: int | None,
    meta: dict[str, Any],
    source_name: str = SOURCE_NAME,
) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                INSERT INTO crawler_state (source_name, newest_id, oldest_id, last_run_at, meta)
                VALUES (:name, :newest, :oldest, now(), CAST(:meta AS jsonb))
                ON CONFLICT (source_name) DO UPDATE SET
                    newest_id = CASE
                        WHEN EXCLUDED.newest_id IS NULL THEN crawler_state.newest_id
                        WHEN crawler_state.newest_id IS NULL THEN EXCLUDED.newest_id
                        ELSE GREATEST(crawler_state.newest_id, EXCLUDED.newest_id)
                    END,
                    oldest_id = CASE
                        WHEN EXCLUDED.oldest_id IS NULL THEN crawler_state.oldest_id
                        WHEN crawler_state.oldest_id IS NULL THEN EXCLUDED.oldest_id
                        ELSE LEAST(crawler_state.oldest_id, EXCLUDED.oldest_id)
                    END,
                    last_run_at = now(),
                    meta = EXCLUDED.meta
                """
            ),
            {
                "name": source_name,
                "newest": newest,
                "oldest": oldest,
                "meta": json.dumps(meta, ensure_ascii=False),
            },
        )


def _bounds(crawler: Xq01Crawler) -> tuple[int | None, int | None]:
    if not crawler.valid_ids:
        return None, None
    return max(crawler.valid_ids), min(crawler.valid_ids)


def run_range(crawler: Xq01Crawler, start_id: int, end_id: int) -> None:
    step = 1 if start_id <= end_id else -1
    for source_id in range(start_id, end_id + step, step):
        if crawler.stop:
            break
        crawler.ingest(source_id)
    newest, _lowest = _bounds(crawler)
    # A finished range records the whole window as the low-water mark.
    oldest = min(start_id, end_id) if not crawler.stop else _lowest
    save_state(
        crawler.engine,
        newest,
        oldest,
        {"mode": "range", "start_id": start_id, "end_id": end_id, "stopped": crawler.stop},
    )


def run_probe(
    crawler: Xq01Crawler,
    seed_id: int,
    max_empty_streak: int,
    limit: int | None = None,
) -> int | None:
    source_id = seed_id
    empty_streak = 0
    while (
        empty_streak < max_empty_streak
        and not crawler.stop
        and (limit is None or crawler.saved < limit)
    ):
        outcome = crawler.ingest(source_id)
        if outcome == "stopped":
            break
        if outcome == "missing":
            empty_streak += 1
        else:
            empty_streak = 0
        source_id += 1
    newest, _lowest = _bounds(crawler)
    save_state(
        crawler.engine,
        newest,
        None,
        {"mode": "probe-peak", "seed_id": seed_id, "saved": crawler.saved, "stopped": crawler.stop},
    )
    return newest


def run_backfill(crawler: Xq01Crawler, limit: int, seed_id: int, max_empty_streak: int) -> None:
    state = load_state(crawler.engine)
    oldest = state["oldest_id"]
    if oldest is None:
        print("no oldest_id; probing the current peak first", flush=True)
        run_probe(crawler, seed_id, max_empty_streak, limit=limit)
        crawler.valid_ids.clear()
        state = load_state(crawler.engine)
        oldest = state["oldest_id"] if state["oldest_id"] is not None else state["newest_id"]
    if oldest is None:
        print("backfill has no starting id", flush=True)
        return
    source_id = int(oldest) - 1
    found = crawler.saved
    lowest_visited = int(oldest)
    while found < limit and source_id > 0 and not crawler.stop:
        outcome = crawler.ingest(source_id)
        lowest_visited = source_id
        if outcome == "saved":
            found += 1
        if outcome == "stopped":
            break
        source_id -= 1
    save_state(
        crawler.engine,
        None,
        lowest_visited,
        {"mode": "backfill", "found": found, "skipped_filter": crawler.skipped_filter, "stopped": crawler.stop},
    )


def run_sync_new(crawler: Xq01Crawler, lookback: int, max_empty_streak: int, seed_id: int, limit: int) -> None:
    state = load_state(crawler.engine)
    newest = state["newest_id"]
    if newest is None:
        print("no newest_id; probing the current peak first", flush=True)
        newest = run_probe(crawler, seed_id, max_empty_streak, limit=limit)
        crawler.valid_ids.clear()
        if newest is None:
            print("sync-new has no peak", flush=True)
            return
    source_id = max(1, int(newest) - lookback)
    empty_streak = 0
    found = crawler.saved
    while found < limit and not crawler.stop:
        past_peak = source_id > int(newest)
        outcome = crawler.ingest(source_id)
        if outcome == "stopped":
            break
        if outcome == "saved":
            found += 1
        if past_peak and outcome == "missing":
            empty_streak += 1
            if empty_streak >= max_empty_streak:
                break
        elif outcome in ("saved", "exists"):
            empty_streak = 0
        source_id += 1
    found_newest, _lowest = _bounds(crawler)
    save_state(
        crawler.engine,
        found_newest,
        None,
        {
            "mode": "sync-new",
            "lookback": lookback,
            "found": found,
            "skipped_filter": crawler.skipped_filter,
            "stopped": crawler.stop,
        },
    )


def _player_state_name(player_name: str) -> str:
    digest = hashlib.sha256(normalize_player_name(player_name).encode("utf-8")).hexdigest()[:16]
    return f"{SOURCE_NAME}:player:{digest}"


def _save_player_progress(
    crawler: Xq01Crawler,
    player_name: str,
    page: int,
    offset: int,
    state_name: str,
    exhausted: bool = False,
) -> None:
    save_state(
        crawler.engine,
        None,
        None,
        {
            "mode": "by-players",
            "player": player_name,
            "page": page,
            "offset": offset,
            "exhausted": exhausted,
            "stopped": crawler.stop,
        },
        source_name=state_name,
    )


def run_by_players(
    crawler: Xq01Crawler,
    players: list[dict[str, Any]],
    max_pages: int,
    limit: int,
) -> None:
    for player in players:
        if crawler.stop or crawler.saved >= limit:
            break
        player_name = str(player["zh"])
        state_name = _player_state_name(player_name)
        state = load_state(crawler.engine, state_name)
        meta = state["meta"]
        page = max(1, int(meta.get("page") or 1))
        offset = max(0, int(meta.get("offset") or 0))
        pages_read = 0
        selected_names = whitelist_names([player])
        print(
            f"by-players: {terminal_text(player_name)} "
            f"({terminal_text(player.get('vi') or player.get('pinyin') or '')}) "
            f"starting page={page} offset={offset}",
            flush=True,
        )
        while pages_read < max_pages and not crawler.stop and crawler.saved < limit:
            games = crawler.fetch_search_page(player_name, page)
            if crawler.stop:
                break
            if games is None:
                print(
                    f"{terminal_text(player_name)}: search failed on page {page}; "
                    "will resume there next run",
                    flush=True,
                )
                _save_player_progress(crawler, player_name, page, offset, state_name)
                break
            if not games:
                print(f"{terminal_text(player_name)}: no games on page {page}; search cycle complete", flush=True)
                _save_player_progress(crawler, player_name, 1, 0, state_name, exhausted=True)
                break
            pages_read += 1
            if offset >= len(games):
                page += 1
                offset = 0
                _save_player_progress(crawler, player_name, page, offset, state_name)
                continue
            while offset < len(games) and not crawler.stop and crawler.saved < limit:
                result = games[offset]
                did = result["did"]
                if crawler.already_stored(did):
                    crawler.scanned += 1
                    crawler.skipped_existing += 1
                    print(f"skip {did}: already stored", flush=True)
                elif result["red_name"] and result["black_name"] and (
                    not (
                        normalize_player_name(result["red_name"]) in selected_names
                        or normalize_player_name(result["black_name"]) in selected_names
                    )
                    or not matches_whitelist(
                        result["red_name"],
                        result["black_name"],
                        crawler.whitelist,
                        crawler.both_players,
                    )
                ):
                    crawler.scanned += 1
                    crawler.skip_filtered(
                        did,
                        result["red_name"],
                        result["black_name"],
                        reason="not the selected player or outside whitelist",
                    )
                else:
                    outcome = crawler.ingest(
                        did,
                        already_checked=True,
                        dedupe_always=True,
                        required_players=selected_names,
                    )
                    if outcome == "stopped":
                        _save_player_progress(crawler, player_name, page, offset, state_name)
                        break
                offset += 1
                _save_player_progress(crawler, player_name, page, offset, state_name)
            if crawler.stop or crawler.saved >= limit:
                break
            if offset >= len(games):
                page += 1
                offset = 0
                _save_player_progress(crawler, player_name, page, offset, state_name)
        print(
            f"{terminal_text(player_name)}: pages={pages_read} saved_total={crawler.saved} "
            f"skipped_existing={crawler.skipped_existing} fast_skipped={crawler.skipped_filter}",
            flush=True,
        )


def run_retry_analysis(crawler: Xq01Crawler) -> None:
    """Call only the analysis API for staged games that still have no usable AI payload."""
    with crawler.engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT source_id, comm_id
                FROM raw_01xq_games
                WHERE comm_id IS NOT NULL AND btrim(comm_id) <> ''
                  AND (
                        analysis_json IS NULL
                     OR analysis_json->>'score' IN ('null', 'none', '')
                     OR analysis_json->>'excite' = 'null'
                     OR analysis_json->>'report' = 'null'
                     OR (
                            jsonb_typeof(analysis_json->'scores') = 'array'
                        AND jsonb_array_length(analysis_json->'scores') = 0
                        AND jsonb_typeof(analysis_json->'score') IS DISTINCT FROM 'object'
                        )
                  )
                ORDER BY source_id
                """
            )
        ).mappings().all()
    updated = 0
    still_missing = 0
    for row in rows:
        if crawler.stop:
            break
        source_id = int(row["source_id"])
        analysis = crawler.fetch_analysis(str(row["comm_id"]).strip())
        if analysis is None and crawler.stop:
            break
        if analysis is None:
            still_missing += 1
            with crawler.engine.begin() as conn:
                conn.execute(
                    text(
                        """
                        UPDATE raw_01xq_games
                        SET analysis_json = NULL
                        WHERE source_id = :source_id AND analysis_json IS NOT NULL
                        """
                    ),
                    {"source_id": source_id},
                )
            print(f"retry {source_id}: still no analysis", flush=True)
            continue
        with crawler.engine.begin() as conn:
            conn.execute(
                text(
                    """
                    UPDATE raw_01xq_games
                    SET analysis_json = CAST(:analysis_json AS jsonb),
                        convert_status = 'pending',
                        convert_error = NULL,
                        converted_at = NULL
                    WHERE source_id = :source_id
                    """
                ),
                {
                    "source_id": source_id,
                    "analysis_json": json.dumps(analysis, ensure_ascii=False),
                },
            )
        updated += 1
        print(f"retry {source_id}: analysis updated", flush=True)
    print(f"retry_seen={len(rows)} updated={updated} still_missing={still_missing}", flush=True)
    save_state(
        crawler.engine,
        None,
        None,
        {"mode": "retry-analysis", "seen": len(rows), "updated": updated, "still_missing": still_missing, "stopped": crawler.stop},
    )


def print_acceptance(engine: Engine, crawler: Xq01Crawler, start_id: int | None, end_id: int | None) -> None:
    state = load_state(engine)
    with engine.connect() as conn:
        analysis_count = conn.execute(
            text(
                """
                SELECT count(*) FROM games
                WHERE source_type = '01xq' AND ai_analysis IS NOT NULL
                """
            )
        ).scalar_one()
        game_count = conn.execute(
            text("SELECT count(*) FROM games WHERE source_type = '01xq'")
        ).scalar_one()
    sample = sample_converted(engine, start_id, end_id)
    print("--- acceptance ---", flush=True)
    print(f"scanned={crawler.scanned}", flush=True)
    print(f"saved={crawler.saved}", flush=True)
    print(f"skipped_existing={crawler.skipped_existing}", flush=True)
    print(f"skipped_missing={crawler.skipped_missing}", flush=True)
    print(f"fast_skipped_outside_filter={crawler.skipped_filter}", flush=True)
    print(f"skipped_short_draws={crawler.skipped_short_draws}", flush=True)
    print(f"games_01xq={game_count}", flush=True)
    print(f"games_with_ai={analysis_count}", flush=True)
    print(f"oldest_id={state['oldest_id']}", flush=True)
    print(f"newest_id={state['newest_id']}", flush=True)
    print("sample " + json.dumps(sample, ensure_ascii=False), flush=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Crawl 01xq games into raw_01xq_games.")
    parser.add_argument(
        "--mode",
        required=True,
        choices=("range", "backfill", "sync-new", "probe-peak", "retry-analysis", "by-players"),
    )
    parser.add_argument("--start-id", type=int)
    parser.add_argument("--end-id", type=int)
    parser.add_argument("--limit", type=int, default=20)
    parser.add_argument("--lookback", type=int, default=50)
    parser.add_argument("--seed-id", type=int, default=122820)
    parser.add_argument("--max-empty-streak", type=int, default=30)
    parser.add_argument("--min-delay", type=float, default=1.2)
    parser.add_argument("--max-delay", type=float, default=2.5)
    parser.add_argument("--skip-delay", type=float, default=0.7)
    parser.add_argument(
        "--min-draw-ply",
        type=int,
        default=0,
        help="Skip drawn games shorter than this many mainline half-moves; 0 disables the filter.",
    )
    parser.add_argument("--filter-whitelist", action="store_true")
    parser.add_argument("--both-players", action="store_true")
    parser.add_argument("--max-pages", type=int)
    player_selection = parser.add_mutually_exclusive_group()
    player_selection.add_argument("--player", help="One Chinese or Vietnamese player name from kythu.json.")
    player_selection.add_argument("--players", help="Comma-separated Chinese or Vietnamese player names.")
    player_selection.add_argument("--only-nicknamed", action="store_true")
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--convert", action="store_true")
    args = parser.parse_args(argv)
    if args.min_delay < 0 or args.max_delay < args.min_delay:
        parser.error("--max-delay must be greater than or equal to --min-delay")
    if args.skip_delay < 0:
        parser.error("--skip-delay must be non-negative")
    if args.min_draw_ply < 0:
        parser.error("--min-draw-ply must be non-negative")
    if args.limit < 1:
        parser.error("--limit must be positive")
    if args.mode == "range" and (args.start_id is None or args.end_id is None):
        parser.error("range mode needs --start-id and --end-id")
    if args.mode == "by-players":
        if args.max_pages is None:
            args.max_pages = 10
        if args.max_pages < 1:
            parser.error("--max-pages must be positive")
    elif args.player or args.players or args.only_nicknamed or args.max_pages is not None:
        parser.error("--player, --players, --only-nicknamed, and --max-pages are for by-players mode")
    if args.filter_whitelist and args.mode not in ("backfill", "sync-new"):
        parser.error("--filter-whitelist is supported only with backfill and sync-new")
    if args.both_players and args.mode not in ("by-players", "backfill", "sync-new"):
        parser.error("--both-players is supported only with by-players, backfill, and sync-new")
    if args.both_players and args.mode in ("backfill", "sync-new") and not args.filter_whitelist:
        parser.error("--both-players requires --filter-whitelist in backfill/sync-new mode")

    selected_players: list[dict[str, Any]] = []
    whitelist: set[str] = set()
    if args.mode == "by-players" or args.filter_whitelist:
        try:
            all_players = load_whitelist()
            whitelist = whitelist_names(all_players)
            if not whitelist:
                parser.error(f"{WHITELIST_PATH} contains no usable player names")
            if args.mode == "by-players":
                if args.player:
                    selected_players = resolve_players([args.player], all_players)
                elif args.players:
                    tokens = [token.strip() for token in args.players.split(",") if token.strip()]
                    if not tokens:
                        parser.error("--players must contain at least one name")
                    selected_players = resolve_players(tokens, all_players)
                elif args.only_nicknamed:
                    selected_players = load_whitelist(only_nicknamed=True)
                else:
                    selected_players = all_players
                if not selected_players:
                    parser.error("no players selected from backend/data/kythu.json")
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            parser.error(str(exc))
    engine = get_engine()
    apply_schema(engine)
    crawler = Xq01Crawler(
        engine,
        args.min_delay,
        args.max_delay,
        args.force,
        skip_delay=args.skip_delay,
        whitelist=whitelist if args.filter_whitelist or args.mode == "by-players" else None,
        both_players=args.both_players,
        min_draw_ply=args.min_draw_ply,
    )
    if args.mode == "by-players":
        print(
            f"mode=by-players selected_players={len(selected_players)} limit={args.limit} "
            f"max_pages_per_player={args.max_pages} both_players={args.both_players}",
            flush=True,
        )
    else:
        print(
            f"mode={args.mode} whitelist_filter={args.filter_whitelist} "
            f"both_players={args.both_players} min_draw_ply={args.min_draw_ply} limit={args.limit}",
            flush=True,
        )
    signal.signal(signal.SIGINT, crawler.request_stop)
    try:
        if args.mode == "range":
            run_range(crawler, args.start_id, args.end_id)
        elif args.mode == "backfill":
            run_backfill(crawler, args.limit, args.seed_id, args.max_empty_streak)
        elif args.mode == "sync-new":
            run_sync_new(crawler, args.lookback, args.max_empty_streak, args.seed_id, args.limit)
        elif args.mode == "probe-peak":
            run_probe(crawler, args.seed_id, args.max_empty_streak)
        elif args.mode == "retry-analysis":
            run_retry_analysis(crawler)
        else:
            run_by_players(crawler, selected_players, args.max_pages, args.limit)
    except CrawlStopped as exc:
        print(f"stopped: {exc}", flush=True)
        newest, oldest = _bounds(crawler)
        save_state(engine, newest, oldest, {"mode": args.mode, "stopped": True, "reason": str(exc)})
    except KeyboardInterrupt:
        crawler.stop = True
        newest, oldest = _bounds(crawler)
        save_state(engine, newest, oldest, {"mode": args.mode, "stopped": True, "reason": "keyboard"})
    if args.convert and not crawler.stop:
        report = convert_pending(engine, reconvert=False)
        print(
            f"converted={report['converted']} failed={report['failed']} "
            f"with_analysis={report['with_analysis']}",
            flush=True,
        )
    print_acceptance(engine, crawler, args.start_id, args.end_id)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
