/* The landing page (US). Landing.render(ctx) draws it into ctx.view and returns a stop() for when the page is left.

   The page in one line: your resume is the centre of an orbit, and every real opening circles it, closer the better
   it fits. The first screen and the four steps after it are one pinned 3D scene (orbit.js) that changes as you
   scroll; everything after is plain, light sections, each a claim with its proof:
     story   real jobs, ranked against your resume: straight from the company, ghosts left out, orbit by fit, rewrite
     fine    the posting's own words: years, sponsorship, pay, work style
     score   the score shows its work (today's best fit for the sample resume, from the live pool)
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
    { id: 'sprint', name: 'Sprint', price: '$12', per: '2 weeks', note: '86¢ a day' },
    { id: 'month', name: 'Month', price: '$19', per: '30 days', note: '63¢ a day' },
    { id: 'season', name: 'Season', price: '$39', per: '3 months', note: '43¢ a day', hot: 'Most popular' },
  ];
  const PRO = ['Up to 25 tailored resumes a day', 'A referral note and cold email with each', 'Email when a strong new match posts', 'Everything in Free'];

  const FAQ = [
    ['Where do the jobs come from?', 'From employers’ own career sites: the job boards companies run on Greenhouse, Lever, Ashby and Workday, plus the career sites of Amazon, Google, Microsoft, Apple and others. We read them every day. Every listing links to the employer’s own posting, and you apply there.'],
    ['What counts as a ghost job, and how do you leave them out?', 'A posting that stays up with no real hiring behind it. We can’t see inside a company, so we leave out what the signs point to: postings older than 90 days, recruiters’ test listings, and copies of the same job. When a job comes down on the employer’s site, it comes down here.'],
    ['How is the score worked out?', 'It’s how well your resume reads to that one posting, out of 100: the skills it asks for that your resume shows (55), its job title on your resume (15), the experience it asks for against yours (20), and the basics every resume needs (10). Every job shows its parts.'],
    ['How do you know whether a job sponsors visas?', 'From the posting’s own words. “We are unable to sponsor” means no; “visa sponsorship is available” means yes; export-control and clearance language means citizenship or a green card is required. Most postings say nothing, so beside the posting’s words we show the company’s own record: how many new H-1B petitions USCIS approved for it in fiscal {FY}, the latest full year USCIS has published, from its public Employer Data Hub. That is history, labelled as history, never a promise for one job.'],
    ['What will the AI change on my resume, and what won’t it touch?', 'It rewords your points in the posting’s language where they’re true, puts the most relevant work first and fits it to one page. It never changes your employers, titles, dates or school, never adds a skill you don’t show, and never invents a number. Anything it can’t confirm is flagged for you.'],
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

  function render(ctx) {
    const { view, esc, cta, cfg, openAuth } = ctx;
    const free = cfg?.limits?.free_ai ?? 1;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.documentElement.classList.toggle('lx-motion', !reduce);

    view.innerHTML = `<div class="lx">
    <section class="lx-story" data-nav="dark" aria-label="What OfferOrbit does">
      <div class="lx-stage" aria-hidden="true"><canvas class="lx-canvas"></canvas></div>
      <div class="lx-steps">
        <header class="lx-step lx-hero" data-step="0"><div class="lx-step-in">
          <h1>Real jobs, ranked against your resume.</h1>
          <p class="lx-lead">OfferOrbit reads employers’ own career pages every day, scores every opening against your resume, and rewrites your resume for the ones you pick. Nothing invented, nothing that renews.</p>
          <div class="lx-ctas"><a class="btn primary lg" href="${esc(cta[0])}" data-cta>${esc(cta[1])}</a><a class="lx-textlink" href="/#how">How it works</a></div>
          <p class="lx-note" data-live="hero">Free to search. No account needed.</p>
          <p class="lx-hint" data-orbit-hint hidden>Point at a job in the orbit to read it, or drag to spin it.</p>
        </div></header>
        <article class="lx-step" data-step="1" id="how"><div class="lx-step-in">
          <h2>Straight from the company.</h2>
          <p>Every job comes from the employer’s own careers page: Greenhouse, Lever, Ashby and Workday boards, and the career sites of Amazon, Google, Microsoft and Apple. When a job comes down there, it comes down here.</p>
          <p class="lx-stat" data-live="sources" hidden></p>
        </div></article>
        <article class="lx-step" data-step="2"><div class="lx-step-in">
          <h2>Ghost jobs don’t make it in.</h2>
          <p>Postings older than 90 days, recruiters’ test listings and copies of the same job never reach you. Studies of US listings put roughly <a href="https://www.forbes.com/sites/rachelwells/2026/04/09/1-in-7-job-postings-are-ghost-jobs-new-study-reveals-here-are-3-steps-to-avoid-fake-job-ads/" target="_blank" rel="noopener">1 in 7 postings</a> in that category.</p>
          <p class="lx-stat" data-live="ghosts" hidden></p>
        </div></article>
        <article class="lx-step" data-step="3"><div class="lx-step-in">
          <h2>The closer it orbits, the better you fit.</h2>
          <p>Every opening gets a score out of 100 for your resume, and the score shows its work: the skills it asks for, its title, the experience it wants and the basics.</p>
          <p class="lx-stat" data-live="fit">Shown: today’s openings, scored against a sample new grad’s resume.</p>
        </div></article>
        <article class="lx-step" data-step="4"><div class="lx-step-in">
          <h2>Pick one. Get a resume written for it.</h2>
          <p>We rewrite your resume in the posting’s own words and fit it to one page. No skill, number or year you can’t back up, and anything we can’t confirm is flagged for you.</p>
          <p class="lx-stat" data-live="rewrite" hidden></p>
          <div class="lx-ctas"><a class="btn primary lg" href="${esc(cta[0])}" data-cta>${esc(cta[1])}</a></div>
        </div></article>
      </div>
    </section>

    <section class="lx-sec lx-fine" data-nav="light"><div class="lx-wrap lx-split">
      <div class="lx-copy lx-rise">
        <h2>We read the fine print, so the filters work.</h2>
        <p>Years of experience, visa sponsorship, pay and work style come from each posting’s own words. When a posting doesn’t say, you see “not stated” instead of a guess, and for visas, how many new H-1Bs USCIS approved for the company${cfg?.h1b_fy ? ` in fiscal ${cfg.h1b_fy}` : ''}, labelled as its history.</p>
        <p class="lx-proof" data-live="pay" hidden></p>
      </div>
      <figure class="lx-posting lx-rise" aria-label="A sample posting, with the four facts read from it">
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

    <section class="lx-sec lx-score" data-nav="light"><div class="lx-wrap lx-split lx-split-rev">
      <figure class="lx-scorecard lx-rise" data-live="score" aria-label="One job’s score, part by part">${scoreCard(null, esc)}</figure>
      <div class="lx-copy lx-rise">
        <h2>A score that shows its work.</h2>
        <p>Your score for a job is how your resume reads to that one posting, the way an applicant tracking system and a recruiter read it. Every point is accounted for, so you can see what to fix.</p>
        <p>The “after” number is what an honest rewrite can reach: it can name skills your work already shows and use the job’s title. It can’t add years or skills you don’t have, so it never promises more than that.</p>
      </div>
    </div></section>

    <section class="lx-sec lx-resume" data-nav="light"><div class="lx-wrap lx-split">
      <div class="lx-copy lx-rise">
        <h2>One full page. Nothing made up.</h2>
        <p>Every resume we write is typeset in LaTeX, the format engineering recruiters know, and fills exactly one page. The PDF is real text, so every applicant tracking system reads every word.</p>
        <ul class="lx-rules">
          <li><b>Your employers, titles, dates and school</b> are copied from your original, never rewritten.</li>
          <li><b>No skill you don’t show.</b> If you built it in React, it may say JavaScript. It won’t say Angular.</li>
          <li><b>No numbers you didn’t give.</b> Where a number would help, it asks you to add it.</li>
          <li><b>Anything it can’t confirm is flagged</b> for you to check before you send it.</li>
        </ul>
      </div>
      <figure class="lx-page lx-rise" aria-label="A sample resume typeset by OfferOrbit">
        <div class="lx-texclip"><div class="lx-texscale">${window.TeX ? TeX.page(TeX.fromResume(LX_RESUME)) : ''}</div></div>
        <figcaption>A sample resume for a fictional new grad, filled to exactly one page.</figcaption>
      </figure>
    </div></section>

    <section class="lx-sec lx-compare" data-nav="light"><div class="lx-wrap">
      <div class="lx-head lx-rise"><h2>What you get, side by side.</h2>
        <p>Job apps for new grads mostly charge around $40 a month. Here’s where we’re different.</p></div>
      <div class="lx-table-wrap lx-rise"><table class="lx-table">
        <thead><tr><th scope="col"><span class="sr-only">What</span></th><th scope="col">OfferOrbit</th><th scope="col">Typical job apps</th></tr></thead>
        <tbody>${COMPARE.map(([k, a, b]) => `<tr><th scope="row">${esc(k)}</th><td data-label="OfferOrbit">${esc(a)}</td><td data-label="Typical job apps">${esc(b)}</td></tr>`).join('')}</tbody>
      </table></div>
    </div></section>

    <section class="lx-sec lx-pricing" id="pricing" data-nav="light"><div class="lx-wrap">
      <div class="lx-head lx-rise"><h2>Pay for the weeks you’re searching.</h2>
        <p>Searching, scores and filters are free. A pass adds tailored resumes for as long as it lasts, then ends on its own. One-time payment, nothing to cancel.</p></div>
      <div class="lx-plans lx-rise">${PLANS.map(p => planCard(p, free, esc)).join('')}</div>
    </div></section>

    <section class="lx-sec lx-faq" id="faq" data-nav="light"><div class="lx-wrap lx-faq-grid">
      <h2 class="lx-rise">Questions</h2>
      <div class="lx-faq-list lx-rise">${FAQ.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a.replace('fiscal {FY}', cfg?.h1b_fy ? `fiscal ${cfg.h1b_fy}` : 'its latest full fiscal year'))}</p></details>`).join('')}</div>
    </div></section>

    <section class="lx-close" data-nav="dark"><div class="lx-wrap">
      <h2>Your next application, written for the job.</h2>
      <p>Upload your resume and see today’s openings scored against it. Free, and no account needed until you want a resume written.</p>
      <a class="btn primary lg" href="${esc(cta[0])}" data-cta>${esc(cta[1])}</a>
    </div></section>
    </div>`;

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
    ctx.texFonts?.().then(() => {
      if (!clip?.isConnected || !window.TeX) return;
      const src = TeX.fromResume(LX_RESUME);
      scale.innerHTML = TeX.page(src, TeX.fit(src)); fitTex();
    });

    // The 3D story: the scroll position through the four steps drives the scene.
    const canvas = view.querySelector('.lx-canvas'), stage = view.querySelector('.lx-stage');
    const steps = [...view.querySelectorAll('.lx-step')];
    let orbit = null, data = null, ticking = false, waitThree = 0, active = 0;
    function onScroll() {
      if (ticking) return; ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        const vh = innerHeight;
        let s = 0;
        for (let i = 1; i < steps.length; i++) {
          const r = steps[i].getBoundingClientRect();
          s += Math.max(0, Math.min(1, (vh * .78 - r.top) / (vh * .7)));
        }
        orbit?.setStory(s);
        steps.forEach((el, i) => el.classList.toggle('is-on', i === Math.round(s)));
        if (Math.round(s) !== active) { active = Math.round(s); orbit?.layout(); }
        // The sky: full and bright through the story, with the stars behind its words dimmed; calmer after it.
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
    const story = view.querySelector('.lx-story'), words = [...view.querySelectorAll('.lx-step-in')];
    addEventListener('scroll', onScroll, { passive: true });
    addEventListener('resize', onScroll);
    onScroll();
    // A card in the orbit, pointed at or tapped: what it is, in words, beside it.
    const tip = document.createElement('div');
    tip.className = 'orbit-tip'; tip.setAttribute('role', 'status'); tip.setAttribute('aria-live', 'polite');
    document.body.append(tip);
    let tipFor = null;
    const ago = d => { const n = Math.round((Date.now() - new Date(d)) / 864e5); return !d ? '' : n < 1 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`; };
    const SPONSOR = { yes: 'Sponsors visas', no: 'No visa sponsorship', citizen: 'Citizens / green card only' };
    function onPoint(j, x, y) {
      if (!j) { tip.classList.remove('on'); tipFor = null; return; }
      if (j !== tipFor) {
        tipFor = j;
        const tone = j.score >= 70 ? 'hi' : j.score >= 50 ? 'mid' : 'lo';
        tip.innerHTML = j.ghost
          ? `<b>${esc(j.title)}</b><p class="ot-co">${esc(j.company)}</p><p class="ot-ghost">Left out: you’d never see this one.</p>`
          : `<span class="ot-score tone-${tone}" aria-label="Score ${j.score} out of 100">${j.score}</span><b>${esc(j.title)}</b>
             <p class="ot-co">${esc(j.company)}${j.where ? ' · ' + esc(j.where) : ''}${j.posted ? ' · ' + ago(j.posted) : ''}</p>
             <div class="ot-row">${j.salary ? `<span class="chip">${esc(j.salary)}</span>` : ''}${SPONSOR[j.sponsor] ? `<span class="chip">${SPONSOR[j.sponsor]}</span>` : ''}
               ${j.after > j.score ? `<span class="chip add">${j.after} after a rewrite</span>` : ''}<span class="chip">via ${esc(j.source || 'Company site')}</span></div>`;
      }
      const w = tip.offsetWidth || 280, h = tip.offsetHeight || 120;
      const left = Math.min(innerWidth - w - 16, Math.max(16, x + 18)), top = y + 18 + h > innerHeight - 12 ? y - h - 14 : y + 18;
      tip.style.translate = `${left}px ${Math.max(76, top)}px`;
      tip.classList.add('on');
    }
    const hint = view.querySelector('[data-orbit-hint]');
    // The space the orbit may use, never over the words. Wide screens (the same 900px line as the CSS): beside the
    // opening words. Narrow ones: above the words of the step being read, which sit at the foot of the screen; when
    // a short phone leaves too little room above the headline, the orbit waits until the story starts.
    const hero = view.querySelector('.lx-hero .lx-step-in'), stepWords = steps.map(el => el.querySelector('.lx-step-in'));
    const area = () => {
      const w = canvas.clientWidth, h = canvas.clientHeight;
      const bar = (document.getElementById('nav')?.offsetHeight || 64) + 12;
      if (innerWidth > 900) {
        const right = Math.max(...[...hero.children].filter(el => el.offsetWidth && !el.hidden)
          .map(el => el.matches('.lx-ctas') ? Math.max(...[...el.children].map(c => c.getBoundingClientRect().right))
                                            : el.getBoundingClientRect().right));
        stage.classList.remove('is-waiting');
        return { x0: right + 40, x1: w - 16, y0: bar, y1: h - 24, side: true };
      }
      // where the step's words start within its full-screen section, which is where they rest while it is read
      const words = stepWords[active] || hero, sec = steps[active] || steps[0];
      const y1 = words.getBoundingClientRect().top - sec.getBoundingClientRect().top - 18;
      stage.classList.toggle('is-waiting', y1 - bar < 150);
      return { x0: 0, x1: w, y0: bar, y1: Math.max(bar + 150, y1), side: false };
    };
    const roHero = new ResizeObserver(() => orbit?.layout());
    stepWords.forEach(el => el && roHero.observe(el));
    const startOrbit = () => {
      if (!canvas.isConnected) return;
      orbit = window.Orbit?.mount(canvas, { still: reduce, jobs: data?.jobs || [], onPoint, area }) || null;
      stage.classList.toggle('is-flat', !orbit);
      if (orbit) { onScroll(); if (hint && matchMedia('(pointer: fine)').matches) hint.hidden = false; }
    };
    // three.js (index.html started fetching it for the landing page) is only needed here; the words don't wait for it.
    if (window.THREE) startOrbit();
    else window.OO?.load('three').then(startOrbit).catch(() => stage.classList.add('is-flat'));

    // Light sections rise in once; the nav takes the colour of the section under it.
    const rise = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); rise.unobserve(e.target); } }), { rootMargin: '0px 0px -12% 0px' });
    view.querySelectorAll('.lx-rise').forEach(el => rise.observe(el));
    const navIO = new IntersectionObserver(es => es.forEach(e => {
      if (e.isIntersecting) document.documentElement.dataset.nav = e.target.dataset.nav;
    }), { rootMargin: '0px 0px -94% 0px' });
    view.querySelectorAll('[data-nav]').forEach(el => navIO.observe(el));
    document.documentElement.dataset.nav = 'dark';

    // Live numbers and today's jobs (index.html asked for them before this script ran).
    const pre = window.OO?.pre?.sample;
    if (pre) delete window.OO.pre.sample;
    (pre || Promise.resolve()).then(d => d || ctx.api('/api/sample')).then(d => {
      if (!view.isConnected || !d) return;
      data = d;
      orbit?.setJobs(d.jobs || []);
      const st = d.stats || {}, lo = st.left_out || {};
      const set = (k, html) => { const el = view.querySelector(`[data-live="${k}"]`); if (el && html) { el.innerHTML = html; el.hidden = false; } };
      if (st.jobs) set('hero', `<b>${fmt(st.jobs)}</b> open US tech jobs at <b>${fmt(st.companies)}</b> companies, checked today. Free to search.`);
      if (st.jobs) set('sources', `Right now: <b>${fmt(st.jobs)}</b> open jobs from <b>${fmt(st.companies)}</b> employers${st.new_today ? `, <b>${fmt(st.new_today)}</b> of them new today` : ''}.`);
      if (lo.read && (lo.old || lo.fake)) set('ghosts', `Today we read <b>${fmt(lo.read)}</b> US tech postings and left out <b>${fmt(lo.old)}</b> older than 90 days${lo.fake ? ` and <b>${fmt(lo.fake)}</b> test listings` : ''}.`);
      const best = (d.jobs || [])[0];
      const gain = (d.jobs || []).find(j => j.after > j.score);
      if (gain) set('rewrite', `Today, for the sample resume: <b>${esc(gain.title)}</b> at ${esc(gain.company)} goes from <b>${gain.score} to ${gain.after}</b> with a rewrite.`);
      if (st.with_pay && st.jobs) set('pay', `<b>${Math.round(st.with_pay / st.jobs * 100)}%</b> of today’s jobs state their pay, so you can filter on it.`);
      const card = view.querySelector('[data-live="score"]'), shown = gain || best;
      if (card && shown?.parts) card.innerHTML = scoreCard(shown, esc);
    });

    return () => {
      clearInterval(waitThree); orbit?.stop(); orbit = null; tip.remove(); window.Stars?.setMask(null); roHero.disconnect();
      removeEventListener('scroll', onScroll); removeEventListener('resize', onScroll);
      rise.disconnect(); navIO.disconnect(); roTex?.disconnect();
      delete document.documentElement.dataset.nav;
      document.documentElement.classList.remove('lx-motion');
    };
  }

  function scoreCard(j, esc) {
    // Before /api/sample answers (or without it): the parts of a typical fit, labelled as an example.
    const live = !!j?.parts;
    j = live ? j : { title: 'Software Engineer', company: 'An example job', where: '', score: 61, after: 76,
      parts: { keywords: 31, title: 15, experience: 8, basics: 7 }, after_parts: { keywords: 38, title: 15, experience: 8, basics: 9 },
      matched: ['Python', 'React', 'PostgreSQL'], missing: ['Kubernetes'], can_add: ['REST APIs'] };
    const bar = (v, max, cls) => `<span class="lx-bar ${cls}"><i style="width:${Math.round(v / max * 100)}%"></i></span>`;
    return `<div class="lx-sc-head"><div><b>${esc(j.title)}</b><span>${esc(j.company)}${j.where ? ' · ' + esc(j.where) : ''}</span></div>
      <div class="lx-sc-nums"><span><b class="tone-${j.score >= 70 ? 'hi' : j.score >= 50 ? 'mid' : 'lo'}">${j.score}</b><small>Your resume now</small></span>
        <span class="lx-sc-arrow" aria-hidden="true">→</span><span><b class="tone-${j.after >= 70 ? 'hi' : 'mid'}">${j.after}</b><small>After a rewrite</small></span></div></div>
      <table class="lx-parts"><thead><tr><th scope="col">Part</th><th scope="col">Now</th><th scope="col">After</th></tr></thead><tbody>
      ${PARTS.map(([k, label, max]) => `<tr><th scope="row">${label}</th>
        <td>${bar(j.parts[k] ?? 0, max, 'now')}<span class="lx-pt">${j.parts[k] ?? 0}<small>/${max}</small></span></td>
        <td>${bar(j.after_parts?.[k] ?? 0, max, 'after')}<span class="lx-pt">${j.after_parts?.[k] ?? 0}<small>/${max}</small></span></td></tr>`).join('')}
      </tbody></table>
      <div class="lx-sc-skills">${(j.matched || []).slice(0, 5).map(s => `<span class="chip ok">${esc(s)}</span>`).join('')}${(j.can_add || []).slice(0, 2).map(s => `<span class="chip add">+ ${esc(s)}</span>`).join('')}${(j.missing || []).slice(0, 2).map(s => `<span class="chip miss">${esc(s)}</span>`).join('')}</div>
      <figcaption>${live ? 'Live: one of today’s openings, scored against a sample new grad’s resume.' : 'An example score.'} Green: on the resume. Blue: your work shows it, a rewrite can name it. Amber: missing, and stays missing.</figcaption>`;
  }

  function planCard(p, free, esc) {
    const isFree = p.id === 'free';
    const items = isFree ? ['Every job and every score', 'Filters for years, sponsorship and pay', `${free} tailored resume${free === 1 ? '' : 's'} a day`, 'Resume builder and job tracker'] : PRO;
    return `<div class="lx-plan${p.hot ? ' hot' : ''}">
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
