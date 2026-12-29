"""Build h1b_data.py (each company's approved H-1B petitions) and h1b_employers.tsv.gz (every employer's), from USCIS's
public H-1B Employer Data Hub.

    python tools/h1b_build.py <folder with one CSV per fiscal year, the year in its name> [--review] [--partial YYYY]

Source: USCIS's H-1B Employer Data Hub (https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub), FY2009
to the latest finished fiscal year. Each year's full crosstab downloads as CSV from its "H1B Public" sheet (note the
three spaces USCIS puts after "Fiscal Year"; the year goes in the URL):

    curl -L -o hub-2026.csv "https://bigdataanalyticspub-sb.uscis.dhs.gov/views/H1BEmployerDataHub-Final/H1BPublic.csv?Fiscal%20Year%20%20%20=2026"

That file is long: one row per employer, place and measure. "New Employment" approvals and denials are the new H-1B
hires, the number that matters to someone being hired; every other approval (continuation, change with the same or a
new employer, amended, concurrent) counts as an extension or transfer. The older archive files
(https://www.uscis.gov/archive/h-1b-employer-data-hub-files: Initial and Continuing Approval columns, to FY2023) still
read the same way. --partial YYYY leaves out a year whose file isn't a whole year yet.

Matching a company to USCIS's legal names is the risky part: a wrong match would put a false number on screen. Rules:
  1. exact match after normalizing (case, punctuation, legal suffixes such as INC, LLC, CORP);
  2. or the company's name followed only by corporate words (AMAZON COM SERVICES, GOOGLE LLC, META PLATFORMS);
  3. or a hand-checked alias in ALIASES (SpaceX is SPACE EXPLORATION TECHNOLOGIES).
Anything else is left unmatched. --review prints every company's matched legal names to check by eye.

h1b_employers.tsv.gz needs no matching: it lists each employer with an approval in these years as USCIS names it, one
line each (employers.py reads it). Two employers can share a name, so they're told apart by the last four digits of the
tax ID in the files and by state; the digits themselves are not kept.
"""
import csv
import gzip
import io
import json
import re
import sqlite3
import sys
from collections import Counter, defaultdict
from functools import lru_cache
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
    # checked against the FY2024-25 hub (2026-12-04): the main petitioner, and not the namesakes the plain rule finds
    "State Street": ["STATE STREET BANK AND TRUST"], "SoFi": ["SOCIAL FINANCE", "SOFI BANK"],
    "Bosch": ["ROBERT BOSCH", "BOSCH"], "Harness": ["=HARNESS"], "Writer": ["=WRITER"],
    "Sanity": [],  # Sanity (the CMS) files under no name we can tell apart; SANITY SOLUTIONS is another firm
    # FY2026 refresh: PERSONA AI, OUTREACH MEDIA SOLUTIONS, HEX INC DBA HEXTRONICS, ATTENTIVE INC and THE CITADEL (the
    # college) are namesakes; FIN INNOVATIONS can't be tied to any Fin we list
    "Persona": ["PERSONA IDENTITIES"], "Outreach": ["=OUTREACH"], "Hex": ["HEX TECHNOLOGIES"], "Fin": [],
    "Attentive": ["ATTENTIVE MOBILE"],
    "Citadel": ["CITADEL AMERICAS SERVICES", "CITADEL ENTERPRISE AMERICAS SERVICES", "CITADEL SECURITIES AMERICAS"],
    # companies that file under a different legal name (checked against the FY2022-26 hub, 2026-12-04)
    "Robinhood": ["ROBINHOOD MARKETS"], "Instacart": ["MAPLEBEAR"], "Cursor": ["ANYSPHERE"], "Sentry": ["FUNCTIONAL SOFTWARE"],
    "HackerRank": ["INTERVIEWSTREET"], "Gopuff": ["GOBRANDS"], "EarnIn": ["ACTIVEHOURS"], "1Password": ["AGILEBITS"],
    "Carta": ["ESHARES"], "Elastic": ["ELASTICSEARCH"], "Elevenlabs": ["ELEVEN LABS"], "Together AI": ["TOGETHER COMPUTER"],
    "CircleCI": ["CIRCLE INTERNET SERVICES"], "NielsenIQ": ["NIELSEN CONSUMER"], "Observe.AI": ["OBSERVEAI"],
    "Sardine": ["SARDINEAI"], "Motional": ["MOTIONAL AD"], "Acorns": ["ACORNS GROW"], "Faire": ["FAIRE WHOLESALE"],
    "BlackRock": ["BLACKROCK"], "Marvell": ["MARVELL SEMICONDUCTOR"], "FIS": ["FIS MANAGEMENT SERVICES"], "HP": ["=HP"],
    "Lowe's": ["LOWES COMPANIES", "LOWE S COMPANIES"], "Warner Bros. Discovery": ["WARNER BROS"],
    "Oscar Health": ["OSCAR INSURANCE", "OSCAR HEALTH"], "Ro": ["ROMAN HEALTH VENTURES"], "ŌURA": ["OURARING"],
    "Cresta": ["CRESTA INTELLIGENCE"],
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
    # universities and research institutes (cap-exempt, capexempt.py), checked against the FY2025-26 hub (2026-12-14)
    "Carnegie Mellon University": ["=CARNEGIE MELLON UNIVERSITY"],
    # the SEI's staff are CMU employees, but many of its roles need a US clearance: CMU's record would mislead there
    "CMU Software Engineering Institute": [],
    "University of Maryland": ["=UNIVERSITY OF MARYLAND", "UNIVERSITY OF MARYLAND COLLEGE PARK"],  # not its medical system
    "WashU": ["WASHINGTON UNIVERSITY IN ST LOUIS"],   # not George Washington, Western Washington, ...
    "HHMI": ["HOWARD HUGHES MEDICAL INSTITUTE"],      # not HOWARD HUGHES MANAGEMENT (real estate)
    # the system and its two founding hospitals, all hiring through the one careers site
    "Mass General Brigham": ["MASS GENERAL BRIGHAM", "BRIGHAM AND WOMENS HOSPITAL", "MASSACHUSETTS GENERAL HOSPITAL"],
    "Memorial Sloan Kettering": ["MEMORIAL SLOAN KETTERING"],
    "Vanderbilt University": ["=VANDERBILT UNIVERSITY"],   # Vanderbilt University Medical Center is its own employer
    "Ai2": ["ALLEN INSTITUTE FOR ARTIFICIAL"],         # the plain ALLEN INSTITUTE is the other Allen research nonprofit
    "Arc Institute": ["ARC RESEARCH INSTITUTE"],       # files as ARC RESEARCH INSTITUTE DBA ARC INSTITUTE
    # boards added to config.json since the last build (checked 2026-12-14): LINEAR LABS is an electric-motor maker, not
    # Linear (linear.app); GRAB TECHNOLOGY can't be tied to Grab; the site's Zeta is the banking-software company
    # (jobs.lever.co/zeta), and ZETA GLOBAL is the marketing one
    "Linear": [], "Grab": [], "Zeta": [],
    # PwC US files under its member firms; PWC US GROUP alone was a tenth of it
    "PwC": ["PRICEWATERHOUSECOOPERS", "PWC ADVISORY SERVICES", "PWC US", "PWC PRODUCT SALES"],
    "Baker Hughes": ["BAKER HUGHES"],                  # BAKER HUGHES COMPANY, OILFIELD OPERATIONS, HOLDINGS
}
# legal names that share a prefix with a company but are a different business
EXCLUDE = {"TARGET": {"TARGET MEDIA", "TARGET HOSPITALITY", "TARGET LOGISTICS"}, "APPLE": {"APPLE LEISURE",
           "APPLE HOSPITALITY", "APPLE BANK"}, "BLOCK": {"BLOCK AND", "BLOCK ENGINEERING"}, "VISA": {"VISA CONSULTING"},
           "SNAP": {"SNAP ON", "SNAP FINANCE", "SNAP KITCHEN"}, "ORACLE": set()}


@lru_cache(maxsize=None)  # the same employer appears on many rows of every file
def norm(name: str) -> str:
    s = re.sub(r"&", " AND ", (name or "").upper())
    s = re.sub(r"[^A-Z0-9]+", " ", s).strip()
    # "ANTHROPIC PBC DBA ANTHROPIC INC", "BOEING DIGITAL SOLUTIONS INC D B A JEPPESEN": the legal name is the part before
    # the trade name
    s = re.split(r"\b(?:DBA|D B A)\b", s)[0].strip()
    words = s.split()
    while words and words[-1] in SUFFIX:
        words.pop()
    while words and words[0] == "THE":
        words.pop(0)
    return " ".join(words)


def site_companies() -> list[str]:
    names = {n for n, _, _ in companies.DIRECTORY}
    # every board in config.json, so a board added since the last local scrape is matched too
    cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
    for k in ("greenhouse_companies", "lever_companies", "ashby_companies", "workable_companies", "smartrecruiters_companies"):
        names |= {e.partition("|")[2] or e.partition("|")[0] for e in cfg.get(k, [])}
    names |= {e.split("|")[3] for e in cfg.get("workday_sites", []) if e.count("|") >= 3}
    names |= {e.split("|")[4] for e in cfg.get("career_sites", []) if e.startswith("oracle|") and e.count("|") >= 4}
    db = ROOT / "data" / "us.db"
    if db.exists():
        names |= {r[0] for r in sqlite3.connect(db).execute("select distinct company from jobs") if r[0]}
    try:  # one already on record stays on it, whichever machine this runs on
        import h1b_data
        names |= {r["name"] for r in h1b_data.DATA.values() if companies.key(r["name"]) not in {companies.key(n) for n in names}}
    except ImportError:  # the first build
        pass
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


def field(row: dict, *starts: str) -> str:
    """The first column whose name starts with one of these; USCIS pads some headers and renames others between years."""
    for start in starts:
        for k, v in row.items():
            if k and k.strip().startswith(start):
                return (v or "").strip()
    return ""


# words a legal name keeps in capitals, or writes its own way, when the rest is put in title case
KEEP = {"LLC", "LLP", "LP", "PC", "PA", "PLLC", "PLC", "USA", "US", "NA", "IT", "II", "III", "IV", "AI", "MD", "DDS", "DMD", "IBM", "HP",
        "NYC", "NY", "NJ", "TX", "UC", "SAP", "AT&T", "CVS", "UPS", "GE", "BMW", "KPMG", "HCL", "NTT", "TCS", "LTI", "EY", "RSM",
        "BNP", "HSBC", "UBS", "SUNY", "CUNY", "UCLA", "USC", "MIT", "3M", "PNC", "TD", "AMD", "NXP", "ASML", "TSMC", "LG", "DBA"}
OWN = {"INC": "Inc", "CORP": "Corp", "CO": "Co", "LTD": "Ltd", "PVT": "Pvt", "PBC": "PBC", "AND": "and", "OF": "of", "THE": "the",
       "FOR": "for", "AT": "at", "IN": "in", "ON": "on", "DE": "de"}


def nice(name: str) -> str:
    """INFOSYS LIMITED -> Infosys Limited. The files are all capitals; this only changes case and spacing."""
    out = []
    for i, w in enumerate(re.sub(r"\s+", " ", name).strip(" ,.").split(" ")):
        bare = w.strip(",.()").upper()
        if bare in KEEP or re.fullmatch(r"(?:[A-Z]\.){2,}", w) or (re.search(r"\d", bare) and len(bare) < 5):
            out.append(w.upper())
        elif bare in OWN and (i or bare not in ("THE", "OF", "AT", "IN", "ON", "FOR", "AND", "DE")):
            out.append(w.upper().replace(bare, OWN[bare]))
        elif len(bare) <= 4 and bare.isalpha() and not re.search(r"[AEIOUY]", bare):  # no vowel: initials, not a word
            out.append(w.upper())
        else:
            out.append(re.sub(r"[A-Za-z]+('S\b)?", lambda m: m.group(0)[0].upper() + m.group(0)[1:].lower(), w))
    return " ".join(out)


INDUSTRY = {"54": "Professional and technical services", "31": "Manufacturing", "62": "Health care", "52": "Finance and insurance",
            "51": "Information and software", "61": "Education", "42": "Wholesale trade", "23": "Construction", "44": "Retail",
            "56": "Business support services", "81": "Other services", "53": "Real estate", "48": "Transport and warehousing",
            "72": "Hotels and restaurants", "22": "Utilities", "92": "Public administration", "71": "Arts and recreation",
            "55": "Company management", "21": "Mining, oil and gas", "11": "Farming and forestry"}


def write_directory(people: dict, years: list[int], brands: dict[str, str]) -> None:
    """One line per employer: name, trade name, city, state, industry, the company on the site it belongs to, then new and
    continuing approvals for each year. Most new approvals in the latest years first."""
    # One employer's petitions can carry a mistyped tax ID (Infosys has five), so the same name in the same state is one
    # employer; the same name in another state with another tax ID is somebody else.
    merged: dict = {}
    for (legal, _), p in people.items():
        state = p["places"].most_common(1)[0][0][1] if p["places"] else ""
        m = merged.setdefault((legal, state), {"names": Counter(), "places": Counter(), "industry": Counter(), "years": {}})
        for k in ("names", "places", "industry"):
            m[k].update(p[k])
        for y, (a, b) in p["years"].items():
            have = m["years"].get(y, (0, 0))
            m["years"][y] = (have[0] + a, have[1] + b)
    rows = []
    for (legal, _), p in merged.items():
        per = [p["years"].get(y, (0, 0)) for y in years]
        if not any(n or c for n, c in per):
            continue
        raw = p["names"].most_common(1)[0][0]
        first, _, trade = re.sub(r"\bD[ /.]?B[ /.]?A\b\.?", "\0", raw, flags=re.I).partition("\0")
        (city, state) = p["places"].most_common(1)[0][0] if p["places"] else ("", "")
        ind = p["industry"].most_common(1)[0][0] if p["industry"] else ""
        rows.append((per, [nice(first or raw), nice(trade), nice(city), state.upper(), INDUSTRY.get(ind[:2], ""), brands.get(legal, "")]))
    rows.sort(key=lambda r: ([-(n + 0) for n, _ in reversed(r[0])], -sum(c for _, c in r[0]), r[1][0]))
    buf = io.StringIO()
    buf.write("\t".join(["name", "trade", "city", "state", "industry", "company"] + [f"{k}{y}" for y in years for k in ("new", "cont")]) + "\n")
    for per, cells in rows:
        # zeros are left empty: most employers file in one or two of the years
        buf.write("\t".join([c.replace("\t", " ") for c in cells] + [str(v or "") for pair in per for v in pair]) + "\n")
    with open(ROOT / "h1b_employers.tsv.gz", "wb") as f, gzip.GzipFile("", "wb", 9, f, mtime=0) as z:  # same input, same bytes
        z.write(buf.getvalue().encode())
    print(f"{len(rows):,} employers; wrote h1b_employers.tsv.gz")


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
    people: dict = {}   # (legal name, last four of the tax ID) -> what the directory says about the employer
    totals = {}
    for y, f in years.items():
        with open(f, newline="", encoding="utf-8-sig", errors="replace") as fh:
            for r in csv.DictReader(fh):
                n = norm(r.get("Employer") or r.get("Employer (Petitioner) Name") or "")
                if not n:
                    continue
                v = emp[n][y]
                if "Measure Names" in r:  # the hub's crosstab: one measure per row
                    m = r["Measure Names"] or ""
                    i = (0 if m.startswith("New Employment") else 2) + (1 if m.endswith("Denial") else 0)
                    if m.endswith(("Approval", "Denial")):
                        try:
                            got = int(str(r.get("Measure Values") or "0").replace(",", "") or 0)
                        except ValueError:
                            continue
                        v[i] += got
                        if got and m.endswith("Approval"):
                            p = people.setdefault((n, field(r, "Tax ID").zfill(4)), {"names": Counter(), "places": Counter(), "industry": Counter(), "years": {}})
                            a, b = p["years"].get(y, (0, 0))
                            p["years"][y] = (a + got, b) if i == 0 else (a, b + got)
                            p["names"][r.get("Employer") or r.get("Employer (Petitioner) Name")] += got
                            if place := field(r, "Petitioner City"):
                                p["places"][(place, field(r, "Petitioner State"))] += got
                            if ind := field(r, "Industry"):
                                p["industry"][ind] += got
                    continue
                for i, col in enumerate(("Initial Approval", "Initial Denial", "Continuing Approval", "Continuing Denial")):
                    try:
                        v[i] += int(str(r.get(col, "0")).replace(",", "") or 0)
                    except ValueError:
                        pass
        totals[y] = sum(v[y][0] for v in emp.values() if y in v)
    # A file published part-way through a fiscal year would make every company look as if it had stopped sponsoring,
    # so a year that isn't whole yet is named with --partial and left out. A whole year can still be low (a download that
    # missed its filter, which once came back with half a year): it is flagged here for a person to check against
    # USCIS's note on the hub page, never dropped by a guess.
    best = max(totals.values())
    partial = {int(a) for a in sys.argv[sys.argv.index("--partial") + 1:][:1]} if "--partial" in sys.argv else set()
    for y in sorted(totals):
        print(f"FY{y}: {totals[y]:,} new approvals" + ("  (left out: --partial)" if y in partial else
                                                        "  (under half the best year: check it is a whole year)"
                                                        if totals[y] < best / 2 else ""))
        if y in partial:
            del years[y]
            for v in emp.values():
                v.pop(y, None)
    out, unmatched, brands = {}, [], {}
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
        for e in hit:
            brands.setdefault(e, company)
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
    write_directory(people, sorted(years), brands)
    print(f"\n{len(out)} companies matched, {len(unmatched)} without USCIS approvals or a safe match; wrote h1b_data.py")
    if review:
        print("unmatched:", ", ".join(unmatched))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    build(Path(sys.argv[1]), "--review" in sys.argv)
