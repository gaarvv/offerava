# Offerava

Live at **https://offerava.vercel.app**. Pushing to `main` deploys to Vercel automatically.

Offerava finds US tech jobs for international students on F-1 visas and OPT. It reads employers' own career pages
every day: about 290 Greenhouse, Lever, Ashby, Workday, SmartRecruiters and Workable boards, plus the career sites of
Amazon, Google, Microsoft, Apple, IBM, Atlassian, Oracle, JPMorgan Chase and Vanderbilt University.

- **Match:** every opening gets a score out of 100 against your resume, with the parts of the score shown.
- **Visa facts:** each company's H-1B approval history and E-Verify status from USCIS data, a filter for employers that
  can usually file outside the H-1B lottery, and what the posting itself says about sponsorship and pay.
- **AI resume:** a one-page resume written for the job you pick, checked in three further passes, including one against
  invented facts.
- **Fresh listings:** postings older than 90 days and recruiters' test listings are left out, and a posting is checked
  with the job board before a resume is written for it.

AI resumes come with a pass: 15 for $12 (2 weeks), 25 for $19 (30 days) or 50 for $39 (3 months), up to 5 a day, as
one-time payments that never renew. Free accounts and visitors never reach a model. `aimeter.py` meters every model call
and holds the limits: per resume, per account and for the whole site, a day and a month. Checkout runs on Dodo Payments
and opens once its keys are set (see "Payments" below).

Offerava began as a site for jobs in India and moved to the US in November 2026. The Razorpay and UPI code is kept only
to finish orders made before then, and the Indian job sites are off unless `ENABLE_INDIA_SITES=1`.

## Run locally

```
pip install -r requirements.txt
cp .env.example .env              # DEMO_PAYMENTS=1 gives a fake checkout for testing
DB_PATH=data/us.db python -c "import json, jobstore; jobstore.refresh(json.load(open('config.json')), linkedin=False)"
                                  # first time only: fill the US job pool (~13 min; a few once descriptions are saved)
DB_PATH=data/us.db uvicorn server:app --reload   # http://127.0.0.1:8000
```

Find more employers' boards with `python tools/discover_us_boards.py --write` (add names to its `SEED` list).

**Refreshing in production.** A full US refresh takes longer than a Vercel function may run (300 s), so the daily
refresh runs in GitHub Actions (`.github/workflows/refresh.yml`, 05:00 and 17:00 US Eastern) and writes straight to
the database. Add the repository secret `MONGODB_URI` or `DATABASE_URL`, whichever the site uses on Vercel; without
either, the workflow falls back to calling the site's own `/api/cron/refresh`, which only gets through what fits in 300 seconds.

## How it works

| Piece | File |
|---|---|
| Scrapers (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Workable, remote boards, optional LinkedIn) and the Big Tech career sites in `config.json` → `career_sites` (Amazon, Google, Microsoft, Apple, IBM, Atlassian, and Oracle-hosted sites such as Oracle, JPMorgan Chase and Vanderbilt) | `sources.py` |
| Job pool: scrape → analyze once → database → in-memory | `jobstore.py`, `db.py` |
| Storage: SQLite locally, MongoDB or Postgres when hosted (the same SQL runs on all three) | `db.py`, `sqlmongo.py` |
| US geography: which locations count, and metro areas | `region.py` |
| Sponsorship and pay, read from the posting's own words | `usfacts.py` |
| Company records: H-1B approvals, E-Verify, cap-exempt employers | `h1b.py`, `everify.py`, `capexempt.py` |
| Scoring 0–100 (skills, title, seniority, recency) | `scorer.py`, `skills.py` |
| Web API: auth, resume upload/builder, matches, billing | `server.py` |
| Roles a user can pick at onboarding (title patterns, live counts); their picks drive title fit | `roles.py` |
| LaTeX resume: fields → Jake's-Resume `.tex`, an in-browser TeX interpreter that typesets it live (CMU Serif, A4), and `TeX.fit()`, which tunes spacing so a resume fills exactly one page | `static/latex.js`, `static/latex.css` |
| Dodo Payments checkout, payment lookup and signed webhook (and Razorpay/UPI, for old orders only) | `payments.py` |
| Optional extra sources at search time: JSearch and Adzuna (with keys), LinkedIn (`ENABLE_LINKEDIN=1`), Indian job sites (`ENABLE_INDIA_SITES=1`); title, place, work-type and experience filters | `livesearch.py` |
| Reading a resume, the resume-vs-job score and its honest ceiling, the four-pass AI writer and the rules that keep it truthful | `resumeai.py` |
| The search flow: visitors (`gid` cookie, merged into the account at sign-in), `/api/profile`, `/api/search`, `/api/results`, `/api/ai-resume` | `server.py` |
| Per-job ATS check + rule-based tailoring drafts (older endpoints) | `ats.py` |
| AI tailoring + referral/cold-email drafts (Claude, optional) | `ai.py` |
| Email (reset, verification) + Pro job alerts via Resend | `emailer.py`, `alerts.py` |
| Resume Fix delivery kit (retired; finishes old India orders) | `fulfil.py` |
| Abandoned-checkout, Pro-expiring and win-back emails | `lifecycle.py` |
| Rate limits (shared by every server, in the database) and the browser security headers | `guard.py` |
| Vercel entrypoint, daily cron, 2nd refresh via GitHub Actions | `api/index.py`, `vercel.json`, `.github/workflows/refresh.yml` |
| Frontend, no build step: the shared look (type, colour, buttons, bar, footer), the app's screens, the pages the server draws, the H-1B stamps | `static/base.css`, `ui.css`, `pages.css`, `stamp.js` |
| Frontend: the landing page, the app, its palette and shortcuts, the LaTeX preview | `static/landing.js`, `app.js`, `ux.js`, `latex.js` |
| CLI for personal use | `main.py` (`--cached` matches instantly from the pool) |

Matching runs against the cached pool, so a user's matches come back in milliseconds.

## Tests

```
pip install -r requirements-dev.txt
python tests/run_all.py
```

GitHub runs the same on every push (`.github/workflows/tests.yml`). Each file runs in its own process: some of them
share state and fail when pytest runs them all in one. A new inline script or a file from another host has to be
allowed in `guard.py`, or browsers will refuse it; `tests/test_protections.py` says so first.

## Deploy (cheapest first)

| Option | Cost | Notes |
|---|---|---|
| **Vercel Hobby + a hosted database** (live: offerava.vercel.app) | Vercel: free; the database depends on the host | `vercel.json` + `api/index.py`; set `MONGODB_URI` (MongoDB Atlas) or `DATABASE_URL` (Postgres); if both are set, MongoDB is used. Vercel Cron also refreshes jobs daily at 04:00 UTC (Hobby allows one cron run a day) |
| **Oracle Cloud Always Free** (ARM VM) | ₹0 | 2 OCPU / 12 GB free since mid-2026; needs a card at signup; free ARM capacity can be "out of stock" in a region, retry or pick another |
| **Fly.io** | ~$2–4/mo | `fly.toml` included (its region is still Mumbai; change `primary_region` for US users), 512 MB machine + 1 GB volume |
| Hetzner / DigitalOcean VPS | ~$4–6/mo | same Docker setup as Oracle |

**Any VPS (Oracle free / Hetzner / DO):** install Docker, clone the repo, `cp .env.example .env`
and fill it in (set `DOMAIN`, `SITE_URL`, `ADMIN_EMAILS`, Dodo Payments keys; delete `DEMO_PAYMENTS`),
point your domain's A record at the server IP, then:

```
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
```

Caddy issues and renews HTTPS for your domain automatically. Open ports 80 and 443 in the
cloud firewall (Oracle: VCN security list *and* the VM's iptables).

**Fly.io:** see the commands at the top of `fly.toml`.

**Domain:** use Cloudflare for DNS (free); turn on Cloudflare Web
Analytics there and put the token in `CF_ANALYTICS_TOKEN`.

**Payments:** put your Dodo Payments keys in `.env.dodo`, then run `python tools/dodo_setup.py` to see what would change
and add `--apply` to create the three passes and set the Vercel variables. The webhook address is
`https://YOUR-DOMAIN/api/billing/dodo-webhook`.

After deploying: fill in `static/legal.html`, and submit `/sitemap.xml` in
Google Search Console. See `GROWTH.md` for getting your first users.

## Notes

- Keep `ENABLE_LINKEDIN=0` on the public site: LinkedIn's terms prohibit scraping, and
  reselling that data is the kind of use they enforce against. Greenhouse/Lever/Ashby and the
  remote boards are public APIs meant for this. Add more companies in `config.json`.
- Run a single uvicorn worker: the job pool and scheduler live in process memory.
- The AI resume writer uses Claude when `ANTHROPIC_API_KEY` is set, else Gemini when `GEMINI_API_KEY` is set
  (the free tier, for testing; Google may use free-tier prompts to improve its models), else the rule-based
  reader and `quick_tailor`. `AI_PROVIDER=anthropic|gemini` forces one. `/api/config` shows `"writer": true`
  when one is active.
