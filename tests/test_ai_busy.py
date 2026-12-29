"""Gemini being busy: the next model, one more round after Google's wait, and a message that says what happened.

    python tests/test_ai_busy.py

A fake Gemini client stands in for the API: no key, no network, no waiting (time.sleep is recorded, not slept).
"""
import os
import sys
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import tempfile  # noqa: E402
os.environ.update(GEMINI_API_KEY="test", AI_PROVIDER="gemini", DISABLE_SCHEDULER="1",
                  DB_PATH=os.path.join(tempfile.mkdtemp(prefix="oo-busy-"), "a.db"))

from google.genai import errors  # noqa: E402
from pydantic import BaseModel  # noqa: E402

import aimeter  # noqa: E402
import resumeai  # noqa: E402


class Out(BaseModel):
    ok: bool


def _busy(per_day=False, delay="7s"):
    quota = "GenerateRequestsPerDayPerProjectPerModel-FreeTier" if per_day else "GenerateRequestsPerMinutePerProjectPerModel-FreeTier"
    return errors.APIError(429, {"error": {"code": 429, "message": "quota", "status": "RESOURCE_EXHAUSTED", "details": [
        {"@type": "type.googleapis.com/google.rpc.QuotaFailure", "violations": [{"quotaId": quota}]},
        {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": delay}]}})


class FakeGemini:
    """answers: one per call, in order: an exception to raise, or True for a good answer."""

    def __init__(self, answers):
        self.answers, self.calls = list(answers), []
        self.models = SimpleNamespace(generate_content=self.generate_content)

    def generate_content(self, model, contents, config):
        self.calls.append(model)
        a = self.answers.pop(0) if self.answers else _busy()
        if isinstance(a, Exception):
            raise a
        return SimpleNamespace(text='{"ok": true}', candidates=[])


def _run(answers, write=True):
    fake, slept = FakeGemini(answers), []
    resumeai._gemini, real_sleep = (lambda: fake), resumeai.time.sleep
    resumeai.time.sleep = slept.append
    try:
        try:
            with aimeter.on_behalf(1):
                return resumeai._ask_gemini("system", ["text"], Out, write=write), fake.calls, slept
        except resumeai.AIBusy as e:
            return e, fake.calls, slept
    finally:
        resumeai.time.sleep = real_sleep


MODELS = [m for m in dict.fromkeys([resumeai.GEMINI_MODEL, *resumeai.GEMINI_FALLBACKS]) if "lite" not in m]


def test_a_busy_model_hands_over_to_the_next():
    out, calls, slept = _run([_busy(), errors.APIError(503, {"error": {"code": 503, "status": "UNAVAILABLE"}}), True])
    assert out.ok and calls == MODELS[:3] and slept == [], (out, calls, slept)


def test_all_busy_waits_as_google_asks_then_tries_again():
    out, calls, slept = _run([_busy(delay="7s")] * len(MODELS) + [True])
    assert out.ok and len(calls) == len(MODELS) + 1 and slept == [7.0], (calls, slept)


def test_the_wait_is_capped_and_a_second_busy_round_gives_a_clear_message():
    out, calls, slept = _run([_busy(delay="45s")] * (2 * len(MODELS)))
    assert isinstance(out, resumeai.AIBusy) and not out.daily, out
    assert slept == [20.0] and len(calls) == 2 * len(MODELS), (calls, slept)
    assert "busy right now" in str(out) and "free tier" not in str(out) and out.retry_in >= 30, (str(out), out.retry_in)


def test_used_up_for_the_day_is_not_retried_and_says_when_it_is_back():
    out, calls, slept = _run([_busy(per_day=True)] * len(MODELS))
    assert isinstance(out, resumeai.AIBusy) and out.daily, out
    assert slept == [] and calls == MODELS, (calls, slept)        # waiting a few seconds can't help
    assert "today’s limit" in str(out) and "midnight Pacific" in str(out), str(out)
    assert 0 < out.retry_in <= 25 * 3600, out.retry_in


def test_a_retired_model_is_skipped_and_other_errors_are_not_hidden():
    out, calls, _ = _run([errors.APIError(404, {"error": {"code": 404, "status": "NOT_FOUND"}}), True])
    assert out.ok and calls == MODELS[:2], calls
    try:
        _run([errors.APIError(400, {"error": {"code": 400, "status": "INVALID_ARGUMENT"}})])
    except errors.APIError as e:
        assert e.code == 400
    else:
        raise AssertionError("a bad request must surface, not read as busy")


def test_the_server_says_it_was_busy_and_that_nothing_was_counted():
    """Through the API: the first draft can't start, so the person gets 503 with the reason, a Retry-After, and
    their pass still has the resume."""
    import time
    from fastapi.testclient import TestClient
    import livesearch
    import payments
    import server
    from sources import Job
    busy = resumeai.AIBusy("The AI writer is busy right now. Try again in a minute.", retry_in=40)
    real_ask, real_search = resumeai._ask_gemini, livesearch.search
    resumeai._ask_gemini = lambda *a, **k: (_ for _ in ()).throw(busy)    # uploads fall back to the rule-based reader
    desc = "Build React and TypeScript apps with Python and PostgreSQL. New grads welcome. " * 4
    job = livesearch.finish(Job("Greenhouse", "b1", "Software Engineer", "Northwind", "New York, NY",
                                "https://northwind.test/jobs/1", desc, time.strftime("%Y-%m-%d")))
    livesearch.search = lambda p, budget=24.0: ([job], {"Greenhouse": {"ok": True, "n": 1}})
    try:
        c = TestClient(server.app)
        assert c.post("/api/signup", json={"email": "ana@uni.test", "password": "correct-horse-1", "name": "Ana Ruiz"}).status_code == 200
        payments.grant_manual(server.conn().execute("SELECT id FROM users").fetchone()["id"], 14)
        cv = ("Ana Ruiz\nana@uni.test | (555) 010-0199\n\nEXPERIENCE\nSoftware Intern, Ledgerline. 2025\n"
              "- Built a React dashboard used by 40 agents\n\nSKILLS\nPython, React, TypeScript, PostgreSQL\n")
        assert c.post("/api/profile/resume", files={"file": ("ana.txt", cv.encode(), "text/plain")}).status_code == 200
        c.put("/api/profile/prefs", json={"titles": ["Software Engineer"], "yoe": 0, "cities": [], "work": []})
        assert c.post("/api/search", json={}).status_code == 200
        before = c.get("/api/ai-resumes").json()["usage"]
        r = c.post("/api/ai-resume", json={"job_key": job.key})
        assert r.status_code == 503, (r.status_code, r.text)
        assert "busy right now" in r.json()["detail"] and "wasn’t counted" in r.json()["detail"], r.json()
        assert r.headers.get("retry-after") == "40", dict(r.headers)
        after = c.get("/api/ai-resumes").json()["usage"]
        assert after == before and after["left"] == 5 and after["credits"] == 14, (before, after)
    finally:
        resumeai._ask_gemini, livesearch.search = real_ask, real_search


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
