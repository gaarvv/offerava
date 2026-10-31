"""Find Indian companies' Keka career portals and add the ones hiring for tech to config.json.

Job search sites that cover thousands of companies (hiring.cafe, Jobright, Simplify) read each company's own job
board; the hard part is knowing which companies have one. Common Crawl's public URL index lists the
*.keka.com/careers pages its crawlers have seen, and Keka is the HR suite a large share of Indian startups hire
through. Each candidate is then checked live, inside what Keka's robots.txt allows (/careers only): its careers page
names the company and holds the portal's id, and the portal's job list says whether it is hiring for tech in India
right now. Run it now and then: new portals join, and ones with no tech openings left drop out.

    python tools/discover_boards.py            # report what it finds
    python tools/discover_boards.py --write    # and save it to config.json (keka_companies)
"""
import argparse
import html
import json
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import sources  # noqa: E402
from scorer import keep_any, location_ok  # noqa: E402

http = requests.Session()
http.headers["User-Agent"] = "Mozilla/5.0 (compatible; OfferOrbit/1.0; +https://offerorbit.vercel.app)"
PORTAL = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
HOST = re.compile(r"https?://([a-z0-9-]+)\.keka\.com/careers", re.I)


def from_crawl(crawls: int) -> set[str]:
    """Keka subdomains with a careers page in the last few Common Crawl indexes."""
    found = set()
    for c in http.get("https://index.commoncrawl.org/collinfo.json", timeout=30).json()[:crawls]:
        try:
            r = http.get(c["cdx-api"], params={"url": "*.keka.com", "output": "json", "fl": "url",
                                               "filter": "~url:.*/careers.*", "limit": "10000"}, timeout=180)
        except requests.RequestException as e:
            print(f"  {c['id']}: {e}")
            continue
        before = len(found)
        for line in r.text.splitlines():
            try:
                m = HOST.match(json.loads(line).get("url", ""))
            except ValueError:
                continue
            if m and m.group(1).lower() not in ("www", "app", "help", "careers"):
                found.add(m.group(1).lower())
        print(f"  {c['id']}: {len(found) - before} new, {len(found)} in all")
        time.sleep(1)  # one index at a time, as Common Crawl asks
    return found


def check(slug: str, cfg: dict) -> dict | None:
    """The portal's id, the company's name, and how many of its open jobs the job pool would keep: tech roles in
    the places config.json accepts, by the same rules the scheduled refresh uses."""
    try:
        page = http.get(f"https://{slug}.keka.com/careers/", timeout=20)
        portal = PORTAL.search(page.text) if page.ok else None
        if not portal:
            return None
        jobs = sources.keka(f"{slug}:{portal.group(0)}")
    except Exception:
        return None
    name = re.search(r"<title>\s*Careers at\s+([^<]+?)\s*</title>", page.text, re.I)
    tech = [j for j in jobs if keep_any(j) and location_ok(j, cfg)]
    return {"slug": slug, "portal": portal.group(0), "name": html.unescape(name.group(1)) if name else slug.title(),
            "jobs": len(jobs), "tech": len(tech), "sample": [j.title for j in tech[:3]]}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--crawls", type=int, default=3, help="how many recent Common Crawl indexes to read")
    ap.add_argument("--write", action="store_true", help="save the portals hiring for tech to config.json")
    args = ap.parse_args()
    cfg_path = ROOT / "config.json"
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    known = {e.split(":")[0] for e in cfg.get("keka_companies", [])}
    print("Reading Common Crawl's index for Keka career portals...")
    slugs = from_crawl(args.crawls) | known
    print(f"Checking {len(slugs)} portals...")
    with ThreadPoolExecutor(max_workers=8) as ex:
        found = [r for r in ex.map(lambda s: check(s, cfg), sorted(slugs)) if r]
    hiring = sorted((r for r in found if r["tech"]), key=lambda r: -r["tech"])
    print(f"{len(found)} portals answer, {len(hiring)} hiring for tech in India now:")
    for r in hiring:
        print(f"  {r['tech']:>3} tech / {r['jobs']:>3}  {r['name']}  ({r['slug']})  e.g. {', '.join(r['sample'])}")
    if args.write:
        cfg["keka_companies"] = [f"{r['slug']}:{r['portal']}|{r['name']}" for r in sorted(hiring, key=lambda r: r["slug"])]
        cfg_path.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"Saved {len(hiring)} Keka portals to config.json.")


if __name__ == "__main__":
    main()
