/* The landing page (US). Landing.render(ctx) draws it into ctx.view and returns a stop() for when the page is left.

   The page in one line: your resume is the centre of an orbit, and every real opening circles it, closer the better
   it fits. The opening screen and the four chapters after it share one pinned 3D scene (orbit.js) with a camera shot
   per chapter; the page glides from chapter to chapter and stops on each (glide.js, mouse and trackpad; touch screens
   snap). After the story, each section is a claim with its proof, one screen each:
     story   for F-1 / OPT students: H-1B records, straight from the company, no-sponsor postings marked, orbit by fit, rewrite
     fine    the posting's own words: years, sponsorship, pay, work style
     score   the score shows its work (today's job a rewrite lifts most, for the sample resume, from the live pool)
     resume  one page, nothing made up (the LaTeX page the writer produces)
     compare what you get, next to the usual job apps
     pricing passes that end, no renewals
     faq, close
   Every number on the page is live (/api/sample) or a sample that says it is one. */
(() => {
  // A fictional new grad (the same one /api/sample scores jobs against), for the typeset page. Marked as a sample.
  const LX_RESUME = {
    basics: { name: 'Maya Chen', role: 'Software Engineer · React, TypeScript, Python, PostgreSQL, AWS',
      email: 'maya.chen@example.com', phone: '(555) 010-0144', location: 'New York, NY',
      links: 'github.com/mayachen-sample · linkedin.com/in/mayachen-sample' },
    summary: '',
    education: [{ school: 'University of Michigan, Ann Arbor', degree: 'B.S. in Computer Science, minor in Statistics', start: 'Aug 2022', end: 'May 2026', score: 'GPA 3.7/4.0' }],
    experience: [
      { role: 'Software Engineering Intern', company: 'Ledgerline · payments platform for 9,000 small businesses', start: 'May 2025', end: 'Aug 2025', location: 'New York, NY',
        bullets: [
          'Built a **payment-disputes dashboard** in React and TypeScript that cut a support agent’s review from **6 minutes to 50 seconds**, used by 40 agents daily',
          'Wrote **REST APIs in Python (FastAPI)** over PostgreSQL for dispute evidence; added contract tests that caught **3 bugs** before release',
          'Moved the dispute export job from a cron script to an **AWS Lambda** queue, ending missed nightly runs (**0 failures** in 10 weeks)',
          'Paired with the data team to define **4 dispute-rate metrics** now on the weekly operations report',
        ].join('\n') },
      { role: 'Research Assistant', company: 'Michigan HCI Lab', start: 'Jan 2025', end: 'Apr 2025', location: 'Ann Arbor, MI',
        bullets: [
          'Cleaned and analyzed **40,000 survey responses** in Python (pandas) and SQL; findings went into a CHI late-breaking paper',
          'Built a small Flask tool that let 3 researchers tag open-ended answers, replacing a shared spreadsheet',
        ].join('\n') },
    ],
    projects: [
      { name: 'Course planner', stack: 'Next.js, Node.js, PostgreSQL, AWS', link: 'github.com/mayachen-sample/planner',
        bullets: 'Planner that checks prerequisites and seat counts; **1,200 students** used it in its first term\nCut page load from **3.1 s to 0.9 s** with server rendering and a Postgres index on section lookups' },
      { name: 'Distributed key-value store', stack: 'Go, Raft, gRPC', link: 'github.com/mayachen-sample/kv',
        bullets: 'Raft leader election and log replication from the paper; stays available after losing **any 2 of 5 nodes**\nPassed **150 partition and crash tests** in the course’s grading harness' },
    ],
    skills: [
      { group: 'Languages', items: 'Python, TypeScript, JavaScript, Go, SQL, Java' },
      { group: 'Web & backend', items: 'React, Next.js, Node.js, FastAPI, Flask, REST APIs, gRPC' },
      { group: 'Data & cloud', items: 'PostgreSQL, pandas, AWS (Lambda, S3, RDS), Docker, Git, GitHub Actions' },
    ],
    extras: [{ title: 'Leadership', items: 'Teaching assistant, EECS 281 (Data Structures and Algorithms), 2 terms, 60 students a section\nOrganizer, MHacks 2025: ran the API workshop for 300 participants' }],
  };

  const PLANS = [
    { id: 'free', name: 'Free', price: '$0', per: 'forever', note: 'No card' },
    { id: 'sprint', name: 'Sprint', price: '$12', per: '2 weeks', note: '86¢ a day', resumes: 15 },
    { id: 'month', name: 'Month', price: '$19', per: '30 days', note: '63¢ a day', resumes: 25 },
    { id: 'season', name: 'Season', price: '$39', per: '3 months', note: '43¢ a day', resumes: 50, hot: 'Most popular' },
  ];
  const PRO = ['A referral note and cold email with each', 'Email when a strong new match posts', 'Everything in Free'];

  const FAQ = [
    ['Who is Offerava for?', 'International students in the US on F-1, OPT or STEM OPT who want a tech job at a company that sponsors H-1Bs. Anyone can use it, and every filter works for everyone; the sponsorship ones are what we built it around.'],
    ['Does a company’s H-1B record mean it will sponsor me?', 'No. It means USCIS approved new H-1B petitions for that company in that year, so it has done it before. Companies sponsor some roles and not others. Read the posting, ask the recruiter early, and for anything about your own status, talk to your school’s international student office or an immigration attorney. We don’t give immigration advice.'],
    ['Where do the jobs come from?', 'From employers’ own career sites: the job boards companies run on Greenhouse, Lever, Ashby and Workday, plus the career sites of Amazon, Google, Microsoft, Apple and others. We read them every day. Every listing links to the employer’s own posting, and you apply there.'],
    ['What counts as a ghost job, and how do you leave them out?', 'A posting that stays up with no real hiring behind it. We can’t see inside a company, so we leave out what the signs point to: postings older than 90 days, recruiters’ test listings, and copies of the same job. When a job comes down on the employer’s site, it comes down here.'],
    ['How is the score worked out?', 'It’s how well your resume reads to that one posting, out of 100: the skills it asks for that your resume shows (55), its job title on your resume (15), the experience it asks for against yours (20), and the basics every resume needs (10). Every job shows its parts.'],
    ['How do you know whether a job sponsors visas?', 'From the posting’s own words. “We are unable to sponsor” means no; “visa sponsorship is available” means yes; export-control and clearance language means citizenship or a green card is required. Most postings say nothing, so beside the posting’s words we show the company’s own record: how many new H-1B petitions USCIS approved for it in fiscal {FY}, the latest full year USCIS has published, from its public Employer Data Hub. That is history, labelled as history, never a promise for one job.'],
    ['I’m on STEM OPT. Can I tell which employers use E-Verify?', 'Yes. A STEM OPT extension is only allowed at an employer enrolled in E-Verify, so every company we track is checked against USCIS’s public E-Verify Employer Search, and one switch shows only the enrolled ones. A company can enroll some offices and not others, so ask the employer for its E-Verify company ID before you fill in your Form I-983. If we found no enrollment, it may be enrolled under another legal name.'],
    ['Is there a way around the H-1B lottery?', 'Sometimes. Universities, nonprofits affiliated with them (such as teaching hospitals) and nonprofit research institutes can usually file an H-1B outside the yearly cap, so without the lottery and at any time of year. We check these employers by hand, mark their jobs Cap-exempt, and one switch shows only those. How a role is filed is the employer’s call, so ask early. A cap-exempt H-1B doesn’t carry over: moving to a regular company later goes through the lottery.'],
    ['What will the AI change on my resume, and what won’t it touch?', 'It rewords your points in the posting’s language where they’re true, puts the most relevant work first and fits it to one page. It never changes your employers, titles, dates or school, never adds a skill you don’t show, and never invents a number. Anything it can’t confirm is flagged for you.'],
    ['How many resumes does a pass write?', 'Sprint comes with 15, Month with 25 and Season with 50, and you can write up to {DAY} a day. Each is written for one job you pick and checked three times. If one fails to write, it isn’t counted. Buying another pass adds its resumes to the ones you have left; what’s unused ends with the pass.'],
    ['Does anything renew?', 'No. Every pass is a one-time payment for a fixed number of days. When it ends you’re back on Free, and there’s nothing to cancel.'],
    ['Is my resume shared with anyone?', 'No. It’s used to score jobs for you and, when you ask, to write a version for a job. It’s never sold or shown to employers.'],
  ];

  const COMPARE = [
    ['Where jobs come from', 'The employer’s own careers page, checked daily', 'Often scraped and reposted from other boards'],
    ['Old and test postings', 'Left out after 90 days; test listings dropped', 'Often still listed'],
    ['Why a job scored what it did', 'Every point shown, part by part', 'A single number'],
    ['Visa sponsorship', 'The posting’s own words, plus the company’s USCIS H-1B record shown apart', 'Often a “sponsors” badge from past filings, read as a promise for the job'],
    ['Resume rewrites', 'Only what you’ve done; anything unconfirmed is flagged', 'Can add skills and numbers you don’t have'],
    ['Price', 'On this page, before you sign up', 'Often shown only after you sign up'],
    ['Renewal', 'Passes that end on their own', 'Monthly plans that renew until you cancel'],
  ];

  const PARTS = [['keywords', 'Skills the posting asks for', 55], ['title', 'Its job title on your resume', 15],
                 ['experience', 'Experience it asks for', 20], ['basics', 'Resume basics', 10]];


  const fmt = n => Number(n || 0).toLocaleString('en-US');
  const clamp01 = t => (t < 0 ? 0 : t > 1 ? 1 : t);

  // A heading's words, each in a mask it rises out of (CSS: .wm/.w). The heading keeps its words for screen readers.
  function split(el, esc) {
    const text = el.textContent.trim();
    el.setAttribute('aria-label', text);
    let i = 0;
    el.innerHTML = `<span aria-hidden="true">${text.split(/\s+/).map(wd => `<span class="wm"><span class="w" style="--i:${i++}">${esc(wd)}</span></span>`).join(' ')}</span>`;
  }
  // A number counting up to its value (eased), once.
  function countUp(el, to, ms = 1200, from = 0) {
    const t0 = performance.now();
    const tick = now => {
      const k = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - k, 3);
      el.textContent = Math.round(from + (to - from) * e);
      if (k < 1 && el.isConnected) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  function render(ctx) {
    const { view, esc, cta, cfg, openAuth } = ctx;
    const perDay = cfg?.limits?.ai_per_day ?? 5;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const fine = matchMedia('(pointer: fine)').matches;
    const root = document.documentElement;
    root.classList.toggle('lx-motion', !reduce);
    root.classList.toggle('lx-snap', !reduce && !fine);  // touch screens: the story's chapters snap (CSS)

    view.innerHTML = `<div class="lx">
    <section class="lx-story" data-nav="dark" aria-label="What Offerava does">
      <div class="lx-stage"><canvas class="lx-canvas" aria-hidden="true"></canvas><div class="lx-hud" aria-hidden="true"></div>
        <div class="lx-links" role="group" aria-label="Today’s openings in the orbit, each a link to its posting"></div></div>
      <div class="lx-steps">
        <header class="lx-step lx-hero" data-step="0" data-stop><div class="lx-step-in">
          <h1 class="lx-display" data-split>On OPT? Apply where H-1Bs get approved.</h1>
          <p class="lx-lead">Every US tech opening shows how many new H-1Bs USCIS approved for its company. Postings that say they won’t sponsor are marked, and every job is scored against your resume.</p>
          <div class="lx-ctas"><a class="btn primary lg" href="${esc(cta[0])}" data-cta>${esc(cta[1])}</a><a class="lx-textlink" href="/#how">How it works</a></div>
          <p class="lx-note" data-live="hero">Free to search. No account needed.</p>
        </div></header>
        <article class="lx-step" data-step="1" id="how" data-stop><div class="lx-step-in">
          <h2 data-split>Straight from the company.</h2>
          <p>Every job comes from the employer’s own careers page: Greenhouse, Lever, Ashby and Workday boards, and the career sites of Amazon, Google, Microsoft and Apple. When a job comes down there, it comes down here.</p>
          <p class="lx-stat" data-live="sources" hidden></p>
        </div></article>
        <article class="lx-step" data-step="2" data-stop><div class="lx-step-in">
          <h2 data-split>Skip the jobs that won’t sponsor you.</h2>
          <p>When a posting says it can’t sponsor a visa, or wants citizens or green card holders only, it’s marked, and one filter hides them all. Postings older than 90 days and recruiters’ test listings never reach you.</p>
          <p class="lx-stat" data-live="closed" hidden></p>
        </div></article>
        <article class="lx-step" data-step="3" data-stop><div class="lx-step-in">
          <h2 data-split>The closer it orbits, the better you fit.</h2>
          <p>Every opening gets a score out of 100 for your resume, and the score shows its work: the skills it asks for, its title, the experience it wants and the basics.</p>
          <p class="lx-stat" data-live="fit">Shown: today’s openings, scored against a sample new grad’s resume.</p>
        </div></article>
        <article class="lx-step" data-step="4" data-stop><div class="lx-step-in">
          <h2 data-split>Pick one. Get a resume written for it.</h2>
          <p>We rewrite your resume in the posting’s own words and fit it to one page. No skill, number or year you can’t back up, and anything we can’t confirm is flagged for you.</p>
          <p class="lx-stat" data-live="rewrite" hidden></p>
          <div class="lx-ctas"><a class="btn primary lg" href="${esc(cta[0])}" data-cta>${esc(cta[1])}</a></div>
        </div></article>
      </div>
    </section>

    <section class="lx-sec lx-fine" data-nav="light" data-stop><div class="lx-wrap lx-split">
      <div class="lx-copy">
        <h2 data-split>We read the fine print, so the filters work.</h2>
        <p class="lx-fade">Visa sponsorship, years of experience, pay and work style come from each posting’s own words. Most postings say nothing about visas, so beside them you see how many new H-1Bs USCIS approved for the company${cfg?.h1b_fy ? ` in fiscal ${cfg.h1b_fy}` : ''}. That’s its history, not a promise for one job. On STEM OPT? One switch shows only employers enrolled in E-Verify. Another shows universities and research institutes, which can usually file an H-1B without the lottery.</p>
        <p class="lx-proof lx-fade" data-live="sponsors" hidden></p>
        <p class="lx-proof lx-fade" data-live="pay" hidden></p>
      </div>
      <figure class="lx-posting lx-zoom" aria-label="A sample posting, with the four facts read from it">
        <div class="lx-post-head"><span class="lx-logo" style="--h:212">LL</span><div><b>Software Engineer, New Grad</b><span>Ledgerline · New York, NY</span></div></div>
        <p>…You’ll join the payments team building the systems 9,000 small businesses run on. <mark data-n="1">0–2 years of experience</mark> with Python, Go or TypeScript, or an internship doing similar work. This role is <mark data-n="4">hybrid, 3 days a week in our New York office</mark>. <mark data-n="2">The base salary range for this role is $125,000 – $155,000</mark>, plus equity and benefits. <mark data-n="3">We are unable to sponsor work visas for this position.</mark>…</p>
        <ul class="lx-tags">
          <li data-n="1"><span>Experience</span><b>0–2 years · fits you</b></li>
          <li data-n="2"><span>Pay</span><b>$125K–$155K</b></li>
          <li data-n="3"><span>Sponsorship</span><b>Not offered</b></li>
          <li data-n="4"><span>Work style</span><b>Hybrid · New York</b></li>
        </ul>
        <figcaption>A sample posting. Filters for each of these sit at the top of your job list.</figcaption>
      </figure>
    </div></section>

    <section class="lx-sec lx-score" data-nav="light" data-stop><div class="lx-wrap lx-split lx-split-rev">
      <figure class="lx-scorecard lx-zoom" data-live="score" aria-label="One job’s score, part by part">${scoreCard(null, esc)}</figure>
      <div class="lx-copy">
        <h2 data-split>A score that shows its work.</h2>
        <p class="lx-fade">Your score for a job is how your resume reads to that one posting, the way an applicant tracking system and a recruiter read it. Every point is accounted for, so you can see what to fix.</p>
        <p class="lx-fade">The “after” number is what an honest rewrite can reach: it can name skills your work already shows and use the job’s title. It can’t add years or skills you don’t have, so it never promises more than that.</p>
      </div>
    </div></section>

    <section class="lx-sec lx-resume" data-nav="light" data-stop><div class="lx-wrap lx-split">
      <div class="lx-copy">
        <h2 data-split>One full page. Nothing made up.</h2>
        <p class="lx-fade">Every resume we write is typeset in LaTeX, the format engineering recruiters know, and fills exactly one page. The PDF is real text, so every applicant tracking system reads every word.</p>
        <ul class="lx-rules lx-list">
          <li><b>Your employers, titles, dates and school</b> are copied from your original, never rewritten.</li>
          <li><b>No skill you don’t show.</b> If you built it in React, it may say JavaScript. It won’t say Angular.</li>
          <li><b>No numbers you didn’t give.</b> Where a number would help, it asks you to add it.</li>
          <li><b>Anything it can’t confirm is flagged</b> for you to check before you send it.</li>
        </ul>
      </div>
      <figure class="lx-page lx-tilt" aria-label="A sample resume typeset by Offerava">
        <div class="lx-texclip"><div class="lx-texscale"></div></div>
        <figcaption>A sample resume for a fictional new grad, filled to exactly one page.</figcaption>
      </figure>
    </div></section>

    <section class="lx-sec lx-compare" data-nav="light" data-stop><div class="lx-wrap">
      <div class="lx-head"><h2 data-split>What you get, side by side.</h2>
        <p class="lx-fade">Job apps for new grads mostly charge around $40 a month. Here’s where we’re different.</p></div>
      <div class="lx-table-wrap lx-list"><table class="lx-table">
        <thead><tr><th scope="col"><span class="sr-only">What</span></th><th scope="col">Offerava</th><th scope="col">Typical job apps</th></tr></thead>
        <tbody>${COMPARE.map(([k, a, b], i) => `<tr style="--i:${i}"><th scope="row">${esc(k)}</th><td data-label="Offerava">${esc(a)}</td><td data-label="Typical job apps">${esc(b)}</td></tr>`).join('')}</tbody>
      </table></div>
    </div></section>

    <section class="lx-sec lx-pricing" id="pricing" data-nav="light" data-stop><div class="lx-wrap">
      <div class="lx-head"><h2 data-split>Pay for the weeks you’re searching.</h2>
        <p class="lx-fade">Searching, scores and filters are free. A pass adds AI resumes for as long as it lasts, then ends on its own. One-time payment, nothing to cancel.</p></div>
      <div class="lx-plans lx-list">${PLANS.map((p, i) => planCard(p, perDay, esc, i)).join('')}</div>
    </div></section>

    <section class="lx-sec lx-faq" id="faq" data-nav="light" data-stop><div class="lx-wrap lx-faq-grid">
      <h2 data-split>Questions</h2>
      <div class="lx-faq-list lx-list">${FAQ.map(([q, a], i) => `<details style="--i:${i}"><summary>${esc(q)}</summary><p>${esc(a.replace('{DAY}', perDay).replace('fiscal {FY}', cfg?.h1b_fy ? `fiscal ${cfg.h1b_fy}` : 'its latest full fiscal year'))}</p></details>`).join('')}</div>
    </div></section>

    <section class="lx-close" data-nav="dark" data-stop><div class="lx-wrap">
      <h2 data-split>Spend your OPT days where H-1Bs get approved.</h2>
      <p class="lx-fade">Upload your resume and see today’s openings scored against it, each with its company’s H-1B record. Free, with no account and no card.</p>
      <a class="btn primary lg lx-fade" href="${esc(cta[0])}" data-cta>${esc(cta[1])}</a>
    </div></section>
    </div>`;

    view.querySelectorAll('[data-split]').forEach(el => split(el, esc));

    // A pass: straight to checkout when signed in; otherwise sign up first and carry on to checkout after (app.js).
    view.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', () => {
      if (ctx.buy) return ctx.buy(b.dataset.pick);
      try { localStorage.setItem('oo.pass', JSON.stringify(b.dataset.pick)); } catch {}
      openAuth('signup');
    }));

    // The typeset page scales to its column.
    const clip = view.querySelector('.lx-texclip'), scale = view.querySelector('.lx-texscale');
    const fitTex = () => { if (clip?.isConnected) scale.style.transform = `scale(${clip.clientWidth / 794})`; };
    const roTex = clip ? new ResizeObserver(fitTex) : null;
    roTex?.observe(clip);
    // Drawn as it comes near, so its four typefaces (about 220 KB) don't load with the first screen. The page keeps its
    // size while empty (aspect-ratio), so nothing below it moves.
    const drawTex = () => ctx.texFonts?.().then(() => {
      if (!clip?.isConnected || !window.TeX) return;
      const src = TeX.fromResume(LX_RESUME);
      scale.innerHTML = TeX.page(src, TeX.fit(src)); fitTex();
    });
    const ioTex = clip && 'IntersectionObserver' in window
      ? new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { ioTex.disconnect(); drawTex(); } }, { rootMargin: '1200px 0px' })
      : null;
    ioTex ? ioTex.observe(clip) : drawTex();

    /* The story. Each chapter is a full screen; the 3D scene behind them (orbit.js) holds one camera shot per chapter
       and moves between them as the page moves, so it rests when the page rests. s is the reader's place, 0..4. */
    const canvas = view.querySelector('.lx-canvas'), stage = view.querySelector('.lx-stage'), hud = view.querySelector('.lx-hud');
    const links = view.querySelector('.lx-links');
    const story = view.querySelector('.lx-story'), steps = [...view.querySelectorAll('.lx-step')];
    const words = steps.map(el => el.querySelector('.lx-step-in'));
    let orbit = null, data = null, focus = null, ticking = false, active = -1, heroRoom = 999;
    function onScroll() {
      if (ticking) return; ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        const vh = innerHeight;
        let s = 0;
        for (let i = 1; i < steps.length; i++) {
          const prev = steps[i - 1].offsetHeight || vh;
          s += clamp01((prev - steps[i].getBoundingClientRect().top) / prev);
        }
        // past the last chapter, the camera pushes into the page while the story hands over to the sections
        const exit = clamp01(1 - story.getBoundingClientRect().bottom / vh);
        orbit?.setStory(s + exit);
        stage.style.opacity = exit > 0 ? (1 - exit * .9).toFixed(3) : '';
        const on = Math.round(s);
        if (on !== active) { active = on; steps.forEach((el, i) => el.classList.toggle('is-on', i === on)); }
        stage.classList.toggle('is-waiting', s < .5 && heroRoom < 140);
        // the sky: full and bright through the story, the stars behind its words dimmed; calmer after it
        const S = window.Stars; if (!S) return;
        if (story.getBoundingClientRect().bottom > vh * .45) {
          S.setMode('landing');
          let r = null;
          for (const el of words) {
            const b = el.getBoundingClientRect();
            if (b.bottom < 0 || b.top > vh || !b.height) continue;
            r = r ? [Math.min(r[0], b.left), Math.min(r[1], b.top), Math.max(r[2], b.right), Math.max(r[3], b.bottom)] : [b.left, b.top, b.right, b.bottom];
          }
          S.setMask(r && [r[0] - 40, r[1] - 36, r[2] + 40, r[3] + 36]);
        } else { S.setMode('calm'); S.setMask(null); }
      });
    }
    addEventListener('scroll', onScroll, { passive: true });
    addEventListener('resize', onScroll);
    onScroll();

    // A card in the orbit, pointed at, tabbed to or tapped: what it is, in words, beside it. (Screen readers get the same
    // from each card's link, so the box itself stays out of their way.)
    const tip = document.createElement('div');
    tip.className = 'orbit-tip'; tip.setAttribute('aria-hidden', 'true');
    document.body.append(tip);
    let tipFor = null;
    const ago = d => { const n = Math.round((Date.now() - new Date(d)) / 864e5); return !d ? '' : n < 1 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`; };
    const SPONSOR = { yes: 'Sponsors visas', no: 'No visa sponsorship', citizen: 'Citizens / green card only' };
    const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
    function onPoint(j, x, y) {
      if (!j) { tip.classList.remove('on'); tipFor = null; return; }
      if (j !== tipFor) {
        tipFor = j;
        const tone = j.score >= 70 ? 'hi' : j.score >= 50 ? 'mid' : 'lo';
        tip.innerHTML = j.ghost
          ? `<b>${esc(j.title)}</b><p class="ot-co">${esc(j.company)}</p><p class="ot-ghost">Left out: you’d never see this one.</p>`
          : `<span class="ot-score tone-${tone}">${j.score}</span><b>${esc(j.full || j.title)}</b>
             <p class="ot-co">${esc(j.company)}${j.where ? ' · ' + esc(j.where) : ''}${j.posted ? ' · ' + ago(j.posted) : ''}</p>
             <div class="ot-row">${j.salary ? `<span class="chip">${esc(j.salary)}</span>` : ''}${SPONSOR[j.sponsor] ? `<span class="chip">${SPONSOR[j.sponsor]}</span>` : ''}
               ${j.after > j.score ? `<span class="chip add">${j.after} after a rewrite</span>` : ''}<span class="chip">via ${esc(j.source || 'Company site')}</span></div>
             ${j.url ? `<p class="ot-go">Opens the posting on ${esc(hostOf(j.url))}</p>` : ''}`;
      }
      const w = tip.offsetWidth || 280, h = tip.offsetHeight || 120;
      const left = Math.min(innerWidth - w - 16, Math.max(16, x + 18)), top = y + 18 + h > innerHeight - 12 ? y - h - 14 : y + 18;
      tip.style.translate = `${left}px ${Math.max(76, top)}px`;
      tip.classList.add('on');
    }

    /* The free space each chapter's shot may use, so the scene never covers the words (the same 900px line as the CSS).
       The opening: under the centred words, wider than the screen and running off its foot, so the orbit is big.
       Wide screens after it: beside the chapter's words. Narrow ones: above the words, which sit at the screen's foot. */
    const navH = () => (document.getElementById('nav')?.offsetHeight || 64);
    const area = k => {
      const w = canvas.clientWidth, h = canvas.clientHeight, wide = innerWidth > 900;
      const el = words[k] || words[0];
      if (k === 0) {
        const y0 = el.offsetTop + el.offsetHeight + (wide ? 30 : 16);
        heroRoom = h - y0;
        return wide ? { x0: -w * .12, x1: w * 1.12, y0, y1: h * 1.32 } : { x0: -w * .22, x1: w * 1.22, y0, y1: h * 1.04 };
      }
      const lab = k === 1 ? (wide ? 56 : 40) : 0;  // chapter 1's labels are centred on their points: room for their halves
      if (wide) return { x0: el.offsetLeft + el.offsetWidth + 64 + lab, x1: w - 40 - lab, y0: navH() + 28, y1: h - 32 };
      return { x0: 10 + lab, x1: w - 10 - lab, y0: navH() + 10 + (k === 1 ? 24 : 0), y1: Math.max(navH() + 150, el.offsetTop - 16) };
    };
    const roWords = new ResizeObserver(() => { orbit?.layout(); onScroll(); });
    words.forEach(el => roWords.observe(el));
    const startOrbit = () => {
      if (!canvas.isConnected) return;
      orbit = window.Orbit?.mount(canvas, { still: reduce, jobs: data?.jobs || [], focus, resume: LX_RESUME, hud, links, onPoint, area,
                                           onReady: () => stage.classList.add('is-ready') }) || null;
      if (window.OO) window.OO.orbit = orbit;
      stage.classList.toggle('is-flat', !orbit);
      if (orbit) onScroll();
    };
    // three.js is only needed here; the words don't wait for it.
    if (window.THREE) startOrbit();
    else window.OO?.load('three').then(startOrbit).catch(() => stage.classList.add('is-flat'));

    // Mouse and trackpad: the page glides from chapter to chapter and section to section, and stops on each (glide.js).
    const stops = () => {
      const vh = innerHeight, out = [];
      view.querySelectorAll('[data-stop]').forEach(el => {
        const top = el.getBoundingClientRect().top + scrollY, ht = el.offsetHeight;
        out.push(top);
        if (ht > vh + 24) {  // taller than the screen: stops down through it, the last one at its foot
          for (let y = top + vh * .8; y < top + ht - vh - 40; y += vh * .8) out.push(y);
          out.push(top + ht - vh);
        }
      });
      return out;
    };
    // In the story (and out of it) the whole 3D scene moves with the page: those glides are the calm ones.
    const calm = (a, b) => Math.min(a, b) < story.getBoundingClientRect().bottom + scrollY - innerHeight * .5;
    const glide = !reduce && fine && window.Glide ? window.Glide.mount({ stops, calm }) : null;
    if (window.OO) window.OO.glide = glide;

    // The sections after the story reveal themselves once, each in its own way (site.css): headings rise word by word,
    // figures open out, lists follow one another, the posting's facts are highlighted as if read, numbers count up.
    const seen = new IntersectionObserver(es => es.forEach(e => {
      if (!e.isIntersecting) return;
      const el = e.target; el.classList.add('in'); seen.unobserve(el);
      if (el.matches('.lx-scorecard') && !reduce) el.querySelectorAll('[data-count]').forEach((n, i) => setTimeout(() => countUp(n, +n.dataset.count, 1100), 250 + i * 380));
    }), { threshold: .18, rootMargin: '0px 0px -6% 0px' });
    view.querySelectorAll('.lx-sec [data-split], .lx-close [data-split], .lx-fade, .lx-zoom, .lx-tilt, .lx-list').forEach(el => seen.observe(el));
    const navIO = new IntersectionObserver(es => es.forEach(e => {
      if (e.isIntersecting) root.dataset.nav = e.target.dataset.nav;
    }), { rootMargin: '0px 0px -94% 0px' });
    view.querySelectorAll('[data-nav]').forEach(el => navIO.observe(el));
    root.dataset.nav = 'dark';

    // Live numbers and today's jobs (index.html asked for them before this script ran). The job the story rewrites the
    // resume for is the one a rewrite lifts most today; the chapter's words, the orbit and the score card all use it.
    const pre = window.OO?.pre?.sample;
    if (pre) delete window.OO.pre.sample;
    (pre || Promise.resolve()).then(d => d || ctx.api('/api/sample')).then(d => {
      if (!view.isConnected || !d) return;
      data = d;
      const jobs = d.jobs || [];
      focus = jobs.filter(j => j.after > j.score).sort((a, b) => (b.after - b.score) - (a.after - a.score) || b.after - a.after)[0] || jobs[0] || null;
      orbit?.setJobs(jobs, focus);
      const st = d.stats || {}, lo = st.left_out || {};
      const set = (k, html) => { const el = view.querySelector(`[data-live="${k}"]`); if (el && html) { el.innerHTML = html; el.hidden = false; } };
      if (st.h1b_jobs) set('hero', `<b>${fmt(st.h1b_jobs)}</b> open US tech jobs at <b>${fmt(st.h1b_companies)}</b> companies with new H-1Bs approved in fiscal ${st.h1b_fy}, checked today. Free to search.`);
      else if (st.jobs) set('hero', `<b>${fmt(st.jobs)}</b> open US tech jobs at <b>${fmt(st.companies)}</b> companies, checked today. Free to search.`);
      if (st.jobs) set('sources', `Right now: <b>${fmt(st.jobs)}</b> open jobs from <b>${fmt(st.companies)}</b> employers${st.new_today ? `, <b>${fmt(st.new_today)}</b> of them new today` : ''}.`);
      if (st.no_sponsor) set('closed', `Today <b>${fmt(st.no_sponsor)}</b> postings said no sponsorship or citizens only${lo.old ? `, and we left out <b>${fmt(lo.old)}</b> older than 90 days` : ''}.`);
      if (st.h1b_companies) set('sponsors', `<b>${fmt(st.h1b_companies)}</b> of today’s <b>${fmt(st.companies)}</b> employers had new H-1Bs approved in fiscal ${st.h1b_fy}.`);
      if (focus && focus.after > focus.score) set('rewrite', `Today, for the sample resume: <b>${esc(focus.title)}</b> at ${esc(focus.company)} goes from <b>${focus.score} to ${focus.after}</b> with a rewrite.`);
      if (st.with_pay && st.jobs) set('pay', `<b>${Math.round(st.with_pay / st.jobs * 100)}%</b> of today’s jobs state their pay, so you can filter on it.`);
      const card = view.querySelector('[data-live="score"]');
      if (card && focus?.parts && !card.classList.contains('in')) card.innerHTML = scoreCard(focus, esc);
      else if (card && focus?.parts) { card.innerHTML = scoreCard(focus, esc); card.querySelectorAll('[data-count]').forEach(n => { n.textContent = n.dataset.count; }); }
    });

    return () => {
      orbit?.stop(); orbit = null; glide?.stop(); if (window.OO) { window.OO.glide = null; window.OO.orbit = null; }
      tip.remove(); window.Stars?.setMask(null); roWords.disconnect();
      removeEventListener('scroll', onScroll); removeEventListener('resize', onScroll);
      seen.disconnect(); navIO.disconnect(); roTex?.disconnect(); ioTex?.disconnect();
      delete root.dataset.nav;
      root.classList.remove('lx-motion', 'lx-snap');
    };
  }

  function scoreCard(j, esc) {
    // Before /api/sample answers (or without it): the parts of a typical fit, labelled as an example.
    const live = !!j?.parts;
    j = live ? j : { title: 'Software Engineer', company: 'An example job', where: '', score: 61, after: 76,
      parts: { keywords: 31, title: 15, experience: 8, basics: 7 }, after_parts: { keywords: 38, title: 15, experience: 8, basics: 9 },
      matched: ['Python', 'React', 'PostgreSQL'], missing: ['Kubernetes'], can_add: ['REST APIs'] };
    const bar = (v, max, cls, i) => `<span class="lx-bar ${cls}"><i style="width:${Math.round(v / max * 100)}%;--i:${i}"></i></span>`;
    const tone = s => (s >= 70 ? 'hi' : s >= 50 ? 'mid' : 'lo');
    return `<div class="lx-sc-head"><div><b>${esc(j.title)}</b><span>${esc(j.company)}${j.where ? ' · ' + esc(j.where) : ''}</span></div>
      <div class="lx-sc-nums"><span><b class="tone-${tone(j.score)}" data-count="${j.score}">${j.score}</b><small>Your resume now</small></span>
        <span class="lx-sc-arrow" aria-hidden="true">→</span><span><b class="tone-${j.after >= 70 ? 'hi' : 'mid'}" data-count="${j.after}">${j.after}</b><small>After a rewrite</small></span></div></div>
      <table class="lx-parts"><thead><tr><th scope="col">Part</th><th scope="col">Now</th><th scope="col">After</th></tr></thead><tbody>
      ${PARTS.map(([k, label, max], i) => `<tr><th scope="row">${label}</th>
        <td>${bar(j.parts[k] ?? 0, max, 'now', i)}<span class="lx-pt">${j.parts[k] ?? 0}<small>/${max}</small></span></td>
        <td>${bar(j.after_parts?.[k] ?? 0, max, 'after', i + 4)}<span class="lx-pt">${j.after_parts?.[k] ?? 0}<small>/${max}</small></span></td></tr>`).join('')}
      </tbody></table>
      <div class="lx-sc-skills">${(j.matched || []).slice(0, 5).map(s => `<span class="chip ok">${esc(s)}</span>`).join('')}${(j.can_add || []).slice(0, 2).map(s => `<span class="chip add">+ ${esc(s)}</span>`).join('')}${(j.missing || []).slice(0, 2).map(s => `<span class="chip miss">${esc(s)}</span>`).join('')}</div>
      <figcaption>${live ? 'Live: one of today’s openings, scored against a sample new grad’s resume.' : 'An example score.'} Green: on the resume. Blue: your work shows it, a rewrite can name it. Amber: missing, and stays missing.</figcaption>`;
  }

  function planCard(p, perDay, esc, i = 0) {
    const isFree = p.id === 'free';
    const items = isFree ? ['Every job and every score', 'Visa filters: H-1B record, E-Verify, cap-exempt', 'What a rewrite could add to each score', 'Resume builder and job tracker']
      : [`${p.resumes} AI resumes, up to ${perDay} a day`, ...PRO];
    return `<div class="lx-plan${p.hot ? ' hot' : ''}" style="--i:${i}">
      ${p.hot ? `<span class="lx-plan-tag">${esc(p.hot)}</span>` : ''}
      <h3>${esc(p.name)}</h3>
      <p class="lx-price"><b>${esc(p.price)}</b><span>${isFree ? '' : '/ '}${esc(p.per)}</span></p>
      <p class="lx-per">${esc(p.note)}${isFree ? '' : ' · one-time'}</p>
      <ul>${items.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
      ${isFree ? '<a class="btn" href="/start">Start free</a>' : `<button type="button" class="btn${p.hot ? ' primary' : ''}" data-pick="${esc(p.id)}">Get ${esc(p.name)}</button>`}
    </div>`;
  }

  window.Landing = { render };
})();
