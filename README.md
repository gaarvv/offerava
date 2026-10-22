# HireOrbit

Upload a resume, get fresh jobs ranked by how well you fit, and build an ATS-friendly resume.
Free tier shows the top matches; Pro (paid via Razorpay) unlocks everything.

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
| Scrapers (Greenhouse, Lever, Ashby, Remotive, RemoteOK, optional LinkedIn) | `sources.py` |
| Job pool: scrape → analyze once → SQLite → in-memory | `jobstore.py`, `db.py` |
| Scoring 0–100 (skills, title, seniority, recency) | `scorer.py`, `skills.py` |
| Web API: auth, resume upload/builder, matches, billing | `server.py` |
| Razorpay orders, signature verification, webhook | `payments.py` |
| Frontend (no build step) + three.js scene | `static/` |
| CLI for personal use | `main.py` (`--cached` matches instantly from the pool) |

Matching runs against the cached pool, so a user's matches come back in milliseconds.

## Deploy (Render)

1. Render dashboard → **New → Blueprint** → pick this repo. `render.yaml` sets everything up
   (Starter instance + 1 GB disk for the SQLite DB, Singapore region).
2. Set `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` in the service's Environment tab.
3. Settings → **Custom Domains** → add your domain, then add the CNAME record Render shows
   at your registrar. HTTPS is automatic.
4. Razorpay → Webhooks → `https://YOUR-DOMAIN/api/billing/webhook`, events `payment.captured`
   and `order.paid`; put the secret in `RAZORPAY_WEBHOOK_SECRET`.
5. Fill in the `[PLACEHOLDERS]` in `static/legal.html`. Razorpay checks for these pages
   before activating live payments.

## Notes

- Keep `ENABLE_LINKEDIN=0` on the public site: LinkedIn's terms prohibit scraping, and
  reselling that data is the kind of use they enforce against. Greenhouse/Lever/Ashby and the
  remote boards are public APIs meant for this. Add more companies in `config.json`.
- Run a single uvicorn worker: the job pool, scheduler and rate limiter live in process memory.
