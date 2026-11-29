"""Single-threaded crawler for the public 01xq game APIs.

Raw JSON is stored in raw_01xq_games. Normalization lives in the converter.
One requests.Session keeps the ASPSESSIONID cookie for the whole run.
"""

from __future__ import annotations

import argparse
import json
import random
import signal
import time
from typing import Any

import requests
from sqlalchemy import text
from sqlalchemy.engine import Engine

from backend.db import apply_schema, get_engine
from backend.importers.xq01_converter import convert_pending, sample_converted, usable_analysis

API_URL = "https://www.01xq.com/asp/api.asp"
SOURCE_NAME = "01xq"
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


class CrawlStopped(Exception):
    """Raised when the remote site answers 403 or 429 too many times."""


class Xq01Crawler:
    def __init__(self, engine: Engine, min_delay: float, max_delay: float, force: bool) -> None:
        self.engine = engine
        self.min_delay = min_delay
        self.max_delay = max_delay
        self.force = force
        self.stop = False
        self.session = requests.Session()
        self.session.headers.update(HEADERS)
        self._calls = 0
        self._blocked = 0
        self.scanned = 0
        self.saved = 0
        self.skipped_existing = 0
        self.skipped_missing = 0
        self.valid_ids: list[int] = []

    def request_stop(self, *_args: Any) -> None:
        self.stop = True
        print("stop requested; finishing the current id and saving state", flush=True)

    def _pause(self) -> None:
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

    def _get_json(self, *, params: dict[str, Any] | None = None, data: dict[str, Any] | None = None) -> dict[str, Any] | None:
        """GET or POST one API call. Network blips retry; repeated 403/429 stops the run."""
        for attempt in range(4):
            if self.stop:
                return None
            self._pause()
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

    def fetch_game(self, source_id: int) -> dict[str, Any] | None:
        payload = self._get_json(params={"type": "getGameData", "id": source_id})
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

    def already_stored(self, source_id: int) -> bool:
        with self.engine.connect() as conn:
            found = conn.execute(
                text("SELECT 1 FROM raw_01xq_games WHERE source_id = :source_id"),
                {"source_id": source_id},
            ).scalar()
        return found is not None

    def store(self, game: dict[str, Any], analysis: dict[str, Any] | None) -> None:
        source_id = int(game["nId"])
        analysis = usable_analysis(analysis)
        with self.engine.begin() as conn:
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

    def ingest(self, source_id: int) -> str:
        """Fetch one id. Returns 'saved', 'missing', 'exists', or 'stopped'."""
        if self.stop:
            return "stopped"
        self.scanned += 1
        if not self.force and self.already_stored(source_id):
            self.skipped_existing += 1
            self.valid_ids.append(source_id)
            return "exists"
        game = self.fetch_game(source_id)
        if game is None and self.stop:
            return "stopped"
        if not game:
            self.skipped_missing += 1
            return "missing"
        comm_id = str(game.get("cCommId") or "").strip()
        analysis = self.fetch_analysis(comm_id) if comm_id and not self.stop else None
        self.store(game, analysis)
        return "saved"


def load_state(engine: Engine) -> dict[str, Any]:
    with engine.connect() as conn:
        row = conn.execute(
            text("SELECT newest_id, oldest_id, meta FROM crawler_state WHERE source_name = :name"),
            {"name": SOURCE_NAME},
        ).mappings().first()
    if not row:
        return {"newest_id": None, "oldest_id": None, "meta": {}}
    return {"newest_id": row["newest_id"], "oldest_id": row["oldest_id"], "meta": row["meta"] or {}}


def save_state(engine: Engine, newest: int | None, oldest: int | None, meta: dict[str, Any]) -> None:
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
                "name": SOURCE_NAME,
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


def run_probe(crawler: Xq01Crawler, seed_id: int, max_empty_streak: int) -> int | None:
    source_id = seed_id
    empty_streak = 0
    while empty_streak < max_empty_streak and not crawler.stop:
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
        {"mode": "probe-peak", "seed_id": seed_id, "stopped": crawler.stop},
    )
    return newest


def run_backfill(crawler: Xq01Crawler, limit: int, seed_id: int, max_empty_streak: int) -> None:
    state = load_state(crawler.engine)
    oldest = state["oldest_id"]
    if oldest is None:
        print("no oldest_id; probing the current peak first", flush=True)
        run_probe(crawler, seed_id, max_empty_streak)
        crawler.valid_ids.clear()
        state = load_state(crawler.engine)
        oldest = state["oldest_id"] if state["oldest_id"] is not None else state["newest_id"]
    if oldest is None:
        print("backfill has no starting id", flush=True)
        return
    source_id = int(oldest) - 1
    found = 0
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
        {"mode": "backfill", "found": found, "stopped": crawler.stop},
    )


def run_sync_new(crawler: Xq01Crawler, lookback: int, max_empty_streak: int, seed_id: int) -> None:
    state = load_state(crawler.engine)
    newest = state["newest_id"]
    if newest is None:
        print("no newest_id; probing the current peak first", flush=True)
        newest = run_probe(crawler, seed_id, max_empty_streak)
        crawler.valid_ids.clear()
        if newest is None:
            print("sync-new has no peak", flush=True)
            return
    source_id = max(1, int(newest) - lookback)
    empty_streak = 0
    while not crawler.stop:
        past_peak = source_id > int(newest)
        outcome = crawler.ingest(source_id)
        if outcome == "stopped":
            break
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
        {"mode": "sync-new", "lookback": lookback, "stopped": crawler.stop},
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
    print(f"games_01xq={game_count}", flush=True)
    print(f"games_with_ai={analysis_count}", flush=True)
    print(f"oldest_id={state['oldest_id']}", flush=True)
    print(f"newest_id={state['newest_id']}", flush=True)
    print("sample " + json.dumps(sample, ensure_ascii=False), flush=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Crawl 01xq games into raw_01xq_games.")
    parser.add_argument("--mode", required=True, choices=("range", "backfill", "sync-new", "probe-peak", "retry-analysis"))
    parser.add_argument("--start-id", type=int)
    parser.add_argument("--end-id", type=int)
    parser.add_argument("--limit", type=int, default=20)
    parser.add_argument("--lookback", type=int, default=50)
    parser.add_argument("--seed-id", type=int, default=122820)
    parser.add_argument("--max-empty-streak", type=int, default=30)
    parser.add_argument("--min-delay", type=float, default=1.2)
    parser.add_argument("--max-delay", type=float, default=2.5)
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--convert", action="store_true")
    args = parser.parse_args(argv)
    if args.min_delay < 0 or args.max_delay < args.min_delay:
        parser.error("--max-delay must be greater than or equal to --min-delay")
    if args.mode == "range" and (args.start_id is None or args.end_id is None):
        parser.error("range mode needs --start-id and --end-id")

    engine = get_engine()
    apply_schema(engine)
    crawler = Xq01Crawler(engine, args.min_delay, args.max_delay, args.force)
    signal.signal(signal.SIGINT, crawler.request_stop)
    try:
        if args.mode == "range":
            run_range(crawler, args.start_id, args.end_id)
        elif args.mode == "backfill":
            run_backfill(crawler, args.limit, args.seed_id, args.max_empty_streak)
        elif args.mode == "sync-new":
            run_sync_new(crawler, args.lookback, args.max_empty_streak, args.seed_id)
        elif args.mode == "probe-peak":
            run_probe(crawler, args.seed_id, args.max_empty_streak)
        else:
            run_retry_analysis(crawler)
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
