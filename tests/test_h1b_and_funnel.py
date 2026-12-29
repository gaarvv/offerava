"""H-1B history pages and the admin funnel. Runs on a throwaway SQLite file, never data/ or production.

    python tests/test_h1b_and_funnel.py      (or: python -m pytest tests)
"""
import ast
import os
import re
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
_tmp = tempfile.mkdtemp(prefix="oo-test-")
os.environ.update(DB_PATH=os.path.join(_tmp, "test.db"), DISABLE_SCHEDULER="1", ADMIN_EMAILS="boss@offerava.test")
if os.environ.get("TEST_DB") == "mongo":  # the same tests over the MongoDB layer (sqlmongo.py)
    import mongomock  # noqa: E402
    import db  # noqa: E402
    if os.environ.get("MONGODB_TEST_URI"):
        from pymongo import MongoClient  # noqa: E402
        _mc = MongoClient(os.environ["MONGODB_TEST_URI"])
        for _c in _mc["bestfit_test_funnel"].list_collection_names():  # Atlas app users may not drop a database
            _mc["bestfit_test_funnel"].drop_collection(_c)
    else:
        _mc = mongomock.MongoClient()
    db.use_mongo(_mc, "bestfit_test_funnel")

import growth  # noqa: E402
import h1b  # noqa: E402
import livesearch  # noqa: E402
import server  # noqa: E402


# ----------------------------------------------------------------------------- the data build
def test_aliases_list_each_company_once():
    """A repeated key in the ALIASES literal silently replaces the first (it once pulled ADOBE ASSOCIATES into Adobe)."""
    tree = ast.parse((ROOT / "tools" / "h1b_build.py").read_text(encoding="utf-8"))
    node = next(n.value for n in tree.body if isinstance(n, ast.Assign) and getattr(n.targets[0], "id", "") == "ALIASES")
    keys = [k.value for k in node.keys]
    assert len(keys) == len(set(keys)), sorted({k for k in keys if keys.count(k) > 1})


def test_adobe_counts_only_adobe():
    assert all(n.startswith("ADOBE") and "ASSOCIATES" not in n for n in h1b.full("Adobe")["legal_names"])


# ----------------------------------------------------------------------------- the pages
def test_company_pages_quote_the_year_the_approvals_are_from():
    """The listing ranks a company by its latest year WITH approvals; the page must answer from that same year."""
    for slug, c in growth.h1b_companies().items():
        page = growth.render_h1b_company(slug)
        lead = re.search(r'<p class="lead">(.*?)</p>', page).group(1)
        assert "approved 0 new" not in lead, slug
        assert f"in fiscal {c['fy']}" in lead, (slug, lead)
        assert f"in FY{c['fy']}" in re.search(r"<title>(.*?)</title>", page).group(1), slug


def test_older_records_are_labelled_with_their_year():
    idx = growth.render_h1b_index()
    for slug, c in growth.h1b_companies().items():
        if c["fy"] != h1b.LATEST_FY:
            assert re.search(rf'href="/h1b/{slug}">[^<]+</a></th><td>[\d,]+ <small>\(FY{c["fy"]}\)', idx), slug


def test_counts_of_one_read_as_one():
    assert growth._n(1, "new H-1B petition") == "1 new H-1B petition"
    assert growth._n(1200, "new H-1B petition") == "1,200 new H-1B petitions"


def test_headings_state_history_not_a_promise():
    """Statement headings and link labels say 'H-1B approvals' or 'track record'; 'sponsors' stays in question form."""
    for slug in ("visa-sponsorship-jobs", "visa-sponsorship-jobs-new-york"):
        cat = growth.categories()[slug]
        assert "sponsor" not in (cat["h1"] + cat["label"]).lower(), cat["h1"]
    page = growth.render_page("visa-sponsorship-jobs")
    assert "Who sponsors" not in page and ">Visa sponsors<" not in page


# ----------------------------------------------------------------------------- namesakes
def test_ambiguous_names_need_the_companys_own_board():
    rec = h1b.record("Mercury")
    assert rec, "Mercury is expected in the USCIS data"
    assert h1b.for_job(SimpleNamespace(company="Mercury", source="Adzuna")) is None  # an aggregator's "Mercury"
    assert h1b.for_job(SimpleNamespace(company="Mercury", source="Ashby")) == rec    # Mercury's own board
    assert h1b.for_job(SimpleNamespace(company="Stripe", source="Adzuna")) == h1b.record("Stripe")


def test_every_live_source_counts_as_an_aggregator():
    assert set(livesearch.LIVE_SOURCES) <= h1b.AGGREGATORS


# ----------------------------------------------------------------------------- the funnel
def test_funnel_counts_people_once_and_credits_first_touch():
    db, now = server.conn(), time.time()

    def ev(kind, visitor="", user_id=None, utm="", ref=""):
        db.execute("INSERT INTO events(ts, kind, visitor, user_id, path, ref, utm) VALUES(?,?,?,?,?,?,?)",
                   (now - 60, kind, visitor, user_id, "/", ref, utm))

    def user(email):
        return db.execute("INSERT INTO users(email, name, pw_hash, created) VALUES(?,?,?,?) RETURNING id",
                          (email, "", "x", now - 30)).fetchone()[0]

    maya, boss, qa = user("maya@uni.test"), user("boss@offerava.test"), user("qa@example.com")
    # Maya: arrives from an SEO page, uploads as a guest, searches signed in, interviews, pays
    ev("pageview", "v1", utm="seo / jobs")
    ev("resume_upload", "v1", utm="guest")
    ev("search", "v1", maya)
    db.execute("INSERT INTO tracker(user_id, job_key, status, updated) VALUES(?,?,?,?)", (maya, "j1", "interview", now))
    db.execute("INSERT INTO payments(user_id, order_id, plan, amount, status, created) VALUES(?,?,?,?,?,?)",
               (maya, "o1", "month", 900, "paid", now))
    ev("pageview", "v2", ref="reddit.com")                      # a reader who only looked
    ev("pageview", "v3"), ev("search", "v3", boss)              # the admin: left out
    ev("pageview", "v4"), ev("search", "v4", qa)                # a test account: left out

    f = server._funnel(now - 86400)
    steps = {s["key"]: s["n"] for s in f["steps"]}
    assert steps == {"visited": 2, "uploaded": 1, "searched": 1, "signed_up": 1, "ai": 0, "applied": 1,
                     "checkout": 0, "paid": 1}, steps
    ch = {c["name"]: c for c in f["channels"]}
    assert set(ch) == {"seo", "reddit.com"}, ch                # grouped by utm_source, not 'seo / jobs'
    assert ch["seo"]["paid"] == 1 and ch["seo"]["uploaded"] == 1 and ch["reddit.com"]["uploaded"] == 0


# ----------------------------------------------------------------------------- the search palette
def _job(title, company="Acme", *, posted="2026-12-01", min_years=None, location="New York, NY"):
    return SimpleNamespace(key=f"{company}:{title}:{location}", title=title, company=company, posted=posted,
                           url="https://acme.test/jobs/1", location=location, description="", source="Greenhouse",
                           extra={"min_years": min_years})


def _find(jobs, q, **kw):
    real = server._tracked_jobs, server._domain_of
    server._tracked_jobs, server._domain_of = (lambda: jobs), (lambda company, url="": "")
    try:
        return server.find_jobs(SimpleNamespace(client=SimpleNamespace(host="test")), q, **kw)
    finally:
        server._tracked_jobs, server._domain_of = real


def test_find_reads_a_half_typed_word_as_the_start_of_one():
    """'data eng' is someone still typing Data Engineer: Data Center Safety Engineer must not come first."""
    jobs = [_job("Data Center Safety Engineer", posted="2026-12-03"), _job("Senior Backend Engineer, Data", posted="2026-12-03"),
            _job("Software Engineer III - Data Engineering", posted="2026-12-02"), _job("Data Engineer")]
    titles = [j["title"] for j in _find(jobs, "data eng")["jobs"]]
    assert titles[:2] == ["Data Engineer", "Software Engineer III - Data Engineering"], titles


def test_find_puts_a_whole_word_ahead_of_a_longer_one():
    titles = [j["title"] for j in _find([_job("Internal Tools Engineer"), _job("Software Engineer Intern")], "intern")["jobs"]]
    assert titles == ["Software Engineer Intern", "Internal Tools Engineer"], titles


def test_find_needs_every_word_and_lists_an_opening_once():
    jobs = [_job("Data Engineer"), _job("Data Engineer", location="Austin, TX"), _job("Data Analyst"),
            _job("Data Engineer", company="Stripe")]
    r = _find(jobs, "data engineer")
    assert [(j["title"], j["company"]) for j in r["jobs"]] == [("Data Engineer", "Acme"), ("Data Engineer", "Stripe")], r
    assert r["matched"] == 3                                   # openings counted before the repeats collapse
    assert _find(jobs, "d")["jobs"] == [] and _find(jobs, "  ")["jobs"] == []


def test_find_reads_places_and_skills_pages_and_narrows():
    jobs = [_job(f"Data Engineer {i}", company="Stripe") for i in range(30)] + [_job("Data Engineer", company="Austin Labs", location="Austin, TX", min_years=0)]
    r = _find(jobs, "data new york")
    assert r["matched"] == 30 and len(r["jobs"]) == 20, r                    # a place counts, and there's more to come
    more = _find(jobs, "data new york", offset=20)["jobs"]
    assert len(more) == 10 and not {j["key"] for j in more} & {j["key"] for j in r["jobs"]}
    assert [j["company"] for j in _find(jobs, "data engineer", newgrad=True)["jobs"]] == ["Austin Labs"]
    # a new grad role that names no number of years still says who it's for: the page words it from the level
    assert all(j["min_years"] == 0 or j["level"] in ("intern", "fresher") for j in _find(jobs, "data engineer", newgrad=True)["jobs"])
    assert {j["company"] for j in _find(jobs, "data engineer", record=True)["jobs"]} == {"Stripe"}
    # typed as the title of one posting and the place of another: the title comes first
    assert _find([_job("Data Engineer", location="Austin, TX"), _job("Austin Programme Lead")], "austin")["jobs"][0]["title"] == "Austin Programme Lead"


def test_every_employer_uscis_lists_is_on_the_companies_page():
    from fastapi.testclient import TestClient
    import employers
    assert employers.count() > 100_000
    c = TestClient(server.app)
    first = c.get("/api/companies").json()
    assert first["matched"] > employers.count() - 2000 and len(first["companies"]) == 60, first["matched"]
    # the pages join up: nothing twice, and the last one ends the list
    seen = []
    for off in range(0, 600, 60):
        seen += [(x["name"], x.get("state"), x.get("city")) for x in c.get(f"/api/companies?offset={off}").json()["companies"]]
    assert len(seen) == 600 == len(set(seen))
    end = c.get(f"/api/companies?offset={first['matched'] - 1}").json()["companies"]
    assert len(end) == 1 and not c.get(f"/api/companies?offset={first['matched']}").json()["companies"]
    # a company we read has its own card, so its legal names aren't listed again; typed, they find that card
    names = [x["name"] for x in c.get("/api/companies?q=google").json()["companies"]]
    assert names[0] == "Google" and "Google LLC" not in names, names[:4]
    assert "Amazon" in [x["name"] for x in c.get("/api/companies?q=amazon development center").json()["companies"]]
    # one we don't read is found by name, with USCIS's numbers and where it is
    x = c.get("/api/companies?q=infosys").json()["companies"][0]
    assert x["name"] == "Infosys Limited" and x["state"] == "TX" and x["h1b"]["new"] > 1000 and len(x["years"]) == 5, x
    assert not x["tracked"] and x["jobs"] == 0
    here = c.get("/api/companies?loc=Chicago&industry=Health care").json()
    assert here["matched"] > 50 and all(e["industry"] == "Health care" for e in here["companies"] if not e.get("listed")), here["matched"]


def test_the_directory_sorts_a_typed_name_by_how_well_it_fits():
    import employers
    got = [employers.row(i)["name"] for i in employers.find("deloitte")[:3]]
    assert got and all("deloitte" in n.lower() for n in got), got
    assert not employers.find("zzqx nobody")
    assert employers.words("AT&T Services, Inc.") == "at t services inc"
    r = employers.row(0)
    assert r["h1b"]["new"] == r["years"][0]["new"] and [y["fy"] for y in r["years"]] == sorted(employers.years(), reverse=True)


def test_company_counts_are_worked_out_once_per_pool():
    """The palette asks /api/companies every few keystrokes; counting the whole pool each time took 0.6 s."""
    pool = [_job("Data Engineer", company="Stripe"), _job("Designer", company="Stripe", location="Remote")]
    seen = []
    real = server.jobstore.pool_all, server._tracked_jobs
    server.jobstore.pool_all = lambda: pool
    server._tracked_jobs = lambda: seen.append(1) or pool
    try:
        server._co_counts.clear()
        counts, places, names = server._company_counts("")
        k = server.companies.key("Stripe")
        assert counts[k]["all"] == 2 and names[k] == "Stripe" and places["Remote"] == 1, (counts, places)
        assert server._company_counts("") is server._company_counts("") and len(seen) == 1
        server._company_counts("Nowhere"), server._company_counts("Nowhere")
        assert len(seen) == 3                                  # a place the page doesn't offer is never kept
        pool = list(pool)                                      # the next refresh brings a new pool: counted again
        server._company_counts("")
        assert len(seen) == 4
    finally:
        server.jobstore.pool_all, server._tracked_jobs = real
        server._co_counts.clear()


# ----------------------------------------------------------------------------- the database's traffic, and outages
def test_refresh_and_cold_starts_leave_the_postings_text_in_the_database():
    """Every Vercel cold start read every posting's text (about 50 MB) until Neon's free plan ran out of transfer
    (2026-12-07). The pool now loads without it and reads one when its job is opened; a refresh compares by
    fingerprint and keeps what was read from a text its board didn't send again."""
    import json
    import jobstore
    from sources import Job
    today = time.strftime("%Y-%m-%d")
    hybrid = "We work hybrid, three days a week in our New York office. No experience required. " * 3
    remote = "You need 3+ years of experience with Python. We are unable to sponsor visas for this role. " * 3

    def boards(again):
        a = Job("Greenhouse", "t1", "Software Engineer", "Northwind", "New York, NY", "https://nw.test/1", hybrid, today)
        b = Job("Workday", "t2", "Backend Engineer", "Northwind", "Remote - US", "https://nw.test/2", "" if again else remote, today)
        if again:
            b.extra["detail"] = ("workday", "x")  # this time its board sends no text: the saved one stands
        return [a, b]

    cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
    rows = lambda: {r["key"]: dict(r) for r in server.conn().execute("SELECT * FROM jobs WHERE company='Northwind'")}
    real = jobstore.fetch_boards, jobstore.fill_details
    try:
        jobstore.fill_details = lambda need, deadline: 0
        jobstore.fetch_boards = lambda cfg: boards(False)
        jobstore.refresh(cfg, linkedin=False, budget=60)
        first = rows()
        jobstore.fetch_boards = lambda cfg: boards(True)
        jobstore.refresh(cfg, linkedin=False, budget=60)
        second = rows()
    finally:
        jobstore.fetch_boards, jobstore.fill_details = real
    b1, b2 = first["Workday:t2"], second["Workday:t2"]
    assert b2["description"] == remote and b2["skills"] == b1["skills"] and b2["min_years"] == b1["min_years"] == 3, b2
    assert json.loads(b2["extra"]) == json.loads(b1["extra"]) and json.loads(b1["extra"])["sponsor"] == "no", (b1, b2)

    jobstore._pool = None                                   # a cold start: from the copy the refresh saved
    assert jobstore._pool_rows(jobstore.get_meta("last_refresh")).__class__ is list
    pool = {j.key: j for j in jobstore.pool_all()}
    a = pool["Greenhouse:t1"]
    assert a.description == "" and a.extra["dlen"] == len(hybrid)
    assert livesearch.workplace(a) == "hybrid"                # read from the text when it was saved
    assert jobstore.get("Greenhouse:t1").description == hybrid  # the text, once the job is opened


def test_a_database_outage_keeps_the_home_page_up():
    """Neon refusing connections took every page down with it, the home page included."""
    from fastapi.testclient import TestClient
    import db
    import jobstore

    def down():
        raise db.DatabaseDown("quota")
    real = jobstore.pool_all
    jobstore.pool_all = down
    try:
        c = TestClient(server.app)
        home = c.get("/")
        assert home.status_code == 200 and home.headers["cache-control"] == "no-store", home.headers
        api = c.get("/api/companies?q=stripe")
        assert api.status_code == 503 and "Nothing you saved is lost" in api.json()["detail"], api.text
    finally:
        jobstore.pool_all = real


# ----------------------------------------------------------------------------- the landing page's orbit
def test_the_orbit_links_each_card_to_the_employers_own_posting():
    """Each card in the landing page's 3D orbit is a link, and the page says it goes to the employer's own site: so the
    sample carries each posting's address and key, and leaves out the remote-job boards, which link to their copy."""
    from fastapi.testclient import TestClient
    from sources import Job
    today = time.strftime("%Y-%m-%d")
    text = "Build React and TypeScript features over Python REST APIs and PostgreSQL on AWS. " * 4
    own = Job("Greenhouse", "o1", "Software Engineer", "Northwind", "New York, NY",
              "https://boards.greenhouse.io/northwind/jobs/1", text, today)
    board = Job("RemoteOK", "o2", "Software Engineer", "Southwind", "Remote", "https://remoteok.com/remote-jobs/2", text, today)
    real = server.jobstore.pool, server.jobstore.pool_all, server.jobstore.left_out
    server.jobstore.pool = server.jobstore.pool_all = lambda: [own, board]
    server.jobstore.left_out = lambda: {}
    try:
        jobs = TestClient(server.app).get("/api/sample").json()["jobs"]
    finally:
        server.jobstore.pool, server.jobstore.pool_all, server.jobstore.left_out = real
    assert [j["company"] for j in jobs] == ["Northwind"], jobs
    assert jobs[0]["url"] == own.url and jobs[0]["key"] == own.key and jobs[0]["full"] == "Software Engineer", jobs[0]


def test_logos_come_from_the_site_itself_and_a_missing_one_is_a_blank():
    """The orbit draws logos into WebGL textures, which needs them same-origin. Google answers an unknown site with a
    16 px globe: that comes back as a 1 px image (a 200 the CDN keeps), so the card shows initials and no page logs a
    failed request."""
    from fastapi.testclient import TestClient

    def png(width):
        return server.PNG_SIGNATURE + b"\x00\x00\x00\x0dIHDR" + width.to_bytes(4, "big") * 2 + b"\x08\x06\x00\x00\x00" + b"\x00" * 40

    asked = []

    def fake_get(url, params=None, timeout=None):
        asked.append(params["domain"])
        body = png(16 if params["domain"] == "unknown.test" else 128)
        return SimpleNamespace(ok=True, content=body, headers={"content-type": "image/png"})

    real = server.requests.get
    server.requests.get = fake_get
    try:
        c = TestClient(server.app)
        assert c.get("/api/logo?d=not a domain").status_code == 400
        assert c.get("/api/logo?d=http://x.test/").status_code == 400
        assert asked == []                                     # nothing is fetched for a bad name
        good = c.get("/api/logo?d=Stripe.com")
        assert good.status_code == 200 and good.content == png(128) and "s-maxage" in good.headers["cache-control"]
        blank = c.get("/api/logo?d=unknown.test")
        assert blank.status_code == 200 and blank.content == server.NO_LOGO and blank.headers["content-type"] == "image/png"
        assert asked == ["stripe.com", "unknown.test"]
    finally:
        server.requests.get = real


if __name__ == "__main__":
    failed = 0
    for name, fn in [(k, v) for k, v in dict(globals()).items() if k.startswith("test_") and callable(v)]:
        try:
            fn()
            print(f"ok    {name}")
        except Exception as e:  # report every test, then fail the run
            failed += 1
            print(f"FAIL  {name}: {e!r}")
    sys.exit(1 if failed else 0)
