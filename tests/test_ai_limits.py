"""Who may use the AI and how much: only accounts with a pass, and never enough to empty the API credit.

    python tests/test_ai_limits.py      (TEST_DB=mongo runs it over the MongoDB layer, as production does)

A fake Claude client stands in for the API and says what each call used: no key, no network, no cost.
"""
import json
import os
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.environ.update(DB_PATH=os.path.join(tempfile.mkdtemp(prefix="oo-limits-"), "a.db"), DISABLE_SCHEDULER="1",
                  AI_PROVIDER="anthropic", ANTHROPIC_API_KEY="test", ANTHROPIC_BASE_URL="http://127.0.0.1:9",
                  GEMINI_API_KEY="", ADMIN_EMAILS="boss@offerava.test")
for _k in ("AI_RESUMES_PER_DAY", "AI_RESUME_CEILING_USD", "AI_DAILY_BUDGET_USD", "AI_MONTHLY_BUDGET_USD",
           "AI_RESUMES_PER_PASS", "ANTHROPIC_RESUME_EFFORT", "ANTHROPIC_MODEL"):
    os.environ.pop(_k, None)
os.environ["ANTHROPIC_RESUME_MODEL"] = "claude-sonnet-5-6"
if os.environ.get("TEST_DB") == "mongo":
    import mongomock  # noqa: E402
    import db  # noqa: E402
    db.use_mongo(mongomock.MongoClient(), "bestfit_test_limits")

import anthropic  # noqa: E402
import httpx  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import ai  # noqa: E402
import aimeter  # noqa: E402
import emailer  # noqa: E402
import livesearch  # noqa: E402
import payments  # noqa: E402
import resumeai  # noqa: E402
import server  # noqa: E402
from db import conn  # noqa: E402
from sources import Job  # noqa: E402

CV = ("Ana Ruiz\nana@uni.test | (555) 010-0199\n\nEXPERIENCE\nSoftware Intern, Ledgerline. 2025\n"
      "- Built a React dashboard used by 40 agents\n\nEDUCATION\nState University, BS Computer Science, 2026\n\n"
      "SKILLS\nPython, React, TypeScript, PostgreSQL\n")
DESC = "Build React and TypeScript apps with Python and PostgreSQL. New grads welcome. " * 4
JOBS = [livesearch.finish(Job("Greenhouse", f"L{i}", "Software Engineer", f"Northwind {i}", "New York, NY",
                              f"https://northwind.test/jobs/{i}", DESC, time.strftime("%Y-%m-%d"))) for i in range(3)]
livesearch.search = lambda p, budget=24.0: (JOBS, {"Greenhouse": {"ok": True, "n": len(JOBS)}})
server._rate_limit = lambda *a, **k: None  # the burst limits are not what's tested here
server.jobstore.check_open = lambda jobs, **k: set()


class FakeClaude:
    """Answers with the resume it was given. out: output tokens each call says it used. fail: raised instead."""

    def __init__(self):
        self.calls, self.out, self.fail = [], 4000, None
        self.beta = SimpleNamespace(messages=SimpleNamespace(parse=self.parse))

    def parse(self, *, model, output_format, **k):
        self.calls.append(output_format.__name__)
        if self.fail:
            raise self.fail
        doc = resumeai.rule_read(CV)
        body = {"resume": doc, "changes": ["Reworded a bullet"], "to_fill_in": [], "referral_message": "Hi", "cold_email": "Hi",
                "cold_email_subject": "Hello", "suggested_titles": ["Software Engineer"], "years_experience": 0,
                "experience_note": "1 internship", "cities": []}
        return SimpleNamespace(stop_reason="end_turn", parsed_output=output_format(
            **{f: body[f] for f in output_format.model_fields}), usage=SimpleNamespace(
            input_tokens=2000, cache_creation_input_tokens=6000, cache_read_input_tokens=0, output_tokens=self.out))


CLAUDE = FakeClaude()
resumeai._anthropic = lambda: CLAUDE
ONE_CALL = (2000 * 2 + 6000 * 2.5 + 4000 * 10) / 1e6  # what a writer call costs with those numbers


def fresh():
    CLAUDE.calls, CLAUDE.out, CLAUDE.fail = [], 4000, None
    conn().execute("DELETE FROM ai_spend")


_n = 0


def person(days=0, resumes=None, upload=True):
    """A signed-up account with a resume and a search, and a pass of that many days."""
    global _n
    _n += 1
    c = TestClient(server.app)
    r = c.post("/api/signup", json={"email": f"p{_n}@uni.test", "password": "correct-horse-1", "name": "Ana Ruiz"})
    assert r.status_code == 200, r.text
    c.uid = conn().execute("SELECT id FROM users WHERE email=?", (f"p{_n}@uni.test",)).fetchone()["id"]
    if upload:
        ready(c)
    if days:
        payments.grant_manual(c.uid, days, "", resumes)
    return c


def ready(c):
    r = c.post("/api/profile/resume", files={"file": ("ana.txt", CV.encode(), "text/plain")})
    assert r.status_code == 200, r.text
    assert c.put("/api/profile/prefs", json={"titles": ["Software Engineer"], "yoe": 0, "cities": [], "work": []}).status_code == 200
    assert c.post("/api/search", json={}).status_code == 200
    return r.json()


def usage(c):
    return c.get("/api/ai-resumes").json()["usage"]


def start(c, i=0):
    return c.post("/api/ai-resume", json={"job_key": JOBS[i].key})


def finish(c, r):
    """Every remaining pass, as the page asks for them."""
    v = r.json()
    for _ in range(6):
        if v["status"] == "done":
            break
        v = c.post(f"/api/ai-resume/{v['id']}/next", json={}).json()
    return v


# ----------------------------------------------------------------------------- only with a pass
def test_guests_and_free_accounts_never_reach_the_ai():
    fresh()
    guest = TestClient(server.app)
    assert ready(guest)["ai_pending"] is False
    guest.post("/api/profile/resume/read", files={"file": ("ana.txt", CV.encode(), "text/plain")})
    assert start(guest).status_code == 401
    c = person()
    assert ready(c)["ai_pending"] is False
    r = c.post("/api/profile/resume/read", files={"file": ("ana.txt", CV.encode(), "text/plain")})
    assert r.status_code == 200 and r.json()["resume"], r.text
    r = start(c)
    assert r.status_code == 402 and "pass" in r.json()["detail"], r.text
    assert c.post("/api/jobs/tailor", json={"job_key": JOBS[0].key}).status_code == 402
    u = usage(c)
    assert (u["pro"], u["left"], u["credits"]) == (False, 0, 0), u
    assert CLAUDE.calls == [] and aimeter.total(aimeter.site_keys()[0]) == (0.0, 0), CLAUDE.calls


def test_an_ended_pass_stops_the_ai_even_with_resumes_left():
    fresh()
    c = person(14)
    conn().execute("UPDATE users SET pro_until=? WHERE id=?", (time.time() - 5, c.uid))
    assert start(c).status_code == 402 and usage(c)["left"] == 0 and CLAUDE.calls == []


def test_a_resume_from_the_free_days_needs_a_pass_to_go_on_but_can_be_kept():
    fresh()
    c = person(14)
    rid = start(c).json()["id"]
    x = json.loads(conn().execute("SELECT extra FROM ai_resumes WHERE id=?", (rid,)).fetchone()["extra"])
    assert x.pop("ref")
    conn().execute("UPDATE ai_resumes SET extra=? WHERE id=?", (json.dumps(x), rid))
    conn().execute("UPDATE users SET pro_until=0 WHERE id=?", (c.uid,))
    n = len(CLAUDE.calls)
    assert c.post(f"/api/ai-resume/{rid}/next", json={}).status_code == 402
    assert c.post(f"/api/ai-resume/{rid}/next", json={"finish": True}).json()["status"] == "done"
    assert c.post(f"/api/ai-resume/{rid}/fit", json={"status": "long", "lines": 4}).status_code == 200  # by the rules
    assert len(CLAUDE.calls) == n


def test_a_resume_started_on_a_pass_finishes_after_it_ends():
    fresh()
    c = person(14)
    r = start(c)
    conn().execute("UPDATE users SET pro_until=0 WHERE id=?", (c.uid,))
    assert finish(c, r)["status"] == "done" and CLAUDE.calls.count("FinalPass") == 1, CLAUDE.calls


def test_a_call_for_nobody_is_refused():
    fresh()
    try:
        resumeai._ask("write", "s", ["x"], resumeai.Pass)
    except RuntimeError as e:
        assert "no paying account" in str(e)
    else:
        raise AssertionError("an unattributed call went through")
    assert CLAUDE.calls == []
    for f in ("resumeai.py", "ai.py", "fulfil.py"):  # every model call sits inside the meter
        src = (ROOT / f).read_text(encoding="utf-8")
        assert src.count("messages.parse(") + src.count("generate_content(") + src.count("messages.create(") \
            == src.count("with aimeter.call("), f


def test_an_upload_from_before_the_pass_is_read_by_the_ai_once():
    fresh()
    c = person()
    payments.grant_manual(c.uid, 14)
    assert start(c, 0).status_code == 200 and CLAUDE.calls == ["Understood", "Pass"], CLAUDE.calls
    assert start(c, 1).status_code == 200 and CLAUDE.calls == ["Understood", "Pass", "Pass"], CLAUDE.calls


# ----------------------------------------------------------------------------- resumes in a pass
def test_a_pass_makes_money_even_used_to_its_limit():
    for k, p in payments.PLANS.items():
        if "resumes" in p:
            most_ai = (p["resumes"] + 2 * payments.REFERRAL_RESUMES) * aimeter.RESUME_CEILING  # an invited buyer, to the limit
            assert most_ai < 0.8 * (p["amount"] - payments.fees(p["amount"])) / 100, (k, most_ai)


def test_no_account_can_ever_cost_more_than_its_passes_paid_for():
    """A pass's days times the daily cap is far more than its price, so failing on purpose every day must stop too."""
    fresh()
    c = person(upload=False)
    ready(c)
    pay, _ = _buy(c.uid, "sprint")
    CLAUDE.fail = RuntimeError("a bad answer, which is billed")
    real = aimeter.day
    try:
        for d in range(1, 15):
            aimeter.day = lambda d=d: f"2099-01-{d:02d}"
            for _ in range(13):
                start(c)
    finally:
        aimeter.day = real
    cap = 15 * aimeter.RESUME_CEILING
    spent = aimeter.total(f"account:{c.uid}")[0]
    assert cap - 0.25 < spent <= cap, spent
    CLAUDE.fail = None
    r = start(c)
    assert r.status_code == 503 and "all the AI work" in r.json()["detail"], r.text
    _buy(c.uid, "month")
    assert start(c).status_code == 200                                     # another pass pays for more
    payments.refund(pay)
    assert abs(aimeter.allowance(c.uid) - 25 * aimeter.RESUME_CEILING) < 1e-9


def _buy(uid, plan):
    oid = f"dodo_{uid}_{plan}_{time.time_ns()}"
    conn().execute("INSERT INTO payments(user_id, order_id, plan, amount, status, created, gateway) VALUES(?,?,?,?,?,?,?)",
                   (uid, oid, plan, payments.PLANS[plan]["amount"], "created", time.time(), "dodo"))
    assert payments._grant(oid, f"pay_{oid}")
    return f"pay_{oid}", oid


def test_buying_adds_resumes_and_a_refund_takes_them_back():
    fresh()
    c = person(upload=False)
    left = lambda: aimeter.credits(c.uid)  # noqa: E731
    pay, oid = _buy(c.uid, "sprint")
    assert left() == 15
    payments._grant(oid, pay)                       # the webhook and the return page both confirm it
    assert left() == 15
    aimeter.take(c.uid)
    second, _ = _buy(c.uid, "month")
    assert left() == 14 + 25                        # on top of what's left
    assert payments.refund(second) and left() == 14
    conn().execute("UPDATE users SET pro_until=? WHERE id=?", (time.time() - 5, c.uid))
    _buy(c.uid, "season")
    assert left() == 50                             # an ended pass's leftovers don't carry over


def test_an_invite_adds_three_resumes_to_each():
    fresh()
    a, b = person(upload=False), person(upload=False)
    conn().execute("UPDATE users SET referred_by=? WHERE id=?", (a.uid, b.uid))
    _buy(b.uid, "sprint")
    assert (aimeter.credits(a.uid), aimeter.credits(b.uid)) == (3, 18)


def test_a_finished_resume_takes_one_and_the_last_one_asks_for_another_pass():
    fresh()
    c = person(14, resumes=1)
    v = finish(c, start(c))
    assert v["status"] == "done" and usage(c)["credits"] == 0 and usage(c)["used"] == 1, usage(c)
    r = start(c, 1)
    assert r.status_code == 402 and "Another pass" in r.json()["detail"], r.text


def test_the_dashboard_shows_whether_a_pass_can_still_be_refunded():
    """Refunds are for 5 or fewer AI resumes since paying; resumes from before the purchase don't count."""
    fresh()
    c = person(14)
    start(c)
    time.sleep(0.02)
    _buy(c.uid, "sprint")
    start(c, 1), start(c, 2)
    boss = TestClient(server.app)
    creds = {"email": "boss@offerava.test", "password": "correct-horse-1", "name": "Boss"}
    if boss.post("/api/signup", json=creds).status_code != 200:
        boss.post("/api/login", json=creds)
    rows = boss.get("/api/admin/stats").json()["payments"]
    assert next(r for r in rows if r["plan"] == "sprint")["ai_since"] == 2, rows[:3]


def test_five_a_day_then_tomorrow():
    fresh()
    c = person(30)
    for i in range(aimeter.PER_DAY):
        assert start(c, i % 3).status_code == 200
    r = start(c)
    assert r.status_code == 429 and "midnight" in r.json()["detail"], r.text
    assert usage(c)["left"] == 0 and usage(c)["credits"] == 30 - aimeter.PER_DAY, usage(c)
    real = aimeter.day
    aimeter.day = lambda: "2099-01-02"
    try:
        assert usage(c)["left"] == aimeter.PER_DAY and start(c).status_code == 200
    finally:
        aimeter.day = real


def test_clicks_at_the_same_moment_cannot_take_more_than_there_is():
    fresh()
    from concurrent.futures import ThreadPoolExecutor
    c = person(14, resumes=2, upload=False)

    def go(_):
        try:
            return aimeter.take(c.uid)
        except (aimeter.NoCredits, aimeter.DayFull):
            return None
    with ThreadPoolExecutor(8) as pool:
        got = [x for x in pool.map(go, range(16)) if x]
    assert len(got) == 2 and aimeter.credits(c.uid) == 0 and aimeter.used_today(c.uid) == 2, got


def test_a_failed_first_draft_gives_the_resume_back():
    fresh()
    c = person(14)
    CLAUDE.fail = RuntimeError("boom")
    r = start(c)
    assert r.status_code == 502 and "wasn’t counted" in r.json()["detail"], r.text
    assert usage(c)["credits"] == 14 and usage(c)["used"] == 0


# ----------------------------------------------------------------------------- dollars
def test_the_meter_counts_what_each_call_cost():
    fresh()
    assert abs(aimeter.cost("claude-opus-5-6", 1_000_000, 0, 0, 1_000_000) - 24) < 1e-9
    assert abs(aimeter.cost("claude-haiku-5-5", 200_000) - 0.1) < 1e-9       # over 100K tokens: five times the price
    assert aimeter.cost("something-new", 0, 0, 0, 1_000_000) == 50
    tries = [SimpleNamespace(type="message", model="claude-opus-5-5", input_tokens=1000, output_tokens=0),
             SimpleNamespace(type="fallback_message", model="claude-sonnet-5-5", input_tokens=1000, output_tokens=1000)]
    assert abs(aimeter._claude_cost("claude-opus-5-5", SimpleNamespace(iterations=tries)) - 0.016) < 1e-9
    c = person(14)
    finish(c, start(c))
    day, month = aimeter.site_keys()
    spent = aimeter.total(day)[0]
    assert abs(aimeter.total(month)[0] - spent) < 1e-9
    assert 4 * ONE_CALL < spent < 4 * ONE_CALL + 0.02, (spent, ONE_CALL)      # four writer passes and a cheap read
    rep = aimeter.report(0)
    assert rep["resumes"] == 1 and rep["top"][0]["email"].startswith("p") and abs(rep["per_resume"] - spent) < 1e-9, rep


def test_an_error_from_claude_costs_nothing_and_a_timeout_stays_counted():
    fresh()
    req = httpx.Request("POST", "http://x")
    c = person(14)
    CLAUDE.fail = anthropic.InternalServerError("overloaded", response=httpx.Response(529, request=req), body=None)
    start(c)
    assert abs(aimeter.total(aimeter.site_keys()[0])[0]) < 1e-9
    CLAUDE.fail = anthropic.APITimeoutError(request=req)
    start(c)
    assert aimeter.total(aimeter.site_keys()[0])[0] > 0.15


def test_an_ordinary_resume_gets_every_pass_and_its_page_fit():
    fresh()
    c = person(14)
    v = finish(c, start(c))
    c.post(f"/api/ai-resume/{v['id']}/fit", json={"status": "long", "lines": 4})
    assert CLAUDE.calls == ["Understood", "Pass", "Pass", "Pass", "FinalPass", "Pass"], CLAUDE.calls


def test_a_resume_that_runs_long_stops_at_its_ceiling_and_says_so():
    fresh()
    CLAUDE.out = 15_000
    c = person(14)
    v = finish(c, start(c))
    assert v["status"] == "done" and any("last checks were skipped" in f for f in v["flags"]), v
    assert "FinalPass" not in CLAUDE.calls
    n = len(CLAUDE.calls)
    assert c.post(f"/api/ai-resume/{v['id']}/fit", json={"status": "long", "lines": 4}).status_code == 200
    assert len(CLAUDE.calls) == n                                             # fitted by the rules
    assert aimeter.report(0)["dearest"] < aimeter.RESUME_CEILING + 0.25


def test_one_account_cannot_spend_past_its_day_by_failing_over_and_over():
    fresh()
    c = person(90, resumes=50)
    CLAUDE.fail = RuntimeError("a bad answer, which is billed")
    codes = [start(c).status_code for _ in range(20)]
    assert codes[0] == 502 and codes[-1] == 503, codes
    assert aimeter.total(f"user:{c.uid}:{aimeter.day()}")[0] <= aimeter.USER_DAILY and usage(c)["credits"] == 50


def test_only_so_many_uploads_a_day_are_read_by_the_ai():
    fresh()
    c = person(14)
    for _ in range(aimeter.READS_PER_DAY + 3):
        assert c.post("/api/profile/resume/read", files={"file": ("ana.txt", CV.encode(), "text/plain")}).status_code in (200, 409)
        ready(c)
    assert CLAUDE.calls.count("Understood") == aimeter.READS_PER_DAY, CLAUDE.calls


def test_the_site_budget_pauses_everyone_and_tells_the_admin_once():
    fresh()
    sent, real = [], emailer.send
    emailer.send = lambda to, subject, body, *a, **k: sent.append((to, subject))
    day, _ = aimeter.site_keys()
    a, b = person(14), person(14)
    sent.clear()
    try:
        aimeter._add(day, 0.795 * aimeter.DAILY_BUDGET)
        start(a)
        start(a, 1)
        assert len(sent) == 1 and sent[0][0] == "boss@offerava.test" and "today" in sent[0][1], sent
        aimeter._add(day, aimeter.DAILY_BUDGET)
        n = len(CLAUDE.calls)
        for c in (a, b, b):
            r = start(c)
            assert r.status_code == 503 and "paused" in r.json()["detail"] and "wasn’t counted" in r.json()["detail"], r.text
        assert len(CLAUDE.calls) == n and usage(b)["credits"] == 14 and len(sent) == 2, sent
    finally:
        emailer.send = real


if __name__ == "__main__":
    fails = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"ok   {name}")
            except Exception as ex:  # noqa: BLE001
                fails += 1
                import traceback
                traceback.print_exc()
                print(f"FAIL {name}: {ex!r}")
    sys.exit(1 if fails else 0)
