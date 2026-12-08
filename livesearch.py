"""Live job search for one person's titles, experience, cities and work types.

The US product reads one source of truth: the company-board pool (jobstore.py), scraped from companies' own career
sites on a schedule, so a search answers in milliseconds and every job links to the company's own posting. These
sources can be added on top at search time:

    JSearch       Google for Jobs via RapidAPI (JSEARCH_API_KEY), country=us
    Adzuna        Adzuna's US job API (ADZUNA_APP_ID + ADZUNA_APP_KEY)
    LinkedIn      guest job search (only when ENABLE_LINKEDIN=1: LinkedIn's terms prohibit scraping)
    Hirist, Instahyre, Internshala   Indian job sites from the India version, off unless ENABLE_INDIA_SITES=1

Every result is checked against what the person asked for (title, city or remote, work type, experience) before it
is shown. A posting that doesn't say how much experience it wants is kept and labelled, never guessed.
"""
import functools
import hashlib
import html
import json
import os
import random
import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from urllib.parse import quote_plus

import requests
from bs4 import BeautifulSoup

import region
import roles
from scorer import INTERN, batches, level, placeholder, required_years, too_old
from skills import extract_skills
from sources import UA, Job, html_to_text, log

ENABLE_LINKEDIN = os.environ.get("ENABLE_LINKEDIN", "0") == "1"
JSEARCH_API_KEY = os.environ.get("JSEARCH_API_KEY", "")
ADZUNA_APP_ID = os.environ.get("ADZUNA_APP_ID", "")
ADZUNA_APP_KEY = os.environ.get("ADZUNA_APP_KEY", "")
SEARCH_TTL = float(os.environ.get("SEARCH_TTL_HOURS", "6")) * 3600
MAX_TITLES, MAX_CITIES = 5, 6
WORK_TYPES = ("remote", "hybrid", "onsite")
LIVE_SOURCES = ("LinkedIn", "Hirist", "Instahyre", "Internshala", "JSearch", "Adzuna")

_http = requests.Session()
_http.headers.update({"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9"})


def _get(url: str, *, as_json: bool = False, timeout: float = 10, headers: dict | None = None, deadline: float = 0):
    """One GET, one retry on a rate limit if there's time. Returns None on any failure."""
    for attempt in range(2):
        if deadline and time.time() > deadline - 1:
            return None
        try:
            r = _http.get(url, timeout=min(timeout, max(1.0, deadline - time.time())) if deadline else timeout,
                          headers=headers)
        except requests.RequestException:
            return None
        if r.status_code == 200:
            try:
                return r.json() if as_json else r.text
            except ValueError:
                return None
        if r.status_code not in (429, 999, 502, 503) or attempt:
            return None
        time.sleep(1.2 + random.random())
    return None


# ----------------------------------------------------------------------------- places
# The geography lives in region.py: US metro areas, states, and what counts as abroad.
CITIES = region.METROS
REMOTE_RX = region.REMOTE
HYBRID_RX = re.compile(r"\bhybrid\b", re.I)
HYBRID_DESC = re.compile(r"\bhybrid\b(?:\s+\w+){0,3}\s+(?:work|mode|model|role|setup|arrangement|policy|schedule)|"
                         r"(?:work|mode|model|role|setup)\W+(?:\w+\W+){0,2}hybrid\b|\b\d\s*days?\s+(?:a|per)\s+week\s+"
                         r"(?:in|from|at)\s+(?:the\s+)?office", re.I)
# HYBRID_DESC's three parts, matched on lowercased text near the word each one needs. One case-insensitive regex tried
# at every position of 8,000 descriptions cost a cold start 4-10 s; this reads the same postings as hybrid in 0.2 s.
_HYB_AFTER = re.compile(r"\bhybrid\b(?:\s+\w+){0,3}\s+(?:work|mode|model|role|setup|arrangement|policy|schedule)")
_HYB_BEFORE = re.compile(r"(?:work|mode|model|role|setup)\W+(?:\w+\W+){0,2}hybrid\b")
_HYB_DAYS = re.compile(r"\b\d\s*days?\s+(?:a|per)\s+week\s+(?:in|from|at)\s+(?:the\s+)?office")


def hybrid_desc(text: str) -> bool:
    """Does a description say the job is hybrid? (HYBRID_DESC.search, faster.)"""
    low = (text or "").lower()
    i = low.find("hybrid")
    while i != -1:
        if _HYB_AFTER.search(low, i, i + 200) or _HYB_BEFORE.search(low, max(0, i - 200), i + 7):
            return True
        i = low.find("hybrid", i + 6)
    i = low.find("office")
    while i != -1:
        if _HYB_DAYS.search(low, max(0, i - 120), i + 6):
            return True
        i = low.find("office", i + 6)
    return False


def city_of(loc: str) -> list[str]:
    return region.metros_of(loc)


def workplace(job: Job) -> str:
    """remote | hybrid | onsite, from what the source says, then the location and title, then the description."""
    w = job.extra.get("workplace") or job.extra.get("_wp")  # _wp: worked out once per job (finish() clears it)
    if w in WORK_TYPES:
        return w
    head = f"{job.location} {job.title}"
    if REMOTE_RX.search(head):
        w = "remote"
    elif HYBRID_RX.search(head) or hybrid_desc((job.description or "")[:4000]):
        w = "hybrid"
    else:
        w = "onsite"
    job.extra["_wp"] = w
    return w


def place_ok(job: Job, cities: list[str], work: list[str]) -> bool:
    """Is the job somewhere this person said they'd work, in a way they said they'd work?"""
    w = workplace(job)
    if work and w not in work:
        return False
    loc = job.location or ""
    if w == "remote":  # open to someone in the US, or tied to no other country
        return region.open_to_us(loc, True)
    if not cities:
        return region.in_us(loc)
    return bool(set(city_of(loc)) & set(cities))


# ----------------------------------------------------------------------------- titles
_TITLE_SUBS = [
    (r"\bfront[\s-]+end\b", "frontend"), (r"\bback[\s-]+end\b", "backend"), (r"\bfull[\s-]*stack\b", "fullstack"),
    (r"\breact[\s.-]*native\b", "reactnative"), (r"\breact[\s.]*js\b", "react"), (r"\bnode[\s.]*js\b", "node"),
    (r"\bvue[\s.]*js\b", "vue"), (r"\bnext[\s.]*js\b", "nextjs"), (r"\bangular[\s.]*js\b", "angular"),
    (r"\bmachine[\s-]+learning\b", "ml"), (r"\bartificial intelligence\b", "ai"), (r"\bgen[\s-]*ai\b", "genai"),
    (r"\bdata[\s-]+scien\w*", "datascience"), (r"\bsite reliability\b", "sre"), (r"\bdev[\s-]*ops\b", "devops"),
    (r"\bquality assurance\b", "qa"), (r"\bui\s*/\s*ux\b", "uiux"), (r"\bbusiness intelligence\b", "bi"),
    (r"\bmember of technical staff\b", "mts"), (r"\bsoftware development engineer\b", "sde"),
    (r"\bc\+\+", "cpp"), (r"\bc#", "csharp"), (r"\.net\b", "dotnet"), (r"\bsr\.?(?=\s)", "senior"),
    (r"\bjr\.?(?=\s)", "junior"), (r"\bengg\b", "engineer"), (r"\bdev\b", "developer"),
]
# Compiled once, each with a piece of text it can't match without, so most titles skip most patterns on a substring
# test (same order, same result).
_TITLE_SUB_NEEDS = ["front", "back", "full", "react", "react", "node", "vue", "next", "angular", "machine", "artificial",
                    "gen", "data", "site", "dev", "quality", "ui", "business", "member", "software", "c+", "c#", ".net",
                    "sr", "jr", "engg", "dev"]
_TITLE_SUBS_RX = [(lit, re.compile(rx), rep) for lit, (rx, rep) in zip(_TITLE_SUB_NEEDS, _TITLE_SUBS, strict=True)]
_WORD_RX = re.compile(r"[a-z0-9+#]+")
_ENG = {"engineer", "engineers", "developer", "developers", "programmer", "sde", "swe", "mts", "coder"}
_SOFTWARE_DOMAINS = {"frontend", "backend", "fullstack", "web", "mobile", "android", "ios", "application", "app",
                     "platform", "sde", "swe", "mts", "react", "node", "java", "python", "golang", "dotnet", "flutter",
                     "reactnative", "angular", "vue", "nextjs", "php", "ruby", "devops", "cloud", "sre"}
_STOP = {"and", "or", "the", "a", "an", "of", "for", "in", "at", "with", "to", "role", "position", "job", "jobs",
         "opening", "senior", "junior", "lead", "principal", "staff", "associate", "trainee", "intern", "internship",
         "fresher", "freshers", "entry", "level", "graduate", "i", "ii", "iii", "iv", "1", "2", "3", "4", "remote",
         "hybrid", "onsite", "contract", "full", "time", "part", "immediate", "joiner", "joiners", "urgent",
         "hiring", "experienced", "specialist", "professional", "executive", "expert"}


@functools.lru_cache(maxsize=20000)
def _tokens_cached(title: str) -> frozenset:
    return frozenset(_tokens_raw(title))


def _tokens(title: str) -> set[str]:
    return set(_tokens_cached(title or ""))


def _tokens_raw(title: str) -> set[str]:
    t = (title or "").lower()
    for lit, rx, rep in _TITLE_SUBS_RX:
        if lit in t:
            t = rx.sub(rep, t)
    out = set()
    for w in _WORD_RX.findall(t):
        if w in _STOP:
            continue
        out.add("ENG" if w in _ENG else w[:-1] if len(w) > 4 and w.endswith("s") and not w.endswith("ss") else w)
    for k, v in _IMPLIES.items():  # a framework names its language: "Django Developer" is a Python job
        if k in out:
            out.add(v)
    if out & _SOFTWARE_DOMAINS:
        out.add("software")
    return out


_IMPLIES = {"django": "python", "flask": "python", "fastapi": "python", "spring": "java", "springboot": "java",
            "nextjs": "react", "express": "node", "nestjs": "node"}
# Fields that make an "Analyst" or "Engineer" title a different job: "Financial Analyst" is not "Data Analyst".
_OTHER_FIELD = {"financial", "finance", "credit", "equity", "investment", "sales", "hr", "legal", "tax", "audit",
                "accounting", "accounts", "quality", "treasury", "compliance", "fraud", "procurement", "supply",
                "mechanical", "civil", "electrical", "chemical", "process", "pricing", "insurance", "banking", "kyc"}


# Technologies in a title: someone who asks for "Python Developer" doesn't want every backend job.
_TECH = {"react", "reactnative", "angular", "vue", "nextjs", "node", "java", "python", "golang", "go", "dotnet", "php",
         "ruby", "rails", "flutter", "android", "ios", "kotlin", "swift", "django", "spring", "typescript", "javascript",
         "salesforce", "sap", "servicenow", "aws", "azure", "gcp", "cpp", "csharp", "scala", "rust", "sql", "tableau",
         "unity", "magento", "shopify", "wordpress", "laravel", "mern", "mean", "kafka", "spark", "snowflake"}


def title_fit(job_title: str, wanted: list[str]) -> float:
    """0..1: how closely a job's title matches the best of the titles someone asked for."""
    return _title_fit(job_title, tuple(wanted))


@functools.lru_cache(maxsize=100000)  # a search asks this of every title in the pool; titles repeat across searches
def _title_fit(job_title: str, wanted: tuple[str, ...]) -> float:
    jt = _tokens(job_title)
    best = 0.0
    for w in wanted:
        wt = _tokens(w)
        if not wt:
            continue
        core = wt - {"ENG", "software"} or wt
        hit = len(core & jt) / len(core)
        if "ENG" in wt and "ENG" not in jt and jt & {"analyst", "scientist", "architect", "administrator", "designer",
                                                       "tester", "consultant", "manager", "executive"}:
            hit *= 0.7  # "React Developer" asked; "React Consultant" is a different job
        if "reactnative" in jt and "reactnative" not in wt and "react" in wt:
            hit = min(hit, 0.4)  # React Native is mobile, not web React
        # The same role family by roles.py's patterns: "Frontend Developer" also means "UI Engineer" and "Angular
        # Developer". The broad SDE family only counts when nothing narrower fits, and named technologies must match.
        fam = [f for f in roles.ROLES if f in _families(w)]
        job_fam = set(roles.of_title(job_title)) - {"sde"}
        # ...and only when the job isn't also in a family they didn't ask for ("Quality Analyst" is QA, not data)
        if (fam and roles.matches(job_title, fam) and (core & _TECH) <= jt and job_fam <= set(fam) | {"sde"}
                and not (jt & _OTHER_FIELD) - wt):
            hit = max(hit, 0.8)
        best = max(best, hit)
    return round(best, 2)


TITLE_OK = 0.75
# Titles near enough to show, ranked after the exact ones: someone who wants "Frontend Developer" should also see
# "Software Engineer", "SDE I (UI)" and "Full Stack Developer" openings, which is most of what a fresher gets.
_NEAR = {"frontend": {"fullstack"}, "backend": {"fullstack"}, "fullstack": {"frontend", "backend"}, "ai": {"data_sci"},
         "data_sci": {"ai", "data_an"}, "data_an": {"data_sci"}, "data_eng": {"data_sci", "backend"}, "devops": {"backend"}}
_SOFTWARE_FAMILIES = {"sde", "frontend", "backend", "fullstack", "mobile"}
_GENERIC = {"ENG", "software", "application", "app", "associate", "graduate", "trainee", "member", "technical", "staff",
            "it", "ui", "web", "product", "engineering", "development", "team", "sde", "swe", "mts"}
# Technologies that belong to a family: "Full Stack Developer (MERN)" is near a frontend job, "Salesforce Developer" isn't.
_FAMILY_TECH = {"frontend": {"react", "angular", "vue", "nextjs", "typescript", "javascript", "mern", "mean"},
                "backend": {"node", "java", "python", "golang", "go", "spring", "django", "typescript", "sql"},
                "fullstack": {"react", "angular", "vue", "nextjs", "node", "java", "python", "typescript", "javascript",
                              "mern", "mean", "django", "spring"},
                "mobile": {"android", "ios", "kotlin", "swift", "flutter", "reactnative"},
                "data_an": {"sql", "tableau", "python"}, "data_sci": {"python", "sql"}, "ai": {"python"},
                "data_eng": {"spark", "sql", "python", "kafka", "snowflake", "aws", "gcp", "azure"},
                "devops": {"aws", "azure", "gcp"}}


@functools.lru_cache(maxsize=50000)
def _families(title: str) -> frozenset[str]:
    """roles.py's families for a title, without the catch-alls ("Developer" is sde, "Analyst" is data) when a
    narrower one also fits: a "Cybersecurity Analyst" is security work."""
    fam = frozenset(roles.of_title(title))
    return fam - {"sde", "data_an"} or fam - {"sde"} or fam


def title_match(job_title: str, wanted: list[str]) -> str:
    """"exact" (the title they asked for), "related" (the same kind of work), or "" (a different job)."""
    if title_fit(job_title, wanted) >= TITLE_OK:
        return "exact"
    want = set().union(*(_families(w) for w in wanted))
    if not want:
        return ""
    near = want | {n for f in want for n in _NEAR.get(f, ())}
    jt, asked = _tokens(job_title), set().union(*(_tokens(w) for w in wanted))
    if (jt & _OTHER_FIELD) - asked:
        return ""
    if (jt & _TECH) - asked - set().union(*(_FAMILY_TECH.get(f, set()) for f in near)):
        return ""  # it names a technology outside this kind of work
    fam = _families(job_title)
    if fam - {"sde"}:
        return "related" if fam <= near else ""
    # a plain software title, "Software Engineer" or "SDE I (UI)", for someone after software work
    return "related" if fam == {"sde"} and want <= _SOFTWARE_FAMILIES and not jt - _GENERIC - asked else ""
# How senior a title can be for someone with N years: seniority words that are too far above them are dropped.
_SENIORITY = [(re.compile(r"\b(director|vice president|vp|head of|chief|cto|ceo|avp|distinguished|fellow)\b", re.I), 10),
              (re.compile(r"\b(principal|staff|architect|manager|head)\b", re.I), 7),
              (re.compile(r"\b(lead|senior|sr\.?|iii|l5|sde\s*-?\s*3|engineer\s*3)\b", re.I), 3),
              (re.compile(r"\b(ii|sde\s*-?\s*2|engineer\s*2|l4)\b", re.I), 1.5)]


def seniority_ok(title: str, yoe: float, wanted: list[str] = ()) -> bool:
    """False when a title is far more senior than someone's experience. Words they asked for themselves don't count:
    "Product Manager" or "Team Lead" is the role they want, not a seniority level."""
    asked = " ".join(wanted).lower()
    t = title or ""
    for rx, need in _SENIORITY:
        for m in rx.finditer(t):
            if m.group(0).lower().rstrip(".") not in asked:
                return yoe >= need
    return True


def too_junior(job: Job, yoe: float) -> bool:
    lv = job.extra.get("level", "")
    if yoe >= 2 and (lv == "intern" or INTERN.search(job.title)):
        return True
    return yoe >= 4 and lv == "fresher" and (job.extra.get("min_years") or 0) == 0


_PART_TIME = re.compile(r"\bpart[\s-]?time\b", re.I)
_CONTRACT = re.compile(r"\b(contract(ual)?|freelance|temporary|c2h)\b", re.I)


def job_type(job: Job) -> str:
    """internship | part-time | contract | full-time. From the level and the title: live results keep no description,
    and a description saying "contract" is as often about smart contracts."""
    if job.extra.get("level") == "intern" or INTERN.search(job.title):
        return "internship"
    return "part-time" if _PART_TIME.search(job.title) else "contract" if _CONTRACT.search(job.title) else "full-time"


def exp_ok(job: Job, yoe: float) -> bool:
    """The experience the posting asks for is within what this person has (unstated counts as fine)."""
    y = job.extra.get("min_years")
    return y is None or y <= yoe


# ----------------------------------------------------------------------------- preferences
EXPERIENCE = [0, 0.5, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20]


def clean_prefs(d: dict) -> dict:
    titles = []
    for t in d.get("titles") or []:
        t = re.sub(r"\s+", " ", str(t)).strip()[:60]
        if t and t.lower() not in {x.lower() for x in titles}:
            titles.append(t)
    cities = [c for c in CITIES if c in {str(x) for x in (d.get("cities") or [])}][:MAX_CITIES]
    work = [w for w in WORK_TYPES if w in {str(x) for x in (d.get("work") or [])}] or list(WORK_TYPES)
    try:
        yoe = max(0.0, min(40.0, float(d.get("yoe") or 0)))
    except (TypeError, ValueError):
        yoe = 0.0
    return {"titles": titles[:MAX_TITLES], "yoe": yoe, "cities": cities, "work": work}


def prefs_key(p: dict) -> str:
    """Searches with the same titles, places and experience band share results for a few hours."""
    band = next((i for i, v in enumerate(EXPERIENCE) if p["yoe"] <= v), len(EXPERIENCE))
    raw = json.dumps([sorted(t.lower() for t in p["titles"]), sorted(p["cities"]), sorted(p["work"]), band])
    return hashlib.sha1(raw.encode()).hexdigest()[:20]


def wanted(job: Job, p: dict) -> bool:
    """Does a job pass every filter this person set? (Experience is labelled on the page, not filtered here.)"""
    if not title_match(job.title, p["titles"]) or placeholder(job) or too_old(job):
        return False
    if not place_ok(job, p["cities"], p["work"]):
        return False
    return seniority_ok(job.title, p["yoe"], p["titles"]) and not too_junior(job, p["yoe"])


# ----------------------------------------------------------------------------- finishing a job
def _iso_days_ago(days: float) -> str:
    return time.strftime("%Y-%m-%d", time.gmtime(time.time() - days * 86400))


_AGO = re.compile(r"(\d+)\s*\+?\s*(minute|hour|day|week|month)s?\s*ago", re.I)


def posted_from_ago(s: str) -> str:
    s = (s or "").lower()
    if any(w in s for w in ("just now", "today", "few hours", "hour ago", "hours ago", "minute")):
        return _iso_days_ago(0)
    if "yesterday" in s:
        return _iso_days_ago(1)
    m = _AGO.search(s)
    if not m:
        return ""
    n, unit = int(m.group(1)), m.group(2).lower()
    return _iso_days_ago(n * {"minute": 0, "hour": 0, "day": 1, "week": 7, "month": 30}[unit])


_SMALL = {"AND", "OF", "THE", "FOR", "IN", "TO", "WITH", "AT", "ON", "A", "AN"}


def calm_caps(t: str) -> str:
    """A title shouted in capitals ("IOS SPRINGBOARD ENGINEER- WALLPAPERS") in the case every other title uses. Short
    words stay as they are (SDE, II, QA, AI), and a title made only of short words is left alone (it's acronyms)."""
    if t != t.upper() or sum(c.isalpha() for c in t) < 8 or not re.search(r"[A-Z]{5,}", t):
        return t
    def word(m):
        w = m.group(0)
        if w == "IOS":
            return "iOS"
        if w in _SMALL and m.start():
            return w.lower()
        return w if len(w) <= 3 else w.capitalize()
    return re.sub(r"[A-Z]+", word, t)


def finish(j: Job) -> Job:
    """Skills, experience, level and work type, with the source's own experience figure winning when it gives one."""
    j.extra.pop("_wp", None)  # the description may have changed: work the work type out again
    j.title = calm_caps(html.unescape(re.sub(r"\s+", " ", j.title or "")).strip())
    j.company = html.unescape(re.sub(r"\s+", " ", j.company or "")).strip()
    j.location = re.sub(r"\s+", " ", j.location or "").strip(" ,·")
    tags = " ".join(j.extra.get("tags") or [])
    j.extra["skills"] = sorted(extract_skills(f"{j.title} {j.description} {tags}"))
    src = j.extra.get("src_min")
    j.extra["min_years"] = src if src is not None else required_years(f"{j.title}\n{j.description}")
    j.extra["batches"] = batches(j.description)
    j.extra["level"] = level(j)
    j.extra["workplace"] = workplace(j)
    return j


# ----------------------------------------------------------------------------- LinkedIn
_LI_SEARCH = "https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search"
_LI_DETAIL = "https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/{}"
_LI_WT = {"onsite": "1", "remote": "2", "hybrid": "3"}


def _li_exp(yoe: float) -> str:
    """LinkedIn's experience filter: 1 internship, 2 entry, 3 associate, 4 mid-senior, 5 director."""
    return "1,2" if yoe < 1 else "2,3" if yoe < 3 else "3,4" if yoe < 7 else "4,5"


def linkedin(title: str, where: str, work: list[str], yoe: float, deadline: float, pages: int = 2) -> list[Job]:
    """LinkedIn's guest search returns 10 cards a page. It rate-limits an address after a burst, so callers keep
    the number of pages per search small."""
    out, start = [], 0
    wt = ",".join(_LI_WT[w] for w in work) if set(work) != set(WORK_TYPES) else ""
    for _ in range(pages):
        url = (f"{_LI_SEARCH}?keywords={quote_plus(title)}&location={quote_plus(where)}&f_TPR=r{21 * 86400}"
               f"&f_E={quote_plus(_li_exp(yoe))}&start={start}" + (f"&f_WT={quote_plus(wt)}" if wt else ""))
        text = _get(url, deadline=deadline, timeout=8)
        cards = BeautifulSoup(text or "", "html.parser").select("div.base-search-card")
        start += len(cards)
        for c in cards:
            jid = c.get("data-entity-urn", "").rsplit(":", 1)[-1]
            t, co = c.select_one(".base-search-card__title"), c.select_one(".base-search-card__subtitle")
            loc, tm, link = c.select_one(".job-search-card__location"), c.select_one("time"), c.select_one("a.base-card__full-link")
            if not jid or not t:
                continue
            j = Job(source="LinkedIn", id=jid, title=t.get_text(" ", strip=True), company=co.get_text(" ", strip=True) if co else "",
                    location=loc.get_text(" ", strip=True) if loc else "", posted=(tm.get("datetime", "") if tm else "")[:10],
                    url=(link["href"].split("?")[0] if link and link.get("href") else f"https://www.linkedin.com/jobs/view/{jid}"))
            if work == ["remote"]:
                j.extra["workplace"] = "remote"  # the remote-only filter was on; LinkedIn cards show the company's city
            out.append(j)
        if len(cards) < 10:
            break
    return out


def linkedin_detail(j: Job, deadline: float) -> None:
    text = _get(_LI_DETAIL.format(j.id), deadline=deadline, timeout=8)
    if not text:
        return
    soup = BeautifulSoup(text, "html.parser")
    desc = soup.select_one(".show-more-less-html__markup, .description__text")
    if desc:
        for br in desc.find_all(["br", "li", "p"]):
            br.insert_before("\n")
        j.description = re.sub(r"\n\s*\n+", "\n", desc.get_text("", strip=False)).strip()
    for item in soup.select(".description__job-criteria-item"):
        head, val = item.select_one(".description__job-criteria-subheader"), item.select_one(".description__job-criteria-text")
        if head and val and "seniority" in head.get_text().lower():
            j.seniority = val.get_text(strip=True)


# ----------------------------------------------------------------------------- Hirist
def hirist(title: str, deadline: float, pages: int = 2) -> list[Job]:
    out = []
    for page in range(pages):
        d = _get(f"https://gladiator.hirist.tech/job/search?query={quote_plus(title)}&pageNo={page}",
                 as_json=True, deadline=deadline, headers={"Accept": "application/json"})
        rows = (d or {}).get("data") or []
        for x in rows:
            co = ((x.get("companyData") or {}).get("companyName") or "").strip()
            t = (x.get("title") or "").strip()
            if co and t.lower().startswith(co.lower() + " - "):
                t = t[len(co) + 3:]
            locs = [l.get("name", "") for l in x.get("locations") or [] if l.get("name")]
            tags = [g.get("name", "") for g in x.get("tags") or [] if g.get("name")]
            j = Job(source="Hirist", id=str(x.get("id")), title=t, company=co or (x.get("creatorDomainName") or ""),
                    location=", ".join(locs), url=x.get("jobDetailUrl") or "",
                    # Hirist lists skills, not the description; the skills are what the score reads.
                    description="Skills: " + ", ".join(tags),
                    posted=time.strftime("%Y-%m-%d", time.gmtime((x.get("createdTime") or 0) / 1000)) if x.get("createdTime") else "")
            j.extra.update(tags=tags, src_min=x.get("min"), src_max=x.get("max"), partial=True)
            # workFromHome is the string "0" or "1" (so "0" is truthy). "1" at named offices is work from home some
            # days; it's remote only when the posting names no city.
            wfh = str(x.get("workFromHome") or "0") == "1"
            if any(REMOTE_RX.search(l) for l in locs) or (wfh and not any(city_of(l) for l in locs)):
                j.extra["workplace"] = "remote"
            elif wfh:
                j.extra["workplace"] = "hybrid"
            if not x.get("hideSal") and x.get("minSal") and x.get("maxSal"):
                j.extra["salary"] = f"₹{x['minSal']}–{x['maxSal']} LPA"
            out.append(j)
        if not (d or {}).get("hasMore"):
            break
    return out


# ----------------------------------------------------------------------------- what to ask each site for
# Instahyre's and Internshala's keyword searches match loosely: "Frontend Developer" brings back Salesforce admins on
# one and maths content writers on the other. A skill (Instahyre) or a category page (Internshala) brings back the
# right kind of job, and title_match() then keeps the titles that fit. A technology named in the title wins over
# the role family; a title that maps to neither falls back to the keyword search.
_INSTA_TECH = {"react": "React", "angular": "Angular", "vue": "Vue.js", "node": "Node.js", "java": "Java",
               "python": "Python", "flutter": "Flutter", "android": "Android", "django": "Python", "spring": "Java"}
_INSTA_FAMILY = {"frontend": "React", "fullstack": "Node.js", "backend": "Java", "sde": "JavaScript", "mobile": "Flutter",
                 "ai": "Machine Learning", "data_sci": "Data Science", "data_an": "Data Science",
                 "data_eng": "Data Science", "devops": "DevOps"}
_ISHALA_TECH = {"python": "python-django-jobs", "django": "python-django-jobs", "java": "java-jobs",
                "node": "node-js-development-jobs", "android": "android-app-development-jobs",
                "flutter": "mobile-app-development-jobs", "reactnative": "mobile-app-development-jobs",
                "web": "web-development-jobs"}
_ISHALA_FAMILY = {"frontend": ("front-end-development-jobs", "javascript-development-jobs"),
                  "fullstack": ("full-stack-development-jobs",), "backend": ("back-end-development-jobs",),
                  "sde": ("software-development-jobs",), "mobile": ("mobile-app-development-jobs",),
                  "ai": ("machine-learning-jobs",), "data_sci": ("data-science-jobs",), "data_an": ("data-analytics-jobs",),
                  "qa": ("software-testing-jobs",), "devops": ("cloud-computing-jobs",)}


def site_queries(title: str) -> tuple[str, list[str]]:
    """(Instahyre skill, Internshala listing paths) for one job title."""
    toks = _tokens(title)
    fam = [f for f in roles.ROLES if f in _families(title)]
    skill = next((v for k, v in _INSTA_TECH.items() if k in toks), None) \
        or next((_INSTA_FAMILY[f] for f in fam if f in _INSTA_FAMILY), title)
    paths = [v for k, v in _ISHALA_TECH.items() if k in toks] + [p for f in fam for p in _ISHALA_FAMILY.get(f, ())]
    return skill, list(dict.fromkeys(paths))[:2] or [f"keywords-{_slug(title)}"]


# ----------------------------------------------------------------------------- Instahyre
def instahyre(skill: str, yoe: float, deadline: float) -> list[Job]:
    d = _get("https://www.instahyre.com/api/v1/job_search?company_size=0&isLandingPage=true&job_type=0&search=true"
             f"&skills={quote_plus(skill)}&years={int(yoe)}&limit=40", as_json=True, deadline=deadline,
             headers={"Accept": "application/json"})
    out = []
    for x in (d or {}).get("objects") or []:
        locs = x.get("locations") or ""
        j = Job(source="Instahyre", id=str(x.get("id")), title=x.get("title") or "",
                company=((x.get("employer") or {}).get("company_name") or ""), location=locs.replace(",", ", "),
                url=x.get("public_url") or "", description="Skills: " + ", ".join(x.get("keywords") or []))
        j.extra.update(tags=x.get("keywords") or [], partial=True, need_detail="ld")
        if REMOTE_RX.search(locs):
            j.extra["workplace"] = "remote"
        out.append(j)
    return out


def _jobposting_ld(page: str) -> dict:
    soup = BeautifulSoup(page or "", "html.parser")
    for sc in soup.select('script[type="application/ld+json"]'):
        try:
            d = json.loads(sc.string or sc.get_text() or "{}")
        except ValueError:
            continue
        for x in d if isinstance(d, list) else d.get("@graph", [d]) if isinstance(d, dict) else []:
            if isinstance(x, dict) and x.get("@type") == "JobPosting":
                return x
    return {}


def ld_detail(j: Job, deadline: float) -> None:
    """Fill a posting from its page's schema.org JobPosting: description, date, experience, remote."""
    x = _jobposting_ld(_get(j.url, deadline=deadline, timeout=8) or "")
    if not x:
        return
    desc = html_to_text_lines(x.get("description") or "")
    if len(desc) > len(j.description or ""):
        tags = j.extra.get("tags") or []
        j.description = desc + ("\nSkills: " + ", ".join(tags) if tags else "")
        j.extra["partial"] = False
    j.posted = (x.get("datePosted") or j.posted or "")[:10]
    if str(x.get("jobLocationType", "")).upper() == "TELECOMMUTE":
        j.extra["workplace"] = "remote"
    req = x.get("experienceRequirements")
    months = req.get("monthsOfExperience") if isinstance(req, dict) else None
    if isinstance(months, (int, float)) and j.extra.get("src_min") is None:
        j.extra["src_min"] = int(months // 12)


def html_to_text_lines(s: str) -> str:
    """HTML to text that keeps its paragraphs and list items on their own lines (the description view shows them)."""
    soup = BeautifulSoup(html.unescape(s or ""), "html.parser")
    for el in soup.find_all(["br", "p", "li", "div", "h1", "h2", "h3", "h4", "tr"]):
        el.insert_before("\n")
        if el.name == "li":
            el.insert_before("• ")
    return re.sub(r"[ \t\xa0]+", " ", re.sub(r"\n\s*\n+", "\n", soup.get_text(""))).strip()


# ----------------------------------------------------------------------------- Internshala
def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


_IS_EXP = re.compile(r"(\d+)\s*(?:-\s*(\d+))?\s*year", re.I)


def internshala(path: str, deadline: float) -> list[Job]:
    """One listing page: a category such as "front-end-development-jobs", or "keywords-<title>" (see site_queries)."""
    page = _get(f"https://internshala.com/jobs/{path}/", deadline=deadline)
    out = []
    for c in BeautifulSoup(page or "", "html.parser").select(".individual_internship"):
        a = c.select_one(".job-title-href")
        jid = c.get("internshipid") or ""
        if not a or not jid or (c.get("employment_type") or "job") != "job":
            continue
        box = c.select_one(".locations")
        locs = [x.get_text(" ", strip=True) for x in box.select("a")] if box else []
        if box and not locs:
            locs = [box.get_text(" ", strip=True)]
        row = {}  # icon class -> the text beside it: map pin, money, briefcase (experience)
        for item in c.select(".row-1-item"):
            icon, span = item.select_one("i"), item.select_one("span:not(.mobile)")
            if icon and span and icon.get("class"):
                row[icon["class"][0]] = span.get_text(" ", strip=True)
        exp = row.get("ic-16-briefcase", "")
        # Recent cards say "7 days ago" in .status-info; others carry "Today" or "1 week ago" in a status badge.
        posted = c.select_one(".status-info span") or c.select_one(".status-info, .status-container, .status-inactive, "
                                                                   ".status-success, .status")
        about = c.select_one(".about_job .text")
        tags = [s.get_text(strip=True) for s in c.select(".job_skill")]
        j = Job(source="Internshala", id=str(jid), title=a.get_text(" ", strip=True),
                company=(c.select_one(".company-name").get_text(" ", strip=True) if c.select_one(".company-name") else ""),
                location=", ".join(dict.fromkeys(l for l in locs if l)), url="https://internshala.com" + (c.get("data-href") or a.get("href") or ""),
                description=(about.get_text(" ", strip=True) if about else "") + ("\nSkills: " + ", ".join(tags) if tags else ""),
                posted=posted_from_ago(posted.get_text(" ", strip=True) if posted else ""))
        m = _IS_EXP.search(exp)
        j.extra.update(tags=tags, partial=True, need_detail="internshala",
                       src_min=0 if re.search(r"fresher|0\s*year", exp, re.I) else int(m.group(1)) if m else None)
        if row.get("ic-16-money"):
            j.extra["salary"] = row["ic-16-money"].replace(" /year", "").strip()
        if any(REMOTE_RX.search(l) for l in locs):
            j.extra["workplace"] = "remote"
        out.append(j)
    return out


def internshala_detail(j: Job, deadline: float) -> None:
    page = _get(j.url, deadline=deadline, timeout=8)
    if not page:
        return
    soup = BeautifulSoup(page, "html.parser")
    box = soup.select_one(".internship_details") or soup.select_one(".detail_view")
    if not box:
        return
    parts = []
    for el in box.select(".text-container, .about_company_text_container, .skills_heading + .round_tabs_container, .who_can_apply"):
        parts.append(html_to_text_lines(str(el)))
    text = "\n".join(p for p in parts if p).strip()
    if len(text) > len(j.description or ""):
        tags = j.extra.get("tags") or []
        j.description = text + ("\nSkills: " + ", ".join(tags) if tags else "")
        j.extra["partial"] = False


# ----------------------------------------------------------------------------- JSearch (Google for Jobs) and Adzuna
def jsearch(title: str, where: str, work: list[str], yoe: float, deadline: float) -> list[Job]:
    q = f"{title} jobs in {where}"
    params = f"query={quote_plus(q)}&page=1&num_pages=1&country=us&date_posted=month"
    if work == ["remote"]:
        params += "&work_from_home=true"
    if yoe < 1:
        params += "&job_requirements=no_experience"
    d = _get(f"https://jsearch.p.rapidapi.com/search?{params}", as_json=True, deadline=deadline, timeout=12,
             headers={"X-RapidAPI-Key": JSEARCH_API_KEY, "X-RapidAPI-Host": "jsearch.p.rapidapi.com"})
    out = []
    for x in (d or {}).get("data") or []:
        loc = x.get("job_location") or ", ".join(filter(None, [x.get("job_city"), x.get("job_state"), x.get("job_country")]))
        j = Job(source="JSearch", id=str(x.get("job_id") or ""), title=x.get("job_title") or "",
                company=x.get("employer_name") or "", location=("Remote, " if x.get("job_is_remote") else "") + (loc or ""),
                url=x.get("job_apply_link") or x.get("job_google_link") or "",
                description=x.get("job_description") or "", posted=(x.get("job_posted_at_datetime_utc") or "")[:10])
        months = (x.get("job_required_experience") or {}).get("required_experience_in_months")
        j.extra.update(via=(x.get("job_publisher") or "").replace(".com", "") or "Google Jobs",
                       src_min=int(months // 12) if isinstance(months, (int, float)) else None)
        if x.get("job_is_remote"):
            j.extra["workplace"] = "remote"
        if j.id and j.url:
            out.append(j)
    return out


def adzuna(title: str, where: str, deadline: float) -> list[Job]:
    w = "" if where == "United States" else f"&where={quote_plus(where)}"
    d = _get(f"https://api.adzuna.com/v1/api/jobs/us/search/1?app_id={ADZUNA_APP_ID}&app_key={ADZUNA_APP_KEY}"
             f"&results_per_page=40&max_days_old=21&what={quote_plus(title)}{w}&content-type=application/json",
             as_json=True, deadline=deadline)
    out = []
    for x in (d or {}).get("results") or []:
        j = Job(source="Adzuna", id=str(x.get("id") or ""), title=html_to_text(x.get("title") or ""),
                company=(x.get("company") or {}).get("display_name") or "",
                location=(x.get("location") or {}).get("display_name") or "", url=x.get("redirect_url") or "",
                description=html_to_text(x.get("description") or ""), posted=(x.get("created") or "")[:10])
        j.extra["partial"] = True  # Adzuna gives the first few lines of the description
        if x.get("salary_min") and x.get("salary_max") and not x.get("salary_is_predicted") in (1, "1"):
            j.extra["salary"] = f"${int(x['salary_min']):,}–${int(x['salary_max']):,} a year"
        out.append(j)
    return out


def fill_now(j: Job, timeout: float = 9.0) -> bool:
    """Fetch the full description of one live-search job that came without one, when someone opens it. Hirist
    serves descriptions only behind a captcha, so its jobs keep their skills list. True when it got one."""
    import sources  # career sites stored without their posting text (Microsoft, Apple, Oracle-hosted sites)
    board = sources.detail_for(j) if len(j.description or "") < 400 else None
    kind = {"Instahyre": "ld", "Internshala": "internshala", "LinkedIn": "LinkedIn"}.get(j.source)
    if board:
        kind = "board"
    elif not kind or (j.source != "LinkedIn" and not j.extra.get("partial")) or (j.source == "LinkedIn" and len(j.description or "") > 200):
        return False
    before = len(j.description or "")
    try:
        if board:
            j.extra["detail"] = board
            sources._detail(j)
        else:
            {"ld": ld_detail, "internshala": internshala_detail, "LinkedIn": linkedin_detail}[kind](j, time.time() + timeout)
    except Exception as e:
        log(f"detail for {j.key} failed: {e!r}")
        return False
    if len(j.description or "") <= before:
        return False
    j.extra.pop("skills", None)
    finish(j)
    return True


# Hirist, Instahyre and Internshala list Indian jobs only; the US search reads the company-board pool instead.
INDIA_SITES = os.environ.get("ENABLE_INDIA_SITES", "0") == "1"
# Sources that only ever list jobs in India. While the India sites are off, anything saved from them earlier (live
# searches are kept a few days) is left out of the pool and of saved searches.
INDIA_ONLY = ("Hirist", "Instahyre", "Internshala", "Keka")


def region_ok(j: Job) -> bool:
    return INDIA_SITES or j.source not in INDIA_ONLY


def enabled_sources() -> list[str]:
    return [s for s, on in (("LinkedIn", ENABLE_LINKEDIN), ("Hirist", INDIA_SITES), ("Instahyre", INDIA_SITES),
                            ("Internshala", INDIA_SITES),
                            ("JSearch", bool(JSEARCH_API_KEY)), ("Adzuna", bool(ADZUNA_APP_ID and ADZUNA_APP_KEY))) if on]


def source_label(j: Job) -> str:
    return j.extra.get("via") or {"Greenhouse": "Company site", "Lever": "Company site", "Ashby": "Company site",
                                  "Workday": "Company site", "SmartRecruiters": "Company site",
                                  "Workable": "Company site"}.get(j.source, j.source)


# ----------------------------------------------------------------------------- the search
def dedupe_key(j: Job) -> str:
    co = re.sub(r"\b(pvt|private|ltd|limited|inc|llp|technologies|technology|solutions|india|software|labs?)\b", "",
                (j.company or "").lower())
    return re.sub(r"\W+", " ", f"{co} {j.title.lower()}").strip()


def _better(a: Job, b: Job) -> Job:
    """Of two copies of one opening, keep the one with the fuller description; a company's own site wins ties."""
    rank = lambda j: (not j.extra.get("partial"), max(len(j.description or ""), j.extra.get("dlen") or 0) > 400,
                      j.source not in LIVE_SOURCES)  # dlen: a pool job, loaded without its text
    keep, other = (a, b) if rank(a) >= rank(b) else (b, a)
    if not keep.posted and other.posted:  # a saved copy with the fuller description may predate the date being read
        keep.posted = other.posted
    return keep


def search(p: dict, budget: float = 24.0) -> tuple[list[Job], dict]:
    """Search every enabled source for these preferences. Returns (jobs, {source: {"found", "kept", "error"}})."""
    t0 = time.time()
    list_deadline, deadline = t0 + budget * 0.55, t0 + budget
    titles, cities, work, yoe = p["titles"], p["cities"], p["work"], p["yoe"]
    # A metro's name as job sites' location boxes take it ("SF Bay Area" isn't a city they know).
    as_place = {"SF Bay Area": "San Francisco, CA", "Washington DC": "Washington, DC", "Raleigh-Durham": "Raleigh, NC"}
    places = [as_place.get(c, c) for c in cities][:3] if cities and work != ["remote"] else ["United States"]
    tasks = []
    if ENABLE_LINKEDIN:
        combos = [(t, c) for t in titles for c in places][:6]
        pages = max(1, min(3, 12 // len(combos)))  # about a dozen requests per search keeps LinkedIn answering
        tasks += [("LinkedIn", linkedin, (t, c, work, yoe, list_deadline, pages)) for t, c in combos]
    if INDIA_SITES:
        tasks += [("Hirist", hirist, (t, list_deadline)) for t in titles]
    skills, paths = {}, {}  # titles in the same family share a request
    for t in titles:
        s, ps = site_queries(t)
        skills.setdefault(s, t)
        paths.update(dict.fromkeys(ps))
    if INDIA_SITES:
        tasks += [("Instahyre", instahyre, (s, yoe, list_deadline)) for s in list(skills)[:4]]
        tasks += [("Internshala", internshala, (pth, list_deadline)) for pth in list(paths)[:5]]
    if JSEARCH_API_KEY:
        tasks += [("JSearch", jsearch, (t, c, work, yoe, list_deadline)) for t in titles[:2] for c in places[:2]]
    if ADZUNA_APP_ID and ADZUNA_APP_KEY:
        tasks += [("Adzuna", adzuna, (t, c, list_deadline)) for t in titles[:3] for c in places[:2]]

    status: dict[str, dict] = {s: {"found": 0, "kept": 0, "error": ""} for s in enabled_sources()}
    found: list[Job] = []
    with ThreadPoolExecutor(max_workers=12) as ex:
        futs = {ex.submit(fn, *args): name for name, fn, args in tasks}
        for f in as_completed(futs):
            name = futs[f]
            try:
                got = f.result()
            except Exception as e:  # one broken site never sinks the search
                log(f"live {name} failed: {e!r}")
                status[name]["error"] = "unavailable"
                continue
            status[name]["found"] += len(got)
            found += got

    # Keep what fits on title, place and seniority first, so detail fetches go to jobs that will be shown.
    keep: dict[str, Job] = {}
    for j in found:
        if not j.id or not j.title or not j.url:
            continue
        finish(j)
        if not wanted(j, p):
            continue
        k = dedupe_key(j)
        keep[k] = _better(keep[k], j) if k in keep else j
    jobs = list(keep.values())

    # Descriptions for the best few dozen that came without one (LinkedIn cards, Instahyre, Internshala).
    need = [j for j in jobs if (j.source == "LinkedIn" and not j.description) or j.extra.get("need_detail")]
    need.sort(key=lambda j: j.posted or "", reverse=True)             # newest first...
    need.sort(key=lambda j: -title_fit(j.title, titles))              # ...within the closest titles
    need = need[:48]
    fill = {"LinkedIn": linkedin_detail, "ld": ld_detail, "internshala": internshala_detail}

    def run(j):
        try:
            fill[j.extra.get("need_detail") or j.source](j, deadline)
        except Exception as e:
            log(f"live detail {j.key} failed: {e!r}")
    if need and time.time() < deadline - 2:
        with ThreadPoolExecutor(max_workers=10) as ex:
            list(ex.map(run, need))
    out = []
    for j in jobs:
        j.extra.pop("need_detail", None)
        finish(j)  # the description may have changed the experience, skills or work type
        if wanted(j, p):
            out.append(j)
            status.setdefault(j.source, {"found": 0, "kept": 0, "error": ""})["kept"] += 1
    for s in status.values():
        if not s["found"] and not s["error"] and time.time() >= list_deadline:
            s["error"] = "slow"
    log(f"live search {titles} @ {cities or 'US'} {work}: {len(found)} found, {len(out)} kept, "
        f"{time.time() - t0:.1f}s")
    return out, status


def from_pool(pool: list[Job], p: dict) -> list[Job]:
    """Jobs from the scheduled company-board scrape that fit these preferences."""
    return [j for j in pool if wanted(j, p)]


# ----------------------------------------------------------------------------- compact storage
def pack(j: Job) -> dict:
    """What a search result needs to be scored and listed again without its description."""
    return {"key": j.key, "source": j.source, "id": j.id, "title": j.title, "company": j.company, "location": j.location,
            "url": j.url, "posted": j.posted[:10], "seniority": j.seniority,
            "extra": {k: j.extra.get(k) for k in ("skills", "min_years", "level", "batches", "workplace", "salary", "sponsor", "via",
                                                  "src_min", "src_max", "partial", "tags") if j.extra.get(k) not in (None, "", [])}}


def unpack(d: dict) -> Job:
    return Job(source=d["source"], id=d["id"], title=d["title"], company=d["company"], location=d["location"],
               url=d["url"], posted=d.get("posted", ""), seniority=d.get("seniority", ""), extra=dict(d.get("extra") or {}))
