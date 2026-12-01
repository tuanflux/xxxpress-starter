from __future__ import annotations

import asyncio
import os
import re
import shutil
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from backend.importers.sgk_notation import move_notation

FEN_PIECES = {
    "R": ("red", "車"), "N": ("red", "馬"), "B": ("red", "相"),
    "A": ("red", "仕"), "K": ("red", "帥"), "C": ("red", "炮"), "P": ("red", "兵"),
    "r": ("black", "車"), "n": ("black", "馬"), "b": ("black", "象"),
    "a": ("black", "士"), "k": ("black", "將"), "c": ("black", "炮"), "p": ("black", "卒"),
}
UCI_MOVE_RE = re.compile(r"^[a-i][0-9][a-i][0-9]$")


@dataclass(frozen=True)
class EngineConfig:
    path: str
    nnue_path: str
    threads: int = 2
    hash_mb: int = 128
    default_movetime_ms: int = 1500
    multipv: int = 3

    @classmethod
    def from_env(cls) -> "EngineConfig":
        def integer(name: str, default: int, minimum: int, maximum: int) -> int:
            try:
                return min(max(int(os.getenv(name, str(default))), minimum), maximum)
            except ValueError:
                return default

        return cls(
            path=os.getenv("PIKAFISH_PATH", "").strip(),
            nnue_path=os.getenv("PIKAFISH_NNUE_PATH", "").strip(),
            threads=integer("PIKAFISH_THREADS", 2, 1, 256),
            hash_mb=integer("PIKAFISH_HASH_MB", 128, 1, 65536),
            default_movetime_ms=integer("PIKAFISH_DEFAULT_MOVETIME_MS", 1500, 100, 300000),
            multipv=integer("PIKAFISH_MULTIPV", 3, 1, 3),
        )


def parse_info_line(line: str) -> dict[str, Any] | None:
    if not line.startswith("info "):
        return None
    tokens = line.split()
    try:
        depth = int(tokens[tokens.index("depth") + 1])
        multipv = int(tokens[tokens.index("multipv") + 1]) if "multipv" in tokens else 1
        score_index = tokens.index("score")
        score_type = tokens[score_index + 1]
        score = int(tokens[score_index + 2])
        pv_index = tokens.index("pv") if "pv" in tokens else len(tokens)
    except (ValueError, IndexError):
        return None
    if score_type not in {"cp", "mate"}:
        return None
    return {
        "depth": depth,
        "multipv": multipv,
        "score_cp": score if score_type == "cp" else None,
        "mate": score if score_type == "mate" else None,
        "moves_uci": tokens[pv_index + 1:] if pv_index < len(tokens) else [],
    }


def normalize_red_score(score_cp: int | None, mate: int | None, side_to_move: str) -> tuple[int | None, int | None]:
    if side_to_move.lower() == "b":
        return (
            -score_cp if score_cp is not None else None,
            -mate if mate is not None else None,
        )
    return score_cp, mate


def _validate_fen(fen: str) -> tuple[list[list[dict[str, str] | None]], str]:
    fields = fen.strip().split()
    if len(fields) < 2 or len(fields) > 6 or fields[1].lower() not in {"w", "b"}:
        raise ValueError("Invalid Xiangqi FEN: expected board placement and side to move (w or b).")
    ranks = fields[0].split("/")
    if len(ranks) != 10:
        raise ValueError("Invalid Xiangqi FEN: board must contain 10 ranks.")
    board: list[list[dict[str, str] | None]] = []
    for rank in ranks:
        row: list[dict[str, str] | None] = []
        for token in rank:
            if token in "123456789":
                row.extend([None] * int(token))
            elif token in FEN_PIECES:
                color, name = FEN_PIECES[token]
                row.append({"color": color, "name": name})
            else:
                raise ValueError(f"Invalid Xiangqi FEN piece: {token}")
        if len(row) != 9:
            raise ValueError("Invalid Xiangqi FEN: each rank must contain 9 files.")
        board.append(row)
    if len(fields) > 2 and fields[2] != "-" and not re.fullmatch(r"[KQkq]+", fields[2]):
        raise ValueError("Invalid Xiangqi FEN castling field.")
    if len(fields) > 3 and fields[3] != "-" and not re.fullmatch(r"[a-i][0-9]", fields[3], re.IGNORECASE):
        raise ValueError("Invalid Xiangqi FEN en-passant field.")
    if len(fields) > 4 and not fields[4].isdigit():
        raise ValueError("Invalid Xiangqi FEN halfmove counter.")
    if len(fields) > 5 and not fields[5].isdigit():
        raise ValueError("Invalid Xiangqi FEN fullmove counter.")
    return board, fields[1].lower()


def _uci_to_coord(move: str) -> str:
    if not UCI_MOVE_RE.fullmatch(move):
        raise ValueError(f"Invalid UCI move: {move}")
    files = "abcdefghi"
    return f"{files.index(move[0])}{9 - int(move[1])}{files.index(move[2])}{9 - int(move[3])}"


def _pv_to_sgk(board: list[list[dict[str, str] | None]], moves: list[str]) -> list[str]:
    position = [row[:] for row in board]
    notations: list[str] = []
    for move in moves:
        try:
            coord = _uci_to_coord(move)
        except ValueError:
            break
        fx, fy, tx, ty = map(int, coord)
        piece = position[fy][fx]
        if piece is None:
            break
        notations.append(move_notation(position, coord))
        position[ty][tx] = piece
        position[fy][fx] = None
    return notations


class PikafishEngine:
    def __init__(self) -> None:
        self._process: asyncio.subprocess.Process | None = None
        self._lock = asyncio.Lock()
        self._interactive_waiters = 0
        self._engine_name = "Pikafish"
        self._error = ""

    @asynccontextmanager
    async def _analysis_slot(self, priority: str):
        interactive = priority != "batch"
        if interactive:
            self._interactive_waiters += 1
        try:
            while not interactive and self._interactive_waiters:
                await asyncio.sleep(0.02)
            await self._lock.acquire()
        finally:
            if interactive:
                self._interactive_waiters -= 1
        try:
            yield
        finally:
            self._lock.release()

    @property
    def config(self) -> EngineConfig:
        return EngineConfig.from_env()

    def _executable(self) -> str:
        configured = self.config.path
        if not configured:
            raise LookupError("PIKAFISH_PATH is not configured.")
        candidate = shutil.which(configured)
        if candidate:
            return candidate
        path = Path(configured).expanduser()
        if path.is_file():
            return str(path.resolve())
        raise FileNotFoundError(f"Pikafish executable was not found: {configured}")

    async def _read_until(self, marker: str, timeout: float = 10.0) -> list[str]:
        process = self._process
        if process is None or process.stdout is None:
            raise RuntimeError("Pikafish process is not running.")
        lines: list[str] = []
        while True:
            raw = await asyncio.wait_for(process.stdout.readline(), timeout=timeout)
            if not raw:
                raise RuntimeError("Pikafish exited before completing the UCI command.")
            line = raw.decode("utf-8", errors="replace").strip()
            lines.append(line)
            if marker in line:
                return lines

    async def _start_locked(self) -> None:
        if self._process and self._process.returncode is None:
            return
        await self._stop_locked()
        config = self.config
        executable = self._executable()
        self._process = await asyncio.create_subprocess_exec(
            executable,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        self._write("uci")
        handshake = await self._read_until("uciok")
        for line in handshake:
            if line.startswith("id name "):
                self._engine_name = line[len("id name "):]
        self._write(f"setoption name Threads value {config.threads}")
        self._write(f"setoption name Hash value {config.hash_mb}")
        self._write(f"setoption name MultiPV value {config.multipv}")
        if config.nnue_path:
            self._write(f"setoption name EvalFile value {config.nnue_path}")
        self._write("isready")
        await self._read_until("readyok")
        self._error = ""

    def _write(self, command: str) -> None:
        process = self._process
        if not process or not process.stdin:
            raise RuntimeError("Pikafish process is not running.")
        process.stdin.write(f"{command}\n".encode("utf-8"))

    async def _flush(self) -> None:
        if self._process and self._process.stdin:
            await self._process.stdin.drain()

    async def _stop_locked(self) -> None:
        process, self._process = self._process, None
        if not process:
            return
        if process.returncode is None and process.stdin:
            try:
                process.stdin.write(b"quit\n")
                await process.stdin.drain()
                await asyncio.wait_for(process.wait(), timeout=2)
            except (asyncio.TimeoutError, BrokenPipeError):
                try:
                    process.kill()
                except ProcessLookupError:
                    pass
                await process.wait()

    async def status(self) -> dict[str, Any]:
        config = self.config
        if not config.path:
            return self._status_payload("unconfigured", "Set PIKAFISH_PATH to the Pikafish executable.")
        async with self._lock:
            try:
                await self._start_locked()
                return self._status_payload("ready", "")
            except (OSError, RuntimeError, asyncio.TimeoutError, LookupError) as error:
                self._error = str(error)
                await self._stop_locked()
                status = "unconfigured" if isinstance(error, LookupError) else "error"
                return self._status_payload(status, self._error)

    def _status_payload(self, status: str, message: str) -> dict[str, Any]:
        config = self.config
        return {
            "engine_status": status,
            "engine_name": self._engine_name,
            "threads": config.threads,
            "hash_mb": config.hash_mb,
            "message": message,
        }

    async def analyze_fen(
        self,
        fen: str,
        movetime_ms: int | None = None,
        depth: int | None = None,
        multipv: int | None = None,
        priority: str = "interactive",
    ) -> dict[str, Any]:
        config = self.config
        base = {
            "engine_status": "unconfigured",
            "engine_name": self._engine_name,
            "depth": 0,
            "score_cp": None,
            "mate": None,
            "best_move_uci": None,
            "best_move_sgk": None,
            "pv_lines": [],
        }
        board, side_to_move = _validate_fen(fen)
        if not config.path:
            return {**base, "message": "Set PIKAFISH_PATH to the Pikafish executable."}
        duration = min(max(movetime_ms or config.default_movetime_ms, 100), 300000)
        lines_limit = min(max(multipv or config.multipv, 1), 3)
        async with self._analysis_slot(priority):
            try:
                await self._start_locked()
                self._write(f"setoption name MultiPV value {lines_limit}")
                self._write(f"position fen {fen.strip()}")
                self._write(f"go depth {min(max(depth, 1), 100)}" if depth else f"go movetime {duration}")
                await self._flush()
                parsed: dict[int, dict[str, Any]] = {}
                best_move = None
                timeout = max(15.0, duration / 1000 + 15.0)
                while True:
                    raw = await asyncio.wait_for(self._process.stdout.readline(), timeout=timeout)
                    if not raw:
                        raise RuntimeError("Pikafish exited during analysis.")
                    line = raw.decode("utf-8", errors="replace").strip()
                    if line.startswith("info "):
                        item = parse_info_line(line)
                        if item and (item["multipv"] not in parsed or item["depth"] >= parsed[item["multipv"]]["depth"]):
                            parsed[item["multipv"]] = item
                    elif line.startswith("bestmove "):
                        best_move = line.split()[1]
                        break
                result_lines = []
                for index in sorted(parsed):
                    item = parsed[index]
                    score_cp, mate = normalize_red_score(item["score_cp"], item["mate"], side_to_move)
                    result_lines.append({
                        "multipv": index,
                        "depth": item["depth"],
                        "score_cp": score_cp,
                        "mate": mate,
                        "moves_uci": item["moves_uci"],
                        "moves_sgk": _pv_to_sgk(board, item["moves_uci"]),
                    })
                top = parsed.get(1)
                score_cp, mate = normalize_red_score(top["score_cp"], top["mate"], side_to_move) if top else (None, None)
                best_sgk = None
                if best_move and best_move != "(none)" and best_move != "0000":
                    best_sgk = _pv_to_sgk(board, [best_move])[0:1]
                return {
                    **base,
                    "engine_status": "ready",
                    "engine_name": self._engine_name,
                    "depth": top["depth"] if top else 0,
                    "score_cp": score_cp,
                    "mate": mate,
                    "best_move_uci": best_move if best_move not in {"(none)", "0000"} else None,
                    "best_move_sgk": best_sgk[0] if best_sgk else None,
                    "pv_lines": result_lines[:lines_limit],
                    "message": "",
                }
            except asyncio.CancelledError:
                if self._process and self._process.stdin:
                    self._write("stop")
                    await self._flush()
                await self._stop_locked()
                raise
            except (OSError, RuntimeError, asyncio.TimeoutError, LookupError) as error:
                self._error = str(error)
                await self._stop_locked()
                return {**base, "engine_status": "error", "message": self._error}

    async def close(self) -> None:
        async with self._lock:
            await self._stop_locked()


engine = PikafishEngine()
