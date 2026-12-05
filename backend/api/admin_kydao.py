from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from backend.crawlers.kydao_crawler import KydaoClient
from backend.db import get_engine
from backend.services.kydao_crawl_service import (
    kydao_crawl_manager,
    player_roster,
    preview_kydao_page,
    sync_new_checkpoint,
)
from backend.services.kydao_directory_service import directory_checkpoint

router = APIRouter(prefix="/api/admin/kydao", tags=["kydao-admin"])


class KydaoStartRequest(BaseModel):
    mode: Literal["sync-new", "backfill", "by-players", "directory"]
    max_pages: int = Field(default=100, ge=0, le=5000)
    max_directory_pages: int = Field(default=0, ge=0, le=5000)
    max_players: int = Field(default=0, ge=0, le=5000)
    start_page: int = Field(default=2, ge=1, le=5000)
    end_page: int = Field(default=10, ge=1, le=5000)
    consecutive_known: int = Field(default=30, ge=1, le=1000)
    directory_filter: Literal["vietnam", "champions", "all"] = "vietnam"
    reset_checkpoint: bool = False
    filter_players: bool = True
    player_ids: list[int] | None = Field(default=None, max_length=500)
    player_names: list[str] = Field(default_factory=list, max_length=500)
    min_delay: float = Field(default=1.0, ge=0, le=60)


class KydaoSyncNewRequest(BaseModel):
    max_pages: int = Field(default=8, ge=1, le=10)
    consecutive_known: int = Field(default=5, ge=1, le=100)
    min_delay: float = Field(default=1.0, ge=0, le=60)


@router.get("/players")
def kydao_players(
    directory_filter: Literal["vietnam", "champions", "all"] = "vietnam",
) -> dict:
    rows = player_roster(directory_filter=directory_filter)
    return {
        "items": [
            {**row, "selected_by_default": True}
            for row in rows
        ]
    }


@router.post("/preview")
def kydao_preview(page: int = Query(default=1, ge=1, le=1)) -> dict:
    try:
        return preview_kydao_page(get_engine(), KydaoClient(), page=page)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Kydao preview failed: {exc}") from exc


@router.post("/start")
def start_kydao_crawl(payload: KydaoStartRequest) -> dict:
    options = payload.model_dump()
    if options["player_ids"] is None and payload.mode in {"sync-new", "backfill"}:
        options["player_ids"] = [int(player["id"]) for player in player_roster()]
    elif options["player_ids"] is None and payload.mode == "by-players" and not payload.player_names:
        options["player_ids"] = [int(player["id"]) for player in player_roster()]
    elif options["player_ids"] is None:
        options["player_ids"] = []
    if payload.mode in {"sync-new", "backfill"} and payload.max_pages < 1:
        raise HTTPException(status_code=422, detail="max_pages must be at least one for this mode")
    if payload.mode == "backfill" and payload.end_page < payload.start_page:
        raise HTTPException(status_code=422, detail="end_page must be greater than or equal to start_page")
    if (
        payload.mode != "directory"
        and payload.filter_players
        and not options["player_ids"]
        and not payload.player_names
    ):
        raise HTTPException(status_code=422, detail="Player filtering requires at least one selected player or name")
    if payload.mode == "by-players" and not options["player_ids"] and not payload.player_names:
        raise HTTPException(status_code=422, detail="Select at least one player or enter a player name")
    try:
        kydao_crawl_manager.start(payload.mode, options)
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"ok": True, "mode": payload.mode}


@router.post("/sync-new")
def start_kydao_sync_new(payload: KydaoSyncNewRequest) -> dict:
    try:
        kydao_crawl_manager.start(
            "sync-new",
            {
                "max_pages": payload.max_pages,
                "consecutive_known": payload.consecutive_known,
                "min_delay": payload.min_delay,
                "filter_players": False,
                "player_ids": [],
                "player_names": [],
            },
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"ok": True, "mode": "sync-new"}


@router.get("/sync-new/status")
def kydao_sync_new_status() -> dict:
    return sync_new_checkpoint()


@router.get("/status")
def kydao_crawl_status(after: int = Query(default=0, ge=0)) -> dict:
    return kydao_crawl_manager.snapshot(after)


@router.get("/checkpoint")
def kydao_crawl_checkpoint(
    scope: Literal["directory", "selected"] = "directory",
    directory_filter: Literal["vietnam", "champions", "all"] = "vietnam",
) -> dict:
    return directory_checkpoint(scope=scope, directory_filter=directory_filter)


@router.post("/stop")
def stop_kydao_crawl() -> dict:
    return {"stopping": kydao_crawl_manager.stop()}
