"""Email job alerts for Pro users: new postings that score 70+ against their resume.

Runs after each refresh (Vercel Cron / GitHub Actions, or the local scheduler). Each user gets at most
one email per run, and only for jobs first seen since their previous alert.
"""
import html
import json
import time

import emailer
import jobstore
import roles
from db import conn
from growth import SITE_URL
from scorer import rank
from sources import log

MIN_SCORE = 70
MAX_JOBS = 8


def send_due(cfg: dict) -> int:
    if not emailer.enabled():
        return 0
    db, now = conn(), time.time()
    users = db.execute("""SELECT u.id, u.email, u.name, u.yoe, u.last_alert, u.prefs, r.skills FROM users u
                          JOIN resumes r ON r.user_id = u.id
                          WHERE u.pro_until > ? AND COALESCE(u.alerts, 1) = 1 AND COALESCE(u.verified, 0) = 1
                          AND r.skills IS NOT NULL""", (now,)).fetchall()
    if not users:
        return 0
    pool = jobstore.pool()
    sent = 0
    for u in users:
        since = u["last_alert"] or (now - 86400)
        fresh = [j for j in pool if (j.extra.get("first_seen") or 0) > since]
        if not fresh:
            continue
        picked = roles.clean(json.loads(u["prefs"] or "{}").get("roles", []))
        top = [s for s in rank(fresh, set(json.loads(u["skills"])), {**cfg, "roles": picked}, yoe=u["yoe"], limit=MAX_JOBS)
               if s.score >= MIN_SCORE]
        if not top:
            continue
        e = html.escape
        rows = "".join(
            f"<tr><td style='padding:10px 0;border-top:1px solid #eee'><b style='color:#7c4dff'>{s.score}%</b></td>"
            f"<td style='padding:10px 12px;border-top:1px solid #eee'><a href='{e(s.job.url)}' style='color:#14151f;font-weight:600'>"
            f"{e(s.job.title)}</a><br><span style='color:#6b7080'>{e(s.job.company)} · {e(s.job.location[:60])}</span></td></tr>"
            for s in top)
        body = (f"<p>Hi {e((u['name'] or '').split(' ')[0] or 'there')}, {len(top)} new "
                f"{'job fits' if len(top) == 1 else 'jobs fit'} your resume. Early applicants hear back more often.</p>"
                f"<table style='border-collapse:collapse;width:100%'>{rows}</table>"
                + emailer.button(f"{SITE_URL}/#/matches?utm_source=alert", "See all my matches")
                + f"<p style='color:#6b7080;font-size:12px'>Turn alerts off any time in <a href='{SITE_URL}/#/settings'>Settings</a>.</p>")
        if emailer.send(u["email"], f"{len(top)} new {'job matches' if len(top) > 1 else 'job match'}: "
                        f"{top[0].job.title} at {top[0].job.company}", body):
            db.execute("UPDATE users SET last_alert=? WHERE id=?", (now, u["id"]))
            sent += 1
    log(f"Job alerts sent: {sent}")
    return sent
