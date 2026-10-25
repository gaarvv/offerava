"""Company directory for the Companies page: every company we scrape live, plus top employers we can't.

Big IT-services firms and Big Tech run their own career sites with no public job feed, so we can't list their
openings, but people search for them more than anyone. They're listed with their official careers page.
Tracked companies get their careers board URL from config.json.
"""
import re

# (name, official careers page, kind). Links checked 2026-10-25.
DIRECTORY = [
    # IT services and consulting: the biggest fresher hirers in India
    ("TCS", "https://www.tcs.com/careers", "IT services"),
    ("Infosys", "https://www.infosys.com/careers/", "IT services"),
    ("Wipro", "https://careers.wipro.com/", "IT services"),
    ("HCLTech", "https://www.hcltech.com/careers", "IT services"),
    ("Tech Mahindra", "https://careers.techmahindra.com/", "IT services"),
    ("Cognizant", "https://careers.cognizant.com/", "IT services"),
    ("Accenture", "https://www.accenture.com/in-en/careers", "IT services"),
    ("Capgemini", "https://www.capgemini.com/in-en/careers/", "IT services"),
    ("IBM", "https://www.ibm.com/careers", "IT services"),
    ("LTIMindtree", "https://www.ltimindtree.com/careers/", "IT services"),
    ("Mphasis", "https://careers.mphasis.com/", "IT services"),
    ("Persistent Systems", "https://www.persistent.com/careers/", "IT services"),
    ("Hexaware", "https://hexaware.com/careers/", "IT services"),
    ("Coforge", "https://www.coforge.com/careers", "IT services"),
    ("Zensar", "https://www.zensar.com/careers", "IT services"),
    ("Birlasoft", "https://www.birlasoft.com/careers", "IT services"),
    ("L&T Technology Services", "https://www.ltts.com/careers", "IT services"),
    ("Deloitte", "https://www.deloitte.com/in/en/careers.html", "Consulting"),
    ("EY", "https://www.ey.com/en_in/careers", "Consulting"),
    ("KPMG", "https://kpmg.com/in/en/careers.html", "Consulting"),
    # Big Tech
    ("Google", "https://www.google.com/about/careers/applications/jobs/results/?location=India", "Big Tech"),
    ("Microsoft", "https://careers.microsoft.com/", "Big Tech"),
    ("Amazon", "https://www.amazon.jobs/en/search?base_query=&loc_query=India", "Big Tech"),
    ("Apple", "https://jobs.apple.com/en-in/search", "Big Tech"),
    ("Meta", "https://www.metacareers.com/", "Big Tech"),
    ("Oracle", "https://careers.oracle.com/", "Big Tech"),
    ("SAP", "https://jobs.sap.com/", "Big Tech"),
    ("LinkedIn", "https://careers.linkedin.com/", "Big Tech"),
    ("Uber", "https://www.uber.com/in/en/careers/", "Big Tech"),
    ("Atlassian", "https://www.atlassian.com/company/careers", "Big Tech"),
    ("Intuit", "https://www.intuit.com/careers/", "Big Tech"),
    ("Dell Technologies", "https://jobs.dell.com/", "Big Tech"),
    ("Walmart Global Tech", "https://careers.walmart.com/", "Big Tech"),
    ("Expedia Group", "https://careers.expediagroup.com/", "Big Tech"),
    # Semiconductors and hardware
    ("Qualcomm", "https://careers.qualcomm.com/careers", "Semiconductors"),
    ("Texas Instruments", "https://careers.ti.com/", "Semiconductors"),
    ("AMD", "https://careers.amd.com/", "Semiconductors"),
    ("Synopsys", "https://careers.synopsys.com/", "Semiconductors"),
    ("Arm", "https://careers.arm.com/", "Semiconductors"),
    ("Samsung", "https://www.samsung.com/in/about-us/careers/", "Semiconductors"),
    ("Siemens", "https://jobs.siemens.com/", "Engineering"),
    ("Honeywell", "https://careers.honeywell.com/", "Engineering"),
    # Banks and finance tech
    ("JPMorgan Chase", "https://careers.jpmorgan.com/in/en/home", "Finance"),
    ("Goldman Sachs", "https://www.goldmansachs.com/careers/", "Finance"),
    ("Morgan Stanley", "https://www.morganstanley.com/careers", "Finance"),
    ("American Express", "https://www.americanexpress.com/en-us/careers/", "Finance"),
    ("Barclays", "https://search.jobs.barclays/", "Finance"),
    ("HSBC", "https://www.hsbc.com/careers", "Finance"),
    ("Wells Fargo", "https://www.wellsfargojobs.com/", "Finance"),
    # Indian product companies
    ("Flipkart", "https://www.flipkartcareers.com/", "Indian product"),
    ("Zomato", "https://www.zomato.com/careers", "Indian product"),
    ("Myntra", "https://careers.myntra.com/", "Indian product"),
    ("PhonePe", "https://www.phonepe.com/careers/", "Indian product"),
    ("Zoho", "https://www.zoho.com/careers.html", "Indian product"),
    ("Zerodha", "https://zerodha.com/careers/", "Indian product"),
    ("Nykaa", "https://careers.nykaa.com/", "Indian product"),
    ("MakeMyTrip", "https://careers.makemytrip.com/", "Indian product"),
    ("Info Edge (Naukri)", "https://careers.infoedge.com/", "Indian product"),
    ("Juspay", "https://juspay.io/careers", "Indian product"),
    ("Postman", "https://www.postman.com/company/careers/", "Indian product"),
    ("BrowserStack", "https://www.browserstack.com/careers", "Indian product"),
    ("Dream11 (Dream Sports)", "https://www.dreamsports.group/careers/", "Indian product"),
    ("Ola", "https://www.olacabs.com/careers", "Indian product"),
]

# Categories for the Companies page filter. Directory entries carry their own; tracked boards default to Global tech.
CATEGORY = {
    **{n: "Big Tech" for n in ("Google", "Microsoft", "Amazon", "Apple", "Meta", "Oracle", "IBM", "Salesforce", "Adobe",
                               "Atlassian", "Cisco", "SAP", "Uber", "NVIDIA", "Intel", "HPE", "Dell Technologies", "YouTube", "DeepMind")},
    **{n: "Indian product" for n in ("Razorpay", "Groww", "Druva", "InMobi", "Glance", "Zenoti", "HighRadius", "CloudSEK",
                                     "Observe.AI", "Sahaj Software", "Meesho", "CRED", "Zeta", "Paytm", "Hevo Data", "Mindtickle",
                                     "Pocket FM", "Swiggy", "Freshworks", "ixigo", "Tekion", "Sarvam AI", "SpotDraft", "Atlan",
                                     "apna.co", "Sigmoid", "HackerRank")},
    **{n: "Finance" for n in ("Citi", "Deutsche Bank", "State Street", "BlackRock", "Mastercard", "Visa", "PayPal", "FIS",
                              "Broadridge", "Morgan Stanley", "JPMorgan Chase", "Adyen", "Coinbase", "Wise", "Nium", "Stripe", "Toast")},
    **{n: "Semiconductors" for n in ("Micron", "KLA", "Analog Devices", "NXP", "Cadence", "Marvell", "Broadcom",
                                     "Applied Materials", "Ciena")},
}
CATEGORIES = ["Big Tech", "Indian product", "Global tech", "IT services", "Finance", "Semiconductors", "Consulting", "Engineering"]


def category(name: str, kind: str = "") -> str:
    if name in CATEGORY:
        return CATEGORY[name]
    return {"Tracked live": "Global tech", "": "Global tech"}.get(kind, kind)


# City filter on the Companies page: label -> spellings seen in job locations.
CITIES = {"Bengaluru": ("bengaluru", "bangalore"), "Hyderabad": ("hyderabad",), "Pune": ("pune",),
          "Chennai": ("chennai",), "Mumbai": ("mumbai",), "Gurugram": ("gurugram", "gurgaon"), "Noida": ("noida",),
          "Delhi": ("delhi",), "Kolkata": ("kolkata",), "Ahmedabad": ("ahmedabad",), "Kochi": ("kochi", "cochin"),
          "Thiruvananthapuram": ("trivandrum", "thiruvananthapuram"), "Coimbatore": ("coimbatore",),
          "Jaipur": ("jaipur",), "Indore": ("indore",), "Chandigarh": ("chandigarh", "mohali")}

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
