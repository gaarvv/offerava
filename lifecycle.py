"""Revenue emails, sent from the refresh cron (Vercel Cron / GitHub Actions / local scheduler).

    abandoned   started a checkout 2h-3d ago and never paid or sent a UTR   -> "still want it?"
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
    return f"₹{payments.PLANS[plan]['amount'] // 100}"


def send_due() -> dict:
    if not emailer.enabled():
        return {}
    db, now, sent = conn(), time.time(), {"abandoned": 0, "expiring": 0, "expired": 0}

    # Started checkout, never finished. One nudge per person per week.
    for r in db.execute(
            "SELECT u.id, u.email, u.name, p.plan FROM payments p JOIN users u ON u.id=p.user_id "
            "WHERE p.status='created' AND p.created BETWEEN ? AND ? AND u.pro_until < ? "
            "AND NOT EXISTS (SELECT 1 FROM payments q WHERE q.user_id=p.user_id AND q.created>=p.created "
            "AND q.status IN ('paid','claimed')) GROUP BY u.id, u.email, u.name, p.plan",
            (now - 3 * DAY, now - 2 * 3600, now)).fetchall():
        if _sent(r["id"], "mail_abandon", now - 7 * DAY) or r["plan"] not in payments.PLANS:
            continue
        plan = payments.PLANS[r["plan"]]
        how = ("Scan the QR with any UPI app, then enter the 12-digit UPI reference so we can confirm it."
               if payments.mode() == "upi" else "It takes under a minute by UPI, card or net banking.")
        if emailer.send(r["email"], f"Your {plan['name']} is one step away",
                        f"<p>Hi {_first(r['name'])}, you started getting <b>{html.escape(plan['name'])}</b> "
                        f"({_price(r['plan'])}) but didn't finish. {how}</p>"
                        "<p>Stuck on something? Just reply to this email and we'll help.</p>"
                        + emailer.button(f"{SITE_URL}/#/billing?utm_source=email_abandon", "Finish my order")):
            track("mail_abandon", user_id=r["id"])
            sent["abandoned"] += 1

    # Pro ending within 2 days.
    for r in db.execute("SELECT id, email, name, pro_until FROM users WHERE pro_until BETWEEN ? AND ?",
                        (now, now + 2 * DAY)).fetchall():
        if _sent(r["id"], "mail_expiring", r["pro_until"] - 4 * DAY):
            continue
        day = time.strftime("%d %b", time.gmtime(r["pro_until"] + 19800))
        if emailer.send(r["email"], f"Your OfferOrbit Pro ends on {day}",
                        f"<p>Hi {_first(r['name'])}, your Pro ends on <b>{day}</b>. After that, job alerts stop and "
                        "tailoring goes back to the free limit.</p>"
                        f"<p>Still applying? Placement season (90 days) is {_price('pro_season')}, and a 7-day "
                        f"sprint is {_price('pro_week')}. Buying now adds to the days you have left.</p>"
                        + emailer.button(f"{SITE_URL}/#/billing?utm_source=email_expiring", "Extend Pro")):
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
                        f"<p>Pick it back up from {_price('pro_week')} for 7 days whenever you're applying again.</p>"
                        + emailer.button(f"{SITE_URL}/#/billing?utm_source=email_expired", "Get Pro again")):
            track("mail_expired", user_id=r["id"])
            sent["expired"] += 1

    log(f"Lifecycle emails sent: {sent}")
    return sent
