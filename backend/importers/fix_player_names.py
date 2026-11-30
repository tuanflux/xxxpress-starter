"""Repair player names and Pinyin that still contain Chinese characters."""

from __future__ import annotations

import argparse
import re
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine

from backend.db import get_engine
from backend.importers.player_translator import chinese_key, translate

CJK = re.compile(r"[\u3400-\u9fff]")


def find_changes(conn: Connection, *, lock: bool = False) -> list[dict[str, Any]]:
    lock_clause = "FOR UPDATE" if lock else ""
    rows = conn.execute(
        text(
            f"""
            SELECT id, name, pinyin, aliases, name_verified
            FROM players
            ORDER BY id
            {lock_clause}
            """
        )
    ).mappings()
    changes = []
    for row in rows:
        old_name = str(row["name"] or "")
        old_pinyin_value = row["pinyin"]
        old_pinyin = str(old_pinyin_value or "")
        if not CJK.search(old_name) and not CJK.search(old_pinyin):
            continue

        zh = chinese_key(old_name, row["aliases"])
        if not CJK.search(zh):
            raise ValueError(f"Player {row['id']} has no Chinese source name to translate")

        translated = translate(zh)
        new_name = str(translated["name_vi"] or zh)
        new_pinyin = str(translated["pinyin"] or "")
        if CJK.search(new_name) or CJK.search(new_pinyin):
            raise ValueError(f"Unmapped Chinese characters remain for source name {zh!r}")

        if (
            new_name != old_name
            or new_pinyin != old_pinyin
            or bool(translated["verified"]) != bool(row["name_verified"])
        ):
            changes.append(
                {
                    "id": row["id"],
                    "zh": zh,
                    "old_name": old_name,
                    "new_name": new_name,
                    "old_pinyin": old_pinyin,
                    "old_pinyin_value": old_pinyin_value,
                    "new_pinyin": new_pinyin,
                    "verified": bool(translated["verified"]),
                }
            )
    return changes


def apply_changes(conn: Connection, changes: list[dict[str, Any]]) -> dict[str, int]:
    updated_players = 0
    synchronized_game_names = 0
    for change in changes:
        result = conn.execute(
            text(
                """
                UPDATE players
                SET name = :new_name,
                    pinyin = :new_pinyin,
                    name_verified = :verified
                WHERE id = :id
                  AND name = :old_name
                  AND pinyin IS NOT DISTINCT FROM :old_pinyin_value
                """
            ),
            change,
        )
        if result.rowcount != 1:
            raise RuntimeError(f"Player row changed while repairing {change['zh']!r}")
        updated_players += 1

        game_result = conn.execute(
            text(
                """
                UPDATE games
                SET red_player_raw = CASE
                        WHEN red_player_id = :id AND red_player_raw = :old_name THEN :new_name
                        ELSE red_player_raw
                    END,
                    black_player_raw = CASE
                        WHEN black_player_id = :id AND black_player_raw = :old_name THEN :new_name
                        ELSE black_player_raw
                    END
                WHERE (red_player_id = :id AND red_player_raw = :old_name)
                   OR (black_player_id = :id AND black_player_raw = :old_name)
                """
            ),
            change,
        )
        synchronized_game_names += int(game_result.rowcount or 0)
    return {
        "players_updated": updated_players,
        "game_player_names_synchronized": synchronized_game_names,
    }


def print_report(changes: list[dict[str, Any]], *, dry_run: bool) -> None:
    mode = "dry-run" if dry_run else "execute"
    print(f"mode={mode} players_to_fix={len(changes)}")
    for change in changes:
        print(
            f"{change['zh']} | "
            f"{change['old_name']} -> {change['new_name']} | "
            f"{change['old_pinyin']} -> {change['new_pinyin']}"
        )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Repair player Vietnamese names and Pinyin containing Chinese characters."
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Report changes without writing (default).")
    mode.add_argument("--execute", action="store_true", help="Apply updates in one transaction.")
    args = parser.parse_args(argv)

    engine: Engine = get_engine()
    if args.execute:
        with engine.begin() as conn:
            changes = find_changes(conn, lock=True)
            print_report(changes, dry_run=False)
            result = apply_changes(conn, changes)
        print(
            f"players_updated={result['players_updated']} "
            f"game_player_names_synchronized={result['game_player_names_synchronized']}"
        )
    else:
        with engine.connect() as conn:
            with conn.begin():
                conn.execute(text("SET TRANSACTION READ ONLY"))
                changes = find_changes(conn)
        print_report(changes, dry_run=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
