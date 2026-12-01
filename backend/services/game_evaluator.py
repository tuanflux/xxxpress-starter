from __future__ import annotations

import asyncio
import json
import math
import statistics
import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import text

from backend.db import get_engine
from backend.importers.dhtmlxq_pgn_exporter import _binit_to_fen
from backend.services.pikafish_engine import PikafishEngine, _validate_fen, engine

FEN_PIECES = {
    ("red", "車"): "R", ("red", "馬"): "N", ("red", "相"): "B",
    ("red", "仕"): "A", ("red", "帥"): "K", ("red", "炮"): "C", ("red", "兵"): "P",
    ("black", "車"): "r", ("black", "馬"): "n", ("black", "象"): "b",
    ("black", "士"): "a", ("black", "將"): "k", ("black", "炮"): "c", ("black", "卒"): "p",
}


class ScoredGameConflict(ValueError):
    def __init__(self, games: list[dict[str, Any]]) -> None:
        self.games = games
        super().__init__("All selected games must be unscored before evaluation can start.")


def calculate_game_summary(red_scores: list[Any]) -> dict[str, Any]:
    phase_moves: dict[str, dict[str, list[float]]] = {
        phase: {"r": [], "b": []} for phase in ("o", "m", "e")
    }
    clean_scores: list[float] = []
    previous_score = 0.0
    last_nonzero_sign = 0
    lead_changes = 0

    for ply, raw_score in enumerate(red_scores, start=1):
        try:
            score = float(raw_score)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(score):
            continue
        score = max(-1000.0, min(1000.0, score))
        clean_scores.append(score)

        change = score - previous_score
        loss = max(0.0, -change if ply % 2 else change)
        accuracy = 10.0 * math.exp(-2.5 * min(loss, 1000.0) / 1000.0)
        phase = "o" if ply <= 20 else "m" if ply <= 60 else "e"
        side = "r" if ply % 2 else "b"
        phase_moves[phase][side].append(accuracy)
        previous_score = score

        score_sign = 1 if score > 0 else -1 if score < 0 else 0
        if score_sign:
            if last_nonzero_sign and score_sign != last_nonzero_sign:
                lead_changes += 1
            last_nonzero_sign = score_sign

    def average(values: list[float]) -> float:
        return sum(values) / len(values) if values else 0.0

    score_summary: dict[str, str] = {}
    all_moves = {"r": [], "b": []}
    for phase, sides in phase_moves.items():
        for side, values in sides.items():
            score_summary[f"{side}_{phase}"] = f"{average(values):.1f}"
            all_moves[side].extend(values)
    for side, values in all_moves.items():
        score_summary[f"{side}_t"] = f"{average(values):.1f}"

    swings = [abs(score - previous) for previous, score in zip([0.0, *clean_scores], clean_scores)]
    mean_swing = average(swings)
    volatility = mean_swing + (statistics.pstdev(swings) if len(swings) > 1 else 0.0)
    excitement = min(12.0, mean_swing / 25.0 + 10.0 * lead_changes / max(len(swings), 1))

    return {
        "score": score_summary,
        "excitement": round(excitement, 2),
        "volatility": round(volatility, 2),
    }


def has_saved_score(analysis: Any) -> bool:
    if isinstance(analysis, str):
        try:
            analysis = json.loads(analysis)
        except json.JSONDecodeError:
            return False
    if not isinstance(analysis, dict):
        return False
    red_scores = analysis.get("red_scores")
    if isinstance(red_scores, list) and red_scores:
        return True
    score = analysis.get("score")
    if isinstance(score, dict) and score:
        return True
    if analysis.get("evaluated_at"):
        return True
    for key in ("eval_curve", "eval_data", "evaluations"):
        value = analysis.get(key)
        if isinstance(value, (list, dict)) and value:
            return True
    pikafish = analysis.get("pikafish")
    return isinstance(pikafish, dict) and bool(
        pikafish.get("evaluated_at") or pikafish.get("red_scores") or pikafish.get("eval_curve")
    )


def validate_score_selection(
    requested_ids: list[int],
    rows: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    by_id = {int(row["game_id"]): row for row in rows}
    missing = [game_id for game_id in dict.fromkeys(requested_ids) if game_id not in by_id]
    if missing:
        raise ValueError(f"Selected games are unavailable or no longer active: {', '.join(map(str, missing))}")
    scored = [
        {
            "game_id": game_id,
            "title": by_id[game_id]["title"],
            "red_name": by_id[game_id]["red_name"],
            "black_name": by_id[game_id]["black_name"],
        }
        for game_id in dict.fromkeys(requested_ids)
        if has_saved_score(by_id[game_id].get("ai_analysis"))
    ]
    if scored:
        raise ScoredGameConflict(scored)
    return [by_id[game_id] for game_id in dict.fromkeys(requested_ids)]


def build_pikafish_analysis(
    existing: Any,
    red_scores: list[int],
    eval_curve: list[dict[str, Any]],
    movetime_ms: int,
    evaluated_at: str | None = None,
    summary: dict[str, Any] | None = None,
) -> dict[str, Any]:
    timestamp = evaluated_at or datetime.now(timezone.utc).isoformat()
    analysis = dict(existing) if isinstance(existing, dict) else {}
    calculated = summary or calculate_game_summary(red_scores)
    evaluation = {
        "engine": "Pikafish",
        "evaluated_at": timestamp,
        "movetime_ms": movetime_ms,
        "red_scores": red_scores,
        "eval_curve": eval_curve,
        "score": calculated["score"],
    }
    analysis.update({
        "red_scores": red_scores,
        "evaluated_at": timestamp,
        "eval_curve": eval_curve,
        "score": calculated["score"],
        "pikafish": evaluation,
    })
    return analysis


def recompute_missing_pikafish_summaries(limit: int = 5000) -> int:
    limit = min(max(int(limit), 1), 10000)
    score_keys = ["r_o", "b_o", "r_m", "b_m", "r_e", "b_e", "r_t", "b_t"]
    with get_engine().begin() as conn:
        rows = conn.execute(text("""
            SELECT id, ai_analysis
            FROM games
            WHERE source_type='01xq' AND deleted_at IS NULL
              AND jsonb_typeof(ai_analysis->'pikafish')='object'
              AND jsonb_typeof(COALESCE(ai_analysis->'pikafish'->'red_scores',
                                        ai_analysis->'red_scores'))='array'
              AND (
                    jsonb_typeof(ai_analysis->'score') IS DISTINCT FROM 'object'
                    OR NOT (ai_analysis->'score' ?& :score_keys)
                    OR excitement IS NULL
                    OR volatility IS NULL
              )
            ORDER BY id
            LIMIT :limit
        """), {"limit": limit, "score_keys": score_keys}).mappings().all()
        updated_count = 0
        for row in rows:
            analysis = row["ai_analysis"]
            if isinstance(analysis, str):
                analysis = json.loads(analysis)
            if not isinstance(analysis, dict):
                continue
            pikafish = analysis.get("pikafish")
            scores = pikafish.get("red_scores") if isinstance(pikafish, dict) else None
            if not isinstance(scores, list):
                scores = analysis.get("red_scores")
            if not isinstance(scores, list) or not scores:
                continue

            summary = calculate_game_summary(scores)
            updated = conn.execute(text("""
                UPDATE games
                SET ai_analysis=jsonb_set(ai_analysis,'{score}',CAST(:score AS jsonb),TRUE),
                    excitement=:excitement,volatility=:volatility,updated_at=now()
                WHERE id=:game_id AND ai_analysis=CAST(:original AS jsonb)
            """), {
                "score": json.dumps(summary["score"]),
                "excitement": summary["excitement"],
                "volatility": summary["volatility"],
                "game_id": row["id"],
                "original": json.dumps(analysis, ensure_ascii=False),
            })
            updated_count += updated.rowcount
    return updated_count


def _initial_fen(row: dict[str, Any]) -> str:
    moves_data = row.get("moves_data") or {}
    if isinstance(moves_data, str):
        moves_data = json.loads(moves_data)
    binit = moves_data.get("DhtmlXQ_binit") if isinstance(moves_data, dict) else None
    source = str(binit or row.get("initial_fen") or "")
    if len(source) == 64 and source.isdigit():
        return _binit_to_fen(source)
    _validate_fen(source)
    return source


def positions_after_mainline(row: dict[str, Any]) -> list[tuple[int, str]]:
    fen = _initial_fen(row)
    board, side = _validate_fen(fen)
    moves = str(row.get("mainline_moves") or "")
    if len(moves) % 4:
        raise ValueError("Mainline move coordinates are incomplete.")
    positions: list[tuple[int, str]] = []
    for offset in range(0, len(moves), 4):
        coord = moves[offset:offset + 4]
        if len(coord) != 4 or not coord.isdigit():
            raise ValueError(f"Invalid mainline move at ply {offset // 4 + 1}.")
        fx, fy, tx, ty = map(int, coord)
        if fx > 8 or tx > 8 or fy > 9 or ty > 9:
            raise ValueError(f"Mainline move is outside the board at ply {offset // 4 + 1}.")
        piece = board[fy][fx]
        if piece is None:
            raise ValueError(f"Mainline move starts from an empty square at ply {offset // 4 + 1}.")
        board[ty][tx] = piece
        board[fy][fx] = None
        side = "b" if side == "w" else "w"
        ranks: list[str] = []
        for row_cells in board:
            empty = 0
            rank = ""
            for cell in row_cells:
                if cell is None:
                    empty += 1
                else:
                    if empty:
                        rank += str(empty)
                        empty = 0
                    rank += FEN_PIECES[(cell["color"], cell["name"])]
            if empty:
                rank += str(empty)
            ranks.append(rank)
        positions.append((offset // 4 + 1, f"{'/'.join(ranks)} {side} - - 0 1"))
    if not positions:
        raise ValueError("This game has no moves to evaluate.")
    return positions


class SelectedGameEvaluator:
    def __init__(self, pikafish: PikafishEngine = engine) -> None:
        self._pikafish = pikafish
        self._job_lock = asyncio.Lock()
        self._task: asyncio.Task[None] | None = None
        self._state: dict[str, Any] = {
            "job_id": None, "status": "idle", "total": 0, "completed": 0,
            "failed": 0, "current_title": "", "errors": [], "message": "",
            "completed_game_ids": [],
        }

    async def start(self, game_ids: list[int], movetime_ms: int = 400) -> dict[str, Any]:
        ids = list(dict.fromkeys(game_ids))
        if not ids:
            raise ValueError("Select at least one game to evaluate.")
        async with self._job_lock:
            if self._task and not self._task.done():
                raise RuntimeError("An evaluation batch is already running.")
            placeholders = ", ".join(f":id_{index}" for index in range(len(ids)))
            params = {f"id_{index}": game_id for index, game_id in enumerate(ids)}
            with get_engine().connect() as conn:
                rows = conn.execute(text(f"""
                    SELECT g.id AS game_id,g.title,
                           COALESCE(rp.name,g.red_player_raw,'') AS red_name,
                           COALESCE(bp.name,g.black_player_raw,'') AS black_name,
                           g.initial_fen,g.mainline_moves,
                           g.moves_data,g.ai_analysis
                    FROM games g
                    LEFT JOIN players rp ON rp.id=g.red_player_id
                    LEFT JOIN players bp ON bp.id=g.black_player_id
                    WHERE g.id IN ({placeholders}) AND g.source_type='01xq' AND g.deleted_at IS NULL
                """), params).mappings().all()
            games = validate_score_selection(ids, [dict(row) for row in rows])
            engine_status = await self._pikafish.status()
            if engine_status["engine_status"] != "ready":
                raise RuntimeError(engine_status.get("message") or "Pikafish is not ready.")
            self._state = {
                "job_id": uuid.uuid4().hex,
                "status": "running",
                "total": len(games),
                "completed": 0,
                "failed": 0,
                "current_title": "",
                "errors": [],
                "message": "",
                "completed_game_ids": [],
            }
            duration = min(max(int(movetime_ms), 150), 1500)
            self._task = asyncio.create_task(self._run(games, duration))
            return self.status()

    async def _run(self, games: list[dict[str, Any]], movetime_ms: int) -> None:
        try:
            for game in games:
                self._state["current_title"] = game["title"]
                try:
                    positions = positions_after_mainline(game)
                    scores: list[int] = []
                    curve: list[dict[str, Any]] = []
                    for ply, fen in positions:
                        result = await self._pikafish.analyze_fen(
                            fen, movetime_ms=movetime_ms, multipv=1, priority="batch",
                        )
                        if result["engine_status"] != "ready":
                            raise RuntimeError(result.get("message") or "Pikafish is not ready.")
                        score_cp = result.get("score_cp")
                        mate = result.get("mate")
                        score = int(score_cp) if score_cp is not None else int(mate or 0) * 10000
                        scores.append(score)
                        curve.append({
                            "ply": ply,
                            "score_cp": score_cp,
                            "mate": mate,
                            "depth": int(result.get("depth") or 0),
                        })
                    existing = game.get("ai_analysis")
                    if isinstance(existing, str):
                        existing = json.loads(existing)
                    summary = calculate_game_summary(scores)
                    analysis = build_pikafish_analysis(
                        existing, scores, curve, movetime_ms, summary=summary,
                    )
                    with get_engine().begin() as conn:
                        updated = conn.execute(text("""
                            UPDATE games SET ai_analysis=CAST(:analysis AS jsonb),
                                excitement=:excitement,volatility=:volatility,updated_at=now()
                            WHERE id=:game_id AND source_type='01xq' AND deleted_at IS NULL
                        """), {
                            "analysis": json.dumps(analysis, ensure_ascii=False),
                            "excitement": summary["excitement"],
                            "volatility": summary["volatility"],
                            "game_id": game["game_id"],
                        })
                    if updated.rowcount != 1:
                        raise RuntimeError("Game was removed before its score could be saved.")
                    self._state["completed"] += 1
                    self._state["completed_game_ids"].append(int(game["game_id"]))
                except asyncio.CancelledError:
                    raise
                except Exception as error:
                    self._state["failed"] += 1
                    self._state["errors"].append({
                        "game_id": game["game_id"],
                        "title": game["title"],
                        "message": str(error),
                    })
                await asyncio.sleep(0)
            self._state["status"] = "completed"
            self._state["message"] = "Evaluation batch finished."
        except asyncio.CancelledError:
            self._state["status"] = "stopped"
            self._state["message"] = "Evaluation stopped. Completed game scores have been saved."
        finally:
            self._state["current_title"] = ""

    def status(self) -> dict[str, Any]:
        return {
            **self._state,
            "errors": list(self._state["errors"]),
            "completed_game_ids": list(self._state["completed_game_ids"]),
        }

    async def stop(self) -> dict[str, Any]:
        task = self._task
        if task and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        return self.status()


selected_game_evaluator = SelectedGameEvaluator()
