"""Storage shared by the CLI and the web app.

SQLite by default (local dev). Set MONGODB_URI to use MongoDB (production: a free Atlas cluster), or DATABASE_URL for
Postgres. Callers write SQLite-flavoured SQL either way: Postgres gets it translated on the fly, MongoDB runs it through
sqlmongo.py. MONGODB_URI wins when both are set.
"""
import functools
import hashlib
import os
import re
import sqlite3
import threading
import time
from pathlib import Path

DB_PATH = Path(os.environ.get("DB_PATH", Path(__file__).parent / "data" / "app.db"))
DATABASE_URL = os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL", "")
MONGODB_URI = os.environ.get("MONGODB_URI", "").strip()
MONGO = MONGODB_URI.startswith(("mongodb://", "mongodb+srv://"))
PG = not MONGO and DATABASE_URL.startswith(("postgres://", "postgresql://"))
_local = threading.local()


class DatabaseDown(RuntimeError):
    """The database can't be reached: an outage, or the host refusing connections (as Neon did over its free quota)."""


_down_until = 0.0  # after a failed connect, fail fast for a while instead of every request waiting out the timeout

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
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, kind TEXT, visitor TEXT, user_id INTEGER,
    path TEXT, ref TEXT, utm TEXT, amount INTEGER
);
CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
CREATE TABLE IF NOT EXISTS tokens (token TEXT PRIMARY KEY, user_id INTEGER, kind TEXT, expires REAL);
CREATE TABLE IF NOT EXISTS tracker (
    user_id INTEGER, job_key TEXT, status TEXT, title TEXT, company TEXT, url TEXT, note TEXT, updated REAL,
    PRIMARY KEY (user_id, job_key)
);
CREATE TABLE IF NOT EXISTS coupons (
    code TEXT PRIMARY KEY, pct INTEGER, max_uses INTEGER, expires REAL, plans TEXT, note TEXT, created REAL
);
CREATE TABLE IF NOT EXISTS drives (
    id INTEGER PRIMARY KEY AUTOINCREMENT, company TEXT, role TEXT, batches TEXT, location TEXT, ctc TEXT,
    deadline TEXT, url TEXT, notes TEXT, created REAL
);
CREATE TABLE IF NOT EXISTS guests (
    token TEXT PRIMARY KEY, created REAL, updated REAL, filename TEXT, text TEXT, skills TEXT, parsed TEXT, prefs TEXT
);
CREATE TABLE IF NOT EXISTS searches (key TEXT PRIMARY KEY, prefs TEXT, created REAL, sources TEXT, jobs TEXT);
CREATE TABLE IF NOT EXISTS ai_resumes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, job_key TEXT, title TEXT, company TEXT, created REAL,
    updated REAL, stage INTEGER, status TEXT, data TEXT, score_before INTEGER, score_after INTEGER, extra TEXT
);
CREATE INDEX IF NOT EXISTS ai_resumes_user ON ai_resumes(user_id, created);
CREATE TABLE IF NOT EXISTS ai_spend (k TEXT PRIMARY KEY, usd REAL, calls INTEGER, updated REAL);
CREATE TABLE IF NOT EXISTS rate_limits (k TEXT PRIMARY KEY, n INTEGER, until REAL);
"""

# Columns added after launch: (table, column, type). Applied on startup if missing.
MIGRATIONS = [
    ("users", "grad_year", "INTEGER"),
    ("users", "verified", "INTEGER DEFAULT 0"),
    ("users", "alerts", "INTEGER DEFAULT 1"),
    ("users", "last_alert", "REAL DEFAULT 0"),
    ("users", "prefs", "TEXT"),
    ("users", "google_sub", "TEXT"),     # Google account id for "Continue with Google"
    ("users", "ref_code", "TEXT"),       # their invite code (/r/<code>), made the first time they open the invite panel
    ("users", "referred_by", "INTEGER"), # the user whose invite link they signed up through
    ("users", "ref_paid", "INTEGER DEFAULT 0"),  # invited friends who bought a plan and earned them days
    ("users", "ai_credits", "INTEGER"),  # AI resumes left in their pass (aimeter.py); NULL: never had one since passes had a number
    ("payments", "notes", "TEXT"),          # Resume Fix intake (target role) or why Pro was gifted
    ("payments", "delivered", "REAL DEFAULT 0"),
    ("payments", "coupon", "TEXT"),
    ("payments", "kit", "TEXT"),            # Resume Fix delivery kit (JSON, see fulfil.py)
    ("payments", "gateway", "TEXT"),
    ("payments", "paid_at", "REAL"),        # when it was confirmed (verify, webhook, UPI approval, coupon)
    ("payments", "valid_until", "REAL"),    # the buyer's Pro end date right after this payment, for receipts        # Razorpay key id the order was made with, or upi/demo/free
    ("payments", "provisional", "REAL DEFAULT 0"),  # Pro seconds started on a UPI claim before an admin confirmed it
    ("resumes", "parsed", "TEXT"),          # the uploaded resume read into sections + what we understood (resumeai.py)
    ("jobs", "extra", "TEXT"),              # live-search facts from the source: work type, salary, experience range
]

# Postgres REAL is 4-byte, too coarse for unix timestamps.
PG_SCHEMA = (SCHEMA.replace("INTEGER PRIMARY KEY AUTOINCREMENT", "INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY")
             .replace(" REAL", " DOUBLE PRECISION"))


def conn():
    """One connection per thread. SQLite runs in WAL so the scraper can write while users read."""
    c = getattr(_local, "conn", None)
    if c is None:
        c = _mongo() if MONGO else _PgConn() if PG else _sqlite()
        _local.conn = c
    return c


# ----------------------------------------------------------------------------- MongoDB
_mongo_client = None
_mongo_lock = threading.Lock()


def _mongo(client=None, dbname: str | None = None):
    """A connection over MongoDB. One client per process (it pools its own sockets); a connection per thread so a
    transaction (BEGIN IMMEDIATE) belongs to the request that started it."""
    global _mongo_client, _down_until
    import sqlmongo
    if client is None:
        if time.time() < _down_until:
            raise DatabaseDown("the database refused a connection a moment ago")
        with _mongo_lock:
            if _mongo_client is None:
                from pymongo import MongoClient
                _mongo_client = MongoClient(MONGODB_URI, serverSelectionTimeoutMS=8000, connectTimeoutMS=8000,
                                            maxPoolSize=10, retryWrites=True, appname="bestfit")
        client = _mongo_client
    from pymongo.errors import PyMongoError
    tables, indexes = _mongo_schema()
    name = dbname or os.environ.get("MONGODB_DB") or _db_name(MONGODB_URI) or "bestfit"
    try:
        return sqlmongo.MongoConn(client, name, tables, indexes, down_error=DatabaseDown)
    except PyMongoError as e:
        _down_until = time.time() + 30
        raise DatabaseDown(str(e).splitlines()[0][:300]) from e


@functools.lru_cache(maxsize=1)
def _mongo_schema():
    """The tables and indexes, read from SCHEMA once per process (every thread's connection shares them)."""
    import sqlmongo
    return sqlmongo.parse_schema(SCHEMA, MIGRATIONS)


def _db_name(uri: str) -> str:
    m = re.match(r"mongodb(?:\+srv)?://[^/]+/([^?]+)", uri)
    return m.group(1) if m else ""


def use_mongo(client, dbname: str = "bestfit_test"):
    """Tests: every thread's connection over this MongoDB client (mongomock, or a real one) instead of SQLite."""
    global MONGO, PG, _mongo_client, _local
    MONGO, PG, _mongo_client = True, False, client
    os.environ["MONGODB_DB"] = dbname
    _local = threading.local()  # every thread's: a reused worker thread would keep the old database
    return conn()


def _sqlite() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(DB_PATH, timeout=30, isolation_level=None)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("PRAGMA synchronous=NORMAL")
    # Postgres has md5(); the refresh compares saved descriptions by it instead of downloading them
    c.create_function("md5", 1, lambda t: None if t is None else hashlib.md5(t.encode()).hexdigest(), deterministic=True)
    c.executescript(SCHEMA)
    for table, col, typ in MIGRATIONS:
        if col not in {r["name"] for r in c.execute(f"PRAGMA table_info({table})")}:
            c.execute(f"ALTER TABLE {table} ADD COLUMN {col} {typ}")
    return c


def ist_day(col: str) -> str:
    """SQL expression for the IST calendar date (YYYY-MM-DD) of a unix-timestamp column."""
    if MONGO:
        return f"ist_day({col})"  # sqlmongo works it out
    if PG:
        return f"to_char(to_timestamp({col}) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')"
    return f"date({col},'unixepoch','+5 hours','+30 minutes')"


# ----------------------------------------------------------------------------- Postgres
class _Row(dict):
    """Like sqlite3.Row: row["col"], row[0] and dict(row) all work."""

    def __getitem__(self, k):
        return list(self.values())[k] if isinstance(k, int) else dict.__getitem__(self, k)


def _row_factory(cur):
    names = [d.name for d in cur.description or ()]
    return lambda values: _Row(zip(names, values))


@functools.lru_cache(maxsize=512)
def _pg_sql(sql: str) -> str:
    sql = sql.replace("%", "%%").replace("?", "%s")
    sql = re.sub(r"^\s*BEGIN IMMEDIATE", "BEGIN", sql)
    if re.match(r"\s*INSERT OR IGNORE", sql):
        sql = re.sub(r"INSERT OR IGNORE", "INSERT", sql, count=1) + " ON CONFLICT DO NOTHING"
    return sql


_schema_ready = False


class _PgConn:
    """Minimal sqlite3.Connection look-alike over psycopg, reconnecting after serverless idle drops."""

    def __init__(self):
        self._c = None
        self._in_tx = False
        self._connect()

    def _connect(self):
        global _schema_ready, _down_until
        import psycopg
        if time.time() < _down_until:
            raise DatabaseDown("the database refused a connection a moment ago")
        # prepare_threshold=None: a pgbouncer-style pooler (transaction mode) can't share prepared statements.
        try:
            self._c = psycopg.connect(DATABASE_URL, autocommit=True, prepare_threshold=None,
                                      row_factory=_row_factory, connect_timeout=10)
        except psycopg.OperationalError as e:
            _down_until = time.time() + 30
            raise DatabaseDown(str(e).strip().splitlines()[-1][:300]) from e
        if not _schema_ready:
            # Another cold start may be creating the same objects at the same moment; that's fine.
            race = (psycopg.errors.UniqueViolation, psycopg.errors.DuplicateColumn, psycopg.errors.DuplicateTable)
            try:
                self._c.execute(PG_SCHEMA)
            except race:
                pass
            for table, col, typ in MIGRATIONS:
                try:
                    self._c.execute(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS {col} {typ.replace('REAL', 'DOUBLE PRECISION')}")
                except race:
                    pass
            _schema_ready = True

    def _run(self, fn):
        import psycopg
        if self._c.closed or self._c.broken:
            if self._in_tx:
                raise psycopg.OperationalError("connection lost mid-transaction")
            self._connect()
        try:
            return fn()
        except psycopg.OperationalError:
            if self._in_tx or not self._c.broken:
                raise
            self._connect()
            return fn()

    def execute(self, sql: str, args=()):
        word = sql.strip().split(None, 1)[0].upper() if sql.strip() else ""
        cur = self._run(lambda: self._c.execute(_pg_sql(sql), tuple(args)))  # always params, so "%%" unescapes
        if word == "BEGIN":
            self._in_tx = True
        elif word in ("COMMIT", "ROLLBACK"):
            self._in_tx = False
        return cur

    def executemany(self, sql: str, rows):
        rows = list(rows)

        def go():
            cur = self._c.cursor()
            cur.executemany(_pg_sql(sql), rows)
            return cur
        return self._run(go)


# ----------------------------------------------------------------------------- helpers
def get_meta(k: str, default: str | None = None) -> str | None:
    row = conn().execute("SELECT v FROM meta WHERE k=?", (k,)).fetchone()
    return row["v"] if row else default


def set_meta(k: str, v: str) -> None:
    conn().execute("INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", (k, v))


def track(kind: str, *, visitor: str = "", user_id: int | None = None, path: str = "", ref: str = "",
          utm: str = "", amount: int | None = None) -> None:
    """First-party analytics event (pageview, signup, resume_upload, checkout_start, purchase...). Never breaks the
    request it counts: with the database down, the event is dropped."""
    try:
        conn().execute("INSERT INTO events(ts, kind, visitor, user_id, path, ref, utm, amount) VALUES(?,?,?,?,?,?,?,?)",
                       (time.time(), kind, visitor[:64], user_id, path[:200], ref[:200], utm[:120], amount))
    except DatabaseDown:
        pass
