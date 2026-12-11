"""Copy Offerava's data into MongoDB, the database the site reads once MONGODB_URI is set on Vercel.

    python tools/to_mongo.py                                   # dry run: what would be copied; nothing is written
    python tools/to_mongo.py --apply                           # copy the live Render Postgres (.env.render)
    python tools/to_mongo.py --from .env.local --apply         # later: the old Neon data, merged into what's there

Sources, in order: env files holding DATABASE_URL (Postgres), or SQLite .db files. Default: .env.render.
Target: MONGODB_URI (and optional MONGODB_DB) from .env.mongo, or --to FILE.

Safe to run again and safe to run while the site is live on MongoDB: nothing in MongoDB is deleted or overwritten
except an older copy of the same resume, tracker row or job. People are matched by email: a person in both keeps the
MongoDB account (its password), with the later Pro end date and earliest sign-up. A row whose id MongoDB already uses
for something else gets a new id, and everything pointing at it moves with it. Rows already copied are recognised
and skipped, so a run that stopped halfway can just be started again.

Sources are only read (a read-only transaction on Postgres). Prints counts, never connection strings or row contents.
The live-search cache (searches) is not copied: the next search rebuilds it.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import sys
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import db  # noqa: E402
import sqlmongo  # noqa: E402

ORDER = ["users", "jobs", "meta", "coupons", "drives", "sessions", "tokens", "resumes", "payments", "seen", "events",
         "tracker", "guests", "ai_resumes"]
SKIP = {"searches"}
NEWER = {"resumes": "updated", "tracker": "updated", "jobs": "last_seen"}  # on a key clash, the newer row wins
KEEP_ORPHANS = {"payments", "events"}  # rows of a deleted account: kept without the account; other tables drop them
BATCH = 500


def read_env(path: Path) -> dict:
    out = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k, v = k.strip().removeprefix("export ").strip(), v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
            v = v[1:-1]
        out[k] = v
    return out


def _plain(v):
    if isinstance(v, Decimal):
        return int(v) if v == v.to_integral_value() else float(v)
    if isinstance(v, (bytes, memoryview)):
        return bytes(v).decode("utf-8", "replace")
    return v


class Source:
    """One database to copy from, read-only."""

    def __init__(self, spec: str):
        p = Path(spec)
        if not p.is_absolute():
            p = ROOT / p
        self.label = p.name
        if p.suffix == ".db":
            if not p.exists():
                raise SystemExit(f"{self.label}: no such file")
            self.kind = "sqlite"
            self.c = sqlite3.connect(f"file:{p.as_posix()}?mode=ro", uri=True)
            self.c.row_factory = sqlite3.Row
        else:
            if not p.exists():
                raise SystemExit(f"{self.label}: no such file (an env file with DATABASE_URL=postgres://...)")
            env = read_env(p)
            url = env.get("DATABASE_URL") or env.get("POSTGRES_URL") or ""
            if not url.startswith(("postgres://", "postgresql://")):
                raise SystemExit(f"{self.label} has no Postgres DATABASE_URL")
            import psycopg
            from psycopg.rows import dict_row
            self.kind = "postgres"
            self.c = psycopg.connect(url, row_factory=dict_row, connect_timeout=15, prepare_threshold=None)
            self.c.read_only = True

    def columns(self, table: str) -> list[str]:
        if self.kind == "sqlite":
            return [r["name"] for r in self.c.execute(f"PRAGMA table_info({table})")]
        rows = self.c.execute("SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() "
                              "AND table_name = %s ORDER BY ordinal_position", (table,)).fetchall()
        return [r["column_name"] for r in rows]

    def rows(self, table: str, cols: list[str]):
        sql = f"SELECT {', '.join(cols)} FROM {table}"
        if self.kind == "sqlite":
            for r in self.c.execute(sql):
                yield {c: _plain(r[c]) for c in cols}
            return
        with self.c.cursor(name=f"copy_{table}") as cur:  # server-side: the jobs table never sits in memory whole
            cur.itersize = BATCH
            cur.execute(sql)
            for r in cur:
                yield {c: _plain(r[c]) for c in cols}

    def size(self) -> str:
        if self.kind == "sqlite":
            return ""
        r = self.c.execute("SELECT pg_size_pretty(pg_database_size(current_database())) AS s").fetchone()
        return r["s"]

    def close(self):
        self.c.close()


def _hash(doc: dict, skip: str | None) -> str:
    body = {k: v for k, v in doc.items() if k not in ("_id", "__v", skip)}
    return hashlib.sha1(json.dumps(body, sort_keys=True, default=str).encode()).hexdigest()


class Target:
    """What MongoDB holds, kept up to date as rows are copied (in a dry run too, so later sources see earlier ones)."""

    def __init__(self, client, dbname: str, apply: bool):
        self.client, self.mdb, self.apply = client, client[dbname], apply
        self.tables, _ = sqlmongo.parse_schema(db.SCHEMA, db.MIGRATIONS)
        if apply:
            self.conn = db._mongo(client=client, dbname=dbname)  # creates the collections' unique indexes first
        self._state = {}
        self.emails: dict[str, int] | None = None
        self.user_ids: set[int] = set()
        self.top_user = 0

    def keysets(self, t) -> list[tuple]:
        return [tuple(t.pk)] * bool(t.pk) + [tuple(u) for u in t.unique]

    def state(self, name: str) -> dict:
        if name in self._state:
            return self._state[name]
        t = self.tables[name]
        st = {"keys": {ks: {} for ks in self.keysets(t)}, "hashes": set(), "top": 0}
        newer = NEWER.get(name)
        if t.autoinc:
            proj = {"_id": 0}  # whole rows: a row copied by an earlier run is recognised by its content
        else:
            proj = {c: 1 for ks in st["keys"] for c in ks} | ({newer: 1} if newer else {}) | {"_id": 0}
        for d in self.mdb[name].find({}, proj):
            self._remember(name, st, d)
        if t.autoinc:
            c = self.mdb["__counters"].find_one({"_id": name}) or {}
            st["top"] = max(st["top"], int(c.get("seq") or 0))
        self._state[name] = st
        return st

    def _remember(self, name, st, d):
        t = self.tables[name]
        newer = NEWER.get(name)
        for ks, seen in st["keys"].items():
            seen[tuple(d.get(c) for c in ks)] = d.get(newer) if newer else None
        if t.autoinc:
            st["hashes"].add(_hash(d, t.autoinc))
            st["top"] = max(st["top"], int(d.get(t.autoinc) or 0))

    def users(self):
        if self.emails is None:
            self.emails = {}
            for d in self.mdb["users"].find({}, {"_id": 0, "id": 1, "email": 1}):
                self.emails[(d.get("email") or "").strip().lower()] = d["id"]
                self.user_ids.add(d["id"])
            c = self.mdb["__counters"].find_one({"_id": "users"}) or {}
            self.top_user = max([int(c.get("seq") or 0), *self.user_ids])
        return self.emails


class Copier:
    def __init__(self, target: Target):
        self.tg = target

    def run(self, src: Source) -> dict:
        tg, report, remap = self.tg, {}, {}
        have = {name: src.columns(name) for name in ORDER}
        report["users"] = self.copy_users(src, have["users"], remap) if have["users"] else {"read": 0}
        for name in ORDER[1:]:
            report[name] = self.copy_table(src, name, have[name], remap) if have[name] else {"read": 0}
        if tg.apply:
            for name, t in tg.tables.items():
                if t.autoinc and name in tg._state:
                    tg.conn.bump_counter(name, tg._state[name]["top"])
            if tg.emails is not None:
                tg.conn.bump_counter("users", tg.top_user)
        return report

    # ------------------------------------------------------------------ users
    def copy_users(self, src: Source, cols: list[str], remap: dict) -> dict:
        tg = self.tg
        t = tg.tables["users"]
        cols = [c for c in cols if c in t.cols]
        emails = tg.users()
        rows = list(src.rows("users", cols))
        tg.top_user = max([tg.top_user, *(int(r["id"]) for r in rows if r.get("id") is not None)])
        new, merged, renumbered = [], [], 0
        for r in rows:
            email = (r.get("email") or "").strip().lower()
            if not email:
                continue
            if email in emails:
                remap[r["id"]] = emails[email]
                merged.append(r)
                continue
            uid = r["id"]
            if uid is None or uid in tg.user_ids:
                tg.top_user += 1
                uid, renumbered = tg.top_user, renumbered + 1
            remap[r["id"]] = uid
            emails[email] = uid
            tg.user_ids.add(uid)
            new.append(r)
        docs = []
        for r in new:
            d = {c: t.defaults.get(c) for c in t.cols} | r
            d["id"] = remap[r["id"]]
            d["referred_by"] = remap.get(r.get("referred_by")) if r.get("referred_by") is not None else None
            d["__v"] = 1
            docs.append(d)
        changed = 0
        for r in merged:  # the same person in both: one account, the best of each
            changed += self._merge_user(remap[r["id"]], r, remap)
        if tg.apply and docs:
            for i in range(0, len(docs), BATCH):
                tg.mdb["users"].insert_many(docs[i:i + BATCH], ordered=True)
        return {"read": len(rows), "new": len(docs), "same email": len(merged), "updated": changed,
                "new id": renumbered}

    def _merge_user(self, uid: int, r: dict, remap: dict) -> int:
        tg = self.tg
        cur = tg.mdb["users"].find_one({"id": uid}, {"_id": 0})
        if cur is None:  # added by this run in a dry run: nothing to compare with
            return 0
        sets = {}
        for c in ("pro_until", "verified", "ref_paid", "last_alert"):
            if (r.get(c) or 0) > (cur.get(c) or 0):
                sets[c] = r[c]
        if r.get("created") and (not cur.get("created") or r["created"] < cur["created"]):
            sets["created"] = r["created"]
        for c in ("name", "google_sub", "ref_code", "grad_year", "prefs", "yoe"):
            if r.get(c) not in (None, "", 0) and cur.get(c) in (None, "", 0):
                sets[c] = r[c]
        if r.get("referred_by") is not None and cur.get("referred_by") is None and remap.get(r["referred_by"]) not in (None, uid):
            sets["referred_by"] = remap[r["referred_by"]]
        if sets and tg.apply:
            tg.mdb["users"].update_one({"id": uid}, {"$set": sets})
        return bool(sets)

    # ------------------------------------------------------------------ everything else
    def copy_table(self, src: Source, name: str, cols: list[str], remap: dict) -> dict:
        tg = self.tg
        if name in SKIP:
            return {"read": 0}
        t = tg.tables[name]
        cols = [c for c in cols if c in t.cols]
        st = tg.state(name)
        newer = NEWER.get(name)
        stats = {"read": 0, "new": 0, "already there": 0, "newer kept": 0, "new id": 0, "no account": 0}
        batch = []
        for r in src.rows(name, cols):
            stats["read"] += 1
            d = {c: t.defaults.get(c) for c in t.cols} | r
            if "user_id" in t.cols and d.get("user_id") is not None:
                if d["user_id"] in remap:
                    d["user_id"] = remap[d["user_id"]]
                elif name in KEEP_ORPHANS:
                    d["user_id"] = None
                else:
                    stats["no account"] += 1
                    continue
            if t.autoinc and _hash(d, t.autoinc) in st["hashes"]:
                stats["already there"] += 1
                continue
            clash = next(((ks, k) for ks, seen in st["keys"].items() if ks != (t.autoinc,)
                          for k in [tuple(d.get(c) for c in ks)] if k in seen), None)
            if clash:
                ks, k = clash
                old = st["keys"][ks][k]
                if newer and d.get(newer) is not None and (old is None or d[newer] > old):
                    st["keys"][ks][k] = d[newer]
                    stats["newer kept"] += 1
                    if tg.apply:
                        tg.mdb[name].replace_one({c: v for c, v in zip(ks, k)}, d | {"__v": 1})
                else:
                    stats["already there"] += 1
                continue
            if t.autoinc and (d.get(t.autoinc) is None or (d[t.autoinc],) in st["keys"][(t.autoinc,)]):
                st["top"] += 1
                d[t.autoinc] = st["top"]
                stats["new id"] += 1
            tg._remember(name, st, d)
            stats["new"] += 1
            batch.append(d | {"__v": 1})
            if len(batch) >= BATCH:
                self._insert(name, batch)
                batch = []
        self._insert(name, batch)
        return {k: v for k, v in stats.items() if v or k in ("read", "new")}

    def _insert(self, name: str, docs: list):
        if not docs or not self.tg.apply:
            return
        from pymongo.errors import BulkWriteError
        try:
            self.tg.mdb[name].insert_many(docs, ordered=False)
        except BulkWriteError as e:  # the live site wrote the same key a moment ago: theirs stays
            bad = [w for w in e.details.get("writeErrors", []) if w.get("code") != 11000]
            if bad:
                raise


def target_from(env_file: Path, apply: bool) -> tuple[Target, str]:
    if not env_file.exists():
        raise SystemExit(f"Make {env_file} first, with one line: MONGODB_URI=mongodb+srv://USER:PASSWORD@HOST/bestfit\n"
                         "(MongoDB Atlas -> your cluster -> Connect -> Drivers). It stays on this computer: .env* is git-ignored.")
    env = read_env(env_file)
    uri = env.get("MONGODB_URI", "").strip()
    if not uri.startswith(("mongodb://", "mongodb+srv://")):
        raise SystemExit(f"{env_file.name} has no MONGODB_URI=mongodb+srv://...")
    from pymongo import MongoClient
    client = MongoClient(uri, serverSelectionTimeoutMS=20000, appname="bestfit-copy")
    client.admin.command("ping")
    name = env.get("MONGODB_DB") or db._db_name(uri) or "bestfit"
    return Target(client, name, apply), name


def show(label: str, report: dict):
    print(f"\n{label}")
    for name in ORDER:
        r = report.get(name) or {}
        if not r.get("read"):
            continue
        rest = ", ".join(f"{v:,} {k}" for k, v in r.items() if k != "read")
        print(f"  {name:<11} {r['read']:>8,} read   {rest}")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--from", dest="sources", action="append", help="env file with DATABASE_URL, or a .db file")
    ap.add_argument("--to", default=".env.mongo", help="env file with MONGODB_URI (default .env.mongo)")
    ap.add_argument("--apply", action="store_true", help="write to MongoDB (without it: a dry run)")
    a = ap.parse_args(argv)
    sources = a.sources or [".env.render"]
    to = Path(a.to) if Path(a.to).is_absolute() else ROOT / a.to
    tg, name = target_from(to, a.apply)
    print(f"MongoDB database '{name}': {'copying' if a.apply else 'dry run, nothing is written'}")
    for spec in sources:
        src = Source(spec)
        try:
            size = src.size()
            print(f"\nReading {src.label} ({src.kind}{', ' + size if size else ''})")
            show(f"{src.label} -> MongoDB", Copier(tg).run(src))
        finally:
            src.close()
    counts = {n: tg.mdb[n].estimated_document_count() for n in ORDER}
    print("\nMongoDB now holds" if a.apply else "\nMongoDB holds (before copying)")
    print("  " + ", ".join(f"{n} {c:,}" for n, c in counts.items() if c))
    try:
        stats = tg.mdb.command("dbstats")
        print(f"  {stats.get('dataSize', 0) / 1e6:,.1f} MB of data, {stats.get('storageSize', 0) / 1e6:,.1f} MB on "
              "disk (the free M0 cluster holds 512 MB)")
    except Exception:  # noqa: BLE001 - a size readout, not worth failing over
        pass
    if not a.apply:
        print("\nNothing was written. Run again with --apply to copy.")


if __name__ == "__main__":
    main()
