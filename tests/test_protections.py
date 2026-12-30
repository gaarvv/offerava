"""Rate limits every server shares, and what browsers are told they may do with our pages.

    python tests/test_protections.py      (TEST_DB=mongo runs it over the MongoDB layer; with MONGODB_TEST_URI, a real one)
"""
import json
import os
import re
import sys
import tempfile
import threading
import time
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.environ.update(DB_PATH=os.path.join(tempfile.mkdtemp(prefix="oo-guard-"), "a.db"), DISABLE_SCHEDULER="1",
                  MONGODB_URI="", DATABASE_URL="", POSTGRES_URL="", ANTHROPIC_API_KEY="", GEMINI_API_KEY="",
                  CLARITY_ID="", CF_ANALYTICS_TOKEN="", RESEND_API_KEY="")
MONGO = os.environ.get("TEST_DB") == "mongo"
REAL_MONGO = os.environ.get("MONGODB_TEST_URI", "") if MONGO else ""
import db  # noqa: E402
if REAL_MONGO:
    from pymongo import MongoClient  # noqa: E402
    CLIENT = MongoClient(REAL_MONGO)
elif MONGO:
    import mongomock  # noqa: E402
    CLIENT = mongomock.MongoClient()
if MONGO:
    NAME = f"bestfit_test_guard_{os.getpid()}"
    db.use_mongo(CLIENT, NAME)

from fastapi import HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import guard  # noqa: E402
import server  # noqa: E402

web = TestClient(server.app)
STATIC = ROOT / "static"


def another_server():
    """What a second Vercel instance has: the same database, and none of this one's memory."""
    guard._attempts.clear()


def refused(*a, **k) -> HTTPException | None:
    try:
        guard.rate_limit(*a, **k)
    except HTTPException as e:
        return e


def fresh():
    another_server()
    db.conn().execute("DELETE FROM rate_limits")
    while time.time() % 600 > 595:  # not across the end of a slot
        time.sleep(1)


def test_the_count_is_shared_between_servers():
    fresh()
    for _ in range(5):
        another_server()
        assert refused("t:1.2.3.4", limit=5) is None
    another_server()
    e = refused("t:1.2.3.4", limit=5)
    assert e and e.status_code == 429 and 1 <= int(e.headers["Retry-After"]) <= 601
    assert refused("t:5.6.7.8", limit=5) is None, "someone else is not affected"


def test_busy_routes_stay_out_of_the_database():
    fresh()
    for _ in range(3):
        assert refused("find:1.2.3.4", limit=3, shared=False) is None
    assert refused("find:1.2.3.4", limit=3, shared=False)
    assert db.conn().execute("SELECT COUNT(*) AS n FROM rate_limits").fetchone()["n"] == 0


def test_no_address_or_email_is_stored_and_old_counts_go():
    fresh()
    refused("login:ana@uni.test")
    rows = [dict(r) for r in db.conn().execute("SELECT * FROM rate_limits").fetchall()]
    assert len(rows) == 1 and rows[0]["n"] == 1 and "ana" not in json.dumps(rows)
    guard.sweep()
    assert db.conn().execute("SELECT COUNT(*) AS n FROM rate_limits").fetchone()["n"] == 1, "still counting"
    db.conn().execute("UPDATE rate_limits SET until=?", (time.time() - 1,))
    guard.sweep()
    assert db.conn().execute("SELECT COUNT(*) AS n FROM rate_limits").fetchone()["n"] == 0


def test_without_the_database_this_server_still_counts():
    fresh()
    real, guard._count = guard._count, lambda *a: (_ for _ in ()).throw(db.DatabaseDown("down"))
    try:
        assert [refused("t:down", limit=2) is None for _ in range(3)] == [True, True, False]
    finally:
        guard._count = real


def test_simultaneous_requests_are_all_counted():
    if MONGO and not REAL_MONGO:
        return print("   (needs a real MongoDB: mongomock isn't atomic)")
    fresh()
    seen, gate, end = [], threading.Barrier(20), time.time() + 600

    def go():
        gate.wait()
        for _ in range(5):
            seen.append(guard._count("race", end))
    ts = [threading.Thread(target=go) for _ in range(20)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert sorted(seen) == list(range(1, 101)), f"{len(seen)} counted, up to {max(seen, default=0)}"


def test_a_table_added_later_gets_its_unique_index():
    if not MONGO:
        return
    import sqlmongo
    tables, indexes = sqlmongo.parse_schema(db.SCHEMA, db.MIGRATIONS)
    before = {k: v for k, v in tables.items() if k not in ("ai_spend", "rate_limits")}
    name = NAME + "_older"
    try:
        for t in (before, tables):
            sqlmongo._indexed.clear()
            sqlmongo.MongoConn(CLIENT, name, t, indexes)
            assert ("ai_spend_pk" in CLIENT[name]["ai_spend"].index_information()) == (t is tables)
    finally:
        CLIENT.drop_database(name)


def test_whose_address_counts():
    def req(host, **headers):
        return SimpleNamespace(headers={k.replace("_", "-"): v for k, v in headers.items()}, client=SimpleNamespace(host=host))
    was = guard.ON_VERCEL
    try:
        guard.ON_VERCEL = True
        assert guard.client_ip(req("10.0.0.1", x_real_ip="203.0.113.9")) == "203.0.113.9"
        guard.ON_VERCEL = False
        assert guard.client_ip(req("10.0.0.1", x_real_ip="203.0.113.9")) == "10.0.0.1", "anyone can send this header"
    finally:
        guard.ON_VERCEL = was
    assert guard.client_ip(req("2001:db8:1:2:aaaa::1")) == guard.client_ip(req("2001:db8:1:2:bbbb::9")) == "2001:db8:1:2::/64"
    assert guard.client_ip(req("::ffff:203.0.113.9")) == "203.0.113.9"


def test_one_address_cannot_try_password_after_password():
    fresh()
    codes = []
    for i in range(61):  # a different account each time, a different server each time
        another_server()
        codes.append(web.post("/api/login", json={"email": f"a{i}@uni.test", "password": "wrong-password"}).status_code)
    assert codes[:60] == [401] * 60 and codes[60] == 429, codes


PAGES = ["/", "/start", "/companies", "/my-jobs", "/legal", "/jobs", "/jobs/visa-sponsorship-jobs", "/h1b", "/nope"]


def test_every_answer_has_the_headers_and_every_page_the_policy():
    paths = PAGES + ["/api/config", "/api/me", "/static/app.js", "/robots.txt", "/api/nope"]
    for p in paths:
        r = web.get(p)
        for k, v in guard.HEADERS.items():
            assert r.headers.get(k) == v, (p, k, r.headers.get(k))
        assert ("content-security-policy" in r.headers) == r.headers["content-type"].startswith("text/html"), p


def test_the_pages_own_scripts_are_allowed_and_no_others():
    import base64
    import hashlib
    slug = re.search(r'href="(/h1b/[a-z0-9-]+)"', web.get("/h1b").text).group(1)
    for p in PAGES + [slug]:
        r = web.get(p)
        csp = r.headers["content-security-policy"]
        script = next(d for d in csp.split("; ") if d.startswith("script-src"))
        assert "unsafe" not in script, script
        for s in guard.inline_scripts(r.text):
            h = base64.b64encode(hashlib.sha256(s.encode()).digest()).decode()
            assert f"'sha256-{h}'" in script, f"{p}: this script would be blocked: {s[:80]}"
        assert not re.search(r"<[a-z][^>]*\son[a-z]+=", re.sub(r"<script.*?</script>", "", r.text, flags=re.S)), p
    assert '"config"' in re.search(r'<script type="application/json" id="boot">(.*?)</script>', web.get("/").text).group(1)


def test_no_script_in_the_app_needs_what_the_policy_refuses():
    for f in STATIC.glob("*.js"):
        s = f.read_text(encoding="utf-8")
        assert not re.search(r"""<[a-z][^>`]*\son(click|submit|load|error|change|input)=["']""", s), f"{f.name}: inline handler"
        assert not re.search(r"\beval\(|new Function\(", s), f.name


def test_files_from_other_hosts_are_named_in_full_and_hashed():
    code = "".join((STATIC / f).read_text(encoding="utf-8") for f in ("index.html", "app.js"))
    for url in guard.CDN_SCRIPTS + guard.CDN_STYLES:
        near = code.find(url)
        if near < 0:
            base, file = url.split("5.65.16/")
            assert f"'{base}5.65.16/'" in code, url
            near = code.index(f"CM_BASE + '{file}'")
        assert re.search(r"sha384-[A-Za-z0-9+/]{64}", code[near:near + 250]), f"no hash for {url}"
    for url in re.findall(r"https://(?:cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com)/[^'\"]+\.(?:js|css)", code):
        assert url in guard.CDN_SCRIPTS + guard.CDN_STYLES, f"{url} would be blocked"


def test_vercel_gives_static_files_the_same_headers():
    rules = json.loads((ROOT / "vercel.json").read_text(encoding="utf-8"))["headers"]
    rule = next(r for r in rules if r["source"] == "/static/(.*)" and "has" not in r)
    assert {h["key"]: h["value"] for h in rule["headers"]} == guard.HEADERS


if __name__ == "__main__":
    fails = 0
    try:
        for name, fn in list(globals().items()):
            if name.startswith("test_") and callable(fn):
                try:
                    fn()
                    print("ok  ", name)
                except Exception as ex:  # report every test, then fail the run
                    fails += 1
                    import traceback
                    traceback.print_exc()
                    print(f"FAIL {name}: {ex!r}")
    finally:
        if REAL_MONGO:
            CLIENT.drop_database(NAME)
    sys.exit(1 if fails else 0)
