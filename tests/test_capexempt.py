"""Cap-exempt employers: the hand-checked list, what a job carries, and the Oracle keyword search that reads them.

    python tests/test_capexempt.py      (or: python -m pytest tests)
"""
import json
import os
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.environ.update(DB_PATH=os.path.join(tempfile.mkdtemp(prefix="oo-test-"), "test.db"), DISABLE_SCHEDULER="1")

import capexempt  # noqa: E402
import companies  # noqa: E402
import sources  # noqa: E402

CFG = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))


def _board_names() -> set[str]:
    names = set()
    for k in ("greenhouse_companies", "lever_companies", "ashby_companies", "smartrecruiters_companies"):
        names |= {e.partition("|")[2] for e in CFG.get(k, [])}
    names |= {e.split("|")[3] for e in CFG.get("workday_sites", []) if e.count("|") >= 3}
    names |= {e.split("|")[4] for e in CFG.get("career_sites", []) if e.startswith("oracle|")}
    return names


def test_every_listed_employer_has_a_board_we_read():
    """The list names employers by the company name their jobs arrive under; a typo would label nothing."""
    missing = set(capexempt.EMPLOYERS) - _board_names()
    assert not missing, missing


def test_each_entry_says_why_in_a_sentence():
    for name, (kind, why) in capexempt.EMPLOYERS.items():
        assert kind in capexempt.LABEL, name
        assert why.endswith(".") and len(why) < 160, name


def test_a_job_is_marked_only_from_the_employers_own_board():
    own = SimpleNamespace(company="Carnegie Mellon University", source="Workday")
    assert capexempt.for_job(own)["kind"] == capexempt.UNIVERSITY
    relayed = SimpleNamespace(company="Carnegie Mellon University", source="LinkedIn")
    assert capexempt.for_job(relayed) is None
    assert capexempt.record("Stripe") is None and capexempt.record("") is None
    assert companies.category("Ai2") == "Universities & research"
    assert companies.category("Stripe") != "Universities & research"


def test_an_oracle_site_marked_search_is_asked_for_tech_words_and_counts_as_partial():
    asked = []

    def fake_get(url, as_json=False):
        asked.append(url)
        n = len(asked)
        job_id = "1" if n == 2 else str(n)   # the second search finds the first one's job again
        return {"items": [{"TotalJobsCount": 1, "requisitionList": [
            {"Id": job_id, "Title": "Software Engineer", "PrimaryLocation": "Nashville, TN"}]}]}

    real = sources.get
    sources.get = fake_get
    try:
        jobs = sources.oracle_hcm("ecsr.fa.us2.oraclecloud.com|CX_1|United States|Vanderbilt University|search")
        whole = sources.oracle_hcm("ecsr.fa.us2.oraclecloud.com|CX_1|United States|Vanderbilt University")
    finally:
        sources.get = real
    searched = asked[:len(sources.WORKDAY_QUERIES)]
    assert all("keyword=" in u for u in searched), searched
    assert len(jobs) == len(sources.WORKDAY_QUERIES) - 1   # a job two searches find is listed once
    assert {j.company for j in jobs} == {"Vanderbilt University"}
    assert not jobs.complete                               # a keyword search never reads the whole site
    assert "keyword=" not in asked[-1] and whole.complete


if __name__ == "__main__":
    n = 0
    for k, fn in list(globals().items()):
        if k.startswith("test_") and callable(fn):
            fn()
            n += 1
            print("ok", k)
    print(f"{n} passed")
