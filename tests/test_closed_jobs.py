"""Closed postings: a job its board has taken down must not be recommended, opened as open, or have a resume written
for it. Runs on a throwaway SQLite file and fake board answers, never the network or production.

    python tests/test_closed_jobs.py      (or: python -m pytest tests)

Why: on 2026-12-11 the top match for a student was an Affirm "Software Engineer I" posting that Affirm had closed;
the AI resume was written and Apply led to "The job you are looking for is no longer open". The refresh reads boards
twice a day and dropped a missing posting only after 36 hours.
"""
import json
import os
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
_tmp = tempfile.mkdtemp(prefix="oo-test-closed-")
os.environ.update(DB_PATH=os.path.join(_tmp, "test.db"), DISABLE_SCHEDULER="1")
if os.environ.get("TEST_DB") == "mongo":  # the same tests over the MongoDB layer (sqlmongo.py), as production runs
    import mongomock  # noqa: E402
    import db  # noqa: E402
    db.use_mongo(mongomock.MongoClient(), "bestfit_test_closed")

import jobstore  # noqa: E402
import server  # noqa: E402
import sources  # noqa: E402
from fastapi import HTTPException  # noqa: E402
from sources import Job  # noqa: E402

TODAY = time.strftime("%Y-%m-%d")
TEXT = "Build services in Python and Go. New grads welcome; 0-2 years of experience. " * 4
CFG = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))


class Answer:
    def __init__(self, code, body=None):
        self.status_code, self._body = code, body

    def json(self):
        return self._body


def gh(i, company="Westwind", board="westwind"):
    return Job("Greenhouse", str(i), f"Software Engineer {i}", company, "New York, NY",
               f"https://job-boards.greenhouse.io/{board}/jobs/{i}", TEXT, TODAY, extra={"board": board})


def fake_boards(asked, answers):
    """sources.session.get that records the address and answers from a {substring: Answer} table."""
    def get(url, timeout=None):
        asked.append(url)
        for part, a in answers.items():
            if part in url:
                if isinstance(a, Exception):
                    raise a
                return a
        return Answer(500)
    return get


def refresh_with(jobs, whole=None, site=lambda j: None):
    """A refresh whose boards send these postings. whole: the (source, company) boards read in full (default: every
    Greenhouse board that sent something, as its one answer holds every open posting). site: what a posting's own
    site says when the refresh asks about one it didn't find (default: no answer)."""
    real = jobstore.fetch_boards, jobstore.fill_details, sources.still_open

    def fetch(cfg):
        sources.COMPLETE.clear()
        sources.COMPLETE.update(whole if whole is not None else {(j.source, j.company) for j in jobs if j.source == "Greenhouse"})
        return [Job(**{**j.__dict__, "extra": dict(j.extra)}) for j in jobs]
    try:
        jobstore.fill_details = lambda need, deadline: 0
        jobstore.fetch_boards = fetch
        sources.still_open = site
        return jobstore.refresh(CFG, linkedin=False, budget=60)
    finally:
        jobstore.fetch_boards, jobstore.fill_details, sources.still_open = real


def fresh_db():
    server.conn().execute("DELETE FROM jobs")
    server.conn().execute("DELETE FROM meta WHERE k='closed'")
    jobstore._closed.clear()
    jobstore._open_at.clear()
    jobstore._pool = None


def keys():
    return {j.key for j in jobstore.pool_all()}


# ----------------------------------------------------------------------------- asking a board
def test_each_board_is_asked_for_the_one_posting_and_404_means_closed():
    asked, real = [], sources.session.get
    try:
        sources.session.get = fake_boards(asked, {"/jobs/1": Answer(200), "/jobs/2": Answer(404), "/jobs/3": Answer(503)})
        assert sources.still_open(gh(1)) is True
        assert sources.still_open(gh(2)) is False
        assert sources.still_open(gh(3)) is None, "a board that's down says nothing about the posting"
    finally:
        sources.session.get = real
    assert asked[0] == "https://boards-api.greenhouse.io/v1/boards/westwind/jobs/1"


def test_a_network_error_counts_as_cant_tell():
    import requests
    real = sources.session.get
    try:
        sources.session.get = fake_boards([], {"/jobs/4": requests.ConnectionError("down")})
        assert sources.still_open(gh(4)) is None
    finally:
        sources.session.get = real


def test_the_board_is_read_from_the_address_when_it_wasnt_saved():
    """Jobs saved before "board" was kept, and live-search finds that link to a Greenhouse or Lever posting."""
    asked, real = [], sources.session.get
    lever = "https://jobs.lever.co/acme/0b6c3f0e-1111-2222-3333-444455556666"
    try:
        sources.session.get = fake_boards(asked, {"greenhouse": Answer(404), "lever": Answer(200)})
        assert sources.still_open(Job("JSearch", "x", "SWE", "Affirm", "SF", "https://job-boards.greenhouse.io/affirm/jobs/8201469003")) is False
        assert sources.still_open(Job("Lever", "0b6c3f0e-1111-2222-3333-444455556666", "SWE", "Acme", "SF", lever)) is True
        assert sources.still_open(Job("LinkedIn", "9", "SWE", "Acme", "SF", "https://www.linkedin.com/jobs/view/9")) is None
    finally:
        sources.session.get = real
    assert asked == ["https://boards-api.greenhouse.io/v1/boards/affirm/jobs/8201469003",
                     "https://api.lever.co/v0/postings/acme/0b6c3f0e-1111-2222-3333-444455556666"], asked


def test_ashby_is_checked_against_its_list_and_an_empty_list_proves_nothing():
    asked, real = [], sources.session.get
    sources._board_lists.clear()
    job = lambda i, board: Job("Ashby", i, "SWE", "Acme", "NYC", f"https://jobs.ashbyhq.com/{board}/{i}", extra={"board": board})
    try:
        sources.session.get = fake_boards(asked, {"/acme": Answer(200, {"jobs": [{"id": "a1"}]}),
                                                  "/empty": Answer(200, {"jobs": []})})
        assert sources.still_open(job("a1", "acme")) is True
        assert sources.still_open(job("a2", "acme")) is False
        assert sources.still_open(job("a3", "empty")) is None
    finally:
        sources.session.get = real
    assert sum("/acme" in u for u in asked) == 1, "the list is read once and reused"


# ----------------------------------------------------------------------------- hiding a closed posting
def test_a_closed_posting_is_hidden_everywhere_and_stays_hidden_after_a_cold_start():
    fresh_db()
    refresh_with([gh(10), gh(11), gh(12)])
    assert {"Greenhouse:10", "Greenhouse:11", "Greenhouse:12"} <= keys()
    asked, real = [], sources.still_open
    try:
        sources.still_open = lambda j: asked.append(j.key) or j.key != "Greenhouse:11"
        gone = jobstore.check_open([jobstore.get(k) for k in ("Greenhouse:10", "Greenhouse:11", "Greenhouse:12")])
        assert gone == {"Greenhouse:11"}
        assert "Greenhouse:11" not in keys() and jobstore.get("Greenhouse:11") is None
        assert jobstore.check_open([jobstore.get("Greenhouse:10")]) == set()
        assert sorted(asked) == ["Greenhouse:10", "Greenhouse:11", "Greenhouse:12"], "an open answer is reused for a while"
    finally:
        sources.still_open = real
    jobstore._closed.clear()        # another instance, or this one after a cold start
    jobstore._pool = None
    assert "Greenhouse:11" not in keys() and "Greenhouse:10" in keys()


def test_a_board_that_cant_answer_in_time_leaves_the_job_listed():
    fresh_db()
    refresh_with([gh(20)])
    real = sources.still_open
    try:
        sources.still_open = lambda j: time.sleep(2) or False
        t0 = time.time()
        assert jobstore.check_open([jobstore.get("Greenhouse:20")], budget=0.3) == set()
        assert time.time() - t0 < 1.5
    finally:
        sources.still_open = real
    assert "Greenhouse:20" in keys()


def test_my_jobs_asks_which_of_its_top_rows_have_closed_after_it_is_on_screen():
    from fastapi.testclient import TestClient
    fresh_db()
    refresh_with([gh(30), gh(31)])
    rows = [{"key": "Greenhouse:31", "exp_ok": False}, {"key": "Greenhouse:30", "exp_ok": True}]
    assert server._to_check(rows) == ["Greenhouse:31", "Greenhouse:30"]          # each once, in ranked order
    many = [{"key": str(i), "exp_ok": i >= 500} for i in range(1000)]
    asked = server._to_check(many)
    assert asked[:server.CHECK_TOP] == [str(i) for i in range(server.CHECK_TOP)]  # the top of the list...
    assert "500" in asked and len(asked) == server.CHECK_TOP + server.CHECK_TOP // 2   # ...and of what fits
    real = sources.still_open
    try:
        sources.still_open = lambda j: j.key != "Greenhouse:31"
        r = TestClient(server.app).post("/api/results/closed", json={"keys": server._to_check(rows) + ["Greenhouse:nope"]})
        assert r.json() == {"closed": ["Greenhouse:31"]}
    finally:
        sources.still_open = real


def test_my_jobs_is_not_held_up_by_slow_boards():
    """The page used to wait up to four seconds for the boards, behind blank boxes where its search and filters go."""
    import inspect
    assert "check_open" not in inspect.getsource(server._results)


def test_no_ai_resume_is_written_for_a_posting_that_has_closed():
    fresh_db()
    refresh_with([gh(40)])

    class Resume:
        def __init__(self, *a):
            pass

        def resume(self):
            return {"text": "Python Go", "skills": ["python", "go"]}

    wrote, real = [], (sources.still_open, server._ai_usage, server.Actor, server._base_resume)
    try:
        sources.still_open = lambda j: False
        server._ai_usage = lambda user: {"left": 1, "pro": True, "limit": 5, "credits": 9}
        server.Actor = Resume
        server._base_resume = lambda *a: wrote.append(a)
        try:
            server.ai_resume_start(server.AiResumeIn(job_key="Greenhouse:40"), None, {"id": 9_999})
            raise AssertionError("expected a 410")
        except HTTPException as e:
            assert e.status_code == 410 and "Westwind" in e.detail, e.detail
    finally:
        sources.still_open, server._ai_usage, server.Actor, server._base_resume = real
    assert not wrote, "nothing was written"


# ----------------------------------------------------------------------------- the refresh
def test_a_posting_missing_from_a_board_that_answered_goes_at_the_next_refresh():
    """Greenhouse, Lever, Ashby and Workable send every open posting in one answer, so one missing has closed. Other
    boards page (and can stop early), and a board that failed sent nothing: theirs wait for the 36-hour rule."""
    fresh_db()
    workday = Job("Workday", "w1", "Software Engineer", "Northwind", "New York, NY", "https://nw.test/w1", TEXT, TODAY)
    failed = gh(60, company="Eastwind", board="eastwind")
    first = [gh(i) for i in range(50, 58)] + [workday, failed]
    refresh_with(first)
    assert {"Greenhouse:57", "Workday:w1", "Greenhouse:60"} <= keys()
    refresh_with([gh(i) for i in range(50, 57)])          # 57 closed; Workday paged short; Eastwind's board failed
    left = {r["key"] for r in server.conn().execute("SELECT key FROM jobs")}
    assert "Greenhouse:57" not in left
    assert {"Workday:w1", "Greenhouse:60", "Greenhouse:56"} <= left


def test_a_posting_missing_from_a_partial_read_is_asked_about_and_dropped_only_if_gone():
    """Workday's search stops at 100 a query, so a posting it didn't return this time may still be open: its own site
    is asked. Gone: dropped now. Open, or no answer: kept (the 36-hour rule still applies)."""
    fresh_db()
    wd = lambda i: Job("Workday", f"acme:SWE_JR{i}", f"Software Engineer {i}", "Acme", "New York, NY",
                       f"https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/NYC/SWE_JR{i}", TEXT, TODAY)
    keep = [gh(i) for i in range(70, 76)]
    refresh_with(keep + [wd(1), wd(2), wd(3)], whole=set())
    said = {"Workday:acme:SWE_JR1": False, "Workday:acme:SWE_JR2": True}
    stats = refresh_with(keep, whole=set(), site=lambda j: said.get(j.key))
    left = {r["key"] for r in server.conn().execute("SELECT key FROM jobs")}
    assert "Workday:acme:SWE_JR1" not in left
    assert {"Workday:acme:SWE_JR2", "Workday:acme:SWE_JR3"} <= left
    assert stats["asked"] == 3 and stats["closed"] == 1, stats


def test_every_platform_with_a_per_posting_answer_is_read_right():
    """The answers each platform gave on 2026-12-11 for an open posting and for one that's gone."""
    wd_url = "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/NYC/SWE_JR1"
    google = lambda data: f"<script>AF_initDataCallback({{key: 'ds:0', hash: '1', data:{data}, sideChannel: {{}}}});</script>"
    cases = [  # (job, answer, expected)
        (Job("Workday", "acme:SWE_JR1", "SWE", "Acme", "NYC", wd_url), Answer(404, {}), False),
        (Job("Workday", "acme:SWE_JR1", "SWE", "Acme", "NYC", wd_url), Answer(200, {"jobPostingInfo": {"posted": True, "canApply": True}}), True),
        (Job("Workday", "acme:SWE_JR1", "SWE", "Acme", "NYC", wd_url), Answer(200, {"jobPostingInfo": {"posted": True, "canApply": False}}), False),
        (Job("Workday", "acme:SWE_JR1", "SWE", "Acme", "NYC", wd_url), Answer(429, {}), None),
        (Job("Amazon", "10625210", "SDE", "Amazon", "Seattle", "https://www.amazon.jobs/en/jobs/10625210/sde-ii"), Answer(404), False),
        (Job("Amazon", "10625210", "SDE", "Amazon", "Seattle", "https://www.amazon.jobs/en/jobs/10625210/sde-ii"), Answer(200), True),
        (Job("Apple", "200699187", "SWE", "Apple", "Cupertino", "https://jobs.apple.com/en-us/details/200699187/swe"), Answer(404), False),
        (Job("Microsoft", "1970393557054310", "SWE", "Microsoft", "Redmond", "https://apply.careers.microsoft.com/careers/job/1970393557054310"), Answer(404), False),
        (Job("Google", "75046531895304902", "SWE", "Google", "NYC", "https://www.google.com/about/careers/applications/jobs/results/75046531895304902-swe"),
         type("A", (), {"status_code": 200, "text": google('[["75046531895304902","SWE"]]')})(), True),
        (Job("Google", "75046531895304902", "SWE", "Google", "NYC", "https://www.google.com/about/careers/applications/jobs/results/75046531895304902-swe"),
         type("A", (), {"status_code": 200, "text": google("[]")})(), False),
        (Job("Oracle HCM", "CX_45001:351338", "SWE", "Oracle", "Austin", "https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_45001/job/351338"),
         Answer(200, {"items": []}), False),
        (Job("Oracle HCM", "CX_45001:351338", "SWE", "Oracle", "Austin", "https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_45001/job/351338"),
         Answer(200, {"items": [{"Id": "351338"}]}), True),
        (Job("IBM", "147062", "SWE", "IBM", "NYC", "https://careers.ibm.com/careers/JobDetail?jobId=147062"), Answer(404), None),
    ]
    real, asked = sources.session.get, []
    sources._ms_last[0] = 0.0
    try:
        for job, answer, expected in cases:
            sources.session.get = lambda url, timeout=None, headers=None, a=answer: asked.append(url) or a
            assert sources.still_open(job) is expected, (job.key, job.url, expected)
    finally:
        sources.session.get = real
    assert "https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Careers/job/NYC/SWE_JR1" in asked
    assert any("finder=ById;Id=%22351338%22,siteNumber=CX_45001" in u for u in asked)
    assert not any("ibm.com" in u for u in asked), "IBM has no per-posting answer: it isn't asked"


def test_only_boards_read_in_full_are_marked_complete():
    real = dict(sources.BOARDS)
    try:
        sources.BOARDS["greenhouse_companies"] = lambda slug: sources.complete([Job("Greenhouse", "1", "SWE", "x", "NYC", "u")])
        sources.BOARDS["lever_companies"] = lambda slug: sources.complete([Job("Lever", "2", "SWE", "y", "NYC", "u")], False)
        sources.BOARDS["workday_sites"] = lambda spec: [Job("Workday", "3", "SWE", "z", "NYC", "u")]
        sources.fetch_boards({"greenhouse_companies": ["acme|Acme"], "lever_companies": ["bee|Bee"], "workday_sites": ["t|wd1|s|Tco"]})
    finally:
        sources.BOARDS.clear()
        sources.BOARDS.update(real)
    assert sources.COMPLETE == {("Greenhouse", "Acme")}, sources.COMPLETE


def test_ibm_counts_as_read_in_full_only_when_every_posting_came_back():
    def ibm_with(pages, total):
        calls = iter(pages)

        class R:
            status_code = 200

            def __init__(self, ids):
                self.ids = ids

            def json(self):
                return {"hits": {"total": {"value": total}, "hits": [
                    {"_id": i, "_source": {"title": "SWE", "url": f"https://careers.ibm.com/careers/JobDetail?jobId={i}"}} for i in self.ids]}}
        real = sources.session.post
        try:
            sources.session.post = lambda url, timeout=None, json=None: R(next(calls))
            return sources.ibm()
        finally:
            sources.session.post = real
    full = ibm_with([range(100), range(100, 150)], 150)
    assert full.complete and len(full) == 150
    overlapping = ibm_with([range(100), range(50, 100)], 150)  # the pages overlapped: some postings never came back
    assert not overlapping.complete


def test_the_scrapers_keep_the_board_each_posting_came_from():
    real = sources.get
    try:
        sources.get = lambda url, **k: {"jobs": [{"id": 7, "title": "SWE", "absolute_url": "https://affirm.com/careers?gh_jid=7"}]}
        assert sources.greenhouse("affirm")[0].extra["board"] == "affirm"
    finally:
        sources.get = real
    assert "board" in jobstore._EXTRA_KEYS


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
