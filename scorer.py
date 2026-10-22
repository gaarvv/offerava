"""Relevance scoring: how well does a job fit the resume? Returns 0-100 plus reasons."""
import re
from dataclasses import dataclass, field
from datetime import date, datetime

from skills import LOW_SIGNAL, extract_skills
from sources import Job

SENIOR_TITLE = re.compile(
    r"\b(senior|sr\.?|lead|staff|principal|manager|director|head|architect|vp|chief|"
    r"distinguished|expert|specialist ii|(?:engineer|developer|sde)[\s-]*(?:ii|iii|iv|2|3|4))\b"
    r"|\bsde[\s-]*(?:ii|iii|2|3)\b|\b(?:ii|iii|iv)\b|\bl[4-7]\b", re.I)
JUNIOR_TITLE = re.compile(
    r"\b(intern(ship)?|junior|jr\.?|fresher|graduate|new grad|entry|trainee|apprentice|associate|"
    r"early career|campus|(?:engineer|developer|sde)[\s-]*(?:i|1)|sde[\s-]*(?:i|1))\b", re.I)
TECH_TITLE = re.compile(r"\b(engineer|developer|programmer|sde|swe|devops|full[\s-]?stack|"
                        r"backend|frontend|technical staff|mts)\b", re.I)
NON_TECH = re.compile(r"\b(sales|marketing|recruit\w*|talent|account (?:executive|manager)|"
                      r"business development|hr|human resources|finance|legal|counsel|"
                      r"customer success|support specialist|designer|writer|analyst)\b", re.I)
YEARS = re.compile(
    r"(?:minimum|min\.?|at least|over)?\s*(\d{1,2})\s*(?:\+|plus)?\s*(?:-|–|to)?\s*(\d{1,2})?\s*\+?\s*"
    r"(?:years?|yrs?)(?:\s*of)?(?:\s*\w+){0,4}?\s*(?:experience|exp\b)", re.I)
GLOBAL_REMOTE = re.compile(r"\b(worldwide|anywhere|global|apac|asia)\b", re.I)


@dataclass
class Scored:
    job: Job
    score: int
    matched: list[str] = field(default_factory=list)
    missing: list[str] = field(default_factory=list)
    reasons: list[str] = field(default_factory=list)
    min_years: int | None = None
    parts: dict = field(default_factory=dict)  # points per factor, for the UI breakdown


def location_ok(job: Job, cfg: dict) -> bool:
    loc = job.location.lower()
    if job.source in ("Remotive", "RemoteOK"):
        accept = cfg.get("remote_boards", {}).get("accept_locations", [])
        tail = loc.replace("remote -", "").strip()
        return not tail or any(a in tail for a in accept)
    if any(a in loc for a in cfg["accepted_locations"] if a != "remote"):
        return True
    if "remote" in loc:
        # Accept bare "Remote" or explicitly global/APAC remote; reject "Remote, Poland" etc.
        rest = re.sub(r"[\W\d_]+", " ", loc.replace("remote", "")).strip()
        return not rest or bool(GLOBAL_REMOTE.search(rest))
    return False


def title_relevant(title: str) -> bool:
    return bool(TECH_TITLE.search(title)) and not NON_TECH.search(title)


def required_years(text: str) -> int | None:
    vals = [int(m.group(1)) for m in YEARS.finditer(text) if int(m.group(1)) <= 15]
    return min(vals) if vals else None


def _weight(skill: str) -> float:
    return 0.4 if skill in LOW_SIGNAL else 1.0


def analyze(job: Job) -> None:
    """Precompute the expensive, user-independent parts (cached on job.extra)."""
    if "skills" not in job.extra:
        job.extra["skills"] = sorted(extract_skills(f"{job.title} {job.description}"))
        job.extra["min_years"] = required_years(job.description)


def score(job: Job, resume_skills: set[str], cfg: dict, yoe: float | None = None) -> Scored:
    title = job.title
    tl = title.lower()
    s = Scored(job=job, score=0)
    pts = 0.0

    # Title fit (0-25)
    if any(t in tl for t in cfg["target_titles"]):
        pts += 25
        s.reasons.append("title match")
    elif TECH_TITLE.search(title):
        pts += 12
    else:
        pts -= 30
    if NON_TECH.search(title):
        pts -= 30

    title_pts = pts

    # Skill fit (0-50)
    analyze(job)
    job_skills = set(job.extra["skills"])
    overlap = job_skills & resume_skills
    s.matched = sorted(overlap, key=lambda k: (k in LOW_SIGNAL, k))
    s.missing = sorted(k for k in job_skills - resume_skills if k not in LOW_SIGNAL)
    if job.description:
        ow = sum(_weight(k) for k in overlap)
        jw = sum(_weight(k) for k in job_skills)
        coverage = ow / max(jw, 3)
        strength = min(ow, 6) / 6
        pts += 50 * (0.55 * coverage + 0.45 * strength)
    else:  # no description: judge on title only, give neutral-ish credit
        pts += min(18 + 6 * len(overlap), 30)
        s.reasons.append("title only, no description")

    skill_pts = pts - title_pts

    # Experience fit (-45 .. +15)
    if yoe is None:
        yoe = float(cfg.get("years_of_experience", 0))
    if SENIOR_TITLE.search(title):
        pts -= 35
        s.reasons.append("senior title")
    elif JUNIOR_TITLE.search(title):
        pts += 10
        s.reasons.append("entry-level title")
    sen = job.seniority.lower()
    if sen:
        if "entry" in sen or "internship" in sen:
            pts += 5
        elif "mid-senior" in sen:
            pts -= 12
        elif "director" in sen or "executive" in sen:
            pts -= 40
    s.min_years = job.extra["min_years"]
    if s.min_years is not None:
        gap = s.min_years - yoe
        if gap >= 3:
            pts -= 30
            s.reasons.append(f"needs {s.min_years}+ yrs")
        elif gap >= 2:
            pts -= 15
            s.reasons.append(f"needs {s.min_years}+ yrs")
        elif s.min_years <= 1:
            pts += 5
            s.reasons.append("0-1 yrs ok")

    exp_pts = pts - title_pts - skill_pts

    # Recency (0-5)
    if job.posted:
        try:
            age = (date.today() - datetime.fromisoformat(job.posted[:10]).date()).days
            pts += 5 if age <= 3 else 3 if age <= 7 else 1 if age <= 30 else 0
        except ValueError:
            pass

    s.score = max(0, min(100, round(pts)))
    s.parts = {"skills": round(skill_pts), "title": round(title_pts), "experience": round(exp_pts),
               "recency": round(pts - title_pts - skill_pts - exp_pts)}
    return s


def rank(jobs: list[Job], resume_skills: set[str], cfg: dict, yoe: float | None = None,
         min_score: int | None = None, limit: int | None = None) -> list[Scored]:
    """Score every job, keep the best copy of duplicates, filter and sort."""
    floor = cfg.get("min_score", 0) if min_score is None else min_score
    best: dict[str, Scored] = {}
    for j in jobs:
        s = score(j, resume_skills, cfg, yoe)
        if s.score < floor:
            continue
        k = re.sub(r"\W+", " ", f"{j.company} {j.title}".lower()).strip()
        if k not in best or s.score > best[k].score:
            best[k] = s
    out = sorted(best.values(), key=lambda s: s.score, reverse=True)
    return out[: limit or cfg.get("max_results", 200)]
