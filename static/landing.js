/* The landing page. Landing.render(ctx) draws it into ctx.view and returns a stop() for when the page is left.

   It opens on a passport. Type a company and its H-1B record is stamped on the visa page: how many new petitions USCIS
   approved for it, in its latest year on record. That is the product's one idea, so it is the first thing you can do.
   After it, each section makes one claim and shows its proof:
     how       the three steps, and today's openings as the job list shows them
     fine      a posting's own words, and what is read from them
     score     the hundred points, before and after a rewrite
     resume    the page the writer typesets
     compare   what you get, next to the usual job apps
     pricing   passes that end, no renewals
     faq, close
   Every number on the page is live (OO_BOOT, /api/sample, /api/companies) or a sample that says it is one. */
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

  const PASSES = [
    { id: 'sprint', name: 'Sprint', price: '$12', days: 14, len: '2 weeks', note: '86¢ a day', resumes: 15 },
    { id: 'month', name: 'Month', price: '$19', days: 30, len: '30 days', note: '63¢ a day', resumes: 25 },
    { id: 'season', name: 'Season', price: '$39', days: 90, len: '3 months', note: '43¢ a day', resumes: 50, hot: 'Most popular' },
  ];

  const PARTS = [['keywords', 'Skills the posting asks for', 55], ['experience', 'Experience it asks for', 20],
                 ['title', 'Its job title on your resume', 15], ['basics', 'Resume basics', 10]];

  // A posting's four facts: where each is read from, what it says, and what Offerava does with it.
  const FACTS = [
    ['years', 'Experience', '0–2 years', 'Checked against yours, so jobs asking for more than you have can be hidden.'],
    ['pay', 'Pay', '$125K–$155K', 'Shown on the job when the posting states it, and you can filter on it.'],
    ['place', 'Work style', 'Hybrid, New York', 'Remote, hybrid or on site, as the posting puts it.'],
    ['visa', 'Sponsorship', 'Not offered', 'The posting says no, so it’s marked, and one filter hides every job like it.'],
  ];

  const TRY = ['Google', 'Stripe', 'Goldman Sachs', 'Databricks'];
  const fmt = n => Number(n || 0).toLocaleString('en-US');
  const tone = s => (s >= 70 ? 'hi' : s >= 50 ? 'mid' : 'lo');
  const SPONSOR = { yes: 'Says it sponsors', no: 'Says it won’t sponsor', citizen: 'Citizens or green card only' };

  // The machine-readable lines at the foot of a passport's data page: capitals, digits and fillers, 44 to a line.
  const mrz = parts => parts.filter(Boolean).join('<').toUpperCase().normalize('NFD').replace(/[^A-Z0-9<]+/g, '<').slice(0, 44).padEnd(44, '<');
  const mrzOf = c => c
    ? [mrz(['H1<USA' + c.name, '', c.h1b?.new ? 'new<h1b<approved' : 'no<h1b<record']),
       mrz([c.h1b?.new ? String(c.h1b.new).padStart(6, '0') : '000000', c.h1b?.new ? 'FY' + c.h1b.fy : '', c.everify ? 'E<VERIFY' : '', c.cap_exempt ? 'CAP<EXEMPT' : '', c.jobs ? 'jobs<' + c.jobs : ''])]
    : [mrz(['H1<USA', '', 'type<a<company']), mrz(['000000'])];

  // Where stamps land on the visa page, as shares of the page: centre x, centre y, turn. They overlap a little, as they do.
  const SLOTS = [[.25, .27, -9], [.71, .23, 6], [.47, .53, -4], [.2, .76, 7], [.78, .69, -11], [.5, .84, 4]];

  function render(ctx) {
    const { view, esc, cta, cfg, openAuth } = ctx;
    const perDay = cfg?.limits?.ai_per_day ?? 5;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const root = document.documentElement;
    const fy = cfg?.h1b_fy;
    const ctaBtn = (cls = '') => `<a class="btn primary lg ${cls}" href="${esc(cta[0])}" data-cta>${esc(cta[1])}</a>`;

    view.innerHTML = `<div class="lx">
    <section class="lx-hero">
      <div class="wrap lx-hero-top">
        <h1 class="display">On OPT? Apply where <span class="nb">H-1Bs</span> get approved.</h1>
        <div class="lx-hero-side">
          <p>US tech jobs from employers’ own career pages, each with its company’s H-1B record and a score against your resume. Postings that say they won’t sponsor are marked.</p>
          ${ctaBtn()}
        </div>
      </div>
      <div class="wrap"><div class="pp" id="pp">
        <div class="pp-page pp-form">
          <form class="pp-look" id="ppForm" autocomplete="off">
            <label for="ppQ">Does it sponsor? Look up a company</label>
            <div class="pp-field"><input id="ppQ" type="text" placeholder="Company name" maxlength="60" role="combobox" aria-expanded="false" aria-controls="ppList" aria-autocomplete="list" enterkeyhint="search" spellcheck="false">
              <button class="btn primary" type="submit">Stamp it</button></div>
            <ul class="pp-list" id="ppList" role="listbox" aria-label="Companies" hidden></ul>
          </form>
          <p class="pp-try">Try ${TRY.map(c => `<button type="button" data-try="${esc(c)}">${esc(c)}</button>`).join('')}</p>
          <div class="pp-said" id="ppSaid" aria-live="polite"><p>USCIS publishes how many H-1B petitions it approves for every employer. Look one up and its record is stamped on the page.</p></div>
          <p class="pp-mrz" id="ppMrz" aria-hidden="true"></p>
        </div>
        <div class="pp-page pp-visa" id="ppVisa" aria-label="H-1B records you’ve looked up" role="group">
          <svg class="pp-waves" viewBox="0 0 640 470" preserveAspectRatio="none" aria-hidden="true" focusable="false"><defs><linearGradient id="iris" x1="0" x2="1"><stop offset="0" stop-color="#ff8fab"/><stop offset=".55" stop-color="#8fa0ff"/><stop offset="1" stop-color="#ff8fab"/></linearGradient></defs><path d="${window.Stamp ? Stamp.waves({ w: 640, h: 470, lines: 24, amp: 40, seed: 2.2, cycles: 1.6 }) : ''}" fill="none" stroke="url(#iris)" stroke-width=".9" vector-effect="non-scaling-stroke"/></svg>
          <div class="pp-stamps" id="ppStamps"></div>
        </div>
      </div>
      <p class="lx-live" data-live="hero">Free to search. No account needed.</p></div>
    </section>

    <section class="lx-sec lx-how" id="how"><div class="wrap">
      <h2 class="display">From resume to application in three steps</h2>
      <ol class="lx-steps">
        <li><h3>Upload your resume</h3><p>We read your skills, your experience and the titles you fit. No account needed.</p></li>
        <li><h3>Pick from openings scored for you</h3><p>Every one is read from the employer’s own careers page, checked daily, with the company’s H-1B record beside it.</p></li>
        <li><h3>Send a resume written for that job</h3><p>One page, in the posting’s own words, with nothing on it you haven’t done. You apply on the employer’s site.</p></li>
      </ol>
      <div class="lx-board" data-live="board" hidden></div>
    </div></section>

    <section class="lx-sec lx-fine"><div class="wrap lx-two">
      <figure class="lx-posting" id="lxPosting" data-on="visa" aria-label="A sample job posting">
        <figcaption>A sample posting</figcaption>
        <h3>Software Engineer, New Grad</h3><p class="lx-post-co">Ledgerline, New York</p>
        <p>You’ll join the payments team building the systems 9,000 small businesses run on. You have <mark data-k="years">0–2 years of experience</mark> with Python, Go or TypeScript, or an internship doing similar work.</p>
        <p>This role is <mark data-k="place">hybrid, 3 days a week in our New York office</mark>. <mark data-k="pay">The base salary range for this role is $125,000–$155,000</mark>, plus equity and benefits.</p>
        <p>Ledgerline is an equal opportunity employer. <mark data-k="visa">We are unable to sponsor work visas for this position.</mark></p>
      </figure>
      <div>
        <h2 class="display">We read the fine print</h2>
        <p class="lx-lead">The line that rules you out is usually the last one. We read every posting to the end and pull out the four facts that decide whether to apply.</p>
        <div class="lx-facts" role="group" aria-label="Show where each fact is read from">${FACTS.map(([k, name, val, why]) => `<button type="button" data-fact="${k}" aria-pressed="${k === 'visa'}"><span>${esc(name)}</span><b>${esc(val)}</b><em>${esc(why)}</em></button>`).join('')}</div>
        <p class="lx-aside">Most postings say nothing about visas. That’s why the company’s own record sits next to every job${fy ? `: new H-1B petitions approved in fiscal ${fy}` : ''}, whether it’s in E-Verify for your STEM OPT extension, and whether it can file outside the lottery. It’s history, not a promise. <span data-live="closed"></span></p>
      </div>
    </div></section>

    <section class="lx-sec lx-score"><div class="wrap" data-live="score">${scoreHTML(null, esc)}</div></section>

    <section class="lx-sec lx-resume"><div class="wrap lx-two">
      <div>
        <h2 class="display">One full page. Nothing made up.</h2>
        <p class="lx-lead">Each resume is typeset in LaTeX and fills exactly one page. The PDF is real text, so an applicant tracking system reads every word.</p>
        <dl class="lx-rules">
          <div><dt>Copied, never rewritten</dt><dd>Your employers, titles, dates and school.</dd></div>
          <div><dt>Reworded for the posting</dt><dd>Your points, where it’s true. If you built it in React, it may say JavaScript. It won’t say Angular.</dd></div>
          <div><dt>Never invented</dt><dd>Numbers. Where one would help, it asks you for it.</dd></div>
          <div><dt>Flagged for you</dt><dd>Anything it can’t confirm from your original, before you send it.</dd></div>
        </dl>
      </div>
      <figure class="lx-page"><div class="lx-texclip"><div class="lx-texscale"></div></div>
        <figcaption>A sample resume for a fictional new grad</figcaption></figure>
    </div></section>

    <section class="lx-sec lx-compare"><div class="wrap">
      <h2 class="display">Next to the usual job apps</h2>
      <div class="lx-table-wrap"><table class="lx-table">
        <thead><tr><th scope="col"><span class="sr-only">What</span></th><th scope="col">Offerava</th><th scope="col">Typical job apps</th></tr></thead>
        <tbody>${COMPARE.map(([k, a, b]) => `<tr><th scope="row">${esc(k)}</th><td data-label="Offerava">${esc(a)}</td><td data-label="Typical job apps">${esc(b)}</td></tr>`).join('')}</tbody>
      </table></div>
    </div></section>

    <section class="lx-sec lx-pricing" id="pricing"><div class="wrap">
      <h2 class="display">Pay only for the weeks you’re searching</h2>
      <div class="lx-price-grid">
        <div class="lx-free">
          <h3>Free, for as long as you like</h3>
          <ul><li>Every job, every score and every filter</li><li>H-1B record, E-Verify and cap-exempt on each company</li><li>What a rewrite could add to each score</li><li>Resume builder and application tracker</li></ul>
          <h3>A pass adds</h3>
          <ul><li>AI resumes, each written for one job you pick, up to ${perDay} a day</li><li>A referral note and a cold email with each</li><li>An email when a strong new match posts</li></ul>
          <a class="btn" href="/start">Start free</a>
        </div>
        <div class="lx-passes">
          ${PASSES.map(p => `<div class="lx-pass${p.hot ? ' hot' : ''}">
            <div class="lx-pass-stub"><b>${p.days}</b><span>days</span></div>
            <div class="lx-pass-main"><h3>${esc(p.name)}${p.hot ? ` <small>${esc(p.hot)}</small>` : ''}</h3><p><b>${p.resumes} AI resumes</b></p><p>${esc(p.note)}, paid once</p></div>
            <div class="lx-pass-buy"><b class="price">${esc(p.price)}</b><button type="button" class="btn${p.hot ? ' primary' : ''}" data-pick="${esc(p.id)}">Get ${esc(p.name)}</button></div>
          </div>`).join('')}
          <p class="lx-aside">Every pass ends on its own. Nothing renews, so there’s nothing to cancel.</p>
        </div>
      </div>
    </div></section>

    <section class="lx-sec lx-faq" id="faq"><div class="wrap lx-faq-grid">
      <h2 class="display">Questions</h2>
      <div class="lx-faq-list">${FAQ.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a.replace('{DAY}', perDay).replace('fiscal {FY}', fy ? `fiscal ${fy}` : 'its latest full fiscal year'))}</p></details>`).join('')}</div>
    </div></section>

    <section class="lx-close"><div class="wrap">
      <h2 class="display">Your OPT days are counted. Spend them where <span class="nb">H-1Bs</span> get approved.</h2>
      <div>${ctaBtn()}<p>Free, with no account and no card.</p></div>
    </div></section>
    </div>`;
    if (window.Stamp && !document.getElementById('ink')) document.body.insertAdjacentHTML('beforeend', Stamp.filter);

    const $ = s => view.querySelector(s), $$ = s => [...view.querySelectorAll(s)];

    /* ---------- the passport: look a company up, stamp its record ---------- */
    const stamps = $('#ppStamps'), said = $('#ppSaid'), q = $('#ppQ'), list = $('#ppList');
    let slot = 0, found = [], at = -1, ask = 0, timer = 0;
    const setMrz = c => { $('#ppMrz').innerHTML = mrzOf(c).map(l => `<span>${esc(l)}</span>`).join(''); };
    setMrz(null);
    function press(c, { quiet = false, delay = 0 } = {}) {
      if (!window.Stamp) return;
      const same = [...stamps.children].find(el => el.dataset.co === c.name);
      const n = same ? +same.dataset.slot : slot++ % SLOTS.length;
      [...stamps.children].forEach(el => { if (+el.dataset.slot === n) el.remove(); });
      const [x, y, turn] = SLOTS[n], el = document.createElement('div');
      el.className = 'pp-stamp' + (quiet ? '' : ' fresh');
      el.dataset.slot = n; el.dataset.co = c.name;
      el.style.cssText = `left:${x * 100}%;top:${y * 100}%;--turn:${turn + (Stamp.hash(c.name) % 7) - 3}deg;animation-delay:${delay}ms`;
      el.innerHTML = Stamp.svg(c, { rough: true });
      stamps.append(el);
    }
    function answer(c) {
      const h = c.h1b, href = `/companies?q=${encodeURIComponent(c.name)}&co=${encodeURIComponent(c.name)}`;
      const more = [c.everify ? 'It’s enrolled in E-Verify, which a STEM OPT extension needs.' : '', c.cap_exempt ? 'It can usually file outside the H-1B lottery.' : ''].filter(Boolean).join(' ');
      said.innerHTML = `<p><b>${esc(c.name)}</b>: ${h?.new
        ? `USCIS approved <b>${fmt(h.new)}</b> new H-1B petition${h.new === 1 ? '' : 's'} in fiscal ${h.fy}${h.prev_new != null ? `, after ${fmt(h.prev_new)} the year before` : ''}.`
        : 'we found no new H-1B approvals in USCIS’s data. It may file under another legal name, so ask the recruiter.'} ${more}</p>
        ${c.jobs ? `<a href="${esc(href)}">See its ${fmt(c.jobs)} open job${c.jobs === 1 ? '' : 's'}</a>` : ''}`;
      setMrz(c);
    }
    const closeList = () => { list.hidden = true; at = -1; q.setAttribute('aria-expanded', 'false'); q.removeAttribute('aria-activedescendant'); };
    const mark = i => {
      at = i;
      [...list.children].forEach((li, k) => li.setAttribute('aria-selected', k === i));
      i < 0 ? q.removeAttribute('aria-activedescendant') : q.setAttribute('aria-activedescendant', 'ppo' + i);
    };
    async function search(text) {
      const mine = ++ask, d = await ctx.api('/api/companies?q=' + encodeURIComponent(text));
      if (mine !== ask || !view.isConnected) return null;
      return d?.companies || [];  // best match first
    }
    q.addEventListener('input', () => {
      clearTimeout(timer);
      const t = q.value.trim();
      if (t.length < 2) { ask++; found = []; return closeList(); }
      timer = setTimeout(async () => {
        const r = await search(t); if (!r) return;
        found = r.slice(0, 5);
        list.innerHTML = found.map((c, i) => `<li role="option" id="ppo${i}" aria-selected="false"><b>${esc(c.name)}</b><span>${c.h1b?.new ? `${fmt(c.h1b.new)} new in FY${c.h1b.fy}` : 'No record found'}</span></li>`).join('');
        found.length ? (list.hidden = false, q.setAttribute('aria-expanded', 'true'), mark(-1)) : closeList();
      }, 140);
    });
    const choose = c => { clearTimeout(timer); ask++; q.value = c.name; closeList(); press(c); answer(c); };
    list.addEventListener('pointerdown', e => { const li = e.target.closest('li'); if (li) { e.preventDefault(); choose(found[[...list.children].indexOf(li)]); } });
    q.addEventListener('keydown', e => {
      if (e.key === 'Escape') return closeList();
      if (list.hidden || !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      mark((at + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length);
    });
    q.addEventListener('blur', closeList);
    async function lookUp(text) {
      clearTimeout(timer);
      const btn = $('#ppForm .btn'); btn.disabled = true;
      const r = await search(text); btn.disabled = false;
      if (!r) return;
      const c = r.find(c => c.name.toLowerCase() === text.toLowerCase()) || r[0];
      if (c) return choose(c);
      // no approval under that name: it may file under another one, so there's nothing to stamp
      setMrz(null);
      said.innerHTML = `<p>USCIS has no H-1B approval for an employer called <b>${esc(text)}</b> in the last five years. It may file under another legal name, so ask the recruiter.</p>
        <a href="https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub" target="_blank" rel="noopener">Look it up at USCIS</a>`;
    }
    $('#ppForm').addEventListener('submit', e => {
      e.preventDefault();
      const t = q.value.trim();
      if (!t) return q.focus();
      at >= 0 && found[at] ? choose(found[at]) : lookUp(t);
    });
    $$('[data-try]').forEach(b => b.addEventListener('click', () => lookUp(b.dataset.try)));
    // The page opens with a few real stamps already on it, the way a used passport does.
    (window.OO_BOOT?.h1b || []).slice(0, 4).forEach((c, i) => press(c, { quiet: reduce, delay: reduce ? 0 : 350 + i * 170 }));

    /* ---------- the fine print: a fact shows the line it was read from ---------- */
    $$('[data-fact]').forEach(b => b.addEventListener('click', () => {
      $('#lxPosting').dataset.on = b.dataset.fact;
      $$('[data-fact]').forEach(x => x.setAttribute('aria-pressed', x === b));
    }));

    /* ---------- the score: before and after a rewrite ---------- */
    view.addEventListener('click', e => {
      const b = e.target.closest('[data-when]'); if (!b) return;
      const box = b.closest('.lx-sc'); box.dataset.show = b.dataset.when;
      box.querySelectorAll('[data-when]').forEach(x => x.setAttribute('aria-pressed', x === b));
      box.querySelectorAll('[data-now]').forEach(n => { n.textContent = b.dataset.when === 'after' ? n.dataset.after : n.dataset.now; });
    });

    // A pass: straight to checkout when signed in; otherwise sign up first and carry on to checkout after (app.js).
    $$('[data-pick]').forEach(b => b.addEventListener('click', () => {
      if (ctx.buy) return ctx.buy(b.dataset.pick);
      try { localStorage.setItem('oo.pass', JSON.stringify(b.dataset.pick)); } catch {}
      openAuth('signup');
    }));

    /* ---------- the typeset page ---------- */
    const clip = $('.lx-texclip'), scale = $('.lx-texscale');
    const fitTex = () => { if (clip?.isConnected) scale.style.transform = `scale(${clip.clientWidth / 794})`; };
    const roTex = new ResizeObserver(fitTex);
    roTex.observe(clip);
    // Drawn as it comes near, so its four typefaces (about 220 KB) don't load with the first screen. The page keeps its
    // size while empty (aspect-ratio), so nothing below it moves.
    const ioTex = new IntersectionObserver(es => {
      if (!es.some(e => e.isIntersecting)) return;
      ioTex.disconnect();
      ctx.texFonts?.().then(() => {
        if (!clip.isConnected || !window.TeX) return;
        const src = TeX.fromResume(LX_RESUME);
        scale.innerHTML = TeX.page(src, TeX.fit(src)); fitTex();
      });
    }, { rootMargin: '1200px 0px' });
    ioTex.observe(clip);

    root.dataset.nav = 'rose';  // the bar takes the opening's ground until the page moves (base.css)

    /* ---------- live numbers and today's openings (index.html asked for them before this script ran) ---------- */
    const pre = window.OO?.pre?.sample;
    if (pre) delete window.OO.pre.sample;
    (pre || Promise.resolve()).then(d => d || ctx.api('/api/sample')).then(d => {
      if (!view.isConnected || !d || !$('.lx')) return;
      const jobs = d.jobs || [], st = d.stats || {}, lo = st.left_out || {};
      const set = (k, html) => { const el = $(`[data-live="${k}"]`); if (el && html) { el.innerHTML = html; el.hidden = false; } };
      if (st.h1b_jobs) set('hero', `<b>${fmt(st.h1b_jobs)}</b> tech jobs are open today at <b>${fmt(st.h1b_companies)}</b> companies with new H-1Bs approved in fiscal ${st.h1b_fy}. Free to search, no account needed.`);
      else if (st.jobs) set('hero', `<b>${fmt(st.jobs)}</b> US tech jobs are open today at <b>${fmt(st.companies)}</b> companies. Free to search, no account needed.`);
      if (st.no_sponsor) set('closed', `Today ${fmt(st.no_sponsor)} postings said no sponsorship or citizens only${lo.old ? `, and we left out ${fmt(lo.old)} that were more than 90 days old` : ''}.`);
      if (jobs.length >= 4) set('board', boardHTML(jobs, st, esc, cta));
      // the job a rewrite lifts most today
      const focus = jobs.filter(j => j.after > j.score && j.parts).sort((a, b) => (b.after - b.score) - (a.after - a.score) || b.after - a.after)[0];
      if (focus) set('score', scoreHTML(focus, esc));
    });

    return () => { roTex.disconnect(); ioTex.disconnect(); clearTimeout(timer); delete root.dataset.nav; };
  }

  // Today's openings, one to a row, each a link to the employer's own posting.
  function boardHTML(jobs, st, esc, cta) {
    const rows = jobs.filter(j => j.url && !j.ghost).slice(0, 7);
    return `<div class="lx-board-head"><h3>Open today</h3><p>Scored against a sample new grad’s resume. Upload yours and every number changes.</p></div>
      <ul>${rows.map(j => `<li><a href="${esc(j.url)}" target="_blank" rel="nofollow noopener">
        <span class="band band-${tone(j.score)}">${j.score}</span>
        <span class="lx-b-job"><b>${esc(j.full || j.title)}</b><span>${esc(j.company)}</span></span>
        <span class="lx-b-where">${esc(j.where || '')}</span>
        <span class="lx-b-pay">${esc(j.salary || '')}</span>
        <span class="lx-b-visa${j.sponsor === 'no' || j.sponsor === 'citizen' ? ' no' : ''}">${SPONSOR[j.sponsor] || (j.h1b?.new ? `${fmt(j.h1b.new)} new H-1Bs, FY${j.h1b.fy}` : '')}</span>
      </a></li>`).join('')}</ul>
      <p class="lx-board-foot">${st.jobs ? `<b>${fmt(st.jobs)}</b> open jobs from <b>${fmt(st.companies)}</b> employers${st.new_today ? `, <b>${fmt(st.new_today)}</b> of them new today` : ''}.` : ''} <a href="${esc(cta[0])}" data-cta>${esc(cta[1])}</a></p>`;
  }

  // The hundred points as one bar: each part as wide as what it's worth, filled as far as the resume earns.
  function scoreHTML(j, esc) {
    const live = !!j?.parts;
    j = live ? j : { title: 'Software Engineer', company: 'an example job', score: 61, after: 76,
      parts: { keywords: 31, title: 15, experience: 8, basics: 7 }, after_parts: { keywords: 44, title: 15, experience: 8, basics: 9 },
      matched: ['Python', 'React', 'PostgreSQL'], missing: ['Kubernetes'], can_add: ['REST APIs'] };
    const skills = [...(j.matched || []).slice(0, 5).map(s => ['ok', s, 'on the resume']), ...(j.can_add || []).slice(0, 3).map(s => ['add', s, '<span data-now="a rewrite can name it" data-after="named by the rewrite">a rewrite can name it</span>']), ...(j.missing || []).filter(s => !(j.can_add || []).includes(s)).slice(0, 3).map(s => ['miss', s, 'missing'])];
    return `<div class="lx-sc" data-show="now">
      <div class="lx-sc-top">
        <h2 class="display">A score that shows its work</h2>
        <p class="lx-lead">It’s how your resume reads to one posting, out of 100, part by part. The second number is what an honest rewrite can reach: it can name skills your work already shows, never ones you don’t have.</p>
      </div>
      <div class="lx-sc-num"><b class="display" data-now="${j.score}" data-after="${j.after}" aria-live="polite">${j.score}</b>
        <div class="seg" role="group" aria-label="Which resume"><button type="button" data-when="now" aria-pressed="true">Resume now</button><button type="button" data-when="after" aria-pressed="false">After a rewrite</button></div></div>
      <div class="lx-sc-bar">${PARTS.map(([k, label, max]) => {
        const a = j.parts[k] ?? 0, b = j.after_parts?.[k] ?? a;
        return `<div style="--max:${max};--a:${Math.round(a / max * 100)}%;--b:${Math.round(b / max * 100)}%"><i></i><p><b><span data-now="${a}" data-after="${b}">${a}</span> of ${max}</b> ${esc(label)}</p></div>`; }).join('')}</div>
      <ul class="lx-sc-skills">${skills.map(([c, s, t]) => `<li class="${c}"><b>${esc(s)}</b> ${t}</li>`).join('')}</ul>
      <p class="lx-aside">${live ? `Live: ${esc(j.title)} at ${esc(j.company)}, open today, scored against a sample new grad’s resume.` : 'An example score.'}</p></div>`;
  }

  window.Landing = { render };
})();
