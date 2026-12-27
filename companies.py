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
CATEGORIES = ["Big Tech", "AI", "Fintech", "Finance", "Space & mobility", "Tech", "Semiconductors", "Consulting",
              "Universities & research"]


def category(name: str, kind: str = "") -> str:
    import capexempt  # it imports this module for key()
    if capexempt.record(name):
        return "Universities & research"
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
        parts = spec.split("|")  # "oracle|host|site|country|name|how to read it": the name isn't last
        name = {"amazon": "Amazon", "google": "Google", "microsoft": "Microsoft", "apple": "Apple", "ibm": "IBM",
                "atlassian": "Atlassian"}.get(spec, parts[4] if parts[0] == "oracle" and len(parts) > 4 else parts[-1])
        prev = out.get(key(name), {})
        out[key(name)] = {"name": name, "careers": prev.get("careers", ""), "kind": prev.get("kind", "Tracked live"), "tracked": True}
    for field, kind in KIND_BY_BOARD.items():
        for spec in cfg.get(field, []):
            name = spec.split("|")[-1]
            prev = out.get(key(name), {})
            out[key(name)] = {"name": name, "careers": _board_url(kind, spec) or prev.get("careers", ""),
                              "kind": prev.get("kind", "Tracked live"), "tracked": True}
    return out


# ----------------------------------------------------------------------------- logos
# A company's own web domain, so the Companies page can show its logo (the browser asks Google's favicon service for
# it, and shows the initials when there's none). Job boards' hosts say nothing about the company, so they're skipped.
_ATS = ("greenhouse.io", "lever.co", "ashbyhq.com", "myworkdayjobs.com", "workable.com", "smartrecruiters.com", "jobvite.com",
        "icims.com", "keka.com", "oraclecloud.com", "taleo.net", "successfactors.com", "eightfold.ai", "avature.net",
        "phenompeople.com", "brassring.com", "ultipro.com", "bamboohr.com", "recruitee.com", "breezy.hr", "rippling.com",
        "dover.com", "linkedin.com", "indeed.com", "glassdoor.com", "wellfound.com", "ycombinator.com", "workdayjobs.com",
        "jobs.net", "careers-page.com", "hire.trakstar.com", "applytojob.com", "teamtailor.com", "pinpointhq.com",
        "gem.com", "paylocity.com", "adp.com", "ceipal.com", "zohorecruit.com", "freshteam.com", "hirist.tech",
        "instahyre.com", "internshala.com", "naukri.com", "google.com/about/careers", "careerpuck.com", "remoteok.com",
        "myworkdaysite.com", "builtin.com", "jobs.ashbyhq.com", "welcometothejungle.com", "otta.com")
# Where the careers site or the name points somewhere else.
DOMAINS = {
    "Google": "google.com", "Microsoft": "microsoft.com", "Amazon": "amazon.com", "Apple": "apple.com", "Meta": "meta.com",
    "Netflix": "netflix.com", "Oracle": "oracle.com", "Salesforce": "salesforce.com", "Adobe": "adobe.com",
    "NVIDIA": "nvidia.com", "IBM": "ibm.com", "Uber": "uber.com", "LinkedIn": "linkedin.com", "Intuit": "intuit.com",
    "Atlassian": "atlassian.com", "JPMorgan Chase": "jpmorganchase.com", "Goldman Sachs": "goldmansachs.com",
    "Morgan Stanley": "morganstanley.com", "Capital One": "capitalone.com", "American Express": "americanexpress.com",
    "Citadel": "citadel.com", "Two Sigma": "twosigma.com", "Bloomberg": "bloomberg.com", "Intel": "intel.com",
    "AMD": "amd.com", "Qualcomm": "qualcomm.com", "Texas Instruments": "ti.com", "Deloitte": "deloitte.com",
    "Accenture": "accenture.com", "Rocket Lab Corporation": "rocketlabusa.com", "Relativity Space": "relativityspace.com",
    "Scale AI": "scale.com", "Character.AI": "character.ai", "Hugging Face": "huggingface.co", "Together AI": "together.ai",
    "Fireworks AI": "fireworks.ai", "Mistral": "mistral.ai", "Cognition": "cognition.ai", "Perplexity": "perplexity.ai",
    "Cohere": "cohere.com", "Anthropic": "anthropic.com", "OpenAI": "openai.com", "Harvey": "harvey.ai", "Sierra": "sierra.ai",
    "Decagon": "decagon.ai", "Modal": "modal.com", "ElevenLabs": "elevenlabs.io", "Runway": "runwayml.com",
    "Applied Intuition": "appliedintuition.com", "Lucid Motors": "lucidmotors.com", "Joby": "jobyaviation.com",
    "Zipline": "flyzipline.com", "Vast": "vastspace.com", "Block": "block.xyz", "Mercury": "mercury.com", "Ro": "ro.co",
    "Notion": "notion.so", "Linear": "linear.app", "Vercel": "vercel.com", "Hudson River Trading": "hudsonrivertrading.com",
    "Jane Street": "janestreet.com", "Point72": "point72.com", "Citi": "citi.com", "State Street": "statestreet.com",
    "Bosch": "bosch.com", "apna.co": "apna.co", "Dell Technologies": "dell.com", "HPE": "hpe.com", "Waymo": "waymo.com",
    # checked against the logos on 2026-11-22: these guessed another company's site
    "DoorDash USA": "doordash.com", "Lyft": "lyft.com", "Netlify": "netlify.com", "Sumo Logic": "sumologic.com",
    "PayPal": "paypal.com", "Box": "box.com", "Fly.io": "fly.io", "Warp": "warp.dev", "Snorkel AI": "snorkel.ai",
    "Sardine": "sardine.ai", "Sanity": "sanity.io", "Magic": "magic.dev", "Persona": "withpersona.com", "Prefect": "prefect.io",
    "Llamaindex": "llamaindex.ai", "Analog Devices": "analog.com", "FIS": "fisglobal.com", "Grafana Labs": "grafana.com",
    "Astronomer": "astronomer.io", "Starburst": "starburst.io", "Hex": "hex.tech", "Factory": "factory.ai", "Livekit": "livekit.io",
    "Epic Games": "epicgames.com", "Headway": "headway.co", "Pinterest": "pinterest.com", "Instacart": "instacart.com",
    "Fin": "fin.ai",
    # universities and research institutes (capexempt.py)
    "Carnegie Mellon University": "cmu.edu", "CMU Software Engineering Institute": "sei.cmu.edu",
    "University of Maryland": "umd.edu", "WashU": "washu.edu", "Vanderbilt University": "vanderbilt.edu", "HHMI": "hhmi.org",
    "Mass General Brigham": "massgeneralbrigham.org", "Memorial Sloan Kettering": "mskcc.org",
    "Arc Institute": "arcinstitute.org", "Ai2": "allenai.org",
}


def _site(host: str) -> str:
    """The registrable part of a host: careers.stripe.com -> stripe.com, foo.co.uk -> foo.co.uk."""
    labels = host.lower().split(":")[0].strip(".").split(".")
    if len(labels) >= 3 and labels[-2] in ("co", "com", "org", "net", "ac", "gov") and len(labels[-1]) == 2:
        return ".".join(labels[-3:])
    return ".".join(labels[-2:])


def _own(url: str) -> str:
    """The company's own site from a URL, or "" when the URL is on a job board."""
    m = re.match(r"https?://([^/?#]+)(/[^?#]*)?", url or "")
    if not m:
        return ""
    host, path = m.group(1).lower(), (m.group(2) or "").lower()
    if any(host == a or host.endswith("." + a) or (host + path).startswith(a) for a in _ATS):
        return ""
    return _site(host)


def _slug_guess(careers: str, name: str) -> str:
    m = re.match(r"https?://(?:boards\.greenhouse\.io|jobs\.lever\.co|jobs\.ashbyhq\.com|jobs\.smartrecruiters\.com|apply\.workable\.com)/([^/?#]+)", careers or "")
    if m:
        token = m.group(1)
    else:
        m = re.match(r"https?://([a-z0-9-]+)\.wd\d+\.myworkdayjobs\.com", careers or "")
        token = m.group(1) if m else name
    token = re.sub(r"[^a-z0-9]", "", token.lower())
    return f"{token}.com" if token else ""


def domain(name: str, careers: str = "", job_urls=()) -> str:
    """Best guess at a company's own domain: a known one, else where its own job links live, else its careers site,
    else its job board's account name, else its name."""
    if name in DOMAINS:
        return DOMAINS[name]
    owned: dict[str, int] = {}
    for u in job_urls:
        if d := _own(u):
            owned[d] = owned.get(d, 0) + 1
    if owned:
        return max(owned, key=owned.get)
    return _own(careers) or _slug_guess(careers, name)


# Sites whose only favicon is 16 px or missing (checked 2026-11-22): the page shows their initials without asking.
NO_LOGO = {"amd.com", "boeing.com", "cadence.com", "cisco.com", "ebay.com", "lowes.com", "project44.com",
           "sahajsoftware.com", "statestreet.com", "fisglobal.com", "grafana.com", "epicgames.com"}
