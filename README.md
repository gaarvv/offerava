# Resume Job Scraper

Reads your resume, scrapes fresh job postings, and ranks them by how well they fit you.

```
pip install -r requirements.txt
python main.py            # full run (~4 min), opens an HTML report
python main.py --quick    # ~1 min
python main.py --resume path/to/resume.pdf
```

**Sources** (all public, no login): LinkedIn guest job search (India, last 7 days, entry/associate),
Greenhouse / Lever / Ashby company boards (list in `config.json`), Remotive + RemoteOK (global remote only).

**Score (0-100)** = title fit (25) + skill overlap with your resume (50) + experience fit
(senior titles / "3+ years" penalised, junior/fresher boosted) + recency.

Output goes to `results/`: `latest.html` (filterable, sortable report), a timestamped CSV, and
`seen.json` so later runs flag postings that are **NEW**.

Tune everything in `config.json`: search queries, companies, locations, `min_score`,
`years_of_experience`. Add skills to `skills.py`.
