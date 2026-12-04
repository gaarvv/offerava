"""A company's H-1B record from USCIS's Employer Data Hub (h1b_data.py, built by tools/h1b_build.py).

This is history, not a promise: it says how many H-1B petitions USCIS approved for the employer in a fiscal year, not
whether a given posting will sponsor. The posting's own words (usfacts.py) stay the first answer; this sits beside them.
No record means we found none under the names we match, never "this company doesn't sponsor".
"""
import companies
import h1b_data

SOURCE = h1b_data.SOURCE
LATEST_FY = h1b_data.LATEST_FY
# the years a record can come from: record() falls back to an earlier year when the latest has no approvals
SPAN = "–".join(str(y) for y in sorted({min(h1b_data.YEARS), max(h1b_data.YEARS)}))


def record(company: str) -> dict | None:
    """The latest fiscal year with any approvals: {"fy", "new", "cont", "prev_new"} or None.
    new = initial approvals (a new hire on H-1B, the step after OPT for most new grads); cont = extensions and transfers."""
    r = h1b_data.DATA.get(companies.key(company or ""))
    if not r:
        return None
    for fy in sorted(r["years"], reverse=True):
        y = r["years"][fy]
        if y["new"] or y["continuing"]:
            prev = r["years"].get(str(int(fy) - 1), {})
            return {"fy": int(fy), "new": y["new"], "cont": y["continuing"], "prev_new": prev.get("new")}
    return None


# Names that are also everyday words or other businesses' names. A job board aggregator's "Mercury" or "Target" may be a
# different employer, so these only take the record when the job comes from the company's own careers board.
AMBIGUOUS = {"bandwidth", "blend", "block", "box", "cadence", "column", "continental", "dave", "glean", "harness", "hex",
             "hopper", "materialize", "mercury", "notion", "outreach", "ramp", "render", "target", "temporal", "toast",
             "tonal", "upgrade", "visa", "wise", "astronomer", "writer", "modal", "harvey", "sanity", "ro", "cursor", "carta", "sardine", "persona",
             "attentive"}
# feeds that relay other sites' postings under whatever employer name they were given (livesearch.LIVE_SOURCES and
# the remote boards); every other source is a company's own careers board
AGGREGATORS = {"LinkedIn", "Hirist", "Instahyre", "Internshala", "JSearch", "Adzuna", "RemoteOK", "Remotive"}


def trusted(job) -> bool:
    """Is this job's employer the one the record belongs to? Always, unless the name is ambiguous and an aggregator
    supplied it."""
    return companies.key(job.company or "") not in AMBIGUOUS or job.source not in AGGREGATORS


def for_job(job) -> dict | None:
    """record() for one posting, or None when its employer can't be told apart from a namesake."""
    return record(job.company) if trusted(job) else None


def full(company: str) -> dict | None:
    """Every year we have, for a company page: name, legal names, and per-year approvals and denials."""
    r = h1b_data.DATA.get(companies.key(company or ""))
    if not r or not any(y["new"] or y["continuing"] for y in r["years"].values()):
        return None
    return {"name": r["name"], "legal_names": r["legal_names"],
            "years": [{"fy": int(fy), **y} for fy, y in sorted(r["years"].items(), reverse=True)]}


def ranked(min_new: int = 1) -> list[dict]:
    """Companies with new approvals in their latest year, most first: the 'who sponsors' list."""
    out = []
    for r in h1b_data.DATA.values():
        rec = record(r["name"])
        if rec and rec["new"] >= min_new:
            out.append({"name": r["name"], **rec})
    return sorted(out, key=lambda x: (-x["new"], x["name"].lower()))
