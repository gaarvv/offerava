"""The shared job pool: scrape -> analyze -> persist, then serve from memory.

Scraping is the slow part, so it runs on a schedule (web app) or on demand (CLI). Descriptions
already in the DB are never re-fetched, so repeat runs only pay for postings that are new.
"""
import json
import threading
import time

from db import conn, get_meta, set_meta
from scorer import JUNIOR_TITLE, analyze, location_ok, title_relevant
from sources import Job, fetch_boards, linkedin_fill_details, linkedin_search, log

STALE_DAYS = 21
_pool: list[Job] | None = None
_pool_lock = threading.Lock()
_refresh_lock = threading.Lock()


def _row_to_job(r) -> Job:
    return Job(source=r["source"], id=r["id"], title=r["title"], company=r["company"],
               location=r["location"], url=r["url"], description=r["description"] or "",
               posted=r["posted"] or "", seniority=r["seniority"] or "",
               extra={"skills": json.loads(r["skills"] or "[]"), "min_years": r["min_years"],
                      "first_seen": r["first_seen"]})


def refresh(cfg: dict, linkedin: bool = True) -> dict:
    """Scrape all sources and upsert into the DB. Safe to call from a background thread."""
    if not _refresh_lock.acquire(blocking=False):
        return {"skipped": "refresh already running"}
    try:
        t0 = time.time()
        db = conn()
        cached = {r["key"]: r for r in db.execute(
            "SELECT key, description, seniority FROM jobs WHERE description != ''")}
        found: list[Job] = []

        li = cfg.get("linkedin", {})
        if linkedin and li.get("enabled", True):
            log("Searching LinkedIn ...")
            cards = [j for j in linkedin_search(li) if title_relevant(j.title)]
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

        log("Fetching company & remote boards ...")
        found += [j for j in fetch_boards(cfg) if title_relevant(j.title) and location_ok(j, cfg)]

        now = time.time()
        rows = []
        for j in found:
            analyze(j)
            rows.append((j.key, j.source, j.id, j.title, j.company, j.location, j.url, j.description,
                         j.posted[:10], j.seniority, json.dumps(j.extra["skills"]), j.extra["min_years"],
                         now, now))
        with _pool_lock:
            db.execute("BEGIN")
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
            db.execute("DELETE FROM jobs WHERE last_seen < ?", (now - STALE_DAYS * 86400,))
            db.execute("COMMIT")
            global _pool
            _pool = None  # force reload on next read
        set_meta("last_refresh", str(now))
        stats = {"jobs": len(found), "seconds": round(time.time() - t0, 1)}
        log(f"Refresh done: {stats}")
        return stats
    finally:
        _refresh_lock.release()


def pool() -> list[Job]:
    """All live jobs, loaded once into memory and reused until the next refresh."""
    global _pool
    with _pool_lock:
        if _pool is None:
            _pool = [_row_to_job(r) for r in conn().execute("SELECT * FROM jobs")]
        return _pool


def last_refresh() -> float:
    return float(get_meta("last_refresh", "0"))
