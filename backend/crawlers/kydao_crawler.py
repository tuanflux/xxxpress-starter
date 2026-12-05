"""Fetch kydao.net game pages and stage parsed source payloads."""

from __future__ import annotations

import argparse
import html
import json
import re
import time
from html.parser import HTMLParser
from typing import Any
from urllib.parse import quote, urljoin, urlparse

import requests
from sqlalchemy import text
from sqlalchemy.engine import Engine

from backend.db import get_engine

LIST_URL = "https://kydao.net/van-dau?page={page}"
BASE_URL = "https://kydao.net"
DIRECTORY_URLS = {
    "vietnam": "/ky-thu",
    "champions": "/ky-thu/ky-vuong",
    "all": "/ky-thu/tat-ca",
}
FETCH_ATTEMPTS = 3
FETCH_RETRY_DELAY_SECONDS = 0.5
PLAYER_PROFILE_PATTERN = re.compile(r"^/(?:ky-thu|ky-vuong)/.+/(\d+)/?$")
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122.0 Safari/537.36",
    "Accept-Language": "vi-VN,vi;q=0.9,en;q=0.8",
}


class _Node:
    def __init__(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.tag = tag
        self.attrs = dict(attrs)
        self.children: list[_Node] = []
        self.content: list[_Node | str] = []


class _TreeParser(HTMLParser):
    VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root = _Node("document", [])
        self.stack = [self.root]

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        node = _Node(tag.lower(), attrs)
        self.stack[-1].children.append(node)
        self.stack[-1].content.append(node)
        if tag.lower() not in self.VOID_TAGS:
            self.stack.append(node)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        node = _Node(tag.lower(), attrs)
        self.stack[-1].children.append(node)
        self.stack[-1].content.append(node)

    def handle_endtag(self, tag: str) -> None:
        for index in range(len(self.stack) - 1, 0, -1):
            if self.stack[index].tag == tag.lower():
                del self.stack[index:]
                return

    def handle_data(self, data: str) -> None:
        self.stack[-1].content.append(data)


class RetryExhaustedError(Exception):
    def __init__(self, cause: Exception, retry_count: int) -> None:
        super().__init__(str(cause))
        self.cause = cause
        self.retry_count = retry_count


def _is_retryable_fetch_error(error: Exception) -> bool:
    if isinstance(error, (requests.Timeout, requests.ConnectionError)):
        return True
    if isinstance(error, requests.HTTPError):
        status = error.response.status_code if error.response is not None else None
        return status in {408, 429} or (status is not None and 500 <= status < 600)
    return False


def retry_fetch(operation, attempts: int = FETCH_ATTEMPTS, delay: float = FETCH_RETRY_DELAY_SECONDS):
    if attempts < 1:
        raise ValueError("attempts must be at least one")
    retries = 0
    while True:
        try:
            return operation(), retries
        except Exception as exc:
            if not _is_retryable_fetch_error(exc) or retries >= attempts - 1:
                raise RetryExhaustedError(exc, retries) from exc
            retries += 1
            time.sleep(delay * retries)


def _text(node: _Node) -> str:
    return re.sub(
        r"\s+",
        " ",
        " ".join(part if isinstance(part, str) else _text(part) for part in node.content),
    ).strip()


def _has_class(node: _Node, name: str) -> bool:
    return name in str(node.attrs.get("class") or "").split()


def _descendants(node: _Node, tag: str | None = None):
    for child in node.children:
        if tag is None or child.tag == tag:
            yield child
        yield from _descendants(child, tag)


def parse_player_label(value: str) -> tuple[str | None, str]:
    label = re.sub(r"\s+", " ", html.unescape(str(value or ""))).strip()
    for opening, closing in (('"', '"'), ("“", "”")):
        if not label.startswith(opening):
            continue
        closing_index = label.find(closing, 1)
        if closing_index < 0:
            break
        nickname = label[1:closing_index].strip()
        clean_name = label[closing_index + 1:].strip()
        if nickname and clean_name:
            return nickname, clean_name
    return None, label.strip('"“” ')


def parse_player_directory(source: str, directory_filter: str = "vietnam") -> list[dict[str, Any]]:
    if directory_filter not in DIRECTORY_URLS:
        raise ValueError(f"Unsupported Kydao directory filter: {directory_filter}")
    parser = _TreeParser()
    parser.feed(source)
    records: list[dict[str, Any]] = []
    for node in (item for item in _descendants(parser.root, "div") if _has_class(item, "player")):
        name_container = next(
            (item for item in _descendants(node, "div") if _has_class(item, "name")),
            None,
        )
        profile_link = next(
            (
                item for item in _descendants(name_container, "a")
                if item.attrs.get("href")
                and PLAYER_PROFILE_PATTERN.match(urlparse(str(item.attrs["href"])).path)
            ),
            None,
        ) if name_container else None
        if profile_link is None:
            continue
        href = str(profile_link.attrs["href"])
        match = PLAYER_PROFILE_PATTERN.match(urlparse(href).path)
        if match is None:
            continue
        nickname, clean_name = parse_player_label(_text(profile_link))
        if not clean_name:
            continue
        result_container = next(
            (item for item in _descendants(node, "div") if _has_class(item, "result")),
            None,
        )
        total_games = None
        if result_container:
            for link in _descendants(result_container, "a"):
                count_match = re.search(r"số\s+ván\s*:\s*([\d,.]+)", _text(link), re.IGNORECASE)
                if count_match:
                    total_games = int(re.sub(r"\D", "", count_match.group(1)))
                    break
        records.append({
            "kydao_player_id": match.group(1),
            "profile_url": urljoin(BASE_URL, href).split("?", 1)[0],
            "nickname": nickname,
            "clean_name": clean_name,
            "directory_filter": directory_filter,
            "games_expected": total_games,
            "country": "Việt Nam" if directory_filter == "vietnam" else None,
        })
    return records


def parse_list_page(source: str) -> list[dict[str, Any]]:
    parser = _TreeParser()
    parser.feed(source)
    records: list[dict[str, Any]] = []
    for games in (node for node in _descendants(parser.root, "div") if _has_class(node, "games")):
        for game in games.children:
            if game.tag != "div" or not _has_class(game, "game"):
                continue
            fields = {
                name: next(
                    (_text(node) for node in _descendants(game) if _has_class(node, name)),
                    "",
                )
                for name in ("red", "black", "event")
            }
            result_container = next(
                (node for node in _descendants(game) if _has_class(node, "result")),
                None,
            )
            result_link = next(
                (
                    node for node in _descendants(result_container or game, "a")
                    if node.attrs.get("href")
                ),
                None,
            )
            if (
                result_link is None
                and result_container is not None
                and result_container.tag == "a"
                and result_container.attrs.get("href")
            ):
                result_link = result_container
            if result_link is None:
                continue
            href = str(result_link.attrs.get("href") or "").strip()
            source_ref = source_id_from_url(href)
            if not source_ref:
                continue
            records.append({
                "source_ref": source_ref,
                "detail_url": urljoin(BASE_URL, href),
                "red_player_raw": fields["red"],
                "black_player_raw": fields["black"],
                "event_raw": fields["event"],
                "result_raw": _text(result_container) if result_container else _text(result_link),
            })
    return records


def source_id_from_url(value: str) -> str | None:
    match = re.search(r"(?:^|/)(?:xem|van-dau)/([^/?#]+)/?", urlparse(value).path)
    return match.group(1) if match else None


def _js_string(source: str, name: str) -> str | None:
    match = re.search(
        rf"(?:var\s+)?{re.escape(name)}\s*=\s*(['\"])((?:\\.|(?!\1).)*)\1",
        source,
        re.DOTALL,
    )
    if not match:
        return None
    value = html.unescape(match.group(2))
    return re.sub(r"\\(['\"\\/])", r"\1", value)


def parse_detail_page(source: str, source_ref: str) -> dict[str, Any]:
    move_list = _js_string(source, "strMoveList")
    begin_fen = _js_string(source, "beginFEN")
    start_color = _js_string(source, "startColor")
    start_board = re.search(
        r"StartBoard\s*\(\s*(['\"])(.*?)\1\s*,\s*(\d+)",
        source,
        re.DOTALL | re.IGNORECASE,
    )
    if not move_list or not begin_fen or not start_color:
        raise ValueError(f"Detail page {source_ref} is missing required game data")
    embedded_id = html.unescape(start_board.group(2)).strip() if start_board else source_ref
    if embedded_id != source_ref:
        raise ValueError(f"StartBoard ID {embedded_id!r} does not match URL ID {source_ref!r}")
    detail = {
        "game_id": embedded_id,
        "source_ref": source_ref,
        "beginFEN": begin_fen,
        "startColor": start_color,
        "strMoveList": move_list,
        "salt_offset": int(start_board.group(3)) if start_board else None,
    }
    return detail


class KydaoClient:
    def __init__(
        self,
        session: requests.Session | None = None,
        timeout: float = 30,
        min_delay: float = 1.0,
    ) -> None:
        if timeout <= 0 or min_delay < 0:
            raise ValueError("timeout must be positive and min_delay cannot be negative")
        self.session = session or requests.Session()
        self.session.headers.update(HEADERS)
        self.timeout = timeout
        self.min_delay = min_delay
        self._last_request = 0.0
        self.last_response_url: str | None = None

    def _get(self, url: str) -> str:
        wait = self.min_delay - (time.monotonic() - self._last_request)
        if wait > 0:
            time.sleep(wait)
        response = self.session.get(url, timeout=self.timeout)
        self._last_request = time.monotonic()
        response.raise_for_status()
        response.encoding = response.apparent_encoding or response.encoding
        self.last_response_url = response.url
        return response.text

    def fetch_list_page(self, page: int) -> list[dict[str, Any]]:
        if page < 1:
            raise ValueError("page must be at least 1")
        return parse_list_page(self._get(LIST_URL.format(page=page)))

    def fetch_directory_page(self, directory_filter: str, page: int) -> list[dict[str, Any]]:
        if directory_filter not in DIRECTORY_URLS:
            raise ValueError(f"Unsupported Kydao directory filter: {directory_filter}")
        if page < 1:
            raise ValueError("page must be at least 1")
        base_path = DIRECTORY_URLS[directory_filter]
        url = f"{BASE_URL}{base_path}?page={page}"
        return parse_player_directory(self._get(url), directory_filter)

    def fetch_player_game_page(self, profile_url: str, page: int) -> list[dict[str, Any]]:
        if page < 1:
            raise ValueError("page must be at least 1")
        resolved_profile = urljoin(BASE_URL, profile_url)
        parsed = urlparse(resolved_profile)
        if not PLAYER_PROFILE_PATTERN.match(parsed.path):
            raise ValueError(f"Invalid Kydao player profile URL: {profile_url}")
        query = f"?page={page}" if page > 1 else ""
        source = self._get(f"{parsed._replace(query='', fragment='').geturl()}{query}")
        response_path = urlparse(self.last_response_url or resolved_profile).path
        if not PLAYER_PROFILE_PATTERN.match(response_path):
            raise ValueError(f"Kydao player request did not resolve to a profile: {self.last_response_url}")
        return parse_list_page(source)

    def fetch_player_page(
        self,
        player_name: str,
        page: int = 1,
        profile_url: str | None = None,
    ) -> tuple[list[dict[str, Any]], str]:
        if page < 1:
            raise ValueError("page must be at least 1")
        if profile_url:
            url = f"{profile_url}?page={page}"
        else:
            url = f"{BASE_URL}/ket-qua/{quote(player_name, safe='')}"
        source = self._get(url)
        resolved_url = self.last_response_url or url
        parsed = urlparse(resolved_url)
        canonical_profile = profile_url or parsed._replace(query="", fragment="").geturl()
        if not parsed.path.startswith("/ky-thu/"):
            raise ValueError(f"Kydao player search did not resolve to a player profile: {resolved_url}")
        return parse_list_page(source), canonical_profile

    def fetch_detail(self, listing: dict[str, Any]) -> dict[str, Any]:
        source = self._get(str(listing["detail_url"]))
        try:
            detail = parse_detail_page(source, str(listing["source_ref"]))
        except ValueError:
            parser = _TreeParser()
            parser.feed(source)
            iframe = next(
                (
                    node for node in _descendants(parser.root, "iframe")
                    if node.attrs.get("id") == "game" and node.attrs.get("src")
                ),
                None,
            )
            if iframe is None:
                raise
            source = self._get(urljoin(str(listing["detail_url"]), str(iframe.attrs["src"])))
            detail = parse_detail_page(source, str(listing["source_ref"]))
        return {**listing, **detail}


def stage_raw_game(engine: Engine, game: dict[str, Any]) -> None:
    source_ref = str(game.get("source_ref") or "").strip()
    if not source_ref:
        raise ValueError("source_ref is required for raw staging")
    with engine.begin() as conn:
        conn.execute(
            text("""
                INSERT INTO raw_kydao_games (source_ref, game_json, convert_status, convert_error, fetched_at)
                VALUES (:source_ref, CAST(:game_json AS jsonb), 'pending', NULL, now())
                ON CONFLICT (source_ref) DO UPDATE SET
                    game_json = EXCLUDED.game_json,
                    convert_status = 'pending',
                    convert_error = NULL,
                    fetched_at = now(),
                    converted_at = NULL
            """),
            {"source_ref": source_ref, "game_json": json.dumps(game, ensure_ascii=False)},
        )


def stage_raw_listing(engine: Engine, listing: dict[str, Any]) -> None:
    source_ref = str(listing.get("source_ref") or "").strip()
    if not source_ref:
        raise ValueError("source_ref is required for raw staging")
    with engine.begin() as conn:
        conn.execute(
            text("""
                INSERT INTO raw_kydao_games (source_ref, game_json, convert_status, fetched_at)
                VALUES (:source_ref, CAST(:game_json AS jsonb), 'pending', now())
                ON CONFLICT (source_ref) DO NOTHING
            """),
            {"source_ref": source_ref, "game_json": json.dumps(listing, ensure_ascii=False)},
        )


def mark_raw_game_duplicate(engine: Engine, listing: dict[str, Any]) -> None:
    source_ref = str(listing.get("source_ref") or "").strip()
    if not source_ref:
        raise ValueError("source_ref is required for raw staging")
    with engine.begin() as conn:
        conn.execute(
            text("""
                INSERT INTO raw_kydao_games (source_ref, game_json, convert_status, fetched_at)
                VALUES (:source_ref, CAST(:game_json AS jsonb), 'duplicate', now())
                ON CONFLICT (source_ref) DO UPDATE SET
                    convert_status='duplicate',
                    convert_error=NULL,
                    fetched_at=now()
            """),
            {"source_ref": source_ref, "game_json": json.dumps(listing, ensure_ascii=False)},
        )


def mark_raw_game_failed(engine: Engine, source_ref: str, error: str) -> None:
    with engine.begin() as conn:
        conn.execute(
            text("""
                UPDATE raw_kydao_games
                SET convert_status='failed',convert_error=:error
                WHERE source_ref=:source_ref
            """),
            {"source_ref": source_ref, "error": str(error)[:2000]},
        )


def record_failed_game(
    engine: Engine,
    listing: dict[str, Any],
    player_context: str | None,
    stage: str,
    error: Exception,
    retry_count: int = 0,
) -> None:
    source_ref = str(listing.get("source_ref") or "").strip()
    if not source_ref:
        raise ValueError("source_ref is required for failed-game tracking")
    cause = error.cause if isinstance(error, RetryExhaustedError) else error
    retries = max(retry_count, error.retry_count if isinstance(error, RetryExhaustedError) else 0)
    player_match = re.search(
        r"Player name ['\"](.+?)['\"] matches multiple database players",
        str(cause),
    )
    with engine.begin() as conn:
        conn.execute(
            text("""
                INSERT INTO kydao_failed_games (
                    source_ref,game_url,player_context,player_name,stage,error_type,
                    error_message,retry_count,status,created_at,updated_at
                ) VALUES (
                    :source_ref,:game_url,:player_context,:player_name,:stage,:error_type,
                    :error_message,:retry_count,'pending_review',now(),now()
                )
                ON CONFLICT (source_ref) DO UPDATE SET
                    game_url=COALESCE(EXCLUDED.game_url,kydao_failed_games.game_url),
                    player_context=COALESCE(EXCLUDED.player_context,kydao_failed_games.player_context),
                    player_name=COALESCE(EXCLUDED.player_name,kydao_failed_games.player_name),
                    stage=EXCLUDED.stage,
                    error_type=EXCLUDED.error_type,
                    error_message=EXCLUDED.error_message,
                    retry_count=kydao_failed_games.retry_count+EXCLUDED.retry_count+1,
                    status='pending_review',
                    updated_at=now()
            """),
            {
                "source_ref": source_ref,
                "game_url": listing.get("detail_url"),
                "player_context": player_context,
                "player_name": (
                    player_match.group(1)
                    if player_match
                    else listing.get("player_name")
                ),
                "stage": stage,
                "error_type": type(cause).__name__,
                "error_message": str(cause)[:4000],
                "retry_count": retries,
            },
        )


def mark_failed_game_retried_ok(engine: Engine, source_ref: str) -> None:
    with engine.begin() as conn:
        conn.execute(
            text("""
                UPDATE kydao_failed_games
                SET status='retried_ok',updated_at=now()
                WHERE source_ref=:source_ref AND status='pending_review'
            """),
            {"source_ref": source_ref},
        )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Preview or crawl kydao.net game listings.")
    parser.add_argument("--preview", action="store_true", help="Fetch and preview one page without database writes.")
    parser.add_argument("--mode", choices=("sync-new", "backfill", "by-players", "directory"))
    parser.add_argument("--min-delay", type=float, default=1.0)
    parser.add_argument("--max-pages", type=int, default=100)
    parser.add_argument("--player-pages", type=int, default=0)
    parser.add_argument("--max-directory-pages", type=int, default=0)
    parser.add_argument("--directory-filter", choices=tuple(DIRECTORY_URLS), default="vietnam")
    parser.add_argument("--start-page", type=int, default=2)
    parser.add_argument("--end-page", type=int, default=10)
    parser.add_argument("--consecutive-known", type=int, default=30)
    parser.add_argument("--player-ids", default=None, help="Comma-separated internal player IDs.")
    parser.add_argument("--players", default="", help="Comma-separated player names.")
    parser.add_argument("--filter-players", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--reset-checkpoint", action="store_true")
    args = parser.parse_args(argv)
    if args.preview and args.mode:
        parser.error("--preview cannot be combined with --mode")
    if args.mode is None:
        from backend.services.kydao_crawl_service import preview_kydao_page

        report = preview_kydao_page(get_engine(), KydaoClient(min_delay=args.min_delay))
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0
    try:
        player_ids = (
            [int(value.strip()) for value in args.player_ids.split(",") if value.strip()]
            if args.player_ids is not None
            else None
        )
    except ValueError as exc:
        parser.error(f"--player-ids must contain integers: {exc}")
    from backend.services.kydao_crawl_service import run_kydao_crawl

    stats = run_kydao_crawl(
        args.mode,
        {
            "max_pages": args.player_pages if args.mode in {"by-players", "directory"} else args.max_pages,
            "max_directory_pages": args.max_directory_pages,
            "directory_filter": args.directory_filter,
            "start_page": args.start_page,
            "end_page": args.end_page,
            "consecutive_known": args.consecutive_known,
            "player_ids": player_ids,
            "player_names": [value.strip() for value in args.players.split(",") if value.strip()],
            "filter_players": args.filter_players,
            "min_delay": args.min_delay,
            "reset_checkpoint": args.reset_checkpoint,
        },
        engine=get_engine(),
        client=KydaoClient(min_delay=args.min_delay),
        emit=print,
    )
    print(json.dumps(stats, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
