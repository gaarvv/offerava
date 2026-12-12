"""Is a company enrolled in E-Verify? From USCIS's E-Verify Employer Search (everify_data.py, built by
tools/everify_build.py).

Why an F-1 student cares: a STEM OPT extension is only allowed at an employer enrolled in E-Verify, so a student on STEM
OPT (or planning to extend) can only take jobs at these companies.

What a record means: the employer has an open E-Verify account under a legal or trade name we match. Enrollment can
cover only some of its hiring sites, so the student confirms the E-Verify company ID with the employer before the
extension (it goes on Form I-983). No record means we found none under the names we match, never "not enrolled".
"""
import companies
import everify_data
import h1b

SOURCE = everify_data.SOURCE
AS_OF = everify_data.AS_OF


def record(company: str) -> dict | None:
    """{"since": "YYYY-MM-DD" or ""} when the company is enrolled, else None."""
    r = everify_data.DATA.get(companies.key(company or ""))
    return {"since": r["since"]} if r else None


def for_job(job) -> dict | None:
    """record() for one posting, or None when its employer can't be told apart from a namesake (h1b.trusted's rule: an
    everyday-word name from a job aggregator)."""
    return record(job.company) if h1b.trusted(job) else None
