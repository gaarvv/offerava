# OfferOrbit

Live at **https://offerorbit.vercel.app**. Pushing to `main` deploys to Vercel automatically.

Upload a resume, get fresh jobs ranked by how well you fit, and build an ATS-friendly resume.
Free shows every match; Pro unlocks tailoring, unlimited ATS checks and alerts. Resume Fix (₹199) is a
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
| Scrapers (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Workable, remote boards, optional LinkedIn) | `sources.py` |
| Job pool: scrape → analyze once → SQLite → in-memory | `jobstore.py`, `db.py` |
| Scoring 0–100 (skills, title, seniority, recency) | `scorer.py`, `skills.py` |
| Web API: auth, resume upload/builder, matches, billing | `server.py` |
| Roles a user can pick at onboarding (title patterns, live counts); their picks drive title fit | `roles.py` |
| LaTeX resume: fields → Jake's-Resume `.tex`, and an in-browser TeX interpreter that typesets it live (CMU Serif, A4) | `static/latex.js`, `static/latex.css` |
| Razorpay orders, signature verification, webhook | `payments.py` |
| Per-job ATS check + rule-based tailoring drafts | `ats.py` |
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
