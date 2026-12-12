"""Build everify_data.py: which companies on the site are enrolled in E-Verify, from USCIS's public employer search.

    python tools/everify_build.py fetch <out.csv>          # download every employer (about 1.3 million rows, ~10 min)
    python tools/everify_build.py build <out.csv> [--review]

Why it matters: a STEM OPT extension (the 24 extra months after the first 12 of OPT) is only allowed at an employer
enrolled in E-Verify (8 CFR 214.2(f)(10)(ii)(C)). During the extension a student can only work for an employer that is.

Source: the E-Verify Employer Search (https://www.e-verify.gov/e-verify-employer-search), a Tableau dashboard on the same
USCIS server as the H-1B hub. Its "Employer List" sheet isn't published as its own view, so it has no .csv URL; `fetch`
opens the dashboard in headless Chromium through Tableau's embedding API, widens the "Date Enrolled" filter (it shows
only this year's enrollments by default) and reads the sheet's summary data 10,000 rows at a time. USCIS refreshes the
list every quarter; rebuild then.

The list covers employers that had five or more employees when they enrolled, by the legal or "doing business as" name
they enrolled under. An enrolled employer may use E-Verify at only some of its hiring sites, so a record here means "this
employer is enrolled", never "this office is": the site says so, and says to confirm the employer's E-Verify number with
the employer before starting STEM OPT.

Matching uses the H-1B build's rules (tools/h1b_build.py: normalize, then exact, company + corporate words, or a
hand-checked alias), so a company gets a record only when one of its legal names is a safe match. Only accounts whose
status is Open count.
"""
import csv
import json
import re
import sys
from collections import defaultdict
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
import companies  # noqa: E402
import h1b_build  # noqa: E402  (norm, matches, site_companies)

SOURCE = "https://www.e-verify.gov/e-verify-employer-search"
VIEW = "https://bigdataanalyticspub-sb.uscis.dhs.gov/views/E-VerifyEmployerSearch_17259895596010/Dashboard"
COLS = ["Employer", "Doing Business As", "Account Status", "Date Enrolled", "Date Terminated", "Workforce Size"]
PAGE = 10000

# company (as on the site) -> E-Verify names, checked by hand against the list, when the H-1B build's rules or aliases
# would take a namesake. With 1.3 million employers (ten times the H-1B hub) plain names collide far more often: PLAID
# ENTERPRISES is a craft company, BOX TECHNOLOGY GROUP isn't Box, and a trade name can be anyone's (an excavation firm
# trades as BREX). Forms, as in tools/h1b_build.py: "PREFIX" (normalized name or its start, whole words), "=NAME" (that
# normalized name only) and, here only, "!LEGAL NAME" (the full legal name with its INC or LLC, upper case, punctuation
# as spaces) for when the namesake differs only in its suffix. An empty list means no safe match. A company with an alias
# here or in the H-1B build matches legal names only, never another business's trade name ("Configero dba Salesforce").
# Checked against the list of 2026-12-11.
ALIASES: dict[str, list[str]] = {
    "Abnormal": ["ABNORMAL AI"], "Applied Materials": ["=APPLIED MATERIALS"], "Bandwidth": ["BANDWIDTH COM"],
    "BlackRock": ["BLACKROCK FINANCIAL MANAGEMENT"], "Blend": ["BLEND LABS"],
    "Block": ["=BLOCK", "SQUARE INTERNATIONAL SERVICES", "SQUARE CAPITAL"],
    "Boeing": ["=BOEING", "BOEING AEROSPACE OPERATIONS", "BOEING DISTRIBUTION", "BOEING INTELLIGENCE", "BOEING ENCORE"],
    "Bosch": ["ROBERT BOSCH", "BOSCH BUILDING TECHNOLOGIES", "BOSCH SECURITY SYSTEMS", "BOSCH SOFTWARE INNOVATIONS"],
    "Box": ["!BOX INC"], "Ciena": ["!CIENA CORPORATION"], "Gartner": ["!GARTNER INC"], "Glean": ["GLEAN TECHNOLOGIES"],
    "Gusto, Inc.": ["!GUSTO INC"], "Harness": ["!HARNESS INC"], "Harvey": ["COUNSEL AI"],
    "IBM": ["!IBM CORPORATION", "INTERNATIONAL BUSINESS MACHINES"],
    "Intel": ["!INTEL CORPORATION", "INTEL CORPORATION AND INTEGRATED"], "KLA": ["!KLA", "!KLA CORPORATION"],
    "Lyft": ["!LYFT INC"], "Notion": ["NOTION LABS"], "Nuro": ["!NURO INC"], "Palantir": ["PALANTIR TECHNOLOGIES"],
    "Pinecone": ["PINECONE SYSTEMS"], "Plaid": ["!PLAID INC", "!PLAID"], "Salesforce": ["SALESFORCE COM", "!SALESFORCE INC"],
    "Snowflake": ["!SNOWFLAKE INC"], "Starburst": ["STARBURST DATA"], "Toast": ["!TOAST INC"],
    "Outreach": ["!OUTREACH INC"], "Upgrade": ["!UPGRADE"],
    "Oscar Health": ["OSCAR MANAGEMENT", "OSCAR INSURANCE"],
    # enrolled under a legal name the plain rule can't reach
    "American Express": ["AMERICAN EXPRESS TRAVEL RELATED SERVICES"], "Bloomberg": ["BLOOMBERG L P"],
    "Citi": ["=CITIGROUP"], "Visa": ["!VISA INC"], "Point72 ": ["POINT72"], "Astranis": ["ASTRANIS SPACE TECHNOLOGIES"],
    "Eightsleep": ["=EIGHT SLEEP"], "Cognition": ["COGNITION AI"], "Tonal": ["TONAL SYSTEMS"],
    "Montecarlodata": ["MONTE CARLO DATA"], "Highnote": ["HIGHNOTE PLATFORM"], "Observe.AI": ["OBSERVE AI"],
    "PwC": ["PRICEWATERHOUSECOOPERS"],
    # universities and research institutes (capexempt.py): the full name, never a short form anyone can file under
    "HHMI": ["HOWARD HUGHES MEDICAL INSTITUTE"], "WashU": ["WASHINGTON UNIVERSITY IN ST LOUIS"],
    "University of Maryland": ["UNIVERSITY OF MARYLAND COLLEGE PARK"], "Ai2": ["ALLEN INSTITUTE FOR ARTIFICIAL INTELLIGENCE"],
    "Memorial Sloan Kettering": ["MEMORIAL SLOAN KETTERING CANCER CENTER"],
    "CMU Software Engineering Institute": ["=CARNEGIE MELLON UNIVERSITY"],
    # namesakes only: Linear Labs is a motor maker; RAILWAY and GRAB TECHNOLOGY entries can't be tied to the companies
    "Linear": [], "Railway": [], "Grab": [],
    # namesakes only, or no entry we can tie to the company: Column (the bank is Column N.A.), IMC (the trading firm),
    # Brex (BREX CORP and BREX LLC aren't Brex Inc.), Hopper, Warp
    "Column": [], "IMC": [], "Brex": [], "Hopper": [], "Warp": [],
}

_EMBED = f"""<!doctype html><html><body>
<script type="module" src="https://bigdataanalyticspub-sb.uscis.dhs.gov/javascripts/api/tableau.embedding.3.latest.min.js"></script>
<script>window.ready = new Promise(r => document.addEventListener('DOMContentLoaded',
  () => document.getElementById('v').addEventListener('firstinteractive', r)));</script>
<tableau-viz id="v" src="{VIEW}" width="1200" height="1200" hide-tabs></tableau-viz>
</body></html>"""

_OPEN = """async () => {
  const el = document.getElementById('v').workbook.activeSheet.worksheets.find(w => w.name == 'Employer List');
  await el.applyRelativeDateFilterAsync('Date Enrolled', {periodType: 'years', rangeType: 'last-n', rangeN: 40});
  window.reader = await el.getSummaryDataReaderAsync(%d);
  return {total: window.reader.totalRowCount, pages: window.reader.pageCount};
}""" % PAGE

_PAGE = """async ([i, want]) => {
  const t = await window.reader.getPageAsync(i);
  const at = want.map(n => t.columns.findIndex(c => c.fieldName == n));
  return t.data.map(r => at.map(j => j < 0 ? '' : r[j].formattedValue));
}"""


def fetch(out: Path) -> None:
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page()
        pg.set_default_timeout(300_000)
        # the embedding API wants an http page; serve the wrapper from a made-up origin
        pg.route("http://everify.local/", lambda r: r.fulfill(body=_EMBED, content_type="text/html"))
        pg.goto("http://everify.local/")
        pg.evaluate("() => window.ready")
        info = pg.evaluate(_OPEN)
        print(f"{info['total']:,} employers in {info['pages']} pages", flush=True)
        rows = 0
        with open(out, "w", newline="", encoding="utf-8") as fh:
            w = csv.writer(fh)
            w.writerow(COLS)
            for i in range(info["pages"]):
                for attempt in range(4):
                    try:
                        page = pg.evaluate(_PAGE, [i, COLS])
                        break
                    except Exception as e:  # a dropped connection to the USCIS server: try the page again
                        if attempt == 3:
                            raise
                        print(f"page {i}: {e!s:.120}; retrying", flush=True)
                        pg.wait_for_timeout(5000 * (attempt + 1))
                w.writerows(page)
                rows += len(page)
                if i % 10 == 0:
                    print(f"page {i + 1}/{info['pages']}: {rows:,} rows", flush=True)
        b.close()
    if rows < info["total"] * 0.99:
        raise SystemExit(f"only {rows:,} of {info['total']:,} rows came back; run fetch again")
    print(f"wrote {rows:,} rows to {out}")


def _day(s: str) -> str:
    m = re.match(r"(\d\d)/(\d\d)/(\d{4})$", (s or "").strip())
    return f"{m.group(3)}-{m.group(1)}-{m.group(2)}" if m else ""


def full(legal: str) -> str:
    """A legal name with its suffix kept, for "!" aliases: "Plaid, Inc." -> "PLAID INC"."""
    return re.sub(r"[^A-Z0-9]+", " ", (legal or "").upper().replace("&", " AND ")).strip()


def matches(company: str, employer: str) -> bool:
    for pre in ALIASES.get(company, ()):
        if pre.startswith("!"):
            continue                   # checked against each account's full legal name in match()
        if pre.startswith("="):
            if employer == pre[1:]:
                return True
        elif employer == pre or employer.startswith(pre + " "):
            return True
    if company in ALIASES:
        return False
    return h1b_build.matches(company, employer)


def read(src: Path) -> tuple[dict, int]:
    """Open accounts by normalized name, legal and trade name both: {name: [(legal name, enrolled day, workforce, trade
    name, "legal" or "dba")]}, and the number of rows read."""
    accounts, seen = defaultdict(list), 0
    with open(src, newline="", encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            seen += 1
            if (r["Account Status"] or "").strip().lower() != "open" or (r["Date Terminated"] or "").strip():
                continue
            day = _day(r["Date Enrolled"])
            dba = (r["Doing Business As"] or "").strip()
            dba = "" if dba.lower() == "null" else dba
            legal = h1b_build.norm(r["Employer"])
            a = (r["Employer"].strip(), day, r["Workforce Size"].strip(), dba)
            if legal:
                accounts[legal].append((*a, "legal"))
            if dba and h1b_build.norm(dba) not in ("", legal):
                accounts[h1b_build.norm(dba)].append((*a, "dba"))
    return accounts, seen


def match(accounts: dict, site: list[str], review: bool = False) -> tuple[dict, list[str]]:
    """{companies.key(company): {"name", "since", "legal_names"}} for each site company with a safe match, and the rest."""
    out, unmatched = {}, []
    # every rule matches a name from its first word (a prefix, an exact name or a full legal name), so look up by that
    # word instead of testing 1.3 million names for each company
    by_first = defaultdict(list)
    for n in accounts:
        by_first[n.split()[0]].append(n)
    for company in site:
        bang = {x[1:] for x in ALIASES.get(company, ()) if x.startswith("!")}
        starts = {h1b_build.norm(company)} | {x.lstrip("=!") for x in ALIASES.get(company, ())} \
            | {x.lstrip("=") for x in h1b_build.ALIASES.get(company, ())}
        firsts = {w.split()[0] for w in starts if w.strip()}
        cand = [n for f in firsts for n in by_first.get(f, ())]
        found = {a for n in cand if matches(company, n) for a in accounts[n] if a[4] == "legal"}
        found |= {a for n in cand for a in accounts[n] if a[4] == "legal" and full(a[0]) in bang}
        # a trade name is anyone's to file: it counts only when it is the company's own name exactly, and never for a
        # company whose legal names were checked by hand
        if company not in ALIASES and company not in h1b_build.ALIASES:
            found |= {a for a in accounts.get(h1b_build.norm(company), ()) if a[4] == "dba"}
        found = {x[:4] for x in found}   # one account found by its legal and its trade name is still one
        if not found:
            unmatched.append(company)
            continue
        legal = sorted({a[0] for a in found})
        days = sorted(a[1] for a in found if a[1])
        out[companies.key(company)] = {"name": company, "since": days[0] if days else "", "legal_names": legal[:6]}
        if review:
            shown = sorted(found, key=lambda a: a[1] or "9")[:4]
            print(f"{company:28} {days[0] if days else '?':10} <- " + "; ".join(
                f"{a[0]}{' (dba ' + a[3] + ')' if a[3] and a[3].lower() != 'null' else ''} [{a[2]}, {a[1][:4] or '?'}]"
                for a in shown) + (f" +{len(found) - 4}" if len(found) > 4 else ""))
    return out, unmatched


def build(src: Path, review: bool) -> None:
    accounts, seen = read(src)
    if seen < 500_000:
        raise SystemExit(f"{src} has only {seen:,} rows; E-Verify lists over a million employers. Fetch it again.")
    out, unmatched = match(accounts, h1b_build.site_companies(), review)
    body = json.dumps(out, indent=0, sort_keys=True)
    (ROOT / "everify_data.py").write_text(
        '"""Generated by tools/everify_build.py from USCIS\'s E-Verify Employer Search (public data). Do not edit by hand.\n'
        'Companies with an open E-Verify account under a name we match. Keyed by companies.key(name)."""\n'
        f'AS_OF = "{date.today().isoformat()}"\nSOURCE = "{SOURCE}"\nDATA = {body}\n', encoding="utf-8")
    print(f"\n{seen:,} employers read; {len(out)} companies matched, {len(unmatched)} not found; wrote everify_data.py")
    if review:
        print("not found:", ", ".join(unmatched))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) < 3 or sys.argv[1] not in ("fetch", "build"):
        raise SystemExit(__doc__)
    if sys.argv[1] == "fetch":
        fetch(Path(sys.argv[2]))
    else:
        build(Path(sys.argv[2]), "--review" in sys.argv)
