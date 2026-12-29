# Offerava growth playbook (US)

Rewritten 2026-12-04 for the US product. The India playbook (UPI, Telegram digest, college WhatsApp groups) is in git history.

**Who it's for first:** international students and new grads on F-1/OPT looking for entry-level software jobs in the US.
They have the sharpest pain (most postings say nothing about sponsorship, and sorting it out by hand takes hours),
they gather in a few findable places, and they pay for job-search tools. US citizens are the second audience, through
the same SEO pages.

**The one number for the first 30 days:** people who *add a resume*. That is when the product clicks (every job gets a
score). Every post, page and link should push there. Revenue follows once checkout is on (see "Blockers").

## Blockers before spending any effort on traffic

1. **Checkout is off.** Dodo Payments needs the sign-up finished and its keys + product ids on Vercel
   (`DODO_PAYMENTS_API_KEY`, `DODO_PAYMENTS_WEBHOOK_KEY`, `DODO_PRODUCTS`). Until then every "Get a pass" click is lost.
2. **No domain, so no email.** Resend can't send from a vercel.app address: no welcome, no "your pass ends" or
   win-back emails. Buy the domain, verify it in Resend, set `SITE_URL` to it (sitemap and share links use it).
3. **Search Console.** On the domain, submit `/sitemap.xml` (about 200 URLs: job lists, visa lists, 175 H-1B company pages).

## What we say (the wedge)

> Most job postings never say whether they sponsor. Offerava shows you both: what the posting says, and how many new
> H-1Bs USCIS approved for that company last year. Then it scores every job against your resume.

In a test search of 400 entry-level jobs, **1** posting said it sponsors; **336** were at companies with new H-1B approvals
on record. That gap is the pitch. Always say where the number comes from (USCIS Employer Data Hub, fiscal 2026, the latest full year) and that
it's history, not a promise. That honesty is the difference from tools that guess.

## Competitors (check prices before quoting them)

| Product | What it does | Price (Oct 2026) |
|---|---|---|
| Jobright.ai | AI job matching + resume tailoring, H-1B filters | ~$20–40/mo |
| Teal | Resume builder + job tracker | $29 / 30 days |
| Careerflow | Resume, LinkedIn optimizer, tracker | paid tiers |
| H1BGrader / MyVisaJobs | H-1B filing data, no matching | free, ad-funded |
| **Offerava** | Matching + sponsorship from both sources + AI resumes | **$12 / 2 weeks, $19 / 30 days, $39 / 3 months**, no renewal |

**Edge:** passes that don't renew (people in an active search hate subscriptions), and sponsorship shown from two
labelled sources instead of one guess.

## Channels, in order

1. **SEO, compounding (live).** Pages built from our own data, refreshed daily:
   - `/h1b`: which tech companies sponsor, with open entry-level jobs beside each.
   - `/h1b/<company>`: "Does Stripe sponsor H-1B visas?" (175 pages, FAQ markup for rich results).
   - `/jobs/visa-sponsorship-jobs` and `/jobs/visa-sponsorship-jobs-<city>` (8 metros).
   - `/jobs/new-grad-software-jobs`, city and skill pages.
   Next to add once these are indexed: "<company> new grad jobs" pages and H-1B pages per city.
   Watch them in the dashboard → SEO pages, and in Search Console.
2. **Reddit (week 1).** r/f1visa, r/OPT, r/csMajors, r/cscareerquestions, r/internationalstudents. Read each
   sub's self-promotion rules first. The post that works there is useful on its own: "I pulled USCIS H-1B data for
   175 tech companies and matched it to their open new grad jobs. Here's the list" linking `/h1b`, then answer every
   comment. One sub per day at most. Tag: `?utm_source=reddit_f1visa` (one tag per sub).
3. **University international-student channels (week 1–2).** International student offices, CS department
   newsletters, ISSS WhatsApp/Discord groups, Indian/Chinese student associations. Offer a coupon per school
   (dashboard → Coupon codes, e.g. `ASU20`) so the Channels table shows which school converts.
4. **LinkedIn (ongoing).** Your own posts, built in public: one number from the data each week ("SpaceX has 33
   entry-level jobs open; every one asks for citizenship"). Pin the link in a comment. `?utm_source=linkedin`.
5. **Short video (when the 9:16 cut is done).** The trailer for TikTok, Reels and Shorts; then 15 s clips of one
   number each. `?utm_source=tiktok` etc. in the bio link.
6. **Product Hunt / Hacker News (after 50 resumes and a few quotes).** Show HN works best with the data angle.

**Tag every link.** The dashboard credits each person to their first visit's `utm_source` (else the referring site),
and shows per channel how many added a resume, made an account, wrote an AI resume and paid. Untagged links land in
"direct" and teach you nothing.

## Ready-to-post copy

**Reddit (r/f1visa, r/csMajors)**
> **Title:** I matched USCIS H-1B approval data to 400 open new grad jobs. 1 posting says it sponsors; 336 are at companies that did last year.
>
> Most postings don't mention sponsorship at all, so I pulled USCIS's public Employer Data Hub (fiscal 2026 is the
> latest full year) and matched it to the employers' own career pages. List of 175 companies with their counts and
> open jobs: [link]/h1b?utm_source=reddit_f1visa
>
> Caveats: it's history, not a promise for one job, and counts only cover the legal names I could match. What would
> make this more useful to you?

**LinkedIn**
> Most new grad job postings never say whether they sponsor a visa. I checked 400: one did.
>
> So Offerava now shows two things side by side: what the posting says, and how many new H-1Bs USCIS approved for
> the company last year. Then it scores every job against your resume and rewrites it for the ones you pick.
>
> Free to try, no account needed. Link in comments.

**Student group message**
> Built a free tool for international students: upload your resume and it shows new grad software jobs ranked by fit,
> with each company's H-1B record from USCIS next to it. [link]?code=SCHOOL20&utm_source=school_name

## Pricing tactics

- Free stays useful: every job, every score, every filter, what a rewrite could add. AI resumes are what the pass is for.
- The 3-month Season pass is the anchor (OPT clocks and recruiting seasons are about 3 months).
- Launch code: 30% off for the first 100 buyers, with a real end date. Per-school codes for attribution.
- If the dashboard shows checkouts started and not finished, add a cheaper one-week pass before cutting prices.

## Weekly ritual (30 minutes)

1. Dashboard → **Conversion funnel**: find the step with the biggest drop. (It counts people, not clicks; a guest
   who uploads and signs up later counts once.)
2. Dashboard → **Channels**: which source brought people who *added a resume*, not just visitors. Do more of that one.
3. Watch 10 Microsoft Clarity recordings (`CLARITY_ID`) of people at the drop step.
4. Fix that one thing, post once in the best channel. Repeat.

## Data upkeep

- H-1B data: `python tools/h1b_build.py <folder of USCIS CSVs> --review`, then read the matches before committing
  `h1b_data.py`. Each year's file downloads from the Data Hub's "H1B Public" sheet as CSV (the command is in the
  script's docstring). USCIS adds a quarter at a time; refresh each October, when the fiscal year just ended is whole,
  and pass `--partial YYYY` for any year that isn't. The numbers in the drafts above came from the FY2022 data: rerun
  the 400-job test before posting them.
- New companies: add them to `config.json`, then rerun the build so their H-1B record is matched (check the review list
  for false matches: generic names need an alias in `ALIASES`).
