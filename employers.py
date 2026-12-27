"""Every US employer USCIS approved an H-1B petition for in the last five fiscal years (h1b_employers.tsv.gz, built by
tools/h1b_build.py): about 130,000 of them, for the Companies page and the search.

We read the job boards of a few hundred companies (companies.py). This is everyone else: no jobs, but the thing a student
on OPT needs to know first, which is whether a company has sponsored before. It's history under a legal name, not a
promise, and a company that isn't here simply has no approvals in these years under the name typed.

The file is read once, the first time somebody asks (a fifth of a second), so nothing else waits for it.
"""
import functools
import gzip
import re
import threading
from array import array
from bisect import bisect_right
from collections import Counter
from pathlib import Path

import companies
import region

FILE = Path(__file__).with_name("h1b_employers.tsv.gz")
NAME, TRADE, CITY, STATE, INDUSTRY, COMPANY, FIRST_YEAR = range(7)
_lock = threading.Lock()
_loaded = None


def words(text: str) -> str:
    """'AT&T Services, Inc.' -> 'at t services inc': what names and searches are compared by."""
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


class _File:
    def __init__(self):
        head, *self.lines = gzip.decompress(FILE.read_bytes()).decode("utf-8").rstrip("\n").split("\n")
        self.years = [int(h[3:]) for h in head.split("\t") if h.startswith("new")]
        # every name on its own line, a space before each word: finding " strip" finds the names with a word starting so
        self.starts, names, at = array("I"), [], 0
        self.industries, self.mapped = Counter(), {}
        for i, line in enumerate(self.lines):
            c = line.split("\t", FIRST_YEAR)
            n = f" {words(c[NAME])}  {words(c[TRADE])}\n"
            names.append(n)
            self.starts.append(at)
            at += len(n)
            if c[INDUSTRY]:
                self.industries[c[INDUSTRY]] += 1
            if c[COMPANY]:
                self.mapped[i] = companies.key(c[COMPANY])
        self.names = "".join(names)

    def name(self, i: int) -> str:
        return self.names[self.starts[i]:self.names.find("\n", self.starts[i])]


def _file() -> _File:
    global _loaded
    if _loaded is None:
        with _lock:
            if _loaded is None:
                _loaded = _File()
    return _loaded


def count() -> int:
    return len(_file().lines)


def years() -> list[int]:
    return _file().years


def industries() -> list[tuple[str, int]]:
    return _file().industries.most_common()


@functools.lru_cache(maxsize=1)
def _by_metro() -> dict[str, frozenset]:
    """Metro area -> the employers whose petitions give an address in it."""
    out, seen = {}, {}
    for i, line in enumerate(_file().lines):
        _, _, city, state, _ = line.split("\t", 5)[:5]
        place = f"{city}, {state}"
        if place not in seen:
            seen[place] = region.metros_of(place)
        for m in seen[place]:
            out.setdefault(m, set()).add(i)
    return {m: frozenset(v) for m, v in out.items()}


def _named(q: str) -> list[int]:
    """Employers with a word starting with each word typed: the ones named just that first, then the ones that start with
    it, then the rest, each in the file's order (most new approvals first)."""
    f, typed = _file(), words(q)
    want = [" " + w for w in typed.split()]
    if not want:
        return []
    want.sort(key=len, reverse=True)  # the rarest word finds the fewest names to check the others against
    hits, at = [], f.names.find(want[0])
    while at != -1:
        i = bisect_right(f.starts, at) - 1
        if len(want) == 1 or all(w in f.name(i) for w in want[1:]):
            hits.append(i)
        at = f.names.find(want[0], f.starts[i + 1]) if i + 1 < len(f.starts) else -1
    legal = re.compile(r"(?: (?:inc|llc|corp|corporation|co|company|ltd|limited|lp|llp|pc|pllc))*$")

    def rank(i):
        n = f.name(i)
        first, _, trade = n[1:].partition("  ")
        return (typed not in (legal.sub("", first), legal.sub("", trade)), not first.startswith(typed), i)
    return sorted(hits, key=rank)


@functools.lru_cache(maxsize=128)
def find(q: str = "", metro: str = "", industry: str = "", listed: frozenset = frozenset()):
    """Which employers match, as positions for row(). listed: keys of companies already on the page under their own card."""
    f = _file()
    ids = _named(q) if q else range(len(f.lines))
    if metro:
        here = _by_metro().get(metro, frozenset())
        ids = [i for i in ids if i in here]
    if industry:
        mark = f"\t{industry}\t"
        ids = [i for i in ids if mark in f.lines[i]]
    return array("I", (i for i in ids if f.mapped.get(i) not in listed) if f.mapped and listed else ids)


@functools.lru_cache(maxsize=1)
def _industry_of() -> dict[str, str]:
    out = {}
    for i, k in _file().mapped.items():  # the file starts with the most approvals, so the first is the main one
        out.setdefault(k, _file().lines[i].split("\t", FIRST_YEAR)[INDUSTRY])
    return out


def industry_of(name: str) -> str:
    """The industry a company we read files under."""
    return _industry_of().get(companies.key(name), "")


def brands(q: str) -> set[str]:
    """Keys of the companies we read that file under a legal name holding these words ("amazon development center")."""
    f = _file()
    return {f.mapped[i] for i in _named(q) if i in f.mapped} if len(words(q)) > 2 else set()


def row(i: int) -> dict:
    """One employer, in the shape of a company on the Companies page."""
    f = _file()
    c = f.lines[i].split("\t")
    per = [{"fy": y, "new": int(c[FIRST_YEAR + 2 * n] or 0), "continuing": int(c[FIRST_YEAR + 2 * n + 1] or 0)} for n, y in enumerate(f.years)]
    per.reverse()
    # the latest year it hired someone new on an H-1B; else the latest year it did anything
    k = next((n for n, y in enumerate(per) if y["new"]), None)
    k = next(n for n, y in enumerate(per) if y["continuing"]) if k is None else k
    return {"name": c[NAME], "trade": c[TRADE], "city": c[CITY], "state": c[STATE], "industry": c[INDUSTRY], "category": c[INDUSTRY],
            "careers": "", "kind": "", "tracked": False, "listed": False, "domain": "", "jobs": 0, "jobs_all": 0, "fresher_jobs": 0,
            "everify": None, "cap_exempt": None, "years": per,
            "h1b": {"fy": per[k]["fy"], "new": per[k]["new"], "cont": per[k]["continuing"],
                    "prev_new": per[k + 1]["new"] if k + 1 < len(per) else None}}
