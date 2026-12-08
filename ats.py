"""Rule-based resume checks against one job: ATS keyword match, structure checks, and template drafts.

Runs without any API key. ai.py upgrades the drafts when ANTHROPIC_API_KEY is set.
"""
import re

from skills import LOW_SIGNAL, extract_skills

VERBS = re.compile(r"^(built|led|designed|developed|implemented|created|launched|improved|reduced|increased|optimi[sz]ed|"
                   r"automated|engineered|architected|delivered|shipped|migrated|owned|drove|scaled|integrated|"
                   r"refactored|deployed|managed|mentored|analy[sz]ed|researched|streamlined|wrote|trained|tested)\b", re.I)
SECTIONS = {"Education": r"education|academic", "Experience or internships": r"experience|internship|employment|work history",
            "Projects": r"projects?", "Skills": r"skills|technologies|tech stack"}
# A phone number: US (555) 010-0144, 555.010.0144, +1 555 010 0144, or international (+44 20 7946 0958, +91 98765 43210)
PHONE = re.compile(r"(?<![\d.])(?:\+1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)|\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,5}){2,4}(?!\d)")
STOP = {"and", "the", "for", "with", "you", "our", "are", "will", "your", "who", "has", "have", "this", "that", "from",
        "into", "role", "team", "work", "job", "all", "can", "able", "any", "etc", "senior", "junior", "level", "new"}


def _lines(text: str) -> list[str]:
    return [l.strip(" •-*\t") for l in text.splitlines() if len(l.strip()) > 25]


def check(resume: str, title: str, description: str) -> dict:
    """ATS-style report for one job: score, matched/missing keywords, structure checks, fixes."""
    job_sk = {k for k in extract_skills(f"{title} {description}") if k not in LOW_SIGNAL}
    cv_sk = set(extract_skills(resume))
    matched, missing = sorted(job_sk & cv_sk), sorted(job_sk - cv_sk)
    kw = len(matched) / len(job_sk) if job_sk else 1.0

    low = resume.lower()
    title_words = [w for w in re.findall(r"[a-z]+", title.lower()) if len(w) > 2 and w not in STOP]
    title_hit = sum(w in low for w in title_words) / len(title_words) if title_words else 1.0
    lines = _lines(resume)
    words = len(resume.split())
    numbered = sum(bool(re.search(r"\d", l)) for l in lines)
    verbs = sum(bool(VERBS.search(l)) for l in lines)

    checks = [
        (bool(re.search(r"[\w.+-]+@[\w-]+\.[\w.]+", resume)), "Email address at the top"),
        (bool(PHONE.search(resume)), "Phone number"),
        (bool(re.search(r"linkedin\.com|github\.com", low)), "LinkedIn or GitHub link"),
        *[(bool(re.search(rx, low)), f"A clear “{name}” section") for name, rx in SECTIONS.items()],
        (300 <= words <= 900, f"About one page: 300–900 words (yours: {words})"),
        (len(lines) > 0 and numbered / max(len(lines), 1) >= .3, f"Numbers in at least a third of your points ({numbered}/{len(lines)})"),
        (len(lines) > 0 and verbs / max(len(lines), 1) >= .4, f"Points start with action verbs ({verbs}/{len(lines)})"),
        (title_hit >= .5, f"Your resume uses the job's title words ({', '.join(title_words[:4]) or '–'})"),
    ]
    structure = sum(ok for ok, _ in checks) / len(checks)
    score = round(100 * (0.65 * kw + 0.35 * structure))

    fixes = []
    if missing:
        fixes.append(f"Add these skills if you genuinely know them: {', '.join(missing[:8])}. ATS filters match exact words.")
    if title_hit < .5 and title_words:
        fixes.append(f"Use the words “{title}” in your headline or summary so keyword filters connect you to the role.")
    fixes += [f"Fix: {t}" for ok, t in checks if not ok and "title words" not in t]
    return {"score": score, "keyword_match": round(kw * 100), "matched": matched, "missing": missing,
            "checks": [{"ok": ok, "text": t} for ok, t in checks], "fixes": fixes[:8]}


def drafts(resume: str, title: str, company: str, description: str, name: str = "") -> dict:
    """Template version of ai.tailor(): same shape, built from rules."""
    job_sk = [k for k in extract_skills(f"{title} {description}") if k not in LOW_SIGNAL]
    cv_sk = set(extract_skills(resume))
    have = [k for k in job_sk if k in cv_sk][:4] or sorted(cv_sk - LOW_SIGNAL)[:4]
    missing = [k for k in job_sk if k not in cv_sk][:6]
    lines = _lines(resume)
    # Lines that already mention skills the job wants are the ones worth moving up and sharpening.
    ranked = sorted(lines, key=lambda l: -sum(k.lower() in l.lower() for k in job_sk))[:5]
    bullets = []
    for l in ranked:
        tips = []
        if not VERBS.search(l):
            tips.append("start with a strong verb (Built, Designed, Improved…)")
        if not re.search(r"\d", l):
            tips.append("add a number: users, % faster, records, hours saved")
        hits = [k for k in job_sk if k.lower() in l.lower()]
        if hits:
            tips.append(f"keep “{', '.join(hits[:3])}” visible, the job asks for it")
        bullets.append({"original": l, "rewritten": "", "why": "; ".join(tips) or "Strong already. Move it near the top."})
    stack = ", ".join(have) or "the skills in my resume"
    return {
        "headline": f"{title} | {' · '.join(have[:3])}" if have else title,
        "summary": f"Early-career engineer working with {stack}. Looking to join {company} as {title} and ship "
                   f"production features from day one. (Add one line on your best project and its result.)",
        "bullets": bullets,
        "keywords_to_add": missing,
        "referral_message": (f"Hi! I'm {name or '[your name]'}, a software engineer working with {stack}. I saw the {title} "
                             f"opening at {company} and it lines up closely with what I've been building "
                             f"([one project, one result]). Would you be open to referring me? Happy to share my resume "
                             f"and a 2-line summary to make it easy. Thanks a lot!"),
        "cold_email_subject": f"{title} application – {name or '[your name]'} ({', '.join(have[:2]) or 'software engineer'})",
        "cold_email": (f"Hi [Name],\n\nI'm applying for the {title} role at {company}. I work with {stack}, and recently "
                       f"[built X that did Y]. I'd love to bring that to {company}.\n\nMy resume is attached. Would you be "
                       f"open to a quick chat, or pointing me to the right person?\n\nThanks,\n{name or '[your name]'}"),
        "ai": False,
    }
