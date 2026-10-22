"""SQLite storage shared by the CLI and the web app."""
import os
import sqlite3
import threading
from pathlib import Path

DB_PATH = Path(os.environ.get("DB_PATH", Path(__file__).parent / "data" / "app.db"))
_local = threading.local()

SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs (
    key TEXT PRIMARY KEY, source TEXT, id TEXT, title TEXT, company TEXT, location TEXT,
    url TEXT, description TEXT, posted TEXT, seniority TEXT, skills TEXT, min_years INTEGER,
    first_seen REAL, last_seen REAL
);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, name TEXT,
    pw_hash TEXT NOT NULL, created REAL, pro_until REAL DEFAULT 0, yoe REAL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER, expires REAL);
CREATE TABLE IF NOT EXISTS resumes (
    user_id INTEGER PRIMARY KEY, filename TEXT, text TEXT, skills TEXT, builder TEXT, updated REAL
);
CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, order_id TEXT UNIQUE, payment_id TEXT,
    plan TEXT, amount INTEGER, status TEXT, created REAL
);
CREATE TABLE IF NOT EXISTS seen (user_id INTEGER, job_key TEXT, PRIMARY KEY (user_id, job_key));
"""


def conn() -> sqlite3.Connection:
    """One connection per thread; WAL so the scraper can write while users read."""
    c = getattr(_local, "conn", None)
    if c is None:
        DB_PATH.parent.mkdir(parents=True, exist_ok=True)
        c = sqlite3.connect(DB_PATH, timeout=30, isolation_level=None)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA journal_mode=WAL")
        c.execute("PRAGMA synchronous=NORMAL")
        c.executescript(SCHEMA)
        _local.conn = c
    return c


def get_meta(k: str, default: str | None = None) -> str | None:
    row = conn().execute("SELECT v FROM meta WHERE k=?", (k,)).fetchone()
    return row["v"] if row else default


def set_meta(k: str, v: str) -> None:
    conn().execute("INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", (k, v))
