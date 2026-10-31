# OfferOrbit

Live at **https://offerorbit.vercel.app**. Pushing to `main` deploys to Vercel automatically.

Upload a resume (no account needed), say the titles, experience, cities and work type you want, and OfferOrbit
searches job sites and company career pages, scores your resume against every opening, and writes a new resume
for the one you pick. AI resumes need a free account: 3 a day, reset at midnight IST; Pro gets 25 a day plus a
referral message and cold email with each. Resume Fix (₹149) is a
done-for-you rewrite delivered by email. Payments go through Razorpay when its keys are set, otherwise by
direct UPI (`UPI_ID`): the buyer enters their UTR and you approve it in the "Needs you" queue on `/#/admin`.

## Run locally

```
pip install -r requirements.txt
cp .env.example .env              # DEMO_PAYMENTS=1 gives a fake checkout for testing
python main.py --no-linkedin --no-open   # first time only: fill the job pool (~1 min)
uvicorn server:app --reload       # http://127.0.0.1:8000
```

The server also refreshes the job pool in the background every `REFRESH_HOURS`.

## How it works

| Piece | File |
|---|---|
| Scrapers (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Workable, remote boards, optional LinkedIn) and the Big Tech career sites in `config.json` → `career_sites` (Amazon, Google, Microsoft, Apple, IBM, Atlassian, Oracle-hosted sites such as Oracle and JPMorgan Chase) | `sources.py` |
| Job pool: scrape → analyze once → SQLite → in-memory | `jobstore.py`, `db.py` |
| Scoring 0–100 (skills, title, seniority, recency) | `scorer.py`, `skills.py` |
| Web API: auth, resume upload/builder, matches, billing | `server.py` |
| Roles a user can pick at onboarding (title patterns, live counts); their picks drive title fit | `roles.py` |
| LaTeX resume: fields → Jake's-Resume `.tex`, an in-browser TeX interpreter that typesets it live (CMU Serif, A4), and `TeX.fit()`, which tunes spacing so a resume fills exactly one page | `static/latex.js`, `static/latex.css` |
| Razorpay orders, signature verification, webhook | `payments.py` |
| Live search: LinkedIn (when `ENABLE_LINKEDIN=1`), Hirist, Instahyre, Internshala, JSearch, Adzuna; title, place, work-type and experience filters | `livesearch.py` |
| Reading a resume, the resume-vs-job score and its honest ceiling, the four-pass AI writer and the rules that keep it truthful | `resumeai.py` |
| The search flow: visitors (`gid` cookie, merged into the account at sign-in), `/api/profile`, `/api/search`, `/api/results`, `/api/ai-resume` | `server.py` |
| Per-job ATS check + rule-based tailoring drafts (older endpoints) | `ats.py` |
| AI tailoring + referral/cold-email drafts (Claude, optional) | `ai.py` |
| Email (reset, verification) + Pro job alerts via Resend | `emailer.py`, `alerts.py` |
| Resume Fix delivery kit (shortlist, rewrite, referrals) | `fulfil.py` |
| Abandoned-checkout, Pro-expiring and win-back emails | `lifecycle.py` |
| Vercel entrypoint, daily cron, 2nd refresh via GitHub Actions | `api/index.py`, `vercel.json`, `.github/workflows/refresh.yml` |
| Frontend (no build step) + three.js scene | `static/` |
| CLI for personal use | `main.py` (`--cached` matches instantly from the pool) |

Matching runs against the cached pool, so a user's matches come back in milliseconds.

## Deploy (cheapest first)

| Option | Cost | Notes |
|---|---|---|
| **Vercel Hobby + Neon Postgres** (live: offerorbit.vercel.app) | ₹0 | `vercel.json` + `api/index.py`; `DATABASE_URL` switches storage to Postgres; Vercel Cron refreshes jobs daily at 9:30 IST (Hobby allows one cron run a day) |
| **Oracle Cloud Always Free** (ARM VM) | ₹0 | 2 OCPU / 12 GB free since mid-2026; needs a card at signup; free ARM capacity can be "out of stock" in a region, retry or pick another |
| **Fly.io**, Mumbai | ~$2–4/mo | `fly.toml` included, 512 MB machine + 1 GB volume |
| Hetzner / DigitalOcean VPS | ~$4–6/mo | same Docker setup as Oracle |

**Any VPS (Oracle free / Hetzner / DO):** install Docker, clone the repo, `cp .env.example .env`
and fill it in (set `DOMAIN`, `SITE_URL`, `ADMIN_EMAILS`, Razorpay keys; delete `DEMO_PAYMENTS`),
point your domain's A record at the server IP, then:

```
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build
```

Caddy issues and renews HTTPS for your domain automatically. Open ports 80 and 443 in the
cloud firewall (Oracle: VCN security list *and* the VM's iptables).

**Fly.io:** see the commands at the top of `fly.toml`.

**Domain:** a `.in` costs ~₹500–800/yr. Use Cloudflare for DNS (free); turn on Cloudflare Web
Analytics there and put the token in `CF_ANALYTICS_TOKEN`.

After deploying: Razorpay → Webhooks → `https://YOUR-DOMAIN/api/billing/webhook` (events
`payment.captured`, `order.paid`), fill in `static/legal.html`, and submit `/sitemap.xml` in
Google Search Console. See `GROWTH.md` for getting your first users.

## Notes

- Keep `ENABLE_LINKEDIN=0` on the public site: LinkedIn's terms prohibit scraping, and
  reselling that data is the kind of use they enforce against. Greenhouse/Lever/Ashby and the
  remote boards are public APIs meant for this. Add more companies in `config.json`.
- Run a single uvicorn worker: the job pool, scheduler and rate limiter live in process memory.
- The AI resume writer uses Claude when `ANTHROPIC_API_KEY` is set, else Gemini when `GEMINI_API_KEY` is set
  (the free tier, for testing; Google may use free-tier prompts to improve its models), else the rule-based
  reader and `quick_tailor`. `AI_PROVIDER=anthropic|gemini` forces one. `/api/config` shows `"writer": true`
  when one is active.
