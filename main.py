"""Resume-driven job scraper.

Usage:
    python main.py                      # full run using config.json
    python main.py --quick              # fewer LinkedIn queries/pages, faster
    python main.py --resume other.pdf   # use a different resume
    python main.py --no-linkedin        # only company boards + remote boards
"""
import argparse
import csv
import json
import re
import sys
import webbrowser
from datetime import datetime
from pathlib import Path

from resume import load_profile
from scorer import Scored, location_ok, score, title_relevant
from sources import fetch_boards, linkedin_fill_details, linkedin_search, log

HERE = Path(__file__).parent
OUT = HERE / "results"
SEEN_FILE = OUT / "seen.json"


def dedupe(items: list[Scored]) -> list[Scored]:
    best: dict[str, Scored] = {}
    for s in items:
        key = re.sub(r"\W+", " ", f"{s.job.company} {s.job.title}".lower()).strip()
        if key not in best or s.score > best[key].score:
            best[key] = s
    return list(best.values())


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description="Find jobs that match your resume.")
    ap.add_argument("--config", default=str(HERE / "config.json"))
    ap.add_argument("--resume")
    ap.add_argument("--quick", action="store_true", help="fewer LinkedIn queries/pages")
    ap.add_argument("--no-linkedin", action="store_true")
    ap.add_argument("--no-open", action="store_true", help="don't open the HTML report")
    args = ap.parse_args()

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    li = cfg["linkedin"]
    if args.quick:
        li["queries"] = li["queries"][:4]
        li["pages_per_query"] = 1
        li["fetch_descriptions_for_top"] = 40

    profile = load_profile(args.resume or cfg["resume_path"])
    log(f"Resume skills ({len(profile.skills)}): {', '.join(sorted(profile.skills))}\n")

    candidates = []
    if li.get("enabled") and not args.no_linkedin:
        log("Searching LinkedIn ...")
        li_jobs = [j for j in linkedin_search(li) if title_relevant(j.title)]
        # Rank by title-only score, then pull full descriptions for the most promising.
        li_jobs.sort(key=lambda j: score(j, profile.skills, cfg).score, reverse=True)
        top = li_jobs[: int(li.get("fetch_descriptions_for_top", 100))]
        log(f"Fetching descriptions for {len(top)} of {len(li_jobs)} LinkedIn jobs ...")
        linkedin_fill_details(top)
        candidates += li_jobs

    log("\nFetching company & remote boards ...")
    candidates += [j for j in fetch_boards(cfg) if title_relevant(j.title) and location_ok(j, cfg)]

    scored = dedupe([score(j, profile.skills, cfg) for j in candidates])
    results = sorted((s for s in scored if s.score >= cfg.get("min_score", 0)),
                     key=lambda s: s.score, reverse=True)[: cfg.get("max_results", 200)]

    OUT.mkdir(exist_ok=True)
    seen = set(json.loads(SEEN_FILE.read_text())) if SEEN_FILE.exists() else set()
    new_keys = {s.job.key for s in results} - seen
    SEEN_FILE.write_text(json.dumps(sorted(seen | {s.job.key for s in results})))

    stamp = datetime.now().strftime("%Y-%m-%d_%H%M")
    csv_path = OUT / f"jobs_{stamp}.csv"
    html_path = OUT / f"jobs_{stamp}.html"
    write_csv(csv_path, results, new_keys)
    write_html(html_path, results, new_keys, profile.skills, len(candidates))
    (OUT / "latest.html").write_text(html_path.read_text(encoding="utf-8"), encoding="utf-8")

    log(f"\n{len(candidates)} relevant postings scanned -> {len(results)} matches "
        f"(score >= {cfg.get('min_score', 0)}), {len(new_keys)} new since last run.\n")
    for i, s in enumerate(results[:25], 1):
        flag = "NEW " if s.job.key in new_keys else "    "
        log(f"{i:>2}. [{s.score:>3}] {flag}{s.job.title[:55]:<55} | {s.job.company[:24]:<24} | "
            f"{s.job.location[:28]}")
    log(f"\nReport: {html_path}\nCSV:    {csv_path}")
    if not args.no_open:
        webbrowser.open(html_path.resolve().as_uri())


def write_csv(path: Path, results: list[Scored], new_keys: set[str]) -> None:
    with path.open("w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["score", "new", "title", "company", "location", "posted", "source",
                    "min_years", "matched_skills", "missing_skills", "notes", "url"])
        for s in results:
            j = s.job
            w.writerow([s.score, "yes" if j.key in new_keys else "", j.title, j.company,
                        j.location, j.posted, j.source, s.min_years if s.min_years is not None else "",
                        "; ".join(s.matched), "; ".join(s.missing), "; ".join(s.reasons), j.url])


def write_html(path: Path, results: list[Scored], new_keys: set[str],
               skills: set[str], scanned: int) -> None:
    data = {
        "generated": datetime.now().isoformat(timespec="seconds"),
        "scanned": scanned,
        "skills": sorted(skills),
        "jobs": [{
            "key": s.job.key, "score": s.score, "new": s.job.key in new_keys,
            "title": s.job.title, "company": s.job.company, "location": s.job.location,
            "posted": s.job.posted[:10], "source": s.job.source, "url": s.job.url,
            "min_years": s.min_years, "matched": s.matched, "missing": s.missing,
            "reasons": s.reasons,
        } for s in results],
    }
    # Escape "</" so job text can never close the <script> tag it is embedded in.
    payload = json.dumps(data, ensure_ascii=False).replace("</", r"<\/")
    template = (HERE / "report_template.html").read_text(encoding="utf-8")
    path.write_text(template.replace("/*__DATA__*/", payload), encoding="utf-8")


if __name__ == "__main__":
    main()
