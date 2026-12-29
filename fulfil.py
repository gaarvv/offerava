"""Resume Fix delivery kit: everything a paid order needs, prepared in one click.

    shortlist   15 open entry-level jobs that fit the customer's resume and target role (always)
    resume      the resume rewritten for the target role, in the builder's JSON shape (Claude, or pasted)
    referrals   referral messages for the top 5 shortlist jobs (Claude, or rule-based templates)
    changes     what was changed and what the customer should still fill in

With ANTHROPIC_API_KEY the rewrite is automatic (ANTHROPIC_FIX_MODEL, default Claude Opus 5.5: this is the
paid deliverable, so it gets the strongest model; a rewrite costs a few rupees). Without it, the admin gets
a ready prompt to paste into any chat assistant and pastes the JSON reply back.
"""
import json
import os
import re
import time

from pydantic import BaseModel, ValidationError

import ai
import aimeter
import ats
import jobstore
from scorer import rank

FIX_MODEL = os.environ.get("ANTHROPIC_FIX_MODEL", "claude-opus-5-5")
SHORTLIST = 15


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


class Referral(BaseModel):
    company: str
    title: str
    message: str


class Rewrite(BaseModel):
    basics: Basics
    summary: str
    experience: list[Experience]
    projects: list[Project]
    education: list[Education]
    skills: list[SkillGroup]
    changes: list[str]
    to_fill_in: list[str]
    referrals: list[Referral]


SYSTEM = """You are a careful resume writer for students and early-career software engineers in India.

You get the candidate's current resume, the role they are targeting (with their notes), and five open jobs
they will apply to. Rewrite the resume for that role and write referral messages for those jobs.

Resume rules:
- Keep every fact the resume supports and invent nothing: no new employers, titles, dates, degrees, numbers,
  links or skills. If a bullet would be stronger with a number the resume doesn't give, write the bullet
  without it and add an item to to_fill_in such as "Add how many users the attendance app had".
- One page: experience and projects get 2-4 bullets each, every bullet one line, starting with a strong verb,
  using the target role's vocabulary where the resume honestly supports it.
- basics.role is a one-line headline for the target role. summary is 2-3 sentences.
- Order experience and projects most relevant first. Skills grouped (Languages, Frameworks, Tools, ...),
  most relevant first, only skills the resume shows.
- Copy contact details exactly; leave a field empty if the resume doesn't have it.
- changes: 4-7 short plain sentences telling the candidate what you changed and why.

Referral rules: one message per job given, under 90 words, friendly, specific to the role, mentions one
relevant thing the candidate built, ends with a clear ask. Address it to "Hi [Name]".

Plain text only, no markdown. Indian English spelling."""


def shortlist(skills: set[str], cfg: dict, yoe: float, target: str) -> list[dict]:
    """Best open entry-level matches, nudged towards jobs whose title shares words with the target role."""
    want = {w for w in re.findall(r"[a-z]+", target.lower()) if len(w) > 2} - {"role", "the", "and", "for", "jobs"}
    ranked = [s for s in rank(jobstore.pool(), skills, cfg, yoe=yoe, limit=150)
              if s.job.extra.get("level") != "experienced"]
    ranked.sort(key=lambda s: -(s.score + 12 * min(2, sum(w in s.job.title.lower() for w in want))))
    out, per_company = [], {}
    for s in ranked:
        if per_company.get(s.job.company, 0) >= 2:  # spread the list across companies
            continue
        per_company[s.job.company] = per_company.get(s.job.company, 0) + 1
        out.append({"key": s.job.key, "title": s.job.title, "company": s.job.company, "location": s.job.location,
                    "url": s.job.url, "score": s.score, "matched": s.matched[:6], "missing": s.missing[:4]})
        if len(out) == SHORTLIST:
            break
    return out


def _user_prompt(resume: str, notes: str, name: str, email: str, jobs: list[dict]) -> str:
    listing = "\n\n".join(
        f'<job n="{i + 1}" title="{j["title"]}" company="{j["company"]}">\n'
        f'{(jobstore.get(j["key"]).description if jobstore.get(j["key"]) else "")[:2500]}\n</job>'
        for i, j in enumerate(jobs[:5]))
    return (f"Candidate: {name or 'not given'} <{email}>\n\n<target>\n{notes}\n</target>\n\n"
            f"<resume>\n{resume}\n</resume>\n\n<jobs>\n{listing}\n</jobs>")


def paste_prompt(resume: str, notes: str, name: str, email: str, jobs: list[dict]) -> str:
    """For when there's no API key: paste into any chat assistant, paste the JSON it returns back."""
    return (SYSTEM + "\n\nReply with only a JSON object matching this JSON Schema, nothing else:\n"
            + json.dumps(Rewrite.model_json_schema()) + "\n\n" + _user_prompt(resume, notes, name, email, jobs))


def rewrite(resume: str, notes: str, name: str, email: str, jobs: list[dict]) -> Rewrite:
    """Raises anthropic errors or RuntimeError; the caller reports them to the admin."""
    import anthropic
    client = anthropic.Anthropic(max_retries=2, timeout=300)
    prompt = _user_prompt(resume, notes, name, email, jobs)
    with aimeter.call(FIX_MODEL, aimeter.tokens(SYSTEM, prompt), 16000, unbilled=(anthropic.APIStatusError,)) as spend:
        response = client.messages.parse(
            model=FIX_MODEL,
            max_tokens=16000,
            output_config={"effort": "medium"},
            system=SYSTEM,
            messages=[{"role": "user", "content": prompt}],
            output_format=Rewrite,
        )
        spend.claude(response)
    if response.stop_reason == "refusal" or response.parsed_output is None:
        raise RuntimeError("The AI declined this one. Use the paste-in prompt instead.")
    return response.parsed_output


def parse_pasted(text: str) -> Rewrite:
    """Accepts the JSON reply from a chat assistant, tolerating ``` fences and text around it."""
    m = re.search(r"\{.*\}", text, re.S)
    if not m:
        raise ValueError("No JSON object found in what you pasted")
    try:
        return Rewrite.model_validate_json(m.group(0))
    except ValidationError as e:
        raise ValueError(f"The JSON doesn't match the expected shape: {e.errors()[0]['loc']} {e.errors()[0]['msg']}")


def to_builder(r: Rewrite) -> dict:
    """The resume builder's JSON shape (see blankResume() in static/app.js)."""
    lines = lambda xs: "\n".join(x.strip() for x in xs if x.strip())
    return {
        "template": "classic",
        "basics": r.basics.model_dump(),
        "summary": r.summary,
        "experience": [{**e.model_dump(exclude={"bullets"}), "bullets": lines(e.bullets)} for e in r.experience],
        "projects": [{**p.model_dump(exclude={"bullets"}), "bullets": lines(p.bullets)} for p in r.projects],
        "education": [e.model_dump() for e in r.education],
        "skills": [{"group": s.group, "items": ", ".join(s.items)} for s in r.skills],
    }


def kit(resume: str, notes: str, name: str, email: str, skills: set[str], yoe: float, cfg: dict) -> dict:
    jobs = shortlist(skills, cfg, yoe, notes)
    out = {"generated": time.time(), "shortlist": jobs, "resume": None, "changes": [], "to_fill_in": [],
           "referrals": [], "ai": False, "error": ""}
    if ai.enabled():
        try:
            return apply_rewrite(out, rewrite(resume, notes, name, email, jobs)) | {"ai": True}
        except Exception as e:  # report it; the paste-in path still works
            out["error"] = f"AI rewrite failed: {e}"
    # Rule-based referral drafts so the kit is still useful while the rewrite is done by hand.
    for j in jobs[:5]:
        full = jobstore.get(j["key"])
        d = ats.drafts(resume, j["title"], j["company"], full.description if full else "", name)
        out["referrals"].append({"company": j["company"], "title": j["title"], "message": d["referral_message"]})
    out["prompt"] = paste_prompt(resume, notes, name, email, jobs)
    return out


def apply_rewrite(k: dict, r: Rewrite) -> dict:
    """Merge a rewrite (from Claude or pasted) into a kit; keeps the template referrals if it has none."""
    k = {**k, "resume": to_builder(r), "changes": r.changes, "to_fill_in": r.to_fill_in,
         "referrals": [x.model_dump() for x in r.referrals] or k.get("referrals", [])}
    k.pop("prompt", None)
    return k
