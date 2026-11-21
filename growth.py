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
import region
from db import get_meta, set_meta
from scorer import JUNIOR_TITLE, SENIOR_TITLE
from sources import Job

SITE_URL = os.environ.get("SITE_URL", "http://127.0.0.1:8000").rstrip("/")
IST = timezone(timedelta(hours=5, minutes=30))

# slug -> (H1, meta description, filter)
# US metro pages: slug -> the metro's name in region.METROS (its place words live there).
CITIES = {"san-francisco": "SF Bay Area", "new-york": "New York", "seattle": "Seattle", "austin": "Austin",
          "boston": "Boston", "los-angeles": "Los Angeles", "washington-dc": "Washington DC", "chicago": "Chicago"}
SKILL_PAGES = {"react-developer": ("React", "React"), "nodejs-developer": ("Node.js", "Node.js"),
               "python-developer": ("Python", "Python"), "java-developer": ("Java", "Java"),
               "full-stack-developer": ("Full Stack", None), "ai-ml-engineer": ("AI / ML Engineer", None)}


def _entry_level(j: Job) -> bool:
    """Open to someone with no experience: says so, or asks for none (see scorer.level)."""
    return not SENIOR_TITLE.search(j.title) and j.extra.get("level") in ("intern", "fresher", "entry", "unstated")


def categories() -> dict[str, dict]:
    cats = {"new-grad-software-jobs": {
        "label": "All new grad jobs",
        "h1": "New grad & entry-level software jobs in the US",
        "desc": "Entry-level software engineering jobs in the US, straight from employers' own career pages, checked every day.",
        "match": lambda j: True}}
    for slug, name in CITIES.items():
        cats[f"software-jobs-{slug}"] = {
            "label": name,
            "h1": f"Entry-level software jobs in {name}",
            "desc": f"New grad and junior software jobs in {name}, from employers' own career pages, checked every day.",
            "match": lambda j, name=name: name in region.metros_of(j.location)}
    for slug, (name, skill) in SKILL_PAGES.items():
        if skill:
            fn = lambda j, skill=skill: skill in j.extra.get("skills", [])
        elif slug == "full-stack-developer":
            fn = lambda j: re.search(r"full[\s-]?stack|mern", j.title, re.I)
        else:
            fn = lambda j: re.search(r"\b(ai|ml|machine learning|llm|genai|gen ai|data scientist)\b", j.title, re.I)
        cats[f"{slug}-jobs"] = {"label": name, "h1": f"{name} jobs for new grads & juniors", "skill": skill,
                                "desc": f"Entry-level {name} jobs from company career pages, refreshed every few hours.", "match": fn}
    cats["remote-software-jobs"] = {"label": "Remote", "h1": "Remote entry-level software jobs (open to the US)",
                                    "desc": "Remote software jobs open to people in the US, for new grads and juniors.",
                                    "match": lambda j: "remote" in j.location.lower()}
    return cats


def jobs_for(slug: str, limit: int = 60) -> list[Job]:
    cat = categories()[slug]
    out = [j for j in jobstore.pool() if _entry_level(j) and cat["match"](j)]
    out.sort(key=lambda j: j.posted or "", reverse=True)
    return out[:limit]


OG_DESC = ("OfferOrbit reads US employers' own career pages every day, scores every opening against your resume, and "
           "rewrites your resume for the jobs you pick. No ghost jobs, nothing invented, nothing that renews.")


def og_tags(title: str, desc: str, url: str) -> str:
    """Link previews for WhatsApp, LinkedIn, X and Telegram, the channels people share the site in."""
    e = html.escape
    return (f'<meta property="og:type" content="website"><meta property="og:site_name" content="OfferOrbit">'
            f'<meta property="og:title" content="{e(title)}"><meta property="og:description" content="{e(desc)}">'
            f'<meta property="og:url" content="{e(url)}"><meta property="og:image" content="{SITE_URL}/static/og.png">'
            f'<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">'
            f'<meta property="og:image:alt" content="OfferOrbit: a new resume for every job">'
            f'<meta property="og:locale" content="en_IN"><meta name="twitter:card" content="summary_large_image">')


def _short_date(iso: str) -> str:
    try:
        d = datetime.fromisoformat((iso or "")[:10])
    except ValueError:
        return ""
    return f"{d.day} {d:%b}"


SEO_CSS = """
@font-face{font-family:Geist;font-style:normal;font-weight:400 700;font-display:swap;src:url("/static/fonts/geist-latin.woff2") format("woff2");unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2212}
@font-face{font-family:Geist;font-style:normal;font-weight:400 700;font-display:swap;src:url("/static/fonts/geist-latin-ext.woff2") format("woff2");unicode-range:U+0100-02BA,U+20A0-20AB,U+20AD-20C4}
:root{color-scheme:dark;--bg:#05060a;--surface:#0c0e15;--surface-2:#1a1d28;--tone:#1a1d28;--fg:#eef0f6;--mute:#969bab;--acc:#3b5bff;--acc-ink:#5470ff;--acc-text:#9cadff;--acc-soft:#131a3a}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 Geist,system-ui,sans-serif;-webkit-font-smoothing:antialiased}
#stars{position:fixed;inset:0;width:100%;height:100%;z-index:0;pointer-events:none}
.bar,.seo,footer{position:relative;z-index:1}
a{color:inherit}
:focus-visible{outline:2px solid var(--acc-text);outline-offset:2px}
.bar{display:flex;align-items:center;justify-content:space-between;gap:16px;max-width:1240px;margin:0 auto;padding:14px 20px}
.brand{display:flex;align-items:center;gap:10px;font-weight:600;font-size:19px;text-decoration:none;letter-spacing:-.01em}
.brand svg{display:block;height:24px;width:auto}
.btn{display:inline-flex;align-items:center;min-height:44px;padding:0 20px;border-radius:999px;background:var(--acc);color:#fff;
  font-weight:600;font-size:15px;text-decoration:none;white-space:nowrap;transition:background .15s}
.btn:hover{background:var(--acc-ink)}
.seo{max-width:880px;margin:0 auto;padding:56px 20px 96px}
.seo h1{font:600 clamp(34px,5vw,56px)/1.02 Geist,sans-serif;letter-spacing:-.04em;margin:0 0 14px;text-wrap:balance}
.lead{font-size:18px;margin:0 0 28px;max-width:40em}
.lead b{font-variant-numeric:tabular-nums}
.seo-links{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:36px}
.seo-links a{display:inline-flex;align-items:center;font-size:14px;font-weight:500;color:var(--mute);text-decoration:none;padding:0 14px;min-height:36px;border-radius:999px;background:var(--tone)}
.seo-links a:hover{color:var(--fg)}
.seo-links a[aria-current]{background:var(--fg);color:var(--bg)}
.seo-cta{display:flex;gap:16px 24px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:24px;border-radius:14px;
  margin-bottom:12px;background:var(--acc-soft)}
.seo-cta b{display:block;font-size:19px;letter-spacing:-.01em}
.seo-cta span{color:var(--mute)}
.seo ul{list-style:none;margin:0;padding:0;display:grid;gap:4px}
.seo-job{padding:18px 20px;border-radius:12px;background:var(--surface)}
.seo-job>a{font-weight:600;font-size:17px;line-height:1.35;text-decoration:none}
.seo-job>a:hover{color:var(--acc-text);text-decoration:underline;text-underline-offset:3px}
.seo-sub{color:var(--mute);font-size:15px;margin-top:2px}
.seo-skills{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.seo-skills span{font-size:13px;padding:3px 10px;border-radius:999px;background:var(--surface-2);color:#c4c8d4}
.seo-empty{padding:24px;border-radius:12px;background:var(--surface)}
footer{max-width:880px;margin:0 auto;padding:0 20px 48px;color:var(--mute);font-size:14px}
@media (max-width:560px){.bar .btn{padding:0 16px;font-size:14px}.seo{padding-top:32px}}
"""
# The logo, inline so the page needs no extra request: the planet stays Orbit Blue, the ring and name take the text colour.
_LOGO_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static", "brand", "svg", "offerorbit-logo.svg")
with open(_LOGO_FILE, encoding="utf-8") as _f:
    LOGO = re.sub(r' width="[^"]*" height="[^"]*" role="img" aria-label="OfferOrbit"><title>OfferOrbit</title>',
                  ' aria-hidden="true" focusable="false">', _f.read().strip(), count=1).replace("#0c0d11", "currentColor")
ICONS = ('<link rel="icon" href="/static/brand/favicon.ico" sizes="32x32">'
         '<link rel="icon" href="/static/brand/favicon.svg" type="image/svg+xml">'
         '<link rel="apple-touch-icon" href="/static/brand/png/apple-touch-icon.png">')


def render_page(slug: str | None) -> str:
    """Server-rendered, crawlable HTML (no JS needed) that funnels visitors to the search. Same look as the app."""
    e = html.escape
    cats = categories()
    if slug:
        cat = cats[slug]
        h1, desc, jobs = cat["h1"], cat["desc"], jobs_for(slug)
        lead = cat.get("skill")
    else:
        lead = None
        h1, desc = "Software jobs for new grads & juniors", "Browse entry-level software jobs in the US by city and skill."
        jobs = jobs_for("new-grad-software-jobs", 30)

    def row(j: Job) -> str:
        when = _short_date(j.posted)
        have = j.extra.get("skills", [])  # on a skill's page, that skill's chip comes first
        skills = "".join(f"<span>{e(s)}</span>" for s in ([lead] if lead in have else []) + [x for x in have if x != lead][:5 - (lead in have)])
        return (f'<li class="seo-job"><a href="{e(j.url)}" rel="nofollow noopener" target="_blank">{e(j.title)}</a>'
                f'<div class="seo-sub">{e(j.company)} · {e(j.location)}{" · " + when if when else ""}</div>'
                f'<div class="seo-skills">{skills}</div></li>')
    rows = "".join(row(j) for j in jobs)
    links = "".join(f'<a href="/jobs/{s}"{" aria-current=page" if s == slug else ""}>{e(c["label"])}</a>'
                    for s, c in cats.items())
    canonical = f"{SITE_URL}/jobs/{slug}" if slug else f"{SITE_URL}/jobs"
    start = f"/?utm_source=seo&amp;utm_medium={e(slug or 'jobs')}#/start"
    empty = '<li class="seo-empty">No openings right now. New ones come in every day, so check back tomorrow.</li>'
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{e(h1)} · OfferOrbit</title><meta name="description" content="{e(desc)}"><link rel="canonical" href="{canonical}">
<meta name="theme-color" content="#05060a">{og_tags(h1 + " · OfferOrbit", desc, canonical)}
{ICONS}
<link rel="preload" href="/static/fonts/geist-latin.woff2" as="font" type="font/woff2" crossorigin>
<style>{SEO_CSS}</style></head><body><canvas id="stars" aria-hidden="true"></canvas>
<header class="bar"><a class="brand" href="/" aria-label="OfferOrbit home">{LOGO}</a>
<a class="btn" href="{start}">Score my resume</a></header>
<main class="seo"><h1>{e(h1)}</h1><p class="lead">{e(desc)} <b>{len(jobs)}</b> openings right now.</p>
<nav class="seo-links" aria-label="Browse jobs">{links}</nav>
<div class="seo-cta"><div><b>Which of these fit you?</b><span>Upload your resume and every job gets a score out of 100. Free, no account.</span></div>
<a class="btn" href="{start}">Score my resume</a></div>
<ul>{rows or empty}</ul></main>
<footer>Every listing links to the original posting, and you apply there. © {datetime.now(IST).year} OfferOrbit · <a href="/legal">Terms and privacy</a></footer>
<script src="/static/stars.js" defer></script><script>addEventListener("load",()=>window.Stars&&Stars.setMode("app"))</script>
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
