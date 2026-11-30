# 01xq crawler guide

Run commands from the repository root with the PostgreSQL database available:

```powershell
python -m backend.crawlers.xq01_crawler --help
```

`backend/data/kythu.json` is the only whitelist source. The crawler never
builds its crawl targets from the PostgreSQL `players` table. It may still
convert a matching game with an opponent absent from the whitelist; the
converter keeps its existing behavior of creating that opponent in PostgreSQL
so the game can satisfy its player foreign key. Such opponents are not added
to `kythu.json` or the crawl target list.

## Search selected players

`by-players` searches 01xq's game results by Chinese player name, follows
search-result pages, and uses each result's game ID to fetch the existing
game API data. A Chinese name, Vietnamese name, or Pinyin can select a player
from `kythu.json`; the crawler searches using that entry's Chinese name.

```powershell
# One player; stop after five newly saved eligible games.
python -m backend.crawlers.xq01_crawler --mode by-players --player "王天一" --limit 5

# The same player can be selected by the Vietnamese name in kythu.json.
python -m backend.crawlers.xq01_crawler --mode by-players --player "Vương Thiên Nhất" --limit 5

# Search a comma-separated group.
python -m backend.crawlers.xq01_crawler --mode by-players --players "王天一,唐丹" --limit 20

# Crawl every entry in kythu.json (the default selection).
python -m backend.crawlers.xq01_crawler --mode by-players --limit 20

# Select only entries with a non-empty nickname.
python -m backend.crawlers.xq01_crawler --mode by-players --only-nicknamed --limit 20

# Bound each player's search to three pages for this run.
python -m backend.crawlers.xq01_crawler --mode by-players --player "王天一" --max-pages 3 --limit 30

# Require both sides of each result to be in the full whitelist.
python -m backend.crawlers.xq01_crawler --mode by-players --player "王天一" --both-players --limit 20
```

`--max-pages` defaults to 10 pages per selected player per run. Per-player
page and result offsets are stored in `crawler_state`; interrupted or
page-limited runs continue from the saved position. When a search reaches an
empty page, that player's cursor resets to the first page so a later run can
pick up newly published games. `--limit` counts newly saved eligible games
across the whole run, not search results or games already in the database.
Existing result IDs are checked before the game API is requested.

## Filter ID-based modes

`backfill` and `sync-new` can use the same whitelist filter. By default, one
whitelisted player on either side is enough. `--both-players` requires both
Red and Black to be whitelisted. A game rejected by this filter is not staged,
converted, or sent to the analysis API; it only waits `--skip-delay` before
continuing. The default skip delay is 0.7 seconds.

```powershell
# Backfill until 20 new eligible games have been saved.
python -m backend.crawlers.xq01_crawler --mode backfill --filter-whitelist --limit 20

# Use the requested short skip delay.
python -m backend.crawlers.xq01_crawler --mode backfill --filter-whitelist --limit 20 --skip-delay 0.5

# Require both sides to be in kythu.json.
python -m backend.crawlers.xq01_crawler --mode backfill --filter-whitelist --both-players --limit 20

# Sync recent IDs with the same filter and strict two-player matching.
python -m backend.crawlers.xq01_crawler --mode sync-new --filter-whitelist --both-players --lookback 100 --limit 30
```

The normal `--min-delay` and `--max-delay` interval is used for requests and
eligible games. For example, `--min-delay 1 --max-delay 2` sets a randomized
request interval from one to two seconds. Use `--skip-delay` only for
out-of-filter matches.

## Existing modes and options

The existing modes remain available:

```powershell
# Scan a specific numeric source-ID range.
python -m backend.crawlers.xq01_crawler --mode range --start-id 122800 --end-id 122820

# Discover the current peak source ID.
python -m backend.crawlers.xq01_crawler --mode probe-peak --seed-id 122820

# Retry only missing AI-analysis payloads for staged games.
python -m backend.crawlers.xq01_crawler --mode retry-analysis

# Convert staged games after a crawl completes.
python -m backend.crawlers.xq01_crawler --mode backfill --filter-whitelist --limit 20 --convert
```

`--force` retains its existing meaning for ID-based modes: re-fetch an already
staged source ID. The `by-players` mode always skips an already-stored result
ID before requesting its game data. Logs report saved games, duplicates,
missing IDs, and fast-skips outside the whitelist.
