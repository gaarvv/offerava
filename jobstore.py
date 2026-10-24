"""The shared job pool: scrape -> analyze -> persist, then serve from memory.

Scraping is the slow part, so it runs on a schedule (web app) or on demand (CLI). Descriptions
already in the DB are never re-fetched, so repeat runs only pay for postings that are new.
"""
import json
import os
import re
import threading
import time

from db import conn, get_meta, set_meta
from scorer import JUNIOR_TITLE, analyze, keep, location_ok, required_years
from sources import Job, fetch_boards, fill_details, linkedin_fill_details, linkedin_search, log

CLOSED_AFTER_HOURS = float(os.environ.get("CLOSED_AFTER_HOURS", "36"))
MULTI_LOC = re.compile(r"\d+\s+locations", re.I)  # Workday lists these as "3 Locations" until the detail call
RECHECK_SECONDS = 60  # other processes (Vercel instances, the cron run) may refresh the shared DB
_pool: list[Job] | None = None
_index: dict[str, Job] = {}
_pool_version = ""
_pool_checked = 0.0
_pool_lock = threading.Lock()
_refresh_lock = threading.Lock()


def _row_to_job(r) -> Job:
    j = Job(source=r["source"], id=r["id"], title=r["title"], company=r["company"],
            location=r["location"], url=r["url"], description=r["description"] or "",
            posted=r["posted"] or "", seniority=r["seniority"] or "",
            # Experience is re-read from the title + description on load, so parser fixes apply without a re-scrape.
            # Skills are too slow for that (~15 ms a job); every refresh recomputes them for the postings it sees.
            extra={"skills": json.loads(r["skills"] or "[]"),
                   "min_years": required_years(f"{r['title']}\n{r['description'] or ''}"),
                   "first_seen": r["first_seen"]})
    analyze(j)  # adds level + batch eligibility, which aren't stored
    return j


def refresh(cfg: dict, linkedin: bool = True, budget: float | None = None) -> dict:
    """Scrape all sources and upsert into the DB. Safe to call from a background thread.

    budget: seconds to spend before saving what we have (Vercel functions stop at 300 s). Postings whose
    description didn't fit in the budget are saved without one and filled in on the next run.
    """
    if not _refresh_lock.acquire(blocking=False):
        return {"skipped": "refresh already running"}
    try:
        t0 = time.time()
        deadline = t0 + (budget if budget is not None else float(os.environ.get("REFRESH_BUDGET", "1800")))
        db = conn()
        cached = {r["key"]: r for r in db.execute(
            "SELECT key, description, seniority, posted FROM jobs WHERE description != ''")}
        prev_count = db.execute("SELECT COUNT(*) FROM jobs").fetchone()[0]
        found: list[Job] = []

        li = cfg.get("linkedin", {})
        if linkedin and li.get("enabled", True):
            log("Searching LinkedIn ...")
            cards = [j for j in linkedin_search(li) if keep(j)]
            need = []
            for j in cards:
                if j.key in cached:  # reuse the description we already have
                    j.description = cached[j.key]["description"]
                    j.seniority = cached[j.key]["seniority"] or ""
                else:
                    need.append(j)
            # Entry-level titles first, so the detail budget goes where it matters.
            need.sort(key=lambda j: not JUNIOR_TITLE.search(j.title))
            need = need[: int(li.get("fetch_descriptions_for_top", 120))]
            log(f"LinkedIn: {len(cards)} relevant, {len(cards) - len(need)} cached, fetching {len(need)} ...")
            linkedin_fill_details(need)
            found += cards

        log("Fetching company boards ...")
        boards = [j for j in fetch_boards(cfg) if keep(j) and (location_ok(j, cfg) or MULTI_LOC.search(j.location))]
        need = []
        for j in boards:
            if "detail" not in j.extra:
                continue
            if j.key in cached:  # never re-fetch a description we already have
                j.extra.pop("detail")
                j.description = cached[j.key]["description"]
                j.posted = j.posted or cached[j.key]["posted"] or ""
            else:
                need.append(j)
        need.sort(key=lambda j: not JUNIOR_TITLE.search(j.title))
        filled = fill_details(need, deadline) if need else 0
        for j in need:
            j.extra.pop("detail", None)
        log(f"Boards: {len(boards)} postings, fetched {filled}/{len(need)} new descriptions")
        found += [j for j in boards if location_ok(j, cfg)]

        now = time.time()
        rows = []
        for j in found:
            analyze(j)
            rows.append((j.key, j.source, j.id, j.title, j.company, j.location, j.url, j.description,
                         j.posted[:10], j.seniority, json.dumps(j.extra["skills"]), j.extra["min_years"],
                         now, now))
        with _pool_lock:
            db.execute("BEGIN")
            try:
                db.executemany("""
                    INSERT INTO jobs(key, source, id, title, company, location, url, description, posted,
                                     seniority, skills, min_years, first_seen, last_seen)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                    ON CONFLICT(key) DO UPDATE SET
                        title=excluded.title, company=excluded.company, location=excluded.location,
                        url=excluded.url, posted=excluded.posted, last_seen=excluded.last_seen,
                        description=CASE WHEN excluded.description != '' THEN excluded.description ELSE jobs.description END,
                        seniority=CASE WHEN excluded.seniority != '' THEN excluded.seniority ELSE jobs.seniority END,
                        skills=CASE WHEN excluded.description != '' THEN excluded.skills ELSE jobs.skills END,
                        min_years=CASE WHEN excluded.description != '' THEN excluded.min_years ELSE jobs.min_years END
                """, rows)
                # A posting missing from its board for a day and a half has closed. Skip the cleanup when this
                # run found far fewer jobs than before (a network problem), so one bad run can't empty the pool.
                if len(found) >= 0.6 * prev_count:
                    db.execute("DELETE FROM jobs WHERE last_seen < ?", (now - CLOSED_AFTER_HOURS * 3600,))
                else:
                    log(f"Skipping closed-job cleanup: found {len(found)} vs {prev_count} before")
                db.execute("COMMIT")
            except Exception:
                db.execute("ROLLBACK")
                raise
            global _pool
            _pool = None  # force reload on next read
        set_meta("last_refresh", str(now))
        stats = {"jobs": len(found), "new_descriptions": filled, "seconds": round(time.time() - t0, 1)}
        log(f"Refresh done: {stats}")
        return stats
    finally:
        _refresh_lock.release()


def pool() -> list[Job]:
    """All live jobs, loaded once into memory and reused until a refresh (here or elsewhere) lands."""
    global _pool, _pool_version, _pool_checked, _index
    with _pool_lock:
        now = time.time()
        if _pool is not None and now - _pool_checked > RECHECK_SECONDS:
            _pool_checked = now
            if get_meta("last_refresh", "") != _pool_version:
                _pool = None
        if _pool is None:
            _pool_version = get_meta("last_refresh", "")
            _pool = [j for j in map(_row_to_job, conn().execute("SELECT * FROM jobs")) if keep(j)]
            _index = {j.key: j for j in _pool}
            _pool_checked = now
        return _pool


def get(key: str) -> Job | None:
    pool()
    return _index.get(key)


def last_refresh() -> float:
    return float(get_meta("last_refresh", "0"))
