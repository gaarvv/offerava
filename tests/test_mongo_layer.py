"""The MongoDB layer (sqlmongo.py) against SQLite: the same app, the same steps, the same answers.

    python tests/test_mongo_layer.py                       # MongoDB side on mongomock (in memory)
    MONGODB_TEST_URI=mongodb+srv://… python tests/test_mongo_layer.py   # on a real cluster (database bestfit_test_*)

Each journey runs twice through the real API (FastAPI's TestClient): once on a throwaway SQLite file, once on MongoDB.
What a person would see (their account, results, tracker, Pro, receipts, the admin dashboard) must come out the same.
"""
import base64
import hashlib
import hmac
import json
import os
import re
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
_tmp = tempfile.mkdtemp(prefix="oo-mongo-")
_HOOK = "whsec_" + base64.b64encode(b"test-webhook-secret-0123456789").decode()
os.environ.update(DB_PATH=os.path.join(_tmp, "a.db"), DISABLE_SCHEDULER="1", ADMIN_EMAILS="boss@offerava.test",
                  DEMO_PAYMENTS="1", DODO_PAYMENTS_WEBHOOK_KEY=_HOOK)

import mongomock  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import db  # noqa: E402
import jobstore  # noqa: E402
import livesearch  # noqa: E402
import server  # noqa: E402
import sqlmongo  # noqa: E402
from sources import Job  # noqa: E402

RESUME = """Maya Chen
Software Engineer · React, TypeScript, Python, PostgreSQL, AWS
maya.chen@example.com | (555) 010-0144 | New York, NY

EDUCATION
University of Michigan. B.S. in Computer Science. Aug 2022 - May 2026. GPA 3.7/4.0

EXPERIENCE
Software Engineering Intern, Ledgerline, New York, NY. May 2025 - Aug 2025
- Built a payment-disputes dashboard in React and TypeScript used by 40 agents daily
- Wrote REST APIs in Python (FastAPI) over PostgreSQL

SKILLS
Python, TypeScript, React, PostgreSQL, AWS, Docker
"""


def _jobs():
    today = time.strftime("%Y-%m-%d")
    out = []
    for i, (title, co, loc, desc) in enumerate([
        ("Software Engineer", "Northwind", "New York, NY", "Build React and TypeScript apps. Python and PostgreSQL. New grads welcome."),
        ("Backend Engineer", "Contoso", "Remote - US", "Python, FastAPI, PostgreSQL, AWS. 1+ years. We sponsor visas."),
        ("Frontend Engineer", "Fabrikam", "Austin, TX", "React, TypeScript, CSS. Entry level."),
        ("Senior Data Engineer", "Tailspin", "Seattle, WA", "8+ years of experience with Spark and Scala."),
        ("Full Stack Engineer", "Litware", "San Francisco, CA", "React, Node.js, Python. No sponsorship available."),
    ]):
        j = Job("Greenhouse", f"t{i}", title, co, loc, f"https://{co.lower()}.test/jobs/{i}", desc * 3, today)
        out.append(livesearch.finish(j))
    return out


def _use_sqlite(n):
    db.MONGO, db.PG = False, False
    db.DB_PATH = Path(_tmp) / f"run{n}.db"
    db._local = threading.local()


def _use_mongo(n):
    uri = os.environ.get("MONGODB_TEST_URI")
    if uri:
        from pymongo import MongoClient
        client = MongoClient(uri)
        for c in client[f"bestfit_test_{n}"].list_collection_names():  # Atlas app users may not drop a database
            client[f"bestfit_test_{n}"].drop_collection(c)
    else:
        client = mongomock.MongoClient()
    sqlmongo._indexed.clear()
    db.use_mongo(client, f"bestfit_test_{n}")


def _fresh_app():
    server.guard._attempts.clear()
    jobstore._pool = None
    for name in ("_company_cache", "_results_cache"):
        if hasattr(server, name):
            getattr(server, name).clear()


def _signed(body: bytes) -> dict:
    mid, ts = "msg_1", str(int(time.time()))
    key = base64.b64decode(_HOOK.removeprefix("whsec_"))
    sig = base64.b64encode(hmac.new(key, f"{mid}.{ts}.".encode() + body, hashlib.sha256).digest()).decode()
    return {"webhook-id": mid, "webhook-timestamp": ts, "webhook-signature": f"v1,{sig}", "content-type": "application/json"}


def journey() -> dict:
    """A visitor signs up, uploads, searches, tracks jobs, pays twice (checkout and Dodo's webhook), gets refunded,
    changes password; an admin looks at the dashboard and grants days. Returns what each step showed."""
    _fresh_app()
    out = {}
    real = livesearch.search
    livesearch.search = lambda p, budget=24.0: (_jobs(), {"Greenhouse": {"ok": True, "n": 5}})
    try:
        c = TestClient(server.app)
        r = c.post("/api/signup", json={"email": "maya@uni.test", "password": "correct-horse-1", "name": "Maya Chen"})
        out["signup"] = r.status_code
        out["signup_again"] = c.post("/api/signup", json={"email": "maya@uni.test", "password": "x" * 9}).status_code
        me = c.get("/api/me").json()
        out["me"] = {k: me.get(k) for k in ("email", "name", "pro", "verified")}
        r = c.post("/api/profile/resume", files={"file": ("maya.txt", RESUME.encode(), "text/plain")})
        out["upload"] = r.status_code
        r = c.put("/api/profile/prefs", json={"titles": ["Software Engineer", "Frontend Engineer"], "yoe": 0, "cities": [], "work": []})
        out["prefs"] = r.status_code
        out["search"] = c.post("/api/search", json={}).status_code
        res = c.get("/api/results").json()
        jobs = sorted(res.get("jobs") or [], key=lambda j: (-j["score"], j["key"]))
        out["results"] = [(j["key"], j["score"], j.get("exp_ok")) for j in jobs]
        keys = [j["key"] for j in jobs]
        for k, st in zip(keys[:3], ["saved", "applied", "interview"]):
            c.put("/api/tracker", json={"job_key": k, "status": st, "note": f"note {st}"})
        c.put("/api/tracker", json={"job_key": keys[0], "status": "applied"})              # moved on, note kept
        c.put("/api/tracker", json={"job_key": keys[2], "status": ""})                     # removed
        tr = c.get("/api/tracker").json()
        items = tr.get("items", tr) if isinstance(tr, dict) else tr
        out["tracker"] = sorted((i["job_key"], i["status"], i.get("note")) for i in items)
        u = c.get("/api/ai-resumes").json()
        out["ai_usage"] = {k: u["usage"].get(k) for k in ("left", "limit", "pro")}

        # a pass through the local checkout, then one through Dodo's webhook, then its refund
        o = c.post("/api/billing/order", json={"plan": "sprint"}).json()
        out["order_mode"] = o.get("mode")
        out["demo_pay"] = c.post("/api/billing/demo", json={"order_id": o.get("order_id")}).status_code
        me = c.get("/api/me").json()
        out["pro_after_demo"] = (me.get("pro"), round((me.get("pro_until") or 0) - time.time(), -4))
        uid = db.conn().execute("SELECT id FROM users WHERE email=?", ("maya@uni.test",)).fetchone()["id"]
        db.conn().execute("INSERT INTO payments(user_id, order_id, plan, amount, status, created, gateway) VALUES(?,?,?,?,?,?,?)",
                          (uid, "dodo_o1", "month", 1900, "created", time.time(), "dodo_test"))
        body = json.dumps({"type": "payment.succeeded", "data": {"payment_id": "pay_1", "status": "succeeded",
                                                                  "metadata": {"order_id": "dodo_o1"}}}).encode()
        out["webhook"] = c.post("/api/billing/dodo-webhook", content=body, headers=_signed(body)).status_code
        out["webhook_again"] = c.post("/api/billing/dodo-webhook", content=body, headers=_signed(body)).status_code
        until = lambda: db.conn().execute("SELECT pro_until FROM users WHERE id=?", (uid,)).fetchone()["pro_until"]
        out["days_after_webhook"] = round((until() - time.time()) / 86400)
        body = json.dumps({"type": "refund.succeeded", "data": {"payment_id": "pay_1"}}).encode()
        c.post("/api/billing/dodo-webhook", content=body, headers=_signed(body))
        out["days_after_refund"] = round((until() - time.time()) / 86400)
        pays = db.conn().execute("SELECT order_id, plan, amount, status FROM payments WHERE user_id=? ORDER BY id", (uid,)).fetchall()
        out["payments"] = [(re.sub(r"\d{6,}", "#", p["order_id"]), p["plan"], p["amount"], p["status"]) for p in pays]

        # password: change it, the old one stops working
        out["pw_change"] = c.post("/api/password/change", json={"current": "correct-horse-1", "password": "correct-horse-2"}).status_code
        c.post("/api/logout")
        out["login_old"] = c.post("/api/login", json={"email": "maya@uni.test", "password": "correct-horse-1"}).status_code
        out["login_new"] = c.post("/api/login", json={"email": "maya@uni.test", "password": "correct-horse-2"}).status_code

        # the admin
        a = TestClient(server.app)
        a.post("/api/signup", json={"email": "boss@offerava.test", "password": "boss-password-1"})
        out["grant"] = a.post("/api/admin/grant", json={"email": "maya@uni.test", "days": 10, "note": "thanks"}).status_code
        out["coupon"] = a.post("/api/admin/coupons", json={"code": "LAUNCH50", "pct": 50, "max_uses": 3}).status_code
        cp = c.get("/api/coupon?code=launch50&plan=month").json()
        out["coupon_seen"] = {k: cp.get(k) for k in ("code", "pct", "ok")}
        s = a.get("/api/admin/stats?days=30").json()
        out["stats_totals"] = {k: s.get("totals", {}).get(k) for k in ("users", "pro", "revenue")}
        out["funnel"] = [(st["key"], st["n"]) for st in s.get("funnel", {}).get("steps", [])]
        out["series"] = s.get("series")
        out["windows"] = [s.get(k) for k in ("today", "week", "period")]
        orders = a.get("/api/admin/orders").json()
        out["admin_orders"] = sorted((o["order_id"], o["status"]) for o in (orders.get("orders", orders) if isinstance(orders, dict) else orders))
    finally:
        livesearch.search = real
    return out


def test_the_app_answers_the_same_on_mongodb_as_on_sqlite():
    _use_sqlite(1)
    want = journey()
    _use_mongo(1)
    got = journey()
    diff = {k: (want[k], got.get(k)) for k in want if want[k] != got.get(k)}
    assert not diff, json.dumps(diff, indent=1, default=str)[:3000]
    # and the journey did what it says
    assert want["signup"] == 200 and want["signup_again"] == 409 and want["search"] == 200, want
    assert want["results"] and want["tracker"] and want["demo_pay"] == 200 and want["webhook"] == 200, want
    assert want["login_old"] == 401 and want["login_new"] == 200 and want["grant"] == 200, want
    assert want["days_after_webhook"] - want["days_after_refund"] == 30, want


def _pair():
    _use_sqlite(2)
    a = db.conn()
    a.create_function("ist_day", 1, sqlmongo.ist_day)  # the statements below are written as the MongoDB side gets them
    _use_mongo(2)
    return a, db.conn()


def test_statements_the_app_uses_give_the_same_rows():
    """The shapes that are easy to get subtly wrong: NULLs, CASE, COALESCE, joins, groups, ordering, RETURNING."""
    lite, mongo = _pair()
    now = 1_765_000_000.0
    seed = [
        ("INSERT INTO users(email, name, pw_hash, created, pro_until) VALUES(?,?,?,?,?)", ("a@x.test", "Ann", "h", now - 86400 * 2, now + 99)),
        ("INSERT INTO users(email, name, pw_hash, created) VALUES(?,?,?,?)", ("b@x.test", None, "h", now - 3600)),
        ("INSERT INTO users(email, name, pw_hash, created, google_sub) VALUES(?,?,?,?,?)", ("c@x.test", "Cy", "h", now, "g-1")),
        ("INSERT INTO payments(user_id, order_id, plan, amount, status, created, paid_at) VALUES(?,?,?,?,?,?,?)", (1, "o1", "sprint", 1200, "paid", now - 50, now - 40)),
        ("INSERT INTO payments(user_id, order_id, plan, amount, status, created) VALUES(?,?,?,?,?,?)", (1, "o2", "month", 1900, "created", now - 30)),
        ("INSERT INTO payments(user_id, order_id, plan, amount, status, created, provisional) VALUES(?,?,?,?,?,?,?)", (2, "upi_9", "season", 3900, "claimed", now - 20, 3600)),
        ("INSERT INTO resumes(user_id, filename, text, skills, updated) VALUES(?,?,?,?,?)", (1, "a.pdf", "text", "[]", now)),
        ("INSERT INTO events(ts, kind, visitor, user_id, path) VALUES(?,?,?,?,?)", (now - 10, "pageview", "v1", None, "/Companies")),
        ("INSERT INTO events(ts, kind, visitor, user_id, path) VALUES(?,?,?,?,?)", (now - 86400, "pageview", "v2", 1, "/")),
        ("INSERT INTO events(ts, kind, visitor, user_id, path) VALUES(?,?,?,?,?)", (now - 5, "company_search", "v1", None, "Stripe")),
        ("INSERT INTO events(ts, kind, visitor, user_id, path) VALUES(?,?,?,?,?)", (now - 4, "company_search", "v2", None, "stripe")),
        ("INSERT INTO drives(company, role, deadline, created) VALUES(?,?,?,?)", ("A", "r", "", now)),
        ("INSERT INTO drives(company, role, deadline, created) VALUES(?,?,?,?)", ("B", "r", "2026-12-20", now)),
        ("INSERT INTO drives(company, role, deadline, created) VALUES(?,?,?,?)", ("C", "r", "2026-12-10", now)),
        ("INSERT INTO sessions(token, user_id, expires) VALUES(?,?,?)", ("s1", 1, now + 100)),
        ("INSERT INTO tracker(user_id, job_key, status, note, updated) VALUES(?,?,?,?,?)", (1, "j1", "saved", "first", now)),
    ]
    checks = [
        ("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token=? AND s.expires > ?", ("s1", now)),
        ("SELECT order_id, payment_id, plan, amount, status FROM payments WHERE user_id=? AND status IN ('paid','test_paid','gift') "
         "ORDER BY COALESCE(paid_at, created) DESC LIMIT 20", (1,)),
        ("SELECT order_id, kit IS NOT NULL AS has_kit, COALESCE(provisional, 0) > 0 AS early FROM payments ORDER BY order_id", ()),
        ("SELECT p.order_id, u.email, r.filename FROM payments p JOIN users u ON u.id=p.user_id LEFT JOIN resumes r ON r.user_id=p.user_id ORDER BY p.created", ()),
        ("SELECT id FROM users WHERE google_sub=? OR email=? ORDER BY google_sub IS NULL LIMIT 1", ("g-1", "a@x.test")),
        ("SELECT company FROM drives WHERE deadline='' OR deadline>=? ORDER BY CASE WHEN deadline='' THEN 1 ELSE 0 END, deadline", ("2026-12-01",)),
        ("SELECT LOWER(path) AS name, COUNT(*) AS n FROM events WHERE kind='company_search' AND ts>=? GROUP BY LOWER(path) ORDER BY n DESC LIMIT 10", (0,)),
        (f"SELECT {db.ist_day('ts')} d, COUNT(DISTINCT visitor) n FROM events WHERE kind='pageview' AND ts>=? GROUP BY d ORDER BY d", (0,)),
        ("SELECT COUNT(*), SUM(amount), MIN(created) FROM payments WHERE status='nothing'", ()),
        ("SELECT COUNT(DISTINCT user_id) FROM payments WHERE status='paid' AND created>=?", (0,)),
        ("SELECT order_id, status FROM payments WHERE user_id=? AND order_id LIKE 'upi_%' AND created>?", (2, 0)),
        ("SELECT name, COALESCE(name, email) FROM users WHERE name IS NULL OR name != 'Ann' ORDER BY id", ()),
        ("SELECT u.email, p.plan FROM payments p JOIN users u ON u.id=p.user_id WHERE p.status='created' AND p.created BETWEEN ? AND ? "
         "AND NOT EXISTS (SELECT 1 FROM payments q WHERE q.user_id=p.user_id AND q.created>=p.created AND q.status IN ('paid','claimed'))", (0, now)),
        ("SELECT DISTINCT user_id FROM payments WHERE amount > 0 ORDER BY user_id", ()),
        ("SELECT id, email FROM users WHERE id NOT IN (1, 3)", ()),
    ]
    writes = [
        ("UPDATE users SET pro_until=(CASE WHEN pro_until > ? THEN pro_until ELSE ? END) + ? WHERE id=? RETURNING pro_until", (now, now, 100, 1)),
        ("UPDATE users SET pro_until=(CASE WHEN pro_until > ? THEN pro_until ELSE ? END) + ? WHERE id=? RETURNING pro_until", (now, now, 100, 2)),
        ("UPDATE payments SET status='paid', paid_at=? WHERE order_id=? AND status IN ('created','claimed') RETURNING user_id, plan", (now, "o2")),
        ("UPDATE payments SET status='paid', paid_at=? WHERE order_id=? AND status IN ('created','claimed') RETURNING user_id, plan", (now, "o2")),
        ("UPDATE users SET ref_paid=COALESCE(ref_paid, 0) + 1 WHERE id=? AND COALESCE(ref_paid, 0) < ? RETURNING id", (1, 1)),
        ("UPDATE users SET ref_paid=COALESCE(ref_paid, 0) + 1 WHERE id=? AND COALESCE(ref_paid, 0) < ? RETURNING id", (1, 1)),
        ("INSERT INTO tracker(user_id, job_key, status, title, company, url, note, updated) VALUES(?,?,?,?,?,?,?,?) "
         "ON CONFLICT(user_id, job_key) DO UPDATE SET status=excluded.status, updated=excluded.updated, note=COALESCE(excluded.note, tracker.note)",
         (1, "j1", "applied", "T", "C", "u", None, now + 1)),
        ("INSERT OR IGNORE INTO seen(user_id, job_key) VALUES(?,?)", (1, "j1")),
        ("INSERT OR IGNORE INTO seen(user_id, job_key) VALUES(?,?)", (1, "j1")),
        ("INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", ("x", "1")),
        ("INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", ("x", "2")),
        ("DELETE FROM sessions WHERE token=? RETURNING user_id", ("s1",)),
        ("DELETE FROM sessions WHERE token=? RETURNING user_id", ("s1",)),
        ("UPDATE users SET name=? WHERE email=?", ("Bea", "b@x.test")),
    ]
    norm = lambda rows: [tuple(round(v, 3) if isinstance(v, float) else v for v in tuple(r)) for r in rows]
    for sql, args in seed:
        lite.execute(sql, args), mongo.execute(sql, args)
    for sql, args in checks + writes:
        a, b = lite.execute(sql, args), mongo.execute(sql, args)
        ra, rb = norm(a.fetchall()), norm(b.fetchall())
        assert ra == rb, f"\n{sql}\n sqlite {ra}\n mongo  {rb}"
        if sql.startswith(("UPDATE", "DELETE")) and "RETURNING" not in sql:
            assert a.rowcount == b.rowcount, (sql, a.rowcount, b.rowcount)
    for sql in ["SELECT * FROM users ORDER BY id", "SELECT * FROM tracker", "SELECT * FROM seen", "SELECT * FROM meta",
                "SELECT order_id, status, paid_at IS NOT NULL FROM payments ORDER BY id"]:
        assert norm(lite.execute(sql).fetchall()) == norm(mongo.execute(sql).fetchall()), sql
    try:
        mongo.execute("INSERT INTO users(email, name, pw_hash, created) VALUES(?,?,?,?)", ("a@x.test", "", "h", now))
        raise AssertionError("a second account with the same email went in")
    except sqlmongo.IntegrityError:
        pass


def test_the_job_refresh_upsert_keeps_saved_text_and_fills_new_rows():
    lite, mongo = _pair()
    sql = """INSERT INTO jobs(key, source, id, title, company, location, url, description, posted, seniority, skills,
                              min_years, first_seen, last_seen, extra)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(key) DO UPDATE SET
                 title=excluded.title, posted=excluded.posted, last_seen=excluded.last_seen, extra=excluded.extra,
                 description=CASE WHEN excluded.description != '' THEN excluded.description ELSE jobs.description END,
                 min_years=CASE WHEN excluded.description != '' THEN excluded.min_years ELSE jobs.min_years END"""
    first = [(f"k{i}", "Greenhouse", str(i), f"T{i}", "Co", "NY", "u", f"text {i}", "2026-12-01", "", "[]", i, 1.0, 1.0, "{}") for i in range(5)]
    again = [(f"k{i}", "Greenhouse", str(i), f"T{i}b", "Co", "NY", "u", "" if i % 2 else f"new {i}", "2026-12-02", "", "[]", 9, 2.0, 2.0, "{}")
             for i in range(3, 8)]
    for c in (lite, mongo):
        c.executemany(sql, first)
        c.executemany(sql, again)
    q = "SELECT key, title, description, min_years, first_seen, last_seen, md5(description) FROM jobs ORDER BY key"
    assert [tuple(r) for r in lite.execute(q)] == [tuple(r) for r in mongo.execute(q)]
    row = dict(mongo.execute("SELECT * FROM jobs WHERE key='k3'").fetchone())
    assert row["description"] == "text 3" and row["min_years"] == 3 and row["first_seen"] == 1.0 and row["title"] == "T3b", row


def test_big_upserts_go_in_small_batches_and_a_dropped_connection_is_retried():
    """Atlas's free tier closed the connection on a 1,000-job batch (each job's text sits in its update several times)."""
    from pymongo.errors import AutoReconnect

    class Res:
        def __init__(self, n):
            self.upserted_count = n

    class Coll:
        def __init__(self):
            self.batches, self.fail_once = [], True

        def bulk_write(self, reqs, ordered=True, **kw):
            if self.fail_once:
                self.fail_once = False
                raise AutoReconnect("connection closed")
            self.batches.append(len(reqs))
            return Res(len(reqs))

    conn = sqlmongo.MongoConn.__new__(sqlmongo.MongoConn)
    conn.client, conn._session = object(), None          # not mongomock: the real batching path
    slept, real_sleep = [], sqlmongo._sleep
    sqlmongo._sleep = slept.append
    try:
        coll = Coll()
        text = "x" * 50_000
        ops = [({"key": f"k{i}"}, [{"$set": {"description": text, "n": i}}]) for i in range(450)]
        assert conn._bulk(coll, ops) == 450
    finally:
        sqlmongo._sleep = real_sleep
    assert sum(coll.batches) == 450 and max(coll.batches) * 50_000 <= sqlmongo.BULK_BYTES + 50_000, coll.batches
    assert slept == [2], slept
    small = Coll(); small.fail_once = False
    conn._bulk(small, [({"key": f"k{i}"}, [{"$set": {"n": i}}]) for i in range(450)])
    assert small.batches == [200, 200, 50], small.batches


if __name__ == "__main__":
    fails = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print("ok   ", name)
            except Exception as e:  # noqa: BLE001
                fails += 1
                print("FAIL ", name, ":", repr(e)[:3000])
    sys.exit(1 if fails else 0)
