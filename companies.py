"""Company directory for the Companies page: every company we scrape live, plus top employers we can't.

Some big employers run their own career sites with no public job feed, so we can't list their openings, but people
search for them more than anyone. They're listed with their official careers page.
Tracked companies get their careers board URL from config.json.
"""
import re

import region

# (name, official careers page, kind). US employers people search for, including ones whose jobs we can't read
# (their careers site has no public feed); those are listed with their careers page.
DIRECTORY = [
    # Big Tech
    ("Google", "https://www.google.com/about/careers/applications/jobs/results/?location=United%20States", "Big Tech"),
    ("Microsoft", "https://careers.microsoft.com/", "Big Tech"),
    ("Amazon", "https://www.amazon.jobs/en/search?country=USA", "Big Tech"),
    ("Apple", "https://jobs.apple.com/en-us/search", "Big Tech"),
    ("Meta", "https://www.metacareers.com/", "Big Tech"),
    ("Netflix", "https://explore.jobs.netflix.net/careers", "Big Tech"),
    ("Oracle", "https://careers.oracle.com/", "Big Tech"),
    ("Salesforce", "https://careers.salesforce.com/", "Big Tech"),
    ("Adobe", "https://careers.adobe.com/", "Big Tech"),
    ("NVIDIA", "https://www.nvidia.com/en-us/about-nvidia/careers/", "Big Tech"),
    ("IBM", "https://www.ibm.com/careers", "Big Tech"),
    ("Uber", "https://www.uber.com/us/en/careers/", "Big Tech"),
    ("LinkedIn", "https://careers.linkedin.com/", "Big Tech"),
    ("Intuit", "https://www.intuit.com/careers/", "Big Tech"),
    ("Atlassian", "https://www.atlassian.com/company/careers", "Big Tech"),
    # Finance and trading
    ("JPMorgan Chase", "https://careers.jpmorgan.com/us/en/home", "Finance"),
    ("Goldman Sachs", "https://www.goldmansachs.com/careers/", "Finance"),
    ("Morgan Stanley", "https://www.morganstanley.com/careers", "Finance"),
    ("Capital One", "https://www.capitalonecareers.com/", "Finance"),
    ("American Express", "https://www.americanexpress.com/en-us/careers/", "Finance"),
    ("Citadel", "https://www.citadel.com/careers/", "Finance"),
    ("Two Sigma", "https://www.twosigma.com/careers/", "Finance"),
    ("Bloomberg", "https://www.bloomberg.com/company/what-we-do/careers/", "Finance"),
    # Semiconductors
    ("Intel", "https://jobs.intel.com/", "Semiconductors"),
    ("AMD", "https://careers.amd.com/", "Semiconductors"),
    ("Qualcomm", "https://careers.qualcomm.com/careers", "Semiconductors"),
    ("Texas Instruments", "https://careers.ti.com/", "Semiconductors"),
    # Consulting
    ("Deloitte", "https://apply.deloitte.com/careers", "Consulting"),
    ("Accenture", "https://www.accenture.com/us-en/careers", "Consulting"),
]

# Categories for the Companies page filter. Directory entries carry their own; tracked boards default to Tech.
CATEGORY = {
    **{n: "Big Tech" for n in ("Google", "Microsoft", "Amazon", "Apple", "Meta", "Netflix", "Oracle", "IBM", "Salesforce",
                               "Adobe", "Atlassian", "Cisco", "Uber", "NVIDIA", "HPE", "Dell Technologies", "LinkedIn",
                               "Intuit", "Workday", "ServiceNow")},
    **{n: "AI" for n in ("OpenAI", "Anthropic", "Scale AI", "Perplexity", "Cohere", "Harvey", "Sierra", "Decagon", "Baseten",
                         "Modal", "Cognition", "LangChain", "Hebbia", "Glean", "Runway", "ElevenLabs", "Character.AI",
                         "Mistral", "Hugging Face", "Together AI", "Fireworks AI", "Anyscale", "Pinecone", "Weaviate")},
    **{n: "Fintech" for n in ("Stripe", "Ramp", "Brex", "Plaid", "Affirm", "Robinhood", "Coinbase", "Chime", "SoFi", "Mercury",
                              "Marqeta", "Toast", "Block", "Wealthfront", "Socure", "Alloy", "Modern Treasury", "Carta",
                              "Gusto", "Rippling", "Adyen", "PayPal", "Visa", "Mastercard")},
    **{n: "Finance" for n in ("Citi", "Morgan Stanley", "JPMorgan Chase", "Goldman Sachs", "BlackRock", "Jane Street",
                              "Point72", "Citadel", "Two Sigma", "Hudson River Trading", "Bloomberg", "Capital One",
                              "American Express", "State Street")},
    **{n: "Space & mobility" for n in ("SpaceX", "Rocket Lab Corporation", "Relativity Space", "Astranis", "Vast", "Waymo",
                                       "Zoox", "Nuro", "Motional", "Lucid Motors", "Applied Intuition", "Skydio", "Anduril",
                                       "Boeing", "Joby", "Zipline", "Tesla", "Rivian")},
    **{n: "Semiconductors" for n in ("Intel", "AMD", "Qualcomm", "Texas Instruments", "Micron", "KLA", "Analog Devices",
                                     "NXP", "Cadence", "Marvell", "Broadcom", "Applied Materials")},
}
CATEGORIES = ["Big Tech", "AI", "Fintech", "Finance", "Space & mobility", "Tech", "Semiconductors", "Consulting"]


def category(name: str, kind: str = "") -> str:
    if name in CATEGORY:
        return CATEGORY[name]
    return {"Tracked live": "Tech", "": "Tech"}.get(kind, kind)


# City filter on the Companies page: the US metro areas (region.METROS holds their place words).
CITIES = {m: keys for m, keys in region.METROS.items()}

KIND_BY_BOARD = {"greenhouse_companies": "greenhouse", "lever_companies": "lever", "ashby_companies": "ashby",
                 "smartrecruiters_companies": "smartrecruiters", "workable_companies": "workable",
                 "workday_sites": "workday"}


def _board_url(kind: str, spec: str) -> str:
    parts = spec.split("|")
    slug = parts[0]
    return {
        "greenhouse": f"https://boards.greenhouse.io/{slug}",
        "lever": f"https://jobs.lever.co/{slug}",
        "ashby": f"https://jobs.ashbyhq.com/{slug}",
        "smartrecruiters": f"https://jobs.smartrecruiters.com/{slug}",
        "workable": f"https://apply.workable.com/{slug}/",
        "workday": f"https://{slug}.{parts[1]}.myworkdayjobs.com/{parts[2]}" if len(parts) >= 3 else "",
    }[kind]


def key(name: str) -> str:
    """Matching key: "Info Edge (Naukri)" and "info edge" find each other; "Tech Mahindra" != "Mahindra"."""
    return re.sub(r"[^a-z0-9]+", " ", name.lower()).strip()


def directory(cfg: dict) -> dict[str, dict]:
    """name -> {name, careers, kind, tracked}. Tracked boards win over the static list for the same company."""
    out = {key(n): {"name": n, "careers": url, "kind": kind, "tracked": False} for n, url, kind in DIRECTORY}
    for spec in cfg.get("career_sites", []):  # Big Tech career sites we read directly (sources.CAREER_SITES)
        name = {"amazon": "Amazon", "google": "Google", "microsoft": "Microsoft", "apple": "Apple", "ibm": "IBM",
                "atlassian": "Atlassian"}.get(spec, spec.split("|")[-1])
        prev = out.get(key(name), {})
        out[key(name)] = {"name": name, "careers": prev.get("careers", ""), "kind": prev.get("kind", "Tracked live"), "tracked": True}
    for field, kind in KIND_BY_BOARD.items():
        for spec in cfg.get(field, []):
            name = spec.split("|")[-1]
            prev = out.get(key(name), {})
            out[key(name)] = {"name": name, "careers": _board_url(kind, spec) or prev.get("careers", ""),
                              "kind": prev.get("kind", "Tracked live"), "tracked": True}
    return out
