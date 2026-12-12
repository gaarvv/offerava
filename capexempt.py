"""Employers that can usually file H-1B petitions outside the annual cap, so without the lottery.

Three kinds of employer are exempt from the cap (INA 214(g)(5), 8 CFR 214.2(h)(8)(iii)(F)):
  1. an institution of higher education (a university or college);
  2. a nonprofit related to or affiliated with one (a teaching hospital, a university's research partner);
  3. a nonprofit research organization or a government research organization.

The list below is checked by hand, one employer at a time; a company is never put on it from its name alone. It says
"usually" on screen: whether a role is filed cap-exempt is the employer's call (a for-profit spin-off of a university, or
a role at a hospital that isn't a nonprofit affiliate, is not), and a cap-exempt H-1B doesn't carry over to a regular
company: moving to one later goes through the lottery like anyone else.
"""
import companies
import h1b

UNIVERSITY = "university"
AFFILIATE = "affiliate"      # nonprofit affiliated with a university
RESEARCH = "research"        # nonprofit (or government) research organization

# company name as the site shows it -> (kind, why: one plain sentence shown to the student)
EMPLOYERS = {
    "Carnegie Mellon University": (UNIVERSITY, "Carnegie Mellon is a university."),
    "CMU Software Engineering Institute": (UNIVERSITY, "The Software Engineering Institute is part of Carnegie Mellon University; its staff are university employees."),
    "University of Maryland": (UNIVERSITY, "The University of Maryland is a university."),
    "WashU": (UNIVERSITY, "Washington University in St. Louis is a university."),
    "Vanderbilt University": (UNIVERSITY, "Vanderbilt is a university."),
    "Mass General Brigham": (AFFILIATE, "Mass General Brigham's hospitals are nonprofit teaching affiliates of Harvard Medical School."),
    "Memorial Sloan Kettering": (AFFILIATE, "Memorial Sloan Kettering is a nonprofit cancer center affiliated with Weill Cornell Medicine, with its own graduate school."),
    "Arc Institute": (RESEARCH, "Arc Institute is a nonprofit research organization, run with Stanford, UC Berkeley and UCSF."),
    "HHMI": (RESEARCH, "The Howard Hughes Medical Institute is a nonprofit medical research organization."),
    "Ai2": (RESEARCH, "Ai2 (the Allen Institute for AI) is a nonprofit research institute."),
}
LABEL = {UNIVERSITY: "University", AFFILIATE: "University-affiliated nonprofit", RESEARCH: "Nonprofit research institute"}
_BY_KEY = {companies.key(n): (n, k, why) for n, (k, why) in EMPLOYERS.items()}


def record(company: str) -> dict | None:
    """{"kind", "label", "why"} for an employer on the list, else None."""
    hit = _BY_KEY.get(companies.key(company or ""))
    if not hit:
        return None
    _, kind, why = hit
    return {"kind": kind, "label": LABEL[kind], "why": why}


def for_job(job) -> dict | None:
    """record() for a posting from the employer's own board. An aggregator's "University of Maryland" may be a
    contractor's listing, so only the employer's own board counts."""
    return record(job.company) if job.source not in h1b.AGGREGATORS else None
