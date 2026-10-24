# OfferOrbit growth playbook

Goal for the first 30 days: **500 visitors → 100 signups → 5 paying users.** Revenue comes later;
right now every channel should push people to *upload a resume*, because that's when the product clicks.

## Where you stand vs. competitors (Oct 2026)

| Product | What it does | Price |
|---|---|---|
| Jobright.ai | AI job matching + resume tailoring (US-focused) | ~$20–40/mo |
| Teal | Resume builder + job tracker | $29 / 30 days |
| Careerflow | Resume, LinkedIn optimizer, tracker | paid tiers, limited free |
| CV Prime / ResumeGyani (India) | Resume builder + ATS check | ₹249/mo, ₹299/7 days–₹1,499/yr |
| AutoApplyMax (India) | Resumes + Naukri/LinkedIn autofill | ₹579/mo |
| **OfferOrbit** | Job matching **and** resume builder, INR + UPI | **₹199/mo, ₹1,499/yr** |

**Your edge:** Indian tools are resume builders; the matching tools are US-priced. OfferOrbit is the
only one doing *fresh jobs ranked against your resume* at an Indian-student price. Say that in every post.

**Their playbook to borrow (patterns, not content):** a generous free tier with a visible paywall
(Jobright), weekly/short plans for active searchers (Teal, ResumeGyani), and ATS-score hooks
(everyone). Don't copy their designs or text; that's both a legal risk and a credibility killer.

## Channels, in order of effort vs. payoff

1. **Your own LinkedIn (day 1).** You're a 2026 grad: your network *is* the target market.
   Post the build story + a screenshot of your own match results. Pin a comment with the link.
2. **Telegram channel (day 1, then automatic).** Create `@offerorbit_jobs`, make a bot with
   @BotFather, add it as channel admin, set `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`. The server
   posts 10 fresh entry-level jobs every morning at 9:30 IST with a link back. Share the channel in
   college / placement WhatsApp groups. Job channels grow on their own once they're useful.
3. **College groups (week 1).** Chandigarh University batch groups, placement cell, juniors.
   Offer the first 50 users from your college a free month (give them Pro manually from the DB, or
   ask me to add coupon codes).
4. **Reddit (week 1–2).** r/developersIndia allows showcase posts on specific days. Read the rules
   first, post once, answer every comment. Never spam multiple subs the same day.
5. **Peerlist + Product Hunt (week 2).** Peerlist's audience is Indian devs; launch there first,
   Product Hunt after you have 20+ users and a few testimonials.
6. **SEO (compounding).** `/jobs/react-developer-jobs`, `/jobs/software-jobs-bengaluru` etc. are
   already live and listed in `/sitemap.xml`. Submit the sitemap in Google Search Console on
   launch day. These pages update every few hours, which Google likes.

**Always tag links** so the dashboard shows what worked:
`https://yourdomain/?utm_source=linkedin`, `?utm_source=reddit`, `?utm_source=whatsapp_cu`, …

## Ready-to-post copy

**LinkedIn**
> I got tired of scrolling 200 job posts to find 5 I actually qualified for, so I built a tool for it.
>
> OfferOrbit reads your resume, pulls fresh openings from company career pages every few hours,
> and scores every job 0–100 on your actual skills, the experience it asks for, and how new it is.
> It also tells you which skills each job wants that your resume is missing.
>
> Built with FastAPI, three.js and a lot of regex. Free for your top matches.
> Try it with your resume 👇 (link in comments)
>
> #freshers #placements #softwareengineering #jobsearch

**WhatsApp / Telegram groups**
> Made a free tool for our batch: upload your resume → it shows fresh SDE/full-stack/AI jobs ranked by
> how well you fit, plus which skills you're missing. New jobs every few hours. [link]?utm_source=whatsapp

**Reddit (r/developersIndia showcase)**
> **I built a job matcher for freshers that scores jobs against your resume [feedback wanted]**
> Body: what it does in 3 lines, how scoring works (skills/role/experience/freshness), what's free,
> one screenshot, and a direct question: "what would make you trust the score?"

## Pricing tactics for launch

- Keep Free genuinely useful (top 5 matches + skill gaps). The paywall is the *rest* of the list.
- Launch offer: first 100 buyers get the 3-month plan at ₹299. Scarcity + a real deadline.
- Add a 7-day plan (₹99) later if you see people starting checkout and not paying: students
  in an active search prefer short plans (Teal and ResumeGyani both sell them).

## Taking money before Razorpay is live

- Set `UPI_ID` (and `ADMIN_EMAILS`) on Vercel. Checkout then shows a UPI QR; buyers enter their UTR.
- Pay ₹1 to yourself through the flow from a second phone before announcing it. Some UPI apps refuse
  amount-prefilled links to personal UPI IDs; the QR and the plain UPI ID are the fallbacks.
- Twice a day, open `/#/admin` → **Needs you**. Match each UTR in your bank app, then Approve or Not received.
- **Resume Fix** orders sit in the same queue. Click **Prepare delivery**: it picks 15 open jobs for them,
  drafts referral messages and rewrites the resume (automatically with `ANTHROPIC_API_KEY`; otherwise copy the
  prompt into any chat assistant and paste its JSON reply back). Read it, add a personal note, click
  **Deliver**: they get an email and a page at `/#/fix` that loads the rewrite into the builder for a PDF.
  Deliver within 48 hours. `RESUME_FIX_MAX_OPEN` caps how many you take on at once.
- **Coupon codes** (dashboard → Coupon codes): e.g. `CU50`, 50% off, 50 uses, 7 days. "Copy link" gives
  `/?code=CU50&utm_source=code_cu50`; anyone opening it sees the discounted prices, and the Campaigns table
  shows how many came from it. A 100% code unlocks without payment (works even before payments are on),
  so cap its uses. Each person can use a code once.
- College offer: "Give someone Pro" on the dashboard grants N days to any account email, logged as ₹0.
- **Follow-up emails go out by themselves** with each daily refresh (needs `RESEND_API_KEY`): a nudge to
  anyone who started checkout 2h+ ago and didn't pay, a reminder 2 days before Pro ends, and a win-back
  right after it ends. Each at most once per person per window.
- The number that matters: the **First 50 uploaders who paid** tile. 0 of 50 means change the offer, not the traffic.

## Monitoring (what to check, how often)

| Question | Where |
|---|---|
| How many visitors, signups, sales today? | `yourdomain/#/admin` (set `ADMIN_EMAILS`) |
| Which post/channel brought people? | Dashboard → Campaigns + Referrers |
| Where do people drop off? | Dashboard → Conversion funnel |
| What are users actually doing on the page? | Microsoft Clarity recordings + heatmaps (free, set `CLARITY_ID`) |
| Payments, refunds, settlements | Razorpay dashboard |
| Is Google indexing the job pages? | Google Search Console (free) |

**Weekly ritual (30 min):** read the funnel, watch 10 Clarity recordings of people who signed up but
didn't upload a resume, fix the biggest drop, post once in the best channel. Repeat.
