"""Revenue emails, sent from the refresh cron (Vercel Cron / GitHub Actions / local scheduler).

    abandoned   started a checkout 2h-3d ago and never paid                  -> "still want it?"
    expiring    Pro ends within 2 days                                       -> "extend before it stops"
    expired     Pro ended in the last 3 days                                 -> "your matches are still here"

Each kind goes to a person at most once per window (logged as mail_* events), so running the cron twice a
day never double-sends.
"""
import html
import time

import emailer
import payments
from db import conn, track
from growth import SITE_URL
from sources import log

DAY = 86400


def _sent(user_id: int, kind: str, since: float) -> bool:
    return bool(conn().execute("SELECT 1 FROM events WHERE user_id=? AND kind=? AND ts>=?",
                               (user_id, kind, since)).fetchone())


def _first(name: str | None) -> str:
    return html.escape((name or "").split(" ")[0] or "there")


def _price(plan: str) -> str:
    p = payments.PLANS[plan]
    return f"{'$' if p['currency'] == 'USD' else '₹'}{p['amount'] // 100}"


def _day(ts: float) -> str:
    """"Nov 24": the date in US Eastern time, where the daily AI allowance resets too."""
    t = time.gmtime(ts - 5 * 3600)
    return time.strftime("%b ", t) + str(t.tm_mday)


def send_due() -> dict:
    if not emailer.enabled():
        return {}
    db, now, sent = conn(), time.time(), {"abandoned": 0, "expiring": 0, "expired": 0, "opened": 0}

    # Asked on the billing page to hear when passes go on sale: once, as soon as live checkout is open.
    if payments.mode() == "dodo":
        for r in db.execute("SELECT DISTINCT u.id, u.email, u.name FROM events e JOIN users u ON u.id=e.user_id "
                            "WHERE e.kind='pass_notify'").fetchall():
            if _sent(r["id"], "mail_passes_open", 0):
                continue
            if emailer.send(r["email"], "Offerava passes are on sale",
                            f"<p>Hi {_first(r['name'])}, you asked us to tell you when passes go on sale. They are now: "
                            f"{_price('sprint')} for 2 weeks, {_price('month')} for 30 days, or {_price('season')} for "
                            "3 months. Each is a one-time payment, and nothing renews.</p>"
                            + emailer.button(f"{SITE_URL}/billing?utm_source=email_open", "See the passes")):
                track("mail_passes_open", user_id=r["id"])
                sent["opened"] += 1

    # Started checkout, never finished. One nudge per person per week.
    for r in db.execute(
            "SELECT u.id, u.email, u.name, p.plan FROM payments p JOIN users u ON u.id=p.user_id "
            "WHERE p.status='created' AND p.created BETWEEN ? AND ? AND u.pro_until < ? "
            "AND NOT EXISTS (SELECT 1 FROM payments q WHERE q.user_id=p.user_id AND q.created>=p.created "
            "AND q.status IN ('paid','claimed')) GROUP BY u.id, u.email, u.name, p.plan",
            (now - 3 * DAY, now - 2 * 3600, now)).fetchall():
        if _sent(r["id"], "mail_abandon", now - 7 * DAY) or r["plan"] not in payments.PUBLIC_PLANS:
            continue  # the retired ₹ plans can't be bought any more
        plan = payments.PLANS[r["plan"]]
        how = "Checkout takes about a minute, by card, Apple Pay or Google Pay."
        if emailer.send(r["email"], f"Your {plan['name']} is one step away",
                        f"<p>Hi {_first(r['name'])}, you started getting <b>{html.escape(plan['name'])}</b> "
                        f"({_price(r['plan'])}) but didn't finish. {how}</p>"
                        "<p>Stuck on something? Just reply to this email and we'll help.</p>"
                        + emailer.button(f"{SITE_URL}/billing?utm_source=email_abandon", "Finish my order")):
            track("mail_abandon", user_id=r["id"])
            sent["abandoned"] += 1

    # Pro ending within 2 days.
    for r in db.execute("SELECT id, email, name, pro_until FROM users WHERE pro_until BETWEEN ? AND ?",
                        (now, now + 2 * DAY)).fetchall():
        if _sent(r["id"], "mail_expiring", r["pro_until"] - 4 * DAY):
            continue
        day = _day(r["pro_until"])
        if emailer.send(r["email"], f"Your Offerava Pro ends on {day}",
                        f"<p>Hi {_first(r['name'])}, your Pro ends on <b>{day}</b>. After that, job alerts and AI "
                        "resumes stop. The ones you have stay in your account.</p>"
                        f"<p>Still applying? A Season pass (3 months) is {_price('season')}, and a 2-week Sprint "
                        f"is {_price('sprint')}. Buying now adds to the days you have left.</p>"
                        + emailer.button(f"{SITE_URL}/billing?utm_source=email_expiring", "Extend Pro")):
            track("mail_expiring", user_id=r["id"])
            sent["expiring"] += 1

    # Pro ended in the last 3 days.
    for r in db.execute("SELECT id, email, name, pro_until FROM users WHERE pro_until BETWEEN ? AND ?",
                        (now - 3 * DAY, now)).fetchall():
        if _sent(r["id"], "mail_expired", r["pro_until"]):
            continue
        if emailer.send(r["email"], "Your Pro has ended (your matches haven't)",
                        f"<p>Hi {_first(r['name'])}, your Pro just ended. Your matches, tracker and resume are all "
                        "still here, and new jobs keep coming in every day.</p>"
                        f"<p>Pick it back up from {_price('sprint')} for 2 weeks whenever you're applying again.</p>"
                        + emailer.button(f"{SITE_URL}/billing?utm_source=email_expired", "Get Pro again")):
            track("mail_expired", user_id=r["id"])
            sent["expired"] += 1

    log(f"Lifecycle emails sent: {sent}")
    return sent
