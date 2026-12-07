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

import companies
import h1b
import jobstore
import region
from db import DatabaseDown, get_meta, set_meta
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


# bank and corporate ranks that SENIOR_TITLE misses ("Product Developer, SVP")
EXEC_TITLE = re.compile(r"\b(?:s?vp|avp|vice president|director|head of)\b", re.I)


def _entry_level(j: Job) -> bool:
    """Open to someone with no experience: says so, or asks for none (see scorer.level)."""
    return (not SENIOR_TITLE.search(j.title) and not EXEC_TITLE.search(j.title)
            and j.extra.get("level") in ("intern", "fresher", "entry", "unstated"))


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
    # Visa pages: the posting says it sponsors, or the company had new H-1Bs approved and the posting doesn't refuse.
    fy = h1b.SPAN
    cats["visa-sponsorship-jobs"] = {
        "label": "H-1B track record", "h1": "Entry-level software jobs at companies with an H-1B track record",
        "desc": f"New grad and junior software jobs at companies USCIS approved new H-1B petitions for (fiscal {fy}), "
                "or whose posting says it sponsors. Checked every day.", "match": sponsor_ok}
    for slug, name in CITIES.items():
        cats[f"visa-sponsorship-jobs-{slug}"] = {
            "label": f"H-1B track record · {name}", "h1": f"Entry-level jobs in {name} at companies with an H-1B track record",
            "desc": f"Entry-level software jobs in {name} at companies with new H-1B approvals on record (USCIS, fiscal "
                    f"{fy}), or whose posting says it sponsors.",
            "match": lambda j, name=name: sponsor_ok(j) and name in region.metros_of(j.location)}
    return cats


def sponsor_ok(j: Job) -> bool:
    """A job worth an international student's click: says it sponsors, or the company has new H-1B approvals on record
    and the posting doesn't say no (or ask for citizenship)."""
    said = j.extra.get("sponsor", "")
    if said == "yes":
        return True
    rec = h1b.for_job(j)
    return said not in ("no", "citizen") and bool(rec and rec["new"])


def jobs_for(slug: str, limit: int = 60) -> list[Job]:
    cat = categories()[slug]
    out = [j for j in jobstore.pool() if _entry_level(j) and cat["match"](j)]
    out.sort(key=lambda j: j.posted or "", reverse=True)
    return out[:limit]


OG_DESC = ("BestFit reads US employers' own career pages every day, scores every opening against your resume, and "
           "rewrites your resume for the jobs you pick. No ghost jobs, nothing invented, nothing that renews.")


def og_tags(title: str, desc: str, url: str) -> str:
    """Link previews for WhatsApp, LinkedIn, X and Telegram, the channels people share the site in."""
    e = html.escape
    return (f'<meta property="og:type" content="website"><meta property="og:site_name" content="BestFit">'
            f'<meta property="og:title" content="{e(title)}"><meta property="og:description" content="{e(desc)}">'
            f'<meta property="og:url" content="{e(url)}"><meta property="og:image" content="{SITE_URL}/static/og.png">'
            f'<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">'
            f'<meta property="og:image:alt" content="BestFit: a new resume for every job">'
            f'<meta property="og:locale" content="en_US"><meta name="twitter:card" content="summary_large_image">')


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
.seo h2{font-size:24px;letter-spacing:-.02em;margin:40px 0 8px}
.seo-note{color:var(--mute);font-size:14px;margin:0 0 24px;max-width:46em}
.seo-note a{color:var(--acc-text)}
.seo-skills span.v{background:var(--acc-soft);color:var(--acc-text)}
.seo-tablewrap{overflow-x:auto;margin:0 0 20px;border-radius:12px;background:var(--surface)}
.seo-table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;font-size:15px}
.seo-table th,.seo-table td{padding:12px 16px;text-align:right;border-bottom:1px solid var(--surface-2);white-space:nowrap}
.seo-table th:first-child{text-align:left}
.seo-table thead th{color:var(--mute);font-weight:500;font-size:13px}
.seo-table tbody th{font-weight:600}
.seo-table a{color:var(--acc-text);text-decoration:underline;text-decoration-color:transparent;text-underline-offset:3px}
.seo-table a:hover{text-decoration-color:currentColor}.seo-table small{color:var(--mute);font-weight:400}
footer{max-width:880px;margin:0 auto;padding:0 20px 48px;color:var(--mute);font-size:14px}
@media (max-width:560px){.bar .btn{padding:0 16px;font-size:14px}.seo{padding-top:32px}
  .seo-table .opt{display:none}.seo-table th,.seo-table td{padding:12px;white-space:normal}}
"""
# The logo, inline so the page needs no extra request: the planet stays Orbit Blue, the ring and name take the text colour.
_LOGO_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static", "brand", "svg", "bestfit-logo.svg")
with open(_LOGO_FILE, encoding="utf-8") as _f:
    LOGO = re.sub(r' width="[^"]*" height="[^"]*" role="img" aria-label="BestFit"><title>BestFit</title>',
                  ' aria-hidden="true" focusable="false">', _f.read().strip(), count=1).replace("#0c0d11", "currentColor")
ICONS = ('<link rel="icon" href="/static/brand/favicon.ico" sizes="32x32">'
         '<link rel="icon" href="/static/brand/favicon.svg" type="image/svg+xml">'
         '<link rel="apple-touch-icon" href="/static/brand/png/apple-touch-icon.png">')


def _shell(title: str, desc: str, canonical: str, utm: str, main: str, head_extra: str = "") -> str:
    """The page around any public SEO page: bar, stars, footer. Same look as the app, no JS needed to read it."""
    e = html.escape
    start = f"/start?utm_source=seo&amp;utm_medium={e(utm)}"
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{e(title)}</title><meta name="description" content="{e(desc)}"><link rel="canonical" href="{canonical}">
<meta name="theme-color" content="#05060a">{og_tags(title, desc, canonical)}
{ICONS}
<link rel="preload" href="/static/fonts/geist-latin.woff2" as="font" type="font/woff2" crossorigin>
<style>{SEO_CSS}</style>{head_extra}</head><body><canvas id="stars" aria-hidden="true"></canvas>
<header class="bar"><a class="brand" href="/" aria-label="BestFit home">{LOGO}</a>
<a class="btn" href="{start}">Score my resume</a></header>
<main class="seo">{main.replace("{start}", start)}</main>
<footer>Every listing links to the original posting, and you apply there. © {datetime.now(IST).year} BestFit · <a href="/legal">Terms and privacy</a></footer>
<script src="/static/stars.js" defer></script><script>addEventListener("load",()=>window.Stars&&Stars.setMode("app"))</script>
</body></html>"""


CTA = """<div class="seo-cta"><div><b>Which of these fit you?</b><span>Upload your resume and every job gets a score out of 100. Free, no account.</span></div>
<a class="btn" href="{start}">Score my resume</a></div>"""


def _job_row(j: Job, lead: str | None = None, show_h1b: bool = False) -> str:
    e = html.escape
    when = _short_date(j.posted)
    have = j.extra.get("skills", [])  # on a skill's page, that skill's chip comes first
    chips = ([lead] if lead in have else []) + [x for x in have if x != lead][:5 - (lead in have)]
    said = {"yes": "Says it sponsors visas"}.get(j.extra.get("sponsor", ""))
    rec = h1b.for_job(j) if show_h1b else None
    tags = ([said] if said else []) + ([f"{_n(rec['new'], 'new H-1B')} in FY{rec['fy']}"] if rec and rec["new"] else [])
    return (f'<li class="seo-job"><a href="{e(j.url)}" rel="nofollow noopener" target="_blank">{e(j.title)}</a>'
            f'<div class="seo-sub">{e(j.company)} · {e(j.location)}{" · " + when if when else ""}</div>'
            f'<div class="seo-skills">{"".join(f"<span class=v>{e(t)}</span>" for t in tags)}'
            f'{"".join(f"<span>{e(x)}</span>" for x in chips)}</div></li>')


REFUSED = ('<li class="seo-empty">Every one of them asks for citizenship or a green card, or says it won’t sponsor. '
           '<a href="/jobs/visa-sponsorship-jobs">See jobs at companies with an H-1B track record</a>.</li>')
EMPTY = '<li class="seo-empty">No openings right now. New ones come in every day, so check back tomorrow.</li>'


def render_page(slug: str | None) -> str:
    """Server-rendered, crawlable HTML (no JS needed) that funnels visitors to the search."""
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
    visa = bool(slug and slug.startswith("visa-"))
    rows = "".join(_job_row(j, lead, visa) for j in jobs)
    # the visa pages link to each other (and the sponsor list); the rest to each other, plus one way across
    group = [(s, c) for s, c in cats.items() if s.startswith("visa-") == visa]
    links = "".join(f'<a href="/jobs/{s}"{" aria-current=page" if s == slug else ""}>{e(c["label"])}</a>' for s, c in group)
    links += ('<a href="/h1b">H-1B approvals by company</a><a href="/jobs">All new grad jobs</a>' if visa
              else '<a href="/jobs/visa-sponsorship-jobs">Companies with H-1B approvals</a>')
    note = (f'<p class="seo-note">Sponsorship here means the posting says it sponsors, or USCIS approved new H-1B petitions '
            f'for the company in its latest year on record (fiscal {h1b.SPAN}) and the posting doesn’t say no. That is the company’s history, not a '
            f'promise for one job. <a href="{h1b.SOURCE}" rel="noopener" target="_blank">USCIS data ↗</a></p>' if visa else "")
    canonical = f"{SITE_URL}/jobs/{slug}" if slug else f"{SITE_URL}/jobs"
    main = (f'<h1>{e(h1)}</h1><p class="lead">{e(desc)} <b>{len(jobs)}</b> openings right now.</p>'
            f'<nav class="seo-links" aria-label="Browse jobs">{links}</nav>{note}{CTA}<ul>{rows or EMPTY}</ul>')
    return _shell(h1 + " · BestFit", desc, canonical, slug or "jobs", main)


# ----------------------------------------------------------------------------- "Does X sponsor H-1B?" pages
def h1b_slug(name: str) -> str:
    return companies.key(name).replace(" ", "-")


def h1b_companies() -> dict[str, dict]:
    """slug -> a company with new H-1B approvals on record (the pages worth having)."""
    return {h1b_slug(c["name"]): c for c in h1b.ranked()}


def _pool_or_none() -> list[Job]:
    """The H-1B pages are mostly USCIS's record: with the database down they still render, without open jobs."""
    try:
        return jobstore.pool()
    except DatabaseDown:
        return []


def _company_jobs(name: str) -> list[Job]:
    k = companies.key(name)
    out = [j for j in _pool_or_none() if companies.key(j.company) == k and _entry_level(j) and h1b.trusted(j)]
    out.sort(key=lambda j: j.posted or "", reverse=True)
    return out


def render_h1b_index() -> str:
    e = html.escape
    fy = h1b.LATEST_FY
    open_by: dict[str, int] = {}
    for j in _pool_or_none():
        if _entry_level(j) and j.extra.get("sponsor") not in ("no", "citizen") and h1b.trusted(j):
            k = companies.key(j.company)
            open_by[k] = open_by.get(k, 0) + 1
    rows = []
    for slug, c in h1b_companies().items():
        n = open_by.get(companies.key(c["name"]), 0)
        older = f' <small>(FY{c["fy"]})</small>' if c["fy"] != fy else ""  # nothing newer on record: say which year
        rows.append(f'<tr><th scope="row"><a href="/h1b/{slug}">{e(c["name"])}</a></th><td>{c["new"]:,}{older}</td>'
                    f'<td class="opt">{c["cont"]:,}{older}</td><td>{f"{n:,}" if n else "–"}</td></tr>')
    h1 = "Which tech companies sponsor H-1B visas?"
    desc = (f"{len(rows)} tech employers with new H-1B approvals in fiscal {h1b.SPAN}, from USCIS's public data, beside "
            "the entry-level jobs each has open today.")
    main = (f'<h1>{e(h1)}</h1><p class="lead">{e(desc)}</p>'
            f'<nav class="seo-links" aria-label="Browse jobs"><a href="/jobs/visa-sponsorship-jobs">Jobs at these companies</a>'
            f'<a href="/jobs">All new grad jobs</a></nav>{CTA}'
            f'<p class="seo-note">“New” is an initial approval: someone starting H-1B work at the company, the step after OPT '
            f'for most new grads. “Extensions” are renewals and transfers. Past approvals are history, not a promise for any '
            f'one job, and the numbers count the legal names we could match. <a href="{h1b.SOURCE}" rel="noopener" '
            f'target="_blank">USCIS H-1B Employer Data Hub ↗</a></p>'
            f'<div class="seo-tablewrap"><table class="seo-table"><thead><tr><th scope="col">Company</th>'
            f'<th scope="col">New H-1Bs, FY{fy}</th><th scope="col" class="opt">Extensions</th><th scope="col">Entry-level jobs open</th>'
            f'</tr></thead><tbody>{"".join(rows)}</tbody></table></div>')
    return _shell(h1 + " · BestFit", desc, f"{SITE_URL}/h1b", "h1b", main)


def _n(n: int, noun: str) -> str:
    """'1 new approval', '64 new approvals'."""
    return f"{n:,} {noun}{'' if n == 1 else 's'}"


def render_h1b_company(slug: str) -> str:
    import json
    e = html.escape
    c = h1b_companies()[slug]
    name, full = c["name"], h1b.full(c["name"])
    years = full["years"]
    # the year the listing ranked it by (the latest with approvals), never simply the newest file: a company whose only
    # approvals are a year back would otherwise read "Yes ... approved 0"
    fy = c["fy"]
    by = {y["fy"]: y for y in years}
    y0 = by[fy]
    jobs = _company_jobs(name)
    said = {"yes": 0, "no": 0, "citizen": 0}
    for j in jobs:
        v = j.extra.get("sponsor", "")
        if v in said:
            said[v] += 1
    ok = [j for j in jobs if j.extra.get("sponsor") not in ("no", "citizen")]
    denied = y0["new_denied"]
    rate = f"{y0['new'] / (y0['new'] + denied):.0%}" if y0["new"] + denied else ""
    if fy < h1b.LATEST_FY:
        also = f", and none in fiscal {h1b.LATEST_FY}"
    elif fy - 1 in by:
        also = f", and {by[fy - 1]['new']:,} in fiscal {fy - 1}"
    else:
        also = ""
    n_cont = y0["continuing"]
    answer = (f"Yes. USCIS approved {_n(y0['new'], 'new H-1B petition')} for {name} in fiscal {fy}{also}. It also had "
              f"{n_cont:,} {'extension or transfer' if n_cont == 1 else 'extensions and transfers'} approved in fiscal {fy}.")
    parts = [f"{n} {one if n == 1 else many}" for n, one, many in (
        (said["yes"], "says it sponsors", "say they sponsor"), (said["no"], "says it doesn’t", "say they don’t"),
        (said["citizen"], "asks for citizenship or a green card", "ask for citizenship or a green card")) if n]
    if not jobs:
        postings = f"We don't see any entry-level {name} jobs open today. New ones come in every day."
    elif not parts:
        postings = f"We see {_n(len(jobs), f'entry-level {name} job')} open today, and none of them mention sponsorship either way."
    else:
        postings = (f"We see {_n(len(jobs), f'entry-level {name} job')} open today: {', '.join(parts)}"
                    f"{', and the rest don’t say' if sum(said.values()) < len(jobs) else ''}.")
    h1 = f"Does {name} sponsor H-1B visas?"
    desc = f"{name}: {_n(y0['new'], 'new H-1B approval')} in fiscal {fy} (USCIS), and what its open entry-level jobs say about sponsorship."
    table = "".join(f'<tr><th scope="row">FY{y["fy"]}</th><td>{y["new"]:,}</td><td>{y["new_denied"]:,}</td>'
                    f'<td>{y["continuing"]:,}</td></tr>' for y in years)
    faq = {"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": [
        {"@type": "Question", "name": h1, "acceptedAnswer": {"@type": "Answer", "text": answer + " " + postings}}]}
    main = (f'<h1>{e(h1)}</h1><p class="lead">{e(answer)}</p>'
            f'<nav class="seo-links" aria-label="Browse"><a href="/h1b">H-1B approvals by company</a>'
            f'<a href="/jobs/visa-sponsorship-jobs">Jobs at companies with H-1B approvals</a></nav>'
            f'<div class="seo-tablewrap"><table class="seo-table"><thead><tr><th scope="col">Fiscal year</th>'
            f'<th scope="col">New approved</th><th scope="col">New denied</th><th scope="col">Extensions approved</th></tr>'
            f'</thead><tbody>{table}</tbody></table></div>'
            f'<p class="seo-note">{"Approval rate for new petitions: " + rate + ". " if rate else ""}Filed as '
            f'{e(", ".join(n.title() for n in full["legal_names"][:4]))}. Past approvals are the company’s history, not a '
            f'promise for any one job. <a href="{h1b.SOURCE}" rel="noopener" target="_blank">USCIS H-1B Employer Data Hub ↗</a></p>'
            f'<h2>What its open jobs say</h2><p>{e(postings)}</p>{CTA}'
            f'<ul>{"".join(_job_row(j, None, False) for j in ok[:40]) or (REFUSED if jobs else EMPTY)}</ul>')
    ld = json.dumps(faq).replace("</", "<\\/")
    head = f'<script type="application/ld+json">{ld}</script>'
    return _shell(f"{h1} {_n(y0['new'], 'new approval')} in FY{fy} · BestFit", desc, f"{SITE_URL}/h1b/{slug}",
                  f"h1b-{slug}", main, head)


def sitemap() -> str:
    urls = ([SITE_URL + "/", SITE_URL + "/start", SITE_URL + "/companies", SITE_URL + "/jobs"]
            + [f"{SITE_URL}/jobs/{s}" for s in categories()]
            + [SITE_URL + "/h1b"] + [f"{SITE_URL}/h1b/{s}" for s in h1b_companies()])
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
