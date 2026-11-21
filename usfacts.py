"""Two things US postings state in their own words, read so people can filter on them: visa sponsorship and pay.

sponsorship() reads the posting's text, never the company's reputation: "we are unable to sponsor" on this job means
no, whatever the company did last year. Most postings say nothing, and that is shown as not stated, not as a guess.

pay() reads the pay range that California, Colorado, New York, Washington and other states require postings to show
("$120,000 - $150,000", "$45-$60/hour"), so a job can be shown with its range.
"""
import re

_NEG = r"(?:unable|not able|cannot|can ?not|can't|will not|won't|do not|does not|don't|doesn't|are not|is not|not)"
_NO = re.compile(
    rf"\b{_NEG}\s+(?:be\s+)?(?:able\s+to\s+)?(?:currently\s+)?(?:to\s+)?(?:provide|offer|support|consider|accept)?\s*"
    rf"(?:any\s+)?(?:visa|immigration|employment|work\s+(?:visa|authorization)|h-?1b)?\s*sponsor"
    r"|\bsponsorship\s+(?:is\s+|will\s+)?not\s+(?:be\s+)?(?:available|provided|offered|possible|considered)"
    r"|\bwithout\s+(?:the\s+)?(?:need\s+(?:for|of)\s+|requiring\s+)?(?:current\s+or\s+future\s+|future\s+)?"
    r"(?:visa\s+|employment\s+|immigration\s+|employer\s+)?sponsorship"
    r"|\bnot\s+eligible\s+for\s+(?:visa\s+|immigration\s+)?sponsorship"
    r"|\bno\s+(?:visa\s+|h-?1b\s+|immigration\s+)?sponsorship"
    r"|\bnot\s+(?:offering|providing)\s+(?:visa\s+|immigration\s+)?sponsorship", re.I)
_CITIZEN = re.compile(
    r"\bu\.?\s?s\.?\s+citizen(?:ship)?\s+(?:is\s+)?(?:required|only)"
    r"|\bmust\s+(?:be|hold)\s+(?:a\s+)?u\.?\s?s\.?\s+citizen"
    r"|\b(?:active|current|ability\s+to\s+obtain(?:\s+and\s+maintain)?\s+an?)\s+(?:(?:dod|us|u\.s\.)\s+)?"
    r"(?:(?:secret|top\s+secret|ts/sci)(?:\s+security)?|security)\s+clearance"
    r"|\bclearance\s+(?:is\s+)?required"
    r"|\bitar\b|\bu\.?s\.?\s+persons?\b", re.I)
_YES = re.compile(
    r"\b(?:visa|h-?1b|immigration|employment)\s+sponsorship\s+(?:is\s+)?(?:available|provided|offered|possible)"
    r"|\b(?:will|can|able\s+to|happy\s+to|willing\s+to|we)\s+sponsor\b"
    r"|\bsponsorship\s+(?:is\s+)?available"
    r"|\boffers?\s+(?:visa\s+|h-?1b\s+)?sponsorship"
    r"|\bopen\s+to\s+sponsor(?:ing|ship)?", re.I)


_CUES = re.compile(r"sponsor|citizen|clearance|itar\b|u\.?s\.? persons?", re.I)


def sponsorship(text: str) -> str:
    """"no" | "citizen" | "yes" | "" (the posting doesn't say). A "no" anywhere wins over a "yes" elsewhere."""
    # The patterns are slow over a whole posting, so they only read the few lines around a cue word.
    t = " … ".join(text[max(0, m.start() - 220): m.end() + 160] for m in _CUES.finditer(text or ""))
    if not t:
        return ""
    if _CITIZEN.search(t):
        return "citizen"
    if _NO.search(t):
        return "no"
    if _YES.search(t):
        return "yes"
    return ""


_AMT = r"\$\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s?([kK])?(?:\.\d{2})?"
_RANGE = re.compile(_AMT + r"\s*(?:usd)?\s*(?:-|–|—|to)\s*(?:usd\s*)?" + _AMT + r"(?:\s*(?:usd))?"
                    r"(?:\s*(?:/|per|an?)\s*(hour|hr|year|yr|annum|annually))?", re.I)
_SINGLE_HOURLY = re.compile(_AMT + r"\s*(?:/|per|an?)\s*(hour|hr)\b", re.I)


def _num(v: str, k: str) -> float:
    n = float(v.replace(",", ""))
    return n * 1000 if k else n


def _fmt(n: float) -> str:
    return f"${n / 1000:.0f}K" if n >= 1000 else f"${n:g}"


def pay(text: str) -> str:
    """The pay range a posting states, short: "$120K–$150K" a year or "$45–$60/hr". Empty when it states none."""
    for m in _RANGE.finditer(text or ""):
        lo, hi = _num(m.group(1), m.group(2)), _num(m.group(3), m.group(4))
        unit = (m.group(5) or "").lower()
        if hi < lo:
            continue
        if unit in ("hour", "hr") or (not unit and 10 <= lo < 300 and hi < 300):
            return f"${lo:g}–${hi:g}/hr"
        if 20_000 <= lo <= 1_000_000 and hi <= 2_000_000:
            return f"{_fmt(lo)}–{_fmt(hi)}"
    m = _SINGLE_HOURLY.search(text or "")
    if m and 10 <= _num(m.group(1), m.group(2)) < 300:
        return f"${_num(m.group(1), m.group(2)):g}/hr"
    return ""
