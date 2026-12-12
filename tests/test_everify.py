"""E-Verify enrollment: the build's reading and matching, and what the site does with a record.

    python tests/test_everify.py      (or: python -m pytest tests)
"""
import csv
import os
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
_tmp = tempfile.mkdtemp(prefix="oo-test-")
os.environ.update(DB_PATH=os.path.join(_tmp, "test.db"), DISABLE_SCHEDULER="1")

import everify  # noqa: E402
import everify_build  # noqa: E402
import everify_data  # noqa: E402

ROWS = [  # Employer, Doing Business As, Account Status, Date Enrolled, Date Terminated, Workforce Size
    ["Stripe, Inc.", "", "Open", "03/14/2016", "", "1,000 to 2,499"],
    ["Stripe, Inc.", "", "Open", "07/01/2019", "", "1,000 to 2,499"],      # a second account: the earlier date counts
    ["Maplebear Inc.", "Instacart", "Open", "01/05/2015", "", "1,000 to 2,499"],
    ["Target Media Partners LLC", "", "Open", "02/02/2020", "", "20 to 99"],   # a namesake, not Target
    ["Lyft, Inc.", "", "Closed", "05/05/2014", "06/30/2021", "1,000 to 2,499"],  # closed: not enrolled now
    ["Plaid Inc.", "Null", "Open", "", "", "500 to 999"],                   # no date given
    ["Stryder Corp", "Handshake", "Open", "08/30/2022", "", "500 to 999"],  # Handshake files under another name
    ["Aimtron System LLC", "Target Corporation", "Open", "01/01/2017", "", "20 to 99"],  # someone else's trade name
]


def _accounts():
    f = Path(_tmp) / "ev.csv"
    with open(f, "w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(everify_build.COLS)
        w.writerows(ROWS)
    accounts, seen = everify_build.read(f)
    assert seen == len(ROWS)
    return accounts


def test_open_accounts_match_by_legal_or_trade_name_and_keep_the_first_enrollment():
    out, missing = everify_build.match(_accounts(), ["Stripe", "Instacart", "Target", "Lyft", "Plaid", "Figma", "Handshake"])
    assert out["handshake"]["legal_names"] == ["Stryder Corp"]
    assert out["stripe"]["since"] == "2016-03-14"
    assert out["stripe"]["legal_names"] == ["Stripe, Inc."]
    assert out["instacart"]["legal_names"] == ["Maplebear Inc."]
    assert out["plaid"]["since"] == ""
    # Target Media isn't Target, and a firm trading as "Target Corporation" isn't either; Lyft's account is closed
    assert sorted(missing) == ["Figma", "Lyft", "Target"]


def test_a_record_needs_an_employer_that_can_be_told_apart():
    name = next(v["name"] for v in everify_data.DATA.values())
    own = SimpleNamespace(company=name, source="Greenhouse")
    assert everify.for_job(own) == everify.record(name) is not None
    assert everify.record("A Company We Have Never Heard Of") is None
    ambiguous = SimpleNamespace(company="Ramp", source="LinkedIn")   # h1b.AMBIGUOUS from an aggregator
    assert everify.for_job(ambiguous) is None


def test_the_data_was_built_from_the_whole_list():
    assert everify_data.SOURCE.startswith("https://www.e-verify.gov/")
    assert len(everify_data.DATA) > 50
    assert all(v["since"] == "" or v["since"][:2] in ("19", "20") for v in everify_data.DATA.values())


if __name__ == "__main__":
    n = 0
    for k, fn in list(globals().items()):
        if k.startswith("test_") and callable(fn):
            fn()
            n += 1
            print("ok", k)
    print(f"{n} passed")
