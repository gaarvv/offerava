"""Build h1b_data.py: each company's approved H-1B petitions, from USCIS's public H-1B Employer Data Hub.

    python tools/h1b_build.py <folder with h1b_datahubexport-YYYY.csv files> [--review]

Source: https://www.uscis.gov/archive/h-1b-employer-data-hub-files (one CSV per fiscal year; FY2023 is the newest the
archive publishes as a file). Columns used: Employer, Initial Approval (new H-1B employment, the number that matters to
someone being hired), Continuing Approval (extensions and transfers), and the two denial columns.

Matching a company to USCIS's legal names is the risky part: a wrong match would put a false number on screen. Rules:
  1. exact match after normalizing (case, punctuation, legal suffixes such as INC, LLC, CORP);
  2. or the company's name followed only by corporate words (AMAZON COM SERVICES, GOOGLE LLC, META PLATFORMS);
  3. or a hand-checked alias in ALIASES (SpaceX is SPACE EXPLORATION TECHNOLOGIES).
Anything else is left unmatched. --review prints every company's matched legal names to check by eye.
"""
import csv
import json
import re
import sqlite3
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import companies  # noqa: E402

SUFFIX = {"INC", "LLC", "L L C", "CORP", "CORPORATION", "CO", "COMPANY", "LTD", "LIMITED", "LP", "LLP", "PLC", "PC",
          "NA", "N A", "THE", "INCORPORATED", "PBC", "SPC"}
# words that may follow a company's own name in one of its legal entities
CORPORATE = {"COM", "SERVICES", "SERVICE", "WEB", "TECHNOLOGIES", "TECHNOLOGY", "PLATFORMS", "LABS", "LAB", "SYSTEMS",
             "SOFTWARE", "INTERACTIVE", "AMERICA", "AMERICAS", "NORTH", "USA", "US", "U", "S", "INTERNATIONAL", "GROUP",
             "HOLDINGS", "HOLDING", "OPERATIONS", "OPERATING", "DATA", "DIGITAL", "GLOBAL", "INC", "LLC", "CORP", "CO",
             "AND", "ENTERPRISES", "ENTERPRISE", "SOLUTIONS", "RESEARCH", "DEVELOPMENT", "CENTER", "MOBILITY",
             "PAYMENTS", "FINANCIAL", "CAPITAL", "BANK", "SECURITIES", "INNOVATIONS", "AI", "CLOUD", "DEVICES",
             "COMMERCE", "MEDIA", "STUDIOS", "NETWORKS", "INFORMATION", "DESIGN", "ROBOTICS", "INVESTMENTS"}
# company (as it appears on the site) -> legal-name prefixes, checked by hand. Prefix = normalized legal name start.
ALIASES = {
    "SpaceX": ["SPACE EXPLORATION TECHNOLOGIES"],
    "Meta": ["META PLATFORMS", "FACEBOOK"],
    "Google": ["GOOGLE"],
    "Waymo": ["WAYMO"],
    "HPE": ["HEWLETT PACKARD ENTERPRISE"],
    "JPMorgan Chase": ["JPMORGAN CHASE"],
    "DoorDash USA": ["DOORDASH"],
    "Rocket Lab Corporation": ["ROCKET LAB USA"],
    "Lucid Motors": ["LUCID USA", "LUCID MOTORS"],
    "Twitch": ["TWITCH INTERACTIVE"],
    "Morgan Stanley": ["MORGAN STANLEY"],
    "Goldman Sachs": ["GOLDMAN SACHS"],
    "Bank of America": ["BANK OF AMERICA"],
    "Capital One": ["CAPITAL ONE"],
    "Applied Materials": ["APPLIED MATERIALS"],
    # generic names that collide with other businesses: only the right entity, or none when it can't be told apart
    "Mercury": ["MERCURY TECHNOLOGIES"], "Wise": ["WISE US"], "Ramp": ["RAMP BUSINESS"], "Micron": ["MICRON TECHNOLOGY"],
    "Public": [], "Sierra": [], "Magic": [], "Vast": [], "Headway": [], "Cognition": [], "Current": [], "Factory": [],
    "Cadence": ["CADENCE DESIGN SYSTEMS"], "Citi": ["CITIBANK", "CITIGROUP TECHNOLOGY", "CITIGROUP GLOBAL MARKETS"],
    "Continental": ["CONTINENTAL AUTOMOTIVE SYSTEMS"],
    "Adobe": ["=ADOBE", "ADOBE SYSTEMS"], "Cohere": ["COHERE US"], "Peloton": ["PELOTON INTERACTIVE"], "Tempo": [],
    "Amazon": ["AMAZON COM SERVICES", "AMAZON WEB SERVICES", "AMAZON DEVELOPMENT CENTER", "AMAZON DATA SERVICES",
               "AMAZON TECHNOLOGIES", "AMAZON COM", "AMAZON FULFILLMENT", "AMAZON ADVERTISING", "AMAZON PAYMENTS"],
    "Apple": ["=APPLE"],
    "Microsoft": ["MICROSOFT"],
    "IBM": ["IBM", "INTERNATIONAL BUSINESS MACHINES"],
    "Oracle": ["ORACLE AMERICA", "ORACLE FINANCIAL SERVICES SOFTWARE"],
    "Salesforce": ["SALESFORCE", "SALESFORCE COM"],
    "Nvidia": ["NVIDIA"], "NVIDIA": ["NVIDIA"],
    "AMD": ["ADVANCED MICRO DEVICES"],
    "Intel": ["INTEL"],
    "Qualcomm": ["QUALCOMM TECHNOLOGIES", "QUALCOMM"],
    "Cisco": ["CISCO SYSTEMS"],
    "Uber": ["UBER TECHNOLOGIES"],
    "Lyft": ["LYFT"],
    "Airbnb": ["AIRBNB"],
    "LinkedIn": ["LINKEDIN"],
    "eBay": ["EBAY"],
    "PayPal": ["PAYPAL"],
    "Block": ["=BLOCK", "=SQUARE", "SQUARE CAPITAL", "SQUARE INTERNATIONAL"],
    "Snap": ["SNAP"],
    "Pinterest": ["PINTEREST"],
    "Netflix": ["NETFLIX"],
    "Tesla": ["TESLA"],
    "Visa": ["VISA U S A", "VISA TECHNOLOGY AND OPERATIONS", "VISA USA"],
    "Mastercard": ["MASTERCARD INTERNATIONAL", "MASTERCARD"],
    "Walmart": ["WALMART"],
    "Target": ["TARGET ENTERPRISE", "=TARGET", "TARGET BRANDS", "TARGET GENERAL MERCHANDISE"],
    "Deloitte": ["DELOITTE CONSULTING", "DELOITTE"],
    "Accenture": ["ACCENTURE"],
    "Boeing": ["BOEING"],
    "ServiceNow": ["SERVICENOW"],
    "Workday": ["WORKDAY"],
    "Snowflake": ["SNOWFLAKE"],
    "Databricks": ["DATABRICKS"],
}
# legal names that share a prefix with a company but are a different business
EXCLUDE = {"TARGET": {"TARGET MEDIA", "TARGET HOSPITALITY", "TARGET LOGISTICS"}, "APPLE": {"APPLE LEISURE",
           "APPLE HOSPITALITY", "APPLE BANK"}, "BLOCK": {"BLOCK AND", "BLOCK ENGINEERING"}, "VISA": {"VISA CONSULTING"},
           "SNAP": {"SNAP ON", "SNAP FINANCE", "SNAP KITCHEN"}, "ORACLE": set()}


def norm(name: str) -> str:
    s = re.sub(r"&", " AND ", (name or "").upper())
    s = re.sub(r"[^A-Z0-9]+", " ", s).strip()
    words = s.split()
    while words and words[-1] in SUFFIX:
        words.pop()
    while words and words[0] == "THE":
        words.pop(0)
    return " ".join(words)


def site_companies() -> list[str]:
    names = {n for n, _, _ in companies.DIRECTORY}
    db = ROOT / "data" / "us.db"
    if db.exists():
        names |= {r[0] for r in sqlite3.connect(db).execute("select distinct company from jobs") if r[0]}
    return sorted(names)


def matches(company: str, employer: str) -> bool:
    for ex in EXCLUDE.get(norm(company), ()):
        if employer.startswith(ex):
            return False
    for pre in ALIASES.get(company, ()):
        if pre.startswith("="):          # "=NAME": that exact legal name only
            if employer == pre[1:]:
                return True
        elif employer == pre or employer.startswith(pre + " "):
            return True
    if company in ALIASES:
        return False   # a hand-checked company matches only its aliases
    c = norm(company)
    if not c or len(c) < 3:
        return False
    if employer == c:
        return True
    if employer.startswith(c + " "):
        rest = employer[len(c) + 1:].split()
        return all(w in CORPORATE for w in rest)
    return False


def _check_aliases() -> None:
    """A dict literal keeps the last of two equal keys without a word, which once undid Adobe's exact match."""
    import ast
    tree = ast.parse(Path(__file__).read_text(encoding="utf-8"))
    node = next(n.value for n in tree.body if isinstance(n, ast.Assign) and getattr(n.targets[0], "id", "") == "ALIASES")
    keys = [k.value for k in node.keys]
    dup = sorted({k for k in keys if keys.count(k) > 1})
    if dup:
        raise SystemExit(f"ALIASES lists these companies twice: {', '.join(dup)}")


def build(folder: Path, review: bool):
    _check_aliases()
    years = {}
    for f in sorted(folder.glob("*.csv")):
        m = re.search(r"(20\d\d)", f.name)
        if m:
            if int(m.group(1)) in years:
                raise SystemExit(f"two files for FY{m.group(1)}: {years[int(m.group(1))].name} and {f.name}")
            years[int(m.group(1))] = f
    if not years:
        raise SystemExit(f"no h1b_datahubexport-YYYY.csv files in {folder}")
    emp = defaultdict(lambda: defaultdict(lambda: [0, 0, 0, 0]))   # employer -> year -> [ia, id, ca, cd]
    totals = {}
    for y, f in years.items():
        with open(f, newline="", encoding="utf-8-sig", errors="replace") as fh:
            for r in csv.DictReader(fh):
                n = norm(r.get("Employer") or r.get("Employer (Petitioner) Name") or "")
                if not n:
                    continue
                v = emp[n][y]
                for i, col in enumerate(("Initial Approval", "Initial Denial", "Continuing Approval", "Continuing Denial")):
                    try:
                        v[i] += int(str(r.get(col, "0")).replace(",", "") or 0)
                    except ValueError:
                        pass
        totals[y] = sum(v[y][0] for v in emp.values() if y in v)
    # a file published part-way through a fiscal year (FY2023's has about a quarter of a year's approvals) would make
    # every company look as if it stopped sponsoring: keep only years with at least half the best year's approvals
    best = max(totals.values())
    for y in sorted(totals):
        if totals[y] < best / 2:
            print(f"skipping FY{y}: {totals[y]:,} new approvals against {best:,} in a full year (a partial file)")
            del years[y]
            for v in emp.values():
                v.pop(y, None)
    out, unmatched = {}, []
    names = list(emp)
    for company in site_companies():
        hit = [e for e in names if matches(company, e)]
        if not hit:
            unmatched.append(company)
            continue
        per = {}
        for y in sorted(years):
            t = [0, 0, 0, 0]
            for e in hit:
                for i, v in enumerate(emp[e].get(y, (0, 0, 0, 0))):
                    t[i] += v
            per[y] = {"new": t[0], "new_denied": t[1], "continuing": t[2], "continuing_denied": t[3]}
        if not any(p["new"] + p["continuing"] for p in per.values()):
            unmatched.append(company)
            continue
        hit.sort(key=lambda e: -sum(emp[e][y][0] + emp[e][y][2] for y in emp[e]))
        out[companies.key(company)] = {"name": company, "years": per, "legal_names": hit[:6]}
        if review:
            last = per[max(per)]
            print(f"{company:32} FY{max(per)} new {last['new']:5}  cont {last['continuing']:5}  <- {hit[:4]}{' +' + str(len(hit) - 4) if len(hit) > 4 else ''}")
    latest = max(years)
    body = json.dumps(out, indent=0, sort_keys=True)
    (ROOT / "h1b_data.py").write_text(
        '"""Generated by tools/h1b_build.py from USCIS H-1B Employer Data Hub files (public data). Do not edit by hand.\n'
        f'Fiscal years: {", ".join(str(y) for y in sorted(years))}. Keyed by companies.key(name)."""\n'
        f"LATEST_FY = {latest}\nYEARS = {sorted(years)}\nSOURCE = \"https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub\"\n"
        f"DATA = {body}\n", encoding="utf-8")
    print(f"\n{len(out)} companies matched, {len(unmatched)} without USCIS approvals or a safe match; wrote h1b_data.py")
    if review:
        print("unmatched:", ", ".join(unmatched))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    build(Path(sys.argv[1]), "--review" in sys.argv)
