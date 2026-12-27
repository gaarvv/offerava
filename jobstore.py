"""The shared job pool: scrape -> analyze -> persist, then serve from memory.

Scraping is the slow part, so it runs on a schedule (web app) or on demand (CLI). Descriptions
already in the DB are never re-fetched, so repeat runs only pay for postings that are new.
"""
import base64
import gzip
import hashlib
import json
import os
import re
import threading
import time

from db import conn, get_meta, set_meta
from livesearch import LIVE_SOURCES, REMOTE_RX, city_of, region_ok, workplace
from scorer import JUNIOR_TITLE, analyze, keep, keep_any, location_ok, placeholder, required_years, title_relevant, too_old
import sources
from sources import Job, fetch_boards, fill_details, linkedin_fill_details, linkedin_search, log

CLOSED_AFTER_HOURS = float(os.environ.get("CLOSED_AFTER_HOURS", "36"))
ASK_MISSING_SECONDS = float(os.environ.get("ASK_MISSING_SECONDS", "420"))  # a refresh's time to ask about missing postings
MULTI_LOC = re.compile(r"\d+\s+locations", re.I)  # Workday lists these as "3 Locations" until the detail call
RECHECK_SECONDS = 60  # other processes (Vercel instances, the cron run) may refresh the shared DB
_pool: list[Job] | None = None
_pool_all: list[Job] = []
_index: dict[str, Job] = {}
_pool_version = ""
_pool_checked = 0.0
_pool_lock = threading.Lock()
_refresh_lock = threading.Lock()
# Postings a board told us have closed since the last refresh read it (key -> when), shared by every instance through
# the meta row "closed", and hidden everywhere. A refresh drops them from the table; entries go after CLOSED_KEEP.
_closed: dict[str, float] = {}
_open_at: dict[str, float] = {}   # key -> when this process last asked its board (asked again after OPEN_RECHECK)
OPEN_RECHECK = 1800
CLOSED_KEEP = 4 * 86400


def _row_to_job(r) -> Job:
    src = json.loads(r["extra"] or "{}") if "extra" in r.keys() else {}
    j = Job(source=r["source"], id=r["id"], title=r["title"], company=r["company"],
            location=r["location"], url=r["url"], description=r["description"] or "",
            posted=r["posted"] or "", seniority=r["seniority"] or "",
            # What was read from the posting at refresh (experience, level, sponsorship, pay) is loaded as saved: reading
            # it again for 8,000 postings costs a cold start several seconds. A job site's own experience field wins.
            # REREAD_JOBS=1 reads every posting again on load, for trying a parser change without a refresh.
            extra={**src, "skills": json.loads(r["skills"] or "[]"),
                   "min_years": src["src_min"] if src.get("src_min") is not None
                   else required_years(f"{r['title']}\n{r['description'] or ''}") if _REREAD else r["min_years"],
                   "first_seen": r["first_seen"]})
    if _REREAD:
        for k in ("level", "batches", "sponsor"):
            j.extra.pop(k, None)
    # Hirist rows saved before 2026-10-31 were all marked remote (its "0"/"1" flag was read as truthy). Hirist means
    # remote only when the posting names no city, so a stored "remote" with a city and no remote wording was that bug.
    if (j.source == "Hirist" and j.extra.get("workplace") == "remote" and city_of(j.location)
            and not REMOTE_RX.search(j.location)):
        j.extra["workplace"] = "onsite"
    if "dlen" in r.keys():  # loaded without its text (see _SLIM): how long the text is
        j.extra["dlen"] = r["dlen"] or 0
    if j.extra.get("wp"):  # hybrid or remote as the text says, read when it was saved
        j.extra.setdefault("_wp", j.extra["wp"])
    analyze(j)  # fills in level, sponsorship and pay for rows saved before they were stored
    return j


LIVE_TTL = float(os.environ.get("LIVE_JOB_DAYS", "4")) * 86400
MS_DETAILS_PER_REFRESH = 25
_EXTRA_KEYS = ("workplace", "salary", "sponsor", "level", "batches", "via", "src_min", "src_max", "partial", "tags", "wp", "board",
               "tv")
_FROM_TEXT = ("level", "batches", "sponsor", "salary", "wp")  # what's read from a posting's text (wp: workplace)
# The rules that read a posting's text (scorer.level, usfacts, livesearch.workplace) as of this number. A refresh
# carries what was read over to a posting whose board doesn't send its text again; change a rule, bump this, and the
# next refresh reads those texts once more.
TEXT_RULES = 1
_md5 = lambda t: hashlib.md5(t.encode()).hexdigest()

# What a cold start reads: every column but the postings' text, which is about 50 MB for 8,000 jobs (Neon's free plan
# allows 5 GB of transfer a month, and every new Vercel instance loads the pool), plus how long each text is. A text is
# read when someone opens its job (get()).
_SLIM = ("SELECT key, source, id, title, company, location, url, '' AS description, posted, seniority, skills, "
         "min_years, first_seen, last_seen, extra, LENGTH(description) AS dlen FROM jobs")
_REREAD = os.environ.get("REREAD_JOBS", "0") == "1"


def save_live(jobs: list[Job]) -> None:
    """Store jobs found by a live search, so their full description is there when someone opens one or has a
    resume written for it. A description is never replaced by a shorter one."""
    if not jobs:
        return
    now = time.time()
    for j in jobs:
        j.extra["wp"], j.extra["tv"] = workplace(j), TEXT_RULES
    rows = [(j.key, j.source, j.id, j.title, j.company, j.location, j.url, j.description or "", (j.posted or "")[:10],
             j.seniority or "", json.dumps(j.extra.get("skills") or []), j.extra.get("min_years"), now, now,
             json.dumps({k: j.extra[k] for k in _EXTRA_KEYS if j.extra.get(k) not in (None, "", [])}))
            for j in jobs]
    conn().executemany("""
        INSERT INTO jobs(key, source, id, title, company, location, url, description, posted, seniority, skills,
                         min_years, first_seen, last_seen, extra)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(key) DO UPDATE SET
            title=excluded.title, company=excluded.company, location=excluded.location, url=excluded.url,
            posted=CASE WHEN excluded.posted != '' THEN excluded.posted ELSE jobs.posted END,
            last_seen=excluded.last_seen, extra=excluded.extra,
            description=CASE WHEN LENGTH(excluded.description) >= LENGTH(COALESCE(jobs.description, ''))
                             THEN excluded.description ELSE jobs.description END,
            skills=CASE WHEN LENGTH(excluded.description) >= LENGTH(COALESCE(jobs.description, ''))
                        THEN excluded.skills ELSE jobs.skills END,
            min_years=CASE WHEN LENGTH(excluded.description) >= LENGTH(COALESCE(jobs.description, ''))
                           THEN excluded.min_years ELSE jobs.min_years END
    """, rows)
    with _lock_get:
        for j in jobs:
            _by_key.pop(j.key, None)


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
        # What's saved already, without the postings' text (about 50 MB): a fingerprint of each text instead, and what
        # was read from it. A posting its board sends again without text keeps all that, and nothing is downloaded.
        cached = {r["key"]: r for r in db.execute(
            "SELECT key, seniority, posted, skills, min_years, extra, md5(description) AS dmd5 FROM jobs WHERE description != ''")}
        reread: list[Job] = []  # saved before what's read from the text was saved with it: its text is read once

        def reuse(j: Job) -> None:
            c = cached[j.key]
            saved = json.loads(c["extra"] or "{}")
            if saved.get("tv") != TEXT_RULES or "level" not in saved:
                reread.append(j)
                return
            for k in _FROM_TEXT:
                if k in saved:
                    j.extra.setdefault(k, saved[k])
            j.extra.setdefault("_wp", saved["wp"])
            j.extra.setdefault("skills", json.loads(c["skills"] or "[]"))
            j.extra.setdefault("min_years", c["min_years"])
        live = tuple(s for s in LIVE_SOURCES if s != "LinkedIn" or not linkedin)  # sources this refresh doesn't scrape
        marks = ",".join("?" * len(live))
        prev_count = db.execute(f"SELECT COUNT(*) FROM jobs WHERE source NOT IN ({marks})", live).fetchone()[0]
        found: list[Job] = []

        li = cfg.get("linkedin", {})
        if linkedin and li.get("enabled", True):
            log("Searching LinkedIn ...")
            cards = [j for j in linkedin_search(li) if keep(j)]
            need = []
            for j in cards:
                if j.key in cached:  # reuse the description we already have
                    reuse(j)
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
        # A short budget (Vercel) caps how long the career sites may page; the rest is read on a longer run.
        sources.PAGING_DEADLINE[0] = t0 + budget * .45 if budget is not None and budget < 600 else 0.0
        try:
            fetched = fetch_boards(cfg)
        finally:
            sources.PAGING_DEADLINE[0] = 0.0
        # Boards read in full this time (sources.COMPLETE): a saved posting of theirs that's missing has closed, now,
        # not CLOSED_AFTER_HOURS from now. The rest are asked about one by one after the save (_ask_missing).
        answered = set(sources.COMPLETE)
        boards = [j for j in fetched if keep_any(j) and (location_ok(j, cfg) or MULTI_LOC.search(j.location))]
        # Counted for the landing page: tech postings in the US that were read and kept out, and why.
        seen_us = [j for j in fetched if location_ok(j, cfg) and title_relevant(j.title)]
        set_meta("left_out", json.dumps({"read": len(seen_us), "old": sum(1 for j in seen_us if too_old(j)),
                                         "fake": sum(1 for j in seen_us if placeholder(j)), "at": time.time()}))
        need = []
        for j in boards:
            if "detail" not in j.extra:
                continue
            if j.key in cached:  # never re-fetch a description we already have
                j.extra.pop("detail")
                reuse(j)
                j.posted = j.posted or cached[j.key]["posted"] or ""
            else:
                need.append(j)
        need.sort(key=lambda j: not JUNIOR_TITLE.search(j.title))
        # Microsoft's API allows about one call every 3 s: a share of its descriptions each refresh, the rest later
        # (or when someone opens the job).
        ms = [j for j in need if j.extra["detail"][0] == "microsoft"]
        for j in ms[MS_DETAILS_PER_REFRESH:]:
            j.extra.pop("detail")
        need = [j for j in need if "detail" in j.extra]
        filled = fill_details(need, deadline) if need else 0
        for j in need:
            j.extra.pop("detail", None)
        log(f"Boards: {len(boards)} postings, fetched {filled}/{len(need)} new descriptions")
        found += [j for j in boards if location_ok(j, cfg)]
        for i in range(0, len(reread), 400):
            part = reread[i:i + 400]
            texts = {r["key"]: r["description"] for r in db.execute(
                f"SELECT key, description FROM jobs WHERE key IN ({','.join('?' * len(part))})", [j.key for j in part])}
            for j in part:
                j.description = texts.get(j.key) or j.description

        now = time.time()
        rows = []
        for j in found:
            c = cached.get(j.key)
            if c and "skills" not in j.extra and c["skills"] and j.description and c["dmd5"] == _md5(j.description):
                # unchanged since the last run: its skills are as they were (reading them again is ~15 ms a job,
                # about a minute for the whole pool, and Vercel stops the refresh at 300 s)
                j.extra["skills"], j.extra["min_years"] = json.loads(c["skills"]), c["min_years"]
            analyze(j)
            j.extra["wp"], j.extra["tv"] = workplace(j), TEXT_RULES
            rows.append((j.key, j.source, j.id, j.title, j.company, j.location, j.url, j.description,
                         j.posted[:10], j.seniority, json.dumps(j.extra["skills"]), j.extra["min_years"],
                         now, now, json.dumps({k: j.extra[k] for k in _EXTRA_KEYS
                                     if j.extra.get(k) not in (None, "", []) or (k == "sponsor" and k in j.extra)})))
        with _pool_lock:
            db.execute("BEGIN")
            try:
                db.executemany("""
                    INSERT INTO jobs(key, source, id, title, company, location, url, description, posted,
                                     seniority, skills, min_years, first_seen, last_seen, extra)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                    ON CONFLICT(key) DO UPDATE SET
                        title=excluded.title, company=excluded.company, location=excluded.location,
                        url=excluded.url, posted=excluded.posted, last_seen=excluded.last_seen, extra=excluded.extra,
                        description=CASE WHEN excluded.description != '' THEN excluded.description ELSE jobs.description END,
                        seniority=CASE WHEN excluded.seniority != '' THEN excluded.seniority ELSE jobs.seniority END,
                        skills=CASE WHEN excluded.description != '' THEN excluded.skills ELSE jobs.skills END,
                        min_years=CASE WHEN excluded.description != '' THEN excluded.min_years ELSE jobs.min_years END
                """, rows)
                # A posting missing from its board for a day and a half has closed. Skip the cleanup when this
                # run found far fewer jobs than before (a network problem), so one bad run can't empty the pool.
                if len(found) >= 0.6 * prev_count:
                    db.execute(f"DELETE FROM jobs WHERE last_seen < ? AND source NOT IN ({marks})",
                               (now - CLOSED_AFTER_HOURS * 3600, *live))
                    db.executemany("DELETE FROM jobs WHERE source=? AND company=? AND last_seen < ?",
                                   [(s, c, now) for s, c in answered])
                else:
                    log(f"Skipping closed-job cleanup: found {len(found)} vs {prev_count} before")
                # Live-search finds aren't re-checked by this scrape; they go a few days after anyone last saw them.
                db.execute(f"DELETE FROM jobs WHERE last_seen < ? AND source IN ({marks})", (now - LIVE_TTL, *live))
                db.execute("COMMIT")
            except Exception:
                db.execute("ROLLBACK")
                raise
            global _pool
            _pool = None  # force reload on next read
        asked, closed = _ask_missing(db, now, deadline)
        _save_snapshot(str(now))  # first, so an instance that sees this refresh finds its copy
        set_meta("last_refresh", str(now))
        stats = {"jobs": len(found), "new_descriptions": filled, "asked": asked, "closed": closed,
                 "seconds": round(time.time() - t0, 1)}
        log(f"Refresh done: {stats}")
        return stats
    finally:
        _refresh_lock.release()


def _ask_missing(db, now: float, deadline: float) -> tuple[int, int]:
    """Saved postings this refresh didn't find (a partial read such as Workday's search, a board that failed, a
    live-search find): ask each one's own site, and drop the ones it says are gone. Microsoft's go last: its API takes
    one call every 3 seconds."""
    budget = min(ASK_MISSING_SECONDS, deadline - time.time())
    if budget < 15:
        log("No time left to ask about postings this refresh didn't find")
        return 0, 0
    missing = [_row_to_job(r) for r in db.execute(_SLIM + " WHERE last_seen < ?", (now,)).fetchall()]
    askable = sorted((j for j in missing if sources._board_of(j)), key=lambda j: j.source == "Microsoft")
    gone = check_open(askable, budget=budget, workers=24) if askable else set()
    db.executemany("DELETE FROM jobs WHERE key=?", [(k,) for k in gone])
    log(f"Missing this time: {len(missing)}; asked their sites about {len(askable)}; {len(gone)} closed, dropped")
    return len(askable), len(gone)


def pool() -> list[Job]:
    """Live jobs for the fresher-focused features, loaded once into memory and reused until a refresh (here or
    elsewhere) lands. pool_all() has every level."""
    global _pool, _pool_all, _pool_version, _pool_checked, _index
    with _pool_lock:
        now = time.time()
        if _pool is not None and now - _pool_checked > RECHECK_SECONDS:
            _pool_checked = now
            if get_meta("last_refresh", "") != _pool_version:
                _pool = None
            else:
                _closed.update(_load_closed())   # closed by another instance since
                _drop(set(_closed))
        if _pool is None:
            _pool_version = get_meta("last_refresh", "")
            _closed.update(_load_closed())
            # US tech jobs only: a board can list a job abroad that was saved before a location rule changed
            _pool_all = [j for j in map(_row_to_job, _pool_rows(_pool_version))
                         if keep_any(j) and location_ok(j) and region_ok(j) and j.key not in _closed]
            _pool = [j for j in _pool_all if keep(j)]
            _index = {j.key: j for j in _pool_all}
            _pool_checked = now
        return _pool


def _load_closed() -> dict[str, float]:
    try:
        return {k: float(t) for k, t in json.loads(get_meta("closed", "") or "{}").items()}
    except (ValueError, TypeError, AttributeError):
        return {}


def _drop(keys: set[str]) -> None:
    """Take these jobs out of the loaded pool (caller holds _pool_lock)."""
    global _pool, _pool_all
    if _pool is None or not any(k in _index for k in keys):
        return
    _pool = [j for j in _pool if j.key not in keys]
    _pool_all = [j for j in _pool_all if j.key not in keys]
    for k in keys:
        _index.pop(k, None)


def is_closed(key: str) -> bool:
    return key in _closed


def mark_closed(keys: set[str]) -> None:
    """Hide postings whose board says they're gone, here at once and on other instances within RECHECK_SECONDS."""
    if not keys:
        return
    now = time.time()
    with _pool_lock:
        shared = {**_load_closed(), **{k: now for k in keys}}
        shared = {k: t for k, t in shared.items() if now - t < CLOSED_KEEP}
        set_meta("closed", json.dumps(shared, separators=(",", ":")))
        _closed.update(shared)
        _drop(set(keys))
    with _lock_get:
        for k in keys:
            _by_key.pop(k, None)
    log(f"Closed on their boards: {', '.join(sorted(keys))}")


def check_open(jobs: list[Job], budget: float = 4.0, workers: int = 16) -> set[str]:
    """Ask the boards whether these jobs are still open, all at once and for at most `budget` seconds. Returns the
    keys of the ones that have closed (already known or found now) and hides those everywhere. A job its board can't
    vouch for either way counts as open; each job is asked at most once every OPEN_RECHECK seconds per process."""
    from concurrent.futures import ThreadPoolExecutor, TimeoutError as Late, as_completed
    now = time.time()
    gone = {j.key for j in jobs if j.key in _closed}
    todo = list({j.key: j for j in jobs if j.key not in gone and now - _open_at.get(j.key, 0) > OPEN_RECHECK}.values())
    if not todo:
        return gone
    found = set()
    ex = ThreadPoolExecutor(max_workers=min(workers, len(todo)))
    asks = {ex.submit(sources.still_open, j): j for j in todo}
    try:
        for f in as_completed(asks, timeout=budget):
            j = asks[f]
            if f.result() is False:
                found.add(j.key)
            else:
                _open_at[j.key] = now
    except Late:  # the slow ones are asked again next time
        pass
    finally:
        ex.shutdown(wait=False, cancel_futures=True)
    if len(_open_at) > 20000:
        _open_at.clear()
    mark_closed(found)
    return gone | found


def _pool_rows(version: str):
    """The pool's rows: the compressed copy the last refresh saved (about 0.4 MB) when it's that refresh's, else the
    table without the postings' text (about 3 MB)."""
    if _REREAD:
        return conn().execute("SELECT * FROM jobs")
    try:
        snap = json.loads(gzip.decompress(base64.b64decode(get_meta("pool_snapshot", "") or "")))
        if version and snap["v"] == version:
            return [dict(zip(snap["cols"], r)) for r in snap["rows"]]
    except (ValueError, OSError, KeyError, TypeError):  # none saved yet, or one that can't be read
        pass
    return conn().execute(_SLIM)


def _save_snapshot(version: str) -> None:
    rows = conn().execute(_SLIM).fetchall()
    cols = list(rows[0].keys()) if rows else []
    data = json.dumps({"v": version, "cols": cols, "rows": [[r[c] for c in cols] for r in rows]}, separators=(",", ":"))
    set_meta("pool_snapshot", base64.b64encode(gzip.compress(data.encode(), 6)).decode())


def describe(j: Job) -> str:
    """A pool job's full text. The pool is loaded without it; it's read the first time it's needed and kept."""
    if not j.description and j.extra.get("dlen"):
        row = conn().execute("SELECT description FROM jobs WHERE key=?", (j.key,)).fetchone()
        j.description = (row["description"] if row else "") or ""
    return j.description or ""


def left_out() -> dict:
    """What the last refresh read on company boards and kept out: postings older than MAX_AGE_DAYS, test listings."""
    try:
        return json.loads(get_meta("left_out", "") or "{}")
    except ValueError:
        return {}


def pool_all() -> list[Job]:
    """Every live tech job at every level: what the search flow and the Companies page read."""
    pool()
    return _pool_all


_by_key: dict[str, tuple[float, Job | None]] = {}  # jobs outside the pool (live-search finds), read from the DB
_lock_get = threading.Lock()


def peek(key: str) -> Job | None:
    """A pool job as it is in memory, without reading its full text (get() does, one query each)."""
    pool()
    return _index.get(key)


def get(key: str) -> Job | None:
    pool()
    if key in _closed:
        return None
    if key in _index:
        describe(_index[key])
        return _index[key]
    now = time.time()
    with _lock_get:
        hit = _by_key.get(key)
        if hit and now - hit[0] < 300:
            return hit[1]
    row = conn().execute("SELECT * FROM jobs WHERE key=?", (key,)).fetchone()
    j = _row_to_job(row) if row else None
    with _lock_get:
        if len(_by_key) > 2000:
            _by_key.clear()
        _by_key[key] = (now, j)
    return j


def last_refresh() -> float:
    return float(get_meta("last_refresh", "0"))
