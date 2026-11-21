"""Where the jobs are: the United States. One place for the geography every other module asks about.

A posting's location is free text ("San Francisco, CA", "Remote - US", "New York, NY; London, UK", "Hybrid - Austin").
in_us() says whether someone in the US could take it; metros_of() names the metro areas it mentions, which is what
the search's city picker and the job filters use.
"""
import functools
import re

STATES = {
    "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California", "CO": "Colorado",
    "CT": "Connecticut", "DE": "Delaware", "DC": "District of Columbia", "FL": "Florida", "GA": "Georgia",
    "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois", "IN": "Indiana", "IA": "Iowa", "KS": "Kansas", "KY": "Kentucky",
    "LA": "Louisiana", "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota",
    "MS": "Mississippi", "MO": "Missouri", "MT": "Montana", "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire",
    "NJ": "New Jersey", "NM": "New Mexico", "NY": "New York", "NC": "North Carolina", "ND": "North Dakota",
    "OH": "Ohio", "OK": "Oklahoma", "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina",
    "SD": "South Dakota", "TN": "Tennessee", "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia",
    "WA": "Washington", "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming",
}

# Metro area -> words that mean it in a posting's location. Ordered by how many tech jobs each tends to hold.
METROS = {
    "SF Bay Area": ("san francisco", "bay area", "sf bay", "south san francisco", "oakland", "berkeley", "emeryville",
                    "palo alto", "mountain view", "sunnyvale", "san jose", "santa clara", "menlo park", "redwood city",
                    "cupertino", "san mateo", "foster city", "milpitas", "fremont", "burlingame", "san carlos",
                    "los gatos", "pleasanton", "san bruno"),
    "New York": ("new york", "nyc", "manhattan", "brooklyn", "jersey city", "hoboken", "long island city"),
    "Seattle": ("seattle", "bellevue", "redmond", "kirkland", "bothell", "tacoma"),
    "Austin": ("austin",),
    "Boston": ("boston", "cambridge, ma", "cambridge, massachusetts", "somerville", "waltham", "burlington, ma",
               "lexington, ma", "quincy, ma"),
    "Los Angeles": ("los angeles", "santa monica", "culver city", "pasadena", "playa vista", "burbank", "irvine",
                    "el segundo", "long beach", "venice, ca", "hawthorne"),
    "Washington DC": ("washington, dc", "washington dc", "washington, d.c.", "district of columbia", "arlington, va",
                      "reston", "mclean", "herndon", "tysons", "bethesda", "alexandria, va", "chantilly", "fairfax"),
    "Chicago": ("chicago", "evanston"),
    "Denver": ("denver", "boulder", "broomfield", "englewood, co", "louisville, co"),
    "Dallas": ("dallas", "plano", "irving", "fort worth", "frisco", "richardson", "addison, tx"),
    "Atlanta": ("atlanta", "alpharetta", "sandy springs"),
    "San Diego": ("san diego", "la jolla", "carlsbad"),
    "Raleigh-Durham": ("raleigh", "durham", "chapel hill", "cary, nc", "research triangle", "morrisville"),
    "Houston": ("houston",),
    "Phoenix": ("phoenix", "scottsdale", "tempe", "chandler, az", "mesa, az"),
    "Salt Lake City": ("salt lake", "lehi", "provo", "draper", "south jordan"),
    "Philadelphia": ("philadelphia", "king of prussia", "conshohocken"),
    "Pittsburgh": ("pittsburgh",),
    "Minneapolis": ("minneapolis", "saint paul", "st. paul", "st paul"),
    "Portland": ("portland, or", "portland, oregon", "beaverton", "hillsboro"),
    "Miami": ("miami", "fort lauderdale", "boca raton"),
    "Detroit": ("detroit", "ann arbor", "dearborn"),
    "Columbus": ("columbus, oh", "columbus, ohio"),
    "Nashville": ("nashville", "franklin, tn"),
    "Charlotte": ("charlotte",),
}

_STATE_NAMES = re.compile(r"\b(" + "|".join(re.escape(n.lower()) for n in STATES.values()) + r")\b")
# "Austin, TX", "Remote, US", "NY, NY": a two-letter code after a comma, a dash or a space at the end. Case-sensitive.
_STATE_CODES = re.compile(r"(?:,|\s-|\()\s*(" + "|".join(STATES) + r")\b(?![a-z])")
_US = re.compile(r"\b(united states|u\.s\.a?\.?|usa|us[\s-]remote|remote[\s,(-]+us\b|us only|us-based|"
                 r"anywhere in the us|north america|americas)\b|\bUS\b")
# Places that are not the US. Checked when a posting names no US place, to tell "Remote - Canada" from plain "Remote".
FOREIGN = re.compile(
    r"\b(canada|toronto|vancouver|montreal|ottawa|calgary|waterloo|mexico|brazil|argentina|colombia|chile|peru|"
    r"latam|latin america|uk|united kingdom|england|london|manchester|edinburgh|ireland|dublin|germany|berlin|munich|"
    r"france|paris|spain|madrid|barcelona|portugal|lisbon|netherlands|amsterdam|belgium|switzerland|zurich|austria|"
    r"vienna|poland|warsaw|krakow|czech|prague|romania|bucharest|ukraine|sweden|stockholm|norway|denmark|copenhagen|"
    r"finland|italy|milan|greece|turkey|istanbul|israel|tel aviv|europe|emea|apac|asia|india|bengaluru|bangalore|"
    r"hyderabad|pune|chennai|mumbai|gurgaon|gurugram|noida|delhi|singapore|japan|tokyo|korea|seoul|china|shanghai|"
    r"beijing|hong kong|taiwan|taipei|philippines|manila|vietnam|indonesia|malaysia|thailand|australia|sydney|"
    r"melbourne|new zealand|auckland|south africa|nigeria|lagos|kenya|nairobi|egypt|cairo|uae|dubai|saudi|qatar|"
    r"pakistan|bangladesh|sri lanka)\b", re.I)
REMOTE = re.compile(r"\bremote\b|work[\s-]from[\s-]home|\bwfh\b|\btelecommute|fully distributed|anywhere in the us",
                    re.I)
_METRO_RX = {m: re.compile(r"\b(?:" + "|".join(re.escape(k) for k in keys) + r")\b") for m, keys in METROS.items()}


@functools.lru_cache(maxsize=40000)
def _metros(low: str) -> tuple[str, ...]:
    return tuple(m for m, rx in _METRO_RX.items() if rx.search(low))


def metros_of(loc: str) -> list[str]:
    return list(_metros((loc or "").lower()))


@functools.lru_cache(maxsize=40000)
def in_us(loc: str) -> bool:
    """The posting names a place in the US (a metro, a state, "United States", "Remote - US")."""
    loc = loc or ""
    low = loc.lower()
    return bool(_US.search(low) or re.search(r"\bUS\b|\bUSA\b", loc) or _metros(low) or _STATE_NAMES.search(low)
                or _STATE_CODES.search(loc))


_PLACELESS = re.compile(r"\b(remote|fully remote|work from home|wfh|telecommute|anywhere|worldwide|global|distributed|"
                        r"hybrid|flexible|multiple locations|various locations|\d+ locations?|locations?|n/a|tbd)\b", re.I)


def open_to_us(loc: str, remote: bool) -> bool:
    """Could someone in the US take this job? A US place, or a remote job that names no place at all ("Remote",
    "Anywhere"). A remote job that names somewhere else ("Sofia, Bulgaria · Remote") is for there: no list of
    countries is ever complete, so anything left after the remote words rules it out."""
    if in_us(loc):
        return True
    if not remote:
        return False
    rest = re.sub(r"[\W\d_]+", " ", _PLACELESS.sub(" ", loc or "")).strip()
    return not rest


def state_of(loc: str) -> str:
    """The two-letter state a location names, if it names exactly one place ("Austin, TX" -> "TX")."""
    m = _STATE_CODES.search(loc or "")
    if m:
        return m.group(1)
    low = (loc or "").lower()
    for code, name in STATES.items():
        if re.search(rf"\b{re.escape(name.lower())}\b", low):
            return code
    return ""
