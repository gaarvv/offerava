"""Reading a resume, scoring it against one job, and rewriting it for that job.

    understand(text, pdf)  the resume read into the builder's sections, plus the titles and experience it suggests
                           (the AI reads the PDF itself when one is set up, see provider(); otherwise a rule-based reader)
    score(...)             0-100: how well this resume reads to this one posting, with the parts that make it up
    potential(...)         the most a rewrite can honestly reach: it can't add skills or years the resume doesn't show
    write_pass(...)        one of the four passes that write the tailored resume (draft, recruiter review,
                           keyword and format check, fact check), each fed the rule-based checks of the last
    guard(...)             what the rules enforce after every pass: contact details, employers, dates and education
                           are copied from the original; skills and numbers the original doesn't support are flagged
    quick_tailor(...)      the no-API version: reorders and re-headlines the resume for the job, invents nothing

On Claude, the resume model is ANTHROPIC_RESUME_MODEL (default Claude Sonnet 5.6) and reading an upload uses
ANTHROPIC_MODEL (default Claude Haiku 5.5). On Gemini, both use GEMINI_MODEL, then GEMINI_FALLBACK_MODELS when it's busy.

Both are for accounts with a pass: every call goes through aimeter.call(), which refuses one made for nobody and stops at
the limits. Everyone else's uploads are read by the rules here, which is what the free search and scores run on.
"""
import collections
import functools
import json
import os
import re
import time

from pydantic import BaseModel

import aimeter
import livesearch
from aimeter import AIBusy  # noqa: F401  (the server catches it as resumeai.AIBusy)
from skills import LOW_SIGNAL, extract_skills
from sources import log

READ_MODEL = os.environ.get("ANTHROPIC_MODEL", "claude-haiku-5-5")
WRITE_MODEL = os.environ.get("ANTHROPIC_RESUME_MODEL", "claude-sonnet-5-6")
WRITE_EFFORT = os.environ.get("ANTHROPIC_RESUME_EFFORT", "medium")
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-3.6-flash")
# The newest free-tier model can queue a request for minutes; on a busy answer or a timeout, the next one is tried.
# Each model has its own capacity on the free tier, so a few full-size ones come before the lite one (which only reads).
GEMINI_FALLBACKS = [m.strip() for m in os.environ.get("GEMINI_FALLBACK_MODELS", "gemini-3.5-flash,gemini-3.7-flash,gemini-3.8-flash,gemini-3.5-flash-lite").split(",") if m.strip()]
GEMINI_TIMEOUT = int(os.environ.get("GEMINI_TIMEOUT", "90"))  # seconds per call; Vercel stops a request at 300
PASSES = [("draft", "Draft written for this job"), ("review", "Recruiter review"),
          ("ats", "Keyword and format check"), ("facts", "Fact check and proofread")]
_client = None
_gclient = None


def provider() -> str:
    """Which AI reads and writes resumes: Claude when ANTHROPIC_API_KEY is set, else Gemini when GEMINI_API_KEY is
    (the free tier, for testing the flow), else none (the rule-based reader and quick_tailor). AI_PROVIDER forces one."""
    forced = os.environ.get("AI_PROVIDER", "").strip().lower()
    have = {"anthropic": bool(os.environ.get("ANTHROPIC_API_KEY")), "gemini": bool(os.environ.get("GEMINI_API_KEY"))}
    if forced in have:
        return forced if have[forced] else ""
    return "anthropic" if have["anthropic"] else "gemini" if have["gemini"] else ""


def ai_enabled() -> bool:
    return bool(provider())


def _anthropic():
    global _client
    if _client is None:
        import anthropic
        _client = anthropic.Anthropic(max_retries=2, timeout=240)
    return _client


def _gemini():
    global _gclient
    if _gclient is None:
        from google import genai
        from google.genai import types
        # The SDK's own retries would wait on a busy model; _ask_gemini moves to the next model instead.
        _gclient = genai.Client(api_key=os.environ["GEMINI_API_KEY"], http_options=types.HttpOptions(
            timeout=GEMINI_TIMEOUT * 1000, retry_options=types.HttpRetryOptions(attempts=1)))
    return _gclient


def _inline_refs(schema: dict) -> dict:
    """Pydantic's JSON schema with every "$ref" to "$defs" written out in place, for APIs that want it flat."""
    defs = schema.get("$defs", {})

    def walk(x):
        if isinstance(x, dict):
            if "$ref" in x and x["$ref"].startswith("#/$defs/"):
                return walk(dict(defs[x["$ref"].split("/")[-1]]))
            return {k: walk(v) for k, v in x.items() if k != "$defs"}
        if isinstance(x, list):
            return [walk(v) for v in x]
        return x
    return walk(schema)


PDF_PAGES = 8  # a longer file isn't sent as it is, only its text: every page is billed as text and as a picture


def _prompt_tokens(system: str, blocks: list) -> int:
    return aimeter.tokens(system, *(b for b in blocks if isinstance(b, str))) + sum(
        5000 * PDF_PAGES for b in blocks if isinstance(b, tuple))


def _short_pdf(pdf: bytes) -> bool:
    try:
        import io
        from pypdf import PdfReader
        return len(PdfReader(io.BytesIO(pdf)).pages) <= PDF_PAGES
    except Exception:  # noqa: BLE001 - can't count its pages: the text we did get from it will do
        return False


def _ask(kind: str, system: str, blocks: list, schema: type[BaseModel]) -> BaseModel:
    """One structured call to whichever AI is set up. kind: "read" (cheap, an upload) or "write" (the resume).
    blocks: text, or ("pdf", bytes) for the uploaded file itself; the first block is the part every pass of one
    resume shares, so Claude caches it. Raises RuntimeError with a message fit for the person."""
    if provider() == "gemini":
        return _ask_gemini(system, blocks, schema, write=kind == "write")
    model = READ_MODEL if kind == "read" else WRITE_MODEL
    content = []
    for i, b in enumerate(blocks):
        if isinstance(b, tuple) and b[0] == "pdf":
            import base64
            content.append({"type": "document", "source": {"type": "base64", "media_type": "application/pdf",
                                                           "data": base64.standard_b64encode(b[1]).decode()}})
        else:
            content.append({"type": "text", "text": b})
        if i == 0 and kind == "write":
            content[-1]["cache_control"] = {"type": "ephemeral"}  # the same for every pass of one resume
    client = _anthropic()
    import anthropic
    with aimeter.call(model, _prompt_tokens(system, blocks), 16000, unbilled=(anthropic.APIStatusError,)) as spend:
        r = client.beta.messages.parse(
            model=model, max_tokens=16000, output_config={"effort": "low" if kind == "read" else WRITE_EFFORT},
            system=[{"type": "text", "text": system}], messages=[{"role": "user", "content": content}],
            output_format=schema, **_fallback(model))
        spend.claude(r)
    if r.stop_reason == "refusal" or r.parsed_output is None:
        raise RuntimeError("The AI writer declined this one.")
    if r.stop_reason == "schema_enforcement_failed":  # Sonnet and Opus 5.6: the answer didn't fit the form
        raise RuntimeError("The AI writer’s answer came back garbled. Try again.")
    if r.stop_reason == "max_tokens":
        raise RuntimeError("The AI writer ran out of room. Try again.")
    return r.parsed_output


def _quota_hint(e) -> tuple[float, bool]:
    """From Gemini's 429: how long it asks us to wait, and whether it's the daily allowance (a wait won't help)."""
    wait, daily = 0.0, False
    body = getattr(e, "details", None)
    body = body.get("error", body) if isinstance(body, dict) else {}
    for d in body.get("details") or [] if isinstance(body, dict) else []:
        if not isinstance(d, dict):
            continue
        kind = str(d.get("@type", ""))
        if kind.endswith("RetryInfo"):
            m = re.match(r"([\d.]+)s", str(d.get("retryDelay", "")))
            wait = float(m.group(1)) if m else wait
        elif kind.endswith("QuotaFailure"):
            daily = daily or any("PerDay" in str(v.get("quotaId", "")) for v in d.get("violations") or []
                                 if isinstance(v, dict))
    return wait, daily


def _to_pacific_midnight() -> int:
    """Seconds until Gemini's daily allowances reset (midnight Pacific)."""
    try:
        from datetime import datetime, timedelta
        from zoneinfo import ZoneInfo
        now = datetime.now(ZoneInfo("America/Los_Angeles"))
        return int(((now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0) - now).total_seconds())
    except Exception:  # noqa: BLE001 - no time-zone data here: an hour is a fair guess to retry after
        return 3600


def _ask_gemini(system: str, blocks: list, schema: type[BaseModel], write: bool = False) -> BaseModel:
    """The same call on Gemini (generate_content with a JSON schema). A busy, failed or timed-out answer moves on to
    the next model in GEMINI_FALLBACKS. When every model was busy, one more round after the wait Google asks for
    (at most 20 s), if the request still has time. Raises AIBusy with a message for the person when nothing answered."""
    import httpx
    from google.genai import errors, types
    parts = [types.Part.from_bytes(data=b[1], mime_type="application/pdf") if isinstance(b, tuple) and b[0] == "pdf"
             else types.Part.from_text(text=b) for b in blocks]
    # Low temperature: this is careful rewriting of someone's facts, not creative writing (Gemini's default is 1.0,
    # which rewords names and drifts from the original).
    config = types.GenerateContentConfig(system_instruction=system, response_mime_type="application/json",
                                         response_json_schema=_inline_refs(schema.model_json_schema()),
                                         max_output_tokens=32768, temperature=.3 if write else .1)
    models = list(dict.fromkeys([GEMINI_MODEL, *GEMINI_FALLBACKS]))
    if write:  # a lite model may read an upload, but never writes someone's resume
        models = [m for m in models if "lite" not in m] or models
    t0, hint, out, gone = time.time(), 0.0, set(), set()  # out: today's allowance used; gone: a model Google retired
    r = last = None
    for rnd in range(2):
        for model in models:
            if model in out or model in gone or time.time() - t0 > 150:  # Vercel stops a request at 300 s
                continue
            try:
                with aimeter.call(model, _prompt_tokens(system, blocks), config.max_output_tokens,
                                  unbilled=(errors.APIError,)) as spend:
                    r = _gemini().models.generate_content(model=model, contents=[types.Content(role="user", parts=parts)],
                                                          config=config)
                    spend.gemini(r)
                break
            except (errors.APIError, httpx.TimeoutException, httpx.TransportError) as e:
                code = getattr(e, "code", 0)
                if isinstance(e, errors.APIError) and code not in (404, 429, 500, 503, 504):
                    raise
                last = e
                if code == 404:
                    gone.add(model)
                elif code == 429:
                    wait, daily = _quota_hint(e)
                    hint = max(hint, wait)
                    if daily:
                        out.add(model)
                log(f"gemini {model} failed ({code or type(e).__name__}){' for today' if model in out else ''}")
        if r is not None:
            break
        wait = min(max(hint, 4.0), 20.0)
        if rnd or not [m for m in models if m not in out and m not in gone] or time.time() - t0 + wait > 60:
            break
        log(f"gemini: every model busy, one more round in {wait:.0f}s")
        time.sleep(wait)
    if r is None:
        if out and all(m in out or m in gone for m in models):
            raise AIBusy("The AI writer has reached today’s limit. It’s back after midnight Pacific time.",
                         retry_in=_to_pacific_midnight(), daily=True) from last
        raise AIBusy("The AI writer is busy right now. Try again in a minute.", retry_in=max(30, int(hint))) from last
    text = r.text or ""
    if not text.strip():
        reason = getattr((r.candidates or [None])[0], "finish_reason", "")
        raise RuntimeError("The AI writer ran out of room. Try again." if str(reason).endswith("MAX_TOKENS")
                           else "The AI writer declined this one.")
    return schema.model_validate_json(text)


# ----------------------------------------------------------------------------- the resume's shape
class Basics(BaseModel):
    name: str
    role: str
    email: str
    phone: str
    location: str
    links: str


class Experience(BaseModel):
    company: str
    role: str
    start: str
    end: str
    location: str
    bullets: list[str]


class Project(BaseModel):
    name: str
    stack: str
    link: str
    bullets: list[str]


class Education(BaseModel):
    school: str
    degree: str
    start: str
    end: str
    score: str


class SkillGroup(BaseModel):
    group: str
    items: list[str]


class Extra(BaseModel):
    title: str
    items: list[str]


class ResumeDoc(BaseModel):
    basics: Basics
    summary: str
    experience: list[Experience]
    projects: list[Project]
    education: list[Education]
    skills: list[SkillGroup]
    extras: list[Extra]


class Understood(BaseModel):
    resume: ResumeDoc
    suggested_titles: list[str]
    years_experience: float
    experience_note: str
    cities: list[str]


class Pass(BaseModel):
    resume: ResumeDoc
    changes: list[str]
    to_fill_in: list[str]


class FinalPass(BaseModel):
    resume: ResumeDoc
    changes: list[str]
    to_fill_in: list[str]
    referral_message: str
    cold_email_subject: str
    cold_email: str


_MARK = re.compile(r"^\s*(?:[•\-–]|\*(?!\*))\s*")  # a bullet mark, but not the start of **bold**


def _lines(x) -> list[str]:
    if isinstance(x, list):
        return [str(s).strip() for s in x if str(s).strip()]
    return [l for l in (_MARK.sub("", s).strip() for s in str(x or "").splitlines()) if l]


def to_builder(doc: dict) -> dict:
    """ResumeDoc (lists) -> the builder's JSON (one string per bullet block, comma-separated skills)."""
    b = doc.get("basics") or {}
    return {
        "basics": {k: str(b.get(k) or "") for k in ("name", "role", "email", "phone", "location", "links")},
        "summary": str(doc.get("summary") or ""),
        "experience": [{**{k: str(e.get(k) or "") for k in ("company", "role", "start", "end", "location")},
                        "bullets": "\n".join(_lines(e.get("bullets")))} for e in doc.get("experience") or []],
        "projects": [{**{k: str(p.get(k) or "") for k in ("name", "stack", "link")},
                      "bullets": "\n".join(_lines(p.get("bullets")))} for p in doc.get("projects") or []],
        "education": [{k: str(e.get(k) or "") for k in ("school", "degree", "start", "end", "score")}
                      for e in doc.get("education") or []],
        "skills": [{"group": str(s.get("group") or "Skills"),
                    "items": ", ".join(s["items"]) if isinstance(s.get("items"), list) else str(s.get("items") or "")}
                   for s in doc.get("skills") or []],
        "extras": [{"title": str(x.get("title") or ""), "items": "\n".join(_lines(x.get("items")))}
                   for x in doc.get("extras") or []],
    }


def from_builder(r: dict) -> dict:
    """The builder's JSON -> ResumeDoc-shaped dict (lists), for prompts and checks."""
    split = lambda s: [x.strip() for x in re.split(r",(?![^()]*\))", s or "") if x.strip()]
    b = r.get("basics") or {}
    return {
        "basics": {k: str(b.get(k) or "") for k in ("name", "role", "email", "phone", "location", "links")},
        "summary": str(r.get("summary") or ""),
        "experience": [{**{k: str(e.get(k) or "") for k in ("company", "role", "start", "end", "location")},
                        "bullets": _lines(e.get("bullets"))} for e in r.get("experience") or [] if (e.get("company") or e.get("role"))],
        "projects": [{**{k: str(p.get(k) or "") for k in ("name", "stack", "link")}, "bullets": _lines(p.get("bullets"))}
                     for p in r.get("projects") or [] if p.get("name")],
        "education": [{k: str(e.get(k) or "") for k in ("school", "degree", "start", "end", "score")}
                      for e in r.get("education") or [] if (e.get("school") or e.get("degree"))],
        "skills": [{"group": str(s.get("group") or "Skills"), "items": split(s.get("items") if isinstance(s.get("items"), str) else ", ".join(s.get("items") or []))}
                   for s in r.get("skills") or [] if s.get("items")],
        "extras": [{"title": str(x.get("title") or ""), "items": _lines(x.get("items"))}
                   for x in r.get("extras") or [] if x.get("title") and x.get("items")],
    }


def _item(b: str) -> str:
    """A bullet as text; a **bold** line among the bullets is a sub-heading (a project inside a job), not a bullet."""
    return b.replace("**", "") if b.startswith("**") else f"• {b.replace('**', '')}"


def to_text(doc: dict) -> str:
    """A ResumeDoc as the plain text an applicant tracking system would read from the PDF."""
    b, out = doc.get("basics") or {}, []
    out += [b.get("name", ""), b.get("role", ""), " | ".join(x for x in (b.get("phone"), b.get("email"), b.get("links"), b.get("location")) if x)]
    if doc.get("summary"):
        out += ["Summary", doc["summary"]]
    if doc.get("education"):
        out.append("Education")
        out += [f"{e['school']} {e['start']} – {e['end']}\n{e['degree']} {e['score']}" for e in doc["education"]]
    if doc.get("experience"):
        out.append("Experience")
        for e in doc["experience"]:
            out += [f"{e['role']} {e['start']} – {e['end']}", f"{e['company']} {e['location']}", *map(_item, _lines(e["bullets"]))]
    if doc.get("projects"):
        out.append("Projects")
        for p in doc["projects"]:
            out += [f"{p['name']} | {p['stack']} {p['link']}", *map(_item, _lines(p["bullets"]))]
    if doc.get("skills"):
        out.append("Technical Skills")
        out += [f"{s['group']}: {', '.join(s['items'])}" for s in doc["skills"]]
    for x in doc.get("extras") or []:
        out += [x["title"], *[f"• {i}" for i in _lines(x["items"])]]
    return "\n".join(s for s in out if s and s.strip())


# ----------------------------------------------------------------------------- what a resume honestly implies
# A skill the resume doesn't name but plainly shows: React work means JavaScript, PostgreSQL means SQL. A rewrite may
# name these; it may not name anything else that's missing.
IMPLIES = {
    "JavaScript": ("React", "Node.js", "Next.js", "TypeScript", "Angular", "Vue", "Express.js", "Redux", "React Native", "NestJS"),
    "HTML": ("React", "Angular", "Vue", "Next.js"),
    "CSS": ("React", "Angular", "Vue", "Next.js", "Tailwind CSS"),
    "SQL": ("PostgreSQL", "MySQL", "Snowflake", "dbt"),
    "Node.js": ("Express.js", "NestJS"),
    "React": ("Next.js", "Redux", "React Native"),
    "Python": ("Django", "Flask", "FastAPI", "Pandas", "NumPy", "PySpark", "Airflow"),
    "Java": ("Spring Boot",),
    "TypeScript": ("NestJS", "Angular"),
    "REST APIs": ("Express.js", "FastAPI", "Django", "Flask", "Spring Boot", "NestJS"),
    "OOP": ("Java", "C++", "C#"),
}
IMPLIED_BY_TEXT = {  # skill -> words in the resume that show it
    "AWS": r"\b(ec2|s3|lambda|cloudfront|dynamodb|elastic beanstalk|rds|sqs|sns|cloudwatch)\b",
    "GCP": r"\b(bigquery|cloud run|app engine|gke)\b",
    "Kubernetes": r"\b(helm|kubectl|eks|aks)\b",
    "Linux": r"\b(ubuntu|debian|centos|bash|shell scripting)\b",
    "Testing": r"\b(jest|pytest|mocha|junit|vitest|unittest)\b",
    "Machine Learning": r"\b(scikit[\s-]?learn|sklearn|xgboost|random forest|logistic regression|classification model)\b",
    "Deep Learning": r"\b(keras|cnn|lstm|transformers?)\b",
    "Data Visualization": r"\b(matplotlib|seaborn|plotly|power\s?bi|tableau)\b",
    "Power BI": r"\bdax\b",
    "DSA": r"\b(leetcode|codeforces|codechef|competitive programming|hackerrank)\b",
    "Git": r"\b(github|gitlab|bitbucket)\b",
}


def implied(text: str, have: set[str]) -> set[str]:
    return set(_implied(text or "", frozenset(have)))


@functools.lru_cache(maxsize=64)  # the same resume is asked about for every job in a search: read it once
def _implied(text: str, have: frozenset) -> frozenset:
    out = {k for k, srcs in IMPLIES.items() if have & set(srcs)}
    low = text.lower()
    out |= {k for k, rx in IMPLIED_BY_TEXT.items() if re.search(rx, low)}
    return frozenset(out - have)


# ----------------------------------------------------------------------------- the score
VERB = re.compile(r"^(built|led|designed|developed|implemented|created|launched|improved|reduced|increased|optimi[sz]ed|"
                  r"automated|engineered|architected|delivered|shipped|migrated|owned|drove|scaled|integrated|refactored|"
                  r"deployed|managed|mentored|analy[sz]ed|researched|streamlined|wrote|trained|tested|added|ran|set up|"
                  r"grew|halved|doubled|cut|won|restructured|collaborated|coordinated|conducted|organi[sz]ed|prepared|"
                  r"handled|maintained|resolved|supported|achieved|enabled|modelled|modeled|visuali[sz]ed|cleaned|"
                  r"configured|containeri[sz]ed|documented|evaluated|fine-tuned|made|presented|published|taught)\b", re.I)
_BULLET = re.compile(r"^\s*(?:[-•●▪◦‣*·]|\d+[.)])\s+")
_SECTIONS = (r"\beducation\b|\bacademic", r"\bexperience\b|\binternships?\b|\bemployment\b|\bprojects?\b",
             r"\bskills\b|\btechnologies\b|\btech stack\b")


def _bullets(text: str) -> list[str]:
    raw = [l for l in (text or "").splitlines() if l.strip()]
    marked = [_BULLET.sub("", l).strip() for l in raw if _BULLET.match(l)]
    return marked or [l.strip() for l in raw if len(l.strip()) > 45]


@functools.lru_cache(maxsize=64)
def _resume_tokens(text: str) -> tuple[frozenset, frozenset]:
    """(title words anywhere on the resume, title words in its first lines), for the title part of the score."""
    return (frozenset(livesearch._tokens(re.sub(r"\s+", " ", text or ""))),
            frozenset(livesearch._tokens(" ".join((text or "").splitlines()[:6]))))


@functools.lru_cache(maxsize=64)
def basics_checks(text: str) -> tuple[tuple[str, bool, bool], ...]:
    """(check, passed, a rewrite can fix it) for the resume basics an ATS and a recruiter look for."""
    low = (text or "").lower()
    bl = _bullets(text)
    words = len((text or "").split())
    nums = sum(bool(re.search(r"\d", b)) for b in bl)
    verbs = sum(bool(VERB.search(b)) for b in bl)
    return (
        ("Email and phone at the top", bool(re.search(r"[\w.+-]+@[\w-]+\.[\w.]+", text or "")) and
         bool(re.search(r"(?:\+?\d[\d\s().-]{8,}\d)", text or "")), False),
        ("Education, experience or projects, and skills sections", all(re.search(rx, low) for rx in _SECTIONS), True),
        (f"Points start with an action verb ({verbs} of {len(bl)})", bool(bl) and verbs / len(bl) >= .6, True),
        (f"Numbers in a third of your points ({nums} of {len(bl)})", bool(bl) and nums / len(bl) >= .33, False),
        (f"About one page of text ({words} words)", 250 <= words <= 800, words >= 200),
    )


def score(text: str, skills: set[str], yoe: float, job, fit_title: bool = True) -> dict:
    """How well this resume reads to this job, 0-100:
        keywords 55   the posting's skills that are on the resume (generic ones like Git count less)
        title    15   the job's title words appear on the resume, best of all near the top
        experience 20 the years the posting asks for, against the person's own
        basics   10   contact details, sections, action verbs, numbers, length
    """
    job_sk = set(job.extra.get("skills") or [])
    w = lambda k: 0.4 if k in LOW_SIGNAL else 1.0
    have = job_sk & skills
    jw, hw = sum(w(k) for k in job_sk), sum(w(k) for k in have)
    # Most of it is coverage (every keyword the filter looks for that's missing costs); a little is depth, so a
    # posting that lists 15 skills doesn't make a strong resume look weak.
    kw = 55 * (0.7 * hw / jw + 0.3 * min(1.0, hw / 5)) if jw else 30.0

    core = livesearch._tokens(job.title) - {"ENG", "software"}
    rtok, top = _resume_tokens(text or "")
    if core:
        title_pts = 15 * sum(1.0 if t in top else 0.6 if t in rtok else 0 for t in core) / len(core)
    else:
        title_pts = 15.0

    y = job.extra.get("min_years")
    exp_pts = 15.0 if y is None else 20.0 if y <= yoe else 10.0 if y - yoe <= 1 else 5.0 if y - yoe <= 2 else 0.0

    checks = basics_checks(text)
    basic_pts = 10 * sum(ok for _, ok, _ in checks) / len(checks)
    total = kw + title_pts + exp_pts + basic_pts
    missing = sorted(job_sk - skills, key=lambda k: (k in LOW_SIGNAL, k))
    return {"score": max(0, min(100, round(total))),
            "parts": {"keywords": round(kw), "title": round(title_pts), "experience": round(exp_pts), "basics": round(basic_pts)},
            "matched": sorted(have, key=lambda k: (k in LOW_SIGNAL, k)), "missing": missing,
            "checks": [{"text": t, "ok": ok} for t, ok, _ in checks]}


def potential(text: str, skills: set[str], yoe: float, job, now: dict | None = None) -> dict:
    """The best score a rewrite can honestly reach for this job: it names the job's skills the resume already shows
    or plainly implies, puts the job title in the headline, and fixes the basics a rewrite can fix. Missing skills,
    missing numbers and missing years stay missing."""
    now = now or score(text, skills, yoe, job)
    can_add = sorted(implied(text, skills) & set(job.extra.get("skills") or []))
    better = score(text, skills | set(can_add), yoe, job)
    parts = dict(better["parts"])
    parts["title"] = 15
    fixable = sum(1 for _, ok, fix in basics_checks(text) if ok or fix)
    parts["basics"] = round(10 * fixable / len(basics_checks(text)))
    total = max(now["score"], min(100, sum(parts.values())))
    return {"score": total, "parts": parts, "can_add": can_add}


# ----------------------------------------------------------------------------- reading a resume without the API
_HEAD = {
    "summary": r"summary|professional summary|objective|career objective|profile|about me|about",
    "education": r"education|academics?|academic (?:details|background|qualifications?)|qualifications?",
    "experience": r"(?:work |professional |industry )?experience|work history|employment(?: history)?|internships?|"
                  r"internship experience",
    "projects": r"(?:academic |personal |key |major |selected )?projects?",
    "skills": r"(?:technical |key |core )?skills(?: (?:&|and) (?:tools|interests))?|technologies|tech(?:nical)? stack|tools",
    "extra": r"certifications?|courses|achievements?|awards?(?: (?:&|and) achievements)?|honou?rs|"
             r"positions? of responsibility|leadership|extra[\s-]?curricular(?: activities)?|activities|volunteering|"
             r"publications?|languages|interests|hobbies|co[\s-]?curricular(?: activities)?",
}
_HEAD_RX = {k: re.compile(rf"^\s*(?:{v})\s*:?\s*$", re.I) for k, v in _HEAD.items()}
_MONTH = r"(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?"
_DATE = rf"(?:{_MONTH}\s*'?\d{{2,4}}|\d{{1,2}}/\d{{2,4}}|\d{{4}})"
DATE_RANGE = re.compile(rf"({_DATE})\s*(?:-|–|—|to|till)\s*({_DATE}|present|current|now|ongoing|today)", re.I)
_ROLE_WORDS = re.compile(r"\b(intern|engineer|developer|analyst|scientist|designer|consultant|manager|lead|associate|"
                         r"trainee|assistant|executive|specialist|architect|administrator|tester|researcher|"
                         r"fellow|programmer|officer|coordinator|member)\b", re.I)
_DEGREE = re.compile(r"\b([bm]\.\s?[sa]\.|[bm]s(?=\s+in\b)|b\.?\s?tech|b\.?\s?e\.?|m\.?\s?tech|m\.?\s?e\.?|bca|mca|b\.?\s?sc|m\.?\s?sc|bachelor|master|"
                     r"ph\.?\s?d|diploma|mba|bba|b\.?\s?com|class (?:x|xii|10|12)|(?:10|12)th|hsc|ssc|cbse|icse|"
                     r"higher secondary|senior secondary)\b", re.I)
_SCHOOL = re.compile(r"\b(university|college|institute|school|iit|nit|iiit|bits|vidyalaya|academy|polytechnic)\b", re.I)
_SCORE = re.compile(r"\b(?:cgpa|gpa|sgpa|cpi|percentage)\b\s*:?\s*[\d.]+(?:\s*/\s*\d+(?:\.\d+)?)?|\b\d{2}(?:\.\d+)?\s*%", re.I)
EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
PHONE = re.compile(r"(?:\+\d{1,3}[\s.-]?)?(?:\(?\d{2,5}\)?[\s.-]?)?\d{3,5}[\s.-]?\d{4,5}")
# A link, read whole (a repository's path too): any address written with its scheme or "www.", a profile on the sites
# resumes link to, or a site on a host people deploy to. A bare "name.io" alone isn't one ("Socket.io" is a library);
# in the header, _SITE below finds a personal site.
_PATH = r"[^\s|,;()<>\"'·•]"
LINK = re.compile(rf"(?:https?://|www\.){_PATH}+|"
                  rf"(?:linkedin\.com/in/|(?:github|gitlab|bitbucket)\.(?:com|org)/|leetcode\.com/(?:u/)?|"
                  rf"codeforces\.com/profile/|codechef\.com/users/|kaggle\.com/|hackerrank\.com/(?:profile/)?|behance\.net/|"
                  rf"dribbble\.com/|medium\.com/@?|huggingface\.co/){_PATH}+|"
                  rf"[\w-]+(?:\.[\w-]+)*\.(?:vercel\.app|netlify\.app|github\.io|pages\.dev|web\.app|onrender\.com|"
                  rf"herokuapp\.com|streamlit\.app|framer\.website|notion\.site)(?:/{_PATH}*)?", re.I)
_SITE = re.compile(rf"\b[\w-]+(?:\.[\w-]+)*\.(?:com|dev|me|io|ai|co|in|xyz|tech|app|design|site|page|net|org|us|info|"
                   rf"blog|codes|studio|online|space)\b(?:/{_PATH}*)?", re.I)


def _links_in(s: str, site: bool = False) -> list[str]:
    """The links in s, whole and as shown (no scheme or "www."), in order. site: a bare domain counts too (header
    lines), unless it's a technology's name."""
    s = EMAIL.sub(" ", s or "")
    out = [m.group(0).rstrip(".,;:)]}'\"") for m in LINK.finditer(s)]
    if site:
        taken = " ".join(show_link(u).lower() for u in out)
        out += [m.group(0).rstrip(".,;:") for m in _SITE.finditer(s)
                if show_link(m.group(0)).lower() not in taken and not extract_skills(m.group(0))]
    return list(dict.fromkeys(show_link(u) for u in out if "." in u))


_LEADS = (r"with|of|across|over|and|by|to|for|in|on|than|under|from|about|nearly|around|serving|supporting|"
          r"handling|processing|reducing|cutting|saving|managing|building|adding|solving|solved|built|developed|"
          r"designed|created|wrote|added|reduced|cut|saved|managed|processed|served|handled|measured|improved|"
          r"increased|achieved|trained|led|mentored|delivered|launched|shipped|top|ranked|scored")


# First halves of compound words resumes use ("company-wide", "end-to-end"): a line-end hyphen after one is real.
_HYPHEN_HEADS = {"company", "cross", "full", "real", "end", "high", "low", "multi", "self", "well", "long", "short",
                 "user", "client", "server", "open", "data", "role", "page", "file", "time", "event", "test", "front",
                 "back", "state", "rule", "team", "world", "large", "small", "zero", "near", "fault", "first", "third"}


def clean_pdf_text(text: str) -> str:
    """Undo what PDF text extraction does to resumes: words split by kerning ("F ull-Stack"), bullets glued to
    their first word, numbers glued to the words around them ("with3 levels", "30+responsive"), lines broken
    mid-sentence and words hyphenated across lines. Every character of the original is kept."""
    t = (text or "").replace("\r", "").replace("­", "")
    t = re.sub(r"\b([B-HJ-Z]) ([a-z]{2,})\b", r"\1\2", t)                       # "F ull" -> "Full" (not "I am", "A team")
    t = re.sub(r"([•●▪◦‣])(?=\S)", r"\1 ", t)                               # "•Built" -> "• Built"
    t = re.sub(rf"\b({_LEADS})(\d)", r"\1 \2", t, flags=re.I)                     # "with3" -> "with 3"
    t = re.sub(r"(\d(?:[+×%]|x(?=[a-z]{3})))([a-z]{3,})", r"\1 \2", t)            # "30+responsive" -> "30+ responsive"
    t = re.sub(r"\b([a-z]{3,}[a-z)])\.(\d)", r"\1. \2", t)                        # "applications.250+" -> "applications. 250+"
    words = collections.Counter(re.findall(r"[a-z]{3,}", t.lower()))
    lines, out = t.split("\n"), []
    for l in lines:
        s = l.strip()
        if not s:
            out.append("")
            continue
        prev = out[-1] if out else ""
        bullet_line = bool(re.match(r"^[•●▪◦‣\-*–]\s", s))
        if prev and prev.endswith("-") and not prev.endswith(" -") and re.match(r"[a-z]", s):
            # A line-end hyphen is either the typesetter's ("compo-" + "nents") or the word's own ("company-" +
            # "listing"). It's the word's own when the part before it is a word the resume uses elsewhere.
            head = re.search(r"([A-Za-z]+)-$", prev)
            w = head.group(1).lower() if head else ""
            real = bool(w) and (words[w] >= 2 or w in _HYPHEN_HEADS)
            out[-1] = (prev + s) if real else (prev[:-1] + s)
        elif (prev and not bullet_line and not _section_of(s) and not prev.rstrip().endswith((".", ":")) and len(prev) > 40
              and (re.match(r"[a-z(]", s) or (re.match(r"\d", s) and re.search(r"[a-z]$", prev) and len(s) < 40
                                                and s.endswith(".")))):
            out[-1] = prev + " " + s                    # a sentence that wrapped ("…cutting review by" + "40%.")
        else:
            out.append(s)
    return "\n".join(out).strip()


# ----------------------------------------------------------------------------- reading the file itself
# What a resume shows where its link is a click away: a word, not the address.
_LABEL = re.compile(r"^\W*(?:linked\s?in|git\s?hub|git\s?lab|portfolio|website|web\s?site|site|blog|live(?: demo| site)?|"
                    r"demo|code|source(?: code)?|repo(?:sitory)?|link|here|view|app|leet\s?code|kaggle|medium|behance|"
                    r"dribbble|twitter|x|resume|cv|profile|home\s?page|personal site|github repo)\W*$", re.I)


def show_link(url: str) -> str:
    """An address as a resume shows it: no scheme, no "www.", no slash at the end."""
    return re.sub(r"^(?:https?://)?(?:www\.)?", "", (url or "").strip(), flags=re.I).rstrip("/")


def _web_url(url: str) -> str:
    """A link annotation's target if it's a web page (not mailto:, tel: or a place in the document), else ""."""
    u = (url or "").strip()
    if re.match(r"https?://\S+\.\S+", u, re.I):
        return u
    if re.match(r"(?:www\.)?[\w-]+(?:\.[\w-]+)+(?:/\S*)?$", u, re.I) and not EMAIL.fullmatch(u):
        return "https://" + u
    return ""


def _place_links(text: str, found: list[tuple[str, str, bool]]) -> str:
    """Write each link's address into the text where the resume shows it. found: (the text the link sits on, the
    address, whether it's in the header), in reading order. A label ("LinkedIn", "GitHub", "Live") is replaced by the
    address; a heading it sits on (a project's name) gets the address after it; a link with no text of its own (an
    icon) in the header joins the contact line. A word linked inside a sentence is left alone."""
    lines = text.split("\n")
    phone = lambda l: any(len(re.sub(r"\D", "", m.group(0))) >= 10 for m in PHONE.finditer(l))
    contact = next((i for i, l in enumerate(lines[:10]) if EMAIL.search(l) or phone(l)), None)
    at = 0
    for anchor, url, head in found:
        a = re.sub(r"^[\s|·•,;:–-]+|[\s|·•,;:–-]+$", "", anchor)  # the separators either side aren't the link's
        if a and show_link(a).lower() == show_link(url).lower():
            continue  # the address is written out already
        placed = False
        if a:
            for i in [*range(at, len(lines)), *range(0, at)]:  # reading order, then anywhere (two columns)
                j = lines[i].find(a)
                if j < 0:
                    continue
                l = lines[i]
                if _LABEL.match(a) or ("." in a and " " not in a):
                    lines[i] = l[:j] + url + l[j + len(a):]
                elif len(l) < 110 and not _MARK.match(l) and not l.rstrip().endswith("."):
                    lines[i] = l.rstrip() + " | " + url
                else:
                    break
                at, placed = i, True
                break
        if not placed and head and contact is not None and show_link(url).lower() not in lines[contact].lower():
            lines[contact] = lines[contact].rstrip() + " | " + url
    return "\n".join(lines)


def _respace_name(text: str, page) -> str:
    """A name set in spaced capitals or small caps comes out of plain extraction split in odd places ("AARAV SHRI
    VASTAVA", "GAR V SHRIV ASTA V A"). The page's layout keeps each letter where it's drawn, and there the gap between
    two words is wider than the gap between two letters, so the name is split again at the wide gaps."""
    lines = text.split("\n")
    for idx in [i for i, l in enumerate(lines[:6]) if l.strip()][:3]:
        plain = lines[idx].strip()
        letters = re.sub(r"[^A-Za-z]", "", plain)
        if not 3 <= len(letters) <= 40 or not re.fullmatch(r"[A-Za-z .'-]+", plain):
            continue
        try:
            layout = page.extract_text(extraction_mode="layout")
        except Exception:
            return text
        for row in layout.splitlines()[:14]:
            if re.sub(r"[^A-Za-z]", "", row) != letters:
                continue
            row = row.strip()
            gaps = sorted(len(g) for g in re.findall(r" +", row))
            spaced = len(gaps) >= .5 * (len(letters) - 1)   # most letters stand apart: letter-spaced type
            if spaced:
                cut = max(gaps[len(gaps) // 2] * 1.5, gaps[len(gaps) // 2] + 1)
                words = [re.sub(r" +", "", w) for w in re.split(rf" {{{int(cut) + 1},}}", row)]
            else:
                words = row.split()
            words = [w for w in words if w]
            odd = spaced or any(len(t) <= 2 for t in plain.split())
            if odd and len(words) >= 2 and words != plain.split():
                lines[idx] = lines[idx].replace(plain, " ".join(words))
                return "\n".join(lines)
            return text
    return text


def pdf_text(data: bytes) -> str:
    """The text of a PDF resume: what pypdf extracts, repaired by clean_pdf_text, with each link's real address
    (from the PDF's link annotations) written in where the page shows only a label, and a name set in spaced capitals
    put back together."""
    import io
    from pypdf import PdfReader
    reader = PdfReader(io.BytesIO(data))
    texts, found = [], []
    for n, page in enumerate(reader.pages):
        pieces = []

        def seen(t, cm, tm, font, size, pieces=pieces):
            if t and t.strip():
                pieces.append((tm[4] * cm[0] + tm[5] * cm[2] + cm[4], tm[4] * cm[1] + tm[5] * cm[3] + cm[5], t))
        texts.append(page.extract_text(visitor_text=seen) or "")
        try:
            found += _page_links(page, pieces, first=n == 0)
        except Exception as e:  # a malformed annotation never costs the resume its text
            log(f"pdf links: {e!r}")
    text = "\n".join(texts)
    if reader.pages:
        text = _respace_name(text, reader.pages[0])
    return _place_links(clean_pdf_text(text), found)


def _page_links(page, pieces, first: bool) -> list[tuple[str, str, bool]]:
    """A page's web links in reading order: (the text drawn inside the link's box, its address, in the header)."""
    out = []
    heads = [y for _, y, t in pieces if _headings(t)]
    top = max(heads) if heads else float(page.mediabox.top) * .75   # the header ends at the first section's heading
    for ref in page.get("/Annots") or []:
        a = ref.get_object()
        if a.get("/Subtype") != "/Link":
            continue
        url = _web_url(str((a.get("/A") or {}).get("/URI") or ""))
        if not url:
            continue
        r = [float(v) for v in a["/Rect"]]
        (x0, x1), (y0, y1) = sorted(r[0::2]), sorted(r[1::2])
        inside = "".join(t for x, y, t in pieces if x0 - 2 <= x <= x1 + 2 and y0 - 3 <= y <= y1 + 3)
        out.append((-y1, x0, inside, url, first and y0 > top - 2))
    out.sort(key=lambda r: (r[0], r[1]))
    return [(t, u, h) for _, _, t, u, h in out]


def docx_text(data: bytes) -> str:
    """The text of a Word resume in reading order (the header, then the body with its tables where they stand), with
    each hyperlink's address written in where the document shows only a label."""
    import io
    from docx import Document
    doc = Document(io.BytesIO(data))
    lines, found = [], []

    def blocks(container):
        for b in container.iter_inner_content():
            if hasattr(b, "rows"):
                for row in b.rows:
                    done = set()
                    for cell in row.cells:
                        if id(cell._tc) not in done:  # a merged cell is listed once per column it spans
                            done.add(id(cell._tc))
                            yield from blocks(cell)
            else:
                yield b
    sources = [s.header for s in doc.sections[:1] if not s.header.is_linked_to_previous] + [doc]
    for src in sources:
        for p in blocks(src):
            lines.append(p.text)
            for h in p.hyperlinks:
                url = _web_url(h.url or "")
                if url:
                    found.append((h.text, url, len(lines) <= 8))
    return _place_links("\n".join(lines), found)


def _norm_lines(text: str) -> list[str]:
    out = []
    for l in (text or "").replace("\r", "").splitlines():
        l = re.sub(r"[●▪•◦‣⁃➢·]", "•", l).rstrip()
        if l.strip():
            out.append(l)
    return out


def _section_of(line: str) -> str | None:
    s = line.strip()
    if len(s) > 48:
        return None
    for k, rx in _HEAD_RX.items():
        if rx.match(s):
            return k
    return None


_JOIN = re.compile(r"\s*(?:&|\band\b|,|/|\|)\s*", re.I)


def _headings(line: str) -> list[tuple[str, str]]:
    """The sections a heading line names, as (key, title), so a combined heading counts too:
    "EDUCATION & ACHIEVEMENTS" -> [("education", "Education"), ("extra", "Achievements")]. Empty if not a heading."""
    s = line.strip().rstrip(":").strip()
    if len(s) > 48:
        return []
    if k := _section_of(s):
        return [(k, s.title())]
    parts = [p for p in _JOIN.split(s) if p]
    keys = [_section_of(p) for p in parts]
    return [(k, p.title()) for k, p in zip(keys, parts)] if len(parts) > 1 and all(keys) else []


def _edu_line(l: str) -> bool:
    """A line that reads as education: a school, a degree or a grade ("Chandigarh University 2022 - 2026")."""
    return bool(_SCHOOL.search(l) or _DEGREE.search(l) or _SCORE.search(l))


def _months(a: str, b: str) -> int | None:
    def parse(s):
        s = s.strip().lower()
        if s in ("present", "current", "now", "ongoing", "today"):
            import time as _t
            g = _t.gmtime()
            return g.tm_year * 12 + g.tm_mon
        m = re.match(rf"({_MONTH})\s*'?(\d{{2,4}})", s)
        if m:
            mon = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].index(m.group(1)[:3]) + 1
            y = int(m.group(2))
            return (y + 2000 if y < 100 else y) * 12 + mon
        m = re.match(r"(\d{1,2})/(\d{2,4})", s)
        if m:
            y = int(m.group(2))
            return (y + 2000 if y < 100 else y) * 12 + int(m.group(1))
        m = re.match(r"(\d{4})", s)
        return int(m.group(1)) * 12 + 6 if m else None
    x, y = parse(a), parse(b)
    return (x, y + 1) if x and y and y >= x else None  # inclusive: July to October is four months


import region  # noqa: E402

_STATE_CODE_PLACE = re.compile(r"\b([A-Z][A-Za-z.'-]*(?:\s+[A-Z][A-Za-z.'-]*){0,3}),\s*(" + "|".join(region.STATES) + r")\b")
_STATE_NAME_PLACE = re.compile(r"\b([A-Z][A-Za-z.'-]*(?:\s+[A-Z][A-Za-z.'-]*){0,3}),\s*("
                               + "|".join(sorted(region.STATES.values(), key=len, reverse=True)) + r")\b")


def _place_of(text: str) -> str:
    """The place a resume line names, exactly as written: "Ann Arbor, MI", "Austin, Texas", "Palo Alto". Never the
    metro it belongs to (livesearch.city_of turns Ann Arbor into "Detroit", which is right for job search and wrong on
    someone's resume)."""
    for rx in (_STATE_CODE_PLACE, _STATE_NAME_PLACE):
        if m := rx.search(text or ""):
            city = m.group(1)
            for mrx in region._METRO_RX.values():  # "Ramp New York, NY": the city starts at the known city's name
                if k := mrx.search(city.lower()):
                    city = city[k.start():]
                    break
            return f"{city}, {m.group(2)}"
    low = (text or "").lower()
    for rx in region._METRO_RX.values():  # a known city with no state after it: its own words, as written
        if m := rx.search(low):
            return text[m.start():m.end()]
    return "Remote" if re.search(r"\bremote\b", text or "", re.I) else ""


def _split_commas(s: str) -> list[str]:
    """Split at commas, but not inside brackets ("for 9,000 small businesses)") or within a number ("9,000")."""
    out, depth, cur = [], 0, ""
    for i, ch in enumerate(s):
        depth += (ch in "([") - (ch in ")]")
        if ch == "," and depth <= 0 and not (i and s[i - 1].isdigit() and s[i + 1: i + 4].isdigit()):
            out.append(cur)
            cur = ""
        else:
            cur += ch
    return [p.strip() for p in out + [cur] if p.strip()]


def rule_read(text: str) -> dict:
    """A best-effort read of a resume's text into the builder's sections. Claude does this far better; this is
    what runs without an API key, so nothing is lost when the resume is rewritten from it."""
    lines = _norm_lines(text)
    sec, buckets = "head", {"head": [], "summary": [], "education": [], "experience": [], "projects": [], "skills": [], "extra": []}
    extra_titles: list[tuple[str, list[str]]] = []
    other = None  # under "Education & Achievements": where its lines that aren't education go
    for l in lines:
        hs = _headings(l)
        if hs:
            sec, other = hs[0][0], None
            mixed = [(k, t) for k, t in hs if k != "education"]
            if mixed and len(mixed) < len(hs):
                sec, other = "education", mixed[0][0]
                if other == "extra":
                    extra_titles.append((mixed[0][1], []))
            elif sec == "extra":
                extra_titles.append((l.strip().rstrip(":").title(), []))
            continue
        if other and not _edu_line(l):
            (extra_titles[-1][1] if other == "extra" else buckets[other]).append(l)
            continue
        (extra_titles[-1][1] if sec == "extra" and extra_titles else buckets[sec]).append(l)
    # A heading this reader doesn't know leaves its lines in the section above it. A school or a degree is never a
    # skill, so lines like "Chandigarh University 2022 - 2026" go back to education.
    stray = [l for l in buckets["skills"] if ":" not in l and "," not in l and _edu_line(l)]
    if stray:
        buckets["education"] += stray
        buckets["skills"] = [l for l in buckets["skills"] if l not in stray]

    whole = "\n".join(lines)
    head = buckets["head"]
    email = (EMAIL.search(whole) or [""])[0] if EMAIL.search(whole) else ""
    phone_m = next((m.group(0).strip() for m in PHONE.finditer("\n".join(head) or whole) if len(re.sub(r"\D", "", m.group(0))) >= 10), "")
    # The person's links are the header's; without any there, their profiles from anywhere in it (never a project's
    # repository, never a library's name).
    links = _links_in("\n".join(head), site=True) or [u for u in _links_in(whole) if _PROFILE.match(u)]
    handles = [email.split("@")[0]] if email else []
    handles += [m.group(1) for u in links for m in [_HANDLE.match(u)] if m]
    links = " · ".join(links)
    name = next((l.strip() for l in head if re.search(r"[A-Za-z]", l) and not EMAIL.search(l) and not re.search(r"\d{3}|http|\.com|linkedin|github|\|", l, re.I)), "")
    name = _fix_name(name, handles)
    loc = next((p for l in head if (p := _place_of(l))), "")
    headline = next((l.strip() for l in head[1:4] if l.strip() != name and not EMAIL.search(l) and not PHONE.search(l)
                     and _ROLE_WORDS.search(l) and len(l) < 90), "")
    is_bullet = lambda l: bool(_MARK.match(l)) and not l.lstrip().startswith("**")
    strip_b = lambda l: _MARK.sub("", l).strip()

    # Jobs: an entry starts at a line with a date range ("Company - Role   July 2026 - Present"). The line just
    # after it, if it isn't a bullet, is usually the company or role line. A plain line later inside an entry is a
    # project done in that job; it's kept as a bold line among the bullets.
    # In a section that marks its bullets, a plain line is a heading unless it reads as a sentence; in one that
    # doesn't, long lines are the bullets.
    def bulletish(l, block_marked):
        if is_bullet(l):
            return True
        bare = LINK.sub("", l)  # a heading with its link written out is still a heading
        if block_marked:
            return l.rstrip().endswith(".") and len(bare) > 50
        return len(bare) > 70 and not (" | " in l and not l.rstrip().endswith("."))

    exp, cur = [], None
    marked = any(is_bullet(l) for l in buckets["experience"])
    for l in buckets["experience"]:
        m = None if is_bullet(l) else DATE_RANGE.search(l)
        if m:
            cur = {"head": [l[:m.start()] + l[m.end():]], "start": m.group(1), "end": m.group(2), "bullets": [], "second": True}
            exp.append(cur)
        elif cur and bulletish(l, marked):
            cur["bullets"].append(strip_b(l))
            cur["second"] = False
        elif cur and cur["second"] and len(l) < 70:
            cur["head"].append(l)
            cur["second"] = False
        elif cur:
            sub, stack = _split_stack(l.strip())
            cur["bullets"].append(f"**{sub}**" + (f" ({stack})" if stack else ""))
        elif is_bullet(l):
            cur = {"head": [], "start": "", "end": "", "bullets": [strip_b(l)], "second": False}
            exp.append(cur)
        else:
            cur = {"head": [l], "start": "", "end": "", "bullets": [], "second": True}
            exp.append(cur)
    exp_out = []
    for e in exp:
        heads = [re.sub(r"\(\s*\)|\[\s*\]", "", h) for h in e["head"]]  # the brackets the dates were in
        parts = [p.strip(" ,|–-") for h in heads for p in re.split(r"\s+[-–—|]\s+|\s*\|\s*", h)]
        parts = [p for p in parts if p]
        if len(parts) == 1 and parts[0].count(",") >= 1:  # "Frontend Developer Intern, Zeta Labs, Pune"
            parts = _split_commas(parts[0])
        role = next((p for p in parts if _ROLE_WORDS.search(p)), "")
        city = next((c for p in parts for c in livesearch.city_of(p)), "")
        # "Infosys Ltd, Bengaluru": the company, with its city after a comma
        others = [h.strip() if h and livesearch.city_of(t) else p for p in parts if p != role for h, _, t in [p.rpartition(",")]]
        company = next((p for p in others if not (city and livesearch.city_of(p) == [city] and len(p) < 30)), "")
        if not company and city:  # "Ramp New York, NY": the company, with the city after it
            company = next((c for p in others for c in [re.sub(rf"\s*\b{re.escape(city)}\b.*$", "", p, flags=re.I).strip(" ,|–-")]
                            if c and c.lower() != p.lower()), "")
        if company and city and company.lower().endswith(city.lower()):
            company = company[: -len(city)].strip(" ,|–-")
        if not role and others:
            role, company = others[0], others[1] if len(others) > 1 else ""
        end = e["end"].title() if e["end"].isalpha() else e["end"]
        if role or company:
            place = _place_of(" | ".join(heads)) or city
            if place and company.lower().endswith(place.lower()) and len(company) > len(place):  # "Acme, Seattle, Washington"
                company = company[: -len(place)].strip(" ,|–-")
            exp_out.append({"company": company, "role": role, "start": e["start"], "end": end, "location": place,
                            "bullets": e["bullets"]})

    # Projects: an entry starts at each plain line; "Name - What it isReact, FastAPI | GitHub" is split into the
    # name and the stack.
    proj, cur = [], None
    marked = any(is_bullet(l) for l in buckets["projects"])
    for l in buckets["projects"]:
        if cur is not None and bulletish(l, marked) and (marked or cur["bullets"] or len(l) > 70):
            cur["bullets"].append(strip_b(l))
        elif cur is None and is_bullet(l):
            cur = {"head": "", "bullets": [strip_b(l)]}
            proj.append(cur)
        else:
            cur = {"head": l.strip(), "bullets": []}
            proj.append(cur)
    proj_out = []
    for p in proj:
        h = DATE_RANGE.sub("", p["head"]).strip(" |,")
        found = _links_in(h, site=True)
        link = found[0] if found else ""
        for u in found:  # out of the heading, however it was written there (with or without its scheme)
            h = re.sub(rf"(?:https?://)?(?:www\.)?{re.escape(u)}/?", " ", h, flags=re.I)
        h = re.sub(r"\(\s*\)|\[\s*\]", "", h)
        h = re.sub(rf"(?:\s*\|\s*|\s+){_MONTH}\s*'?\d{{2,4}}\s*$|\s*\|\s*(?:19|20)\d{{2}}\s*$", "", h.rstrip(" |"), flags=re.I)  # a lone date
        h = re.sub(r"(?:\s*\|\s*)+(?=\||$)", "", h)  # the separators the link stood between
        h = re.sub(r"\s*\|\s*(github|link|live|demo|code|website|repo)\s*$", "", h, flags=re.I).strip(" |,–-")
        pname, stack = _split_stack(h)
        if pname:
            proj_out.append({"name": pname, "stack": stack, "link": link, "bullets": p["bullets"]})

    edu = []
    for l in buckets["education"]:
        s = l.strip(" •-")
        m = DATE_RANGE.search(s)
        sc = _SCORE.search(s)
        rest = _SCORE.sub("", DATE_RANGE.sub("", s))
        rest = re.sub(r"\b(?:19|20)\d{2}\b", "", rest).strip(" |,–-()")
        rest = re.sub(r"\.(?:\s*\.)+", ".", rest)  # the empty sentences the dates and grade left: "Statistics. ."
        # "University of Michigan, Ann Arbor. B.S. in ...": a sentence break ends a part, but not an initial's ("B.S.")
        parts = [p.strip(" ,|–-()") for p in re.split(r"\s+[-–—|]\s+|\s*\|\s*|,\s+(?=[A-Z])|(?<=[a-z]{2})\.\s+(?=[A-Z])", rest)
                 if p.strip(" ,|–-()")]
        parts = [re.sub(r"(?<=[a-z]{2})\.$", "", p) for p in parts]  # a sentence's full stop, not an initial's
        school = next((p for p in parts if _SCHOOL.search(p)), "")
        if school and parts.index(school) + 1 < len(parts):  # "University of Michigan, Ann Arbor": the campus stays
            after = parts[parts.index(school) + 1]
            if not _DEGREE.search(after) and (livesearch.city_of(after) or _place_of(after)):
                parts.remove(after)
                parts[parts.index(school)] = school = f"{school}, {after}"
        degree = next((p for p in parts if _DEGREE.search(p) and p != school), "")
        if not school and degree and parts.index(degree):  # "VIT Vellore, B.Tech ECE": the school leads the degree
            school = parts[0]
        new = bool(school) or (degree and (not edu or edu[-1]["degree"]))
        if new or not edu:
            edu.append({"school": "", "degree": "", "start": "", "end": "", "score": ""})
        e = edu[-1]
        e["school"] = e["school"] or school or (parts[0] if parts and not degree else "")
        e["degree"] = e["degree"] or degree or next((p for p in parts if p not in (e["school"],)), "")
        if m:
            e["start"], e["end"] = m.group(1), m.group(2)
        elif not e["end"] and re.search(r"\b(?:19|20)\d{2}\b", s):
            e["end"] = re.search(r"\b(?:19|20)\d{2}\b", s).group(0)
        if sc and not e["score"]:
            e["score"] = sc.group(0)
    edu = [e for e in edu if e["school"] or e["degree"]]
    exp = exp_out

    def label(s):  # "Languages: Python, SQL" -> ("Languages", " Python, SQL")
        g, sep, rest = s.partition(":")
        return (g.strip(), rest) if sep and len(g) < 40 else None
    items = lambda t: [x.strip() for x in re.split(r",|;|\|", t) if x.strip()]
    sk = []
    for l in buckets["skills"]:
        s = l.strip(" •-")
        if lg := label(s):
            sk.append({"group": lg[0], "items": items(lg[1])})
        elif s and sk:  # an unlabelled line wrapped from the line above, or continues one plain list
            sk[-1]["items"] += items(s)
        elif s:
            sk.append({"group": "Skills", "items": items(s)})
    summary = " ".join(l.strip() for l in buckets["summary"])
    return {"basics": {"name": name, "role": headline, "email": email, "phone": phone_m, "location": loc, "links": links},
            "summary": summary, "experience": exp, "projects": proj_out, "education": edu, "skills": [s for s in sk if s["items"]],
            "extras": [{"title": t, "items": [strip_b(i) for i in its]} for t, its in extra_titles if its]}


_PROFILE = re.compile(r"(?:linkedin\.com/in/[^/]+|(?:github|gitlab|bitbucket)\.(?:com|org)/[^/]+|leetcode\.com/.+|"
                      r"codeforces\.com/.+|codechef\.com/.+|kaggle\.com/[^/]+|hackerrank\.com/.+|behance\.net/[^/]+|"
                      r"dribbble\.com/[^/]+|medium\.com/@?[^/]+|huggingface\.co/[^/]+)/?$", re.I)
_HANDLE = re.compile(r"(?:linkedin\.com/in|(?:github|gitlab)\.com)/([^/?#]+)", re.I)


def _name_by_handles(s: str, handles: list[str]) -> str | None:
    """A name in capitals that the PDF split in the wrong places ("AARAV SHRI VASTAVA"), put back together from the
    person's own handles: a LinkedIn address or an email that spells the whole name in parts ("aarav-shrivastava-07").
    Only ever joins pieces the PDF split; never splits a word or changes a letter."""
    toks = s.split()
    if not s.isupper() or len(toks) < 2:
        return None
    letters = "".join(toks)
    breaks, n = set(), 0
    for t in toks[:-1]:
        n += len(t)
        breaks.add(n)
    for h in handles:
        i, cuts = 0, []
        for part in (p for p in re.split(r"[^a-z]+", h.lower()) if p):
            if not letters.lower().startswith(part, i):
                break
            i += len(part)
            cuts.append(i)
        inner = set(cuts[:-1])
        if i == len(letters) and inner and inner <= breaks and inner != breaks:
            return " ".join(letters[a:b] for a, b in zip([0, *cuts[:-1]], cuts))
    return None


def _fix_name(s: str, handles: list[str] = ()) -> str:
    """A name as the resume spells it, in title case if it's set in capitals. PDFs split names set in spaced capitals
    or small caps ("GAR V SHRIV ASTA V A"): the person's handles put it back together when they spell it; failing that,
    fragments of one or two letters join the word before them (which can't always find the real break, so the name is
    shown for checking)."""
    s = re.sub(r"\s+", " ", s or "").strip()
    toks = s.split(" ")
    if (by := _name_by_handles(s, list(handles))):
        s = by
    elif s.isupper() and sum(len(t) <= 2 for t in toks) >= 2:
        out = []
        for t in toks:
            if out and len(t) <= 2:
                out[-1] += t
            else:
                out.append(t)
        s = " ".join(out)
    return s.title() if s.isupper() else s


def _split_stack(h: str) -> tuple[str, str]:
    """A project heading -> (name, tech stack): "HostelHub | Next.js, FastAPI", "HostelHub: Next.js, FastAPI", or the
    PDF-glued "PaperMind - RAG AssistantReact, FastAPI, LangChain", or "CampusCart - a marketplace (React, Node.js)"."""
    m = re.match(r"(.+?)\s*\(([^()]+)\)\s*$", h)
    if m and extract_skills(m.group(2)):
        return m.group(1).strip(" –-"), m.group(2).strip()
    for sep in ("|", " — ", " – ", ":"):
        a, s, b = h.partition(sep)
        if s and extract_skills(b) and a.strip():
            return a.strip(" –-"), b.strip(" –-")
    if "," in h:
        i = h.index(",")
        start = h.rfind(" ", 0, i) + 1
        tok = h[start:i]
        m = re.search(r"[a-z0-9)](?=[A-Z][\w.+#-]*$)", tok)
        cut = start + m.end() if m else start
        name, stack = h[:cut].strip(" –-,"), h[cut:].strip(" –-,")
        if name and extract_skills(stack):
            return name, stack
    return h.strip(" –-"), ""


def years_of_experience(doc: dict) -> float:
    """Full-time experience from the dates of non-internship roles, overlaps counted once."""
    spans = []
    for e in doc.get("experience") or []:
        if re.search(r"\b(intern|internship|trainee|apprentice|student)\b", f"{e.get('role', '')}", re.I):
            continue
        m = _months(e.get("start", ""), e.get("end", "")) if e.get("start") else None
        if m:
            spans.append(m)
    spans.sort()
    total, cur = 0, None
    for a, b in spans:
        if cur and a <= cur[1]:
            cur = (cur[0], max(cur[1], b))
        else:
            if cur:
                total += cur[1] - cur[0]
            cur = (a, b)
    if cur:
        total += cur[1] - cur[0]
    return round(total / 12, 1)


_TITLE_BY_SKILL = [  # (skills that point at a role, the title)
    ({"React", "Angular", "Vue", "Next.js", "Redux", "Tailwind CSS"}, "Frontend Developer"),
    ({"Node.js", "Express.js", "Django", "Flask", "FastAPI", "Spring Boot", "NestJS"}, "Backend Developer"),
    ({"Pandas", "Power BI", "Tableau", "Excel", "Statistics", "Data Visualization"}, "Data Analyst"),
    ({"Machine Learning", "Deep Learning", "NLP"}, "Machine Learning Engineer"),
    ({"LLM", "Generative AI", "LangChain", "RAG"}, "AI Engineer"),
    ({"Android", "Kotlin"}, "Android Developer"),
    ({"Flutter"}, "Flutter Developer"),
    ({"Docker", "Kubernetes", "Terraform", "CI/CD"}, "DevOps Engineer"),
    ({"Spark", "Airflow", "Snowflake", "dbt", "Kafka"}, "Data Engineer"),
    ({"Selenium", "Cypress / Playwright"}, "QA Automation Engineer"),
]


def suggest_titles(doc: dict, skills: set[str]) -> list[str]:
    out = []
    for e in doc.get("experience") or []:
        r = re.sub(r"\b(intern(ship)?|trainee|summer|winter|part[\s-]time)\b", "", e.get("role", ""), flags=re.I)
        r = re.sub(r"\s+", " ", r).strip(" -–,()")
        if r and _ROLE_WORDS.search(r) and len(r) < 50:
            out.append(r.title() if r.islower() else r)
    fe = len(skills & _TITLE_BY_SKILL[0][0]) > 0
    be = len(skills & _TITLE_BY_SKILL[1][0]) > 0
    if fe and be:
        out.append("Full Stack Developer")
    for need, title in _TITLE_BY_SKILL:
        if len(skills & need) >= (1 if len(need) <= 3 else 2) or (title in ("Frontend Developer", "Backend Developer") and skills & need):
            out.append(title)
    if skills & {"Java", "Python", "C++", "JavaScript", "Go", "C#", "DSA"}:
        out.append("Software Engineer")
    seen, res = set(), []
    for t in out:
        if t.lower() not in seen:
            seen.add(t.lower())
            res.append(t)
    return res[:6]


# ----------------------------------------------------------------------------- reading a resume with Claude
READ_SYSTEM = """You read resumes for a job-search app used mostly by students, new grads and early-career people in the United States.

Transcribe the resume into the given structure exactly as written. Do not improve, shorten, reword or correct
anything: every bullet, date, number, link and name must match the resume word for word (fix only broken spacing or
line breaks from PDF extraction). Put each line where it belongs:
- basics: name, email, phone, location (city), links (LinkedIn, GitHub, portfolio, separated by " · "). basics.role is
  the headline under the name if the resume has one, else empty.
- summary: the summary or objective paragraph, else empty.
- experience: jobs and internships, most recent first, with their bullets.
- projects: with the tech stack (as written) and link if given.
- education: every entry, with the GPA or score as written.
- skills: the resume's own groups; if it has one flat list, use one group named "Skills".
- extras: every other section (certifications, achievements, positions of responsibility, publications, activities...)
  with its own title and its lines.
Leave a field empty when the resume doesn't have it. Never invent.
Names are copied letter for letter, however unusual: never correct a name's spelling to a more common one. A link is
only ever an address the resume gives; never write one from a label or a guess.

Then:
- suggested_titles: 3-6 job titles this person could apply for now, most fitting first, as they'd appear in job posts
  ("Frontend Developer", "Data Analyst", "Software Engineer"). Base them on what the resume shows.
- years_experience: full-time work experience in years (one decimal), from the dates. Internships, training and
  student projects count as 0. A new grad with no full-time job is 0.
- experience_note: one short plain sentence, e.g. "Two internships, no full-time work yet" or "3 years at two companies".
- cities: US cities the resume mentions for the person (where they live or worked), as plain names ("Austin", "New York")."""


def understand(text: str, pdf: bytes | None = None, ai: bool = True) -> dict:
    """Read an uploaded resume. Returns {"resume": builder JSON, "titles", "yoe", "note", "cities", "skills", "ai"},
    plus "text" when the AI read it: the resume as plain text from the AI's own reading of the file, which has none of
    PDF extraction's glued words ("withEmail on Acidto") and is what scoring and the writer then use.
    ai=False is the instant rule-based reading alone."""
    if ai and ai_enabled():
        try:
            if pdf and _short_pdf(pdf):  # the file itself: the AI reads the layout, not the broken text PDF extraction gives
                blocks = [("pdf", pdf), "Read the attached resume. Its text as extracted from the PDF follows for "
                          "reference; it can have glued or split words, so where they differ, trust the PDF. One "
                          "exception: links. Where the page shows only a label (\"LinkedIn\", \"GitHub\", \"Live\"), the "
                          "extracted text has the link's real address in its place, taken from the file; use those "
                          "addresses exactly.\n"
                          f"<extracted_text>\n{text[:24000]}\n</extracted_text>"]
            else:
                blocks = [f"<resume>\n{text[:24000]}\n</resume>"]
            u = _ask("read", READ_SYSTEM, blocks, Understood).model_dump()
            doc = u["resume"]
            _keep_file_facts(doc, rule_read(text), text)
            if not doc.get("education"):  # education under a heading the AI didn't take for one
                doc["education"] = rule_read(text)["education"]
            read = to_text(doc)
            # Use the AI's reading as the resume's text when it kept substantially all of it.
            text_out = read if len(read.split()) >= 0.75 * len(text.split()) else None
            skills = extract_skills(text_out or text)
            out = {"resume": to_builder(doc), "titles": [t.strip() for t in u["suggested_titles"] if t.strip()][:6]
                   or suggest_titles(doc, skills), "yoe": max(0.0, min(40.0, float(u["years_experience"] or 0))),
                   "note": u["experience_note"].strip(), "cities": [c for c in u["cities"] if c][:4],
                   "skills": sorted(skills), "ai": True}
            if text_out:
                out["text"] = text_out
            return out
        except Exception as e:  # any API problem: the rule-based read still gets them to their jobs
            log(f"resume read failed: {e!r}")
    doc = rule_read(text)
    skills = extract_skills(text)
    yoe = years_of_experience(doc)
    n_int = sum(1 for e in doc["experience"] if re.search(r"intern", e.get("role", ""), re.I))
    months = round(yoe * 12)
    note = (f"About {yoe:g} years of full-time work" if yoe >= 1.5 else "About a year of full-time work" if yoe >= 1 else
            f"{months} month{'s' if months != 1 else ''} of full-time work" if months else
            f"{n_int} internship{'s' if n_int != 1 else ''}, no full-time work yet" if n_int else "No work experience listed yet")
    if months and n_int:
        note += f", plus {n_int} internship{'s' if n_int != 1 else ''}"
    return {"resume": to_builder(doc), "titles": suggest_titles(doc, skills), "yoe": yoe, "note": note,
            "cities": list(dict.fromkeys(livesearch.city_of(text)))[:4], "skills": sorted(skills), "ai": False}


def _letters(s: str) -> str:
    return re.sub(r"[^a-z]", "", (s or "").lower())


def _keep_file_facts(doc: dict, rule: dict, text: str) -> None:
    """The file has the last word on the facts an AI reading can get wrong. A model reads the page as it looks: it
    can't see where a "LinkedIn" label points, so it may write a link from the label or a guess, and it may "correct"
    a name it hasn't seen before. So: the name is the model's only if the file spells it that way (the model's spacing
    and capitals, the file's letters); email and phone are the file's as written; links are the ones the file has."""
    b, rb = doc.setdefault("basics", {}), rule.get("basics") or {}
    shown = show_link(re.sub(r"https?://(?:www\.)?", "", text or "")).lower()
    if rb.get("name") and (not _letters(b.get("name")) or _letters(b.get("name")) not in _letters(text)):
        b["name"] = rb["name"]
    for k in ("email", "phone"):
        if rb.get(k):
            b[k] = rb[k]
    own = [l for l in re.split(r"\s*[·|,]\s*", b.get("links") or "") if l and show_link(l).lower() in shown and "." in l]
    b["links"] = rb.get("links") or " · ".join(show_link(l) for l in own)
    by_name = {_letters(p.get("name")): p.get("link", "") for p in rule.get("projects") or []}
    for p in doc.get("projects") or []:
        link = p.get("link") or ""
        p["link"] = show_link(link) if link and "." in link and show_link(link).lower() in shown else by_name.get(_letters(p.get("name")), "")


def _fallback(model: str) -> dict:
    """Server-side refusal fallbacks for the models that support them."""
    if model in ("claude-opus-5-6", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-fable-5-1"):
        return {"betas": ["server-side-fallback-2026-07-01"], "fallbacks": "default"}
    return {}


# ----------------------------------------------------------------------------- writing the resume for a job
WRITE_SYSTEM = """You are an expert resume writer and technical recruiter in the United States. You rewrite one candidate's resume
for one specific job so it gets past the company's applicant tracking system and makes the hiring manager want to call.

The candidate's original resume is the only source of facts. These rules are absolute:
- Never invent or inflate: no new employers, roles, dates, degrees, scores, projects, links, certifications, numbers,
  team sizes, users or results. Never add a skill, tool or technology the original doesn't show, except the ones
  listed as allowed additions (the original plainly implies them).
- If a bullet would be stronger with a number the original doesn't give, write it without the number and add an item
  to to_fill_in, such as "Add how many students used the course planner". Never write a placeholder like [X] in the resume.
- Copy name, email, phone, links and location exactly. Keep every job and internship with its company, title, dates and
  location exactly as in the original. Keep education exactly as in the original.
- You may: reword bullets in the posting's vocabulary where it's true, reorder bullets, projects and skills so the
  most relevant come first, merge or drop weak or irrelevant bullets, drop the least relevant projects or extra lines
  to fit one page, write a headline (basics.role) for this job, and write or rewrite the summary from the original's
  facts.

What a strong result looks like:
- Exactly one full page, no more and no less: about 500-620 words. Two to four bullets per job or project, each
  one line (about 100-140 characters); a bullet that needs two lines should fill both, never end with one or two
  words alone on a line. The layout's spacing is fine-tuned afterwards so the page is exactly full.
- basics.role: a short headline naming this job's role and the candidate's two or three most relevant strengths.
- summary: two or three sentences: who they are for this role, their strongest relevant proof from the original,
  and the skills this job asks for that they genuinely have.
- Every bullet starts with a strong past-tense verb (present tense for a current role), says what they did and the
  result, and uses the posting's exact words for skills they have (if the posting says "React.js", write "React.js").
- Skills: grouped (Languages, Frameworks, Tools, Databases, Cloud, ... as fits), the job's skills first, using the
  posting's spelling. Only skills the original shows, plus the allowed additions.
- Plain text only: no markdown, no emoji, no symbols for bullets, no tables. American English spelling.
- extras: keep the original's other sections (certifications, achievements...) when they help for this job; trim
  lines that don't.

changes: 4-7 short plain sentences telling the candidate what changed from their original and why it helps for this
job. to_fill_in: specific facts only they can add that would make it stronger (empty if none)."""

PASS_TASKS = {
    "draft": "Write the tailored resume for this job.",
    "review": ("Review the current draft as the hiring manager for this job would, line by line. Make the most relevant "
               "work and projects come first, sharpen bullets so each shows what was done and the result, cut what this "
               "job doesn't care about, and keep it to one page. Fix every problem listed in the checks. Return the "
               "full improved resume."),
    "ats": ("Check the current draft as an applicant tracking system would for this posting. Every keyword the posting "
            "asks for that the candidate genuinely has must appear with the posting's spelling, in the skills section and "
            "in at least one bullet where it is true. Use standard section names and plain text. Fix every problem in the "
            "checks. Do not add anything the original doesn't support. Return the full improved resume."),
    "facts": ("Fact check the current draft against the original resume, line by line. Remove or rewrite anything the "
              "original doesn't support: skills, tools, numbers, scope, titles, claims. Then proofread: grammar, tense "
              "(past for finished work, present for a current role), consistent dates, no repeated verbs at the start of "
              "neighbouring bullets, no duplicated points, American English. Fix every problem in the checks. Return the "
              "final resume, the full list of changes from the original, what they should fill in, and a referral "
              "message (under 90 words, for LinkedIn, to an engineer at the company: friendly, specific to this role, one "
              "relevant thing they built, a clear ask, starting \"Hi [Name],\") plus a short cold email to the recruiter "
              "(under 130 words, with a subject line)."),
}


def _context(original_text: str, base: dict, job, jd: str, allowed: list[str], have: list[str], missing: list[str]) -> str:
    return (f"<original_resume>\n{original_text[:20000]}\n</original_resume>\n\n"
            f"<original_resume_structured>\n{json.dumps(from_builder(base), ensure_ascii=False)}\n</original_resume_structured>\n\n"
            f"<job title=\"{job.title}\" company=\"{job.company}\" location=\"{job.location}\">\n{jd[:14000]}\n</job>\n\n"
            f"<keywords>\nThe posting's skills the candidate has: {', '.join(have) or 'none detected'}\n"
            f"Allowed additions (implied by the original): {', '.join(allowed) or 'none'}\n"
            f"The posting's skills the candidate does NOT show (never add these): {', '.join(missing) or 'none'}\n</keywords>")


def write_pass(stage: str, original_text: str, base: dict, job, jd: str, allowed: list[str], have: list[str],
               missing: list[str], draft: dict | None, checks: list[str], outreach: bool = False) -> dict:
    """One pass. Returns {"resume": builder JSON, "changes", "to_fill_in"}, plus a referral message and cold email
    on the last pass when outreach is on (a Pro perk)."""
    final = stage == "facts" and outreach
    task = PASS_TASKS[stage] if final or stage != "facts" else PASS_TASKS[stage].split(" Return the final resume")[0] +         " Return the final resume, the full list of changes from the original, and what they should fill in."
    if draft is not None:
        task += (f"\n\n<current_draft>\n{json.dumps(from_builder(draft), ensure_ascii=False)}\n</current_draft>"
                 "\n\n<checks>\n" + ("\n".join(f"- {c}" for c in checks) or "- No rule-based problems found.") + "\n</checks>")
    # The context block is the same for all four passes, so with Claude passes 2-4 read it from the prompt cache.
    out = _ask("write", WRITE_SYSTEM, [_context(original_text, base, job, jd, allowed, have, missing), task],
               FinalPass if final else Pass).model_dump()
    out["resume"] = to_builder(out["resume"])
    return out


# ----------------------------------------------------------------------------- exactly one page
FIT_TASKS = {
    "long": ("Typeset in the one-page layout, the current draft runs about {n} lines past the bottom of the page. Make it "
             "fit one page: cut about {n} lines. First shorten bullets that wrap onto a second line by just enough words "
             "to fit one line; then drop the bullets this job cares least about; then merge points that overlap; then "
             "trim extra sections. Keep every strong, relevant point. Return the full resume."),
    "short": ("Typeset in the one-page layout, the current draft leaves about {n} empty lines at the bottom of the page. "
              "Fill the page: add about {n} lines using only facts in the original resume. Bring back relevant bullets, "
              "projects, coursework or achievements from the original that were left out, or add detail the original "
              "gives to existing bullets. Never invent anything; if the original has nothing more worth adding, add less. "
              "Return the full resume."),
}


def fit_pass(direction: str, lines: int, original_text: str, base: dict, job, jd: str, allowed: list[str],
             have: list[str], missing: list[str], draft: dict) -> dict:
    """One more pass to make the resume fill exactly one page: trim it or add to it from the original."""
    task = FIT_TASKS[direction].format(n=max(1, lines)) + (
        f"\n\n<current_draft>\n{json.dumps(from_builder(draft), ensure_ascii=False)}\n</current_draft>")
    out = _ask("write", WRITE_SYSTEM, [_context(original_text, base, job, jd, allowed, have, missing), task],
               Pass).model_dump()
    out["resume"] = to_builder(out["resume"])
    return out


def _bullet_lines(b: str) -> int:
    """About how many typeset lines a bullet takes in the one-page layout (some 105 characters a line)."""
    return max(1, -(-len(b.replace("**", "")) // 105))


def rule_fit(direction: str, lines: int, doc: dict, base: dict, job) -> dict:
    """Trim or fill without the API. Trimming drops the bullets that use the fewest of the job's keywords (each job
    keeps two); filling brings back what the original had and this version doesn't, most relevant first."""
    doc = json.loads(json.dumps(doc))
    job_sk = set(job.extra.get("skills") or [])
    rel = lambda s: len(extract_skills(s) & job_sk)
    entries = [("experience", e) for e in doc.get("experience") or []] + [("projects", p) for p in doc.get("projects") or []]
    if direction == "long":
        cut = 0

        def groups(bl):  # [(sub-heading or None, [bullets])], a **bold** line starting each group
            out = [[None, []]]
            for b in bl:
                if b.startswith("**"):
                    out.append([b, []])
                else:
                    out[-1][1].append(b)
            return [g for g in out if g[0] or g[1]]

        pool = [(rel(b), -i, k, e, b) for k, e in entries for i, b in enumerate(_lines(e.get("bullets"))) if not b.startswith("**")]
        for _, _, k, e, b in sorted(pool, key=lambda x: (x[0], x[1])):
            if cut >= lines:
                break
            gs = groups(_lines(e.get("bullets")))
            if sum(len(g[1]) for g in gs) <= 2:  # every job and project keeps two points
                continue
            g = next(g for g in gs if b in g[1])
            if len(g[1]) == 1 and g[0] and sum(1 for x in gs if x[1]) <= 1:
                continue  # it would empty the only group with points
            g[1].remove(b)
            cut += _bullet_lines(b)
            if g[0] and not g[1]:  # a sub-heading with no points left goes with its last point
                gs.remove(g)
                cut += 1
            e["bullets"] = "\n".join([x for h, bs in gs for x in ([h] if h else []) + bs])
        while cut < lines and doc.get("extras"):
            x = doc["extras"].pop()
            cut += 1 + len(_lines(x.get("items")))
        while cut < lines and len(doc.get("projects") or []) > 1:
            p = doc["projects"].pop()
            cut += 1 + sum(_bullet_lines(b) for b in _lines(p.get("bullets")))
        return doc
    added = 0
    have = to_text(from_builder(doc))
    for k, o in [("experience", e) for e in base.get("experience") or []] + [("projects", p) for p in base.get("projects") or []]:
        mine = next((e for kk, e in entries if kk == k and _key(e.get("company" if k == "experience" else "name", "")) ==
                     _key(o.get("company" if k == "experience" else "name", ""))), None)
        for b in sorted(_lines(o.get("bullets")), key=lambda b: -rel(b)):
            if added >= lines:
                return doc
            if b in have:
                continue
            if mine is None:
                if k == "projects":
                    mine = {**{f: o.get(f, "") for f in ("name", "stack", "link")}, "bullets": ""}
                    doc.setdefault("projects", []).append(mine)
                    added += 1
                else:
                    continue
            mine["bullets"] = "\n".join(_lines(mine.get("bullets")) + [b])
            added += _bullet_lines(b)
    titles = {_key(x.get("title", "")) for x in doc.get("extras") or []}
    for x in base.get("extras") or []:
        if added >= lines:
            break
        if _key(x.get("title", "")) not in titles and _lines(x.get("items")):
            doc.setdefault("extras", []).append(dict(x))
            added += 1 + len(_lines(x.get("items")))
    return doc


# ----------------------------------------------------------------------------- the rules every version must pass
def _key(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (s or "").lower())


def _core(name: str) -> str:
    """A project's own name without the description after it: "CampusCart - a marketplace for students" -> "campuscart"."""
    return _key(re.split(r"\s+[-–—|:]\s+|\s*[(:]", name or "", maxsplit=1)[0])


def _closest(item: dict, pool: list[dict], fields: tuple[str, ...]) -> dict | None:
    """The original entry an AI entry is a rewrite of: same company and role (or project name), loosely compared.
    A project matches on its own name, since the writer often rewords the description after it."""
    k = [_key(item.get(f, "")) for f in fields]
    for p in pool:
        pk = [_key(p.get(f, "")) for f in fields]
        if pk[0] and k[0] and (pk[0] in k[0] or k[0] in pk[0]) and (len(fields) == 1 or not pk[1] or not k[1] or
                                                                    pk[1] in k[1] or k[1] in pk[1]):
            return p
    if fields == ("name",):
        return next((p for p in pool if _core(p.get("name", "")) and _core(p.get("name", "")) == _core(item.get("name", ""))), None)
    return None


# The unit is on the number's own line and isn't the start of a degree: "May 2026" above "M.S. in ..." is not 2026m.
_NUM = re.compile(r"(?<![\w.])\d[\d,]*(?:\.\d+)?[^\S\n]*(?:%|\+|(?:x|k|l|m)\b(?!\.\w)|lakh|cr|crore|million)?", re.I)


def _numbers(text: str) -> set[str]:
    """The numbers in a text, with their units; 12M and 12 million are the same number."""
    return {re.sub(r"[\s,]", "", m.group(0)).lower().replace("million", "m") for m in _NUM.finditer(text or "")}


def guard(doc: dict, base: dict, original_text: str, job) -> tuple[dict, list[str], list[str]]:
    """Make a written version safe to show: facts copied from the original wherever the rules can, and a list of
    what still needs a look. Returns (resume, problems for the next pass, flags for the person)."""
    doc = json.loads(json.dumps(doc))
    problems, flags = [], []
    ob = base.get("basics") or {}
    for k in ("name", "email", "phone", "location", "links"):
        doc["basics"][k] = ob.get(k, "")
    # Jobs and internships: header fields from the original; every original one stays.
    orig_exp = [e for e in base.get("experience") or [] if e.get("company") or e.get("role")]
    kept, used = [], set()
    for e in doc.get("experience") or []:
        o = _closest(e, [x for i, x in enumerate(orig_exp) if i not in used], ("company", "role"))
        if not o:
            problems.append(f"Removed an experience entry that isn't in the original: {e.get('role')} at {e.get('company')}.")
            continue
        used.add(orig_exp.index(o))
        kept.append({**e, **{k: o.get(k, "") for k in ("company", "role", "start", "end", "location")}})
    for i, o in enumerate(orig_exp):
        if i not in used:
            kept.append({**o, "bullets": "\n".join(_lines(o.get("bullets"))[:2])})
            problems.append(f"The original's {o.get('role')} at {o.get('company')} was missing; it must stay (it was put back).")
    doc["experience"] = kept
    # Projects: name, link and stack from the original; unknown projects go.
    orig_proj = [p for p in base.get("projects") or [] if p.get("name")]
    projs = []
    for p in doc.get("projects") or []:
        o = _closest(p, orig_proj, ("name",))
        if not o:
            problems.append(f"Removed a project that isn't in the original: {p.get('name')}.")
            continue
        projs.append({**p, "name": o.get("name", ""), "link": o.get("link", ""), "stack": o.get("stack", "")})
    doc["projects"] = projs
    doc["education"] = [dict(e) for e in base.get("education") or [] if e.get("school") or e.get("degree")]

    # Skills: only what the original shows or plainly implies.
    orig_sk = extract_skills(original_text)
    allowed = orig_sk | implied(original_text, orig_sk)
    low = original_text.lower()
    groups = []
    for g in doc.get("skills") or []:
        items = [x.strip() for x in re.split(r",(?![^()]*\))", g.get("items") or "") if x.strip()]
        good = []
        for it in items:
            found = extract_skills(it)
            if found - allowed - LOW_SIGNAL or (not found and it.lower() not in low and _key(it) not in _key(low)):
                flags.append(f"Removed “{it}” from skills: your original resume doesn’t show it.")
                continue
            good.append(it)
        if good:
            groups.append({"group": g.get("group") or "Skills", "items": ", ".join(good)})
    doc["skills"] = groups

    text = to_text(from_builder(doc))
    extra = sorted(extract_skills(text) - allowed - LOW_SIGNAL)
    if extra:
        problems.append("These skills appear but the original doesn't show them; remove them: " + ", ".join(extra) + ".")
        flags += [f"Check “{s}”: it’s in a bullet, but your original resume doesn’t mention it." for s in extra]
    new_nums = sorted(n for n in _numbers(text) - _numbers(original_text) if not re.fullmatch(r"(19|20)\d{2}", n))
    if new_nums:
        problems.append("These numbers aren't in the original; remove them or put the point in to_fill_in: " + ", ".join(new_nums) + ".")
        flags += [f"Check the number {n}: it isn’t in your original resume." for n in new_nums]

    # The rest is advice for the next pass, not a fact problem.
    bl = [b for e in doc["experience"] for b in _lines(e.get("bullets"))] + [b for p in doc["projects"] for b in _lines(p.get("bullets"))]
    long_b = [b for b in bl if len(b) > 165]
    if long_b:
        problems.append(f"{len(long_b)} bullets run past one line; tighten them to about 150 characters: " + " | ".join(b[:60] + "…" for b in long_b[:3]))
    tails = [b for b in bl if not b.startswith("**") and len(b) > 105 and 0 < len(b.replace("**", "")) % 105 < 22]
    if tails:
        problems.append("These bullets wrap with only a word or two on their last line; tighten them to one line or add a true "
                        "detail so the last line is full: " + " | ".join(b[:60] + "…" for b in tails[:4]))
    weak = [b for b in bl if not VERB.search(b) and not b.startswith("**")]
    if weak:
        problems.append("Start these bullets with a strong verb: " + " | ".join(b[:60] for b in weak[:4]))
    words = len(text.split())
    if words > 720:
        problems.append(f"About {words} words; cut to fit one page (under about 650): drop the least relevant bullets or projects.")
    s = score(text, extract_skills(text), 0, job)
    miss_ok = [k for k in s["missing"] if k in allowed]
    if miss_ok:
        problems.append("The posting asks for these and the candidate has them, but they aren't named yet: " + ", ".join(miss_ok) + ".")
    return doc, problems, list(dict.fromkeys(flags))


# ----------------------------------------------------------------------------- without the API
def quick_tailor(base: dict, original_text: str, job) -> dict:
    """Tailor without the API: headline for the job, the job's skills first, the most relevant bullets and projects
    first, implied skills named. Rewords nothing, so it can't invent anything."""
    doc = json.loads(json.dumps(base))
    job_sk = list(job.extra.get("skills") or [])
    orig_sk = extract_skills(original_text)
    add = sorted(implied(original_text, orig_sk) & set(job_sk))
    rel = lambda s: sum(1 for k in job_sk if k in extract_skills(s))
    jd_low = (job.description or "").lower()
    have = sorted((k for k in job_sk if (k in orig_sk or k in add) and k not in LOW_SIGNAL),
                  key=lambda k: (-jd_low.count(k.lower().split(" ")[0]), k))  # what the posting mentions most
    doc["basics"]["role"] = f"{job.title}" + (f" · {' · '.join(have[:3])}" if have else "")

    def reorder(block: str) -> str:
        """Most relevant bullets first, inside each group: a **bold** sub-heading keeps its own bullets under it."""
        groups, cur = [], []
        for b in _lines(block):
            if b.startswith("**"):
                if cur:
                    groups.append(cur)
                cur = [b]
            else:
                cur.append(b)
        if cur:
            groups.append(cur)
        out = []
        for g in groups:
            head = g[:1] if g[0].startswith("**") else []
            out += head + sorted(g[len(head):], key=lambda b: -rel(b))
        return "\n".join(out)
    for e in doc.get("experience") or []:
        e["bullets"] = reorder(e.get("bullets"))
    doc["projects"] = sorted(doc.get("projects") or [], key=lambda p: -rel(f"{p.get('name')} {p.get('stack')} {p.get('bullets')}"))
    for p in doc["projects"]:
        p["bullets"] = reorder(p.get("bullets"))
    groups = []
    for g in doc.get("skills") or []:
        items = [x.strip() for x in re.split(r",(?![^()]*\))", g.get("items") or "") if x.strip()]
        items.sort(key=lambda it: -rel(it))
        groups.append({"group": g.get("group") or "Skills", "items": ", ".join(items)})
    groups.sort(key=lambda g: -rel(g["items"]))
    if add:
        if groups:
            groups[0]["items"] = ", ".join([groups[0]["items"], *add]) if groups[0]["items"] else ", ".join(add)
        else:
            groups = [{"group": "Skills", "items": ", ".join(add)}]
    doc["skills"] = groups
    changes = [f"Headline now names the role: “{doc['basics']['role']}”.",
               "Skills that this posting asks for are listed first.",
               "Bullets and projects that use this job’s keywords moved to the top."]
    if add:
        changes.append("Named " + ", ".join(add) + ", which your resume already shows (for example through the frameworks you used).")
    fill = []
    bl = [b for e in doc.get("experience") or [] for b in _lines(e.get("bullets"))] + [b for p in doc["projects"] for b in _lines(p.get("bullets"))]
    if bl and sum(bool(re.search(r"\d", b)) for b in bl) / len(bl) < .33:
        fill.append("Add a number to your strongest points: users, time saved, accuracy, records handled.")
    if not (base.get("summary") or "").strip():
        fill.append("Add a two-line summary: who you are for this role and your strongest proof.")
    if len(to_text(from_builder(doc)).split()) > 650:
        fill.append("It runs past one page. Open it in the builder and cut the bullets this job cares least about.")
    return {"resume": doc, "changes": changes, "to_fill_in": fill}
