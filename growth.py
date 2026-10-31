"""Audience growth: public SEO job pages + a daily Telegram digest.

Both are free acquisition channels fed by the job pool we already scrape.

    python growth.py --dry-run      # print today's Telegram digest without sending
    python growth.py --send         # send it now (needs TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID)
"""
import html
import os
import re
import time
from datetime import datetime, timedelta, timezone

import requests

import jobstore
from db import get_meta, set_meta
from scorer import JUNIOR_TITLE, SENIOR_TITLE
from sources import Job

SITE_URL = os.environ.get("SITE_URL", "http://127.0.0.1:8000").rstrip("/")
IST = timezone(timedelta(hours=5, minutes=30))

# slug -> (H1, meta description, filter)
CITIES = {"bengaluru": ("Bengaluru", ("bengaluru", "bangalore")), "hyderabad": ("Hyderabad", ("hyderabad",)),
          "pune": ("Pune", ("pune",)), "gurugram": ("Gurugram", ("gurugram", "gurgaon")),
          "noida": ("Noida", ("noida",)), "chennai": ("Chennai", ("chennai",)), "mumbai": ("Mumbai", ("mumbai",))}
SKILL_PAGES = {"react-developer": ("React", "React"), "nodejs-developer": ("Node.js", "Node.js"),
               "python-developer": ("Python", "Python"), "java-developer": ("Java", "Java"),
               "full-stack-developer": ("Full Stack", None), "ai-ml-engineer": ("AI / ML Engineer", None)}


def _entry_level(j: Job) -> bool:
    """Open to someone with no experience: says so, or asks for none (see scorer.level)."""
    return not SENIOR_TITLE.search(j.title) and j.extra.get("level") in ("intern", "fresher", "entry", "unstated")


def categories() -> dict[str, dict]:
    cats = {"fresher-software-jobs-india": {
        "label": "All fresher jobs",
        "h1": "Fresher & entry-level software jobs in India",
        "desc": "Fresh entry-level software engineering jobs in India from top company career pages, updated every few hours.",
        "match": lambda j: True}}
    for slug, (name, keys) in CITIES.items():
        cats[f"software-jobs-{slug}"] = {
            "label": name,
            "h1": f"Entry-level software jobs in {name}",
            "desc": f"Latest fresher and junior software developer jobs in {name}, updated every few hours.",
            "match": lambda j, keys=keys: any(k in j.location.lower() for k in keys)}
    for slug, (name, skill) in SKILL_PAGES.items():
        if skill:
            fn = lambda j, skill=skill: skill in j.extra.get("skills", [])
        elif slug == "full-stack-developer":
            fn = lambda j: re.search(r"full[\s-]?stack|mern", j.title, re.I)
        else:
            fn = lambda j: re.search(r"\b(ai|ml|machine learning|llm|genai|gen ai|data scientist)\b", j.title, re.I)
        cats[f"{slug}-jobs"] = {"label": name, "h1": f"{name} jobs for freshers & juniors",
                                "desc": f"Entry-level {name} jobs from company career pages, refreshed every few hours.", "match": fn}
    cats["remote-software-jobs"] = {"label": "Remote", "h1": "Remote entry-level software jobs (open to India)",
                                    "desc": "Remote software jobs that hire from India or worldwide, for freshers and juniors.",
                                    "match": lambda j: "remote" in j.location.lower()}
    return cats


def jobs_for(slug: str, limit: int = 60) -> list[Job]:
    cat = categories()[slug]
    out = [j for j in jobstore.pool() if _entry_level(j) and cat["match"](j)]
    out.sort(key=lambda j: j.posted or "", reverse=True)
    return out[:limit]


def render_page(slug: str | None) -> str:
    """Server-rendered, crawlable HTML (no JS needed) that funnels visitors to sign up."""
    e = html.escape
    cats = categories()
    if slug:
        cat = cats[slug]
        h1, desc, jobs = cat["h1"], cat["desc"], jobs_for(slug)
    else:
        h1, desc = "Fresh software jobs for freshers & juniors", "Browse entry-level software jobs in India by city and skill."
        jobs = jobs_for("fresher-software-jobs-india", 30)
    rows = "".join(f"""<li class="seo-job"><div><a href="{e(j.url)}" rel="nofollow noopener" target="_blank">{e(j.title)}</a>
        <div class="jsub">{e(j.company)} · {e(j.location)}{' · ' + e(j.posted) if j.posted else ''}</div>
        <div class="chips">{''.join(f'<span class="chip plain">{e(s)}</span>' for s in j.extra.get('skills', [])[:5])}</div></div></li>""" for j in jobs)
    links = "".join(f'<a href="/jobs/{s}" class="{"on" if s == slug else ""}">{e(c["label"])}</a>'
                    for s, c in cats.items())
    canonical = f"{SITE_URL}/jobs/{slug}" if slug else f"{SITE_URL}/jobs"
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{e(h1)} · OfferOrbit</title><meta name="description" content="{e(desc)}"><link rel="canonical" href="{canonical}">
<meta property="og:title" content="{e(h1)}"><meta property="og:description" content="{e(desc)}">
<link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/static/app.css"><style>
.seo{{position:relative;z-index:2;max-width:980px;margin:0 auto;padding:110px 16px 60px}}
.seo h1{{font:700 clamp(30px,5vw,46px)/1.1 "Space Grotesk";letter-spacing:-.02em;margin:0 0 10px}}
.seo .lead{{color:var(--mute);margin:0 0 20px}}
.seo-links{{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:22px}}
.seo-links a{{font-size:13px;color:var(--mute);text-decoration:none;padding:6px 11px;border-radius:999px;border:1px solid var(--line)}}
.seo-links a.on,.seo-links a:hover{{color:var(--fg);background:rgba(255,255,255,.06)}}
.seo-cta{{display:flex;gap:16px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:20px;border-radius:18px;margin-bottom:20px;
  background:linear-gradient(120deg,rgba(139,92,246,.22),rgba(34,211,238,.12));border:1px solid var(--line-2)}}
.seo-cta b{{font:600 17px "Space Grotesk"}}
.seo ul{{list-style:none;margin:0;padding:0;border-radius:18px;background:var(--surface);border:1px solid var(--line);overflow:hidden}}
.seo-job{{padding:16px 18px;border-top:1px solid rgba(150,160,255,.07)}}.seo-job:first-child{{border-top:0}}
.seo-job a{{font:600 16px "Space Grotesk";text-decoration:none}}.seo-job a:hover{{color:var(--c)}}
.seo-job .chips{{margin-top:8px}}
</style></head><body>
<header class="nav" style="animation:none"><a class="brand" href="/"><span class="orb"></span>OfferOrbit</a>
<div class="nav-cta"><a class="btn sm primary" href="/?utm_source=seo&utm_medium={e(slug or 'jobs')}#/">Match my resume</a></div></header>
<main class="seo"><h1>{e(h1)}</h1><p class="lead">{e(desc)} {len(jobs)} openings right now.</p>
<nav class="seo-links" aria-label="Browse jobs">{links}</nav>
<div class="seo-cta"><div><b>Which of these actually fit you?</b><div class="jsub">Upload your resume and get every job scored 0–100 on your skills. Free.</div></div>
<a class="btn primary" href="/?utm_source=seo&utm_medium={e(slug or 'jobs')}#/">Get my match scores →</a></div>
<ul>{rows or '<li class="seo-job">No openings right now. Check back in a few hours.</li>'}</ul></main>
</body></html>"""


def sitemap() -> str:
    urls = [SITE_URL + "/", SITE_URL + "/jobs"] + [f"{SITE_URL}/jobs/{s}" for s in categories()]
    today = datetime.now(IST).date().isoformat()
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
            + "".join(f"<url><loc>{u}</loc><lastmod>{today}</lastmod><changefreq>daily</changefreq></url>" for u in urls)
            + "</urlset>")


# ----------------------------------------------------------------------------- Telegram
def digest_text(limit: int = 10) -> str | None:
    since = time.time() - 36 * 3600
    jobs = [j for j in jobstore.pool() if (j.extra.get("first_seen") or 0) >= since and _entry_level(j)]
    jobs.sort(key=lambda j: (bool(JUNIOR_TITLE.search(j.title)), j.posted or ""), reverse=True)
    if not jobs:
        return None
    e = html.escape
    lines = [f"<b>🛰 {len(jobs[:limit])} fresh entry-level tech jobs · {datetime.now(IST):%d %b}</b>", ""]
    for j in jobs[:limit]:
        lines.append(f"• <a href=\"{e(j.url)}\">{e(j.title)}</a>\n   {e(j.company)} · {e(j.location)}")
    lines += ["", f"🎯 See which ones fit <i>your</i> resume (free): {SITE_URL}/?utm_source=telegram"]
    return "\n".join(lines)


def telegram(text: str) -> bool:
    """A plain message to the Telegram chat the digest goes to (the founder's), e.g. "a payment to confirm"."""
    token, chat = os.environ.get("TELEGRAM_BOT_TOKEN"), os.environ.get("TELEGRAM_CHAT_ID")
    if not (token and chat):
        return False
    try:
        return requests.post(f"https://api.telegram.org/bot{token}/sendMessage", timeout=10,
                             json={"chat_id": chat, "text": text, "disable_web_page_preview": True}).ok
    except requests.RequestException:
        return False


def send_digest(force: bool = False) -> bool:
    token, chat = os.environ.get("TELEGRAM_BOT_TOKEN"), os.environ.get("TELEGRAM_CHAT_ID")
    if not (token and chat):
        return False
    today = datetime.now(IST).date().isoformat()
    if not force and get_meta("last_digest") == today:
        return False
    text = digest_text()
    if not text:
        return False
    r = requests.post(f"https://api.telegram.org/bot{token}/sendMessage", timeout=20, json={
        "chat_id": chat, "text": text, "parse_mode": "HTML", "disable_web_page_preview": True})
    if r.ok:
        set_meta("last_digest", today)
    return r.ok


def maybe_send_daily() -> None:
    """Called from the server scheduler: post once a day after 9:30 IST."""
    now = datetime.now(IST)
    if (now.hour, now.minute) >= (9, 30):
        send_digest()


if __name__ == "__main__":
    import sys
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if "--send" in sys.argv:
        print("sent" if send_digest(force=True) else "not sent (missing env vars or no new jobs)")
    else:
        print(digest_text() or "No new jobs in the last 36 hours.")
