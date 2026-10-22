"""Job sources. Each fetcher returns a list[Job]. All use public, unauthenticated endpoints."""
import html
import random
import re
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from urllib.parse import quote_plus

import requests
from bs4 import BeautifulSoup

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/130.0 Safari/537.36")
session = requests.Session()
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
            posted=(j.get("updated_at") or "")[:10],
        ))
    return out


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
            posted=time.strftime("%Y-%m-%d", time.gmtime(posted / 1000)) if posted else "",
        ))
    return out


def ashby(company: str) -> list[Job]:
    data = get(f"https://api.ashbyhq.com/posting-api/job-board/{company}", as_json=True)
    out = []
    for j in (data or {}).get("jobs", []):
        locs = [j.get("location", "")] + [s.get("location", "") for s in j.get("secondaryLocations", [])]
        if j.get("isRemote"):
            locs.append("Remote")
        out.append(Job(
            source="Ashby", id=j.get("id", ""), title=j.get("title", ""), company=company.title(),
            location=", ".join(filter(None, locs)), url=j.get("jobUrl", ""),
            description=j.get("descriptionPlain") or html_to_text(j.get("descriptionHtml", "")),
            posted=(j.get("publishedAt") or "")[:10],
        ))
    return out


def workable(company: str) -> list[Job]:
    data = get(f"https://apply.workable.com/api/v1/widget/accounts/{company}?details=true", as_json=True) or {}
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
            posted=(j.get("published_on") or j.get("created_at") or "")[:10],
        ))
    return out


_SR_API = "https://api.smartrecruiters.com/v1/companies/{}/postings"


def smartrecruiters(company: str) -> list[Job]:
    """India postings only (the API filters by country). Descriptions come later from fill_details()."""
    out, offset = [], 0
    while offset < 1000:
        data = get(f"{_SR_API.format(company)}?country=in&limit=100&offset={offset}", as_json=True) or {}
        items = data.get("content", [])
        for j in items:
            loc = j.get("location") or {}
            where = ", ".join(filter(None, [loc.get("city"), "India"]))
            out.append(Job(
                source="SmartRecruiters", id=str(j.get("id", "")), title=j.get("name", ""),
                company=(j.get("company") or {}).get("name") or company,
                location=where + (" · Remote" if loc.get("remote") else ""),
                url=f"https://jobs.smartrecruiters.com/{company}/{j.get('id', '')}",
                posted=(j.get("releasedDate") or "")[:10],
                extra={"detail": ("smartrecruiters", j.get("ref") or f"{_SR_API.format(company)}/{j.get('id')}")},
            ))
        offset += 100
        if len(items) < 100 or offset >= data.get("totalFound", 0):
            break
    return out


_WD_POSTED = re.compile(r"(\d+)\+?\s*days?", re.I)


def _wd_posted(s: str) -> str:
    s = (s or "").lower()
    days = 0 if "today" in s else 1 if "yesterday" in s else int(m.group(1)) if (m := _WD_POSTED.search(s)) else None
    return time.strftime("%Y-%m-%d", time.gmtime(time.time() - days * 86400)) if days is not None else ""


def workday(spec: str) -> list[Job]:
    """spec = "tenant|wdN|site|Company Name". Lists India results; descriptions come from fill_details()."""
    tenant, wd, site, name = (spec.split("|") + [""] * 4)[:4]
    host = f"https://{tenant}.{wd}.myworkdayjobs.com"
    api = f"{host}/wday/cxs/{tenant}/{site}"
    out, offset, total = [], 0, 1
    while offset < min(total, 200):
        try:
            r = session.post(f"{api}/jobs", timeout=20, headers={"Accept": "application/json"},
                             json={"appliedFacets": {}, "limit": 20, "offset": offset, "searchText": "India"})
            if r.status_code != 200:
                break
            data = r.json()
        except (requests.RequestException, ValueError):
            break
        if offset == 0:
            total = data.get("total") or 0
        posts = data.get("jobPostings") or []
        for p in posts:
            path = p.get("externalPath", "")
            if not path:
                continue
            out.append(Job(
                source="Workday", id=f"{tenant}:{path.rsplit('/', 1)[-1]}", title=p.get("title", ""),
                company=name or tenant.title(), location=p.get("locationsText", ""),
                url=f"{host}/en-US/{site}{path}", posted=_wd_posted(p.get("postedOn", "")),
                extra={"detail": ("workday", api + path)},
            ))
        if not posts:
            break
        offset += 20
    return out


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
    elif kind == "smartrecruiters":
        d = get(url, as_json=True) or {}
        secs = ((d.get("jobAd") or {}).get("sections") or {})
        j.description = " ".join(html_to_text((secs.get(k) or {}).get("text", ""))
                                 for k in ("jobDescription", "qualifications", "additionalInformation"))
        j.url = d.get("postingUrl") or j.url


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
    return [Job(
        source="Remotive", id=str(j["id"]), title=j.get("title", ""),
        company=j.get("company_name", ""),
        location="Remote - " + (j.get("candidate_required_location") or ""),
        url=j.get("url", ""), description=html_to_text(j.get("description", "")),
        posted=(j.get("publication_date") or "")[:10],
    ) for j in (data or {}).get("jobs", [])]


def remoteok() -> list[Job]:
    data = get("https://remoteok.com/api", as_json=True) or []
    return [Job(
        source="RemoteOK", id=str(j.get("id")), title=j.get("position", ""),
        company=j.get("company", ""), location="Remote - " + (j.get("location") or "Worldwide"),
        url=j.get("url", ""), description=html_to_text(j.get("description", "")) + " " +
        " ".join(j.get("tags") or []),
        posted=(j.get("date") or "")[:10],
    ) for j in data if isinstance(j, dict) and j.get("position")]


BOARDS = {"greenhouse_companies": greenhouse, "lever_companies": lever, "ashby_companies": ashby,
          "workable_companies": workable, "smartrecruiters_companies": smartrecruiters, "workday_sites": workday}


def fetch_boards(cfg: dict) -> list[Job]:
    """Entries are "slug" or "slug|Display Name" (Workday: "tenant|wdN|site|Display Name")."""
    tasks = []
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
        log(f"  {fn.__name__:<15} {(arg or '')[:40]:<40} {len(res):>4} jobs")
        return res

    with ThreadPoolExecutor(max_workers=12) as ex:
        return [j for batch in ex.map(run, tasks) for j in batch]
