/* OfferOrbit frontend: hash router + views. No build step. */
(() => {
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const fine = matchMedia('(pointer: fine)').matches;
const view = $('#view');
const inr = paise => '₹' + (paise / 100).toLocaleString('en-IN');

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

/* ------------------------------------------------------------------ api */
const VISITOR = (() => {
  let v = store.get('ho.vid', null);
  if (!v) { v = (crypto.randomUUID?.() || String(Math.random()).slice(2)).replace(/-/g, ''); store.set('ho.vid', v); }
  return v;
})();
const FIRST = (() => {  // referrer + utm of the landing visit, sent once
  const q = new URLSearchParams(location.search);
  return { ref: document.referrer, utm: [q.get('utm_source'), q.get('utm_medium'), q.get('utm_campaign')].filter(Boolean).join(' / ') };
})();
let tracked = false;
function trackView() {
  const body = { path: (location.hash || '#/').split('?')[0].slice(0, 200), ref: tracked ? '' : FIRST.ref, utm: tracked ? '' : FIRST.utm };
  tracked = true;
  api('/api/track', { method: 'POST', json: body }).catch(() => {});
}

async function api(path, opts = {}) {
  const init = { credentials: 'same-origin', ...opts, headers: { 'X-Visitor': VISITOR, ...(opts.headers || {}) } };
  if (opts.json !== undefined) { init.body = JSON.stringify(opts.json); init.headers['Content-Type'] = 'application/json'; }
  const r = await fetch(path, init);
  let data = null;
  try { data = await r.json(); } catch {}
  if (!r.ok) {
    const msg = (data && (typeof data.detail === 'string' ? data.detail : data.detail?.[0]?.msg)) || `Request failed (${r.status})`;
    const e = new Error(msg); e.status = r.status; throw e;
  }
  return data;
}

const state = { me: null, plans: null, matches: null, stats: null };

async function loadMe() {
  const was = state.me?.email;
  try { state.me = await api('/api/me'); } catch { state.me = null; }
  if (state.me?.email !== was) state.plans = null;  // payment mode can differ per account (reviewer test checkout)
  renderNav();
}

/* ------------------------------------------------------------------ toast */
let toastT;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3200);
}

/* ------------------------------------------------------------------ nav */
const APP_LINKS = [['#/matches', 'Matches'], ['#/companies', 'Companies'], ['#/tracker', 'Tracker'],
                   ['#/builder', 'Resume'], ['#/billing', 'Pricing'], ['#/settings', 'Account']];
function renderNav() {
  const me = state.me, route = (location.hash || '#/').split('?')[0];
  const links = me
    ? [...APP_LINKS.slice(0, 4), ['#/drives', 'Drives'], ['#/billing', 'Pricing'], ['#/settings', 'Settings'], ...(me.admin ? [['#/admin', 'Dashboard']] : [])]
    : [['#/', 'Home'], ['#/companies', 'Companies'], ['#/drives', 'Drives'], ['#/#pricing', 'Pricing'], ['#/#faq', 'FAQ']];
  $('#navLinks').innerHTML = links.map(([h, t]) => `<a href="${h}" class="${route === h ? 'on' : ''}">${t}</a>`).join('');
  $('#navCta').innerHTML = me
    ? `${me.pro ? '<span class="pro-pill">PRO</span>' : '<a class="btn sm primary" href="#/billing">Go Pro</a>'}
       <button class="btn sm ghost" id="logout">Log out</button>`
    : `<button class="btn sm ghost" data-auth="login">Log in</button><button class="btn sm primary" data-auth="signup">Get started</button>`;
  $('#logout')?.addEventListener('click', async () => { await api('/api/logout', { method: 'POST' }); state.me = null; location.hash = '#/'; renderNav(); });
  // Phones: the top links don't fit, so signed-in users get a bottom tab bar instead.
  const bar = $('#tabbar');
  bar.hidden = !me;
  bar.innerHTML = me ? APP_LINKS.map(([h, t]) => `<a href="${h}" class="${route === h ? 'on' : ''}"${route === h ? ' aria-current="page"' : ''}>${t}</a>`).join('') : '';
  document.body.classList.toggle('has-tabbar', !!me);
}
document.addEventListener('click', e => {
  const a = e.target.closest('[data-auth]');
  if (a) { e.preventDefault(); openAuth(a.dataset.auth); }
});

/* ------------------------------------------------------------------ shared 3D helpers */
function tiltify(root = document) {
  // Spotlight border + glow that follows the cursor on [data-spot] cards.
  if (!fine || reduce) return;
  $$('[data-spot]', root).forEach(el => {
    if (!el.querySelector(':scope > .spot-glow')) el.insertAdjacentHTML('afterbegin', '<span class="spot-glow"></span>');
    el.addEventListener('pointermove', e => {
      const r = el.getBoundingClientRect();
      el.style.setProperty('--mx', e.clientX - r.left + 'px'); el.style.setProperty('--my', e.clientY - r.top + 'px');
    });
  });
}
let revealIO;
function reveals(root = document) {
  const els = $$('.reveal', root);
  if (reduce || !('IntersectionObserver' in window)) { els.forEach(e => e.classList.add('in')); return; }
  revealIO ??= new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); revealIO.unobserve(e.target); } }), { threshold: .15 });
  els.forEach(e => revealIO.observe(e));
}
function countUp(el, to, ms = 1300) {
  if (reduce || !to) { el.textContent = to.toLocaleString('en-IN'); return; }
  const t0 = performance.now();
  const step = t => { const p = Math.min(1, (t - t0) / ms); el.textContent = Math.round(to * (1 - (1 - p) ** 3)).toLocaleString('en-IN'); if (p < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

/* ------------------------------------------------------------------ auth modal */
function openModal(html, focus = true, wide = false) {
  const m = $('#modal'); $('#modalCard').innerHTML = `<button class="icon-btn x" data-close aria-label="Close">✕</button>` + html;
  $('#modalCard').classList.toggle('wide', wide);
  m.hidden = false; document.body.style.overflow = 'hidden';
  if (focus) setTimeout(() => $('#modalCard input, #modalCard textarea')?.focus(), 50);
}
function closeModal() { $('#modal').hidden = true; document.body.style.overflow = ''; }
$('#modal').addEventListener('click', e => { if (e.target.closest('[data-close]')) closeModal(); });
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

function openAuth(kind, swap) {
  if (kind === 'forgot') return openForgot(swap);
  const signup = kind === 'signup';
  openModal(`
    <h2>${signup ? 'Create your free account' : 'Welcome back'}</h2>
    <p class="m">${signup ? 'See every job that fits your resume. No card needed.' : 'Log in to see your matches.'}</p>
    ${state.config?.google ? `${googleBtn('Continue with Google')}<div class="or"><span>or with email</span></div>` : ''}
    <form id="authForm">
      ${signup ? '<input class="input" name="name" placeholder="Your name" autocomplete="name">' : ''}
      <input class="input" name="email" type="email" placeholder="Email" required autocomplete="email">
      <input class="input" name="password" type="password" placeholder="Password${signup ? ' (8+ characters)' : ''}" required minlength="${signup ? 8 : 1}" autocomplete="${signup ? 'new-password' : 'current-password'}">
      ${signup ? '' : '<a class="forgot" data-swap="forgot">Forgot password?</a>'}
      <div class="err" id="authErr"></div>
      <button class="btn primary lg" type="submit">${signup ? 'Create account' : 'Log in'}</button>
    </form>
    <div class="alt">${signup ? 'Already have an account? <a data-swap="login">Log in</a>' : 'New here? <a data-swap="signup">Create an account</a>'}</div>
    ${signup ? '<p class="fine">By signing up you agree to our <a href="/legal#terms" target="_blank">terms</a> and <a href="/legal#privacy" target="_blank">privacy policy</a>.</p>' : ''}`);
  if (swap) { const c = $('#modalCard'); c.classList.remove('swap'); void c.offsetWidth; c.classList.add('swap'); }
  $$('[data-swap]').forEach(a => a.onclick = e => openAuth(e.target.dataset.swap, true));
  $('#authForm').onsubmit = async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target)), btn = $('button[type=submit]', e.target);
    btn.disabled = true; $('#authErr').textContent = '';
    try {
      await api(signup ? '/api/signup' : '/api/login', { method: 'POST', json: f });
      closeModal(); await loadMe();
      location.hash = '#/matches'; route();
    } catch (err) { $('#authErr').textContent = err.message; btn.disabled = false; }
  };
}

function openForgot(swap) {
  openModal(`<h2>Reset your password</h2>
    <p class="m">Enter your account email and we’ll send you a link to choose a new password.</p>
    <form id="fgForm"><input class="input" name="email" type="email" placeholder="Email" required autocomplete="email">
      <div class="err" id="fgErr"></div><button class="btn primary lg" type="submit">Send reset link</button></form>
    <div class="alt"><a data-swap="login">Back to log in</a></div>`);
  if (swap) { const c = $('#modalCard'); c.classList.remove('swap'); void c.offsetWidth; c.classList.add('swap'); }
  $('[data-swap]').onclick = () => openAuth('login', true);
  $('#fgForm').onsubmit = async e => {
    e.preventDefault();
    const btn = $('button[type=submit]', e.target); btn.disabled = true; $('#fgErr').textContent = '';
    try {
      await api('/api/password/forgot', { method: 'POST', json: Object.fromEntries(new FormData(e.target)) });
      $('#modalCard form').outerHTML = '<p class="ok-note">If that email has an account, a reset link is on its way. Check spam too. The link works for 1 hour.</p>';
    } catch (err) { $('#fgErr').textContent = err.message; btn.disabled = false; }
  };
}

/* ------------------------------------------------------------------ landing */
const FEATURES = [
  ['Scored on real fit', 'Every job gets a 0–100 score from your skills, the role, the experience it asks for and how fresh it is, with the reasons spelled out.'],
  ['Batch eligibility', 'When a posting names graduation years, like “2025/2026 batch”, we check it against yours so you don’t waste an application.'],
  ['ATS check for each job', 'See the exact keywords one job’s filter looks for, which ones your resume is missing, and what to fix.'],
  ['Tailor in one click', 'Rewrite your resume points for one job and get a ready-to-send referral request and cold email.', 'Pro'],
  ['Instant job alerts', 'An email when a new job scores 70+ against your resume. Early applicants hear back more often.', 'Pro'],
  ['Application tracker', 'Saved, applied, interview, offer: every application on one board, with notes.'],
  ['Company search', 'Every company we track plus the big employers’ career pages, filtered by city.'],
  ['Off-campus drives', 'Mass-hiring drives in one list, with eligible batches, CTC and deadlines.'],
];
const FAQ = [
  ['Where do the jobs come from?', 'Straight from companies’ own career pages (Greenhouse, Lever, Ashby, Workday, SmartRecruiters and Workable job boards), plus two public remote-job boards. Every listing links to the original posting and you apply on the company’s site. Postings that close drop off within a day and a half.'],
  ['How is the match score calculated?', 'We read the skills on your resume and compare them with each job’s description (up to 55 points), check the role against what you’re targeting (20), compare the experience it asks for with yours (20) and add a little for freshness (5). Each job shows its breakdown, so you can see why it ranked where it did.'],
  ['What does “open to your batch” mean?', 'Many fresher roles are limited to certain graduation years, like “2025/2026 batch”. When a posting says so, we compare it with the graduation year in your settings and label the job, so you don’t waste an application.'],
  ['What’s free and what’s Pro?', 'Free shows your top matches in full (description, fit score, apply link), the experience every job asks for, the LaTeX resume builder, company search, the tracker, the drives board, 3 ATS checks a day and one tailored resume to try. Pro unlocks every match, unlimited ATS checks, a tailored resume and referral message for any job and instant job alerts, for as many days as your plan says. Nothing renews by itself.'],
  ['Why LaTeX?', 'Most tech resumes that get shortlisted are made in LaTeX: clean type, tight one-page layout, and text that every applicant tracking system can read. You get that without installing anything. Type in the form (or in LaTeX, if you know it), see it typeset instantly, and download the PDF. The .tex file compiles as is on Overleaf.'],
  ['Will I see jobs that need experience I don’t have?', 'Not by default. We read the experience each job description asks for and hide jobs that ask for more than you have (you can show them with one tap). A posting that doesn’t mention experience is labelled “Experience not stated”, never “fresher”, unless it says so itself.'],
  ['Is my resume shared with anyone?', 'No. It’s only used to score jobs for you and, when you ask, to tailor an application. It is never sold or shown to employers.'],
  ['Do plans renew automatically?', 'No. Every plan is a one-time payment for a fixed period. Nothing renews, so there’s nothing to cancel.'],
  ['What is Resume Fix?', 'A done-for-you rewrite. You tell us the role you’re applying for, and within 48 hours we email you your resume rewritten for it, a shortlist of open jobs that fit, and referral messages for the best ones. It includes 30 days of Pro. Slots are limited because each one is checked by hand.'],
  ['Which payment methods work?', 'UPI, cards, net banking and wallets via Razorpay.'],
];
const UPI_FAQ = 'UPI from any app: Google Pay, PhonePe, Paytm or your bank’s app. Scan the QR or tap “Pay with UPI”, then enter the payment’s reference number (UTR). We confirm it within a few hours and email you.';
const PLAN_FEATURES = limits => [`Every match unlocked, not just the top ${limits?.free_matches ?? 10}`, 'Unlimited ATS checks', 'Tailored resume + referral message for any job', 'Instant alerts for 70+ matches'];
const FREE_FEATURES = limits => [`Your top ${limits?.free_matches ?? 10} matches in full`, 'LaTeX resume builder + PDF', 'Experience shown on every job', 'Company search', 'Application tracker & drives',
                                 `${limits?.ats_per_day ?? 3} ATS checks a day`, `${limits?.free_tailors ?? 1} tailored resume to try`];
// One source for every Free vs Pro comparison on the site: [feature, free, pro].
const COMPARE = limits => [
  ['Job matches with full description, fit score and apply link', `Top ${limits?.free_matches ?? 10}`, 'All of them'],
  ['Experience required, shown on every job', '✓', '✓'],
  ['LaTeX resume builder with PDF, .tex and Overleaf export', '✓', '✓'],
  ['Company search with live openings by city', '✓', '✓'],
  ['Application tracker & off-campus drives', '✓', '✓'],
  ['ATS check for a job', `${limits?.ats_per_day ?? 3} a day`, 'Unlimited'],
  ['Tailored resume + referral message + cold email', `${limits?.free_tailors ?? 1} to try`, 'Every job you apply to'],
  ['Email alert when a new 70+ match is posted', '–', '✓']];

async function loadPlans() {
  if (!state.plans) {
    [state.plans] = await Promise.all([api('/api/plans').catch(() => ({ plans: [], mode: 'disabled', limits: {} })), loadCoupon()]);
  }
  return state.plans;
}

/* Coupon codes: from a shared link (?code=CU50) or typed on the pricing page; remembered on this device. */
const CODE_IN_URL = new URLSearchParams(location.search).get('code');
if (CODE_IN_URL) store.set('oo.code', CODE_IN_URL.toUpperCase().slice(0, 24));
async function loadCoupon(code = store.get('oo.code', '')) {
  state.coupon = null;
  if (!code) return null;
  const c = await api('/api/coupon?code=' + encodeURIComponent(code)).catch(() => null);
  if (c?.ok) state.coupon = c; else store.set('oo.code', '');
  return c;
}
const couponFor = id => state.coupon && (!state.coupon.plans.length || state.coupon.plans.includes(id)) ? state.coupon : null;
const priceOf = p => { const c = couponFor(p.id); return c ? Math.round(p.amount * (100 - c.pct) / 100 / 100) * 100 : p.amount; };
const priceHTML = p => priceOf(p) === p.amount ? inr(p.amount) : `${inr(priceOf(p))} <s class="was">${inr(p.amount)}</s>`;

function pricingHTML() {
  const P = Object.fromEntries(state.plans.plans.map(p => [p.id, p]));
  return `<div class="pricing">
    ${planCard({ name: 'Free', amount: 0 }, FREE_FEATURES(state.plans.limits), ['Instant job alerts', 'Unlimited tailoring'])}
    ${P.pro_week ? planCard(P.pro_week, ['Everything in Free', ...PLAN_FEATURES(state.plans.limits)], [], '', 'For a quick push before a deadline') : ''}
    ${P.pro_season ? planCard(P.pro_season, ['Everything in Sprint', 'Covers a whole placement season', 'Best value per day'], [], 'Most popular') : ''}
    ${P.pro_year ? planCard(P.pro_year, ['Everything in Sprint', 'Stay ready all year', 'For switching jobs, too']) : ''}
  </div>${resumeFixHTML()}`;
}

function resumeFixHTML() {
  const p = state.plans.plans.find(x => x.id === 'resume_fix');
  if (!p) return '';
  return `<div class="fix-band reveal">
    <div><span class="fix-tag">Done for you</span><h3>Resume Fix · ${inr(p.amount)}</h3>
      <p>Tell us the role you want. Within 48 hours you get, by email:</p>
      <ul><li>Your resume rewritten for that role, ATS-ready</li><li>A shortlist of open jobs that fit it</li>
        <li>Referral messages for the best ones</li><li>30 days of Pro, included</li></ul>
      <p class="hint">Every rewrite is checked by hand before it’s sent, so slots are limited.</p></div>
    <div class="fix-cta">${state.plans.resume_fix_open === false
      ? '<button class="btn lg" disabled>Fully booked, back in a day or two</button>'
      : `<button class="btn primary lg" data-plan="resume_fix">Fix my resume · ${inr(priceOf(p))}</button>`}
      ${couponFor('resume_fix') ? `<span class="code-tag">${esc(state.coupon.code)} · ${state.coupon.pct}% off</span>` : ''}
      <span class="hint">One-time payment. 7-day refund if you’re not happy.</span></div>
  </div>`;
}
const planPrice = (id, fallback) => { const p = state.plans?.plans.find(x => x.id === id); return p ? inr(priceOf(p)) : fallback; };
const hasFixOrder = () => (state.me?.orders || []).some(o => o.service && o.status !== 'rejected');

/* The landing page
   The argument, one section each:
   1. Fresher jobs that fit you, from real career pages (hero + live picker over today's index).
   2. We read the experience line in every description, so you skip the 3-year jobs (a real quote, real counts).
   3. Your resume, typeset in LaTeX, free (a real typeset page).
   4. The rest of the toolkit (plain list).
   5. What it costs, 6. questions, 7. close. */
const LP_ROLES = ['sde', 'frontend', 'backend', 'data_an', 'devops', 'qa'];
const LP_RESUME = {  // sample content for the LaTeX showcase; marked as a sample on the page
  basics: { name: 'Priya Nair', email: 'priya.nair@gmail.com', phone: '+91 98450 12345', location: 'Kochi', links: 'github.com/priyanair · linkedin.com/in/priyanair' },
  summary: 'Final-year IT student who builds web apps end to end. Shipped a hostel-booking app used by 600 students and interned on a payments team.',
  education: [{ school: 'Model Engineering College, Kochi', degree: 'B.Tech in Information Technology', start: '2022', end: '2026', score: 'CGPA 8.6' }],
  experience: [{ role: 'Software Engineering Intern', company: 'Fintech startup', start: 'May 2025', end: 'Jul 2025', location: 'Bengaluru',
    bullets: 'Built a refunds dashboard in React that cut support lookups from 4 minutes to 40 seconds\nWrote 90 integration tests for the payouts API, catching 3 bugs before release' }],
  projects: [{ name: 'HostelHub', stack: 'Next.js, FastAPI, PostgreSQL', link: 'github.com/priyanair/hostelhub',
    bullets: 'Room booking for 600 students across 4 hostels, with waitlists and UPI payment links\nCut the warden’s weekly allocation work from 6 hours to 30 minutes' }],
  skills: [{ group: 'Languages', items: 'Python, JavaScript, TypeScript, SQL, Java' }, { group: 'Frameworks', items: 'React, Next.js, FastAPI, Node.js' },
    { group: 'Tools', items: 'PostgreSQL, Docker, Git, AWS, Linux' }],
};
const LEVEL_WORDS = { intern: 'Internship', fresher: 'Says freshers OK', entry: 'Entry-level title', unstated: 'No experience asked', junior: 'Junior title' };

async function renderLanding() {
  Scene.setMode('landing');
  await loadPlans();
  view.innerHTML = `
  <section class="lp-hero"><div class="wrap lp-hero-grid">
    <div class="lp-copy">
      <h1>Fresher jobs that fit your resume</h1>
      <p class="lp-lead">Every day OfferOrbit reads the openings on <span id="pCos">90+</span> company career pages, checks the experience each one really asks for, and ranks the ones that fit you.</p>
      <div class="lp-ctas"><button class="btn primary lg" data-auth="signup">Match my resume, free</button><a class="btn lg ghost" href="#/companies">Browse companies</a></div>
      <p class="lp-note"><b id="pJobs">Hundreds of</b> live jobs today · <b id="pFresh">many</b> don’t ask for experience · free, no card</p>
    </div>
    <div class="lp-live" data-ui>
      <div class="lp-live-head"><h2 class="lp-live-title">Open right now</h2><span class="lp-live-src">from today’s index</span></div>
      <div class="lp-roles" role="radiogroup" aria-label="Pick a role">${LP_ROLES.map((r, i) =>
        `<button type="button" role="radio" aria-checked="${i === 0}" data-lp-role="${r}">${esc(roleShort(r))}</button>`).join('')}</div>
      <div id="lpLive" aria-live="polite"><p class="lp-live-count">Loading today’s openings…</p></div>
    </div>
  </div></section>

  <section class="lp-band" id="logosBand" hidden><div class="wrap"><p id="logos"></p></div></section>

  <section class="lp-sec" id="how"><div class="wrap lp-split">
    <div class="lp-text reveal">
      <h2>We read the experience line</h2>
      <p>Plenty of “fresher” listings ask for two or three years somewhere in the description. OfferOrbit finds that sentence in every posting, quotes it, and hides the jobs that ask for more than you have, so you don’t apply blind.</p>
      <p class="lp-figure" id="lpExpStat"></p>
    </div>
    <figure class="lp-frag reveal" id="lpQuote" data-ui aria-label="How a job looks in your matches"></figure>
  </div></section>

  <section class="lp-sec lp-tex-sec" id="latex"><div class="wrap lp-split lp-split-rev">
    <figure class="lp-texpage reveal" aria-label="A sample resume typeset by the builder">
      <div class="lp-texclip"><div class="lp-texscale">${TeX.page(TeX.fromResume(LP_RESUME))}</div></div>
      <figcaption>A sample resume, made in the builder. Every line is real, selectable text.</figcaption>
    </figure>
    <div class="lp-text reveal">
      <h2>Your resume, typeset in LaTeX</h2>
      <p>The one-page format recruiters at product companies know, without installing anything. Fill in a form, or write LaTeX if you know it, and watch it typeset as you type.</p>
      <ul class="lp-facts">
        <li><b>PDF that ATS software can read.</b> Real text, not an image.</li>
        <li><b>Your .tex file, or open it in Overleaf</b> with one click.</li>
        <li><b>Free.</b> No watermark, no trial.</li>
      </ul>
      <a class="btn lg" href="#/builder" data-lp-builder>Open the builder</a>
    </div>
  </div></section>

  <section class="lp-sec"><div class="wrap">
    <h2 class="lp-h2 reveal">Everything else you get</h2>
    <dl class="lp-kit reveal">${FEATURES.map(([t, d, tag]) => `<div><dt>${esc(t)}${tag ? ' <span class="lp-pro">Pro</span>' : ''}</dt><dd>${esc(d)}</dd></div>`).join('')}</dl>
  </div></section>

  <section class="lp-sec" id="pricing"><div class="wrap">
    <div class="lp-head reveal"><h2>Free to start. ₹99 when you’re applying hard.</h2>
      <p>One-time UPI payment. Pro runs for the days you buy and stops by itself.</p></div>
    ${pricingHTML()}
  </div></section>

  <section class="lp-sec" id="faq"><div class="wrap lp-faq-grid">
    <h2 class="lp-h2 reveal">Questions</h2>
    <div class="faq reveal">${FAQ.map(([q, a]) => `<wa-details summary="${esc(q)}"><p>${state.plans.mode === 'upi' && q.startsWith('Which payment') ? UPI_FAQ : a}</p></wa-details>`).join('')}</div>
  </div></section>

  <section class="lp-close"><div class="wrap">
    <h2>Your next offer is already posted</h2>
    <p>Upload your resume and see which of today’s openings fit, in under a minute.</p>
    <button class="btn primary lg" data-auth="signup">Match my resume, free</button>
  </div></section>`;

  $$('[data-plan]').forEach(b => b.onclick = () => state.me ? checkout(b.dataset.plan) : openAuth('signup'));
  $('[data-lp-builder]').onclick = e => { if (!state.me) { e.preventDefault(); openAuth('signup'); } };
  reveals();
  const clip = $('.lp-texclip'), texScale = $('.lp-texscale');  // the A4 page, scaled to its column
  const fitTex = () => { if (clip.isConnected) texScale.style.transform = `scale(${clip.clientWidth / 794})`; };
  new ResizeObserver(fitTex).observe(clip); fitTex();

  // the live picker: one role at a time, from today's pool
  const cache = {};
  const pick = async r => {
    $$('[data-lp-role]').forEach(b => b.setAttribute('aria-checked', b.dataset.lpRole === r));
    const box = $('#lpLive');
    if (!box) return;
    const d = cache[r] ||= await api(`/api/roles/${r}/jobs`).catch(() => null);
    if (!d || !$('#lpLive')) return;
    box.innerHTML = `<p class="lp-live-count"><b>${fmtN(d.jobs)}</b> ${esc(d.label)} openings · <b>${fmtN(d.open)}</b> don’t ask for experience</p>
      ${d.sample.length ? `<ul class="lp-jobs">${d.sample.map(j => `<li>
        <div class="lp-job-top"><b>${esc(j.title)}</b><span>${esc(j.company)} · ${esc(j.city)}</span></div>
        <div class="lp-job-exp ${j.level === 'intern' || j.level === 'fresher' ? 'ok' : ''}">${esc(LEVEL_WORDS[j.level] || '')}</div>
        ${j.quote ? `<q>${esc(j.quote.length > 120 ? j.quote.slice(0, 118).replace(/\s+\S*$/, '') + '…' : j.quote)}</q>` : ''}</li>`).join('')}</ul>`
        : '<p class="lp-empty">No openings without an experience bar in this role today. New jobs arrive every morning.</p>'}
      <button type="button" class="linkish lp-more" data-auth="signup">See which of these fit your resume</button>`;
    if (!$('#lpQuote').innerHTML) quoteFrag(d);
  };
  $('.lp-roles').onclick = e => { const b = e.target.closest('[data-lp-role]'); if (b) pick(b.dataset.lpRole); };
  $('.lp-roles').onkeydown = e => {  // radio group: arrows move the choice
    const bs = $$('[data-lp-role]'), i = bs.findIndex(b => b.getAttribute('aria-checked') === 'true');
    const n = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!n) return;
    e.preventDefault(); const b = bs[(i + n + bs.length) % bs.length]; b.focus(); pick(b.dataset.lpRole);
  };
  pick(LP_ROLES[0]);

  // section 2: a real quoted requirement, as it appears in someone's matches
  function quoteFrag(d) {
    const j = d.sample.find(x => x.quote && /\d|fresh|graduate/i.test(x.quote));
    if (!j) { $('#lpQuote').remove(); return; }
    $('#lpQuote').innerHTML = `<div class="lp-frag-job"><span class="logo" style="--h:${hue(j.company)}" aria-hidden="true">${esc(initials(j.company))}</span>
        <div><b>${esc(j.title)}</b><span>${esc(j.company)} · ${esc(j.city)}</span></div></div>
      <div class="exp-box ok"><h3>Experience required</h3><div class="exp-line"><b>${esc(LEVEL_WORDS[j.level] || 'Experience not stated')}</b> · fits you</div>
        <blockquote>“${esc(j.quote)}”<cite>From ${esc(j.company)}’s job description</cite></blockquote></div>`;
  }

  const stats = await api('/api/stats').catch(() => null);
  if (stats && $('#pJobs')) {
    $('#pJobs').textContent = fmtN(stats.jobs); $('#pCos').textContent = fmtN(stats.companies);
    const free = stats.fresher + (stats.no_experience_stated || 0);
    $('#pFresh').textContent = fmtN(free);
    $('#lpExpStat').innerHTML = `<b>${fmtN(stats.jobs - free)}</b> of today’s ${fmtN(stats.jobs)} openings ask for a year or more. You see which ones before you apply.`;
    if (stats.top_companies?.length) {
      const top = stats.top_companies.slice(0, 14);
      $('#logos').innerHTML = `Openings come straight from the career pages of ${top.map(c => `<b>${esc(c)}</b>`).join(', ')} and ${fmtN(Math.max(0, stats.companies - top.length))} more companies.`;
      $('#logosBand').hidden = false;
    }
  }
}
const roleShort = r => ({ sde: 'Software engineer', frontend: 'Frontend', backend: 'Backend', data_an: 'Data analyst', devops: 'DevOps & cloud', qa: 'QA & testing' })[r] || r;

function planCard(p, yes, no = [], tag = '', sub = '') {
  const free = !p.amount, amt = free ? 0 : priceOf(p), c = !free && couponFor(p.id);
  const perDay = free ? '' : `₹${(amt / 100 / p.days).toFixed(amt / 100 / p.days < 10 ? 1 : 0)}/day`;
  const label = free ? 'Start free' : `Get ${p.days === 7 ? '7 days' : p.days === 90 ? '90 days' : '1 year'}`;
  return `<div class="plan reveal ${tag ? 'hot' : ''}" data-spot>
    ${tag ? `<span class="tag">${tag}</span>` : ''}
    <h3>${esc(free ? 'Free' : p.name)}</h3>
    <div class="price">${free ? '₹0' : priceHTML(p)}<small>${free ? 'forever' : p.days === 7 ? '/ 7 days' : p.days === 90 ? '/ 90 days' : '/ year'}</small></div>
    <div class="per">${free ? 'No card needed' : c ? `<span class="code-tag">${esc(c.code)} · ${c.pct}% off</span>` : perDay + ' · one-time'}</div>
    ${free ? '' : `<div class="valid">Pro until <b>${fmtDate(proBase() + p.days * 86400)}</b>${state.me?.pro ? ', added on to your current Pro' : ''}</div>`}
    ${sub ? `<p class="plan-sub">${esc(sub)}</p>` : ''}
    <ul>${yes.map(x => `<li>${esc(x)}</li>`).join('')}${no.map(x => `<li class="no">${esc(x)}</li>`).join('')}</ul>
    ${free ? (state.me ? `<a class="btn" href="#/matches">Your matches</a>` : `<button class="btn" data-auth="signup">Start free</button>`)
           : `<button class="btn ${tag ? 'primary' : ''}" data-plan="${p.id}">${label}</button>`}
  </div>`;
}

function footerHTML() {
  return `<footer><div class="wrap"><div><a class="brand" href="#/" style="margin-bottom:8px"><span class="orb"></span>OfferOrbit</a>
    <div>© ${new Date().getFullYear()} OfferOrbit. Jobs link to their original postings.</div></div>
    <div><a href="/jobs">Browse jobs</a><a href="#/drives">Drives</a><a href="/legal#terms">Terms</a><a href="/legal#privacy">Privacy</a><a href="/legal#refunds">Refunds</a><a href="/legal#shipping">Delivery</a><a href="/legal#contact">Contact</a></div></div></footer>`;
}

/* ------------------------------------------------------------------ matches */
const tierColor = s => s >= 70 ? 'var(--hi)' : s >= 50 ? 'var(--mid)' : 'var(--lo)';
const ago = d => { if (!d) return ''; const n = Math.round((Date.now() - new Date(d)) / 864e5); return n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${n}d ago`; };
const hue = s => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const initials = s => (String(s).replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('') || '?').toUpperCase();
const logoHTML = (co, lg) => `<span class="logo ${lg ? 'lg' : ''}" style="--h:${hue(co)}" aria-hidden="true">${esc(initials(co))}</span>`;
const LEVEL = { intern: ['Internship', 'lv-intern'], fresher: ['Open to freshers', 'lv-fresh'], entry: ['Entry-level title', 'lv-junior'],
                unstated: ['', ''], junior: ['1–3 yrs', 'lv-junior'], experienced: ['3+ yrs', 'lv-exp'] };
// What the posting itself says about experience. Never guessed: no statement reads "Experience not stated".
const expLabel = j => j.min_years == null ? (j.level === 'experienced' ? 'Senior title · years not stated' : 'Experience not stated') : j.min_years === 0 ? '0 yrs · freshers OK' : `${j.min_years}+ yrs required`;
const expTag = j => `<span class="tagx exp ${j.min_years == null ? '' : j.exp_ok === false ? 'bad' : 'ok'}" title="From the job description">${esc(expLabel(j))}</span>`;
const STATUSES = [['saved', 'Saved'], ['applied', 'Applied'], ['interview', 'Interview'], ['offer', 'Offer'], ['rejected', 'Rejected']];
const statusLabel = s => (STATUSES.find(x => x[0] === s) || ['', ''])[1];
const cityOf = loc => { const m = /(bengaluru|bangalore|hyderabad|pune|chennai|mumbai|gurugram|gurgaon|noida|delhi|kolkata|ahmedabad|kochi|coimbatore|jaipur|indore|chandigarh|mohali)/i.exec(loc || ''); return m ? ({ bangalore: 'Bengaluru', gurgaon: 'Gurugram' }[m[1].toLowerCase()] || m[1][0].toUpperCase() + m[1].slice(1).toLowerCase()) : ''; };
const isRemote = loc => /remote/i.test(loc || '');
const batchBadge = j => !j.batches?.length ? '' : j.eligible === true ? `<span class="tagx ok">✓ Your batch</span>`
  : j.eligible === false ? `<span class="tagx bad">${esc(j.batches.join('/'))} batch only</span>` : `<span class="tagx">${esc(j.batches.join('/'))} batch</span>`;

async function setStatus(job, status) {
  await api('/api/tracker', { method: 'PUT', json: { job_key: job.key, status } });
  job.status = status;
  toast(status ? `Moved to ${statusLabel(status).replace(' 🎉', '')}` : 'Removed from tracker');
}

// One-time move of saved/applied jobs from the old browser-only lists into the account tracker.
async function migrateLocalTracker() {
  const old = [...store.get('ho.saved', []).map(k => [k, 'saved']), ...store.get('ho.applied', []).map(k => [k, 'applied'])];
  if (!old.length) return;
  await Promise.all(old.map(([k, s]) => api('/api/tracker', { method: 'PUT', json: { job_key: k, status: s } }).catch(() => {})));
  store.set('ho.saved', []); store.set('ho.applied', []);
}

/* ------------------------------------------------------------------ onboarding: the roles someone wants */
async function loadRoles() { if (!state.roles?.length) state.roles = (await api('/api/roles').catch(() => ({ roles: [] }))).roles; return state.roles; }
const EXP_CHOICES = [[0, 'Student or fresher (0 years)'], [0.5, 'Under 1 year'], [1.5, '1–2 years'], [2.5, '2–3 years'], [4, '3+ years']];
const MAX_ROLES = 5;

function rolesGridHTML(all, picked) {
  return `<div class="role-grid" role="group" aria-label="Roles">${all.map(r => `<button type="button" class="role-card" data-role="${r.id}" aria-pressed="${picked.includes(r.id)}">
      <b>${esc(r.label)}</b>
      <small>${r.jobs ? `${r.jobs} live ${r.jobs === 1 ? 'job' : 'jobs'}${r.fresher ? ` · ${r.fresher} say freshers OK` : ''}` : 'Few openings right now'}</small></button>`).join('')}</div>`;
}
function wireRoleGrid(root, picked, onChange = () => {}) {
  $('.role-grid', root).onclick = e => {
    const b = e.target.closest('[data-role]'); if (!b) return;
    const id = b.dataset.role, on = picked.includes(id);
    if (!on && picked.length >= MAX_ROLES) return toast(`Pick up to ${MAX_ROLES} roles`);
    if (on) picked.splice(picked.indexOf(id), 1); else picked.push(id);
    b.setAttribute('aria-pressed', !on); onChange();
  };
}

async function renderOnboarding() {
  Scene.setMode('app');
  view.innerHTML = `<div class="app wrap page-in"><div class="spinner"></div></div>`;
  const all = await loadRoles(), me = state.me, picked = [], yr = new Date().getFullYear();
  const years = Array.from({ length: 9 }, (_, i) => yr - 3 + i);
  const yoe = EXP_CHOICES.reduce((a, c) => Math.abs(c[0] - (me.yoe || 0)) < Math.abs(a[0] - (me.yoe || 0)) ? c : a)[0];
  view.innerHTML = `<div class="app wrap page-in onboard">
    <h1>Which roles do you <span class="grad-text">want?</span></h1>
    <p class="sub">We’ll show these jobs first and score them on fit. The counts are live openings in India right now.${me.resume ? '' : ' Next, you’ll add your resume.'}</p>
    <form id="obForm">
      ${rolesGridHTML(all, picked)}
      <div class="two ob-more">
        <div class="field"><label for="obYoe">Your work experience</label><select class="input" id="obYoe" name="yoe">${EXP_CHOICES.map(([v, l]) => `<option value="${v}" ${v === yoe ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <span class="hint">Internships don’t count. Jobs asking for more are hidden by default.</span></div>
        <div class="field"><label for="obGrad">Graduation year (batch)</label><select class="input" id="obGrad" name="grad"><option value="">Skip for now</option>${years.map(y => `<option ${me.grad_year === y ? 'selected' : ''}>${y}</option>`).join('')}</select>
          <span class="hint">Some fresher roles are only open to certain batches.</span></div>
      </div>
      <div class="ob-actions"><button class="btn primary lg" type="submit" id="obGo">Show my jobs</button>
        <button type="button" class="linkish" id="obSkip">Skip: show every role</button></div>
      <p class="err" id="obErr" role="alert"></p>
    </form></div>`;
  const label = () => { const n = picked.length; $('#obErr').textContent = '';
    $('#obGo').textContent = n === 1 ? `Show ${all.find(r => r.id === picked[0])?.label} jobs` : n ? `Show jobs in my ${n} roles` : 'Show my jobs'; };
  wireRoleGrid(view, picked, label);
  const save = async roles => {
    const f = new FormData($('#obForm'));
    try {
      await api('/api/roles', { method: 'PUT', json: { roles, yoe: +f.get('yoe') || 0, grad_year: f.get('grad') ? +f.get('grad') : null } });
      await loadMe(); state.matches = null; renderMatches();
    } catch (e) { toast(e.message); }
  };
  $('#obForm').onsubmit = e => {
    e.preventDefault();
    if (picked.length) return save(picked);
    $('#obErr').textContent = 'Pick at least one role above, or skip to see every role.';
    $('.role-card')?.focus();
  };
  $('#obSkip').onclick = () => save([]);
}

/* Change the picks later, from the matches page or settings. */
async function openRoles(after = () => {}) {
  const all = await loadRoles(), picked = [...(state.me.prefs?.roles || [])];
  openModal(`<h2>Roles you want</h2><p class="m">Jobs in these roles come first and score higher. Pick up to ${MAX_ROLES}, or none to see every role.</p>
    ${rolesGridHTML(all, picked)}<div class="ob-actions"><button class="btn primary" id="rolesSave">Save</button></div>`, false, true);
  wireRoleGrid($('#modalCard'), picked);
  $('#rolesSave').onclick = async () => {
    try { await api('/api/roles', { method: 'PUT', json: { roles: picked } }); await loadMe(); closeModal(); toast(picked.length ? 'Roles saved' : 'Showing every role'); after(); }
    catch (e) { toast(e.message); }
  };
}

async function renderMatches() {
  Scene.setMode('app');
  if (state.me && !('roles' in (state.me.prefs || {}))) return renderOnboarding();  // new here: ask what they want first
  view.innerHTML = `<div class="app wrap page-in"><div class="spinner"></div></div>`;
  let d;
  try { await migrateLocalTracker(); [d] = await Promise.all([api('/api/matches'), loadPlans()]); state.matches = d; } catch (e) { return authFail(e); }
  const me = state.me;
  if (d.need_resume) return renderUpload(d);

  const { level: _old, ...savedF } = store.get('oo.filters', {});
  const F = { fits: true, mine: true, freshers: false, remote: false, batch: false, fresh: false, city: '', sort: 'score', ...savedF };
  const mine = () => F.mine && d.roles.length;
  const cities = [...new Set(d.jobs.map(j => cityOf(j.location)).filter(Boolean))].sort();
  const fresh = d.jobs.filter(j => j.new).length;
  const daysLeft = me.pro_until ? Math.ceil((me.pro_until * 1000 - Date.now()) / 864e5) : null;
  const fixReady = (me.orders || []).some(o => o.has_kit);
  const nudges = [
    fixReady && !store.get('oo.fixSeen', false) && `<div class="nudge pro"><div><b>Your Resume Fix is ready.</b> Your rewritten resume, a job shortlist and referral messages are waiting.</div><a class="btn sm primary" href="#/fix">Open it</a></div>`,
    me.pro && daysLeft <= 3 && `<div class="nudge pro"><div><b>Pro ends ${daysLeft <= 1 ? 'tomorrow' : `in ${daysLeft} days`}.</b> Extending adds to the days you have left, so nothing is lost.</div><button class="btn sm primary" data-buy="pro_season">Extend 90 days · ${planPrice('pro_season', '₹299')}</button></div>`,
    !me.pro && me.pro_until > 0 && `<div class="nudge pro"><div><b>Your Pro has ended.</b> Alerts are paused and tailoring is back to the free limit.</div><button class="btn sm primary" data-buy="pro_week">Get 7 days · ${planPrice('pro_week', '₹99')}</button></div>`,
    !me.grad_year &&`<div class="nudge"><div><b>Add your graduation year</b> to see which jobs are open to your batch.</div><a class="btn sm" href="#/settings">Add it</a></div>`,
    me.features?.email && !me.verified && `<div class="nudge"><div><b>Confirm your email</b> to get job alerts and password resets.</div><button class="btn sm" id="resendVerify">Resend link</button></div>`,
    !me.pro && d.strong < 10 && !hasFixOrder() && state.plans.resume_fix_open !== false && state.plans.mode !== 'disabled'
      && `<div class="nudge pro"><div><b>${d.strong ? `Only ${d.strong} strong ${d.strong === 1 ? 'fit' : 'fits'} so far?` : 'No strong fits (70+) yet?'}</b> Resume Fix rewrites your resume for the role you want and emails it within 48 hours. ${planPrice('resume_fix', '₹199')}, with 30 days of Pro.</div><button class="btn sm primary" data-buy="resume_fix">Fix my resume</button></div>`,
    !me.pro && !me.pro_until && `<div class="nudge pro"><div><b>Apply first, not fiftieth.</b> Pro emails you new 70+ matches and tailors your resume for each job. From ${planPrice('pro_week', '₹99')} for 7 days.</div><button class="btn sm primary" data-buy="pro_week">Get 7 days</button></div>`,
  ].filter(Boolean);

  view.innerHTML = `<div class="app wrap page-in">
    <div class="app-head">
      <div><h1>${d.roles.length ? d.role_fits : d.total} ${d.roles.length === 1 ? esc(d.roles[0].label) + ' ' : ''}${(d.roles.length ? d.role_fits : d.total) === 1 ? 'job fits' : 'jobs fit'} you</h1>
      <div class="sub">Scored against ${me.resume?.skills.length || 0} skills from <b>${esc(me.resume?.filename || 'your resume')}</b> · index updated ${ago(new Date(d.last_refresh * 1000).toISOString())}</div>
      <div class="role-line">${d.roles.length ? `Your roles: ${d.roles.map(r => `<span class="role-chip">${esc(r.label)}</span>`).join('')} <button class="linkish" id="editRoles">Change</button>`
        : `<button class="linkish" id="editRoles">Pick the roles you want</button> to see those jobs first`}</div></div>
      <div class="right"><label class="btn sm" style="cursor:pointer" title="PDF, DOCX or TXT">↑ Replace resume<input type="file" accept=".pdf,.docx,.txt" hidden id="reup"></label>
      <a class="btn sm" href="#/builder">Edit in builder</a></div>
    </div>
    <div class="kpis">
      ${[[d.roles.length ? d.role_fits : d.total, `${d.roles.length ? 'in your roles, ' : ''}fit your ${me.yoe ? me.yoe + ' yrs' : 'fresher'} experience`], [d.strong, 'strong fits (70+)'], [fresh, 'new since last visit'], [d.pool_size, `live jobs from ${d.companies} companies`]]
        .map(([v, l]) => `<div class="kpi"><b data-n="${v}">0</b><span>${l}</span></div>`).join('')}
    </div>
    ${nudges.slice(0, 1).join('')}
    ${d.gaps.length ? `<div class="gaps-row">Skills your matches ask for that aren’t on your resume:
      <div class="gap">${d.gaps.slice(0, 10).map(([s, n]) => `<button data-s="${esc(s)}" title="Show jobs asking for ${esc(s)}">${esc(s)}<i>${n}</i></button>`).join('')}</div></div>` : ''}
    <div class="jobs-layout">
      <section class="jobs-list" aria-label="Job matches">
        <div class="jl-bar">
          <input type="search" class="input" id="q" placeholder="Search title, company, skill" aria-label="Search">
          <select id="sort" class="input" aria-label="Sort"><option value="score">Best match</option><option value="posted">Newest</option><option value="company">Company A–Z</option></select>
          <div class="fchips" id="fchips">
            ${d.roles.length ? `<button data-f="mine" aria-pressed="${F.mine}" title="Only jobs in the roles you picked">My roles</button>` : ''}
            <button data-f="fits" aria-pressed="${F.fits}" title="Hide jobs whose description asks for more experience than you have">Fits my experience</button>
            <button data-f="freshers" aria-pressed="${F.freshers}" title="Only postings that say 0 years, fresher, new grad, internship or a graduation batch">Says freshers OK</button>
            <button data-f="batch" aria-pressed="${F.batch}" ${me.grad_year ? '' : 'title="Add your graduation year in Settings first"'}>My batch</button>
            <button data-f="remote" aria-pressed="${F.remote}">Remote</button>
            <button data-f="fresh" aria-pressed="${F.fresh}">New</button>
            <select id="city" class="input chip-select" aria-label="City"><option value="">Any city</option>${cities.map(c => `<option ${F.city === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
          </div>
        </div>
        <div class="jl-count" id="count"></div>
        <div id="rows" role="listbox" aria-label="Jobs"></div>
      </section>
      <aside class="job-detail" id="detail" aria-live="polite"></aside>
    </div>
  </div>`;
  $('#sort').value = F.sort;
  $$('.kpi b').forEach(b => countUp(b, +b.dataset.n, 900));
  $('#reup').onchange = e => uploadResume(e.target.files[0]);
  $('#editRoles').onclick = () => openRoles(() => renderMatches());
  $$('[data-buy]', view).forEach(b => b.onclick = () => checkout(b.dataset.buy));
  $('#resendVerify')?.addEventListener('click', async e => { e.target.disabled = true; try { await api('/api/verify/send', { method: 'POST' }); toast('Sent. Check your inbox.'); } catch (err) { toast(err.message); } });

  let list = [], sel = null, tab = 'about';
  const jdc = {};
  const ats = {}, tailor = {};
  const save = () => store.set('oo.filters', F);
  $('#fchips').addEventListener('click', e => {
    const b = e.target.closest('button[data-f]'); if (!b) return;
    const k = b.dataset.f;
    if (k === 'batch' && !me.grad_year) { toast('Add your graduation year in Settings first'); return; }
    F[k] = !F[k];
    b.setAttribute('aria-pressed', F[k]); save(); draw();
  });
  $('#city').onchange = e => { F.city = e.target.value; save(); draw(); };
  $('#sort').onchange = e => { F.sort = e.target.value; save(); draw(); };
  $('#q').addEventListener('input', draw);
  $('.gap')?.addEventListener('click', e => { const b = e.target.closest('button'); if (b) { $('#q').value = b.dataset.s; draw(); } });

  function draw() {
    const q = $('#q').value.trim().toLowerCase();
    list = d.jobs.filter(j =>
      (!F.fits || j.exp_ok) && (!mine() || j.role_match) && (!F.freshers || j.level === 'intern' || j.level === 'fresher') &&
      (!F.remote || isRemote(j.location)) && (!F.batch || j.eligible !== false) && (!F.fresh || j.new) &&
      (!F.city || cityOf(j.location) === F.city) &&
      (!q || [j.title, j.company, j.location, ...(j.matched || []), ...(j.missing || [])].join(' ').toLowerCase().includes(q)))
      .sort(F.sort === 'posted' ? (a, b) => (b.posted || '').localeCompare(a.posted || '') : F.sort === 'company' ? (a, b) => a.company.localeCompare(b.company) : (a, b) => b.score - a.score);
    // Locked (free plan) rows always sit after the ones they can open, behind one unlock bar.
    list.sort((a, b) => !!a.locked - !!b.locked);
    const hidden = d.jobs.length - list.length, overExp = F.fits ? d.jobs.filter(j => !j.exp_ok).length : 0;
    $('#count').innerHTML = `${list.length} ${list.length === 1 ? 'job' : 'jobs'}${hidden && !q ? ` · ${hidden} hidden by filters` : ''}`
      + (overExp ? ` · <button class="linkish" id="showOver">${overExp} ask for more experience than you have</button>` : '');
    const firstLocked = list.findIndex(j => j.locked), nLocked = list.filter(j => j.locked).length;
    const bar = `<div class="unlock-bar"><div><b>${nLocked} more ${nLocked === 1 ? 'match' : 'matches'} with Pro.</b> Free shows full details for your top ${d.free_limit}.</div>
      <button class="btn sm primary" data-buyrow="pro_week">Unlock all · ${planPrice('pro_week', '₹99')}</button></div>`;
    const rows = list.slice(0, 250).map(rowHTML);
    if (firstLocked >= 0 && firstLocked < rows.length) rows.splice(firstLocked, 0, bar);
    $('#rows').innerHTML = list.length ? rows.join('')
      : `<div class="jd-empty">${mine() && !q ? `No open ${d.roles.length === 1 ? esc(d.roles[0].label) : 'jobs in your roles'} fit these filters right now. New jobs arrive every day.` : 'No jobs match these filters.'}<br>
        <button class="btn sm" id="clearF" style="margin-top:12px">${mine() ? 'Show other roles too' : 'Clear filters'}</button></div>`;
    $('#clearF')?.addEventListener('click', () => { Object.assign(F, { mine: false, freshers: false, remote: false, batch: false, fresh: false, city: '' }); save(); renderMatches(); });
    $('#showOver')?.addEventListener('click', () => { F.fits = false; save(); $('[data-f=fits]').setAttribute('aria-pressed', false); draw(); });
    if (!list.some(j => j.key === sel)) sel = list[0]?.key ?? null;
    select(sel, false);
  }

  function select(key, open = true) {
    if (key !== sel) tab = 'about';
    sel = key;
    $$('.jrow').forEach(r => { const on = r.dataset.k === key; r.classList.toggle('on', on); r.setAttribute('aria-selected', on); });
    const j = d.jobs.find(x => x.key === key);
    $('#detail').innerHTML = !j ? '<div class="jd-empty">Pick a job to see why it matches.</div>'
      : j.locked ? lockedHTML(j, d) : detailHTML(j, tab, ats[key], tailor[key], jdc[key]);
    if (j?.locked) { if (open && innerWidth <= 900) $('#detail').classList.add('open'); return; }
    if (j && tab === 'fit') requestAnimationFrame(() => { const v = $('#detail .big-ring .val'); if (v) v.style.strokeDashoffset = v.dataset.off; $$('#detail .fill').forEach(f => f.style.width = f.dataset.w); });
    if (open && innerWidth <= 900 && j) $('#detail').classList.add('open');
    if (j && tab === 'about' && !jdc[key]) {
      jdc[key] = { loading: true };
      api('/api/jobs/detail?key=' + encodeURIComponent(key)).then(r => jdc[key] = r, e => jdc[key] = { error: e.message })
        .then(() => { if (sel === key && tab === 'about') select(key, false); });
    }
  }

  async function runTool(kind) {
    const j = d.jobs.find(x => x.key === sel); if (!j) return;
    const cache = kind === 'ats' ? ats : tailor, key = sel;
    cache[key] = { loading: true }; select(key, false);
    try {
      cache[key] = await api(kind === 'ats' ? '/api/jobs/ats' : '/api/jobs/tailor', { method: 'POST', json: { job_key: key } });
      loadMe();
    } catch (e) { cache[key] = { error: e.message, upgrade: e.status === 402 }; }
    if (sel === key) select(key, false);
  }

  $('#rows').addEventListener('click', e => {
    const b = e.target.closest('[data-buyrow]'); if (b) return checkout(b.dataset.buyrow);
    const r = e.target.closest('.jrow'); if (r) select(r.dataset.k);
  });
  $('#detail').addEventListener('click', async e => {
    const t = e.target.closest('[data-act]'); if (!t) return;
    const act = t.dataset.act;
    if (act === 'close') return $('#detail').classList.remove('open');
    if (act === 'tab') { tab = t.dataset.tab; return select(sel, false); }
    if (act === 'ats' || act === 'tailor') return runTool(act);
    if (act === 'buy') return checkout(t.dataset.plan);
    if (act === 'copy') { navigator.clipboard?.writeText($(t.dataset.src).innerText).then(() => toast('Copied'), () => toast('Copy failed, select the text instead')); }
    if (act === 'applied') {
      const j = d.jobs.find(x => x.key === sel);
      try { await setStatus(j, 'applied'); $(`.jrow[data-k="${CSS.escape(sel)}"]`)?.replaceWith(htmlEl(rowHTML(j, 0))); select(sel, false); } catch (err) { toast(err.message); }
    }
  });
  $('#detail').addEventListener('change', async e => {
    if (e.target.dataset.act !== 'status') return;
    const j = d.jobs.find(x => x.key === sel);
    try { await setStatus(j, e.target.value); $(`.jrow[data-k="${CSS.escape(sel)}"]`)?.replaceWith(htmlEl(rowHTML(j, 0))); select(sel, false); }
    catch (err) { toast(err.message); }
  });
  view.onkeydown = e => {
    if (!$('#rows') || e.target.matches('input, textarea, select')) return;
    const dir = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 }[e.key];
    if (!dir || !list.length) return;
    e.preventDefault();
    const i = Math.max(0, Math.min(list.length - 1, list.findIndex(x => x.key === sel) + dir));
    select(list[i].key, false);
    const row = $(`.jrow[data-k="${CSS.escape(list[i].key)}"]`);
    row?.focus({ preventScroll: true }); row?.scrollIntoView({ block: 'nearest' });
  };
  draw();
}

const htmlEl = h => { const t = document.createElement('template'); t.innerHTML = h.trim(); return t.content.firstChild; };

function rowHTML(j, i) {
  const lv = LEVEL[j.level], lvTag = lv && lv[0] && ['intern', 'fresher', 'entry'].includes(j.level) ? `<span class="tagx ${lv[1]}">${lv[0]}</span>` : '';
  if (j.locked) return `<button class="jrow locked" data-k="${esc(j.key)}" role="option" aria-label="${esc(j.title)}, locked: Pro">
    ${logoHTML(j.company)}
    <span style="min-width:0"><span class="jtitle">${esc(j.title)}</span>
      <span class="jsub">${esc(j.company)}${j.location ? ' · ' + esc(j.location) : ''}${j.posted ? ' · ' + ago(j.posted) : ''}</span>
      <span class="jtags">${lvTag}${expTag(j)}</span></span>
    <span class="jscore"><span class="pill lock" title="Unlock with Pro">Pro</span></span></button>`;
  return `<button class="jrow" data-k="${esc(j.key)}" style="--d:${Math.min(i, 12) * .03}s" role="option">
    ${logoHTML(j.company)}
    <span style="min-width:0">
      <span class="jtitle">${esc(j.title)}</span>
      <span class="jsub">${esc(j.company)}${j.location ? ' · ' + esc(j.location) : ''}${j.posted ? ' · ' + ago(j.posted) : ''}</span>
      <span class="jtags">${lvTag}${expTag(j)}${batchBadge(j)}${j.matched.slice(0, 2).map(s => `<span class="chip">${esc(s)}</span>`).join('')}${j.missing.length ? `<span class="chip miss">+${j.missing.length} to learn</span>` : ''}</span>
    </span>
    <span class="jscore"><span class="pill" style="--t:${tierColor(j.score)}">${j.score}</span>${j.status ? `<span class="st-dot st-${j.status}">${esc(statusLabel(j.status))}</span>` : j.new ? '<span class="newdot">New</span>' : ''}</span>
  </button>`;
}

function detailHTML(j, tab, atsR, tailorR, jdR) {
  const tabs = [['about', 'About the role'], ['fit', 'Why it fits'], ['ats', 'ATS check'], ['tailor', 'Tailor it']];
  return `<div class="jd-in">
    <button class="icon-btn sheet-close" data-act="close" aria-label="Close">✕</button>
    <div class="jd-head">${logoHTML(j.company, true)}<div style="min-width:0"><h2>${esc(j.title)}</h2><div class="co">${esc(j.company)}</div></div></div>
    <div class="jd-meta">${j.location ? `<span>${esc(j.location)}</span>` : ''}${j.posted ? `<span>Posted ${ago(j.posted)}</span>` : ''}<span class="${j.exp_ok === false ? 'm-bad' : ''}">${esc(expLabel(j))}</span>${j.batches?.length ? `<span>${esc(j.batches.join(', '))} batch${j.eligible === true ? ' ✓' : ''}</span>` : ''}<span>via ${esc(j.source)}</span></div>
    ${j.exp_ok === false ? `<div class="warn">This posting asks for <b>${j.min_years}+ years</b> of experience. Your profile says ${state.me.yoe || 0}. You can still apply, but expect it to be filtered.</div>` : ''}
    ${j.eligible === false ? `<div class="warn">This posting is limited to the ${esc(j.batches.join('/'))} batch, and your graduation year is ${esc(state.me.grad_year)}.</div>` : ''}
    <div class="jd-actions">
      <a class="btn primary" href="${esc(j.url)}" target="_blank" rel="noopener">Apply on company site ↗</a>
      ${j.status ? '' : `<button class="btn" data-act="applied">✓ I applied</button>`}
      <select class="input status-sel" data-act="status" aria-label="Tracker status"><option value="">${j.status ? 'Remove from tracker' : '+ Track this job'}</option>${STATUSES.map(([v, t]) => `<option value="${v}" ${j.status === v ? 'selected' : ''}>${t}</option>`).join('')}</select>
    </div>
    <div class="dtabs" role="tablist">${tabs.map(([k, t]) => `<button role="tab" data-act="tab" data-tab="${k}" aria-selected="${tab === k}">${t}</button>`).join('')}</div>
    ${tab === 'about' ? aboutHTML(j, jdR) : tab === 'fit' ? fitHTML(j) : tab === 'ats' ? atsHTML(atsR) : tailorHTML(tailorR)}
  </div>`;
}

function lockedHTML(j, d) {
  const rank = d.jobs.filter(x => x.exp_ok || x.locked).findIndex(x => x.key === j.key) + 1;
  return `<div class="jd-in">
    <button class="icon-btn sheet-close" data-act="close" aria-label="Close">✕</button>
    <div class="jd-head">${logoHTML(j.company, true)}<div style="min-width:0"><h2>${esc(j.title)}</h2><div class="co">${esc(j.company)}</div></div></div>
    <div class="jd-meta">${j.location ? `<span>${esc(j.location)}</span>` : ''}${j.posted ? `<span>Posted ${ago(j.posted)}</span>` : ''}<span>${esc(expLabel(j))}</span></div>
    <div class="tool-empty locked-panel">
      <h4>${rank > 0 ? `Your match #${rank}` : 'A Pro match'}</h4>
      <p>Free shows the full description, fit score, ATS check and apply link for your top ${d.free_limit} matches.
        Pro unlocks all ${d.total} that fit your experience, plus unlimited tailoring and instant alerts.</p>
      <button class="btn primary" data-act="buy" data-plan="pro_week">Unlock for 7 days · ${planPrice('pro_week', '₹99')}</button>
      <p class="hint"><a href="#/billing" style="color:var(--c)">See all plans</a> · one-time payment</p></div>
  </div>`;
}

function aboutHTML(j, r) {
  if (!r || r.loading) return `<div class="jd-sec"><div class="spinner"></div></div>`;
  if (r.error) return `<div class="jd-sec"><p class="hint">${esc(r.error)}</p></div>`;
  const skills = (r.skills || []).map(s => `<span class="chip ${j.matched.includes(s) ? '' : 'miss'}">${esc(s)}</span>`).join('');
  const lines = String(r.description || '').split(/\n+/).map(x => x.trim()).filter(Boolean);
  const body = lines.length ? lines.map(l => /^[-•*·]\s+/.test(l) ? `<li>${esc(l.replace(/^[-•*·]\s+/, ''))}</li>` : `<p>${esc(l)}</p>`).join('')
    : `<p class="hint">The company hasn't published the full description on its board yet. Open the posting to read it.</p>`;
  return `<div class="jd-sec exp-box ${j.exp_ok === false ? 'bad' : r.min_years == null ? '' : 'ok'}"><h4>Experience required</h4>
      <p class="exp-big">${esc(expLabel(j))}${j.exp_ok === false ? ` <small>· you have ${state.me.yoe || 0}</small>` : r.min_years != null ? ' <small>· fits you</small>' : ''}</p>
      ${r.experience_line ? `<blockquote>“${esc(r.experience_line)}”<cite>From ${esc(j.company)}’s job description</cite></blockquote>`
        : `<p class="hint" style="margin:0">The description doesn’t mention years of experience${['intern', 'fresher'].includes(j.level) ? ', and it says it’s open to freshers or students' : ''}.</p>`}</div>
    <div class="jd-sec"><h4>At a glance</h4>
      <div class="jd-meta" style="margin:0">${j.location ? `<span>${esc(j.location)}</span>` : ''}${LEVEL[j.level]?.[0] ? `<span>${LEVEL[j.level][0]}</span>` : ''}${j.posted ? `<span>Posted ${ago(j.posted)}</span>` : ''}<span>via ${esc(j.source)}</span></div>
      ${skills ? `<div class="chips" style="margin-top:12px">${skills}</div><p class="hint" style="margin:8px 0 0">Green: on your resume. Orange: asked for but missing.</p>` : ''}</div>
    <div class="jd-sec"><h4>Job description · ${esc(j.company)}</h4><div class="jd-text">${body}</div>
      <p class="hint" style="margin-top:14px">Text comes from the company’s own posting. <a href="${esc(j.url)}" target="_blank" rel="noopener" style="color:var(--c)">Open the original ↗</a></p></div>`;
}

function fitHTML(j) {
  const C = 2 * Math.PI * 44, p = j.parts || {};
  const bars = [['Skills', p.skills, 55], ['Role fit', p.title, 20], ['Experience', p.experience, 20], ['Freshness', p.recency, 5]];
  const why = [
    j.matched.length && `You have ${j.matched.length} of the skills this posting mentions.`,
    ...j.reasons.map(r => ({ 'title match': 'The title matches the roles you’re targeting.', 'entry-level title': 'It’s an entry-level role.', 'senior title': 'It’s a more senior role, so it ranks lower for you.', '0-1 yrs ok': 'It accepts 0–1 years of experience.', 'experience fits': 'Your experience meets what it asks for.', 'title only, no description': 'Scored from the title only; the full description wasn’t available.' }[r] || (r.startsWith('needs') ? `It asks for ${r.slice(6)} of experience.` : r))),
  ].filter(Boolean);
  return `<div class="jd-sec"><div class="breakdown">
      <div class="big-ring" style="--t:${tierColor(j.score)}"><svg width="104" height="104"><circle class="track" cx="52" cy="52" r="44"/>
        <circle class="val" cx="52" cy="52" r="44" stroke-dasharray="${C}" stroke-dashoffset="${C}" data-off="${C * (1 - j.score / 100)}"/></svg><b>${j.score}</b><small>match</small></div>
      <div class="bars">${bars.map(([l, v = 0, max]) => `<div class="barrow"><span>${l}</span><div class="track"><div class="fill ${v < 0 ? 'neg' : ''}" style="width:0" data-w="${Math.min(100, Math.abs(v) / max * 100)}%"></div></div><b>${v > 0 && l === 'Experience' ? '+' : ''}${v}</b></div>`).join('')}</div>
    </div></div>
    ${why.length ? `<div class="jd-sec"><h4>Why it’s here</h4><ul class="why-list">${why.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
    <div class="jd-sec"><h4>Skills you have · ${j.matched.length}</h4><div class="chips">${j.matched.map(s => `<span class="chip">${esc(s)}</span>`).join('') || '<span class="hint">None detected in the posting.</span>'}</div></div>
    <div class="jd-sec"><h4>Skills to add · ${j.missing.length}</h4><div class="chips">${j.missing.map(s => `<span class="chip miss">${esc(s)}</span>`).join('') || '<span class="hint">Nothing missing. Apply with confidence.</span>'}</div>
      ${j.missing.length ? `<p class="hint" style="margin:12px 0 0">Know some of these? Run the <b>ATS check</b> tab to see how much they matter for this job.</p>` : ''}</div>`;
}

// Shown right when a free limit is hit: the moment someone most wants Pro, so checkout is one tap away.
const upsell = msg => `<div class="tool-empty"><p>${esc(msg)}</p>
  <button class="btn primary" data-act="buy" data-plan="pro_week">Unlock for 7 days · ${planPrice('pro_week', '₹99')}</button>
  <p class="hint"><a href="#/billing" style="color:var(--c)">See all plans</a> · one-time payment, nothing auto-renews</p></div>`;
const fixOffer = () => hasFixOrder() || state.plans?.resume_fix_open === false || state.plans?.mode === 'disabled' ? '' : `<div class="jd-sec fix-mini">
  <h4>Want it done for you?</h4><p class="hint">Resume Fix: we rewrite your resume for the role you’re applying to and email it within 48 hours. ${planPrice('resume_fix', '₹199')}, with 30 days of Pro.</p>
  <button class="btn sm primary" data-act="buy" data-plan="resume_fix">Fix my resume</button></div>`;

function atsHTML(r) {
  const me = state.me, left = Math.max(0, (me.limits?.ats_per_day ?? 3) - (me.usage?.ats_today ?? 0));
  if (!r) return `<div class="tool-empty"><h4>How will an applicant filter read your resume for this job?</h4>
    <p>We compare your resume with this posting’s keywords and check the basics recruiters’ software looks for.</p>
    <button class="btn primary" data-act="ats">Run ATS check</button>
    <p class="hint">${me.pro ? 'Unlimited with Pro.' : `${left} of ${me.limits?.ats_per_day ?? 3} free checks left today.`}</p></div>`;
  if (r.loading) return '<div class="spinner" style="margin:40px auto"></div>';
  if (r.error) return r.upgrade ? upsell(r.error) : `<div class="tool-empty"><p>${esc(r.error)}</p><button class="btn" data-act="ats">Try again</button></div>`;
  return `<div class="jd-sec"><div class="ats-score"><b style="color:${tierColor(r.score)}">${r.score}</b><div><div class="meter"><i style="width:${r.score}%"></i></div>
      <span class="hint">ATS score · ${r.keyword_match}% of this job’s skill keywords are on your resume</span></div></div></div>
    <div class="jd-sec"><h4>Keywords found · ${r.matched.length}</h4><div class="chips">${r.matched.map(s => `<span class="chip">${esc(s)}</span>`).join('') || '<span class="hint">None yet.</span>'}</div></div>
    <div class="jd-sec"><h4>Keywords missing · ${r.missing.length}</h4><div class="chips">${r.missing.map(s => `<span class="chip miss">${esc(s)}</span>`).join('') || '<span class="hint">None. Nice.</span>'}</div></div>
    <div class="jd-sec"><h4>Checks</h4><ul class="checklist">${r.checks.map(c => `<li class="${c.ok ? 'ok' : 'no'}">${esc(c.text)}</li>`).join('')}</ul></div>
    ${r.fixes.length ? `<div class="jd-sec"><h4>What to fix first</h4><ol class="fixes">${r.fixes.map(f => `<li>${esc(f.replace(/^Fix: /, ''))}</li>`).join('')}</ol>
      <a class="btn sm" href="#/builder">Open the resume builder</a></div>` : ''}
    ${r.score < 60 ? fixOffer() : ''}`;
}

function tailorHTML(r) {
  const me = state.me, trialLeft = Math.max(0, (me.limits?.free_tailors ?? 1) - (me.usage?.tailor_total ?? 0));
  if (!r) return `<div class="tool-empty"><h4>Make your application specific to this job</h4>
    <p>Get your resume points rewritten for this posting, a headline and summary, plus a referral request and cold email you can send today.</p>
    <button class="btn primary" data-act="tailor">${me.pro ? 'Tailor for this job' : trialLeft ? 'Try it free (1 left)' : 'Tailor for this job'}</button>
    <p class="hint">${me.pro ? `Up to ${me.limits?.pro_tailors_per_day ?? 25} a day with Pro.` : trialLeft ? 'Your free trial. After that it’s part of Pro.' : 'Part of Pro.'}</p></div>`;
  if (r.loading) return `<div class="tool-empty"><div class="spinner" style="margin:10px auto 16px"></div><p>Reading the posting and your resume…</p></div>`;
  if (r.error) return r.upgrade ? upsell(r.error) : `<div class="tool-empty"><p>${esc(r.error)}</p><button class="btn" data-act="tailor">Try again</button></div>`;
  const block = (id, title, text) => `<div class="jd-sec"><div class="sec-head"><h4>${title}</h4><button class="btn sm ghost" data-act="copy" data-src="#${id}">Copy</button></div><div class="copybox" id="${id}">${esc(text)}</div></div>`;
  return `${r.note ? `<div class="warn">${esc(r.note)}</div>` : ''}
    ${!r.ai ? '<p class="hint" style="margin:14px 0 0">Template suggestions. Fill in the [brackets] with your own details.</p>' : ''}
    ${block('tHead', 'Headline', r.headline)}
    ${block('tSum', 'Summary', r.summary)}
    <div class="jd-sec"><h4>${r.ai ? 'Rewritten points' : 'Points to sharpen'}</h4><div class="bullets">${r.bullets.map(b => `<div class="bl">
      <div class="was">${esc(b.original)}</div>${b.rewritten ? `<div class="now">${esc(b.rewritten)}</div>` : ''}<div class="hint">${esc(b.why)}</div></div>`).join('') || '<span class="hint">Add more detail to your resume and try again.</span>'}</div></div>
    ${r.keywords_to_add?.length ? `<div class="jd-sec"><h4>Add if you genuinely know them</h4><div class="chips">${r.keywords_to_add.map(s => `<span class="chip miss">${esc(s)}</span>`).join('')}</div></div>` : ''}
    ${block('tRef', 'Referral request (LinkedIn)', r.referral_message)}
    ${block('tMail', 'Cold email', `Subject: ${r.cold_email_subject}\n\n${r.cold_email}`)}
    ${me.pro ? '' : `<div class="jd-sec fix-mini"><h4>That was your free one</h4><p class="hint">Pro tailors your resume and writes the referral message for every job you apply to.</p>
      <button class="btn sm primary" data-act="buy" data-plan="pro_week">Unlock for 7 days · ${planPrice('pro_week', '₹99')}</button></div>`}`;
}

/* ------------------------------------------------------------------ upload */
function renderUpload(d) {
  view.innerHTML = `<div class="app wrap page-in" style="max-width:820px">
    <div class="drop" id="drop" data-spot>
      <h2>Drop your resume to see your matches</h2>
      <p>PDF, DOCX or TXT, up to 4 MB. We read the text to find your skills, then score ${d?.pool_size ? `<b>${d.pool_size.toLocaleString('en-IN')} live jobs</b>` : 'every live job'} for you.</p>
      <label class="btn primary lg" style="cursor:pointer">Choose a file<input type="file" accept=".pdf,.docx,.txt" hidden id="file"></label>
      <div style="margin-top:16px" class="hint">No resume yet? <a href="#/builder" style="color:var(--c)">Build one in 5 minutes →</a></div>
    </div></div>`;
  tiltify();
  const drop = $('#drop');
  $('#file').onchange = e => uploadResume(e.target.files[0]);
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => uploadResume(e.dataTransfer.files[0]));
}

async function uploadResume(file) {
  if (!file) return;
  const fd = new FormData(); fd.append('file', file);
  toast('Reading your resume…');
  try {
    const r = await api('/api/resume', { method: 'POST', body: fd });
    toast(`Found ${r.skills.length} skills. Matching…`);
    await loadMe(); renderMatches();
  } catch (e) { toast(e.message); }
}

function authFail(e) {
  if (e.status === 401) { state.me = null; renderNav(); location.hash = '#/'; openAuth('login'); }
  else view.innerHTML = `<div class="app wrap"><div class="empty">${esc(e.message)}</div></div>`;
}

/* ------------------------------------------------------------------ resume builder (LaTeX) */
const VERBS = /^(built|led|designed|developed|implemented|created|launched|improved|reduced|increased|optimized|automated|engineered|architected|delivered|shipped|migrated|owned|drove|scaled|integrated|refactored|deployed|managed|mentored|analyzed|researched|streamlined|restructured|wrote|cut|won|trained|tested|added|ran|set up|grew|halved|doubled)\b/i;
const A4_PX = 1122.5;  // 297mm at 96 dpi
const CM_BASE = 'https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/';
let cmLoad = null;
function loadCodeMirror() {
  if (window.CodeMirror?.modes?.stex) return Promise.resolve(window.CodeMirror);
  const add = (tag, attrs) => new Promise((ok, no) => { const el = Object.assign(document.createElement(tag), attrs); el.onload = ok; el.onerror = no; document.head.append(el); });
  cmLoad ||= add('link', { rel: 'stylesheet', href: CM_BASE + 'codemirror.min.css' })
    .then(() => add('script', { src: CM_BASE + 'codemirror.min.js' }))
    .then(() => add('script', { src: CM_BASE + 'mode/stex/stex.min.js' }))
    .then(() => window.CodeMirror)
    .catch(e => { cmLoad = null; throw e; });
  return cmLoad;
}

function blankResume(me) {
  return {
    basics: { name: me?.name || '', role: '', email: me?.email || '', phone: '', location: '', links: '' },
    summary: '',
    experience: [{ company: '', role: '', start: '', end: 'Present', location: '', bullets: '' }],
    projects: [{ name: '', stack: '', link: '', bullets: '' }],
    education: [{ school: '', degree: '', start: '', end: '', score: '' }],
    skills: [{ group: 'Languages', items: '' }, { group: 'Frameworks', items: '' }, { group: 'Tools', items: '' }],
  };
}
const resumeTeX = R => R.tex || TeX.fromResume(R);
const fileBase = R => ((R.basics?.name || 'Resume').trim().replace(/[^\w\- ]+/g, '').replace(/\s+/g, '_') || 'Resume') + '_Resume';

async function renderBuilder() {
  Scene.setMode('app');
  view.innerHTML = `<div class="app wrap page-in"><div class="spinner"></div></div>`;
  let R;
  try {
    const blank = blankResume(state.me), saved = (await api('/api/builder')).data || {};
    // Merge with defaults so drafts saved by older versions (or partial API writes) still load.
    R = { ...blank, ...saved, basics: { ...blank.basics, ...(saved.basics || {}) } };
    for (const k of ['experience', 'projects', 'education', 'skills']) if (!Array.isArray(R[k]) || !R[k].length) R[k] = blank[k];
    delete R.template;
  } catch (e) { return authFail(e); }
  let mode = store.get('oo.texMode', 'form'), editor = null, lastOut = null;

  view.innerHTML = `<div class="app wrap page-in">
    <div class="app-head"><div><h1>Resume, <span class="grad-text">typeset in LaTeX</span></h1>
      <div class="sub">Fill in the form or write LaTeX yourself. Your resume is typeset as you type, in the Jake’s Resume format recruiters know. Saved automatically.</div></div>
      <div class="right"><span class="hint" id="saveState"></span>
        <button class="btn sm" id="texDl" title="Download the LaTeX source">⬇ .tex</button>
        <button class="btn sm" id="overleaf" title="Open this LaTeX as a new Overleaf project">Open in Overleaf</button>
        <button class="btn sm" id="pdf">Download PDF</button>
        <button class="btn sm primary" id="useIt">Save & find matches →</button></div></div>
    <div class="builder tex-builder">
      <div class="editor-col">
        <div class="seg" role="tablist" aria-label="Edit with">
          <button role="tab" data-mode="form">Form</button><button role="tab" data-mode="tex">LaTeX</button><button role="tab" data-mode="preview" class="narrow-only">Preview</button></div>
        <div id="formWrap"><div class="tex-note" id="formNote" hidden></div><form class="form" id="form" onsubmit="return false"></form></div>
        <div id="texWrap" hidden><div class="tex-note" id="texNote"></div>
          <div class="tex-editor"><textarea id="texArea" spellcheck="false" autocapitalize="off" aria-label="LaTeX source"></textarea></div></div>
      </div>
      <div class="preview-col">
        <button class="tex-status" id="texStatus" type="button"></button>
        <div class="tex-log" id="texLog" hidden></div>
        <div class="preview-stage flat" id="stage"><div class="sheet tex-sheet" id="sheet"><div class="sheet-inner" id="sheetInner"></div></div></div>
        <div class="panel ats" id="ats"></div>
      </div>
    </div></div>`;

  const form = $('#form');
  const sec = (title, body, open = true) => `<details class="sec" ${open ? 'open' : ''}><summary>${title}</summary><div class="body">${body}</div></details>`;
  const fld = (path, label, v, opts = {}) => `<div class="field"><label>${label}</label>${opts.area
    ? `<textarea class="input" data-p="${path}" rows="${opts.rows || 4}" placeholder="${esc(opts.ph || '')}">${esc(v)}</textarea>`
    : `<input class="input" data-p="${path}" value="${esc(v)}" placeholder="${esc(opts.ph || '')}">`}</div>`;
  const listSec = (key, title, fields, addLabel) => sec(title,
    R[key].map((it, i) => `<div class="item"><div class="item-head">#${i + 1}
      <button type="button" class="icon-btn" data-up="${key}:${i}" title="Move up" aria-label="Move up">↑</button>
      <button type="button" class="icon-btn" data-del="${key}:${i}" title="Remove" aria-label="Remove">✕</button></div>
      ${fields(it, i)}</div>`).join('') + `<button type="button" class="btn sm" data-add="${key}">+ ${addLabel}</button>`);

  function drawForm() {
    const b = R.basics;
    form.innerHTML = `<fieldset id="formFs" ${R.tex ? 'disabled' : ''}>` +
      sec('Basics', `<div class="two">${fld('basics.name', 'Full name', b.name)}${fld('basics.role', 'Headline (optional)', b.role, { ph: 'Software Engineer · Full-Stack Developer' })}</div>
        <div class="two">${fld('basics.email', 'Email', b.email)}${fld('basics.phone', 'Phone', b.phone, { ph: '+91 98765 43210' })}</div>
        <div class="two">${fld('basics.location', 'Location', b.location, { ph: 'Bengaluru, India' })}${fld('basics.links', 'Links', b.links, { ph: 'github.com/you · linkedin.com/in/you' })}</div>`) +
      sec('Summary', fld('summary', '2–3 sentences: who you are, what you build, one proof point', R.summary, { area: true, rows: 3 })) +
      listSec('education', 'Education', (it, i) => `
        <div class="two">${fld(`education.${i}.school`, 'College / school', it.school)}${fld(`education.${i}.degree`, 'Degree', it.degree, { ph: 'B.Tech in Computer Science' })}</div>
        <div class="two">${fld(`education.${i}.start`, 'Start', it.start, { ph: '2022' })}${fld(`education.${i}.end`, 'End', it.end, { ph: '2026' })}</div>
        ${fld(`education.${i}.score`, 'CGPA / % (optional)', it.score, { ph: 'CGPA 8.4' })}`, 'Add education') +
      listSec('experience', 'Experience & internships', (it, i) => `
        <div class="two">${fld(`experience.${i}.role`, 'Role', it.role, { ph: 'SDE Intern' })}${fld(`experience.${i}.company`, 'Company', it.company)}</div>
        <div class="two">${fld(`experience.${i}.start`, 'Start', it.start, { ph: 'May 2026' })}${fld(`experience.${i}.end`, 'End', it.end, { ph: 'Present' })}</div>
        ${fld(`experience.${i}.location`, 'Location', it.location, { ph: 'Bengaluru' })}
        ${fld(`experience.${i}.bullets`, 'Achievements, one per line. Start with a verb, add a number. **Bold** works.', it.bullets, { area: true, rows: 5, ph: 'Built a payments workflow handling 2k orders/day…' })}`, 'Add experience') +
      listSec('projects', 'Projects', (it, i) => `
        <div class="two">${fld(`projects.${i}.name`, 'Project', it.name)}${fld(`projects.${i}.stack`, 'Tech stack', it.stack, { ph: 'React, FastAPI, PostgreSQL' })}</div>
        ${fld(`projects.${i}.link`, 'Link', it.link, { ph: 'github.com/you/project' })}
        ${fld(`projects.${i}.bullets`, 'What it does and what you did, one per line. **Bold** works.', it.bullets, { area: true, rows: 3 })}`, 'Add project') +
      listSec('skills', 'Technical skills', (it, i) => `<div class="two">${fld(`skills.${i}.group`, 'Group', it.group)}${fld(`skills.${i}.items`, 'Skills (comma separated)', it.items)}</div>`, 'Add skill group') +
      '</fieldset>';
  }

  const setPath = (path, v) => { const ks = path.split('.'); let o = R; ks.slice(0, -1).forEach(k => o = o[k]); o[ks.at(-1)] = v; };
  form.addEventListener('input', e => { const p = e.target.dataset.p; if (p) { setPath(p, e.target.value); update(); } });
  form.addEventListener('click', e => {
    const add = e.target.closest('[data-add]')?.dataset.add, del = e.target.closest('[data-del]')?.dataset.del, up = e.target.closest('[data-up]')?.dataset.up;
    if (add) { R[add].push(Object.fromEntries(Object.keys(blankResume()[add][0]).map(k => [k, '']))); }
    else if (del) { const [k, i] = del.split(':'); R[k].splice(+i, 1); }
    else if (up) { const [k, i] = up.split(':'); if (+i > 0) [R[k][i - 1], R[k][i]] = [R[k][i], R[k][i - 1]]; }
    else return;
    const open = $$('.sec', form).map(s => s.open);
    drawForm(); $$('.sec', form).forEach((s, i) => s.open = open[i]); update();
  });

  /* Form <-> LaTeX. The form writes the LaTeX until someone edits the LaTeX by hand; from then on their source is
     the resume and the form is paused, until they choose to go back to the form's version. */
  function drawNotes() {
    $('#formNote').hidden = !R.tex;
    $('#formNote').innerHTML = `<b>You’re editing the LaTeX directly</b>, so the form is paused and your source is the resume.
      <button type="button" class="linkish" data-discard>Discard my LaTeX edits and use the form</button>`;
    $('#texNote').innerHTML = R.tex
      ? `<b>Your own LaTeX.</b> The form is paused. <button type="button" class="linkish" data-discard>Go back to the form’s version</button>`
      : 'Made from your form, in Jake’s Resume format. Edit anything: the preview follows your LaTeX from your first change.';
    $$('[data-discard]').forEach(b => b.onclick = () => {
      if (!confirm('Replace your LaTeX edits with the version made from the form? Your edits will be lost.')) return;
      R.tex = null; drawForm(); setEditor(); drawNotes(); update();
    });
  }
  function setEditor() {
    const src = resumeTeX(R);
    if (editor) { if (editor.getValue() !== src) { const s = editor.getScrollInfo(); editor.setValue(src); editor.scrollTo(s.left, s.top); } }
    else $('#texArea').value = src;
  }
  function onTeX(src) {
    if (src === resumeTeX(R)) return;
    if (!R.tex) { R.tex = src; drawNotes(); $('#formFs').disabled = true; }
    R.tex = src; update();
  }
  $('#texArea').addEventListener('input', e => onTeX(e.target.value));
  async function setMode(m) {
    if (m === 'preview' && !matchMedia('(max-width:1050px)').matches) m = 'form';  // side by side on wide screens
    mode = m; if (m !== 'preview') store.set('oo.texMode', m);
    $$('.seg [data-mode]').forEach(b => b.setAttribute('aria-selected', b.dataset.mode === m));
    $('#formWrap').hidden = m !== 'form'; $('#texWrap').hidden = m !== 'tex';
    $('.tex-builder').classList.toggle('show-preview', m === 'preview');
    if (m === 'preview') { fit(); return; }
    if (m !== 'tex') return;
    setEditor();
    if (editor) return editor.refresh();
    try {
      const CM = await loadCodeMirror();
      if (editor || !$('#texArea')) return;
      editor = CM.fromTextArea($('#texArea'), { mode: 'stex', lineNumbers: true, lineWrapping: true, indentUnit: 2, tabSize: 2, extraKeys: { Tab: cm => cm.replaceSelection('  ') } });
      editor.setSize('100%', '100%');
      editor.on('change', (cm, ch) => { if (ch.origin !== 'setValue') onTeX(cm.getValue()); });
    } catch { /* the plain textarea keeps working */ }
  }
  $('.seg').onclick = e => { const b = e.target.closest('[data-mode]'); if (b) setMode(b.dataset.mode); };
  const goLine = n => { setMode('tex').then(() => { if (editor && n > 0) { editor.focus(); editor.setCursor({ line: n - 1, ch: 0 }); editor.scrollIntoView({ line: n - 1, ch: 0 }, 120); } }); };

  // scale the A4 page into the preview column; the sheet grows when the resume runs past one page
  const fit = () => {
    const sh = $('#sheet'), inner = $('#sheetInner'); if (!sh) return;
    const k = sh.clientWidth / 794, pg = inner.firstElementChild;
    inner.style.transform = `scale(${k})`;
    sh.style.height = Math.max(A4_PX, pg ? pg.offsetHeight : 0) * k + 'px';
  };
  const ro = new ResizeObserver(() => $('#sheet') ? fit() : ro.disconnect());
  ro.observe($('#sheet'));

  let saveT, drawT;
  function update() {
    clearTimeout(drawT);
    drawT = setTimeout(draw, R.tex ? 120 : 0);
    $('#saveState').textContent = 'Saving…';
    clearTimeout(saveT);
    saveT = setTimeout(async () => {
      try { await api('/api/builder', { method: 'PUT', json: { data: R, use_for_matching: false } }); $('#saveState').textContent = 'Saved ✓'; }
      catch { $('#saveState').textContent = 'Not saved, check your connection'; }
    }, 900);
  }
  function draw() {
    lastOut = TeX.render(resumeTeX(R));
    $('#sheetInner').innerHTML = `<div class="tex-page">${lastOut.html}</div>`;
    const pg = $('#sheetInner .tex-page'), pages = Math.max(1, Math.ceil((pg.scrollHeight - 2) / A4_PX));
    for (let p = 1; p < pages; p++) pg.insertAdjacentHTML('beforeend', `<div class="tex-pageline" style="top:${p * A4_PX}px"><span>Page ${p + 1}</span></div>`);
    fit();
    const w = lastOut.warnings;
    $('#texStatus').className = 'tex-status ' + (w.length ? 'warn' : pages > 1 ? 'warn' : 'ok');
    $('#texStatus').innerHTML = `${w.length ? `⚠ ${w.length} ${w.length === 1 ? 'warning' : 'warnings'}` : '✓ Typeset'} · ${pages} ${pages === 1 ? 'page' : 'pages'}`
      + `${pages > 1 ? ' <span>(recruiters expect one; trim bullets or projects)</span>' : ''}${w.length ? ' <span>Show log</span>' : ''}`;
    $('#texLog').innerHTML = w.map(x => `<button type="button" data-line="${x.line}">${esc(x.msg)}</button>`).join('');
    if (!w.length) $('#texLog').hidden = true;
    drawATS(pg, pages);
  }
  $('#texStatus').onclick = () => { if (lastOut?.warnings.length) $('#texLog').hidden = !$('#texLog').hidden; };
  $('#texLog').onclick = e => { const b = e.target.closest('[data-line]'); if (b) goLine(+b.dataset.line); };

  // ATS checks read the typeset page, so they work the same for form and hand-written LaTeX
  function drawATS(pg, pages) {
    const body = pg.querySelector('.tex-body'), parts = [{ title: '', els: [] }];
    for (const el of body.children) { if (el.matches('h2.tex-sec')) parts.push({ title: el.dataset.title || el.textContent, els: [] }); else parts.at(-1).els.push(el); }
    const text = els => els.map(e => e.innerText).join(' ');
    const head = text(parts[0].els), sum = parts.find(p => /summary|objective|profile|about/i.test(p.title));
    const skillsPart = parts.find(p => /skill/i.test(p.title));
    const bullets = $$('.tex-list:not(.nolabel) > li', body).map(li => li.innerText.trim()).filter(Boolean);
    const quant = bullets.filter(b => /\d/.test(b)).length, verbs = bullets.filter(b => VERBS.test(b)).length;
    const skills = skillsPart ? text(skillsPart.els).split(/\n|[,;]|:/).map(s => s.trim()).filter(s => s && s.length < 40) : [];
    const skillN = skillsPart ? Math.max(0, skills.length - $$('.b', skillsPart.els[0] || body).length) : 0;
    const words = body.innerText.split(/\s+/).filter(Boolean).length, sumW = sum ? text(sum.els).split(/\s+/).filter(Boolean).length : 0;
    const checks = [
      [/@/.test(head) && /\+?\d[\d\s-]{8,}\d/.test(head), 'Name, email and phone at the top'],
      [sumW >= 20 && sumW <= 80, sum ? `Summary of 20–80 words (now ${sumW})` : 'A 2–3 line summary at the top'],
      [bullets.length >= 6, `At least 6 achievement bullets (now ${bullets.length})`],
      [bullets.length && quant / bullets.length >= .5, `Half your bullets include a number (now ${quant}/${bullets.length})`],
      [bullets.length && verbs / bullets.length >= .6, `Bullets start with action verbs (now ${verbs}/${bullets.length})`],
      [skillN >= 8, `8+ skills listed (now ${skillN})`],
      [pages === 1, pages === 1 ? 'Fits on one page' : `Fits on one page (now ${pages})`],
      [words >= 250 && words <= 750, `250–750 words (now ${words})`],
    ];
    const score = Math.round(checks.filter(c => c[0]).length / checks.length * 100);
    const low = new Set(skills.map(s => s.toLowerCase()));
    const gaps = (state.matches?.gaps || []).slice(0, 6).map(g => g[0]).filter(g => !low.has(g.toLowerCase()));
    $('#ats').innerHTML = `<h3>ATS readiness</h3>
      <div class="score-line"><b style="font:700 26px Geist">${score}%</b><div class="meter"><i style="width:${score}%"></i></div></div>
      <ul>${checks.map(([ok, t]) => `<li><b style="color:${ok ? 'var(--hi)' : 'var(--o)'}">${ok ? '✓' : '!'}</b>${esc(t)}</li>`).join('')}</ul>
      <p class="hint" style="margin:12px 0 0">The PDF keeps real, selectable text, so applicant tracking systems read every word.</p>
      ${gaps.length ? `<p class="hint" style="margin:10px 0 0">Employers matching you also ask for: ${gaps.map(g => `<span class="chip miss">${esc(g)}</span>`).join(' ')}. Add them if you genuinely know them.</p>` : ''}`;
  }

  $('#pdf').onclick = () => {
    const w = open('', '_blank');
    if (!w) return toast('Allow pop-ups to download the PDF');
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(fileBase(R))}</title>
      <link rel="stylesheet" href="${location.origin}/static/latex.css">
      <style>@page{size:A4;margin:0}html,body{margin:0;background:#fff}.tex-page{min-height:0;-webkit-box-decoration-break:clone;box-decoration-break:clone}.tex-page-break{border:0;margin:0}</style></head>
      <body><div class="tex-page">${TeX.render(resumeTeX(R)).html}</div>
      <script>document.fonts.ready.then(()=>setTimeout(()=>{print()},250))<\/script></body></html>`);
    w.document.close();
  };
  $('#texDl').onclick = () => {
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([resumeTeX(R)], { type: 'application/x-tex' })), download: fileBase(R) + '.tex' });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  $('#overleaf').onclick = () => {
    // Overleaf's "open in Overleaf" API: POST the source, it creates a project in the user's own Overleaf account.
    const f = Object.assign(document.createElement('form'), { method: 'POST', action: 'https://www.overleaf.com/docs', target: '_blank' });
    for (const [k, v] of [['encoded_snip', encodeURIComponent(resumeTeX(R))], ['snip_name', fileBase(R)], ['engine', 'pdflatex']])
      f.append(Object.assign(document.createElement('input'), { type: 'hidden', name: k, value: v }));
    document.body.append(f); f.submit(); f.remove();
  };
  $('#useIt').onclick = async () => {
    try {
      const r = await api('/api/builder', { method: 'PUT', json: { data: R, use_for_matching: true, text: $('#sheetInner .tex-body')?.innerText || '' } });
      toast(`Using your LaTeX resume: ${r.skills.length} skills found`);
      await loadMe(); location.hash = '#/matches';
    } catch (e) { toast(e.message); }
  };

  drawForm(); drawNotes(); setMode(mode); draw();
}

function resumeHTML(R) { return TeX.page(resumeTeX(R)); }

/* ------------------------------------------------------------------ tracker */
async function renderTracker() {
  Scene.setMode('app');
  view.innerHTML = `<div class="app wrap page-in"><div class="spinner"></div></div>`;
  let items;
  try { await migrateLocalTracker(); items = (await api('/api/tracker')).items; } catch (e) { return authFail(e); }
  const by = Object.fromEntries(STATUSES.map(([s]) => [s, items.filter(i => i.status === s)]));
  const week = items.filter(i => i.status !== 'saved' && Date.now() / 1000 - i.updated < 7 * 86400).length;
  view.innerHTML = `<div class="app wrap page-in">
    <div class="app-head"><div><h1>Application <span class="grad-text">tracker</span></h1>
      <div class="sub">${items.length ? `${items.length} ${items.length === 1 ? 'job' : 'jobs'} tracked · ${week} moved forward this week` : 'Track jobs from your matches with “I applied” or the status menu.'}</div></div>
      <div class="right"><a class="btn sm primary" href="#/matches">Find more jobs</a></div></div>
    ${items.length ? `<div class="board">${STATUSES.map(([s, t]) => `<section class="col col-${s}"><h3>${t}<i>${by[s].length}</i></h3>
      ${by[s].map(cardHTML).join('') || '<p class="col-empty">Nothing here yet.</p>'}</section>`).join('')}</div>`
      : `<div class="empty-card"><h2>No applications yet</h2><p>When you apply to a job from your matches, tap <b>“I applied”</b>. It shows up here so you can follow up, prepare for interviews and see your progress.</p><a class="btn primary" href="#/matches">Go to my matches</a></div>`}
  </div>`;
  function cardHTML(i) {
    return `<article class="tcard" data-k="${esc(i.job_key)}">
      <div class="tc-top">${logoHTML(i.company)}<div style="min-width:0"><div class="jtitle">${esc(i.title)}</div><div class="jsub">${esc(i.company)}${i.location ? ' · ' + esc(i.location) : ''}</div></div></div>
      <textarea class="input note" rows="2" placeholder="Notes: referral from…, interview on…" data-note>${esc(i.note || '')}</textarea>
      <div class="tc-foot"><select class="input" data-status aria-label="Status">${STATUSES.map(([v, t]) => `<option value="${v}" ${i.status === v ? 'selected' : ''}>${t}</option>`).join('')}<option value="">Remove</option></select>
        ${i.open ? `<a class="btn sm ghost" href="${esc(i.url)}" target="_blank" rel="noopener">Posting ↗</a>` : '<span class="hint">Posting closed</span>'}
        <span class="hint">${ago(new Date(i.updated * 1000).toISOString())}</span></div>
    </article>`;
  }
  const put = (k, status, note) => api('/api/tracker', { method: 'PUT', json: { job_key: k, status, ...(note !== undefined ? { note } : {}) } });
  view.onchange = async e => {
    const card = e.target.closest('.tcard'); if (!card) return;
    if (e.target.matches('[data-status]')) {
      try { await put(card.dataset.k, e.target.value); toast(e.target.value ? `Moved to ${statusLabel(e.target.value).replace(' 🎉', '')}` : 'Removed'); renderTracker(); }
      catch (err) { toast(err.message); }
    }
  };
  view.onfocusout = async e => {
    if (!e.target.matches('[data-note]')) return;
    const card = e.target.closest('.tcard'), status = $('[data-status]', card).value;
    if (!status) return;
    try { await put(card.dataset.k, status, e.target.value); toast('Note saved'); } catch (err) { toast(err.message); }
  };
}

/* ------------------------------------------------------------------ drives */
async function renderDrives() {
  Scene.setMode('app');
  view.innerHTML = `<div class="app wrap page-in"><div class="spinner"></div></div>`;
  const { drives } = await api('/api/drives').catch(() => ({ drives: [] }));
  const me = state.me, today = new Date(new Date().toDateString());
  const left = d => { if (!d) return ['Rolling / no deadline listed', '']; const n = Math.round((new Date(d) - today) / 864e5);
    const date = new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    return [n === 0 ? 'Closes today' : n === 1 ? 'Closes tomorrow' : n <= 30 ? `Closes in ${n} days` : `Apply by ${date}`, n <= 3 ? 'soon' : '']; };
  view.innerHTML = `<div class="app wrap page-in" style="max-width:1000px">
    <div class="app-head"><div><h1>Off-campus <span class="grad-text">drives</span></h1>
      <div class="sub">Mass-hiring drives for freshers, with eligible batches, CTC and deadlines. Always confirm details on the official link.</div></div></div>
    ${me?.admin ? `<details class="panel admin-add"><summary>Add a drive (admins only)</summary>
      <form id="driveForm" class="drive-form">
        <input class="input" name="company" placeholder="Company *" required maxlength="80">
        <input class="input" name="role" placeholder="Role / programme *" required maxlength="120">
        <input class="input" name="batches" placeholder="Batches, e.g. 2025, 2026" maxlength="60">
        <input class="input" name="location" placeholder="Location" maxlength="80">
        <input class="input" name="ctc" placeholder="CTC, e.g. 3.6–7 LPA" maxlength="40">
        <input class="input" name="deadline" type="date" aria-label="Deadline">
        <input class="input wide" name="url" type="url" placeholder="Official apply link (https://) *" required pattern="https://.*">
        <input class="input wide" name="notes" placeholder="Notes (exam, eligibility, how to apply)" maxlength="300">
        <button class="btn primary" type="submit">Add drive</button>
      </form></details>` : ''}
    ${drives.length ? `<div class="drives">${drives.map(d => { const [l, cls] = left(d.deadline); return `<article class="drive" data-spot>
        <div class="tc-top">${logoHTML(d.company, true)}<div style="min-width:0"><h3>${esc(d.role)}</h3><div class="co">${esc(d.company)}</div></div></div>
        <div class="jd-meta">${d.batches ? `<span>${esc(d.batches)} batch</span>` : ''}${d.location ? `<span>📍 ${esc(d.location)}</span>` : ''}${d.ctc ? `<span>CTC ${esc(d.ctc)}</span>` : ''}<span class="dl ${cls}">${l}</span></div>
        ${d.notes ? `<p class="hint">${esc(d.notes)}</p>` : ''}
        <div class="tc-foot"><a class="btn sm primary" href="${esc(d.url)}" target="_blank" rel="noopener">Official link ↗</a>
          ${me?.admin ? `<button class="btn sm ghost" data-del="${d.id}">Delete</button>` : ''}</div>
      </article>`; }).join('')}</div>`
      : `<div class="empty-card"><h2>No open drives listed right now</h2><p>New drives are added as companies announce them. Meanwhile, your matches have fresh openings from company career pages every day.</p>${me ? '<a class="btn primary" href="#/matches">See my matches</a>' : '<button class="btn primary" data-auth="signup">Get my matches, free</button>'}</div>`}
  </div>`;
  tiltify();
  $('#driveForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    try { await api('/api/admin/drives', { method: 'POST', json: Object.fromEntries(new FormData(e.target)) }); toast('Drive added'); renderDrives(); }
    catch (err) { toast(err.message); }
  });
  $$('[data-del]').forEach(b => b.onclick = async () => {
    if (!confirm('Delete this drive?')) return;
    try { await api('/api/admin/drives/' + b.dataset.del, { method: 'DELETE' }); renderDrives(); } catch (err) { toast(err.message); }
  });
}

/* ------------------------------------------------------------------ Resume Fix (delivered) */
async function renderFix() {
  Scene.setMode('app');
  view.innerHTML = `<div class="app wrap page-in"><div class="spinner"></div></div>`;
  let k;
  try { k = await api('/api/fix'); } catch (e) {
    if (e.status === 401) return authFail(e);
    view.innerHTML = `<div class="app wrap page-in" style="max-width:760px"><div class="empty-card"><h2>${esc(e.message)}</h2>
      <p>We email you as soon as it’s done, within 48 hours of your payment being confirmed.</p><a class="btn primary" href="#/billing">See my orders</a></div></div>`;
    return;
  }
  store.set('oo.fixSeen', true);
  const copyBlock = (id, title, text) => `<div class="jd-sec"><div class="sec-head"><h4>${esc(title)}</h4><button class="btn sm ghost" data-copy="#${id}">Copy</button></div><div class="copybox" id="${id}">${esc(text)}</div></div>`;
  view.innerHTML = `<div class="app wrap page-in fix-page">
    <div class="app-head"><div><h1>Your <span class="grad-text">Resume Fix</span></h1>
      <div class="sub">Rewritten for the role you asked for, with jobs to send it to and messages to get referred.</div></div>
      ${k.resume ? `<div class="right"><button class="btn sm primary" id="loadFix">Open in builder & download PDF</button></div>` : ''}</div>
    ${k.note ? `<div class="panel fix-note"><p>${esc(k.note).replace(/\n/g, '<br>')}</p></div>` : ''}
    <div class="fix-grid">
      <div>
        ${k.resume ? `<div class="preview-stage fix-sheet"><div class="sheet" id="fixSheet"><div class="sheet-inner" id="fixInner">${resumeHTML({ ...blankResume(state.me), ...k.resume })}</div></div></div>` : ''}
        ${k.changes?.length ? `<div class="panel"><h3>What we changed</h3><ul class="why-list">${k.changes.map(c => `<li>${esc(c)}</li>`).join('')}</ul></div>` : ''}
        ${k.to_fill_in?.length ? `<div class="panel"><h3>Fill these in before you send it</h3><ul class="checklist">${k.to_fill_in.map(c => `<li class="no">${esc(c)}</li>`).join('')}</ul>
          <p class="hint">Numbers make a resume. We left gaps rather than guess yours.</p></div>` : ''}
      </div>
      <div>
        <div class="panel"><h3>Apply to these first · ${k.shortlist.length}</h3>
          <div class="fix-jobs">${k.shortlist.map(j => `<div class="fix-job">${logoHTML(j.company)}<div style="min-width:0"><div class="jtitle">${esc(j.title)}</div>
            <div class="jsub">${esc(j.company)}${j.location ? ' · ' + esc(j.location) : ''}</div></div>
            <span class="pill" style="--t:${tierColor(j.score)}">${j.score}</span>
            ${j.open ? `<a class="btn sm" href="${esc(j.url)}" target="_blank" rel="noopener">Apply ↗</a>` : '<span class="hint">Closed</span>'}</div>`).join('')}</div></div>
        ${k.referrals?.length ? `<div class="panel"><h3>Referral messages</h3><p class="hint">Find an engineer at the company on LinkedIn, replace [Name], and send.</p>
          ${k.referrals.map((r, i) => copyBlock(`ref${i}`, `${r.company} · ${r.title}`, r.message)).join('')}</div>` : ''}
      </div>
    </div></div>`;
  const fit = () => { const sh = $('#fixSheet'); if (sh) $('#fixInner').style.transform = `scale(${sh.clientWidth / 794})`; };
  fit(); addEventListener('resize', fit, { once: true });
  view.onclick = e => { const b = e.target.closest('[data-copy]'); if (b) navigator.clipboard?.writeText($(b.dataset.copy).innerText).then(() => toast('Copied'), () => toast('Select the text to copy it')); };
  $('#loadFix')?.addEventListener('click', async () => {
    if (!confirm('Load your Resume Fix into the builder? It replaces your current builder draft, and your matches are re-scored against it.')) return;
    try { await api('/api/fix/load', { method: 'POST' }); await loadMe(); toast('Loaded. Download it as a PDF from here.'); location.hash = '#/builder'; }
    catch (err) { toast(err.message); }
  });
}

/* ------------------------------------------------------------------ companies */
const CITY_LIST = ['Bengaluru', 'Hyderabad', 'Pune', 'Chennai', 'Mumbai', 'Gurugram', 'Noida', 'Delhi', 'Kolkata', 'Ahmedabad',
                   'Kochi', 'Thiruvananthapuram', 'Coimbatore', 'Jaipur', 'Indore', 'Chandigarh', 'Remote'];

async function renderCompanies(qs) {
  Scene.setMode('app');
  const S = { q: qs?.get('q') || '', loc: qs?.get('loc') || store.get('oo.coLoc', '') };
  view.innerHTML = `<div class="app wrap page-in companies-page">
    <div class="app-head"><div><h1>Search <span class="grad-text">companies</span></h1>
      <div class="sub">Live openings straight from the companies we track, with the experience each asks for. For everyone else, their official careers site.</div></div></div>
    <form class="co-bar" id="coForm" role="search">
      <input class="input" id="coQ" type="search" placeholder="Any company: Google, TCS, Razorpay, Cisco…" value="${esc(S.q)}" aria-label="Company name" autocomplete="off">
      <select class="input" id="coLoc" aria-label="Location"><option value="">All of India</option>${CITY_LIST.map(c => `<option ${S.loc === c ? 'selected' : ''}>${c}</option>`).join('')}</select>
    </form>
    <div class="co-count" id="coCount"></div>
    <div class="co-grid" id="coGrid"><div class="spinner"></div></div>
  </div>`;
  let t, seq = 0;
  const load = async () => {
    const my = ++seq;
    const r = await api(`/api/companies?q=${encodeURIComponent(S.q)}&loc=${encodeURIComponent(S.loc)}`).catch(() => null);
    if (my !== seq || !r) return;
    const where = S.loc || 'India';
    const live = r.companies.filter(c => c.tracked).length;
    $('#coCount').innerHTML = S.q ? `${r.matched} ${r.matched === 1 ? 'company' : 'companies'} match “${esc(S.q)}”`
      : `${live} companies tracked live · ${r.companies.length - live} more top employers with official careers links`;
    const card = c => `<article class="co-card">
      <div class="tc-top">${logoHTML(c.name, true)}<div style="min-width:0"><h3>${esc(c.name)}</h3>
        <div class="co-kind">${c.tracked ? '<span class="tagx ok">Tracked live</span>' : `<span class="tagx">${esc(c.kind)}</span>`}</div></div></div>
      <p class="co-line">${c.tracked ? (c.jobs ? `<b>${c.jobs}</b> open software ${c.jobs === 1 ? 'job' : 'jobs'} in ${esc(where)}${c.fresher_jobs ? ` · <b>${c.fresher_jobs}</b> say freshers OK` : ''}`
        : `No open software jobs in ${esc(where)} right now${c.jobs_all ? ` (${c.jobs_all} elsewhere in India)` : ''}`)
        : 'Openings are on their own careers site, which has no public feed we can read.'}</p>
      <div class="tc-foot">${c.tracked && c.jobs ? `<button class="btn sm primary" data-co="${esc(c.name)}">See ${c.jobs} ${c.jobs === 1 ? 'job' : 'jobs'}</button>` : ''}
        ${c.careers ? `<a class="btn sm ${c.tracked && c.jobs ? 'ghost' : ''}" href="${esc(c.careers)}" target="_blank" rel="noopener">Careers site ↗</a>` : ''}
        ${!c.tracked ? `<a class="btn sm ghost" href="https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(c.name + ' software engineer')}&location=${encodeURIComponent(S.loc && S.loc !== 'Remote' ? S.loc + ', India' : 'India')}" target="_blank" rel="noopener">LinkedIn jobs ↗</a>` : ''}</div>
    </article>`;
    const none = S.q && !r.matched ? `<article class="co-card co-none"><h3>We don’t track “${esc(S.q)}” yet</h3>
      <p class="co-line">We’ve noted the search, and the most searched companies get added first. Meanwhile:</p>
      <div class="tc-foot"><a class="btn sm" href="https://www.google.com/search?q=${encodeURIComponent(`${S.q} careers software engineer ${S.loc || 'India'}`)}" target="_blank" rel="noopener">Find their careers page ↗</a>
        <a class="btn sm ghost" href="https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(S.q)}&location=${encodeURIComponent(S.loc && S.loc !== 'Remote' ? S.loc + ', India' : 'India')}" target="_blank" rel="noopener">LinkedIn jobs ↗</a></div></article>` : '';
    $('#coGrid').innerHTML = none + r.companies.map(card).join('');
  };
  const sync = () => { history.replaceState(null, '', `#/companies?q=${encodeURIComponent(S.q)}&loc=${encodeURIComponent(S.loc)}`); };
  $('#coQ').addEventListener('input', e => { S.q = e.target.value.trim(); clearTimeout(t); t = setTimeout(() => { sync(); load(); }, 250); });
  $('#coLoc').onchange = e => { S.loc = e.target.value; store.set('oo.coLoc', S.loc); sync(); load(); };
  $('#coForm').onsubmit = e => { e.preventDefault(); load(); };
  $('#coGrid').onclick = e => { const b = e.target.closest('[data-co]'); if (b) openCompany(b.dataset.co, S.loc); };
  load();
}

async function openCompany(name, loc) {
  openModal(`<h2>${esc(name)}</h2><div class="spinner" style="margin:20px auto"></div>`, false, true);
  let r;
  try { r = await api(`/api/companies/jobs?name=${encodeURIComponent(name)}&loc=${encodeURIComponent(loc)}`); }
  catch (e) { $('#modalCard').innerHTML = `<button class="icon-btn x" data-close aria-label="Close">✕</button><p class="err">${esc(e.message)}</p>`; return; }
  const yoe = r.yoe;
  let fitsOnly = yoe != null;
  const draw = () => {
    const ok = j => j.fits !== false;
    const rows = r.jobs.filter(j => !fitsOnly || ok(j));
    $('#modalCard').innerHTML = `<button class="icon-btn x" data-close aria-label="Close">✕</button>
      <h2>${esc(name)} <small class="hint">· ${r.jobs.length} open in ${esc(loc || 'India')}</small></h2>
      ${yoe != null ? `<label class="switch inline"><input type="checkbox" id="coFits" ${fitsOnly ? 'checked' : ''}><span></span><div>Only jobs that fit my experience (${yoe} yrs) · ${r.jobs.filter(ok).length}</div></label>`
        : '<p class="hint">Sign in and add your resume to see your fit score for each job.</p>'}
      <div class="co-jobs">${rows.map(j => `<div class="co-job">
        <div style="min-width:0"><div class="jtitle">${esc(j.title)}</div><div class="jsub">${esc(j.location)}${j.posted ? ' · ' + ago(j.posted) : ''}</div>
          <div class="jtags">${expTag({ ...j, exp_ok: yoe == null ? null : ok(j) })}${j.skills.map(s => `<span class="chip">${esc(s)}</span>`).join('')}</div></div>
        ${j.score != null ? `<span class="pill" style="--t:${tierColor(j.score)}" title="Fit with your resume">${j.score}</span>` : ''}
        <a class="btn sm" href="${esc(j.url)}" target="_blank" rel="noopener">Apply ↗</a></div>`).join('') || '<p class="hint">None of these fit your experience. Untick the filter to see them all.</p>'}</div>`;
    $('#coFits')?.addEventListener('change', e => { fitsOnly = e.target.checked; draw(); });
  };
  draw();
}

/* ------------------------------------------------------------------ login page (email or Google) */
async function loadConfig() { if (!state.config) state.config = await api('/api/config').catch(() => ({ google: false })); return state.config; }
const googleBtn = label => `<a class="btn lg google-btn" href="/api/auth/google"><svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.8c4.3-4 6.9-9.9 6.9-17.2z"/><path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.8c-2.1 1.4-4.8 2.3-8.5 2.3-6.2 0-11.5-4.1-13.4-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>${label}</a>`;

async function renderLogin(q, kind) {
  Scene.setMode('app');
  if (state.me) { location.hash = '#/matches'; return; }
  const cfg = await loadConfig(), signup = kind === 'signup';
  view.innerHTML = `<div class="app wrap page-in" style="max-width:460px"><div class="panel narrow login-card">
    <h1 class="h-sm">${signup ? 'Create your free account' : 'Log in to OfferOrbit'}</h1>
    <p class="m">${signup ? 'Upload your resume and see jobs that fit your experience.' : 'Your matches, tracker and resume are waiting.'}</p>
    ${q?.get('error') === 'google' ? '<div class="warn" style="margin:0 0 14px">Google sign-in didn’t complete. Try again, or use your email below.</div>' : ''}
    ${cfg.google ? `${googleBtn('Continue with Google')}<div class="or"><span>or with email</span></div>` : ''}
    <form id="lpForm" class="stack-form">
      ${signup ? '<input class="input" name="name" placeholder="Your name" autocomplete="name">' : ''}
      <input class="input" name="email" type="email" placeholder="Email" required autocomplete="email">
      <input class="input" name="password" type="password" placeholder="Password${signup ? ' (8+ characters)' : ''}" required minlength="${signup ? 8 : 1}" autocomplete="${signup ? 'new-password' : 'current-password'}">
      <div class="err" id="lpErr"></div>
      <button class="btn primary lg" type="submit">${signup ? 'Create account' : 'Log in'}</button>
    </form>
    <div class="alt">${signup ? 'Already have an account? <a href="#/login">Log in</a>' : 'New here? <a href="#/signup">Create an account</a> · <a data-auth="forgot">Forgot password?</a>'}</div>
    ${signup ? '<p class="fine">By signing up you agree to our <a href="/legal#terms" target="_blank">terms</a> and <a href="/legal#privacy" target="_blank">privacy policy</a>.</p>' : ''}
  </div></div>`;
  $('#lpForm').onsubmit = async e => {
    e.preventDefault(); const btn = $('button[type=submit]', e.target); btn.disabled = true; $('#lpErr').textContent = '';
    try { await api(signup ? '/api/signup' : '/api/login', { method: 'POST', json: Object.fromEntries(new FormData(e.target)) }); await loadMe(); location.hash = '#/matches'; }
    catch (err) { $('#lpErr').textContent = err.message; btn.disabled = false; }
  };
}

/* ------------------------------------------------------------------ password reset + email verification */
function renderReset(q) {
  Scene.setMode('app');
  view.innerHTML = `<div class="app wrap page-in" style="max-width:460px"><div class="panel narrow">
    <h1 class="h-sm">Choose a new password</h1>
    <form id="rsForm" class="stack-form"><input class="input" name="password" type="password" minlength="8" required placeholder="New password (8+ characters)" autocomplete="new-password">
      <div class="err" id="rsErr"></div><button class="btn primary lg" type="submit">Save and log in</button></form></div></div>`;
  $('#rsForm').onsubmit = async e => {
    e.preventDefault(); const btn = $('button', e.target); btn.disabled = true;
    try { await api('/api/password/reset', { method: 'POST', json: { token: q.get('t') || '', password: e.target.password.value } });
      await loadMe(); toast('Password updated. You’re logged in.'); location.hash = '#/matches'; }
    catch (err) { $('#rsErr').textContent = err.message; btn.disabled = false; }
  };
}

async function renderVerify(q) {
  Scene.setMode('app');
  view.innerHTML = `<div class="app wrap page-in" style="max-width:460px"><div class="panel narrow" id="vf"><div class="spinner" style="margin:20px auto"></div></div></div>`;
  try { await api('/api/verify', { method: 'POST', json: { token: q.get('t') || '' } }); await loadMe();
    $('#vf').innerHTML = `<h1 class="h-sm">Email confirmed ✓</h1><p class="m">You’ll now get job alerts (with Pro) and can reset your password by email.</p><a class="btn primary" href="#/matches">Go to my matches</a>`; }
  catch (err) { $('#vf').innerHTML = `<h1 class="h-sm">That link didn’t work</h1><p class="m">${esc(err.message)}</p>${state.me ? '<a class="btn" href="#/settings">Send a new link from Settings</a>' : ''}`; }
}

/* ------------------------------------------------------------------ billing */
async function renderBilling() {
  Scene.setMode('app');
  await loadPlans();
  const me = state.me, until = me.pro_until ? new Date(me.pro_until * 1000) : null;
  view.innerHTML = `<div class="app wrap page-in">
    <div class="app-head"><div><h1>${me.pro ? 'You’re on <span class="grad-text">Pro</span>' : 'Go <span class="grad-text">Pro</span> while you’re applying'}</h1>
      <div class="sub">${me.pro ? `Active until ${until.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}, ${Math.ceil((me.pro_until - Date.now() / 1000) / 86400)} days left. Buying again adds to it.` : 'One-time payment. Pro runs for the days you buy and stops by itself. Nothing auto-renews.'}</div></div></div>
    ${state.plans.mode === 'demo' ? `<div class="warn" style="margin-bottom:22px"><b>Demo mode.</b> Razorpay keys aren’t set, so checkout simulates a successful payment. Don’t run this in production.</div>` : ''}
    ${state.plans.mode === 'disabled' ? `<div class="warn" style="margin-bottom:22px">Payments open very soon. Everything in the free plan works today.</div>` : ''}
    ${ordersHTML(me.orders || [])}
    ${pricingHTML()}
    ${historyHTML(me.payments)}
    <form class="code-form" id="codeForm">${state.coupon
      ? `<span>Code <b>${esc(state.coupon.code)}</b> applied: ${state.coupon.pct}% off${state.coupon.plans.length ? ' eligible plans' : ''}.</span><button class="btn sm ghost" type="button" id="codeOff">Remove</button>`
      : `<label for="code">Have a code?</label><input class="input" id="code" maxlength="24" placeholder="e.g. CU50" autocomplete="off"><button class="btn sm" type="submit">Apply</button><span class="err" id="codeErr"></span>`}</form>
    <div class="panel compare"><h3>Free vs Pro</h3><table class="tbl cmp"><thead><tr><th></th><th>Free</th><th>Pro</th></tr></thead><tbody>
      ${COMPARE(state.plans.limits)
        .map(([f, a, b]) => `<tr><td>${f}</td><td>${a}</td><td><b>${b}</b></td></tr>`).join('')}</tbody></table></div>
    <p class="hint" style="margin-top:22px">${state.plans.mode === 'upi' ? 'Pay by UPI from any app. We confirm each payment by hand, usually within a few hours.' : 'Payments are processed securely by Razorpay.'} See our <a href="/legal#refunds" style="color:var(--c)">refund policy</a>.</p>
  </div>`;
  $$('[data-plan]').forEach(b => b.onclick = () => checkout(b.dataset.plan));
  $$('[data-receipt]').forEach(b => b.onclick = () => openReceipt(me.payments[+b.dataset.receipt]));
  $('#codeForm').onsubmit = async e => {
    e.preventDefault();
    const c = await loadCoupon($('#code').value.trim().toUpperCase());
    if (state.coupon) { store.set('oo.code', state.coupon.code); toast(`${state.coupon.pct}% off applied`); renderBilling(); }
    else $('#codeErr').textContent = c?.message || 'That code didn’t work';
  };
  $('#codeOff')?.addEventListener('click', () => { store.set('oo.code', ''); state.coupon = null; renderBilling(); });
  reveals(); tiltify();
}

function ordersHTML(orders) {
  if (!orders.length) return '';
  const line = o => o.status === 'claimed' ? 'Checking your UPI payment. Pro switches on as soon as it’s confirmed, usually within a few hours. We’ll email you.'
    : o.status === 'rejected' ? 'We couldn’t find this payment. If money left your account, email <a href="mailto:offerorbit.support@gmail.com">offerorbit.support@gmail.com</a> with a screenshot.'
    : o.delivered && o.has_kit ? 'Delivered ✓ <a href="#/fix">Open your Resume Fix →</a>'
    : o.delivered ? 'Delivered ✓ Check your inbox (and spam) for your rewritten resume.'
    : `In progress. Your rewritten resume arrives by email by ${new Date((o.created + 172800) * 1000).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}.`;
  return `<div class="panel orders"><h3>Your orders</h3>${orders.map(o => `<div class="order-row">
    <div><b>${esc(o.plan_name)}</b> · ${inr(o.amount)}</div><p class="hint">${line(o)}</p></div>`).join('')}</div>`;
}

/* Direct UPI has no payment callback, so after someone sends their reference we check every few seconds until an
   admin confirms it, then switch the page to Pro without a reload. Resumes after a reload while an order is open. */
let payWatch = null;
function watchPayments() {
  if (payWatch) return;
  const started = Date.now();
  payWatch = setInterval(async () => {
    if (document.hidden) return;
    const pending = (state.me?.orders || []).filter(o => o.status === 'claimed');
    let r;
    try { r = await api('/api/billing/pending'); } catch { return; }
    const done = pending.filter(o => r.paid.includes(o.order_id)), refused = pending.filter(o => r.rejected.includes(o.order_id));
    if (done.length) { await afterPayment(done.some(o => o.service) ? 'resume_fix' : done[0].plan); route(); }
    else if (refused.length) { await loadMe(); toast('We couldn’t find your payment. Check your email for next steps.'); route(); }
    if (!r.claimed.length || Date.now() - started > 6 * 3600e3) { clearInterval(payWatch); payWatch = null; }
  }, 8000);
}

function loadQr() {
  return new Promise((res, rej) => {
    if (window.qrcode) return res();
    const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
    s.onload = res; s.onerror = () => rej(new Error('Could not load the QR code')); document.head.append(s);
  });
}

function openFixIntake() {
  if (!state.me.resume) {
    openModal(`<h2>Add your resume first</h2><p class="m">Resume Fix rewrites the resume you have now, so upload it (or build one) and come back.</p>
      <a class="btn primary lg" href="#/matches" data-close>Upload my resume</a>`);
    return;
  }
  openModal(`<h2>Resume Fix</h2><p class="m">${planPrice('resume_fix', '₹199')} · rewritten for your target role and emailed to <b>${esc(state.me.email)}</b> within 48 hours. Includes 30 days of Pro.</p>
    <form id="fixForm">
      <input class="input" name="role" required minlength="3" maxlength="120" placeholder="Role you’re applying for, e.g. SDE-1 / Frontend Developer">
      <textarea class="input" name="extra" rows="3" maxlength="450" placeholder="Anything else? Target companies or cities, projects to highlight, what you think is weak (optional)"></textarea>
      <p class="hint">We’ll work from <b>${esc(state.me.resume.filename)}</b>. Replace it on the Matches page first if it’s out of date.</p>
      <div class="err" id="fixErr"></div>
      <button class="btn primary lg" type="submit">Continue to payment</button>
    </form>`);
  $('#fixForm').onsubmit = e => {
    e.preventDefault();
    const f = new FormData(e.target), extra = f.get('extra').trim();
    checkout('resume_fix', `Role: ${f.get('role').trim()}${extra ? '\n' + extra : ''}`);
  };
}

async function openUpi(o) {
  const phone = matchMedia('(pointer: coarse)').matches;
  openModal(`<h2>Pay ${inr(o.amount)} by UPI</h2>
    <p class="m">${esc(o.plan_name)}. ${phone ? 'Tap the button to open your UPI app, or scan the QR from another phone.' : 'Scan with Google Pay, PhonePe, Paytm or any UPI app.'}</p>
    <div class="upi-box">
      <div class="upi-qr" id="upiQr" role="img" aria-label="UPI QR code for ${inr(o.amount)}"><div class="spinner"></div></div>
      ${phone ? `<a class="btn primary lg" href="${esc(o.upi_link)}">Pay with UPI app</a>` : ''}
      <p class="hint">Amount <b>${inr(o.amount)}</b> is filled in for you · order <b>${esc(o.ref)}</b></p>
    </div>
    <form id="utrForm">
      <label class="hint" for="utr">After paying, enter the 12-digit <b>UPI reference number</b> (UTR / UPI Ref No.) from your payment app’s receipt.</label>
      <input class="input" id="utr" name="utr" inputmode="numeric" autocomplete="off" required minlength="10" maxlength="30" placeholder="e.g. 412345678901">
      <div class="err" id="utrErr"></div>
      <button class="btn primary lg" type="submit">I’ve paid, confirm it</button>
    </form>`, false);
  $('#utrForm').onsubmit = async e => {
    e.preventDefault();
    const btn = $('button[type=submit]', e.target); btn.disabled = true; $('#utrErr').textContent = '';
    try {
      await api('/api/billing/upi/claim', { method: 'POST', json: { order_id: o.order_id, utr: $('#utr').value.replace(/\s/g, '') } });
      await loadMe();
      $('#modalCard').innerHTML = `<button class="icon-btn x" data-close aria-label="Close">✕</button><h2>Thanks, got it</h2>
        <p class="ok-note">We’re matching your payment now. ${o.plan_name.startsWith('Resume Fix') ? 'Once it’s confirmed, your Resume Fix starts and the rewrite reaches your inbox within 48 hours.' : 'Pro switches on as soon as it’s confirmed, usually within a few hours.'} We’ll email <b>${esc(state.me.email)}</b>.</p>
        <p class="hint waiting"><span class="live-dot"></span>This page updates by itself the moment it’s confirmed. You can keep using the site.</p>
        <button class="btn primary lg" data-close style="width:100%;margin-top:16px">Done</button>`;
      watchPayments();
      if (location.hash.startsWith('#/billing')) renderBilling();
    } catch (err) { $('#utrErr').textContent = err.message; btn.disabled = false; }
  };
  try {
    await loadQr();
    const qr = qrcode(0, 'M'); qr.addData(o.upi_link); qr.make();
    $('#upiQr').innerHTML = qr.createSvgTag(5, 2);
  } catch { $('#upiQr').innerHTML = '<p class="hint">QR didn’t load. Pay to the UPI ID below instead.</p>'; }
}

function loadRazorpay() {
  return new Promise((res, rej) => {
    if (window.Razorpay) return res();
    const s = document.createElement('script'); s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = res; s.onerror = () => rej(new Error('Could not load Razorpay checkout')); document.head.append(s);
  });
}

/* What a payment bought, shown right after it goes through: the end date and the perks, so nobody has to guess. */
const fmtDate = ts => new Date(ts * 1000).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const proBase = () => Math.max(Date.now() / 1000, state.me?.pro_until || 0);  // buying again adds on to what's left
async function afterPayment(plan) {
  const before = state.me?.pro_until || 0, now = Date.now() / 1000;
  await loadMe();
  const me = state.me, service = plan === 'resume_fix';
  const days = Math.max(1, Math.round((me.pro_until - Math.max(before, now)) / 86400)), stacked = before > now;
  openModal(`<h2>${service ? 'Paid. Your Resume Fix is underway' : 'You’re on Pro'}</h2>
    <p class="m">Pro is active until <b>${fmtDate(me.pro_until)}</b>: ${days} days${stacked ? ', added to the days you already had' : ''}. It doesn’t renew by itself.</p>
    ${service ? `<p class="m">Your rewritten resume arrives by email by <b>${new Date(Date.now() + 172800e3).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</b>, and shows up under Resume Fix here.</p>` : ''}
    <h3 class="perk-h">Unlocked now</h3>
    <ul class="perk-list">${PLAN_FEATURES(state.plans?.limits).map(f => `<li>${esc(f)}</li>`).join('')}</ul>
    <div class="ob-actions"><a class="btn primary" href="#/matches" data-close>See all my matches</a><a class="btn" href="#/billing" data-close>Receipt</a></div>`, false);
  if (window.confetti) confetti({ particleCount: 140, spread: 75, origin: { y: .65 } });
}

function historyHTML(pays) {
  if (!pays?.length) return '';
  return `<div class="panel orders"><h3>Payment history</h3><div class="tbl-wrap"><table class="tbl pay-tbl"><thead><tr><th>Date</th><th>Plan</th><th>Amount</th><th>Pro valid till</th><th></th></tr></thead><tbody>
    ${pays.map((x, i) => `<tr><td>${fmtDate(x.paid_at)}</td><td>${esc(x.plan_name)}</td><td>${inr(x.amount)}${x.status === 'test_paid' ? ' <span class="tagx">test</span>' : ''}</td>
      <td>${x.valid_until ? fmtDate(x.valid_until) : '–'}</td><td><button class="linkish" data-receipt="${i}">Receipt</button></td></tr>`).join('')}</tbody></table></div></div>`;
}
function openReceipt(x) {
  const me = state.me, w = open('', '_blank');
  if (!w) return toast('Allow pop-ups to see the receipt');
  const row = (k, v) => `<tr><td>${k}</td><td>${v}</td></tr>`;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>OfferOrbit receipt ${esc(x.ref)}</title>
    <style>body{font:15px/1.5 system-ui,-apple-system,Arial,sans-serif;color:#16140f;max-width:640px;margin:40px auto;padding:0 20px}
    h1{font-size:22px;margin:0 0 4px}.m{color:#5c5a50;margin:0}table{width:100%;border-collapse:collapse;margin:24px 0}
    td{padding:10px 0;border-bottom:1px solid #e6e2d7;vertical-align:top}td:last-child{text-align:right;font-weight:600}
    button{font:inherit;padding:8px 16px;border-radius:8px;border:1px solid #16140f;background:#16140f;color:#fff;cursor:pointer}@media print{button{display:none}}</style></head><body>
    <h1>OfferOrbit · payment receipt</h1><p class="m">offerorbit.vercel.app · offerorbit.support@gmail.com</p>
    <table>${row('Billed to', `${esc(me.name || '')}<br>${esc(me.email)}`)}${row('Receipt no.', esc(x.ref))}${row('Date', fmtDate(x.paid_at))}
      ${row('Plan', esc(x.plan_name))}${row('Validity', `${x.days} days${x.valid_until ? ` · Pro until ${fmtDate(x.valid_until)}` : ''}`)}
      ${row('Paid with', esc(x.method) + (x.utr ? ` · UTR ${esc(x.utr)}` : ''))}${row('Amount', inr(x.amount))}</table>
    <p class="m">One-time payment. Nothing renews automatically. Refund policy: offerorbit.vercel.app/legal#refunds</p>
    <p style="margin-top:22px"><button onclick="print()">Print or save as PDF</button></p></body></html>`);
  w.document.close();
}

async function checkout(plan, notes) {
  if (!state.me) return openAuth('signup');
  if (plan === 'resume_fix' && notes === undefined) return openFixIntake();
  try {
    const o = await api('/api/billing/order', { method: 'POST', json: { plan, notes: notes || '', coupon: couponFor(plan)?.code || '' } });
    if (o.mode === 'upi') return openUpi(o);
    if (o.mode === 'free') {
      closeModal(); await afterPayment(plan); route();
      return;
    }
    const done = async resp => {
      await api('/api/billing/verify', { method: 'POST', json: resp });
      await afterPayment(plan); route();
    };
    if (o.mode === 'demo') {
      openModal(`<h2>Demo checkout</h2><p class="m">${esc(o.plan_name)} · ${inr(o.amount)}<br>No real money moves in demo mode.</p>
        <button class="btn primary lg" id="demoPay" style="width:100%">Simulate successful payment</button>`);
      $('#demoPay').onclick = async () => { closeModal(); await done({ razorpay_order_id: o.order_id, razorpay_payment_id: 'demo', razorpay_signature: 'demo' }); };
      return;
    }
    await loadRazorpay();
    new Razorpay({
      key: o.key_id, amount: o.amount, currency: o.currency, order_id: o.order_id,
      name: 'OfferOrbit', description: o.plan_name, prefill: { email: o.email, name: o.name },
      theme: { color: '#2342e0' },
      handler: resp => done(resp).catch(e => toast(e.message)),
    }).open();
  } catch (e) {
    if (e.status === 401) openAuth('login');
    else if (e.status === 400 && /code/i.test(e.message)) { toast(e.message); store.set('oo.code', ''); state.coupon = null; }
    else if (e.status === 503) openModal(`<h2>Payments open very soon</h2><p class="m">We’re finishing payment setup. Everything on the free plan works today, and Pro will be available shortly.</p><button class="btn primary" data-close>Got it</button>`);
    else toast(e.message);
  }
}

/* ------------------------------------------------------------------ settings */
function renderSettings() {
  Scene.setMode('app');
  if (!state.plans) { loadPlans().then(renderSettings); return; }  // the plan panel quotes the live free-match limit
  const me = state.me, yr = new Date().getFullYear();
  const years = Array.from({ length: 12 }, (_, i) => yr - 6 + i);
  view.innerHTML = `<div class="app wrap page-in" style="max-width:760px">
    <div class="app-head"><div><h1>Account</h1><div class="sub">${esc(me.email)} ${me.verified ? '<span class="tagx ok">✓ confirmed</span>' : me.features?.email ? '<span class="tagx bad">not confirmed</span>' : ''}</div></div></div>
    <div class="settings">
      <form class="panel" id="setForm"><h3>Profile</h3>
        <div class="field"><label>Name</label><input class="input" name="name" value="${esc(me.name || '')}" maxlength="100"></div>
        <div class="two">
          <div class="field"><label>Graduation year (batch)</label><select class="input" name="grad_year"><option value="">Not set</option>${years.map(y => `<option ${me.grad_year === y ? 'selected' : ''}>${y}</option>`).join('')}</select>
            <span class="hint">Used to show which jobs are open to your batch.</span></div>
          <div class="field"><label>Years of work experience</label><input class="input" name="yoe" type="number" step="0.5" min="0" max="40" value="${me.yoe ?? 0}">
            <span class="hint">Internships don’t count. Freshers: 0.</span></div>
        </div>
        <label class="switch"><input type="checkbox" name="alerts" ${me.alerts ? 'checked' : ''}><span></span>
          <div><b>Email me new 70+ matches</b><div class="hint">${!me.pro ? 'Job alerts are part of Pro.' : me.features?.email && !me.verified ? 'Confirm your email to start receiving them.' : 'Sent after each refresh, at most twice a day.'}</div></div></label>
        <button class="btn primary" type="submit">Save</button>
      </form>
      <div class="panel"><h3>Roles you want</h3><p class="m" id="myRoles">${(me.prefs?.roles || []).length ? 'Loading…' : 'Every role. Pick some to see those jobs first.'}</p>
        <button class="btn sm" id="setRoles" type="button">Change roles</button></div>
      <div class="panel plan-panel ${me.pro ? 'is-pro' : ''}"><h3>Your plan · ${me.pro ? '<span class="pro-pill">PRO</span>' : 'Free'}</h3>
        <p class="m">${me.pro ? `Pro until ${new Date(me.pro_until * 1000).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })} · ${Math.ceil((me.pro_until - Date.now() / 1000) / 86400)} days left.` : me.pro_until ? `Your Pro ended on ${fmtDate(me.pro_until)}. You’re on the free plan.` : 'You’re on the free plan.'}</p>
        <ul class="entitle">${COMPARE({ ...me.limits, free_matches: state.plans?.limits?.free_matches }).map(([f, a, b]) => {
          const yours = me.pro ? b : a, locked = !me.pro && (a === '–' || a !== b && a !== '✓');
          return `<li class="${a === '–' && !me.pro ? 'off' : ''}"><span>${esc(f)}</span><b>${esc(yours === '✓' ? 'Included' : yours === '–' ? 'Pro only' : yours)}</b>${locked ? '<i class="lock-chip">Pro: ' + esc(b === '✓' ? 'included' : b) + '</i>' : ''}</li>`; }).join('')}</ul>
        <a class="btn sm ${me.pro ? '' : 'primary'}" href="#/billing">${me.pro ? 'Extend Pro' : 'Upgrade to Pro'}</a></div>
      ${me.features?.email && !me.verified ? `<div class="panel"><h3>Email</h3><p class="m">Confirm your email to get alerts and reset your password if you forget it.</p><button class="btn sm" id="sendVerify">Send confirmation link</button></div>` : ''}
      <form class="panel" id="pwForm"><h3>Change password</h3>
        <div class="two"><input class="input" type="password" name="current" placeholder="Current password" required autocomplete="current-password">
          <input class="input" type="password" name="password" placeholder="New password (8+)" minlength="8" required autocomplete="new-password"></div>
        <div class="err" id="pwErr"></div><button class="btn" type="submit">Update password</button>
      </form>
      <div class="panel mobile-only"><button class="btn" id="logout2">Log out</button></div>
    </div></div>`;
  $('#setForm').onsubmit = async e => {
    e.preventDefault(); const f = new FormData(e.target);
    try {
      await api('/api/settings', { method: 'PATCH', json: { name: f.get('name'), yoe: +f.get('yoe') || 0, grad_year: f.get('grad_year') ? +f.get('grad_year') : null, alerts: f.get('alerts') === 'on', prefs: me.prefs || {} } });
      await loadMe(); toast('Saved');
    } catch (err) { toast(err.message); }
  };
  const showRoles = () => loadRoles().then(all => { const mine = state.me.prefs?.roles || [], el = $('#myRoles'); if (!el) return;
    el.innerHTML = mine.length ? all.filter(r => mine.includes(r.id)).map(r => `<span class="role-chip">${esc(r.label)}</span>`).join(' ') : 'Every role. Pick some to see those jobs first.'; });
  showRoles();
  $('#setRoles').onclick = () => openRoles(showRoles);
  $('#pwForm').onsubmit = async e => {
    e.preventDefault(); $('#pwErr').textContent = '';
    try { await api('/api/password/change', { method: 'POST', json: Object.fromEntries(new FormData(e.target)) }); e.target.reset(); toast('Password updated. Other devices were logged out.'); }
    catch (err) { $('#pwErr').textContent = err.message; }
  };
  $('#sendVerify')?.addEventListener('click', async e => { e.target.disabled = true; try { await api('/api/verify/send', { method: 'POST' }); toast('Sent. Check your inbox.'); } catch (err) { toast(err.message); e.target.disabled = false; } });
  $('#logout2').onclick = async () => { await api('/api/logout', { method: 'POST' }); state.me = null; location.hash = '#/'; renderNav(); };
}

/* ------------------------------------------------------------------ admin dashboard */
const fmtINR = paise => '₹' + Math.round(paise / 100).toLocaleString('en-IN');
const fmtN = n => (n || 0).toLocaleString('en-IN');
const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 + '%' : '–';

async function renderAdmin(days = 30) {
  Scene.setMode('app');
  if (!state.me?.admin) { location.hash = '#/matches'; return; }
  view.innerHTML = `<div class="app wrap page-in"><div class="spinner"></div></div>`;
  let d, q;
  try { [d, q] = await Promise.all([api('/api/admin/stats?days=' + days), api('/api/admin/orders')]); } catch (e) { return authFail(e); }
  const P = d.period, T = d.today, F = d.first_uploaders;
  const funnel = [['Visitors', P.visitors], ['Signed up', P.signups], ['Added a resume', P.uploads], ['Applied to a job', P.applied], ['Started checkout', P.checkouts], ['Paid', P.buyers]];
  const table = (rows, cols) => rows.length
    ? `<table class="tbl"><thead><tr>${cols.map(c => `<th${c[2] ? ' class="num"' : ''}>${c[0]}</th>`).join('')}</tr></thead>
       <tbody>${rows.map(r => `<tr>${cols.map(c => `<td${c[2] ? ' class="num"' : ''}>${c[1](r)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    : '<p class="hint">No data yet.</p>';
  const when = ts => new Date(ts * 1000).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  view.innerHTML = `<div class="app wrap page-in">
    <div class="app-head"><div><h1>Dashboard</h1><div class="sub">${fmtN(d.totals.users)} users · ${fmtN(d.totals.pro)} on Pro · ${fmtINR(d.totals.revenue)} lifetime revenue</div></div>
      <div class="right"><div class="tabs" id="range">${[7, 30, 90].map(n => `<button data-d="${n}" class="${n === days ? 'on' : ''}">${n} days</button>`).join('')}</div></div></div>

    <section class="panel queue"><h3>Needs you · ${q.orders.length}</h3>
      ${q.orders.length ? q.orders.map(o => `<div class="qrow">
        <div style="min-width:0"><b>${esc(o.email)}</b> · ${esc(o.plan_name)} · ${fmtINR(o.amount)} <span class="hint">${when(o.created)}</span>
          <div class="hint">${o.status === 'claimed' ? `UTR <code>${esc(o.payment_id)}</code>. Find it in your bank app before approving.` : `Paid. Deliver by ${when(o.created + 172800)}.`}</div>
          ${o.notes ? `<div class="qnote">${esc(o.notes)}</div>` : ''}</div>
        <div class="qact">${o.status === 'claimed'
          ? `<button class="btn sm primary" data-q="approve" data-o="${esc(o.order_id)}">Approve</button><button class="btn sm ghost" data-q="reject" data-o="${esc(o.order_id)}">Not received</button>`
          : `<button class="btn sm primary" data-kit="${esc(o.order_id)}">Prepare delivery</button><button class="btn sm" data-resume="${o.user_id}">Copy resume</button><button class="btn sm ghost" data-q="delivered" data-o="${esc(o.order_id)}">Mark delivered</button>`}</div>
      </div>`).join('') : '<p class="hint">Nothing waiting on you.</p>'}
      <p class="hint" style="margin:10px 0 0">Payments: <b>${esc(q.mode)}</b>${q.mode === 'upi' ? ` to <b>${esc(q.upi_id)}</b>` : ''}.</p>
      <details class="grant"><summary>Give someone Pro (college offer, cash sale, goodwill)</summary>
        <form id="grantForm" class="grant-form">
          <input class="input" name="email" type="email" required placeholder="Their account email">
          <input class="input" name="days" type="number" min="1" max="400" value="30" required aria-label="Days">
          <input class="input" name="note" maxlength="300" placeholder="Why, e.g. CU batch free month">
          <button class="btn primary" type="submit">Grant Pro</button>
        </form></details>
    </section>
    <section class="panel coupons" id="coupons"></section>

    <div class="tiles">
      ${[['Visitors', fmtN(P.visitors), `${fmtN(T.visitors)} today`],
         ['Signups', fmtN(P.signups), `${pct(P.signups, P.visitors)} of visitors`],
         ['First 50 uploaders who paid', `${F.paid} / ${F.of}`, F.of < F.target ? `${F.target - F.of} more uploads to a full read` : F.paid ? `${pct(F.paid, F.of)} paid` : '0 of 50: change the offer'],
         ['Revenue', fmtINR(P.revenue), `${fmtN(P.buyers)} paying · ${fmtINR(T.revenue)} today`]]
        .map(([l, v, s]) => `<div class="tile"><span>${l}</span><b>${v}</b><small>${s}</small></div>`).join('')}
    </div>

    <div class="charts">
      <figure class="chart-card"><figcaption>Daily visitors</figcaption><div class="chart" data-k="visitors"></div></figure>
      <figure class="chart-card"><figcaption>Daily signups</figcaption><div class="chart" data-k="signups"></div></figure>
      <figure class="chart-card"><figcaption>Daily revenue</figcaption><div class="chart" data-k="revenue" data-money="1"></div></figure>
    </div>

    <div class="admin-grid">
      <section class="panel"><h3>Conversion funnel · last ${days} days</h3>
        <div class="funnel">${funnel.map(([l, v], i) => `<div class="frow"><span>${l}</span>
          <div class="ftrack"><div class="ffill" style="width:${funnel[0][1] ? Math.max(2, v / funnel[0][1] * 100) : 0}%"></div></div>
          <b>${fmtN(v)}</b><small>${i ? pct(v, funnel[i - 1][1]) : ''}</small></div>`).join('')}</div>
        <p class="hint" style="margin:12px 0 0">The % on each step is conversion from the step above. The biggest drop is where to focus.</p></section>
      <section class="panel"><h3>Where visitors come from</h3>
        ${table(d.referrers, [['Referrer', r => esc(r.name)], ['Visitors', r => fmtN(r.visitors), 1]])}
        <h3 style="margin-top:18px">Campaigns (utm_source)</h3>
        ${table(d.campaigns, [['Campaign', r => esc(r.name)], ['Visitors', r => fmtN(r.visitors), 1]])}</section>
      <section class="panel"><h3>Recent payments</h3>
        ${table(d.payments, [['When', r => when(r.created)], ['Customer', r => esc(r.email)], ['Plan', r => esc(r.plan)],
          ['Status', r => `<span class="st ${r.status === 'paid' ? 'ok' : ''}">${r.status === 'paid' ? '● Paid' : '○ ' + esc(r.status)}</span>`], ['Amount', r => fmtINR(r.amount), 1]])}</section>
      <section class="panel"><h3>Newest users</h3>
        ${table(d.recent_users, [['Email', r => esc(r.email)], ['Joined', r => when(r.created)], ['Plan', r => r.pro_until * 1000 > Date.now() ? 'Pro' : 'Free']])}
        <h3 style="margin-top:18px">Most searched companies</h3>
        ${table(d.company_searches || [], [['Search', r => esc(r.name)], ['Times', r => fmtN(r.n), 1]])}
        <p class="hint" style="margin:6px 0 0">Ones we don’t track yet are worth adding to <code>config.json</code>.</p>
        <h3 style="margin-top:18px">Top pages</h3>
        ${table(d.pages, [['Page', r => esc(r.name)], ['Visitors', r => fmtN(r.visitors), 1]])}</section>
    </div>
    <p class="hint" style="margin-top:20px">Card and UPI settlements, refunds and payouts live in your Razorpay dashboard. Heatmaps and session recordings are in Microsoft Clarity once <code>CLARITY_ID</code> is set.</p>
  </div>`;

  $('#range').onclick = e => { const b = e.target.closest('button'); if (b) renderAdmin(+b.dataset.d); };
  $('.queue').onclick = async e => {
    const b = e.target.closest('[data-q], [data-resume], [data-kit]'); if (!b) return;
    if (b.dataset.kit) return openKit(b.dataset.kit, () => renderAdmin(days));
    if (b.dataset.resume) {
      try { const r = await api(`/api/admin/users/${b.dataset.resume}/resume`); await navigator.clipboard.writeText(r.text); toast(`Copied ${r.filename}`); }
      catch (err) { toast(err.message || 'Copy failed'); }
      return;
    }
    const verb = { approve: 'Approve this payment and switch on Pro?', reject: 'Mark as not received? They get an email asking for a screenshot.', delivered: 'Mark as delivered?' }[b.dataset.q];
    if (!confirm(verb)) return;
    b.disabled = true;
    try { await api(`/api/admin/orders/${encodeURIComponent(b.dataset.o)}/${b.dataset.q}`, { method: 'POST' }); toast('Done'); renderAdmin(days); }
    catch (err) { toast(err.message); b.disabled = false; }
  };
  $('#grantForm').onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    try { await api('/api/admin/grant', { method: 'POST', json: { ...f, days: +f.days } }); toast(`Gave ${f.email} ${f.days} days of Pro`); e.target.reset(); }
    catch (err) { toast(err.message); }
  };
  $$('.chart').forEach(el => barChart(el, d.series, el.dataset.k, el.dataset.money ? fmtINR : fmtN));
  drawCoupons();
  // Keep "Needs you" current without a reload: a new UPI claim or Resume Fix order shows up within 20 seconds.
  clearInterval(adminWatch);
  const seen = q.orders.map(o => o.order_id + o.status).join();
  adminWatch = setInterval(async () => {
    if (!location.hash.startsWith('#/admin')) return clearInterval(adminWatch);
    if (document.hidden || !$('#modal').hidden || document.activeElement?.closest('form')) return;
    const now = await api('/api/admin/orders').catch(() => null);
    if (now && now.orders.map(o => o.order_id + o.status).join() !== seen) {
      const added = now.orders.length - q.orders.length;
      toast(added > 0 ? `${added} new ${added === 1 ? 'payment or order needs' : 'payments or orders need'} you` : 'Queue updated');
      renderAdmin(days);
    }
  }, 20000);
}
let adminWatch;

async function drawCoupons() {
  const el = $('#coupons'); if (!el) return;
  const { coupons, plans } = await api('/api/admin/coupons').catch(() => ({ coupons: [], plans: [] }));
  const link = c => `${location.origin}/?code=${encodeURIComponent(c)}&utm_source=code_${encodeURIComponent(c.toLowerCase())}`;
  const live = c => !c.expires || c.expires * 1000 > Date.now();
  el.innerHTML = `<h3>Coupon codes</h3>
    ${coupons.length ? `<table class="tbl"><thead><tr><th>Code</th><th class="num">Off</th><th class="num">Used</th><th>Plans</th><th>Expires</th><th></th></tr></thead><tbody>
      ${coupons.map(c => `<tr class="${live(c) ? '' : 'dead'}"><td><b>${esc(c.code)}</b>${c.note ? `<div class="hint">${esc(c.note)}</div>` : ''}</td><td class="num">${c.pct}%</td>
        <td class="num">${c.used}${c.max_uses ? ' / ' + c.max_uses : ''}</td><td>${esc(c.plans || 'all')}</td>
        <td>${c.expires ? new Date(c.expires * 1000).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : 'never'}</td>
        <td>${live(c) ? `<button class="btn sm ghost" data-link="${esc(link(c.code))}">Copy link</button><button class="btn sm ghost" data-end="${esc(c.code)}">End</button>` : 'ended'}</td></tr>`).join('')}</tbody></table>`
      : '<p class="hint">No codes yet. A code in a WhatsApp link (e.g. <code>?code=CU50</code>) shows the discounted price as soon as someone opens it.</p>'}
    <form class="coupon-form" id="couponForm">
      <input class="input" name="code" required pattern="[A-Za-z0-9-]{3,24}" placeholder="CODE, e.g. CU50" aria-label="Code">
      <input class="input" name="pct" type="number" min="1" max="100" value="50" required aria-label="Percent off" title="% off (100 = free)">
      <input class="input" name="max_uses" type="number" min="0" value="50" aria-label="Max uses" title="Max uses (0 = unlimited)">
      <input class="input" name="days" type="number" min="0" step="1" value="7" aria-label="Days valid" title="Days valid (0 = forever)">
      <select class="input" name="plans" aria-label="Plans"><option value="">All plans</option>${plans.map(p => `<option>${esc(p)}</option>`).join('')}</select>
      <input class="input" name="note" maxlength="200" placeholder="Note, e.g. CU WhatsApp launch">
      <button class="btn primary" type="submit">Create</button>
    </form>
    <p class="hint" style="margin:8px 0 0">% off · max uses (0 = unlimited) · days valid (0 = forever). 100% off unlocks without payment, so cap its uses.</p>`;
  $('#couponForm').onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    try {
      await api('/api/admin/coupons', { method: 'POST', json: { code: f.code, pct: +f.pct, max_uses: +f.max_uses || 0, days: +f.days || 0, plans: f.plans ? [f.plans] : [], note: f.note } });
      toast(`Created ${f.code.toUpperCase()}`); drawCoupons();
    } catch (err) { toast(err.message); }
  };
  el.onclick = async e => {
    const l = e.target.closest('[data-link]'), x = e.target.closest('[data-end]');
    if (l) navigator.clipboard?.writeText(l.dataset.link).then(() => toast('Link copied. Paste it in your group.'), () => {});
    if (x && confirm(`End ${x.dataset.end} now?`)) { await api('/api/admin/coupons/' + encodeURIComponent(x.dataset.end), { method: 'DELETE' }); drawCoupons(); }
  };
}

/* Resume Fix delivery: shortlist + rewrite + referrals, reviewed here, then delivered with one click. */
async function openKit(orderId, after) {
  openModal(`<h2>Preparing delivery…</h2><p class="m">Picking jobs and rewriting the resume. The AI rewrite can take up to a minute.</p><div class="spinner" style="margin:20px auto"></div>`, false, true);
  let k;
  try { k = await api(`/api/admin/orders/${encodeURIComponent(orderId)}/kit`, { method: 'POST' }); }
  catch (err) { $('#modalCard').innerHTML = `<button class="icon-btn x" data-close aria-label="Close">✕</button><h2>Couldn’t prepare it</h2><p class="err">${esc(err.message)}</p>`; return; }
  const draw = () => {
    const card = $('#modalCard');
    card.innerHTML = `<button class="icon-btn x" data-close aria-label="Close">✕</button>
      <h2>Resume Fix delivery</h2>
      ${k.error ? `<div class="warn">${esc(k.error)}</div>` : ''}
      ${k.resume ? `<div class="kit-grid"><div class="kit-sheet"><div class="sheet" id="kitSheet"><div class="sheet-inner" id="kitInner">${resumeHTML({ ...blankResume(), ...k.resume })}</div></div></div>
          <div>${k.changes?.length ? `<h4>Changes</h4><ul class="why-list">${k.changes.map(c => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}
            ${k.to_fill_in?.length ? `<h4>Asks the customer to fill in</h4><ul class="why-list">${k.to_fill_in.map(c => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}</div></div>
          <details class="grant"><summary>Edit the resume JSON</summary><textarea class="input mono" id="kitJson" rows="12">${esc(JSON.stringify(k.resume, null, 2))}</textarea>
            <button class="btn sm" id="kitJsonSave" style="margin-top:8px">Save JSON</button></details>`
        : `<div class="panel kit-paste"><p><b>No AI key on the server</b>, so do the rewrite in any chat assistant: copy the prompt, paste it there, then paste its JSON reply here.</p>
            <button class="btn sm" id="kitPrompt">Copy prompt</button>
            <textarea class="input mono" id="kitPasted" rows="6" placeholder="Paste the JSON reply here"></textarea>
            <button class="btn sm primary" id="kitUse">Use this rewrite</button></div>`}
      <p class="hint">${k.shortlist.length} jobs shortlisted (${esc(k.shortlist.slice(0, 3).map(j => j.company).join(', '))}…) · ${k.referrals.length} referral messages${k.ai ? '' : ' (templates)'}</p>
      <label class="hint" for="kitNote">Personal note to the customer (optional, shown at the top of their page)</label>
      <textarea class="input" id="kitNote" rows="3" placeholder="Hi! I moved your projects above the internship because…">${esc(k.note || '')}</textarea>
      <div class="err" id="kitErr"></div>
      <button class="btn primary lg" id="kitSend" ${k.resume ? '' : 'disabled title="Add the rewrite first"'}>Deliver & email the customer</button>`;
    const sh = $('#kitSheet'); if (sh) requestAnimationFrame(() => $('#kitInner').style.transform = `scale(${sh.clientWidth / 794})`);
    const save = async body => { try { k = await api(`/api/admin/orders/${encodeURIComponent(orderId)}/kit`, { method: 'PUT', json: { note: $('#kitNote').value, ...body } }); return true; } catch (err) { $('#kitErr').textContent = err.message; return false; } };
    $('#kitPrompt')?.addEventListener('click', () => navigator.clipboard.writeText(k.prompt).then(() => toast('Prompt copied'), () => toast('Copy failed')));
    $('#kitUse')?.addEventListener('click', async () => { if (await save({ pasted: $('#kitPasted').value })) draw(); });
    $('#kitJsonSave')?.addEventListener('click', async () => {
      let r; try { r = JSON.parse($('#kitJson').value); } catch { $('#kitErr').textContent = 'That isn’t valid JSON'; return; }
      if (await save({ resume: r })) { toast('Saved'); draw(); }
    });
    $('#kitSend').onclick = async e => {
      e.target.disabled = true;
      if (!await save({})) { e.target.disabled = false; return; }
      try { await api(`/api/admin/orders/${encodeURIComponent(orderId)}/delivered`, { method: 'POST' }); closeModal(); toast('Delivered. It’s on their Resume Fix page (and in their inbox if email is on).'); after(); }
      catch (err) { $('#kitErr').textContent = err.message; e.target.disabled = false; }
    };
  };
  draw();
}

/* Single-series bar chart: thin bars, rounded data-ends, recessive grid, hover tooltip. */
function barChart(el, series, key, fmt) {
  const W = Math.max(280, Math.round(el.clientWidth || 640)), H = 190, L = 44, B = 24, T = 10, R = 6;
  const vals = series.map(s => s[key] || 0), max = Math.max(1, ...vals);
  const nice = (() => { const m = Math.pow(10, Math.floor(Math.log10(max))); return Math.ceil(max / m) * m; })();
  const n = series.length, slot = (W - L - R) / n, bw = Math.max(2, Math.min(18, slot - 2));
  const y = v => H - B - (v / nice) * (H - B - T);
  const ticks = [0, nice / 2, nice];
  const bar = (v, i) => {
    const x = L + i * slot + (slot - bw) / 2, top = y(v), h = H - B - top;
    if (v <= 0) return '';
    const r = Math.min(4, bw / 2, h);
    return `<path d="M${x},${H - B}V${top + r}q0,-${r} ${r},-${r}h${bw - 2 * r}q${r},0 ${r},${r}V${H - B}Z"/>`;
  };
  const step = Math.ceil(n / 6);
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(key)} per day">
    ${ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" class="grid"/><text x="${L - 8}" y="${y(t) + 4}" class="ax" text-anchor="end">${fmt(t)}</text>`).join('')}
    <g class="bars">${vals.map(bar).join('')}</g>
    ${series.map((s, i) => i % step === 0 || i === n - 1 ? `<text x="${L + i * slot + slot / 2}" y="${H - 6}" class="ax" text-anchor="middle">${s.date.slice(8)}/${s.date.slice(5, 7)}</text>` : '').join('')}
    <g class="hits">${series.map((s, i) => `<rect x="${L + i * slot}" y="${T}" width="${slot}" height="${H - B - T}" data-i="${i}"/>`).join('')}</g>
  </svg><div class="tip" hidden></div>`;
  const tip = $('.tip', el), svg = $('svg', el);
  svg.addEventListener('pointermove', e => {
    const r = e.target.closest('rect'); if (!r) return;
    const s = series[+r.dataset.i];
    $$('.hits rect', el).forEach(x => x.classList.toggle('on', x === r));
    tip.hidden = false;
    tip.innerHTML = `<b>${fmt(s[key] || 0)}</b><span>${new Date(s.date).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</span>`;
    const box = el.getBoundingClientRect();
    tip.style.left = Math.min(box.width - 120, Math.max(0, e.clientX - box.left + 12)) + 'px';
    tip.style.top = Math.max(0, e.clientY - box.top - 46) + 'px';
  });
  svg.addEventListener('pointerleave', () => { tip.hidden = true; $$('.hits rect', el).forEach(x => x.classList.remove('on')); });
}

/* ------------------------------------------------------------------ router */
const PRIVATE = { '#/matches': renderMatches, '#/tracker': renderTracker, '#/builder': renderBuilder, '#/billing': renderBilling,
                  '#/settings': renderSettings, '#/admin': () => renderAdmin(), '#/fix': renderFix };
const PUBLIC = { '#/drives': renderDrives, '#/reset': renderReset, '#/verify': renderVerify, '#/companies': renderCompanies,
                 '#/login': q => renderLogin(q, 'login'), '#/signup': q => renderLogin(q, 'signup') };
async function route() {
  const h = location.hash || '#/';
  const [path, qs = ''] = h.split('?');
  const base = path.split('#').slice(0, 2).join('#');
  renderNav();
  trackView();
  view.onkeydown = view.onchange = view.onfocusout = view.onclick = null;  // page-level handlers belong to the page being left
  $('#detail')?.classList.remove('open');
  if (PUBLIC[base]) { scrollTo(0, 0); return PUBLIC[base](new URLSearchParams(qs)); }
  if (PRIVATE[base]) {
    if (!state.me) { location.hash = '#/'; openAuth('login'); return; }
    scrollTo(0, 0); return PRIVATE[base]();
  }
  if (!$('.hero')) await renderLanding();
  const anchor = path.slice(2).startsWith('#') ? path.slice(3) : '';
  if (anchor) $('#' + anchor)?.scrollIntoView({ behavior: 'smooth' }); else if (h === '#/') scrollTo({ top: 0, behavior: 'smooth' });
}
addEventListener('hashchange', route);

(async () => {
  await Promise.all([loadMe(), loadConfig()]);
  if ((state.me?.orders || []).some(o => o.status === 'claimed')) watchPayments();
  if (state.me && (!location.hash || location.hash === '#/')) location.hash = '#/matches';
  route();
})();
})();
