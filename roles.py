"""The roles a person can say they want, and how each one shows up in job titles.

A user's picks replace config.json's target_titles for their matches: titles of a picked role get the title-fit
points and are always relevant, and the matches page can narrow to them ("My roles").
"""
import functools
import re

# id -> (label, emoji, title regex). Regexes run on the lowercased title.
ROLES = {
    "sde":       ("Software Engineer / SDE", "💻", r"software (?:engineer|developer|development engineer)|\bsde\b|\bswe\b|"
                                                  r"member of technical staff|\bmts\b|application developer|programmer|"
                                                  r"associate engineer|graduate engineer|engineer trainee|developer"),
    "frontend":  ("Frontend", "🎨", r"front[\s-]?end|\breact\b|angular|\bvue\b|\bui (?:engineer|developer)|web developer|javascript"),
    "backend":   ("Backend", "⚙️", r"back[\s-]?end|\bnode\b|java developer|python developer|golang|\bapi\b|server[\s-]side"),
    "fullstack": ("Full-stack", "🧩", r"full[\s-]?stack|\bmern\b|\bmean\b|web developer"),
    "mobile":    ("Android / iOS", "📱", r"android|\bios\b|mobile|flutter|react native|kotlin|swift"),
    "ai":        ("AI / ML Engineer", "🤖", r"\bai\b|\bml\b|machine learning|\bllm|gen\s?ai|generative|deep learning|"
                                            r"\bnlp\b|computer vision|applied scientist"),
    "data_sci":  ("Data Scientist", "📊", r"data scien|decision scien|applied scientist|research scientist|statistic"),
    "data_an":   ("Data / Business Analyst", "📈", r"analyst|analytics|business intelligence|\bbi\b"),
    "data_eng":  ("Data Engineer", "🗄️", r"data engineer|\betl\b|big data|analytics engineer|data platform|spark"),
    "devops":    ("DevOps / Cloud / SRE", "☁️", r"devops|site reliability|\bsre\b|cloud|platform engineer|infrastructure|"
                                                 r"kubernetes|devsecops|systems engineer"),
    "qa":        ("QA / Test Automation", "🧪", r"\bqa\b|quality|\btest|\bsdet\b|automation engineer|verification"),
    "security":  ("Cybersecurity", "🛡️", r"secur|cyber|\bsoc\b|penetration|appsec|threat|vulnerab"),
    "embedded":  ("Embedded / Firmware", "🔌", r"embedded|firmware|\bbsp\b|device driver|kernel|\bautosar\b"),
    "support":   ("Tech Support / Solutions", "🎧", r"support engineer|technical support|solutions? engineer|escalation engineer|"
                                                     r"technical services|forward deployed|implementation engineer|"
                                                     r"integration engineer|applications? engineer|customer \w+ engineer"),
}
_RX = {k: re.compile(v[2]) for k, v in ROLES.items()}


def clean(roles) -> list[str]:
    """Known role ids from user input, in catalog order, at most 5."""
    picked = {str(r) for r in roles} if isinstance(roles, (list, tuple, set)) else set()
    return [k for k in ROLES if k in picked][:5]


@functools.lru_cache(maxsize=50000)
def of_title(title: str) -> tuple[str, ...]:
    """The role families a title belongs to. Cached: a search asks this of every title in the pool, many times."""
    t = (title or "").lower()
    return tuple(k for k, rx in _RX.items() if rx.search(t))


def matches(title: str, roles: list[str]) -> bool:
    fams = of_title(title)
    return any(r in fams for r in roles)


def catalog(pool) -> list[dict]:
    """Every role with its live job count and how many say freshers are welcome, for the picker."""
    counts = {k: [0, 0] for k in ROLES}
    for j in pool:
        fresher = j.extra.get("level") in ("intern", "fresher")
        for k in of_title(j.title):
            counts[k][0] += 1
            counts[k][1] += fresher
    return [{"id": k, "label": v[0], "emoji": v[1], "jobs": counts[k][0], "fresher": counts[k][1]}
            for k, v in ROLES.items()]
