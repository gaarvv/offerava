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
os.environ.update(DB_PATH=os.path.join(_tmp, "test.db"), DISABLE_SCHEDULER="1", ADMIN_EMAILS="boss@offerorbit.test")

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

    maya, boss, qa = user("maya@uni.test"), user("boss@offerorbit.test"), user("qa@example.com")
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
