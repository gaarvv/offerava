"""What the AI costs, who it's for, and when it stops. Every paid model call in the app goes through call() here.

The limits, from the one a person sees to the one nobody should ever reach:

    resumes in the pass   users.ai_credits: each pass comes with a number of AI resumes (payments.PLANS), one is taken
                          when a resume starts and given back if its first draft fails
    resumes a day         AI_RESUMES_PER_DAY, so one account can't use a whole pass (then ask for a refund) in an hour
    dollars per resume    AI_RESUME_CEILING_USD: a resume that runs long stops being polished instead of costing more.
                          Pass size x this ceiling is less than the pass's price, so a pass costs less than it made
    dollars per account   a day's resumes at that ceiling, failed attempts and uploads included; and over its whole life,
                          the resumes it was ever given (bought, invited, gifted) at that ceiling. This one is what
                          keeps every sale profitable: nobody can use more AI than their passes paid for
    dollars for the site  AI_DAILY_BUDGET_USD and AI_MONTHLY_BUDGET_USD: past either, the AI pauses for everyone

A call nobody is paying for is refused: call() raises unless the code around it said whose it is with on_behalf().
So a new endpoint that forgets to check for a pass fails instead of spending.

Money is held before a call (the most it could cost) and corrected to what it did cost after. Two requests at once
can't both squeeze under a limit, and a call cut off halfway, whose cost we never hear, stays counted at its most.
The resume's ceiling is the one soft limit: a call goes ahead if half its most fits, because real calls cost less than
that, and holding out for the most would skip the last checks of ordinary resumes.
"""
import contextlib
import contextvars
import os
import time
from datetime import datetime, timedelta, timezone

from db import conn
from sources import log

PER_DAY = int(os.environ.get("AI_RESUMES_PER_DAY", "5"))
RESUME_CEILING = float(os.environ.get("AI_RESUME_CEILING_USD", "0.40"))  # Sonnet 5.6 measured at $0.16-0.22
USER_DAILY = PER_DAY * RESUME_CEILING  # everything one account can spend in a day, failed attempts and uploads included
DAILY_BUDGET = float(os.environ.get("AI_DAILY_BUDGET_USD", "15"))
MONTHLY_BUDGET = float(os.environ.get("AI_MONTHLY_BUDGET_USD", "150"))
READS_PER_DAY = 5      # uploads the AI reads per account a day; after that the rule-based reader does it
LEGACY_CREDITS = 15    # Pro accounts from before passes came with a number of resumes

# US dollars per million tokens: input, cache write (5 min), cache read, output. First matching prefix wins.
# Claude: platform.claude.com/docs/en/about-claude/pricing. Gemini: the prices from January 1, 2027. Checked 2026-12-29.
PRICES = [
    ("claude-haiku-5-5", (0.10, 0.125, 0.01, 0.50)),
    ("claude-haiku-4-5", (1.0, 1.25, 0.10, 5.0)),
    ("claude-sonnet-5-6", (2.0, 2.5, 0.10, 10.0)),
    ("claude-sonnet-5-5", (2.0, 2.5, 0.10, 10.0)),
    ("claude-sonnet-5", (2.0, 2.5, 0.20, 10.0)),
    ("claude-opus-5-6", (4.0, 5.0, 0.20, 20.0)),
    ("claude-opus-5-5", (4.0, 5.0, 0.20, 20.0)),
    ("claude-opus-", (5.0, 6.25, 0.50, 25.0)),
    ("claude-fable-5-2", (8.0, 10.0, 0.20, 40.0)),
    ("gemini-", (1.5, 1.5, 0.15, 7.5)),
]
UNKNOWN = (10.0, 12.5, 1.0, 50.0)  # a model not listed counts at the dearest rate: too careful beats too late
HAIKU_LONG = 100_000               # Haiku 5.5 prompts over this many tokens cost five times as much


class AIBusy(RuntimeError):
    """The AI couldn't take the request: busy for a moment, or out of today's allowance (daily). The message is for
    the person; retry_in is seconds until trying again makes sense."""

    def __init__(self, message: str, retry_in: int = 60, daily: bool = False):
        super().__init__(message)
        self.retry_in, self.daily = retry_in, daily


class Spent(RuntimeError):
    """This resume has had all the AI work it's allowed: finish it with what there is."""


class NoCredits(RuntimeError):
    """The pass has no AI resumes left."""


class DayFull(RuntimeError):
    """Today's AI resumes are used up; the pass still has some."""


# ----------------------------------------------------------------------------- the day, US Eastern
def _eastern():
    try:
        from zoneinfo import ZoneInfo
        return ZoneInfo("America/New_York")
    except Exception:  # no tz database (Windows without tzdata): Eastern standard time
        return timezone(timedelta(hours=-5))


def day() -> str:
    return datetime.fromtimestamp(time.time(), _eastern()).strftime("%Y-%m-%d")


def _to_midnight() -> int:
    now = datetime.fromtimestamp(time.time(), _eastern())
    return int(((now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0) - now).total_seconds())


# ----------------------------------------------------------------------------- the running totals (table ai_spend)
def _add(key: str, usd: float = 0.0, calls: int = 0) -> tuple[float, int]:
    """Add to one total and return it, in one atomic statement."""
    r = conn().execute("INSERT INTO ai_spend(k, usd, calls, updated) VALUES(?,?,?,?) ON CONFLICT(k) DO UPDATE SET "
                       "usd=ai_spend.usd + excluded.usd, calls=ai_spend.calls + excluded.calls, updated=excluded.updated "
                       "RETURNING usd, calls", (key, float(usd), calls, time.time())).fetchone()
    return r["usd"], r["calls"]


def total(key: str) -> tuple[float, int]:
    r = conn().execute("SELECT usd, calls FROM ai_spend WHERE k=?", (key,)).fetchone()
    return (r["usd"], r["calls"]) if r else (0.0, 0)


def site_keys() -> tuple[str, str]:
    d = day()
    return f"day:{d}", f"month:{d[:7]}"


# ----------------------------------------------------------------------------- what a call costs
def _rates(model: str, prompt: int = 0) -> tuple[float, float, float, float]:
    r = next((p for prefix, p in PRICES if model.startswith(prefix)), UNKNOWN)
    return tuple(x * 5 for x in r) if model.startswith("claude-haiku-5-5") and prompt > HAIKU_LONG else r


def cost(model: str, fresh: int = 0, written: int = 0, read: int = 0, out: int = 0) -> float:
    i, w, c, o = _rates(model, fresh + written + read)
    return (fresh * i + written * w + read * c + out * o) / 1e6


def _claude_cost(model: str, usage) -> float:
    """From a Claude response's usage. When a fallback model stepped in, usage.iterations has each attempt."""
    n = lambda u, f: getattr(u, f, None) or 0  # noqa: E731
    tries = [t for t in (getattr(usage, "iterations", None) or [])
             if getattr(t, "type", "") in ("message", "fallback_message")]
    return sum(cost(getattr(u, "model", None) or model, n(u, "input_tokens"), n(u, "cache_creation_input_tokens"),
                    n(u, "cache_read_input_tokens"), n(u, "output_tokens")) for u in tries or [usage])


def _gemini_cost(model: str, usage) -> float:
    n = lambda f: getattr(usage, f, None) or 0  # noqa: E731
    cached = n("cached_content_token_count")
    return cost(model, max(0, n("prompt_token_count") - cached), 0, cached,
                n("candidates_token_count") + n("thoughts_token_count"))


def tokens(*texts: str) -> int:
    """At least how many tokens these texts are, estimated high (3 characters a token, plus the output schema)."""
    return sum(len(t or "") for t in texts) // 3 + 1500


# ----------------------------------------------------------------------------- one call
_payer: contextvars.ContextVar = contextvars.ContextVar("ai_payer", default=None)
alert = None  # server.py sets this: alert(period, spent, budget), called once at 80% of a budget and once when it's hit


@contextlib.contextmanager
def on_behalf(user_id: int, resume: str = ""):
    """The AI calls inside are for this account (which the caller has checked may have them), and for this resume."""
    t = _payer.set((user_id, resume))
    try:
        yield
    finally:
        _payer.reset(t)


class _Call:
    def __init__(self, model: str, worst: float):
        self.model, self.cost = model, worst  # until we hear what it cost, it cost the most it could

    def claude(self, r) -> None:
        if getattr(r, "usage", None) is not None:
            self.cost = _claude_cost(self.model, r.usage)

    def gemini(self, r) -> None:
        if getattr(r, "usage_metadata", None) is not None:
            self.cost = _gemini_cost(self.model, r.usage_metadata)


@contextlib.contextmanager
def call(model: str, prompt_tokens: int, max_out: int, unbilled: tuple = ()):
    """Around one model call. Holds the most it can cost, or raises before anything is spent: Spent when this resume
    has reached its ceiling, AIBusy when the account's day or the site's budget has. `unbilled`: the errors that mean
    the provider never ran it (its error responses, not timeouts), which free the hold."""
    who = _payer.get()
    if who is None:
        raise RuntimeError("AI call with no paying account behind it (see aimeter.on_behalf)")
    user_id, resume = who
    c = _Call(model, cost(model, written=prompt_tokens, out=max_out))
    held = c.cost
    keys = _hold(user_id, resume, held)
    try:
        yield c
    except unbilled:
        c.cost = 0.0
        raise
    finally:
        try:
            for k in keys:
                _add(k, c.cost - held)
            _watch()
        except Exception as e:  # the answer matters more than the books; the hold simply stays
            log(f"ai meter: couldn't settle {held:.3f} -> {c.cost:.3f}: {e!r}")


def _hold(user_id: int, resume: str, usd: float) -> list[str]:
    d, m = site_keys()
    limits = [(f"account:{user_id}", allowance(user_id)), (f"user:{user_id}:{d[4:]}", USER_DAILY), (d, DAILY_BUDGET), (m, MONTHLY_BUDGET)]
    if resume:
        limits.insert(0, (f"resume:{resume}", RESUME_CEILING))
    done = []
    for k, limit in limits:
        spent, _ = _add(k, usd, 1)
        done.append(k)
        if spent - (usd / 2 if k.startswith("resume:") else 0) <= limit:
            continue
        for x in done:
            _add(x, -usd, -1)
        if k.startswith("resume:"):
            raise Spent("This resume has reached its limit of AI work.")
        if k.startswith("account:"):
            log(f"ai meter: account {user_id} has used all the AI its passes paid for (${limit:.2f})")
            raise AIBusy("Your pass has used all the AI work it comes with. Email us if you still have AI resumes left, "
                         "and we’ll sort it out.", retry_in=86400, daily=True)
        if k.startswith("user:"):
            raise AIBusy("Your account has used all its AI work for today. It’s back after midnight Eastern time.",
                         retry_in=_to_midnight(), daily=True)
        log(f"ai meter: {k} is at its ${limit:g} budget, so AI calls are refused")
        _tell(k, 100, spent - usd, limit)
        raise AIBusy("The AI writer is paused for today. It’s back after midnight Eastern time." if k == d else
                     "The AI writer is paused for now. We’ve been told, and we’re on it.",
                     retry_in=_to_midnight(), daily=True)
    return done


def _watch() -> None:
    for k, limit in zip(site_keys(), (DAILY_BUDGET, MONTHLY_BUDGET)):
        spent = total(k)[0]
        if spent >= 0.8 * limit:
            _tell(k, 80, spent, limit)


def _tell(key: str, pct: int, spent: float, limit: float) -> None:
    if alert and _add(f"told:{pct}:{key}", calls=1)[1] == 1:  # the first to count it is the one that tells
        try:
            alert("today" if key.startswith("day:") else "this month", spent, limit)
        except Exception as e:
            log(f"ai meter: alert failed: {e!r}")


# ----------------------------------------------------------------------------- resumes in a pass
def credits(user_id: int) -> int:
    r = conn().execute("SELECT ai_credits FROM users WHERE id=?", (user_id,)).fetchone()
    return 0 if not r else LEGACY_CREDITS if r["ai_credits"] is None else r["ai_credits"]


def grant(user_id: int, n: int, legacy: bool = False) -> None:
    """Count n AI resumes toward all the account was ever given (negative for a refund). `legacy`: it has a running pass
    from before passes had a number."""
    key = f"allow:{user_id}"
    if legacy and not conn().execute("SELECT 1 FROM ai_spend WHERE k=?", (key,)).fetchone():
        n += LEGACY_CREDITS
    _add(key, calls=n)


def allowance(user_id: int) -> float:
    """The most this account may ever cost, in dollars."""
    r = conn().execute("SELECT calls FROM ai_spend WHERE k=?", (f"allow:{user_id}",)).fetchone()
    return max(0, r["calls"] if r else LEGACY_CREDITS) * RESUME_CEILING


def _slots(user_id: int) -> str:
    return f"resumes:{user_id}:{day()}"


def used_today(user_id: int) -> int:
    return total(_slots(user_id))[1]


def take(user_id: int) -> str:
    """Take one AI resume from the pass and from today. Returns the slot to hand to give_back(). The caller has checked
    that the account has Pro."""
    db, slot = conn(), _slots(user_id)
    db.execute("UPDATE users SET ai_credits=? WHERE id=? AND ai_credits IS NULL", (LEGACY_CREDITS, user_id))
    if not db.execute("UPDATE users SET ai_credits=ai_credits - 1 WHERE id=? AND ai_credits > 0 RETURNING ai_credits",
                      (user_id,)).fetchone():
        raise NoCredits()
    if _add(slot, calls=1)[1] > PER_DAY:
        give_back(user_id, slot)
        raise DayFull()
    return slot


def give_back(user_id: int, slot: str) -> None:
    _add(slot, calls=-1)
    conn().execute("UPDATE users SET ai_credits=ai_credits + 1 WHERE id=?", (user_id,))


def may_read(user_id: int) -> bool:
    """Count one AI reading of an upload; False once the account has had today's."""
    return _add(f"reads:{user_id}:{day()}", calls=1)[1] <= READS_PER_DAY


# ----------------------------------------------------------------------------- the admin dashboard
def report(since: float) -> dict:
    db, (d, m) = conn(), site_keys()
    rows = [dict(r) for r in db.execute("SELECT k, usd FROM ai_spend WHERE k LIKE 'resume:%' AND updated>=?", (since,))]
    by: dict[int, float] = {}
    for r in db.execute("SELECT k, usd FROM ai_spend WHERE k LIKE 'user:%' AND updated>=?", (since,)):
        uid = int(r["k"].split(":")[1])
        by[uid] = by.get(uid, 0.0) + r["usd"]
    top = []
    for uid, usd in sorted(by.items(), key=lambda x: -x[1])[:5]:
        u = db.execute("SELECT email FROM users WHERE id=?", (uid,)).fetchone()
        top.append({"email": u["email"] if u else f"#{uid}", "usd": round(usd, 4)})
    spent = sum(r["usd"] for r in db.execute("SELECT usd FROM ai_spend WHERE k LIKE 'day:%' AND updated>=?", (since,)))
    return {"spent": spent, "today": total(d)[0], "month": total(m)[0], "daily_budget": DAILY_BUDGET, "monthly_budget": MONTHLY_BUDGET,
            "resumes": len(rows), "per_resume": sum(r["usd"] for r in rows) / len(rows) if rows else 0.0,
            "dearest": max((r["usd"] for r in rows), default=0.0), "ceiling": RESUME_CEILING, "top": top}
