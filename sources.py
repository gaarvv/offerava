"""Job sources. Each fetcher returns a list[Job]. All use public, unauthenticated endpoints."""
import html
import json
import random
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from urllib.parse import quote_plus

import requests
from bs4 import BeautifulSoup
import usfacts

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/130.0 Safari/537.36")
session = requests.Session()
# When a refresh has little time (Vercel stops a function at 300 s), the career sites that page through results one
# request at a time stop paging at this moment (0: no limit). jobstore.refresh() sets it.
PAGING_DEADLINE = [0.0]


def _late() -> bool:
    return bool(PAGING_DEADLINE[0]) and time.time() > PAGING_DEADLINE[0]
session.headers.update({"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9"})


@dataclass
class Job:
    source: str
    id: str
    title: str
    company: str
    location: str
    url: str
    description: str = ""
    posted: str = ""
    seniority: str = ""          # LinkedIn's "Seniority level" when available
    extra: dict = field(default_factory=dict)

    @property
    def key(self) -> str:
        return f"{self.source}:{self.id}"


def log(msg: str) -> None:
    print(msg, flush=True)


def get(url: str, *, retries: int = 3, as_json: bool = False, timeout: int = 20):
    """GET with backoff on 429/5xx. Returns None on failure instead of raising."""
    for attempt in range(retries):
        try:
            r = session.get(url, timeout=timeout)
            if r.status_code == 200:
                return r.json() if as_json else r.text
            if r.status_code in (429, 500, 502, 503, 999):
                time.sleep(3 * (attempt + 1) + random.random() * 2)
                continue
            return None
        except (requests.RequestException, ValueError):
            time.sleep(1 + attempt)
    return None


# Is a posting still open? Asked of the employer's own site before we recommend a job or write a resume for it (a
# board can close a posting hours after our twice-a-day read, and entry-level roles often close that fast), and by the
# refresh for each saved posting it didn't find this time. How each platform says "gone", as tested on 2026-12-11:
#   Greenhouse, Lever, SmartRecruiters, Amazon, Apple, Microsoft: 404 for the posting.
#   Workday: 404 "not found: Job_Posting_Anchor_ID", or a posting that's no longer posted or open to applications.
#   Oracle Recruiting Cloud: an empty "items" list.   Google: an empty job record ('ds:0') in the job's page.
#   Ashby, Workable: missing from the board's list.   IBM, Atlassian, remote boards: no per-posting answer; the
#   refresh reads their whole list instead (see complete()).
_BOARD_IN_URL = [  # a posting's platform and the parts its check needs, read from its address
    (re.compile(r"greenhouse\.io/([\w-]+)/jobs/(\d+)"), "Greenhouse"),
    (re.compile(r"greenhouse\.io/embed/job_app\?for=([\w-]+)&token=(\d+)"), "Greenhouse"),
    (re.compile(r"jobs\.lever\.co/([\w.-]+)/([0-9a-f-]{36})"), "Lever"),
    (re.compile(r"jobs\.smartrecruiters\.com/([\w-]+)/(\d+)"), "SmartRecruiters"),
    (re.compile(r"jobs\.ashbyhq\.com/([\w.%-]+)/([0-9a-f-]{36})"), "Ashby"),
    (re.compile(r"https://([\w-]+)\.(wd\d+)\.myworkdayjobs\.com/(?:[a-z]{2}-[A-Z]{2}/)?([\w-]+)(/job/[^?#]+)"), "Workday"),
    (re.compile(r"amazon\.jobs/[a-z]{2}(?:-[a-z]{2})?/jobs/(\d+)"), "Amazon"),
    (re.compile(r"jobs\.apple\.com/[a-z]{2}-[a-z]{2}/details/([\d-]+)"), "Apple"),
    (re.compile(r"google\.com/about/careers/applications/jobs/results/(\d+)"), "Google"),
    (re.compile(r"apply\.careers\.microsoft\.com/careers/job/(\d+)"), "Microsoft"),
    (re.compile(r"https://([^/]+)/hcmUI/CandidateExperience/[a-z]+/sites/([^/]+)/job/(\w+)"), "Oracle HCM"),
]
_BY_BOARD = ("Greenhouse", "Lever", "SmartRecruiters", "Ashby", "Workable")  # checked by the "board" a scraper saved
_board_lists: dict[str, tuple[float, set | None]] = {}


def _board_of(j) -> tuple[str, tuple] | None:
    if j.extra.get("board") and j.source in _BY_BOARD:
        return j.source, (j.extra["board"], j.id)
    for rx, kind in _BOARD_IN_URL:
        m = rx.search(j.url or "")
        if m:
            return kind, m.groups()
    return None


def _by_code(r) -> bool | None:
    return True if r.status_code == 200 else False if r.status_code in (404, 410) else None


def _in_list(kind: str, url: str, field_: str, pid: str) -> bool | None:
    hit = _board_lists.get(url)
    if not hit or time.time() - hit[0] > 600:
        r = session.get(url, timeout=8)
        ids = {str(x.get(field_)) for x in r.json().get("jobs", [])} if r.status_code == 200 else None
        hit = _board_lists[url] = (time.time(), ids or None)  # an empty list may be a broken board: proves nothing
    return None if hit[1] is None else pid in hit[1]


def _workday_open(tenant, wd, site, path) -> bool | None:
    r = session.get(f"https://{tenant}.{wd}.myworkdayjobs.com/wday/cxs/{tenant}/{site}{path}", timeout=8,
                    headers={"Accept": "application/json"})
    if r.status_code != 200:
        return _by_code(r)
    info = r.json().get("jobPostingInfo") or {}
    if not info:
        return None
    return not (info.get("posted") is False or info.get("canApply") is False)


def _google_open(pid) -> bool | None:
    r = session.get(f"{_GOOGLE}{pid}", timeout=10)
    m = re.search(r"AF_initDataCallback\(\{key: 'ds:0'.*?data:(\[.*?\]), sideChannel", r.text if r.status_code == 200 else "", re.S)
    if not m:
        return _by_code(r) if r.status_code != 200 else None
    return True if pid in m.group(1) else False if m.group(1).strip() == "[]" else None


def _oracle_open(host, site, pid) -> bool | None:
    r = session.get(f"https://{host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?onlyData=true"
                    f"&finder=ById;Id=%22{pid}%22,siteNumber={site}", timeout=10)
    return bool(r.json().get("items")) if r.status_code == 200 else _by_code(r)


_CHECKS = {
    "Greenhouse": lambda b, i: _by_code(session.get(f"https://boards-api.greenhouse.io/v1/boards/{b}/jobs/{i}", timeout=6)),
    "Lever": lambda b, i: _by_code(session.get(f"https://api.lever.co/v0/postings/{b}/{i}", timeout=6)),
    "SmartRecruiters": lambda b, i: _by_code(session.get(f"https://api.smartrecruiters.com/v1/companies/{b}/postings/{i}", timeout=6)),
    "Ashby": lambda b, i: _in_list("Ashby", f"https://api.ashbyhq.com/posting-api/job-board/{b}", "id", i),
    "Workable": lambda b, i: _in_list("Workable", f"https://apply.workable.com/api/v1/widget/accounts/{b}", "shortcode", i),
    "Workday": _workday_open,
    "Amazon": lambda i: _by_code(session.get(f"https://www.amazon.jobs/en/jobs/{i}", timeout=8)),
    "Apple": lambda i: _by_code(session.get(f"https://jobs.apple.com/en-us/details/{i}", timeout=8)),
    "Google": _google_open,
    "Microsoft": lambda i: _ms_open(i),
    "Oracle HCM": _oracle_open,
}


def still_open(j) -> bool | None:
    """True: its site still has it. False: its site says it's gone. None: can't tell (a site with no per-posting
    answer, or no clear answer), which callers treat as open."""
    b = _board_of(j)
    if not b:
        return None
    kind, parts = b
    try:
        return _CHECKS[kind](*parts)
    except (requests.RequestException, ValueError, AttributeError, TypeError):
        return None


# Which boards a refresh read in full: (source, company) pairs. A saved posting missing from a full read has closed;
# one missing from a partial read (Workday's search, a list cut at its page limit, a board that failed) is asked about
# with still_open() instead. fetch_boards() fills it.
COMPLETE: set[tuple[str, str]] = set()


class Batch(list):
    """A fetcher's postings, marked when they're the board's whole list."""
    complete = False


def complete(jobs: list, whole: bool = True) -> "Batch":
    b = Batch(jobs)
    b.complete = whole
    return b


def html_to_text(s: str) -> str:
    if not s:
        return ""
    return BeautifulSoup(html.unescape(s), "html.parser").get_text(" ", strip=True)


# ----------------------------------------------------------------------------- LinkedIn
_LI_EXP = {"internship": "1", "entry": "2", "associate": "3", "mid-senior": "4"}
_LI_SEARCH = "https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search"
_LI_DETAIL = "https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/{}"


def _linkedin_query(q: str, loc: str, cfg: dict) -> list[Job]:
    days = int(cfg.get("posted_within_days", 7))
    exp = ",".join(_LI_EXP[e] for e in cfg.get("experience_levels", []) if e in _LI_EXP)
    out = []
    for page in range(int(cfg.get("pages_per_query", 2))):
        url = (f"{_LI_SEARCH}?keywords={quote_plus(q)}&location={quote_plus(loc)}"
               f"&f_TPR=r{days * 86400}&start={page * 25}")
        if exp:
            url += f"&f_E={quote_plus(exp)}"
        page_html = get(url)
        if not page_html:
            break
        cards = BeautifulSoup(page_html, "html.parser").select("div.base-search-card")
        if not cards:
            break
        for c in cards:
            jid = c.get("data-entity-urn", "").rsplit(":", 1)[-1]
            if not jid:
                continue
            title = c.select_one(".base-search-card__title")
            comp = c.select_one(".base-search-card__subtitle")
            loc_el = c.select_one(".job-search-card__location")
            t = c.select_one("time")
            link = c.select_one("a.base-card__full-link")
            out.append(Job(
                source="LinkedIn", id=jid,
                title=title.get_text(strip=True) if title else "",
                company=comp.get_text(strip=True) if comp else "",
                location=loc_el.get_text(strip=True) if loc_el else "",
                url=(link["href"].split("?")[0] if link else f"https://www.linkedin.com/jobs/view/{jid}"),
                posted=t.get("datetime", "") if t else "",
            ))
        time.sleep(0.4 + random.random() * 0.6)
    log(f"  LinkedIn  '{q}' @ {loc}: {len(out)} cards")
    return out


def linkedin_search(cfg: dict, workers: int = 3) -> list[Job]:
    tasks = [(q, loc) for loc in cfg.get("locations", ["India"]) for q in cfg["queries"]]
    jobs: dict[str, Job] = {}
    with ThreadPoolExecutor(max_workers=workers) as ex:
        for batch in ex.map(lambda t: _linkedin_query(t[0], t[1], cfg), tasks):
            for j in batch:
                jobs.setdefault(j.id, j)
    return list(jobs.values())


def _linkedin_detail(j: Job) -> None:
    page = get(_LI_DETAIL.format(j.id))
    if page:
        soup = BeautifulSoup(page, "html.parser")
        desc = soup.select_one(".description__text, .show-more-less-html__markup")
        j.description = desc.get_text(" ", strip=True) if desc else ""
        for item in soup.select(".description__job-criteria-item"):
            head = item.select_one(".description__job-criteria-subheader")
            val = item.select_one(".description__job-criteria-text")
            if head and val and "seniority" in head.get_text().lower():
                j.seniority = val.get_text(strip=True)
    time.sleep(0.3 + random.random() * 0.5)


def linkedin_fill_details(jobs: list[Job], workers: int = 4) -> None:
    """Fetch full description + seniority for the given LinkedIn jobs, a few at a time."""
    with ThreadPoolExecutor(max_workers=workers) as ex:
        for i, _ in enumerate(ex.map(_linkedin_detail, jobs), 1):
            if i % 25 == 0:
                log(f"  LinkedIn details: {i}/{len(jobs)}")


# ----------------------------------------------------------------------------- ATS boards
def greenhouse(company: str) -> list[Job]:
    data = get(f"https://boards-api.greenhouse.io/v1/boards/{company}/jobs?content=true", as_json=True)
    out = []
    for j in (data or {}).get("jobs", []):
        out.append(Job(
            source="Greenhouse", id=str(j["id"]), title=j.get("title", ""),
            company=j.get("company_name") or company,
            location=(j.get("location") or {}).get("name", ""),
            url=j.get("absolute_url", ""), description=html_to_text(j.get("content", "")),
            posted=(j.get("updated_at") or "")[:10], extra={"board": company},
        ))
    return complete(out, data is not None)


def lever(company: str) -> list[Job]:
    data = get(f"https://api.lever.co/v0/postings/{company}?mode=json", as_json=True)
    out = []
    for j in data or []:
        cats = j.get("categories") or {}
        locs = cats.get("allLocations") or [cats.get("location", "")]
        if j.get("workplaceType") == "remote":
            locs = list(locs) + ["Remote"]
        desc = j.get("descriptionPlain", "") + " " + " ".join(
            f"{l.get('text', '')} {html_to_text(l.get('content', ''))}" for l in j.get("lists", []))
        posted = j.get("createdAt")
        out.append(Job(
            source="Lever", id=j["id"], title=j.get("text", ""), company=company.title(),
            location=", ".join(filter(None, locs)), url=j.get("hostedUrl", ""),
            description=desc + " " + j.get("additionalPlain", ""),
            posted=time.strftime("%Y-%m-%d", time.gmtime(posted / 1000)) if posted else "", extra={"board": company},
        ))
    return complete(out, data is not None)


def ashby(company: str) -> list[Job]:
    data = get(f"https://api.ashbyhq.com/posting-api/job-board/{company}?includeCompensation=true", as_json=True)
    out = []
    for j in (data or {}).get("jobs", []):
        locs = [j.get("location", "")] + [s.get("location", "") for s in j.get("secondaryLocations", [])]
        if j.get("isRemote"):
            locs.append("Remote")
        pay = ((j.get("compensation") or {}).get("scrapeableCompensationSalarySummary")
               or (j.get("compensation") or {}).get("compensationTierSummary") or "")
        out.append(Job(
            source="Ashby", id=j.get("id", ""), title=j.get("title", ""), company=company.title(),
            location=" · ".join(filter(None, locs)), url=j.get("jobUrl", ""),
            description=j.get("descriptionPlain") or html_to_text(j.get("descriptionHtml", "")),
            posted=(j.get("publishedAt") or "")[:10],
            extra={"board": company, **({"salary": usfacts.pay(pay) or pay} if "$" in pay else {})},
        ))
    return complete(out, data is not None)


def workable(company: str) -> list[Job]:
    data = get(f"https://apply.workable.com/api/v1/widget/accounts/{company}?details=true", as_json=True)
    whole, data = data is not None, data or {}
    out = []
    for j in data.get("jobs", []):
        locs = [", ".join(filter(None, [l.get("city"), l.get("country")])) for l in j.get("locations") or []]
        locs = locs or [", ".join(filter(None, [j.get("city"), j.get("country")]))]
        if j.get("telecommuting"):
            locs.append("Remote")
        out.append(Job(
            source="Workable", id=j.get("shortcode", ""), title=j.get("title", ""),
            company=data.get("name") or company.title(), location=" · ".join(filter(None, locs)),
            url=j.get("url") or j.get("shortlink", ""), description=html_to_text(j.get("description", "")),
            posted=(j.get("published_on") or j.get("created_at") or "")[:10], extra={"board": company},
        ))
    return complete(out, whole)


_SR_API = "https://api.smartrecruiters.com/v1/companies/{}/postings"


def smartrecruiters(company: str) -> list[Job]:
    """US postings only (the API filters by country). Descriptions come later from fill_details()."""
    out, offset, whole = [], 0, False
    while offset < 1000:
        data = get(f"{_SR_API.format(company)}?country=us&limit=100&offset={offset}", as_json=True) or {}
        items = data.get("content", [])
        for j in items:
            loc = j.get("location") or {}
            where = ", ".join(filter(None, [loc.get("city"), (loc.get("region") or "").upper()[:2] or None, "United States"]))
            out.append(Job(
                source="SmartRecruiters", id=str(j.get("id", "")), title=j.get("name", ""),
                company=(j.get("company") or {}).get("name") or company,
                location=where + (" · Remote" if loc.get("remote") else ""),
                url=f"https://jobs.smartrecruiters.com/{company}/{j.get('id', '')}",
                posted=(j.get("releasedDate") or "")[:10],
                extra={"board": company,
                       "detail": ("smartrecruiters", j.get("ref") or f"{_SR_API.format(company)}/{j.get('id')}")},
            ))
        offset += 100
        if len(items) < 100 or offset >= data.get("totalFound", 0):
            whole = bool(data)
            break
    return complete(out, whole)


_WD_POSTED = re.compile(r"(\d+)\+?\s*days?", re.I)


def _wd_posted(s: str) -> str:
    s = (s or "").lower()
    days = 0 if "today" in s else 1 if "yesterday" in s else int(m.group(1)) if (m := _WD_POSTED.search(s)) else None
    return time.strftime("%Y-%m-%d", time.gmtime(time.time() - days * 86400)) if days is not None else ""


def workday(spec: str) -> list[Job]:
    """spec = "tenant|wdN|site|Company Name". Workday's search box ranks by text, so it is asked for the early-career
    tech words, newest first; places are checked afterwards (location_ok). Descriptions come from fill_details()."""
    tenant, wd, site, name = (spec.split("|") + [""] * 4)[:4]
    host = f"https://{tenant}.{wd}.myworkdayjobs.com"
    api = f"{host}/wday/cxs/{tenant}/{site}"
    out, seen, whole = [], set(), True
    for q in WORKDAY_QUERIES:
        offset, total = 0, 1
        while offset < min(total, 100) and not _late():
            try:
                r = session.post(f"{api}/jobs", timeout=20, headers={"Accept": "application/json"},
                                 json={"appliedFacets": {}, "limit": 20, "offset": offset, "searchText": q})
                if r.status_code != 200:
                    whole = False
                    break
                data = r.json()
            except (requests.RequestException, ValueError):
                whole = False
                break
            if offset == 0:
                total = data.get("total") or 0
            posts = data.get("jobPostings") or []
            for p in posts:
                path = p.get("externalPath", "")
                if not path or path in seen:
                    continue
                seen.add(path)
                out.append(Job(
                    source="Workday", id=f"{tenant}:{path.rsplit('/', 1)[-1]}", title=p.get("title", ""),
                    company=name or tenant.title(), location=p.get("locationsText", ""),
                    url=f"{host}/en-US/{site}{path}", posted=_wd_posted(p.get("postedOn", "")),
                    extra={"detail": ("workday", api + path)},
                ))
            if not posts:
                break
            offset += 20
        whole = whole and offset >= total and not _late()  # Workday's search stops at 100 a query
    return complete(out, whole)


WORKDAY_QUERIES = ("software engineer", "new grad", "data analyst", "data scientist")


def _detail(j: Job) -> None:
    kind, url = j.extra.pop("detail")
    if kind == "workday":
        info = (get(url, as_json=True) or {}).get("jobPostingInfo") or {}
        j.description = html_to_text(info.get("jobDescription", ""))
        locs = [info.get("location", "")] + list(info.get("additionalLocations") or [])
        if any(locs):
            j.location = " · ".join(filter(None, locs))
        j.posted = (info.get("startDate") or j.posted or "")[:10]
        j.url = info.get("externalUrl") or j.url
    elif kind == "apple":
        m = re.search(r"window\.__staticRouterHydrationData\s*=\s*JSON\.parse\((\".*?\")\);", get(url) or "", re.S)
        d = (json.loads(json.loads(m.group(1)))["loaderData"].get("jobDetails") or {}).get("jobsData") or {} if m else {}
        parts = [d.get("jobSummary"), d.get("description"), d.get("minimumQualifications"), d.get("preferredQualifications")]
        if any(parts):
            j.description = "\n".join(html_to_text_lines(x) for x in parts if x)
    elif kind == "microsoft":
        d = ((_ms_get(url) or {}).get("data") or {})
        j.description = html_to_text_lines(d.get("jobDescription", ""))
    elif kind == "oracle":
        it = ((get(url, as_json=True) or {}).get("items") or [{}])[0]
        j.description = "\n".join(html_to_text_lines(it.get(k) or "") for k in
                                   ("ExternalDescriptionStr", "ExternalResponsibilitiesStr", "ExternalQualificationsStr"))
        if (it.get("WorkplaceType") or "").lower() in ("remote", "hybrid"):
            j.extra["workplace"] = it["WorkplaceType"].lower()
    elif kind == "smartrecruiters":
        d = get(url, as_json=True) or {}
        secs = ((d.get("jobAd") or {}).get("sections") or {})
        j.description = " ".join(html_to_text((secs.get(k) or {}).get("text", ""))
                                 for k in ("jobDescription", "qualifications", "additionalInformation"))
        j.url = d.get("postingUrl") or j.url


def detail_for(j: Job) -> tuple[str, str] | None:
    """How to fetch the full posting of a career-site job that was stored without one."""
    if j.source == "Microsoft":
        return "microsoft", f"{_MS}/api/pcsx/position_details?position_id={j.id}&domain=microsoft.com&hl=en"
    if j.source == "Apple":
        return "apple", j.url
    m = re.match(r"https://([^/]+)/hcmUI/CandidateExperience/en/sites/([^/]+)/job/(\w+)", j.url or "")
    if j.source == "Oracle HCM" and m:
        return "oracle", (f"https://{m.group(1)}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all"
                          f"&onlyData=true&finder=ById;Id=%22{m.group(3)}%22,siteNumber={m.group(2)}")
    return None


def fill_details(jobs: list[Job], deadline: float, workers: int = 12) -> int:
    """Fetch full descriptions for jobs whose board lists them without one. Stops at the deadline."""
    def run(j):
        if time.time() > deadline:
            return False
        try:
            _detail(j)
        except Exception as e:  # one bad posting shouldn't stop the rest
            log(f"  detail failed for {j.key}: {e!r}")
        return True
    with ThreadPoolExecutor(max_workers=workers) as ex:
        return sum(ex.map(run, jobs))


# ----------------------------------------------------------------------------- Remote boards
def remotive() -> list[Job]:
    data = get("https://remotive.com/api/remote-jobs?category=software-dev", as_json=True)
    return complete([Job(
        source="Remotive", id=str(j["id"]), title=j.get("title", ""),
        company=j.get("company_name", ""),
        location="Remote - " + (j.get("candidate_required_location") or ""),
        url=j.get("url", ""), description=html_to_text(j.get("description", "")),
        posted=(j.get("publication_date") or "")[:10],
    ) for j in (data or {}).get("jobs", [])], bool((data or {}).get("jobs")))


def remoteok() -> list[Job]:
    data = get("https://remoteok.com/api", as_json=True) or []
    return complete([Job(
        source="RemoteOK", id=str(j.get("id")), title=j.get("position", ""),
        company=j.get("company", ""), location="Remote - " + (j.get("location") or "Worldwide"),
        url=j.get("url", ""), description=html_to_text(j.get("description", "")) + " " +
        " ".join(j.get("tags") or []),
        posted=(j.get("date") or "")[:10],
    ) for j in data if isinstance(j, dict) and j.get("position")], len(data) > 1)


# ----------------------------------------------------------------------------- Big Tech career sites
# Each runs its own careers site. These read the same public data their own job-search pages load, for the US only.
_AMAZON_CATS = "".join(f"&category[]={c}" for c in ("software-development", "machine-learning-science", "data-science",
                                                     "business-intelligence", "solutions-architect"))


def amazon(_: str = "") -> list[Job]:
    """amazon.jobs search: the 1,000 newest US tech postings, each with its full description and qualifications."""
    out, whole = [], False
    for offset in range(0, 1000, 100):
        if _late():
            break
        d = get(f"https://www.amazon.jobs/en/search.json?base_query=&normalized_country_code[]=USA{_AMAZON_CATS}"
                f"&result_limit=100&offset={offset}&sort=recent", as_json=True) or {}
        jobs = d.get("jobs") or []
        for x in jobs:
            desc = "\n".join(html_to_text_lines(x.get(k) or "") for k in ("description", "basic_qualifications", "preferred_qualifications"))
            try:
                posted = time.strftime("%Y-%m-%d", time.strptime(x.get("posted_date", ""), "%B %d, %Y"))
            except ValueError:
                posted = ""
            out.append(Job(source="Amazon", id=str(x.get("id_icims") or x.get("id")), title=x.get("title", ""), company="Amazon",
                           location=x.get("normalized_location") or x.get("location", ""), url="https://www.amazon.jobs" + (x.get("job_path") or ""),
                           description=desc, posted=posted))
        if len(jobs) < 100 or offset + 100 >= (d.get("hits") or 0):
            whole = bool(d)
            break
    return complete(out, whole)


_GOOGLE = "https://www.google.com/about/careers/applications/jobs/results/"


def google(_: str = "") -> list[Job]:
    """Google's careers search page carries each result's full text in its page data (20 a page). US roles at the
    early-career and intern levels: the ones the product is for."""
    out, whole = [], False
    for page in range(1, 41):
        if _late():
            break
        html_ = get(f"{_GOOGLE}?location=United%20States&target_level=EARLY&target_level=INTERN_AND_APPRENTICE&page={page}")
        m = re.search(r"AF_initDataCallback\(\{key: 'ds:1'.*?data:(\[.*?\]), sideChannel", html_ or "", re.S)
        if not m:
            break
        try:
            rows = json.loads(m.group(1))[0] or []
        except (ValueError, IndexError):
            break
        for x in rows:
            part = lambda i: (x[i][1] if isinstance(x[i], list) and len(x[i]) > 1 and x[i][1] else "") if len(x) > i else ""
            locs = [l[0] for l in (x[9] or []) if l] if len(x) > 9 else []
            desc = "\n".join(html_to_text_lines(s) for s in (part(10), part(3), part(4), part(19)) if s)
            ts = x[12][0] if len(x) > 12 and isinstance(x[12], list) and x[12] else None
            slug = re.sub(r"[^a-z0-9]+", "-", (x[1] or "").lower()).strip("-")
            out.append(Job(source="Google", id=str(x[0]), title=x[1] or "", company=x[7] if len(x) > 7 and x[7] else "Google",
                           location=" · ".join(locs), url=f"{_GOOGLE}{x[0]}-{slug}", description=desc,
                           posted=time.strftime("%Y-%m-%d", time.gmtime(ts)) if ts else ""))
        if len(rows) < 20:
            whole = True
            break
        time.sleep(0.4)
    return complete(out, whole)


_MS = "https://apply.careers.microsoft.com"
_ms_lock = threading.Lock()
_ms_last = [0.0]


def _ms_get(url: str):
    """Microsoft's careers API turns away bursts, so its calls go one at a time, about 3 seconds apart."""
    for attempt in range(3):
        with _ms_lock:
            wait = _ms_last[0] + 3.0 - time.time()
            if wait > 0:
                time.sleep(wait)
            _ms_last[0] = time.time()
            try:
                r = session.get(url, timeout=20)
            except requests.RequestException:
                r = None
        if r is not None and r.status_code == 200 and r.text.startswith("{"):
            return r.json()
        time.sleep(4 + attempt * 3)
    return None


def _ms_open(pid: str) -> bool | None:
    """One posting's page on Microsoft's API (404 once it's gone), in turn with the other calls, without retries."""
    with _ms_lock:
        wait = _ms_last[0] + 3.0 - time.time()
        if wait > 0:
            time.sleep(wait)
        _ms_last[0] = time.time()
    return _by_code(session.get(f"{_MS}/api/pcsx/position_details?position_id={pid}&domain=microsoft.com&hl=en", timeout=10))


def microsoft(_: str = "") -> list[Job]:
    """Microsoft's careers search (Eightfold): engineering and data roles in the US. Descriptions come from
    fill_details(), a share every refresh, and when someone opens the job."""
    seen, out, ends = set(), [], 0
    for q in ("software engineer", "data"):  # most of its US tech roles; each page is a 3-second call
        for start in range(0, 300, 10):
            if _late():
                break
            d = _ms_get(f"{_MS}/api/pcsx/search?domain=microsoft.com&query={quote_plus(q)}&location=United%20States&start={start}")
            pos = ((d or {}).get("data") or {}).get("positions") or []
            for x in pos:
                if x.get("id") in seen:
                    continue
                seen.add(x.get("id"))
                where = " · ".join(x.get("locations") or [])
                j = Job(source="Microsoft", id=str(x.get("id")), title=x.get("name", ""), company="Microsoft",
                        location=where + (" · Remote" if x.get("workLocationOption") == "remote" else ""),
                        url=_MS + (x.get("positionUrl") or f"/careers/job/{x.get('id')}"),
                        posted=time.strftime("%Y-%m-%d", time.gmtime(x["postedTs"])) if x.get("postedTs") else "",
                        extra={"detail": ("microsoft", f"{_MS}/api/pcsx/position_details?position_id={x.get('id')}&domain=microsoft.com&hl=en")})
                if x.get("workLocationOption") in ("remote", "hybrid"):
                    j.extra["workplace"] = x["workLocationOption"]
                out.append(j)
            if len(pos) < 10:
                ends += d is not None
                break
    return complete(out, ends == 2)


def apple(_: str = "") -> list[Job]:
    """jobs.apple.com search pages for the US (20 a page); the summary is in the page, the rest on the posting."""
    out, whole = [], False
    for page in range(1, 31):
        if _late():
            break
        html_ = get(f"https://jobs.apple.com/en-us/search?location=united-states-USA&sort=newest&page={page}")
        m = re.search(r"window\.__staticRouterHydrationData\s*=\s*JSON\.parse\((\".*?\")\);", html_ or "", re.S)
        if not m:
            break
        try:
            rows = json.loads(json.loads(m.group(1)))["loaderData"]["search"]["searchResults"] or []
        except (ValueError, KeyError, TypeError):
            break
        for x in rows:
            locs = [", ".join(filter(None, [l.get("city"), l.get("countryName")])) or l.get("name", "") for l in x.get("locations") or []]
            pid = x.get("positionId") or x.get("id")
            out.append(Job(source="Apple", id=str(pid), title=x.get("postingTitle", ""), company="Apple",
                           location=" · ".join(filter(None, locs)) or "United States",
                           url=f"https://jobs.apple.com/en-us/details/{pid}/{x.get('transformedPostingTitle', '')}",
                           description=x.get("jobSummary", ""), posted=(x.get("postDateInGMT") or "")[:10],
                           extra={"detail": ("apple", f"https://jobs.apple.com/en-us/details/{pid}")}))
        if len(rows) < 20:
            whole = True
            break
    return complete(out, whole)


def ibm(_: str = "") -> list[Job]:
    """IBM's careers search index, US only. It returns the first lines of each description. Sorted by id: by score
    alone, every score ties and the pages overlap, so each read missed a different 3-6% of the list (tested
    2026-12-11); by id, every read returns all of it, so a posting missing from a full read has closed."""
    out, total = [], -1
    for frm in range(0, 5000, 100):
        try:
            r = session.post("https://www-api.ibm.com/search/api/v2", timeout=20, json={
                "appId": "careers", "scopes": ["careers2"], "size": 100, "from": frm, "lang": "zz", "localeSelector": {}, "p": 1,
                "query": {"bool": {"must": [], "filter": [{"term": {"field_keyword_05": "United States"}}]}},
                "sort": [{"_id": "asc"}],
                "_source": ["title", "url", "description", "field_keyword_17", "field_keyword_18", "field_keyword_19"]})
            found = (r.json().get("hits") or {}) if r.status_code == 200 else {}
            hits = found.get("hits") or []
            total = (found.get("total") or {}).get("value", total) if frm == 0 else total
        except (requests.RequestException, ValueError):
            break
        for h in hits:
            x = h.get("_source") or {}
            jid = re.search(r"jobId=(\d+)", x.get("url", ""))
            j = Job(source="IBM", id=jid.group(1) if jid else h.get("_id", ""), title=x.get("title", ""), company="IBM",
                    location=x.get("field_keyword_19") or "United States", url=x.get("url", ""), description=x.get("description", ""),
                    extra={"partial": True})
            if (x.get("field_keyword_17") or "").lower() == "remote":
                j.extra["workplace"] = "remote"
            out.append(j)
        if len(hits) < 100:
            break
    return complete(out, total > 0 and len({j.id for j in out}) == total)


def atlassian(_: str = "") -> list[Job]:
    """Atlassian publishes every opening in one list; keep the ones open in the US."""
    import region
    out = []
    data = get("https://www.atlassian.com/endpoint/careers/listings", as_json=True, timeout=40)
    for x in data or []:
        us = [re.sub(r"\s+", " ", l).strip() for l in x.get("locations") or [] if region.in_us(l)]
        if not us:
            continue
        desc = "\n".join(html_to_text_lines(x.get(k) or "") for k in ("overview", "responsibilities", "qualifications"))
        out.append(Job(source="Atlassian", id=str(x.get("id")), title=x.get("title", ""), company="Atlassian",
                       location=" · ".join(us), url=(x.get("portalJobPost") or {}).get("portalUrl") or
                       f"https://www.atlassian.com/company/careers/details/{x.get('id')}", description=desc,
                       posted=((x.get("portalJobPost") or {}).get("updatedDate") or "")[:10],
                       extra={"workplace": "remote"} if all(l.lower().startswith("remote") for l in us) else {}))
    return complete(out, bool(data))


def oracle_hcm(spec: str) -> list[Job]:
    """Oracle Recruiting Cloud sites (Oracle, JPMorgan Chase, ...). spec = "host|siteNumber|locationId or location|Name"
    with an optional "|search": a site whose postings are mostly not tech (a university, a hospital) is asked for the
    Workday search words instead of read whole, so its nurses and accountants don't fill the pool."""
    host, site, where, name, mode = (spec.split("|") + [""] * 5)[:5]
    loc = f"locationId={where}" if where.isdigit() else f"location={quote_plus(where or 'United States')}"
    out, whole, seen = [], False, set()
    searches = [f"keyword={quote_plus(q)}," for q in WORKDAY_QUERIES] if mode == "search" else [""]
    for kw in searches:
        for offset in range(0, 600, 100):
            if _late():
                break
            d = get(f"https://{host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true"
                    f"&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber={site},{kw}limit=100,offset={offset},"
                    f"{loc},sortBy=POSTING_DATES_DESC", as_json=True) or {}
            items = (d.get("items") or [{}])[0]
            rows = [x for x in items.get("requisitionList") or [] if x.get("Id") not in seen]
            seen.update(x.get("Id") for x in rows)
            for x in rows:
                where_ = " · ".join(filter(None, [x.get("PrimaryLocation")] + [s.get("Name") for s in x.get("secondaryLocations") or []]))
                out.append(Job(source="Oracle HCM", id=f"{site}:{x.get('Id')}", title=x.get("Title", ""), company=name or host.split(".")[0].title(),
                               location=where_ or x.get("PrimaryLocationCountry", ""), posted=(x.get("PostedDate") or "")[:10],
                               url=f"https://{host}/hcmUI/CandidateExperience/en/sites/{site}/job/{x.get('Id')}",
                               extra={"detail": ("oracle", f"https://{host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails"
                                                 f"?expand=all&onlyData=true&finder=ById;Id=%22{x.get('Id')}%22,siteNumber={site}")}))
            if len(items.get("requisitionList") or []) < 100 or offset + 100 >= (items.get("TotalJobsCount") or 0):
                whole = bool(d) and not kw   # a keyword search never reads the whole site
                break
    return complete(out, whole)


def html_to_text_lines(s: str) -> str:
    """HTML to text that keeps paragraphs and list items on their own lines (the job page shows them that way)."""
    soup = BeautifulSoup(html.unescape(s or ""), "html.parser")
    for el in soup.find_all(["br", "p", "li", "div", "h1", "h2", "h3", "h4", "tr"]):
        el.insert_before("\n")
        if el.name == "li":
            el.insert_before("• ")
    return re.sub(r"[ \t\xa0]+", " ", re.sub(r"\n\s*\n+", "\n", soup.get_text(""))).strip()


_YEARS_RANGE = re.compile(r"(\d+)\s*(?:-|to|–)?\s*(\d+)?\s*(?:\+\s*)?(?:years?|yrs?)", re.I)


def keka(spec: str) -> list[Job]:
    """A Keka career portal, the HR suite many Indian startups hire through: "slug:portal id" (tools/discover_boards.py
    finds both). One request returns every open posting in full, with the experience it asks for as a field. Keka's
    robots.txt allows /careers, and this is the endpoint Keka gives companies to embed their jobs."""
    slug, _, portal = spec.partition(":")
    data = get(f"https://{slug}.keka.com/careers/api/embedjobs/default/active/{portal}", as_json=True) or []
    out = []
    for j in data if isinstance(data, list) else []:
        locs = j.get("jobLocations") or []
        where = " · ".join(dict.fromkeys(", ".join(filter(None, [l.get("city") or l.get("name"), l.get("countryName")]))
                                         for l in locs if isinstance(l, dict)))
        m = _YEARS_RANGE.search(j.get("experience") or "")
        skills = [s for s in j.get("skillNames") or [] if isinstance(s, str)]
        out.append(Job(
            source="Keka", id=str(j.get("id", "")), title=(j.get("title") or "").strip(), company=slug.title(),
            location=where or "India", url=f"https://{slug}.keka.com/careers/jobdetails/{j.get('id', '')}",
            description=html_to_text(j.get("description") or "") + ("\nSkills: " + ", ".join(skills) if skills else ""),
            posted=(j.get("publishedOn") or "")[:10],
            extra={"src_min": int(m.group(1))} if m else {},
        ))
    return complete(out, isinstance(data, list) and bool(data))


CAREER_SITES = {"amazon": amazon, "google": google, "microsoft": microsoft, "apple": apple, "ibm": ibm,
                "atlassian": atlassian, "oracle": oracle_hcm}

BOARDS = {"greenhouse_companies": greenhouse, "lever_companies": lever, "ashby_companies": ashby,
          "workable_companies": workable, "smartrecruiters_companies": smartrecruiters, "workday_sites": workday,
          "keka_companies": keka}


def fetch_boards(cfg: dict) -> list[Job]:
    """Entries are "slug" or "slug|Display Name" (Workday: "tenant|wdN|site|Display Name"; Keka: "slug:portal|Name")."""
    # The big career sites page through hundreds of postings one request at a time (Microsoft's asks for 3 s between
    # calls), so they start first and the many one-request boards share the other workers alongside them.
    tasks = []
    for entry in cfg.get("career_sites", []):  # "amazon", "google", ... or "oracle|host|site|location|Name"
        kind, _, rest = entry.partition("|")
        if kind in CAREER_SITES:
            tasks.append((CAREER_SITES[kind], rest, ""))
    for key, fn in BOARDS.items():
        for entry in cfg.get(key, []):
            if fn is workday:
                tasks.append((fn, entry, ""))
            else:
                slug, _, name = entry.partition("|")
                tasks.append((fn, slug, name))
    if cfg.get("remote_boards", {}).get("enabled"):
        tasks += [(remotive, None, ""), (remoteok, None, "")]

    def run(task):
        fn, arg, name = task
        try:
            res = fn(arg) if arg else fn()
        except Exception as e:  # one broken board shouldn't kill the run
            log(f"  {fn.__name__}({arg or ''}) failed: {e}")
            return []
        if name:
            for j in res:
                j.company = name
        if getattr(res, "complete", False):
            COMPLETE.update((j.source, j.company) for j in res)
        log(f"  {fn.__name__:<15} {(arg or '')[:40]:<40} {len(res):>4} jobs{'' if getattr(res, 'complete', False) else ' (partial)'}")
        return res

    COMPLETE.clear()
    with ThreadPoolExecutor(max_workers=24) as ex:  # waiting on the network, not the CPU
        return [j for batch in ex.map(run, tasks) for j in batch]
