"""tools/to_mongo.py: copying the Postgres (here: SQLite) data into MongoDB, and merging a second database into it.

    python tests/test_to_mongo.py
"""
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
_tmp = tempfile.mkdtemp(prefix="oo-copy-")
os.environ.update(DB_PATH=os.path.join(_tmp, "unused.db"), DISABLE_SCHEDULER="1")

import mongomock  # noqa: E402

import db  # noqa: E402
import to_mongo  # noqa: E402

T = 1_765_000_000.0


def _source(name, fill) -> str:
    db.DB_PATH = Path(_tmp) / name
    c = db._sqlite()
    fill(c)
    c.close()
    return str(db.DB_PATH)


def _live(c):
    """The live database (Render): two people, a payment, events, a tracker row, a resume, jobs."""
    c.execute("INSERT INTO users(id, email, name, pw_hash, created, pro_until, verified) VALUES "
              "(1, 'ana@x.test', 'Ana', 'h-ana-new', ?, 0, 0), (2, 'raj@x.test', 'Raj', 'h-raj', ?, ?, 1)",
              (T + 500, T, T + 86400 * 30))
    c.execute("INSERT INTO sessions VALUES ('s-ana-new', 1, ?), ('s-raj', 2, ?)", (T + 9e6, T + 9e6))
    c.execute("INSERT INTO resumes(user_id, filename, text, updated) VALUES (1, 'ana2.pdf', 'Ana new', ?)", (T + 600,))
    c.execute("INSERT INTO payments(id, user_id, order_id, plan, amount, status, created) VALUES "
              "(1, 2, 'dodo_1', 'month', 1900, 'paid', ?)", (T,))
    c.execute("INSERT INTO events(id, ts, kind, user_id) VALUES (1, ?, 'signup', 1), (2, ?, 'signup', 2), "
              "(3, ?, 'view', NULL)", (T + 500, T, T + 1))
    c.execute("INSERT INTO tracker(user_id, job_key, status, updated) VALUES (1, 'j1', 'saved', ?)", (T + 700,))
    c.execute("INSERT INTO jobs(key, title, company, description, first_seen, last_seen) VALUES "
              "('j1', 'Engineer', 'Northwind', 'new text', ?, ?), ('j2', 'Analyst', 'Contoso', 'd', ?, ?)",
              (T, T + 1000, T, T + 1000))
    c.execute("INSERT INTO searches(key, prefs, created) VALUES ('q', '{}', ?)", (T,))
    c.execute("INSERT INTO meta VALUES ('h1b_year', '2026')")


def _old(c):
    """The old database (Neon), from before the outage: Ana signed up there first (another id, Pro, an older
    resume); Lee only exists here, under an id the live database gave to someone else; Lee invited Ana."""
    c.execute("INSERT INTO users(id, email, name, pw_hash, created, pro_until, verified, google_sub) VALUES "
              "(7, 'ana@x.test', 'Ana', 'h-ana-old', ?, ?, 1, 'g-ana'), (2, 'lee@x.test', 'Lee', 'h-lee', ?, 0, 1, NULL)",
              (T - 9000, T + 86400 * 60, T - 9500))
    c.execute("UPDATE users SET referred_by = 2 WHERE id = 7")
    c.execute("INSERT INTO sessions VALUES ('s-ana-old', 7, ?), ('s-lee', 2, ?), ('s-ghost', 99, ?)",
              (T + 9e6, T + 9e6, T + 9e6))
    c.execute("INSERT INTO resumes(user_id, filename, text, updated) VALUES (7, 'ana1.pdf', 'Ana old', ?), "
              "(2, 'lee.pdf', 'Lee', ?)", (T - 8000, T - 9000))
    c.execute("INSERT INTO payments(id, user_id, order_id, plan, amount, status, created) VALUES "
              "(1, 7, 'rzp_1', 'season', 3900, 'paid', ?), (2, 99, 'rzp_2', 'sprint', 1200, 'paid', ?), "
              "(3, 2, 'dodo_1', 'month', 1900, 'paid', ?)", (T - 8000, T - 8500, T - 100))
    c.execute("INSERT INTO events(id, ts, kind, user_id) VALUES (1, ?, 'signup', 7), (2, ?, 'signup', 2)",
              (T - 9000, T - 9500))
    c.execute("INSERT INTO tracker(user_id, job_key, status, updated) VALUES (7, 'j1', 'applied', ?), "
              "(2, 'j2', 'saved', ?)", (T + 900, T - 60))
    c.execute("INSERT INTO jobs(key, title, company, description, first_seen, last_seen) VALUES "
              "('j1', 'Engineer', 'Northwind', 'old text', ?, ?), ('j0', 'Gone', 'Litware', 'd', ?, ?)",
              (T - 9e5, T - 5e5, T - 9e5, T - 9e5))
    c.execute("INSERT INTO meta VALUES ('h1b_year', '2025')")


def _copy(client, name, specs, apply=True):
    tg = to_mongo.Target(client, name, apply)
    out = []
    for spec in specs:
        src = to_mongo.Source(spec)
        try:
            out.append(to_mongo.Copier(tg).run(src))
        finally:
            src.close()
    return out


def _all(mdb, coll, key):
    return {d[key] if isinstance(key, str) else tuple(d[k] for k in key): d for d in mdb[coll].find({}, {"_id": 0})}


def test_a_dry_run_writes_nothing():
    client = mongomock.MongoClient()
    live = _source("live1.db", _live)
    (rep,) = _copy(client, "dry", [live], apply=False)
    assert rep["users"]["new"] == 2 and rep["jobs"]["new"] == 2, rep
    assert client["dry"].list_collection_names() == [], client["dry"].list_collection_names()


def test_copy_then_merge_the_old_database():
    client = mongomock.MongoClient()
    live, old = _source("live2.db", _live), _source("old2.db", _old)
    first, second = _copy(client, "bf", [live, old])
    mdb = client["bf"]
    assert first["users"] == {"read": 2, "new": 2, "same email": 0, "updated": 0, "new id": 0}, first["users"]
    assert "searches" not in mdb.list_collection_names() or mdb["searches"].count_documents({}) == 0

    users = _all(mdb, "users", "email")
    assert set(users) == {"ana@x.test", "raj@x.test", "lee@x.test"}, users
    ana, lee = users["ana@x.test"], users["lee@x.test"]
    assert ana["id"] == 1 and ana["pw_hash"] == "h-ana-new", ana          # the live account and password stay
    assert ana["pro_until"] == T + 86400 * 60 and ana["verified"] == 1      # Pro and verification from the old one
    assert ana["created"] == T - 9000 and ana["google_sub"] == "g-ana"
    assert lee["id"] not in (1, 2, 7) and ana["referred_by"] == lee["id"], (lee, ana)
    assert all(u["__v"] == 1 for u in users.values())

    sessions = _all(mdb, "sessions", "token")
    assert sessions["s-ana-old"]["user_id"] == 1 and sessions["s-lee"]["user_id"] == lee["id"]
    assert "s-ghost" not in sessions                                         # its account no longer exists
    resumes = _all(mdb, "resumes", "user_id")
    assert resumes[1]["text"] == "Ana new" and resumes[lee["id"]]["text"] == "Lee"   # the newer resume wins
    pays = _all(mdb, "payments", "order_id")
    assert set(pays) == {"dodo_1", "rzp_1", "rzp_2"} and pays["dodo_1"]["user_id"] == 2   # same order: copied once
    assert pays["rzp_1"]["user_id"] == 1 and pays["rzp_2"]["user_id"] is None
    assert len({p["id"] for p in pays.values()}) == 3
    tracker = _all(mdb, "tracker", ("user_id", "job_key"))
    assert tracker[(1, "j1")]["status"] == "applied" and (lee["id"], "j2") in tracker     # the later update wins
    jobs = _all(mdb, "jobs", "key")
    assert jobs["j1"]["description"] == "new text" and "j0" in jobs        # the fresher job row stays
    assert mdb["meta"].find_one({"k": "h1b_year"})["v"] == "2026"
    assert mdb["events"].count_documents({}) == 5 and len(mdb["events"].distinct("id")) == 5
    assert second["users"]["same email"] == 1 and second["users"]["new id"] == 1, second["users"]

    # Again, both: everything is recognised, nothing doubles
    again = _copy(client, "bf", [live, old])
    for rep in again:
        for name, r in rep.items():
            assert r.get("new", 0) == 0 and r.get("newer kept", 0) == 0, (name, r)
    assert mdb["events"].count_documents({}) == 5 and mdb["payments"].count_documents({}) == 3

    # The app on the copied data: a new account and a new payment continue after the copied ids
    c = db._mongo(client=client, dbname="bf")
    uid = c.execute("INSERT INTO users(email, name, pw_hash, created) VALUES(?,?,?,?) RETURNING id",
                    ("new@x.test", "New", "h", T)).fetchone()["id"]
    assert uid > max(u["id"] for u in users.values()), uid
    c.execute("INSERT INTO payments(user_id, order_id, plan, amount, status, created) VALUES(?,?,?,?,?,?)",
              (uid, "dodo_9", "sprint", 1200, "created", T))
    assert c.execute("SELECT id FROM payments WHERE order_id='dodo_9'").fetchone()["id"] == 4
    row = c.execute("SELECT u.email, COUNT(p.id) AS n FROM users u LEFT JOIN payments p ON p.user_id = u.id "
                    "WHERE u.id = 1 GROUP BY u.email").fetchone()
    assert row["email"] == "ana@x.test" and row["n"] == 1, dict(row)


if __name__ == "__main__":
    fails = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"ok   {name}")
            except Exception as e:  # noqa: BLE001
                fails += 1
                import traceback
                traceback.print_exc()
                print(f"FAIL {name}: {e!r}")
    sys.exit(1 if fails else 0)
