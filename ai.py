"""Per-job resume tailoring and outreach drafts with Claude.

Called by the older /api/jobs/tailor, for accounts with a pass. Needs ANTHROPIC_API_KEY. Without it, server.py falls back to rule-based suggestions (ats.py), so the
feature still works, just less polished. ANTHROPIC_MODEL overrides the model (default Claude Haiku 5.5,
about a tenth of a cent per tailoring).
"""
import os

from pydantic import BaseModel

import aimeter

MODEL = os.environ.get("ANTHROPIC_MODEL", "claude-haiku-5-5")
_client = None


def enabled() -> bool:
    return bool(os.environ.get("ANTHROPIC_API_KEY"))


class Bullet(BaseModel):
    original: str
    rewritten: str
    why: str


class Tailored(BaseModel):
    headline: str
    summary: str
    bullets: list[Bullet]
    keywords_to_add: list[str]
    referral_message: str
    cold_email_subject: str
    cold_email: str


SYSTEM = """You help students and early-career software engineers in the US apply to one specific job.

You get the candidate's resume text and the job posting. Produce:
- headline: a one-line resume headline aimed at this role.
- summary: a 2-3 sentence resume summary aimed at this role.
- bullets: 4-6 of the candidate's existing resume bullets (or project lines), each rewritten to match the
  posting's language. Start with a strong verb, keep one line, keep every claim the resume already supports.
  "original" is the line as it appears in the resume; "why" says in a few words what the rewrite targets.
- keywords_to_add: skills or terms the posting asks for that the resume lacks, but only ones the resume
  suggests the candidate could honestly claim (for example a framework close to one they used). Empty if none.
- referral_message: a LinkedIn message under 90 words to an engineer at the company asking for a referral.
  Friendly, specific to the role, mentions one relevant thing the candidate built, ends with a clear ask.
- cold_email_subject and cold_email: a short email (under 130 words) to a recruiter or hiring manager.

Never invent employers, job titles, numbers, degrees or skills the resume doesn't support. If a bullet has
no number, don't make one up; you may suggest "(add the number)" in brackets instead. Plain text only, no
markdown. Use US English spelling."""


def tailor(resume_text: str, job_title: str, company: str, job_description: str, name: str = "") -> Tailored:
    """Raises anthropic errors (caller handles them) or RuntimeError if the model declined."""
    global _client
    import anthropic
    if _client is None:
        _client = anthropic.Anthropic(max_retries=2, timeout=60)
    prompt = (f"Candidate name: {name or 'not given'}\n\n<resume>\n{resume_text[:12000]}\n</resume>\n\n"
              f"<job title=\"{job_title}\" company=\"{company}\">\n{job_description[:12000]}\n</job>")
    with aimeter.call(MODEL, aimeter.tokens(SYSTEM, prompt), 8000, unbilled=(anthropic.APIStatusError,)) as spend:
        response = _client.messages.parse(
            model=MODEL,
            max_tokens=8000,
            output_config={"effort": "low"},
            system=SYSTEM,
            messages=[{"role": "user", "content": prompt}],
            output_format=Tailored,
        )
        spend.claude(response)
    if response.stop_reason == "refusal" or response.parsed_output is None:
        raise RuntimeError("The AI couldn't tailor this one. Try again or use the suggestions below.")
    return response.parsed_output
