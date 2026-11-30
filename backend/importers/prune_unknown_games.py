"""Safely remove 01xq games where neither player is in the canonical roster."""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine

from backend.db import get_engine

WHITELIST_PATH = Path(__file__).resolve().parents[1] / "data" / "kythu.json"
OPENING_COUNT_COLUMNS = {
    "game_count",
    "games_count",
    "total_games",
    "games_total",
    "match_count",
    "matches_count",
}
EXAMPLE_LIMIT = 10


def normalize_name(value: Any) -> str:
    return re.sub(r"\s+", "", str(value or "")).casefold()


def load_whitelist(path: Path = WHITELIST_PATH) -> set[str]:
    with path.open(encoding="utf-8") as file:
        players = json.load(file)
    if not isinstance(players, list):
        raise ValueError(f"{path} must contain a JSON array")
    names = {
        normalized
        for player in players
        if isinstance(player, dict)
        for key in ("zh", "vi", "pinyin")
        if (normalized := normalize_name(player.get(key)))
    }
    if not names:
        raise ValueError(f"{path} contains no usable player names")
    return names


def _player_names(raw_name: Any, name: Any, pinyin: Any, aliases: Any) -> set[str]:
    values = [raw_name, name, pinyin]
    if isinstance(aliases, str):
        try:
            aliases = json.loads(aliases)
        except json.JSONDecodeError:
            aliases = []
    if isinstance(aliases, list):
        values.extend(aliases)
    return {normalized for value in values if (normalized := normalize_name(value))}


def find_target_games(conn: Connection, whitelist: set[str], *, lock: bool = False) -> list[dict[str, Any]]:
    lock_clause = "FOR UPDATE OF g" if lock else ""
    rows = conn.execute(
        text(
            f"""
            SELECT
                g.id,
                g.slug,
                g.source_ref,
                g.title,
                g.red_player_raw,
                g.black_player_raw,
                g.red_player_id,
                g.black_player_id,
                g.event_id,
                g.opening_id,
                red.name AS red_name,
                red.pinyin AS red_pinyin,
                red.aliases AS red_aliases,
                black.name AS black_name,
                black.pinyin AS black_pinyin,
                black.aliases AS black_aliases
            FROM games AS g
            LEFT JOIN players AS red ON red.id = g.red_player_id
            LEFT JOIN players AS black ON black.id = g.black_player_id
            WHERE g.source_type = '01xq'
              AND NOT EXISTS (
                    SELECT 1 FROM chapter_games AS cg WHERE cg.game_id = g.id
              )
            ORDER BY g.id
            {lock_clause}
            """
        )
    ).mappings()
    targets = []
    for row in rows:
        red_names = _player_names(
            row["red_player_raw"], row["red_name"], row["red_pinyin"], row["red_aliases"]
        )
        black_names = _player_names(
            row["black_player_raw"], row["black_name"], row["black_pinyin"], row["black_aliases"]
        )
        if red_names.isdisjoint(whitelist) and black_names.isdisjoint(whitelist):
            targets.append(dict(row))
    return targets


def _orphan_counts(conn: Connection, game_ids: list[int]) -> dict[str, int]:
    removed = json.dumps(game_ids)
    row = conn.execute(
        text(
            """
            WITH removed_games AS (
                SELECT value::bigint AS id
                FROM jsonb_array_elements_text(CAST(:game_ids AS jsonb))
            )
            SELECT
                (
                    SELECT count(*) FROM players AS p
                    WHERE NOT EXISTS (
                        SELECT 1 FROM games AS g
                        WHERE (g.red_player_id = p.id OR g.black_player_id = p.id)
                          AND NOT EXISTS (
                                SELECT 1 FROM removed_games AS r WHERE r.id = g.id
                          )
                    )
                ) AS players,
                (
                    SELECT count(*) FROM events AS e
                    WHERE NOT EXISTS (
                        SELECT 1 FROM games AS g
                        WHERE g.event_id = e.id
                          AND NOT EXISTS (
                                SELECT 1 FROM removed_games AS r WHERE r.id = g.id
                          )
                    )
                ) AS events
            """
        ),
        {"game_ids": removed},
    ).mappings().one()
    return {"players": int(row["players"]), "events": int(row["events"])}


def _opening_count_columns(conn: Connection) -> list[str]:
    rows = conn.execute(
        text(
            """
            SELECT column_name
            FROM information_schema.columns
            WHERE table_schema = current_schema()
              AND table_name = 'openings'
              AND column_name = ANY(:column_names)
            """
        ),
        {"column_names": sorted(OPENING_COUNT_COLUMNS)},
    )
    return [str(row["column_name"]) for row in rows]


def _print_report(
    targets: list[dict[str, Any]],
    orphan_counts: dict[str, int],
    opening_columns: list[str],
    *,
    dry_run: bool,
) -> None:
    mode = "DRY RUN" if dry_run else "EXECUTE"
    print(f"mode={mode}")
    print(f"games_to_delete={len(targets)}")
    print(f"orphan_players_to_delete={orphan_counts['players']}")
    print(f"orphan_events_to_delete={orphan_counts['events']}")
    print(
        "opening_count_columns="
        + (", ".join(opening_columns) if opening_columns else "none")
    )
    print(f"examples (max {EXAMPLE_LIMIT}):")
    for game in targets[:EXAMPLE_LIMIT]:
        print(
            json.dumps(
                {
                    "slug": game["slug"],
                    "source_ref": game["source_ref"],
                    "title": game["title"],
                    "red": game["red_player_raw"] or game["red_name"],
                    "black": game["black_player_raw"] or game["black_name"],
                },
                ensure_ascii=True,
            )
        )
    if dry_run:
        print("No database changes made. Pass --execute to apply this cleanup.")


def execute_cleanup(
    conn: Connection,
    targets: list[dict[str, Any]],
    opening_columns: list[str],
) -> dict[str, int]:
    game_ids = [int(game["id"]) for game in targets]
    raw_ids = sorted({
        int(game["source_ref"])
        for game in targets
        if str(game.get("source_ref") or "").isdigit()
    })

    conn.execute(
        text(
            """
            ALTER TABLE raw_01xq_games
            DROP CONSTRAINT IF EXISTS raw_01xq_convert_status_chk
            """
        )
    )
    conn.execute(
        text(
            """
            ALTER TABLE raw_01xq_games
            ADD CONSTRAINT raw_01xq_convert_status_chk
            CHECK (convert_status IN ('pending', 'converted', 'failed', 'skipped'))
            """
        )
    )
    raw_result = conn.execute(
        text(
            """
            UPDATE raw_01xq_games
            SET convert_status = 'skipped'
            WHERE source_id = ANY(CAST(:source_ids AS bigint[]))
            """
        ),
        {"source_ids": raw_ids},
    )
    deleted_result = conn.execute(
        text(
            """
            DELETE FROM games
            WHERE id = ANY(CAST(:game_ids AS bigint[]))
              AND source_type = '01xq'
              AND NOT EXISTS (
                    SELECT 1 FROM chapter_games AS cg WHERE cg.game_id = games.id
              )
            """
        ),
        {"game_ids": game_ids},
    )
    player_result = conn.execute(
        text(
            """
            DELETE FROM players AS p
            WHERE NOT EXISTS (
                SELECT 1 FROM games AS g
                WHERE g.red_player_id = p.id OR g.black_player_id = p.id
            )
            """
        )
    )
    event_result = conn.execute(
        text(
            """
            DELETE FROM events AS e
            WHERE NOT EXISTS (SELECT 1 FROM games AS g WHERE g.event_id = e.id)
            """
        )
    )
    for column in opening_columns:
        conn.execute(
            text(
                f"""
                UPDATE openings AS o
                SET {column} = (
                    SELECT count(*) FROM games AS g WHERE g.opening_id = o.id
                )
                """
            )
        )
    return {
        "raw_skipped": int(raw_result.rowcount or 0),
        "games_deleted": int(deleted_result.rowcount or 0),
        "players_deleted": int(player_result.rowcount or 0),
        "events_deleted": int(event_result.rowcount or 0),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Prune unreferenced 01xq games where both players are unknown."
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Report changes without modifying the database (default).")
    mode.add_argument("--execute", action="store_true", help="Apply the cleanup in one transaction.")
    args = parser.parse_args(argv)

    try:
        whitelist = load_whitelist()
        engine: Engine = get_engine()
        with engine.connect() as conn:
            with conn.begin():
                if not args.execute:
                    conn.execute(text("SET TRANSACTION READ ONLY"))
                targets = find_target_games(conn, whitelist, lock=args.execute)
                orphan_counts = _orphan_counts(conn, [int(game["id"]) for game in targets])
                opening_columns = _opening_count_columns(conn)
                if args.execute:
                    result = execute_cleanup(conn, targets, opening_columns)
                else:
                    result = {}
                _print_report(
                    targets,
                    orphan_counts,
                    opening_columns,
                    dry_run=not args.execute,
                )
                if result:
                    print("changes=" + json.dumps(result, sort_keys=True))
    except Exception as exc:
        parser.exit(1, f"prune_unknown_games failed: {exc}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
