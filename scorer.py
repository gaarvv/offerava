"""Relevance scoring: how well does a job fit the resume? Returns 0-100 plus reasons."""
import os
import re
from dataclasses import dataclass, field
from datetime import date, datetime

import roles
from skills import LOW_SIGNAL, extract_skills
from sources import Job

SENIOR_TITLE = re.compile(
    r"\b(senior|sr\.?|lead|staff|principal|manager|director|head|architect|vp|chief|experienced|"
    r"distinguished|expert|intermediate|specialist ii|(?:engineer|developer|sde)[\s-]*(?:ii|iii|iv|2|3|4))\b"
    r"|\bsde[\s-]*(?:ii|iii|2|3)\b|\b(?:ii|iii|iv)\b|\bl[4-7]\b", re.I)
JUNIOR_TITLE = re.compile(
    r"\b(intern(ship)?|junior|jr\.?|fresher|graduate|new grad|entry|trainee|apprentice|associate|"
    r"early career|campus|(?:engineer|developer|sde)[\s-]*(?:i|1)|sde[\s-]*(?:i|1))\b", re.I)
TECH_TITLE = re.compile(r"\b(engineer|developer|programmer|sde|sdet|swe|devops|full[\s-]?stack|"
                        r"backend|frontend|technical staff|mts|data scientist)\b", re.I)
# Analyst roles freshers apply to in numbers. NON_TECH drops "analyst" titles (financial, sales), so these are let back in.
ANALYST_TITLE = re.compile(r"\b(?:data|business|product|bi|business intelligence|analytics|reporting|insights?|mis|"
                           r"data quality|marketing analytics)\s+analysts?\b|\banalytics engineer\b|\bdecision scientist\b", re.I)
NON_TECH = re.compile(r"\b(sales|marketing|recruit\w*|talent|account (?:executive|manager)|"
                      r"business development|hr|human resources|finance|legal|counsel|"
                      r"customer success|support specialist|designer|writer|analyst|value engineer|"
                      r"people (?:systems|ops|operations))\b", re.I)
_WORDS = {"zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8,
          "nine": 9, "ten": 10, "twelve": 12, "fifteen": 15}
_N = r"\d{1,2}|" + "|".join(_WORDS)
# Any "N years" mention, ranges included: "3+ years", "3 to 6 years", "2-4 yrs", "two years".
YEAR_MENTION = re.compile(rf"(?<!\w)(?<!\d\.)(?P<lo>{_N})\s*(?:\+|plus)?\s*(?:(?:-|–|—|to)\s*(?:{_N})\s*\+?\s*)?(?:years?|yrs?)\b", re.I)
# Words that make a mention an experience requirement when they sit next to it.
EXP_AFTER = re.compile(r"experience|\bexp\b|professional|hands[\s-]?on|industry|expertise|working|\bwork\b|track record|"
                       r"background|proven|relevant|\bin (?:a |an )?(?:software|engineering|development|technical|backend|"
                       r"front[\s-]?end|full[\s-]?stack|data|ml|ai|devops|cloud|qa|testing|it|programming|coding|product)\b|"
                       r"\bof (?:building|developing|designing|programming|coding|writing|using|applied|software|engineering)", re.I)
# Strong: an "Experience:" label, ">", or a degree list right before ("BE/B.Tech/M.Tech 5-12 years", common in Indian
# postings). Weak: "at least" / "minimum", which still loses to "of university education" after it.
EXP_LABEL = re.compile(r"experience\W{0,12}(?:of|required|level)?\W*$|[>≥]\s*$|"
                       r"\b(?:b\.?\s?e|b\.?\s?tech|m\.?\s?tech|m\.?\s?e|mca|bca|b\.?\s?sc|m\.?\s?sc|graduation|masters?|"
                       r"equivalent)\b[\s:/,.+\-]*$", re.I)
EXP_BEFORE = re.compile(r"\b(?:at least|minimum(?: of)?|min\.?|must have|requires?|required)\s*$", re.I)
# "N years in <field>" ("3+ years in web operations") is experience too.
EXP_IN = re.compile(r"^\s*(?:of\s+)?(?:\w+\s+)?in\s+(?!a row\b|business\b|operation\b|the market\b|india\b)", re.I)
# Mentions that are about something else: age, education, company history.
NOT_EXP = re.compile(r"\b(?:old|of age|ago|anniversary|warranty|history|in a row|founded|university|college|degree|"
                     r"education|schooling|undergraduate|bachelor|master'?s|phd|course|curriculum|program(?:me)?\b|"
                     r"of (?:growth|innovation|excellence|existence|business)\b)", re.I)
FRESHER_WORDS = re.compile(r"\b(?:freshers?|new[\s-]grad(?:uate)?s?|recent (?:college )?graduates?|entry[\s-]level|"
                           r"university grad(?:uate)?s?|new college grad(?:uate)?s?|early[\s-]career|"
                           r"no (?:prior |previous )?(?:work )?experience (?:is )?(?:required|needed|necessary)|"
                           r"campus (?:hire|hiring|recruit\w*)|graduate (?:engineer|trainee|program\w*))\b", re.I)
GLOBAL_REMOTE = re.compile(r"\b(worldwide|anywhere|global|apac|asia)\b", re.I)
# Roles we never show: the product is for students, freshers and early-career engineers (0-3 yrs).
TOO_SENIOR = re.compile(r"\b(senior|sr\.?|staff|principal|lead|manager|director|head|architect|vp|avp|vice president|"
                        r"chief|distinguished|fellow)\b", re.I)  # AVP: a mid-senior bank grade (Deutsche, Citi, Barclays)
# "Engineer" titles outside software (Bosch, GE, Baker Hughes post many of these).
NON_SOFTWARE = re.compile(r"\b(mechanical|civil|electrical|chemical|structural|piping|hvac|manufacturing|"
                          r"process engineer|field service|sales engineer|instrumentation|"
                          r"mechatronics|tooling|plant engineer|commissioning|welding|"
                          r"analog|rf|layout|physical design|design verification|asic|fpga|silicon|vlsi|circuit|"
                          r"pcb|hardware|industrial|aerodynamics|propulsion|airbag|thermal engineer|structures engineer|"
                          r"materials engineer|technician|machinist|composites|test stand)\b", re.I)
INTERN = re.compile(r"\b(intern|internship|apprentice|trainee)\b", re.I)
_YEARS = r"20[2-3]\d(?:\s*(?:/|,|&|and|or|-|–|to)\s*(?:20)?[2-3]\d)*"
_BATCH_CTX = re.compile(rf"(?:batch|graduat\w*|pass(?:ing)?[\s-]?outs?|passed out|class of|yop|"
                        rf"year of (?:passing|graduation))[^.\n]{{0,40}}?({_YEARS})"
                        rf"|({_YEARS})\s*(?:batch|graduates?|pass[\s-]?outs?)", re.I)


_BATCH_CUE = re.compile(r"20[2-3]\d")


def batches(text: str) -> list[int]:
    """Graduation years a posting is limited to ("2025/2026 batch", "graduating in 2027"), if it says."""
    years: set[int] = set()
    if not _BATCH_CUE.search(text or ""):  # the full pattern is slow; most postings never name a year
        return []
    for m in _BATCH_CTX.finditer(text or ""):
        span = m.group(1) or m.group(2)
        nums = [int(n) if len(n) == 4 else 2000 + int(n) for n in re.findall(r"20[2-3]\d|(?<!\d)[2-3]\d(?!\d)", span)]
        if re.search(r"-|–|to", span) and len(nums) == 2 and nums[0] < nums[1] <= nums[0] + 6:
            nums = list(range(nums[0], nums[1] + 1))
        years.update(n for n in nums if 2020 <= n <= 2032)
    return sorted(years)


def level(job: Job) -> str:
    """intern | fresher | entry | unstated | junior | experienced.

    fresher means the posting itself says so (0 years, fresher/new-grad wording, a graduation batch). A junior-looking
    title alone is only "entry", and a posting that states nothing is "unstated": we never call a job
    fresher-friendly on a guess.
    """
    y = job.extra.get("min_years")
    if INTERN.search(job.title) and not y:
        return "intern"
    if y is not None:
        return "fresher" if y == 0 else "junior" if y <= 3 else "experienced"
    if SENIOR_TITLE.search(job.title):
        return "experienced"
    if FRESHER_WORDS.search(f"{job.title}\n{job.description}") or job.extra.get("batches"):
        return "fresher"
    return "entry" if JUNIOR_TITLE.search(job.title) else "unstated"


def keep(job: Job) -> bool:
    """Is this posting for the fresher-focused features (matches, alerts, SEO pages, the digest)?"""
    return keep_any(job) and not TOO_SENIOR.search(job.title)


def keep_any(job: Job) -> bool:
    """Is this a tech or analytics job at any level? The search flow serves every experience level."""
    return (title_relevant(job.title) and not NON_SOFTWARE.search(job.title)
            and not placeholder(job) and not too_old(job))


# A posting older than this is very likely filled, even when the board still lists it.
MAX_AGE_DAYS = int(os.environ.get("MAX_JOB_AGE_DAYS", "90"))
# Requisitions a recruiter opened to try the system: "Software engineer test", "Test job - do not apply". The last
# pattern is case-sensitive so real QA roles ("Software Development Engineer - Test", "Engineer in Test", "UI Test")
# stay: a placeholder is a lowercase word, then a lowercase "test" with nothing after it.
_PLACEHOLDER = re.compile(r"do not apply|please ignore|\bdummy\b|\btest (?:job|posting|requisition|req|position|"
                          r"opening|role)\b|^\W*(?:test|testing|sample|demo)\W*$", re.I)
_PLACEHOLDER_TAIL = re.compile(r"(?<![-–(/&])\s[a-z]+ test\W*$")


def placeholder(job: Job) -> bool:
    return bool(_PLACEHOLDER.search(job.title or "") or _PLACEHOLDER_TAIL.search(job.title or ""))


def too_old(job: Job) -> bool:
    """Posted more than MAX_AGE_DAYS ago. Undated postings pass: the board still lists them."""
    try:
        return (date.today() - date.fromisoformat((job.posted or "")[:10])).days > MAX_AGE_DAYS
    except ValueError:
        return False


@dataclass
class Scored:
    job: Job
    score: int
    matched: list[str] = field(default_factory=list)
    missing: list[str] = field(default_factory=list)
    reasons: list[str] = field(default_factory=list)
    min_years: int | None = None
    parts: dict = field(default_factory=dict)  # points per factor, for the UI breakdown


def location_ok(job: Job, cfg: dict | None = None) -> bool:
    """Open to someone in the US: a US place, or remote and tied to no other country ("Remote", "Remote - Americas")."""
    import region
    loc = job.location or ""
    return region.open_to_us(loc, bool(region.REMOTE.search(loc) or job.extra.get("workplace") == "remote"))


def title_relevant(title: str) -> bool:
    return bool(TECH_TITLE.search(title)) and not NON_TECH.search(title) or bool(ANALYST_TITLE.search(title))


def targets(title: str, cfg: dict) -> bool:
    """Is this a title the person is after? Their picked roles when they have some, config.json's list otherwise."""
    if cfg.get("roles"):
        return roles.matches(title, cfg["roles"])
    tl = title.lower()
    return any(t in tl for t in cfg["target_titles"])


def required_years(text: str) -> int | None:
    """The experience a posting asks for, in years, or None if it doesn't say.

    Takes the highest requirement stated ("8 to 10 years overall, 4+ years Workday" -> 8), so a job is never shown
    as easier to get than its own description makes it.
    """
    vals = []
    for m in YEAR_MENTION.finditer(text or ""):
        lo = m.group("lo").lower()
        n = _WORDS[lo] if lo in _WORDS else int(lo)
        if n > 15:
            continue
        after = re.split(r"\.\s|[;•]", text[m.end(): m.end() + 90], maxsplit=1)[0]  # keeps "M.Tech" whole
        before = text[max(0, m.start() - 40): m.start()]
        if EXP_LABEL.search(before):  # "Experience: 5+ years", "BE/BTech 5-12 years"
            vals.append(n)
            continue
        exp, other = EXP_AFTER.search(after), NOT_EXP.search(after[:45])
        # "of university education, or equivalent work experience" is about education; "of experience with a BS
        # degree" is experience. Whichever comes first decides.
        if other and not (exp and exp.start() < other.start()):
            continue
        # "... 3 to 6 Years" ending a line (Bosch postings, "| 2 to 4 years" in a title)
        standalone = not re.split(r"[\n|)]", after, maxsplit=1)[0].strip() and re.search(r"\+|\d\s*(?:-|–|—|to)\s*\d", m.group(0))
        if exp or EXP_IN.search(after) or EXP_BEFORE.search(before) or standalone:
            vals.append(n)
    return max(vals) if vals else None


def _weight(skill: str) -> float:
    return 0.4 if skill in LOW_SIGNAL else 1.0


def analyze(job: Job) -> None:
    """Precompute the expensive, user-independent parts (cached on job.extra)."""
    if "skills" not in job.extra:
        job.extra["skills"] = sorted(extract_skills(f"{job.title} {job.description}"))
        job.extra["min_years"] = required_years(f"{job.title}\n{job.description}")  # some titles say "2 to 4 years"
    if "level" not in job.extra:
        import usfacts
        job.extra["batches"] = batches(job.description)
        job.extra["level"] = level(job)
        # Pay is cheap to read on every load; sponsorship is saved at refresh (see jobstore._EXTRA_KEYS).
        if "sponsor" not in job.extra:  # saved with the posting at refresh; read here for jobs saved before that
            job.extra["sponsor"] = usfacts.sponsorship(job.description)
        if not job.extra.get("salary"):
            job.extra["salary"] = usfacts.pay(job.description)


def score(job: Job, resume_skills: set[str], cfg: dict, yoe: float | None = None) -> Scored:
    title = job.title
    tl = title.lower()
    s = Scored(job=job, score=0)
    pts = 0.0

    # Title fit (0-20)
    analyst = ANALYST_TITLE.search(title)
    if targets(title, cfg):
        pts += 20
        s.reasons.append("role you picked" if cfg.get("roles") else "title match")
    elif analyst:
        pass  # in the pool for people who want analyst roles; neutral for everyone else
    elif TECH_TITLE.search(title):
        pts += 10
    else:
        pts -= 30
    if NON_TECH.search(title) and not analyst:
        pts -= 30

    title_pts = pts

    # Skill fit (0-55). Long postings list many nice-to-haves, so coverage counts at most 8 skills.
    analyze(job)
    job_skills = set(job.extra["skills"])
    overlap = job_skills & resume_skills
    s.matched = sorted(overlap, key=lambda k: (k in LOW_SIGNAL, k))
    s.missing = sorted(k for k in job_skills - resume_skills if k not in LOW_SIGNAL)
    if job.description or job.extra.get("dlen"):  # dlen: a pool job, loaded without its text
        ow = sum(_weight(k) for k in overlap)
        jw = sum(_weight(k) for k in job_skills)
        coverage = min(1.0, ow / max(3.0, min(jw, 8.0)))
        strength = min(ow, 5) / 5
        pts += 55 * (0.6 * coverage + 0.4 * strength)
    else:  # no description: judge on title only, give neutral-ish credit
        pts += min(20 + 6 * len(overlap), 32)
        s.reasons.append("title only, no description")

    skill_pts = pts - title_pts

    # Experience fit (-45 .. +20)
    if yoe is None:
        yoe = float(cfg.get("years_of_experience", 0))
    if SENIOR_TITLE.search(title):
        pts -= 35
        s.reasons.append("senior title")
    elif JUNIOR_TITLE.search(title):
        pts += 12 if yoe < 2 else 4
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
        elif gap > 0:
            pts -= 15 if gap >= 2 else 10
            s.reasons.append(f"needs {s.min_years}+ yrs")
        else:
            pts += 8
            s.reasons.append("open to freshers" if s.min_years == 0 else "experience fits")
    elif not SENIOR_TITLE.search(title) and yoe < 2:
        pts += 4  # a non-senior role with no experience bar stated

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


def relevant(s: Scored, cfg: dict) -> bool:
    """Worth showing to this person: the title is one they target, or the posting shares 2+ real skills with them.
    Keeps "People Systems Engineer" or "Value Engineer" out of a MERN developer's list."""
    if targets(s.job.title, cfg):
        return True
    return sum(1 for k in s.matched if k not in LOW_SIGNAL) >= 2


def fits_experience(job: Job, yoe: float | None) -> bool:
    """False when the posting asks for more years than the person has. A senior-looking title that states no years
    ("Software Engineer II", "Backend Developer, AVP") counts as needing 3+."""
    y, yoe = job.extra.get("min_years"), yoe or 0
    if y is None:
        return not (job.extra.get("level") == "experienced" and yoe < 3)
    return y <= yoe


def rank(jobs: list[Job], resume_skills: set[str], cfg: dict, yoe: float | None = None,
         min_score: int | None = None, limit: int | None = None, relevant_only: bool = True) -> list[Scored]:
    """Score every job, keep the best copy of duplicates, filter and sort."""
    floor = cfg.get("min_score", 0) if min_score is None else min_score
    best: dict[str, Scored] = {}
    for j in jobs:
        s = score(j, resume_skills, cfg, yoe)
        if s.score < floor or (relevant_only and not relevant(s, cfg)):
            continue
        k = re.sub(r"\W+", " ", f"{j.company} {j.title}".lower()).strip()
        if k not in best or s.score > best[k].score:
            best[k] = s
    out = sorted(best.values(), key=lambda s: s.score, reverse=True)
    return out[: limit or cfg.get("max_results", 200)]
