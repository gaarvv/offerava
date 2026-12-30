"""The app's SQL, run against MongoDB.

Every query in the app is written once, in SQLite-flavoured SQL (db.py runs it on SQLite locally and used to translate
it for Postgres). With MONGODB_URI set, db.conn() hands out a MongoConn instead, and this module runs the same
statements on a MongoDB database: one collection per table, one document per row, the column names as field names.

How each statement runs:
  SELECT   the WHERE conditions MongoDB can answer become the find() filter (so indexes work and only matching rows
           travel); joins, grouping, the rest of WHERE, ORDER BY and LIMIT are worked out here, in SQL's terms
           (NULLs, three-valued logic, integer division). A plain one-table query sorts and limits in MongoDB too.
  UPDATE   one update_many() with an aggregation-pipeline $set, so "pro_until = CASE ... END + ?" is worked out on the
           server, atomically per row, from the row's old values as SQL does. With RETURNING, row by row
           (find_one_and_update), each still atomic.
  INSERT   insert_one(); ON CONFLICT ... DO UPDATE is one atomic upsert whose pipeline tells a new row from an old
           one; OR IGNORE / DO NOTHING and OR REPLACE are upserts too. executemany() sends one bulk_write.
  DELETE   delete_many(), or find_one_and_delete() per row with RETURNING.
  BEGIN IMMEDIATE / COMMIT / ROLLBACK   a MongoDB transaction (the app's "all or nothing" blocks: payments). A plain
           BEGIN (the job refresh's batching) runs without one: a transaction can't hold 8,000 job upserts.

Uniqueness (PRIMARY KEY, UNIQUE) is kept by unique indexes, AUTOINCREMENT by a counter per table. Unknown SQL raises
NotImplementedError naming the statement: the tests run every screen of the app through this module.
"""
from __future__ import annotations

import functools
import hashlib
import re
import threading
import time
from datetime import datetime, timedelta, timezone

import sqlglot
from sqlglot import exp

_IST = timezone(timedelta(hours=5, minutes=30))
BULK_BYTES = 4_000_000  # one bulk upsert's size; Atlas's free tier dropped a 1,000-job batch
BULK_OPS = 200
_sleep = time.sleep  # tests replace it


class IntegrityError(Exception):
    """A row that would break a PRIMARY KEY or UNIQUE rule (sqlite3.IntegrityError's role)."""


class _Untranslatable(Exception):
    pass


class Row(dict):
    """Like sqlite3.Row: row["col"], row[0] and dict(row) all work."""

    def __getitem__(self, k):
        return list(self.values())[k] if isinstance(k, int) else dict.__getitem__(self, k)

    def __iter__(self):  # tuple(row) gives the values, as sqlite3.Row does
        return iter(list(self.values()))

    def keys(self):
        return list(dict.keys(self))


class Cursor:
    def __init__(self, rows=(), rowcount=-1, lastrowid=None):
        self._rows = list(rows)
        self.rowcount = rowcount
        self.lastrowid = lastrowid
        self.description = tuple((k, None, None, None, None, None, None) for k in (self._rows[0].keys() if self._rows else ()))

    def fetchone(self):
        return self._rows.pop(0) if self._rows else None

    def fetchall(self):
        out, self._rows = self._rows, []
        return out

    def __iter__(self):
        while self._rows:
            yield self._rows.pop(0)


# ----------------------------------------------------------------------------- schema
class Table:
    def __init__(self, name):
        self.name, self.cols, self.defaults, self.pk, self.unique, self.autoinc = name, [], {}, [], [], None


def _literal(s: str):
    s = s.strip()
    if s.startswith("'"):
        return s[1:-1].replace("''", "'")
    try:
        return int(s)
    except ValueError:
        try:
            return float(s)
        except ValueError:
            return None if s.upper() == "NULL" else s


def parse_schema(schema_sql: str, migrations) -> tuple[dict[str, Table], list[tuple[str, list[str]]]]:
    """The tables, columns, defaults, keys and indexes in db.SCHEMA and db.MIGRATIONS."""
    tables, indexes = {}, []
    for name, body in re.findall(r"CREATE TABLE IF NOT EXISTS (\w+) \((.*?)\);", schema_sql, re.S):
        t = tables[name] = Table(name)
        for part in re.split(r",\s*(?![^()]*\))", body.strip()):
            part = " ".join(part.split())
            if not part:
                continue
            m = re.match(r"PRIMARY KEY \(([^)]*)\)", part)
            if m:
                t.pk = [c.strip() for c in m.group(1).split(",")]
                continue
            col, rest = part.split(" ", 1) if " " in part else (part, "")
            t.cols.append(col)
            up = rest.upper()
            if "PRIMARY KEY" in up:
                t.pk = [col]
            if "AUTOINCREMENT" in up:
                t.autoinc = col
            if re.search(r"\bUNIQUE\b", up):
                t.unique.append([col])
            d = re.search(r"DEFAULT\s+('(?:[^']|'')*'|[^\s,]+)", rest, re.I)
            if d:
                t.defaults[col] = _literal(d.group(1))
    for name, table, cols in re.findall(r"CREATE INDEX IF NOT EXISTS (\w+) ON (\w+)\(([^)]*)\);", schema_sql):
        indexes.append((table, [c.strip() for c in cols.split(",")]))
    for table, col, typ in migrations:
        t = tables[table]
        if col not in t.cols:
            t.cols.append(col)
        d = re.search(r"DEFAULT\s+('(?:[^']|'')*'|\S+)", typ, re.I)
        if d:
            t.defaults[col] = _literal(d.group(1))
    return tables, indexes


# Indexes for the app's hot lookups, beyond each table's keys.
EXTRA_INDEXES = [("sessions", ["user_id"]), ("tokens", ["user_id"]), ("payments", ["user_id"]), ("payments", ["payment_id"]),
                 ("events", ["kind", "ts"]), ("users", ["google_sub"]), ("users", ["ref_code"]), ("users", ["created"]),
                 ("jobs", ["last_seen"]), ("tracker", ["user_id", "updated"])]


# ----------------------------------------------------------------------------- parsing
def _numbered(sql: str) -> str:
    """'?' placeholders (outside string literals) as :p0, :p1 … so each is bound by its place in the text."""
    out, n, quote = [], 0, False
    for ch in sql:
        if ch == "'":
            quote = not quote
        if ch == "?" and not quote:
            out.append(f":p{n}")
            n += 1
        else:
            out.append(ch)
    return "".join(out)


@functools.lru_cache(maxsize=1024)
def _parse(sql: str):
    return sqlglot.parse_one(_numbered(sql), read="sqlite")


def _from(sel: exp.Select):
    return sel.args.get("from_") or sel.args.get("from")


# ----------------------------------------------------------------------------- SQL values in Python
def _num(v):
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, (int, float)):
        return v
    if isinstance(v, str):
        try:
            return int(v)
        except ValueError:
            try:
                return float(v)
            except ValueError:
                return 0
    return 0


def _truthy(v) -> bool:
    return v is not None and _num(v) != 0


_RANK = {type(None): 0, bool: 1, int: 1, float: 1, str: 2, bytes: 3}


def _cmp(a, b) -> int:
    """SQLite's order between two non-NULL values: numbers before text before blobs."""
    ra, rb = _RANK.get(type(a), 2), _RANK.get(type(b), 2)
    if ra != rb:
        return -1 if ra < rb else 1
    return (a > b) - (a < b)


def _like(pattern: str) -> str:
    rx = "".join(".*" if c == "%" else "." if c == "_" else re.escape(c) for c in pattern)
    return f"^{rx}$"


def _sql_text(v) -> str:
    return v if isinstance(v, str) else repr(v) if isinstance(v, float) else str(v)


def ist_day(ts) -> str | None:
    return None if ts is None else datetime.fromtimestamp(float(ts), _IST).strftime("%Y-%m-%d")


_AGGS = (exp.Count, exp.Sum, exp.Min, exp.Max, exp.Avg)


def _is_agg(e) -> bool:
    return isinstance(e, _AGGS) and not isinstance(e, exp.Greatest)


def _has_agg(e) -> bool:
    if e is None:
        return False
    for n in e.walk():
        if _is_agg(n):
            return True
        if isinstance(n, (exp.Subquery, exp.Exists)) and n is not e:
            continue
    return False


class Env:
    """Where a column's value comes from while an expression is worked out: the current row (one dict per table
    alias), the statement's parameters, the group of rows under an aggregate, and the outer row of a subquery."""

    def __init__(self, conn, args, row=None, scope=None, group=None, outer=None, aliases=None):
        self.conn, self.args, self.row, self.scope = conn, args, row or {}, scope or {}
        self.group, self.outer, self.aliases = group, outer, aliases or {}

    def column(self, c: exp.Column):
        name, tab = c.name, c.table
        if not tab and name in self.aliases:  # ORDER BY n: the output column called n
            return self.aliases[name]
        if tab:
            if tab in self.row:
                return (self.row[tab] or {}).get(name)
            if self.outer:
                return self.outer.column(c)
            raise KeyError(f"no table {tab!r} for {c.sql()}")
        for alias, cols in self.scope.items():
            if name in cols:
                return (self.row.get(alias) or {}).get(name)
        if self.outer:
            return self.outer.column(c)
        if len(self.row) == 1:
            return next(iter(self.row.values()), {}).get(name)
        raise KeyError(f"no column {name!r}")

    def knows(self, c: exp.Column) -> bool:
        """Whether this level (not an outer one) has the column."""
        if c.table:
            return c.table in self.row or c.table in self.scope
        return any(c.name in cols for cols in self.scope.values())


def ev(e, env: Env):
    """Work out an SQL expression for one row, with SQL's NULL rules."""
    t = type(e)
    if t is exp.Column:
        return env.column(e)
    if t is exp.Placeholder:
        return env.args[int(e.name[1:])]
    if t is exp.Literal:
        if e.is_string:
            return e.this
        s = e.this
        return float(s) if any(ch in s for ch in ".eE") else int(s)
    if t is exp.Null:
        return None
    if t is exp.Boolean:
        return 1 if e.this else 0
    if t in (exp.Paren, exp.Alias):
        return ev(e.this, env)
    if t is exp.Neg:
        v = ev(e.this, env)
        return None if v is None else -_num(v)
    if t in (exp.EQ, exp.NEQ, exp.GT, exp.GTE, exp.LT, exp.LTE):
        a, b = ev(e.this, env), ev(e.expression, env)
        if a is None or b is None:
            return None
        c = _cmp(a, b)
        return int({exp.EQ: c == 0, exp.NEQ: c != 0, exp.GT: c > 0, exp.GTE: c >= 0, exp.LT: c < 0, exp.LTE: c <= 0}[t])
    if t is exp.And:
        a = ev(e.this, env)
        if a is not None and not _truthy(a):
            return 0
        b = ev(e.expression, env)
        if b is not None and not _truthy(b):
            return 0
        return None if a is None or b is None else 1
    if t is exp.Or:
        a = ev(e.this, env)
        if a is not None and _truthy(a):
            return 1
        b = ev(e.expression, env)
        if b is not None and _truthy(b):
            return 1
        return None if a is None or b is None else 0
    if t is exp.Not:
        v = ev(e.this, env)
        return None if v is None else int(not _truthy(v))
    if t is exp.Is:
        v = ev(e.this, env)
        if isinstance(e.expression, exp.Null):
            return int(v is None)
        w = ev(e.expression, env)
        return int(v == w)
    if t is exp.In:
        if e.args.get("query") is not None:
            raise NotImplementedError("IN (SELECT …)")
        v = ev(e.this, env)
        if v is None:
            return None
        vals = [ev(x, env) for x in e.expressions]
        if any(x is not None and _cmp(v, x) == 0 for x in vals):
            return 1
        return None if None in vals else 0
    if t is exp.Between:
        v, lo, hi = ev(e.this, env), ev(e.args["low"], env), ev(e.args["high"], env)
        if v is None or lo is None or hi is None:
            return None
        return int(_cmp(v, lo) >= 0 and _cmp(v, hi) <= 0)
    if t is exp.Like:
        v, p = ev(e.this, env), ev(e.expression, env)
        if v is None or p is None:
            return None
        return int(re.match(_like(str(p)), _sql_text(v), re.S) is not None)
    if t in (exp.Add, exp.Sub, exp.Mul, exp.Div, exp.Mod):
        a, b = ev(e.this, env), ev(e.expression, env)
        if a is None or b is None:
            return None
        a, b = _num(a), _num(b)
        if t is exp.Add:
            return a + b
        if t is exp.Sub:
            return a - b
        if t is exp.Mul:
            return a * b
        if b == 0:
            return None
        if t is exp.Mod:
            return int(a) % int(b) if isinstance(a, int) and isinstance(b, int) else a % b
        return int(a / b) if isinstance(a, int) and isinstance(b, int) else a / b
    if t is exp.DPipe:
        a, b = ev(e.this, env), ev(e.expression, env)
        return None if a is None or b is None else _sql_text(a) + _sql_text(b)
    if t is exp.Case:
        base = e.this
        bv = ev(base, env) if base is not None else None
        for i in e.args.get("ifs") or []:
            if base is not None:
                w = ev(i.this, env)
                hit = bv is not None and w is not None and _cmp(bv, w) == 0
            else:
                hit = _truthy(ev(i.this, env))
            if hit:
                return ev(i.args["true"], env)
        d = e.args.get("default")
        return ev(d, env) if d is not None else None
    if t is exp.If:
        return ev(e.args["true"], env) if _truthy(ev(e.this, env)) else (ev(e.args["false"], env) if e.args.get("false") is not None else None)
    if t is exp.Coalesce:
        for x in [e.this, *(e.expressions or [])]:
            v = ev(x, env)
            if v is not None:
                return v
        return None
    if t in (exp.Greatest, exp.Least):
        vals = [ev(x, env) for x in [e.this, *(e.expressions or [])]]
        if any(v is None for v in vals):
            return None
        pick = max if t is exp.Greatest else min
        return pick(vals, key=functools.cmp_to_key(_cmp))
    if t is exp.Length:
        v = ev(e.this, env)
        return None if v is None else len(_sql_text(v))
    if t is exp.Lower:
        v = ev(e.this, env)
        return None if v is None else _sql_text(v).lower()
    if t is exp.Upper:
        v = ev(e.this, env)
        return None if v is None else _sql_text(v).upper()
    if t is exp.MD5:
        v = ev(e.this, env)
        return None if v is None else hashlib.md5(_sql_text(v).encode()).hexdigest()
    if t is exp.Abs:
        v = ev(e.this, env)
        return None if v is None else abs(_num(v))
    if t is exp.Cast:
        v = ev(e.this, env)
        if v is None:
            return None
        to = e.args["to"].sql().upper()
        if "INT" in to:
            return int(_num(v))
        if any(k in to for k in ("REAL", "FLOAT", "DOUBLE", "NUMERIC")):
            return float(_num(v))
        return _sql_text(v)
    if t is exp.Exists:
        return int(bool(env.conn._select(e.this, env.args, outer=env)))
    if t is exp.Subquery:
        rows = env.conn._select(e.this, env.args, outer=env)
        return rows[0][0] if rows else None
    if _is_agg(e):
        return _aggregate(e, env)
    if t is exp.Anonymous:
        f = e.name.lower()
        vals = [ev(x, env) for x in e.expressions]
        if f == "md5":
            return None if vals[0] is None else hashlib.md5(_sql_text(vals[0]).encode()).hexdigest()
        if f == "ist_day":
            return ist_day(vals[0])
        if f == "ifnull":
            return vals[0] if vals[0] is not None else vals[1]
        raise NotImplementedError(f"SQL function {e.name}()")
    raise NotImplementedError(f"SQL expression {type(e).__name__}: {e.sql()}")


def _aggregate(e, env: Env):
    if env.group is None:
        raise NotImplementedError(f"{e.sql()} outside a grouped query")
    arg = e.this
    if isinstance(e, exp.Count) and (arg is None or isinstance(arg, exp.Star)):
        return len(env.group)
    distinct = isinstance(arg, exp.Distinct)
    inner = arg.expressions[0] if distinct else arg
    vals = [ev(inner, Env(env.conn, env.args, r, env.scope, outer=env.outer)) for r in env.group]
    vals = [v for v in vals if v is not None]
    if distinct:
        vals = list(dict.fromkeys(vals))
    if isinstance(e, exp.Count):
        return len(vals)
    if not vals:
        return None
    if isinstance(e, exp.Sum):
        return sum(_num(v) for v in vals)
    if isinstance(e, exp.Avg):
        return sum(_num(v) for v in vals) / len(vals)
    pick = min if isinstance(e, exp.Min) else max
    return pick(vals, key=functools.cmp_to_key(_cmp))


# ----------------------------------------------------------------------------- SQL to MongoDB
_OPS = {exp.EQ: "$eq", exp.NEQ: "$ne", exp.GT: "$gt", exp.GTE: "$gte", exp.LT: "$lt", exp.LTE: "$lte"}
_FLIP = {exp.EQ: exp.EQ, exp.NEQ: exp.NEQ, exp.GT: exp.LT, exp.GTE: exp.LTE, exp.LT: exp.GT, exp.LTE: exp.GTE}


def _conjuncts(e):
    if e is None:
        return []
    if isinstance(e, exp.Paren):
        return _conjuncts(e.this)
    if isinstance(e, exp.And):
        return _conjuncts(e.this) + _conjuncts(e.expression)
    return [e]


class Translator:
    """SQL conditions and values as MongoDB query filters and aggregation expressions, for one table (alias)."""

    def __init__(self, conn, args, alias: str, table: Table, outer: Env | None = None, excluded: dict | None = None):
        self.conn, self.args, self.alias, self.table, self.outer, self.excluded = conn, args, alias, table, outer, excluded

    def _mine(self, c: exp.Column) -> bool:
        return (c.table in ("", self.alias, self.table.name)) and c.name in self.table.cols and c.table != "excluded"

    def _const(self, e):
        """The expression's value if it needs no column of this table (parameters, literals, outer columns)."""
        for c in e.find_all(exp.Column):
            if c.table == "excluded" and self.excluded is not None:
                continue
            if self._mine(c) or self.outer is None:
                raise _Untranslatable
        if any(_is_agg(n) or isinstance(n, (exp.Exists, exp.Subquery)) for n in e.walk()):
            raise _Untranslatable
        env = Env(self.conn, self.args, {"excluded": self.excluded} if self.excluded is not None else {}, outer=self.outer)
        return ev(e, env)

    # -- query filters (use indexes)
    def query(self, e) -> dict:
        t = type(e)
        if t is exp.Paren:
            return self.query(e.this)
        if t is exp.And:
            return {"$and": [self.query(e.this), self.query(e.expression)]}
        if t is exp.Or:
            return {"$or": [self.query(e.this), self.query(e.expression)]}
        if t in _OPS:
            a, b, op = e.this, e.expression, t
            if not (isinstance(a, exp.Column) and self._mine(a)):
                a, b, op = b, a, _FLIP[t]
            if isinstance(a, exp.Column) and self._mine(a):
                try:
                    v = self._const(b)
                except _Untranslatable:
                    return {"$expr": self.agg(e)}
                if v is None:
                    return {"_id": {"$exists": False}}  # col = NULL is never true
                if op is exp.EQ:
                    return {a.name: v}
                if op is exp.NEQ:
                    return {a.name: {"$nin": [v, None]}}
                return {a.name: {_OPS[op]: v}}
            return {"$expr": self.agg(e)}
        if t is exp.In and isinstance(e.this, exp.Column) and self._mine(e.this) and e.args.get("query") is None:
            vals = [self._const(x) for x in e.expressions]
            return {e.this.name: {"$in": [v for v in vals if v is not None]}}
        if t is exp.Not and isinstance(e.this, exp.In) and isinstance(e.this.this, exp.Column) and self._mine(e.this.this):
            vals = [self._const(x) for x in e.this.expressions]
            if None in vals:
                return {"_id": {"$exists": False}}
            return {e.this.this.name: {"$nin": vals + [None]}}
        if t is exp.Is and isinstance(e.this, exp.Column) and self._mine(e.this) and isinstance(e.expression, exp.Null):
            return {e.this.name: None}
        if t is exp.Not and isinstance(e.this, exp.Is) and isinstance(e.this.this, exp.Column) and self._mine(e.this.this) \
                and isinstance(e.this.expression, exp.Null):
            return {e.this.this.name: {"$ne": None}}
        if t is exp.Like and isinstance(e.this, exp.Column) and self._mine(e.this):
            p = self._const(e.expression)
            return {"_id": {"$exists": False}} if p is None else {e.this.name: {"$regex": _like(str(p)), "$options": "s"}}
        if t is exp.Between and isinstance(e.this, exp.Column) and self._mine(e.this):
            lo, hi = self._const(e.args["low"]), self._const(e.args["high"])
            if lo is None or hi is None:
                return {"_id": {"$exists": False}}
            return {e.this.name: {"$gte": lo, "$lte": hi}}
        return {"$expr": self.agg(e)}

    # -- aggregation expressions (worked out on the server)
    def agg(self, e):
        t = type(e)
        if t is exp.Column:
            if e.table == "excluded" and self.excluded is not None:
                return {"$literal": self.excluded.get(e.name)}
            if self._mine(e):
                return {"$ifNull": ["$" + e.name, None]}
            if self.outer is not None:
                return {"$literal": self.outer.column(e)}
            raise _Untranslatable
        if t in (exp.Placeholder, exp.Literal, exp.Null, exp.Boolean):
            return {"$literal": ev(e, Env(self.conn, self.args))}
        if t in (exp.Paren, exp.Alias):
            return self.agg(e.this)
        if t is exp.Neg:
            return {"$multiply": [-1, self.agg(e.this)]}
        if t in (exp.Add, exp.Sub, exp.Mul, exp.Div):
            op = {exp.Add: "$add", exp.Sub: "$subtract", exp.Mul: "$multiply", exp.Div: "$divide"}[t]
            return {op: [self.agg(e.this), self.agg(e.expression)]}
        if t in _OPS:
            a, b = self.agg(e.this), self.agg(e.expression)
            return {"$cond": [{"$or": [{"$eq": [a, None]}, {"$eq": [b, None]}]}, None, {_OPS[t]: [a, b]}]}
        if t is exp.And:
            return {"$and": [self.agg(e.this), self.agg(e.expression)]}
        if t is exp.Or:
            return {"$or": [self.agg(e.this), self.agg(e.expression)]}
        if t is exp.Not:
            v = self.agg(e.this)
            return {"$cond": [{"$eq": [v, None]}, None, {"$not": [v]}]}
        if t is exp.Is and isinstance(e.expression, exp.Null):
            return {"$eq": [self.agg(e.this), None]}
        if t is exp.In and e.args.get("query") is None:
            v = self.agg(e.this)
            return {"$cond": [{"$eq": [v, None]}, None, {"$in": [v, [self.agg(x) for x in e.expressions]]}]}
        if t is exp.Case:
            out = self.agg(e.args["default"]) if e.args.get("default") is not None else None
            for i in reversed(e.args.get("ifs") or []):
                cond = self.agg(i.this) if e.this is None else {"$eq": [self.agg(e.this), self.agg(i.this)]}
                out = {"$cond": [cond, self.agg(i.args["true"]), out]}
            return out
        if t is exp.Coalesce:
            parts = [self.agg(x) for x in [e.this, *(e.expressions or [])]]
            out = parts[-1]
            for p in reversed(parts[:-1]):
                out = {"$ifNull": [p, out]}
            return out
        if t is exp.Greatest:
            return {"$max": [self.agg(x) for x in [e.this, *(e.expressions or [])]]}
        if t is exp.Least:
            return {"$min": [self.agg(x) for x in [e.this, *(e.expressions or [])]]}
        if t is exp.Length:
            v = self.agg(e.this)
            return {"$cond": [{"$eq": [v, None]}, None, {"$strLenCP": v}]}
        if t is exp.DPipe:
            return {"$concat": [self.agg(e.this), self.agg(e.expression)]}
        raise _Untranslatable


# ----------------------------------------------------------------------------- the connection
_client_lock = threading.Lock()
_clients: dict = {}
_indexed: set = set()


class MongoConn:
    """A sqlite3.Connection look-alike over one MongoDB database."""

    def __init__(self, client, dbname: str, tables: dict[str, Table], indexes, down_error=Exception):
        self.client, self.db, self.tables, self._down = client, client[dbname], tables, down_error
        self._session = None
        key = (id(client), dbname)
        if key not in _indexed:
            self._ensure_indexes(indexes)
            _indexed.add(key)

    # -- setup
    def _ensure_indexes(self, indexes):
        """Once per set of tables and indexes, so a table added later gets its unique index on the next start. Without
        one, two upserts at the same moment make two rows, and a count (ai_spend, rate_limits) splits between them."""
        meta = self.db["__meta"]
        shape = repr([(t.name, t.pk, t.unique) for t in self.tables.values()] + [indexes, EXTRA_INDEXES])
        mark = "schema:" + hashlib.sha256(shape.encode()).hexdigest()[:16]
        if meta.find_one({"_id": mark}):
            return
        for t in self.tables.values():
            c = self.db[t.name]
            if t.pk:
                c.create_index([(k, 1) for k in t.pk], unique=True, name=f"{t.name}_pk")
            for u in t.unique:
                c.create_index([(k, 1) for k in u], unique=True, name=f"{t.name}_{'_'.join(u)}_unique")
        for table, cols in indexes + EXTRA_INDEXES:
            self.db[table].create_index([(k, 1) for k in cols], name=f"{table}_{'_'.join(cols)}")
        meta.update_one({"_id": mark}, {"$set": {"built": True}}, upsert=True)

    def _coll(self, name):
        if name not in self.tables:
            raise NotImplementedError(f"no table {name}")
        return self.db[name]

    def _kw(self):
        return {"session": self._session} if self._session is not None else {}

    def _next_id(self, table: str) -> int:
        c = self.db["__counters"].find_one_and_update({"_id": table}, {"$inc": {"seq": 1}}, upsert=True,
                                                     return_document=True, **self._kw())
        return int(c["seq"])

    def bump_counter(self, table: str, at_least: int):
        """After rows were copied in with their own ids: new rows continue after the highest."""
        self.db["__counters"].update_one({"_id": table}, {"$max": {"seq": int(at_least)}}, upsert=True)

    # -- statements
    def execute(self, sql: str, args=()):
        word = sql.strip().split(None, 1)[0].upper() if sql.strip() else ""
        if word in ("BEGIN", "COMMIT", "ROLLBACK", "END"):
            return self._tx(sql.upper().split())
        if word == "PRAGMA":
            return Cursor()
        args = tuple(args)
        node = _parse(sql)
        if isinstance(node, exp.Select):
            return self._guard(lambda: Cursor(self._select(node, args), rowcount=-1))
        if isinstance(node, exp.Insert):
            return self._guard(lambda: self._insert(node, [args]))
        if isinstance(node, exp.Update):
            return self._guard(lambda: self._update(node, args))
        if isinstance(node, exp.Delete):
            return self._guard(lambda: self._delete(node, args))
        raise NotImplementedError(f"statement not supported: {sql[:120]}")

    def executemany(self, sql: str, rows):
        node = _parse(sql)
        rows = [tuple(r) for r in rows]
        if isinstance(node, exp.Insert):
            return self._guard(lambda: self._insert(node, rows))
        n = 0
        for r in rows:
            n += max(0, self.execute(sql, r).rowcount)
        return Cursor(rowcount=n)

    def _guard(self, fn):
        """MongoDB's errors in the app's terms: unreachable is "the database is down", a broken key rule an IntegrityError."""
        try:
            return fn()
        except _net_errors() as e:
            raise self._down(str(e).splitlines()[0][:300]) from e
        except _dup_errors() as e:
            raise IntegrityError(str(e)[:200]) from e

    def _tx(self, words):
        if words[0] == "BEGIN":
            if "IMMEDIATE" in words and self._session is None and _transactions_supported(self.client):
                self._session = self.client.start_session()
                self._session.start_transaction()
            return Cursor()
        s, self._session = self._session, None
        if s is not None:
            try:
                if words[0] in ("COMMIT", "END"):
                    s.commit_transaction()
                else:
                    try:
                        s.abort_transaction()
                    except Exception:
                        pass  # a failed write already ended it
            finally:
                s.end_session()
        return Cursor()

    # -- SELECT
    def _select(self, sel, args, outer: Env | None = None):
        if not isinstance(sel, exp.Select):
            raise NotImplementedError(f"query {type(sel).__name__}")
        src = _from(sel)
        if src is None:  # SELECT 1
            env = Env(self, args, outer=outer)
            return [Row({_name(x): ev(x, env) for x in sel.expressions})]
        base = src.this
        if not isinstance(base, exp.Table):
            raise NotImplementedError("SELECT from a subquery")
        balias = base.alias_or_name
        tabs = [(balias, self.tables[base.name], None, None)]
        for j in sel.args.get("joins") or []:
            if not isinstance(j.this, exp.Table):
                raise NotImplementedError("JOIN on a subquery")
            tabs.append((j.this.alias_or_name, self.tables[j.this.name], j.args.get("on"), (j.args.get("side") or "").upper()))
        scope = {a: t.cols for a, t, _, _ in tabs}
        where = sel.args.get("where")
        where = where.this if where is not None else None
        group = sel.args.get("group")
        order = sel.args.get("order")
        limit, offset = _int_arg(sel.args.get("limit"), args), _int_arg(sel.args.get("offset"), args)
        exprs = sel.expressions
        agg = bool(group) or any(_has_agg(x) for x in exprs) or (order is not None and any(_has_agg(o.this) for o in order.expressions))

        # the base table: the conditions MongoDB can check
        tr = Translator(self, args, balias, tabs[0][1], outer=outer)
        pushed, rest = [], []
        for c in _conjuncts(where):
            cols = [x for x in c.find_all(exp.Column)]
            local_other = [x for x in cols if not tr._mine(x) and (x.table in scope or (not x.table and any(x.name in scope[a] for a in scope if a != balias)))]
            try:
                if local_other or any(isinstance(n, (exp.Exists, exp.Subquery)) or _is_agg(n) for n in c.walk()):
                    raise _Untranslatable
                pushed.append(tr.query(c))
            except _Untranslatable:
                rest.append(c)
        flt = {"$and": pushed} if len(pushed) > 1 else (pushed[0] if pushed else {})
        need = _needed(sel, balias, tabs[0][1], scope)
        proj = {k: 1 for k in need} if need is not None else {}
        proj["_id"] = 0
        cur = self._coll(tabs[0][1].name).find(flt, proj, **self._kw())
        simple = len(tabs) == 1 and not rest and not agg and not sel.args.get("distinct")
        sort = _mongo_sort(order, tabs[0][1], balias) if simple and order is not None else None
        if simple and (order is None or sort):
            if sort:
                cur = cur.sort(sort)
            if offset:
                cur = cur.skip(offset)
            if limit is not None:
                cur = cur.limit(limit)
            limit = offset = None
            order = None if sort else order
        rows = [{balias: d} for d in cur]

        # joins
        for alias, t, on, side in tabs[1:]:
            rows = self._join(rows, alias, t, on, side, args, scope, outer)

        def env_for(r, group=None, aliases=None):
            return Env(self, args, r, scope, group=group, outer=outer, aliases=aliases)

        if rest:
            cond = rest[0] if len(rest) == 1 else functools.reduce(lambda a, b: exp.And(this=a, expression=b), rest)
            rows = [r for r in rows if _truthy(ev(cond, env_for(r)))]

        # the result rows
        out_names, out = _out_names(exprs, scope, tabs), []
        sort_keys = []
        if agg:
            alias_expr = {x.alias: x.this for x in exprs if isinstance(x, exp.Alias)}
            gexprs = [alias_expr.get(g.name, g) if isinstance(g, exp.Column) and not g.table and g.name in alias_expr
                      and not any(g.name in c for c in scope.values()) else g for g in (group.expressions if group else [])]
            groups: dict = {}
            for r in rows:
                k = tuple(_key(ev(g, env_for(r))) for g in gexprs)
                groups.setdefault(k, []).append(r)
            if not gexprs and not groups:
                groups[()] = []
            having = sel.args.get("having")
            for g in groups.values():
                genv = env_for(g[0] if g else {}, group=g)
                if having is not None and not _truthy(ev(having.this, genv)):
                    continue
                vals = _project(exprs, genv, tabs, scope)
                out.append(vals)
                if order is not None:
                    a = dict(zip(out_names, vals))
                    sort_keys.append([ev(o.this, env_for(g[0] if g else {}, group=g, aliases=a)) if not _pos(o.this)
                                      else vals[_pos(o.this) - 1] for o in order.expressions])
        else:
            for r in rows:
                env = env_for(r)
                vals = _project(exprs, env, tabs, scope)
                out.append(vals)
                if order is not None:
                    a = dict(zip(out_names, vals))
                    sort_keys.append([ev(o.this, env_for(r, aliases=a)) if not _pos(o.this) else vals[_pos(o.this) - 1]
                                      for o in order.expressions])
        if order is not None:
            idx = list(range(len(out)))
            specs = [(bool(o.args.get("desc")), o.args.get("nulls_first")) for o in order.expressions]
            idx.sort(key=functools.cmp_to_key(lambda i, j: _order_cmp(sort_keys[i], sort_keys[j], specs)))
            out = [out[i] for i in idx]
        if sel.args.get("distinct"):
            seen, uniq = set(), []
            for v in out:
                k = tuple(_key(x) for x in v)
                if k not in seen:
                    seen.add(k)
                    uniq.append(v)
            out = uniq
        if offset:
            out = out[offset:]
        if limit is not None:
            out = out[:limit]
        return [Row(zip(out_names, v)) for v in out]

    def _join(self, rows, alias, t: Table, on, side, args, scope, outer):
        coll = self._coll(t.name)
        eq = on.this if isinstance(on, exp.Paren) else on
        mine = lambda c: isinstance(c, exp.Column) and (c.table == alias or (not c.table and c.name in t.cols and
                                                                              not any(c.name in scope[a] for a in scope if a != alias)))
        key_col = other = None
        if isinstance(eq, exp.EQ):
            if mine(eq.this) and not mine(eq.expression):
                key_col, other = eq.this.name, eq.expression
            elif mine(eq.expression) and not mine(eq.this):
                key_col, other = eq.expression.name, eq.this
        out = []
        if key_col is not None:
            vals = {_key(ev(other, Env(self, args, r, scope, outer=outer))) for r in rows}
            vals.discard(None)
            found: dict = {}
            for d in coll.find({key_col: {"$in": list(vals)}}, {"_id": 0}, **self._kw()) if vals else []:
                found.setdefault(_key(d.get(key_col)), []).append(d)
            for r in rows:
                k = _key(ev(other, Env(self, args, r, scope, outer=outer)))
                matches = found.get(k, []) if k is not None else []
                for d in matches:
                    out.append({**r, alias: d})
                if not matches and side == "LEFT":
                    out.append({**r, alias: {}})
            return out
        docs = list(coll.find({}, {"_id": 0}, **self._kw()))
        for r in rows:
            hit = False
            for d in docs:
                nr = {**r, alias: d}
                if on is None or _truthy(ev(on, Env(self, args, nr, scope, outer=outer))):
                    out.append(nr)
                    hit = True
            if not hit and side == "LEFT":
                out.append({**r, alias: {}})
        return out

    # -- INSERT
    def _insert(self, node: exp.Insert, rows):
        schema = node.this
        tname = schema.this.name if isinstance(schema, exp.Schema) else schema.name
        t = self.tables[tname]
        coll = self._coll(tname)
        cols = [c.name for c in schema.expressions] if isinstance(schema, exp.Schema) else list(t.cols)
        values = node.expression
        if not isinstance(values, exp.Values):
            raise NotImplementedError("INSERT … SELECT")
        tuples = values.expressions
        conflict = node.args.get("conflict")
        alt = (node.args.get("alternative") or "").upper()
        action = (conflict.args.get("action").this.upper() if conflict is not None and conflict.args.get("action") else "")
        returning = node.args.get("returning")

        docs = []
        for args in rows:
            env = Env(self, args)
            for tup in tuples:
                vals = [ev(x, env) for x in tup.expressions]
                d = {c: t.defaults.get(c) for c in t.cols}
                d.update(zip(cols, vals))
                if t.autoinc and d.get(t.autoinc) is None:
                    d[t.autoinc] = self._next_id(tname)
                d["__v"] = 1
                docs.append((d, args))

        keys = [c.name for c in (conflict.args.get("conflict_keys") or [])] if conflict is not None else []
        keys = keys or t.pk
        out_rows, n, last = [], 0, None
        kw = self._kw()

        if action == "DO UPDATE":
            sets = [(s.this.name, s.expression) for s in conflict.expressions]
            ops = []
            for d, args in docs:
                pipe = self._upsert_pipeline(t, d, sets, args)
                f = {k: d[k] for k in keys}
                if returning is not None or len(docs) == 1:
                    def go():
                        return coll.find_one_and_update(f, pipe, upsert=True, return_document=True, projection={"_id": 0}, **kw)
                    try:
                        after = go()
                    except _dup_errors():  # someone else added the same row a moment before: now it's an update
                        if self._session is not None:
                            raise
                        after = go()
                    n += 1
                    last = after.get(t.autoinc) if t.autoinc else None
                    if returning is not None:
                        out_rows.append(self._returning(returning, tname, after, args))
                else:
                    ops.append((f, pipe))
            if ops:
                self._bulk(coll, ops)
                n += len(ops)
            return Cursor(out_rows, rowcount=n, lastrowid=last)

        if alt == "IGNORE" or action == "DO NOTHING":
            ops = [({k: d[k] for k in keys}, {"$setOnInsert": d}) for d, _ in docs]
            if ops:
                n = self._bulk(coll, ops)
            if returning is not None:
                out_rows = [self._returning(returning, tname, d, a) for d, a in docs]
            return Cursor(out_rows, rowcount=n)

        if alt == "REPLACE":
            for d, _ in docs:
                coll.replace_one({k: d[k] for k in t.pk}, d, upsert=True, **kw)
            return Cursor(rowcount=len(docs), lastrowid=docs[-1][0].get(t.autoinc) if t.autoinc and docs else None)

        try:
            if len(docs) == 1:
                coll.insert_one(dict(docs[0][0]), **kw)
            elif docs:
                coll.insert_many([dict(d) for d, _ in docs], ordered=True, **kw)
        except _dup_errors() as e:
            raise IntegrityError(str(e)[:200]) from e
        if returning is not None:
            out_rows = [self._returning(returning, tname, d, a) for d, a in docs]
        return Cursor(out_rows, rowcount=len(docs), lastrowid=docs[-1][0].get(t.autoinc) if t.autoinc and docs else None)

    def _bulk(self, coll, ops) -> int:
        """Upserts in batches (one round trip each); returns how many rows were new. A batch stops at BULK_BYTES or
        BULK_OPS: a job's text appears several times in its update, and Atlas's free tier closed the connection on a
        1,000-job batch. A batch whose connection drops is sent again (the same upserts give the same rows), unless
        it's inside a transaction, which has to be retried whole."""
        kw, new = self._kw(), 0
        if type(self.client).__module__.startswith("mongomock"):  # its bulk_write lags pymongo's UpdateOne
            for f, u in ops:
                new += coll.update_one(f, u, upsert=True, **kw).upserted_id is not None
            return new
        import bson
        from pymongo.errors import AutoReconnect
        batch, size = [], 0

        def send():
            for attempt in range(3):
                try:
                    return coll.bulk_write([_UpdateOne(f, u, upsert=True) for f, u in batch], ordered=False,
                                           **kw).upserted_count
                except AutoReconnect:
                    if self._session is not None or attempt == 2:
                        raise
                    _sleep(2 + 4 * attempt)

        for f, u in ops:
            n = len(bson.encode({"q": f, "u": {"p": u}}))
            if batch and (size + n > BULK_BYTES or len(batch) >= BULK_OPS):
                new += send()
                batch, size = [], 0
            batch.append((f, u))
            size += n
        if batch:
            new += send()
        return new

    def _upsert_pipeline(self, t: Table, d: dict, sets, args):
        tr = Translator(self, args, t.name, t, excluded=d)
        # A new row has no __v yet (every row this module writes gets one). One $set stage: each expression in it
        # reads the row as it was, as SQL's SET does.
        new = {"$eq": [{"$ifNull": ["$__v", 0]}, 0]}
        stage = {}
        set_cols = {c for c, _ in sets}
        for c in t.cols:
            if c in set_cols:
                continue
            stage[c] = {"$cond": [new, {"$literal": d.get(c)}, {"$ifNull": ["$" + c, None]}]}
        for c, e in sets:
            try:
                upd = tr.agg(e)
            except _Untranslatable:
                raise NotImplementedError(f"ON CONFLICT SET {c}={e.sql()}")
            stage[c] = {"$cond": [new, {"$literal": d.get(c)}, upd]}
        stage["__v"] = 1
        return [{"$set": stage}]

    def _returning(self, returning, tname, doc, args):
        env = Env(self, args, {tname: doc}, {tname: self.tables[tname].cols})
        names = _out_names(returning.expressions, {tname: self.tables[tname].cols}, [(tname, self.tables[tname], None, None)])
        return Row(zip(names, _project(returning.expressions, env, [(tname, self.tables[tname], None, None)],
                                       {tname: self.tables[tname].cols})))

    # -- UPDATE / DELETE
    def _target(self, node, args):
        tab = node.this
        t = self.tables[tab.name]
        alias = tab.alias_or_name
        where = node.args.get("where")
        tr = Translator(self, args, alias, t)
        if where is None:
            return t, alias, tr, {}, None
        try:
            return t, alias, tr, tr.query(where.this), None
        except _Untranslatable:
            return t, alias, tr, {}, where.this  # checked here, row by row

    def _matching_ids(self, t, alias, flt, residual, args):
        docs = self._coll(t.name).find(flt, **self._kw())
        if residual is None:
            return [d["_id"] for d in docs]
        return [d["_id"] for d in docs if _truthy(ev(residual, Env(self, args, {alias: d}, {alias: t.cols})))]

    def _update(self, node: exp.Update, args):
        t, alias, tr, flt, residual = self._target(node, args)
        coll = self._coll(t.name)
        sets = []
        for s in node.expressions:
            col = s.this.name
            if col not in t.cols:
                raise NotImplementedError(f"no column {t.name}.{col}")
            sets.append((col, s.expression))
        plain, piped = {}, {}
        try:
            for col, e in sets:
                if not any(isinstance(n, exp.Column) for n in e.walk()):
                    plain[col] = ev(e, Env(self, args))
                else:
                    piped[col] = tr.agg(e)
        except _Untranslatable:
            return self._update_here(t, alias, sets, flt, residual, node.args.get("returning"), args)
        update = ([{"$set": {**{k: {"$literal": v} for k, v in plain.items()}, **piped}}] if piped else {"$set": plain})
        returning = node.args.get("returning")
        kw = self._kw()
        if returning is None and residual is None:
            res = coll.update_many(flt, update, **kw)
            return Cursor(rowcount=res.matched_count)
        out, n = [], 0
        for _id in self._matching_ids(t, alias, flt, residual, args):
            doc = coll.find_one_and_update({"$and": [{"_id": _id}, flt]} if flt else {"_id": _id}, update,
                                           return_document=True, **kw)
            if doc is None:
                continue
            n += 1
            if returning is not None:
                out.append(self._returning(returning, t.name, doc, args))
        return Cursor(out, rowcount=n)

    def _update_here(self, t, alias, sets, flt, residual, returning, args):
        """An UPDATE whose new values MongoDB can't work out (LIKE in a CASE, say): worked out here from each row, then
        written only if the row still holds the values they were worked out from (and still matches the WHERE)."""
        coll, kw = self._coll(t.name), self._kw()
        reads = sorted({c.name for _, e in sets for c in e.find_all(exp.Column)
                        if c.table in ("", alias, t.name) and c.name in t.cols})
        out, n = [], 0
        for _id in self._matching_ids(t, alias, flt, residual, args):
            for _ in range(5):
                d = coll.find_one({"_id": _id}, **kw)
                if d is None:
                    break
                env = Env(self, args, {alias: d}, {alias: t.cols})
                if residual is not None and not _truthy(ev(residual, env)):
                    break
                new = {c: ev(e, env) for c, e in sets}
                f = {"$and": [{"_id": _id}, *([flt] if flt else []), *({c: d.get(c)} for c in reads)]}
                doc = coll.find_one_and_update(f, {"$set": new}, return_document=True, **kw)
                if doc is not None:
                    n += 1
                    if returning is not None:
                        out.append(self._returning(returning, t.name, doc, args))
                    break
                if coll.count_documents({"$and": [{"_id": _id}, flt]} if flt else {"_id": _id}, **kw) == 0:
                    break  # it no longer matches the WHERE: not ours to change
        return Cursor(out, rowcount=n)

    def _delete(self, node: exp.Delete, args):
        t, alias, tr, flt, residual = self._target(node, args)
        coll = self._coll(t.name)
        returning = node.args.get("returning")
        kw = self._kw()
        if returning is None and residual is None:
            return Cursor(rowcount=coll.delete_many(flt, **kw).deleted_count)
        out, n = [], 0
        for _id in self._matching_ids(t, alias, flt, residual, args):
            doc = coll.find_one_and_delete({"$and": [{"_id": _id}, flt]} if flt else {"_id": _id}, **kw)
            if doc is None:
                continue
            n += 1
            if returning is not None:
                out.append(self._returning(returning, t.name, doc, args))
        return Cursor(out, rowcount=n)


# ----------------------------------------------------------------------------- helpers
def _UpdateOne(*a, **k):
    from pymongo import UpdateOne
    return UpdateOne(*a, **k)


def _dup_errors():
    from pymongo.errors import BulkWriteError, DuplicateKeyError
    return (DuplicateKeyError, BulkWriteError)


def _net_errors():
    from pymongo.errors import ConnectionFailure, ServerSelectionTimeoutError
    return (ConnectionFailure, ServerSelectionTimeoutError)


def _transactions_supported(client) -> bool:
    """Transactions need a replica set (every Atlas cluster, the free one too); mongomock and a lone mongod have none."""
    if type(client).__module__.startswith("mongomock"):
        return False
    try:
        return bool(client.topology_description.topology_type_name in ("ReplicaSetWithPrimary", "Sharded", "LoadBalanced"))
    except Exception:
        return False


def _int_arg(node, args):
    if node is None:
        return None
    return int(ev(node.expression, Env(None, args)))


def _pos(e):
    """ORDER BY 2: the second output column."""
    return int(e.this) if isinstance(e, exp.Literal) and not e.is_string else 0


def _key(v):
    """A value usable as a dict key for grouping and DISTINCT (1 and 1.0 are the same value in SQL)."""
    if isinstance(v, float) and v.is_integer():
        return int(v)
    return v


def _order_cmp(a, b, specs) -> int:
    for x, y, (desc, nulls_first) in zip(a, b, specs):
        if x is None or y is None:
            if x is None and y is None:
                continue
            first = nulls_first if nulls_first is not None else not desc
            c = (-1 if x is None else 1) if first else (1 if x is None else -1)
            return c
        c = _cmp(x, y)
        if c:
            return -c if desc else c
    return 0


def _mongo_sort(order, t: Table, alias):
    """A plain column ORDER BY as a MongoDB sort (null and missing first going up, last going down, as in SQLite)."""
    out = []
    for o in order.expressions:
        c = o.this
        if not (isinstance(c, exp.Column) and c.table in ("", alias, t.name) and c.name in t.cols):
            return None
        desc = bool(o.args.get("desc"))
        nf = o.args.get("nulls_first")
        if nf is not None and nf != (not desc):
            return None
        out.append((c.name, -1 if desc else 1))
    return out


def _name(e) -> str:
    if isinstance(e, exp.Alias):
        return e.alias
    if isinstance(e, exp.Column):
        return e.name
    return e.sql(dialect="sqlite")


def _out_names(exprs, scope, tabs):
    names = []
    for x in exprs:
        if isinstance(x, exp.Star):
            for _, t, _, _ in tabs:
                names += t.cols
        elif isinstance(x, exp.Column) and isinstance(x.this, exp.Star):
            names += next(t.cols for a, t, _, _ in tabs if a == x.table or t.name == x.table)
        else:
            names.append(_name(x))
    return names


def _project(exprs, env: Env, tabs, scope):
    vals = []
    for x in exprs:
        if isinstance(x, exp.Star):
            for a, t, _, _ in tabs:
                d = env.row.get(a) or {}
                vals += [d.get(c) for c in t.cols]
        elif isinstance(x, exp.Column) and isinstance(x.this, exp.Star):
            a, t = next((a, t) for a, t, _, _ in tabs if a == x.table or t.name == x.table)
            d = env.row.get(a) or {}
            vals += [d.get(c) for c in t.cols]
        else:
            vals.append(ev(x, env))
    return vals


def _needed(sel, alias, t: Table, scope):
    """The base table's columns the statement reads (None: all of them)."""
    need = set()
    for x in sel.expressions:
        if isinstance(x, exp.Star) or (isinstance(x, exp.Column) and isinstance(x.this, exp.Star) and x.table in (alias, t.name)):
            return None
    for c in sel.find_all(exp.Column):
        if isinstance(c.this, exp.Star):
            continue
        if c.table in (alias, t.name) or (not c.table and c.name in t.cols):
            need.add(c.name)
    return need & set(t.cols) or {t.cols[0]}
