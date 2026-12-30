/* Offerava frontend: hash router + views. No build step. */
(() => {
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// where people write to us: the server's SUPPORT_EMAIL setting
const support = () => state.config?.support || 'support@offerava.com';
const supportLink = () => `<a href="mailto:${esc(support())}">${esc(support())}</a>`;
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
// The address follows a search as it's typed. Safari throws after 100 changes in half a minute, and that must not take the search down.
const putUrl = u => { try { history.replaceState(null, '', u); } catch { } };
const fine = matchMedia('(pointer: fine)').matches;
const view = $('#view');
const inr = paise => '₹' + (paise / 100).toLocaleString('en-US');
// Prices as people read them: $12, or $8.50. Rupees only for the retired India plans (orders from before the switch).
const money = (amt, cur = 'USD') => cur === 'INR' ? inr(amt)
  : '$' + (amt / 100).toLocaleString('en-US', { minimumFractionDigits: amt % 100 ? 2 : 0, maximumFractionDigits: 2 });
const perDayOf = (amt, days) => { const c = amt / days; return c < 100 ? `${Math.round(c)}¢ a day` : `${money(Math.round(c))} a day`; };
const PASS_LENGTH = { sprint: '2 weeks', month: '30 days', season: '3 months' };
const passName = p => p.name.split(' · ')[0];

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
  const body = { path: OO.here().split('?')[0].slice(0, 200), ref: tracked ? '' : FIRST.ref, utm: tracked ? '' : FIRST.utm };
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

// The server puts the public config and the logged-out plans in the page (OO_BOOT), so the landing page can draw
// itself without waiting on the API.
const BOOT = window.OO_BOOT || {};
const state = { me: null, plans: BOOT.plans || null, config: BOOT.config || null, matches: null, stats: null };

// The page's first requests start in index.html's <head> (OO.pre), before this script has even downloaded. Each answer
// is used once, by the first view that asks; anything after that goes to the API again.
function early(k) { const p = window.OO?.pre?.[k]; if (p) delete window.OO.pre[k]; return p; }

// What stands in for a page while its data loads: its own shape, in quiet blocks. It fades in only if the wait passes
// 200 ms (.sk), so a quick page never flashes it.
function skeleton(kind = 'page') {
  const n = (k, cls = '') => Array.from({ length: k }, () => `<i class="${cls}"></i>`).join('');
  const head = `<i class="sk-h"></i><i class="sk-sub"></i>`;
  // My jobs opens as itself: its name, what's happening, and a search box that already takes what you type (renderJobs
  // carries it over). Its filters wait until they'd do something.
  if (kind === 'jobs') return `<div class="app wrap jobs-page jobs-wait" aria-busy="true"><div class="app-head"><div><h1>My jobs</h1><p class="scored" role="status">Scoring today’s openings against your resume…</p></div></div>
    ${jobSearchHTML('', 'Find a title, company, skill or place')}
    <div class="search-bar" aria-hidden="true"><i></i></div></div>`;
  const body = kind === 'cards' ? `<div class="sk-bar">${n(5)}</div><div class="sk-cards">${n(9)}</div>`
    : `<div class="sk-list">${n(5)}</div>`;
  return `<div class="app wrap sk" aria-busy="true" aria-label="Loading">${head}${body}</div>`;
}

async function loadMe() {
  const was = state.me?.email;
  const pre = early('me');
  try { state.me = pre ? await pre : await api('/api/me'); if (state.me === undefined) state.me = await api('/api/me'); } catch { state.me = null; }
  if (state.me?.email !== was) state.plans = null;  // payment mode can differ per account (reviewer test checkout)
  store.set('oo.in', !!state.me);  // next visit: a signed-in user waits for their account instead of seeing the landing first
  renderNav();
}

// Keys a page listens for while it's open (the jobs list's J, K, S, C, O); route() clears it on the way out.
let pageKeys = null;
document.addEventListener('keydown', e => pageKeys?.(e));

// Confetti for a purchase: the library loads only then.
const party = n => { if (!reduce) window.OO?.load('confetti').then(() => confetti({ particleCount: n, spread: 72, origin: { y: .65 }, colors: ['#3b5bff', '#10163a', '#ffc6d5', '#0b6e46', '#ffe05c'] })).catch(() => {}); };

/* ------------------------------------------------------------------ toast */
let toastT;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3200);
}

/* ------------------------------------------------------------------ nav */
// Signed in: the four places people work in, then their account. The builder lives under Resumes.
// The action's arrow: it leans on toward where the button goes when pointed at.
const GO = '<svg class="go" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 8h9.5M8.5 4l4 4-4 4"/></svg>';
const APP_LINKS = [['/my-jobs', 'Jobs'], ['/resumes', 'Resumes'], ['/tracker', 'Tracker'], ['/companies', 'Companies'],
                   ['/settings', 'Account']];
function renderNav() {
  const me = state.me, route = OO.here().split('?')[0];
  const links = me
    ? [...APP_LINKS.slice(0, 4), ...(me.admin ? [['/admin', 'Dashboard']] : [])]
    : [['/#how', 'How it works'], ['/companies', 'Companies'], ['/#pricing', 'Pricing'], ['/#faq', 'Questions']];
  const link = ([h, t]) => `<a href="${h}" class="${route === h ? 'on' : ''}"${route === h ? ' aria-current="page"' : ''}>${t}</a>`;
  $('#nav').classList.toggle('user', !!me);
  $('#nav').classList.remove('away');  // every page opens with the bar in view
  $('#navLinks').innerHTML = links.map(link).join('');
  $('#navCta').innerHTML = me
    ? `<a class="btn sm ghost nav-account" href="/settings">Account</a>
       <button class="btn sm ghost nav-account" id="logout">Log out</button>
       ${me.pro ? '<span class="pro-pill">Pro</span>' : `<a class="btn sm primary" href="/billing">Get a pass${GO}</a>`}`
    : `<button class="btn sm ghost nav-account" data-auth="login">Log in</button>${store.get('oo.resume', false)
      // a visitor whose resume is already on file: the next step is a free account, which keeps it and their search
      ? `<button type="button" class="btn sm primary" data-auth="signup"><span class="cta-long">Create a free account</span><span class="cta-short">Sign up free</span>${GO}</button>`
      : `<a class="btn sm primary" href="/start"><span class="cta-long">Score my resume</span><span class="cta-short">Score resume</span>${GO}</a>`}`;
  $('#logout')?.addEventListener('click', logout);
  // Where the top links don't fit, they move into the Menu sheet, with Log in / Log out at the end.
  $('#navSheet').innerHTML = links.map(link).join('') + (me ? link(['/settings', 'Account']) : '') +
    (me ? '<button type="button" id="logout3">Log out</button>' : '<button type="button" data-auth="login">Log in</button>');
  $('#logout3')?.addEventListener('click', logout);
  closeMenu();
  // Phones: signed-in users also get a bottom tab bar for the screens they use most.
  const bar = $('#tabbar');
  bar.hidden = !me;
  bar.innerHTML = me ? APP_LINKS.map(link).join('') : '';
  document.body.classList.toggle('has-tabbar', !!me);
}
function closeMenu(focus = false) {
  const b = $('#navMenu');
  if (b.getAttribute('aria-expanded') !== 'true') return;
  b.setAttribute('aria-expanded', 'false');
  $('#navSheet').hidden = true;
  menuOpen(false);
  if (focus) b.focus();
}
// The menu covers the page: the page stays still and out of the tab order behind it.
function menuOpen(on) {
  document.documentElement.classList.toggle('menu-open', on);
  for (const el of [$('#view'), $('#siteFooter')]) if (el) el.inert = on;
}
$('#navMenu').addEventListener('click', () => {
  const b = $('#navMenu'), open = b.getAttribute('aria-expanded') !== 'true';
  if (!open) return closeMenu();
  b.setAttribute('aria-expanded', 'true');
  menuOpen(true);
  $('#navSheet').hidden = false;
  $('#navSheet a, #navSheet button')?.focus();
});
$('#navSheet').addEventListener('click', e => { if (e.target.closest('a,button')) closeMenu(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(true); });
document.addEventListener('pointerdown', e => { if (!e.target.closest('#nav')) closeMenu(); });
/* At the top of a page the bar is the page itself; once the page moves under it, it takes the ground's colour. On the
   landing page (html[data-nav]), where the story's 3D scene wants the whole screen, it slips away as the page goes
   down and comes back as soon as it goes up. App screens keep it: their sticky panes sit just under it. */
let navY = scrollY;
const navSolid = () => {
  const n = $('#nav'), y = scrollY, dy = y - navY;
  n.classList.toggle('solid', y > 2);
  if (!document.documentElement.dataset.nav || y < 80) n.classList.remove('away');
  else if (dy > 6) n.classList.add('away');
  else if (dy < -6) n.classList.remove('away');
  if (Math.abs(dy) > 6 || y < 80) navY = y;
};
addEventListener('scroll', navSolid, { passive: true });
navSolid();
let navW = innerWidth;  // phones fire resize when the address bar hides; only a real width change closes the menu
addEventListener('resize', () => { if (innerWidth !== navW) { navW = innerWidth; closeMenu(); } });
document.addEventListener('click', e => {
  const a = e.target.closest('[data-auth]');
  if (a) { e.preventDefault(); openAuth(a.dataset.auth); return; }
  const n = e.target.closest('[data-need-auth]');  // a page that needs an account, from a visitor: sign up, then go there
  if (n && !state.me) { e.preventDefault(); openAuth('signup', false, { next: n.dataset.needAuth }); }
});
async function logout() {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  state.me = null; state.profile = null; state.results = null; OO.go('/'); renderNav();
}

let stopLandingFX = () => {};  // the landing page's observers and timers, stopped when the page is left

/* ------------------------------------------------------------------ auth modal */
function openModal(html, focus = true, wide = false) {
  const m = $('#modal'); $('#modalCard').innerHTML = `<button class="icon-btn x" data-close aria-label="Close">✕</button>` + html;
  $('#modalCard').className = 'modal-card' + (wide ? ' wide' : '');
  m.hidden = false; document.body.style.overflow = 'hidden';
  if (focus) setTimeout(() => ($('#modalCard input, #modalCard textarea') || $('#modalCard [data-close]'))?.focus(), 50);
}
function closeModal() { $('#modal').hidden = true; document.body.style.overflow = ''; }
$('#modal').addEventListener('click', e => { if (e.target.closest('[data-close]')) closeModal(); });
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

/* opts.why: 'pass' when it's to buy one; opts.next: the page to land on (Google sign-in comes back there);
   opts.after: what to do after an email sign-in instead of going to next. */
function openAuth(kind, swap, opts = {}) {
  if (kind === 'forgot') return openForgot(swap);
  const signup = kind === 'signup', next = opts.next || (OO.here().startsWith('/my-jobs') ? OO.here() : '/my-jobs');
  const buying = opts.why === 'pass', soon = state.plans?.mode === 'disabled' && !state.coupon;
  openModal(`
    <h2>${signup ? (buying ? 'Create an account for your pass' : 'Create your free account') : 'Welcome back'}</h2>
    <p class="m">${signup ? (buying && soon ? 'We’ll email you there when passes go on sale. Your resume and search come with you.' : buying ? 'Your pass is tied to it. Checkout is the next step, and your resume and search come with you.' : 'It keeps your resume, your search and your saved jobs on every device. No card needed.') : 'Log in to see your jobs and AI resumes.'}</p>
    ${signup ? inviteNote() : ''}
    ${state.config?.google ? `${googleBtn('Continue with Google', next)}<div class="or"><span>or with email</span></div>` : ''}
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
  $$('[data-swap]').forEach(a => a.onclick = e => openAuth(e.target.dataset.swap, true, opts));
  $('#authForm').onsubmit = async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target)), btn = $('button[type=submit]', e.target);
    btn.disabled = true; $('#authErr').textContent = '';
    try {
      await api(signup ? '/api/signup' : '/api/login', { method: 'POST', json: f });
      closeModal(); await loadMe(); state.profile = null;
      if (opts.after) opts.after();
      else OO.go(next);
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
// AI resumes come with a pass: each has its own number (payments.PLANS), and there's a most-a-day for everyone.
const perDay = () => state.config?.limits?.ai_per_day ?? 5;
const passes = () => (state.plans?.plans || []).filter(p => p.resumes);
const passRange = () => { const n = passes().map(p => p.resumes); return n.length ? `${Math.min(...n)} to ${Math.max(...n)}` : '15 to 50'; };
const REFUND = 'Full refund within 7 days if you’ve written 5 or fewer AI resumes.';  // the policy itself: legal.html#refunds
const aiResumes = n => `${n} AI resume${n === 1 ? '' : 's'}`;
const PLAN_FEATURES = p => [`${p?.resumes ? aiResumes(p.resumes) : 'AI resumes'}, up to ${perDay()} a day`, 'A referral note and cold email with each', 'Email when a strong new match posts', 'Everything in Free'];
const FREE_FEATURES = () => ['Every job and every score', 'Visa filters: H-1B record, E-Verify, cap-exempt', 'What a rewrite could add to each score', 'Resume builder and job tracker'];
// One source for every Free vs Pro comparison on the site: [feature, free, pro].
const COMPARE = () => [
  ['Job search: job sites and company career pages, filtered to your titles, places and experience', '✓', '✓'],
  ['A score for every job, and how far a rewrite can take it', '✓', '✓'],
  [`AI resume written for one job: a draft and three checks, as a PDF (up to ${perDay()} a day)`, '–', `${passRange()} a pass`],
  ['Referral message and cold email with each AI resume', '–', '✓'],
  ['LaTeX resume builder with PDF, .tex and Overleaf export', '✓', '✓'],
  ['Application tracker & off-campus drives', '✓', '✓'],
  ['Email alert when a new strong match is posted', '–', '✓']];

async function loadPlans() {
  if (!state.plans) {
    [state.plans] = await Promise.all([api('/api/plans').catch(() => ({ plans: [], mode: 'disabled', limits: {} })), loadCoupon()]);
  } else if (state.coupon === undefined) await loadCoupon();  // plans came with the page; a shared code still applies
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
const priceHTML = p => priceOf(p) === p.amount ? money(p.amount, p.currency) : `${money(priceOf(p), p.currency)} <s class="was">${money(p.amount, p.currency)}</s>`;

/* Invites: /r/<code> leaves the code in a cookie. The page says who sent it, signup records it on the server, and the
   friend's first plan adds days for both of them (payments._referral). */
const inviteCode = () => (document.cookie.match(/(?:^|; )oo_ref=([a-z2-9]{6})(?:;|$)/) || [])[1];
const refDays = () => state.config?.limits?.referral_days ?? 7;
const daysOf = d => `${d} day${d === 1 ? '' : 's'}`;
const refBonus = (d = refDays()) => `${daysOf(d)} of Pro and ${aiResumes(state.config?.limits?.referral_resumes ?? 3)}`;
function inviteNote() {
  const i = state.me ? state.me.invite : state.invite;
  if (!i) return '';
  return `<p class="invite-note">${i.name ? esc(i.name) : 'A friend'} invited you. ${state.me ? 'We add' : 'Create a free account, and we add'} ${refBonus(i.days)} to the first plan you buy.</p>`;
}

function invitePanelHTML(r) {
  const link = `${location.origin}/r/${r.code}`, d = daysOf(r.days);
  const msg = `I’m using Offerava to find real jobs and get a resume written for each one. Sign up with my link and you get ${d} of Pro free with your first plan: ${link}`;
  const stats = r.paid >= r.max ? `${r.paid} friends bought a plan, the most we reward. Friends who join still get their ${d}.`
    : r.joined ? `${r.joined} ${r.joined === 1 ? 'friend' : 'friends'} joined, ${r.paid} bought a plan, ${daysOf(r.paid * r.days)} added to your Pro.`
    : 'No one has joined with your link yet.';
  return `<section class="panel invite" id="invite" aria-labelledby="inviteH">
    <h3 id="inviteH">Invite a friend and you both get ${d} of Pro</h3>
    <p>When a friend signs up with your link and buys any plan, we add ${refBonus(r.days)} to theirs and to yours, for up to ${r.max} friends.</p>
    <div class="invite-row"><label class="sr-only" for="inviteLink">Your invite link</label>
      <input class="input" id="inviteLink" readonly value="${esc(link)}" spellcheck="false">
      <button class="btn" type="button" id="inviteCopy">Copy link</button>
      <a class="btn primary" href="https://wa.me/?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">Share on WhatsApp</a></div>
    <p class="hint">${stats}</p></section>`;
}

function pricingHTML() {
  return `${inviteNote()}<div class="pricing">
    ${planCard({ name: 'Free', amount: 0 }, FREE_FEATURES(), ['AI resumes', 'Referral notes and cold emails', 'Job alerts'])}
    ${state.plans.plans.map(p => planCard(p, PLAN_FEATURES(p), [], p.hot ? 'Most popular' : '')).join('')}
  </div>${resumeFixHTML()}`;
}

function resumeFixHTML() {
  const p = state.plans.plans.find(x => x.id === 'resume_fix');
  if (!p) return '';
  return `<div class="fix-band reveal">
    <div><span class="fix-tag">Done for you</span><h3>Resume Fix, ${inr(p.amount)}</h3>
      <p>Tell us the role you want. Within 48 hours you get, by email:</p>
      <ul><li>Your resume rewritten for that role, ATS-ready</li><li>A shortlist of open jobs that fit it</li>
        <li>Referral messages for the best ones</li><li>30 days of Pro, included</li></ul>
      <p class="hint">Every rewrite is checked by hand before it’s sent, so slots are limited.</p></div>
    <div class="fix-cta">${state.plans.resume_fix_open === false
      ? '<button class="btn lg" disabled>Fully booked, back in a day or two</button>'
      : `<button class="btn primary lg" data-plan="resume_fix">Fix my resume for ${inr(priceOf(p))}</button>`}
      ${couponFor('resume_fix') ? `<span class="code-tag">${esc(state.coupon.code)}: ${state.coupon.pct}% off</span>` : ''}
      <span class="hint">One-time payment. 7-day refund if you’re not happy.</span></div>
  </div>`;
}
const ctaFor = p => p?.search ? ['/my-jobs', 'See my jobs'] : p?.resume ? ['/start', 'Finish my search'] : ['/start', 'Score my resume'];

async function renderLanding() {
  // The page itself lives in landing.js; this hands it what it needs.
  const cfg = await loadConfig();
  const cta = state.profile ? ctaFor(state.profile) : store.get('oo.cta', ctaFor(null));
  stopLandingFX(); stopLandingFX = () => {};
  if (!window.Landing) { view.innerHTML = '<div class="app wrap"><p>Loading…</p></div>'; return; }
  const stop = window.Landing.render({
    view, esc, cta, cfg, texFonts,
    api: path => api(path).catch(() => null),
    openAuth: kind => openAuth(kind),
    buy: plan => checkout(plan),
  });
  stopLandingFX = () => stop?.();
  loadProfile().then(p => {  // a returning visitor's buttons pick up where they left off
    const [href, label] = ctaFor(p);
    store.set('oo.cta', [href, label]);
    $$('[data-cta]').forEach(a => { a.href = href; a.textContent = label; });
  });
}

function planCard(p, yes, no = [], tag = '', sub = '') {
  const free = !p.amount, amt = free ? 0 : priceOf(p), c = !free && couponFor(p.id);
  const label = free ? 'Start free' : state.plans?.mode === 'disabled' ? `Email me when ${passName(p)} opens` : `Get ${passName(p)}`;
  return `<div class="plan reveal ${tag ? 'hot' : ''}">
    ${tag ? `<span class="tag">${tag}</span>` : ''}
    <h3>${esc(free ? 'Free' : passName(p))}</h3>
    <div class="price">${free ? '$0' : priceHTML(p)}<small>${free ? 'forever' : `/ ${PASS_LENGTH[p.id] || `${p.days} days`}`}</small></div>
    <div class="per">${free ? 'No card needed' : c ? `<span class="code-tag">${esc(c.code)}: ${c.pct}% off</span>` : perDayOf(amt, p.days) + ', paid once'}</div>
    ${free ? '' : `<div class="valid">Pro until <b>${fmtDate(proBase() + p.days * 86400)}</b>${state.me?.pro ? ', added on to your current Pro' : ''}</div>`}
    ${sub ? `<p class="plan-sub">${esc(sub)}</p>` : ''}
    <ul>${yes.map(x => `<li>${esc(x)}</li>`).join('')}${no.map(x => `<li class="no">${esc(x)}</li>`).join('')}</ul>
    ${free ? (state.me ? `<a class="btn" href="/my-jobs">Your jobs</a>` : `<a class="btn" href="/start">Start free</a>`)
           : `<button class="btn ${tag ? 'primary' : ''}" data-plan="${p.id}">${label}</button>`}
  </div>`;
}

/* ------------------------------------------------------------------ matches */
const tierColor = s => s >= 70 ? 'var(--hi)' : s >= 50 ? 'var(--mid)' : 'var(--lo)';
const ago = d => {
  if (!d) return '';
  const n = Math.round((Date.now() - new Date(d)) / 864e5);
  return n <= 0 ? 'today' : n === 1 ? 'yesterday' : n < 14 ? `${n} days ago` : n < 60 ? `${Math.round(n / 7)} weeks ago` : `${Math.round(n / 30)} months ago`;
};
// Yearly pay the way Indian postings say it: "₹ 3,20,000 - 3,40,000" → "₹3.2–3.4 LPA". Monthly or unusual figures stay as given.
const lpa = s => {
  const t = String(s || '');
  if (/lpa|month|\/mo|week|hour|day/i.test(t)) return t;
  const n = (t.match(/\d[\d,]*/g) || []).map(x => +x.replace(/,/g, ''));
  if (!n.length || n.length > 2 || n.some(x => x < 50000)) return t;
  const f = x => String(+(x / 1e5).toFixed(2));
  return `₹${n.map(f).join('–')} LPA`;
};
const hue = s => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const initials = s => (String(s).replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('') || '?').toUpperCase();
// A company's mark: its logo on a white tile when its site has one (Google's favicon service), otherwise its initials
// on a colour of its own. The initials stay underneath until the logo has loaded and proved real (the listeners below).
const logoSrc = d => `https://www.google.com/s2/favicons?domain=${encodeURIComponent(d)}&sz=128`;
const logoHTML = (co, lg, domain) => `<span class="logo ${lg ? 'lg' : ''}" style="--h:${hue(co)}" aria-hidden="true">${esc(initials(co))}${domain
  ? `<img class="logo-img" src="${esc(logoSrc(domain))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" width="64" height="64">` : ''}</span>`;
window.OO_logoHTML = logoHTML;
OO.results = () => state.results;  // My jobs, once they've loaded: search.js puts the same scores on what it finds
// Unknown sites get a 16 px globe back, and a real 16 px favicon is too small to show sharp: both keep the initials.
document.addEventListener('load', e => {
  const img = e.target;
  if (img.classList?.contains('logo-img')) img.naturalWidth > 16 ? img.parentElement.classList.add('has-logo') : img.remove();
}, true);
document.addEventListener('error', e => { if (e.target.classList?.contains('logo-img')) e.target.remove(); }, true);
// What the posting itself says about experience. Never guessed: no statement reads "Experience not stated".
const expLabel = j => j.min_years == null ? (j.level === 'experienced' ? 'Senior title, years not stated' : 'Experience not stated') : j.min_years === 0 ? 'New grads OK' : `${j.min_years}+ yrs required`;
const expTag = j => `<span class="tagx exp ${j.min_years == null ? '' : j.exp_ok === false ? 'bad' : 'ok'}" title="From the job description">${esc(expLabel(j))}</span>`;
const STATUSES = [['saved', 'Saved'], ['applied', 'Applied'], ['interview', 'Interview'], ['offer', 'Offer'], ['rejected', 'Rejected']];
const statusLabel = s => (STATUSES.find(x => x[0] === s) || ['', ''])[1];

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

const bits = (...xs) => `<span class="bits">${xs.filter(Boolean).map(x => `<span>${x}</span>`).join('')}</span>`;
const htmlEl = h => { const t = document.createElement('template'); t.innerHTML = h.trim(); return t.content.firstChild; };

/* ------------------------------------------------------------------ the search flow
   /start    resume -> roles + experience -> places + work type (each step in the URL, so Back works)
   /my-jobs  every opening found, scored against the resume, with what a rewrite can reach and the AI resume
   /resumes and /resume?id=  the AI resumes someone has had written */
const WORK = [['remote', 'Remote / work from home'], ['hybrid', 'Hybrid'], ['onsite', 'On-site']];
const WORK_SHORT = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site' };
const TOP_CITIES = ['SF Bay Area', 'New York', 'Seattle', 'Austin', 'Boston', 'Los Angeles', 'Washington DC', 'Chicago', 'Denver', 'Atlanta'];
const COMMON_TITLES = ['Software Engineer', 'Frontend Developer', 'Backend Developer', 'Full Stack Developer', 'Data Analyst',
  'Data Scientist', 'Machine Learning Engineer', 'DevOps Engineer', 'QA Automation Engineer', 'Android Developer', 'Business Analyst',
  'Product Manager', 'UI/UX Designer'];
const STEPS = [['resume', 'Resume'], ['role', 'Roles'], ['place', 'Location']];
const expOption = y => y === 0 ? 'New grad (no full-time work yet)' : y === 0.5 ? 'Less than 1 year' : y >= 20 ? '20+ years' : `${y} ${y === 1 ? 'year' : 'years'}`;
const expShort = y => y === 0 ? 'New grad' : y === 0.5 ? 'Under 1 year' : y >= 20 ? '20+ years' : `${y} ${y === 1 ? 'year' : 'years'}`;
const nearest = (y, opts) => opts.reduce((a, c) => Math.abs(c - y) < Math.abs(a - y) ? c : a, opts[0]);
const listWords = xs => xs.length <= 1 ? (xs[0] || '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
const placeLine = p => {
  const onlyRemote = p.work.length === 1 && p.work[0] === 'remote';
  const where = onlyRemote ? 'Remote' : p.cities.length ? listWords(p.cities) : 'Anywhere in the US';
  const how = onlyRemote || p.work.length === 3 ? '' : ` (${listWords(p.work.map(w => WORK_SHORT[w])).toLowerCase()})`;
  return where + how + (p.work.length === 3 && !onlyRemote ? ', or remote' : '');
};
const sourcesLine = cfg => {
  const s = (cfg?.sources || []).map(x => x === 'JSearch' ? 'Google Jobs (Indeed, Glassdoor and more)' : x);
  return listWords([...s, `${fmtN(cfg?.companies || 0)} company career pages`]);
};
async function loadProfile(force) { if (force || !state.profile) state.profile = await api('/api/profile').catch(() => null); return state.profile; }

function stepsNav(step, p) {
  const can = { resume: true, role: !!p?.resume, place: !!(p?.resume && p?.prefs) };
  const at = STEPS.findIndex(s => s[0] === step);
  return `<ol class="steps-nav" aria-label="Search setup">${STEPS.map(([k, label], i) => {
    const cls = i < at ? 'done' : i === at ? 'now' : '';
    const inner = can[k] && i !== at ? `<a href="/start?step=${k}">${label}</a>` : `<span>${label}</span>`;
    return `<li class="${cls}"${i === at ? ' aria-current="step"' : ''}>${inner}</li>`; }).join('')}</ol>`;
}

async function renderStart(q) {
  view.innerHTML = skeleton();
  const [p, cfg] = await Promise.all([loadProfile(true), loadConfig()]);
  if (location.pathname !== '/start') return;  // gone back, or on, while it loaded: not over the page they're on now
  let step = q?.get('step') || (!p?.resume ? 'resume' : !p.prefs ? 'role' : 'place');
  if (!p?.resume) step = 'resume';
  else if (step === 'place' && !p.prefs) step = 'role';
  if (!STEPS.some(s => s[0] === step)) step = 'resume';
  const shell = body => `<div class="app wrap page-in flow">${stepsNav(step, p)}${body}</div>`;
  if (step === 'resume') return stepResume(p, cfg, shell);
  if (step === 'role') return stepRole(p, cfg, shell);
  return stepPlace(p, cfg, shell);
}

function stepResume(p, cfg, shell) {
  const r = p?.resume;
  if (!r) {
    view.innerHTML = shell(`<h1>Upload your resume</h1>
      <p class="sub">PDF, Word or text, up to 4&nbsp;MB. We read it for your skills, your experience and the roles you fit, then search for jobs.</p>
      <div class="drop flow-drop" id="drop">
        ${matchMedia('(pointer: coarse)').matches ? '' : '<p class="drop-big">Drop your resume here</p>'}
        <label class="btn primary lg">Choose a file<input type="file" accept=".pdf,.docx,.txt" hidden id="file"></label>
        <p class="hint" id="upState" aria-live="polite">No account needed to search. Your resume is only used to find and score jobs for you.</p>
      </div>
      <p class="hint">No resume yet? <a href="/builder" data-need-auth="/builder">Make one in the LaTeX builder</a>.</p>`);
    wireUpload($('#drop'), $('#file'), $('#upState'));
    return;
  }
  view.innerHTML = shell(`<h1>Here’s what we read</h1>
    <p class="sub">From <b>${esc(r.filename)}</b>. ${r.ai ? 'Check your name, then choose the jobs you want.' : 'Check your name: PDFs sometimes split it. Then choose the jobs you want.'}</p>
    <div class="read-card">
      ${r.name_editable ? `<div class="field"><label for="rdName">Your name, as it will appear on AI resumes</label>
        <input class="input" id="rdName" value="${esc(r.name)}" autocomplete="name" maxlength="100"><span class="hint" id="nameState" aria-live="polite"></span></div>` : ''}
      <dl class="read-facts">
        <div><dt>Experience</dt><dd>${esc(r.note || (r.yoe ? `About ${r.yoe} years of full-time work` : 'No full-time work found'))}</dd></div>
        <div><dt>Skills we found <i class="n">${r.skills.length}</i></dt><dd><div class="chips">${r.skills.map(s => `<span class="chip">${esc(s)}</span>`).join('') || '<span class="hint">None we recognise yet. Your matches will lean on job titles.</span>'}</div></dd></div>
        ${r.titles.length ? `<div><dt>Roles you could apply for</dt><dd>${esc(listWords(r.titles.slice(0, 4)))}</dd></div>` : ''}
      </dl>
      ${closer ? '<p class="hint read-closer"><span class="spin-inline" aria-hidden="true"></span> Reading it more closely. This updates by itself; you can carry on.</p>' : ''}
    </div>
    <div class="ob-actions"><a class="btn primary lg" href="/start?step=role">Choose the jobs you want</a>
      <label class="linkish" style="cursor:pointer">Upload a different file<input type="file" accept=".pdf,.docx,.txt" hidden id="file"></label></div>
    <p class="hint" id="upState" aria-live="polite"></p>`);
  wireUpload(null, $('#file'), $('#upState'));
  const nm = $('#rdName');
  if (nm) nm.onchange = async () => {
    const v = nm.value.trim(); if (!v) return;
    try { await api('/api/profile/name', { method: 'PATCH', json: { name: v } }); $('#nameState').textContent = 'Saved'; state.profile = null; }
    catch (e) { $('#nameState').textContent = e.message; }
  };
}

/* The upload answers at once with a rule-based reading. The AI's closer reading of the same file follows (it can take
   tens of seconds) and replaces it; the read card says so meanwhile and redraws when it lands. */
let closer = null;
function readCloser(file) {
  const fd = new FormData(); fd.append('file', file);
  const p = closer = api('/api/profile/resume/read', { method: 'POST', body: fd })
    .then(() => { state.profile = null; state.results = null; }, () => {})
    .finally(() => {
      if (closer !== p) return;  // a newer upload took over
      closer = null;
      const onCard = /^\/start(\?step=resume)?$/.test(OO.here()) && $('.read-card');
      if (onCard && document.activeElement?.id !== 'rdName') renderStart(new URLSearchParams('step=resume'));
    });
}

function wireUpload(drop, input, status) {
  const go = async file => {
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) { status.textContent = 'That file is over 4 MB. Export a smaller PDF and try again.'; return; }
    const fd = new FormData(); fd.append('file', file);
    status.innerHTML = '<span class="spin-inline" aria-hidden="true"></span> Reading your resume…';
    drop?.classList.add('busy');
    try {
      const r = await api('/api/profile/resume', { method: 'POST', body: fd });
      state.profile = null; state.results = null;
      if (!store.get('oo.resume', false)) { store.set('oo.resume', true); renderNav(); }
      if (r.ai_pending) readCloser(file); else closer = null;
      if (location.pathname === '/start') { history.replaceState(null, '', '/start?step=resume'); renderStart(new URLSearchParams('step=resume')); }
      else { toast('Resume replaced. Rescoring…'); route(); }
    } catch (e) { status.textContent = e.message; drop?.classList.remove('busy'); }
  };
  input.onchange = e => go(e.target.files[0]);
  if (!drop) return;
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => go(e.dataTransfer.files[0]));
}

function stepRole(p, cfg, shell) {
  const r = p.resume, picked = [...(p.prefs?.titles || [])];
  const exps = cfg.experience || [0, 0.5, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20];
  const yoe = nearest(p.prefs ? p.prefs.yoe : (r.yoe || 0), exps);
  const sugg = [...new Set([...(r.titles || []), ...COMMON_TITLES])].slice(0, 14);
  view.innerHTML = shell(`<h1>What jobs do you want?</h1>
    <p class="sub">Up to 5 job titles. We search each one and keep only openings whose title matches.</p>
    <form id="roleForm" novalidate>
      <div class="field"><label for="tIn">Job titles</label>
        <div class="title-box" id="tBox"><span id="tChips"></span><input id="tIn" class="title-in" placeholder="Type a title, e.g. React Developer…" autocomplete="off" spellcheck="false" maxlength="60"></div>
        <span class="hint">Press Enter to add it. Or tap a suggestion below; the first few come from your resume.</span></div>
      <div class="sugg" id="sugg" role="group" aria-label="Suggested titles"></div>
      <div class="field" style="max-width:420px"><label for="yoe">Your full-time work experience</label>
        <select class="input" id="yoe">${exps.map(v => `<option value="${v}" ${v === yoe ? 'selected' : ''}>${expOption(v)}</option>`).join('')}</select>
        <span class="hint">Internships don’t count. Jobs that ask for more are hidden at first, and you can show them.</span></div>
      <p class="err" id="roleErr" role="alert"></p>
      <div class="ob-actions"><button class="btn primary lg" type="submit" id="toPlace">Choose locations</button><a class="linkish" href="/start?step=resume">Back</a></div>
    </form>`);
  const draw = () => {
    $('#tChips').innerHTML = picked.map((t, i) => `<span class="tchip">${esc(t)}<button type="button" data-rm="${i}" aria-label="Remove ${esc(t)}">×</button></span>`).join('');
    const low = new Set(picked.map(t => t.toLowerCase()));
    $('#sugg').innerHTML = sugg.filter(t => !low.has(t.toLowerCase())).map(t => `<button type="button" class="schip" data-add="${esc(t)}">+ ${esc(t)}</button>`).join('');
    $('#tIn').placeholder = picked.length >= 5 ? 'That’s 5. Remove one to add another.' : picked.length ? 'Add another title…' : 'Type a title, e.g. React Developer…';
  };
  const add = t => {
    t = t.replace(/\s+/g, ' ').trim(); if (!t) return;
    if (picked.length >= 5) { $('#roleErr').textContent = 'You can search up to 5 titles at once.'; return; }
    if (!picked.some(x => x.toLowerCase() === t.toLowerCase())) picked.push(t.slice(0, 60));
    $('#roleErr').textContent = ''; draw();
  };
  $('#tBox').onclick = e => { const b = e.target.closest('[data-rm]'); if (b) { picked.splice(+b.dataset.rm, 1); draw(); $('#tIn').focus(); } else $('#tIn').focus(); };
  $('#sugg').onclick = e => { const b = e.target.closest('[data-add]'); if (b) add(b.dataset.add); };
  $('#tIn').onkeydown = e => {
    if ((e.key === 'Enter' || e.key === ',') && e.target.value.trim()) { e.preventDefault(); add(e.target.value); e.target.value = ''; }
    else if (e.key === 'Backspace' && !e.target.value && picked.length) { picked.pop(); draw(); }
  };
  $('#roleForm').onsubmit = async e => {
    e.preventDefault();
    if ($('#tIn').value.trim()) { add($('#tIn').value); $('#tIn').value = ''; }
    if (!picked.length) { $('#roleErr').textContent = 'Add at least one job title.'; $('#tIn').focus(); return; }
    const btn = $('#toPlace'); btn.disabled = true;
    try {
      await api('/api/profile/prefs', { method: 'PUT', json: { titles: picked, yoe: +$('#yoe').value, cities: p.prefs?.cities || [], work: p.prefs?.work || ['remote', 'hybrid', 'onsite'] } });
      state.profile = null; OO.go('/start?step=place');
    } catch (err) { $('#roleErr').textContent = err.message; btn.disabled = false; }
  };
  draw();
}

function stepPlace(p, cfg, shell) {
  const work = new Set(p.prefs.work), cities = new Set(p.prefs.cities);
  const more = (cfg.cities || []).filter(c => !TOP_CITIES.includes(c));
  view.innerHTML = shell(`<h1>Where do you want to work?</h1>
    <p class="sub">Searching for ${esc(listWords(p.prefs.titles))}, ${esc(expShort(p.prefs.yoe).toLowerCase())}.</p>
    <form id="placeForm" novalidate>
      <fieldset class="pick"><legend>How you want to work</legend>
        <div class="pick-row" id="workRow">${WORK.map(([k, l]) => `<button type="button" class="pchip" data-w="${k}" aria-pressed="${work.has(k)}">${l}</button>`).join('')}</div></fieldset>
      <fieldset class="pick" id="cityFs"><legend>Cities</legend>
        <div class="pick-row" id="cityRow"></div>
        <div class="field" style="max-width:320px;margin-top:12px"><label for="moreCity">More cities</label>
          <select class="input" id="moreCity"><option value="">Add a city…</option>${more.map(c => `<option>${esc(c)}</option>`).join('')}</select></div>
        <p class="hint" id="cityHint"></p></fieldset>
      <p class="err" id="placeErr" role="alert"></p>
      <div class="ob-actions"><button class="btn primary lg" type="submit" id="go">Find my jobs</button><a class="linkish" href="/start?step=role">Back</a></div>
    </form>`);
  const draw = () => {
    const onlyRemote = work.size === 1 && work.has('remote');
    $$('[data-w]').forEach(b => b.setAttribute('aria-pressed', work.has(b.dataset.w)));
    const shown = [...TOP_CITIES, ...[...cities].filter(c => !TOP_CITIES.includes(c))];
    $('#cityRow').innerHTML = `<button type="button" class="pchip" data-c="" aria-pressed="${!cities.size}">Anywhere in the US</button>`
      + shown.map(c => `<button type="button" class="pchip" data-c="${esc(c)}" aria-pressed="${cities.has(c)}">${esc(c)}</button>`).join('');
    $('#cityFs').classList.toggle('muted', onlyRemote);
    $('#cityHint').textContent = onlyRemote ? 'Remote only: we show remote jobs open to people in the US, wherever the company is.'
      : work.has('remote') ? 'Remote jobs show up whichever cities you pick. Pick up to 6 cities, or Anywhere in the US.' : 'Pick up to 6 cities, or Anywhere in the US.';
  };
  $('#workRow').onclick = e => { const b = e.target.closest('[data-w]'); if (!b) return; const k = b.dataset.w;
    if (work.has(k)) { if (work.size === 1) { $('#placeErr').textContent = 'Keep at least one way of working.'; return; } work.delete(k); } else work.add(k);
    $('#placeErr').textContent = ''; draw(); };
  $('#cityRow').onclick = e => { const b = e.target.closest('[data-c]'); if (!b) return; const c = b.dataset.c;
    if (!c) cities.clear(); else if (cities.has(c)) cities.delete(c); else if (cities.size >= 6) { $('#placeErr').textContent = 'Up to 6 cities.'; return; } else cities.add(c);
    $('#placeErr').textContent = ''; draw(); };
  $('#moreCity').onchange = e => { const c = e.target.value; e.target.value = ''; if (!c) return; if (cities.size >= 6) { $('#placeErr').textContent = 'Up to 6 cities.'; return; } cities.add(c); draw(); };
  $('#placeForm').onsubmit = async e => {
    e.preventDefault(); const btn = $('#go'); btn.disabled = true;
    try {
      await api('/api/profile/prefs', { method: 'PUT', json: { ...p.prefs, cities: [...cities], work: [...work] } });
      state.profile = null; state.results = null;
      await runSearch(false);
    } catch (err) { $('#placeErr').textContent = err.message; btn.disabled = false; }
  };
  draw();
}

async function runSearch(fresh) {
  const [p, cfg] = await Promise.all([loadProfile(true), loadConfig()]);
  const t0 = Date.now();
  view.innerHTML = `<div class="app wrap page-in flow searching" role="status" aria-live="polite">
    <h1>Finding ${esc(listWords(p?.prefs?.titles || ['your']))} jobs…</h1>
    <p class="sub">Searching ${esc(sourcesLine(cfg))}, then scoring every opening against your resume.</p>
    <div class="search-bar" aria-hidden="true"><i></i></div>
    <p class="hint" id="secs">This usually takes under half a minute.</p></div>`;
  scrollTo(0, 0);
  const tick = setInterval(() => { const el = $('#secs'); if (!el) return clearInterval(tick); const s = Math.round((Date.now() - t0) / 1000); if (s > 8) el.textContent = `${s} seconds. Still searching…`; }, 1000);
  try {
    state.results = { ...await api('/api/search', { method: 'POST', json: { fresh } }), _fresh: true };
    clearInterval(tick);
    if (location.pathname === '/my-jobs') renderJobs(new URLSearchParams(location.search));
    else OO.go('/my-jobs');
  } catch (e) {
    clearInterval(tick);
    view.innerHTML = `<div class="app wrap flow"><h1>The search didn’t finish</h1><p class="sub">${esc(e.message)}</p>
      <div class="ob-actions"><button class="btn primary" id="retry">Search again</button><a class="linkish" href="/start?step=place">Change the search</a></div></div>`;
    $('#retry').onclick = () => runSearch(fresh);
  }
}

/* ------------------------------------------------------------------ results */
const DATE_OPTS = [['', 'Any time'], ['1', 'Past 24 hours'], ['3', 'Past 3 days'], ['7', 'Past week'], ['30', 'Past month']];
// How much experience a posting may ask for. One ladder, each step letting in more than the one before.
const EXP_OPTS = yoe => [['new', 'New grad roles and internships'], ['', `Jobs I fit with ${yoe ? expShort(yoe).toLowerCase() : 'no experience yet'}`],
  ['more', 'Up to 2 years more than I have'], ['any', 'Any experience']];
// From the posting's own words (usfacts.py). Most postings say nothing, and that is its own option, not a guess.
// 'h1b' is the other kind of answer: the company's own USCIS record (h1b.py), history and not a promise, so it never
// counts a posting that says no.
const SPONSOR_OPTS = [['yes', 'Says it sponsors visas'], ['h1b', 'Company has new H-1Bs on record'], ['unstated', 'Doesn’t say'], ['no', 'No sponsorship'], ['citizen', 'Citizenship or green card required']];
const SPONSOR_SHORT = { yes: 'Sponsors visas', no: 'No visa sponsorship', citizen: 'Citizens / green card only' };
const refuses = j => j.sponsor === 'no' || j.sponsor === 'citizen';
const H1B_SRC = 'https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub';
const h1bShort = h => `${fmtN(h.new)} new H-1B${h.new === 1 ? '' : 's'} in FY${h.fy}`;
const h1bTitle = (h, co) => `USCIS approved ${fmtN(h.new)} new H-1B petition${h.new === 1 ? '' : 's'} for ${co} in fiscal ${h.fy}, plus ${fmtN(h.cont)} extension${h.cont === 1 ? '' : 's'} and transfers. The company’s history, not a promise for this job.`;
// E-Verify (everify.py): a STEM OPT extension is only allowed at an enrolled employer. A record means the company has an
// open account under a name we match; no record is "not found", never "not enrolled".
const EV_SRC = 'https://www.e-verify.gov/e-verify-employer-search';
const EV_TIP = 'Only companies enrolled in E-Verify. A STEM OPT extension is only allowed at an E-Verify employer.';
// Cap-exempt (capexempt.py): universities, their nonprofit affiliates and nonprofit research institutes can usually file
// an H-1B outside the yearly cap. A hand-checked list; "usually" because how a role is filed is the employer's call.
const CAP_TIP = 'Only universities, their nonprofit affiliates and nonprofit research institutes, which can usually file an H-1B without the lottery.';
const capTag = j => j.cap_exempt ? `<span class="tagx ok" title="${esc(j.cap_exempt.why + ' Employers like this can usually file an H-1B without the lottery.')}">Cap-exempt</span>` : '';
const h1bTag = j => j.h1b?.new > 0 && !refuses(j) ? `<span class="tagx" title="${esc(h1bTitle(j.h1b, j.company))}">${h1bShort(j.h1b)}</span>` : '';
const TYPE_OPTS = [['full-time', 'Full-time'], ['internship', 'Internship'], ['contract', 'Contract'], ['part-time', 'Part-time']];
const TYPE_SHORT = Object.fromEntries(TYPE_OPTS);
const daysOld = j => (j.posted || j.seen) ? (Date.now() - new Date(j.posted || j.seen)) / 864e5 : Infinity;
const workTag = w => `<span class="tagx">${esc(WORK_SHORT[w] || 'On-site')}</span>`;
// A posting that calls itself a new grad role or an internship says who it's for without naming a number of years.
const forNewGrads = j => j.min_years === 0 || j.level === 'intern' || j.level === 'fresher';
const expAsked = (j, none = 'Not stated') => j.min_years > 0 ? `${j.min_years}+ years` : j.level === 'intern' ? 'Internship' : forNewGrads(j) ? 'New grads OK' : none;
const jobExpTag = j => j.min_years == null && j.level === 'intern' && j.type === 'internship' ? ''  // its Internship tag says it
  : `<span class="tagx exp ${j.min_years == null && !forNewGrads(j) ? '' : j.exp_ok ? 'ok' : 'bad'}" title="From the job posting">${esc(j.min_years > 0 ? `${j.min_years}+ yrs` : expAsked(j, 'Experience not stated'))}</span>`;
const PARTS = [['keywords', 'Keywords the posting asks for', 55], ['title', 'The job title on your resume', 15], ['experience', 'Experience it asks for', 20], ['basics', 'Resume basics', 10]];

const FIND_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7"/><path d="m21 21-5.4-5.4"/></svg>';
const jobSearchHTML = (value, hint) => `<div class="jobs-find">${FIND_ICON}<input type="search" id="q" value="${esc(value)}" placeholder="${esc(hint)}" aria-label="Find in your jobs" autocomplete="off" spellcheck="false" enterkeyhint="search"></div>`;

async function renderJobs(q) {
  const fromSearch = state.results?._fresh;  // straight from runSearch(); anything older is fetched again
  if (!fromSearch && !$('.jobs-page')) view.innerHTML = skeleton('jobs');
  let d, mine = { items: [] };
  try {
    // both at once: the jobs, and which of them already have a resume written
    [d, mine] = await Promise.all([fromSearch ? state.results : (async () => (await early('results')) || api('/api/results'))(),
      state.me ? api('/api/ai-resumes').catch(() => mine) : mine]);
  } catch (e) { return authFail(e); }
  if (location.pathname !== '/my-jobs') return;  // gone to another page while this one loaded
  const typed = $('#q')?.value || '', typing = !!$('#q') && document.activeElement === $('#q');  // into the box, while it loaded
  delete d._fresh;
  if (store.get('oo.resume', false) !== (d.need !== 'resume')) { store.set('oo.resume', d.need !== 'resume'); renderNav(); }
  if (d.need === 'resume' || d.need === 'prefs') { OO.go('/start', true); return; }
  if (d.need === 'search') return runSearch(false);
  state.results = d;
  const cfg = await loadConfig(), me = state.me, p = d.prefs;
  const aiByJob = {};
  mine.items.forEach(x => { if (!aiByJob[x.job_key]) aiByJob[x.job_key] = x; });

  // Filters work like LinkedIn's: each pill opens a panel of options, each with how many jobs it would show given the
  // other filters. They live in the URL (so a link, a refresh or Back gives the same list) and the last ones used are
  // remembered for next time.
  const LISTS = ['type', 'work', 'city', 'sponsor', 'company', 'source'];
  const F0 = { date: '', exp: '', type: [], work: [], city: [], sponsor: [], company: [], source: [], match: '', salary: false, everify: false, capexempt: false, saved: false, sort: 'relevant' };
  // Experience used to be a list of levels and a "fits me" switch that could contradict each other: links and saved
  // filters from then still open on the nearest step.
  const expStep = (v, fits) => ['new', 'more', 'any'].includes(v) ? v : fits === false ? 'any' : !v?.length ? '' : String(v) === '0' ? 'new' : 'any';
  const inUrl = q && [...LISTS, 'date', 'exp', 'match', 'salary', 'everify', 'capexempt', 'fits', 'saved', 'sort'].some(k => q.has(k));
  const F = inUrl ? { ...F0, ...Object.fromEntries([...LISTS.map(k => [k, (q.get(k) || '').split(',').filter(Boolean).map(decodeURIComponent)]),
                      ['date', q.get('date') || ''], ['match', q.get('match') || ''], ['salary', q.get('salary') === '1'], ['everify', q.get('everify') === '1'], ['capexempt', q.get('capexempt') === '1'],
                      ['exp', expStep(q.get('exp'), q.get('fits') !== '0')], ['saved', q.get('saved') === '1'], ['sort', q.get('sort') || 'relevant']]) }
    : (({ fits, ...was }) => ({ ...F0, ...was, exp: expStep(was.exp, fits), saved: false }))(store.get('oo.jobf2', {}));
  // Saved jobs: in the account's tracker, or (signed out) in this browser until they sign up, when they move across.
  if (!me) { const kept = new Set(store.get('ho.saved', [])); d.jobs.forEach(j => { if (kept.has(j.key)) j.status = 'saved'; }); }
  // what the search box looks through, worked out once per job
  for (const j of d.jobs) j.hay = [j.title, j.company, j.location, ...j.cities, WORK_SHORT[j.work] || '', ...j.matched, ...j.missing].join(' ').toLowerCase();
  // Jobs picked to compare side by side (up to three), kept in the URL with the rest.
  let cmp = (q?.get('cmp') || '').split(',').filter(Boolean).map(decodeURIComponent).filter(k => d.jobs.some(j => j.key === k)).slice(0, 3);
  // The places to narrow to: the ones asked for, or, for anywhere in the US, every one there's a job in, most jobs first.
  // Not where a remote job's office happens to be, which someone who asked for Miami has no use for.
  const tally = d.jobs.flatMap(j => j.cities).reduce((m, c) => (m[c] = (m[c] || 0) + 1, m), {});
  const cities = Object.keys(tally).filter(c => !p.cities.length || p.cities.includes(c)).sort((a, b) => tally[b] - tally[a]);
  const companies = Object.entries(d.jobs.reduce((m, j) => (m[j.company] = (m[j.company] || 0) + 1, m), {})).sort((a, b) => b[1] - a[1]).map(([c]) => c);
  // One control for each thing. The first three hold what was asked for, say what it's set to, and are where it's
  // narrowed or changed; the rest are about the posting and its company, in the order a visa holder needs them. The ones
  // in MORE wait behind "More filters".
  const some = xs => xs.length > 2 ? `${xs[0]} and ${xs.length - 1} more` : listWords(xs);
  const pick = (k, kind, opts, head = '') => ({ head, kind, opts: opts.map(([v, t]) => ({ k, v, t })) });
  const works = Object.entries(WORK_SHORT).reverse().filter(([w]) => d.jobs.some(j => j.work === w));
  const change = (step, what) => `<a class="linkish" href="/start?step=${step}">${what}</a>`;
  const MORE = ['type', 'company', 'source'];
  const PANELS = [
    { id: 'titles', name: 'Job titles', idle: some(p.titles), mine: true, note: `You asked for ${esc(listWords(p.titles))}. ${change('role', 'Change titles')}`,
      groups: [pick('match', 'radio', d.jobs.some(j => j.related) ? [['', 'These and related titles'], ['exact', 'Only these titles']] : [])] },
    { id: 'where', name: 'Where', idle: placeLine(p), mine: true,
      note: `You asked for ${esc(placeLine(p).replace(/^Anywhere/, 'anywhere'))}. ${works.length === 1 && d.jobs.length > 1 ? `All ${fmtN(d.jobs.length)} are ${works[0][1].toLowerCase()} right now. ` : ''}${change('place', 'Change place')}`,
      groups: [pick('work', 'check', works, 'How you’d work'), pick('city', 'check', cities.map(c => [c, c]), 'Place')] },
    { id: 'exp', name: 'Experience', idle: `Experience: ${expShort(p.yoe).toLowerCase()}`, mine: true,
      note: `You have ${esc(p.yoe ? `${expShort(p.yoe).toLowerCase()} of experience` : 'no experience yet')}. ${change('role', 'Change it')}`,
      groups: [pick('exp', 'radio', EXP_OPTS(p.yoe))] },
    { id: 'visa', name: 'Visa', groups: [pick('sponsor', 'check', SPONSOR_OPTS, 'Sponsorship'),
      { head: 'The employer', kind: 'check', opts: [
        { k: 'everify', v: true, t: 'E-Verify', why: 'Enrolled, as a STEM OPT extension needs' },
        { k: 'capexempt', v: true, t: 'No lottery', why: 'Universities and nonprofit research, which can usually file an H-1B any time' }] }] },
    { id: 'date', name: 'Date posted', groups: [pick('date', 'radio', DATE_OPTS)] },
    { id: 'type', name: 'Job type', groups: [pick('type', 'check', TYPE_OPTS)] },
    { id: 'company', name: 'Company', groups: [pick('company', 'check', companies.map(c => [c, c]))] },
    { id: 'source', name: 'Source', groups: [pick('source', 'check', Object.keys(d.by_source).map(s => [s, s === 'Company site' ? 'Company career pages' : s]))] },
  ].map(x => ({ ...x, idle: x.idle || x.name, groups: x.groups.filter(g => g.opts.length > 1) })).filter(x => x.mine || x.groups.length);
  // A filter from a link or from last time that this list has no option for would be one nobody could see or turn off.
  for (const k of [...LISTS, 'match']) {
    const has = PANELS.flatMap(x => x.groups).flatMap(g => g.opts).filter(o => o.k === k).map(o => o.v);
    F[k] = Array.isArray(F[k]) ? F[k].filter(v => has.includes(v)) : has.includes(F[k]) ? F[k] : '';
  }
  const mins = Math.max(0, Math.round((Date.now() / 1000 - d.created) / 60));
  const agoTxt = mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : mins < 1440 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} d ago`;
  const chev = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  view.innerHTML = `<div class="app wrap page-in jobs-page">
    <div class="app-head"><div><h1 id="jobsH1">My jobs</h1>
        <p class="scored">Scored against <b>${esc(d.resume.filename)}</b> <button type="button" class="linkish" id="reupGo" title="PDF, DOCX or TXT">Replace</button><input type="file" accept=".pdf,.docx,.txt" hidden id="reup"></p>
        <p class="hint" id="upState" aria-live="polite"></p></div>
      <div class="right"><span class="hint">Updated ${agoTxt}</span><button class="btn sm" id="again">Check for new jobs</button></div></div>
    <div class="fbar-wrap">
      <div class="jobs-top">${jobSearchHTML(typed, `Find in these ${fmtN(d.jobs.length)} jobs: title, company, skill or place`)}
        <select id="sort" class="input" aria-label="Sort jobs"><option value="relevant">Most relevant</option><option value="score">Best score</option><option value="gain">Most to gain</option><option value="posted">Newest</option></select></div>
      <div class="fbar" role="toolbar" aria-label="Filter jobs">
        ${(pill => PANELS.filter(x => !MORE.includes(x.id)).map(pill).join('') + `
        <button type="button" class="fpill ftoggle" data-t="saved" aria-pressed="${F.saved}" id="savedPill">Saved</button>
        ${PANELS.filter(x => MORE.includes(x.id)).map(pill).join('')}
        <button type="button" class="fpill ftoggle fx" data-t="salary" aria-pressed="${F.salary}">Shows salary</button>
        <button type="button" class="linkish fmore" id="fmore" aria-expanded="false">More filters</button>`)(x =>
          `<button type="button" class="fpill${x.mine ? ' mine' : MORE.includes(x.id) ? ' fx' : ''}" data-pop="${x.id}" aria-expanded="false" aria-controls="fpop"><span>${esc(x.idle)}</span>${chev}</button>`)}
        <button type="button" class="linkish fclear" id="fclear">Clear all</button>
      </div>
      <div class="fpop" id="fpop" role="dialog" hidden></div>
    </div>
    ${me ? '' : `<div class="nudge slim"><div><b>Keep this search.</b> A free account saves it with your resume and your saved jobs, on every device.</div><button class="btn sm primary" data-auth="signup">Create a free account</button></div>`}
    <div class="jobs-layout">
      <section class="jobs-list" aria-label="Jobs">
        <div class="jl-count" id="count" aria-live="polite"></div>
        ${fine ? `<p class="kbd-hint"><span><kbd>J</kbd> <kbd>K</kbd> move</span><span><kbd>S</kbd> save</span><span><kbd>C</kbd> compare</span><button type="button" class="linkish" id="keysHelp">All keys</button></p>` : ''}
        <div id="rows" role="listbox" aria-label="Jobs"></div>
      </section>
      <aside class="job-detail" id="detail" aria-live="polite"></aside>
    </div>
    <div class="cmp-tray" id="cmpTray" role="region" aria-label="Jobs to compare" hidden></div></div>`;
  $('#sort').value = F.sort;
  $('#again').onclick = () => { state.results = null; runSearch(true); };
  $('#reupGo').onclick = () => $('#reup').click();
  wireUpload(null, $('#reup'), $('#upState'));
  // the filter bar wraps to a second row (and loses one when Clear all hides), so the job's panel, which sticks just
  // below it, reads its height from --fbar rather than a guess
  const fbarEl = $('.fbar-wrap'), jobsPage = $('.jobs-page');
  const fbarRO = new ResizeObserver(() => fbarEl.isConnected ? jobsPage.style.setProperty('--fbar', fbarEl.offsetHeight + 'px') : fbarRO.disconnect());
  fbarRO.observe(fbarEl);

  let list = [], sel = q?.get('job') || null, tab = q?.get('tab') || 'score', pop = null;
  const jd = {}, ai = {}, busy = new Set();  // busy: jobs whose resume is being polished in this tab right now
  // remembered between searches: the filters that mean the same in any search (a company or a city may not be there)
  const keep = () => store.set('oo.jobf2', Object.fromEntries(['date', 'exp', 'type', 'work', 'sponsor', 'match', 'salary', 'everify', 'capexempt', 'sort'].map(k => [k, F[k]])));
  const syncUrl = () => {
    const u = new URLSearchParams();
    for (const k of LISTS) if (F[k].length) u.set(k, F[k].map(encodeURIComponent).join(','));
    if (F.date) u.set('date', F.date);
    if (F.match) u.set('match', F.match);
    if (F.salary) u.set('salary', '1');
    if (F.everify) u.set('everify', '1');
    if (F.capexempt) u.set('capexempt', '1');
    if (F.exp) u.set('exp', F.exp);
    if (F.saved) u.set('saved', '1');
    if (F.sort !== 'relevant') u.set('sort', F.sort);
    if (cmp.length) u.set('cmp', cmp.map(encodeURIComponent).join(','));
    if (sel) { u.set('job', sel); u.set('tab', tab); }
    putUrl(`/my-jobs${String(u) ? '?' + u : ''}`);
  };
  let words = [];  // what's typed, as words: a job has to hold them all, in any order
  const readQ = () => { words = $('#q').value.toLowerCase().split(/[\s,]+/).filter(Boolean); };
  readQ();
  const relevance = j => j.score - Math.min(25, Math.max(0, (j.posted || j.seen ? daysOld(j) : 30) - 14) / 3);
  const test = {
    date: j => !F.date || daysOld(j) <= +F.date,
    exp: j => F.exp === 'any' || (F.exp === 'new' ? forNewGrads(j) && j.exp_ok : j.exp_ok || (F.exp === 'more' && j.min_years <= p.yoe + 2)),
    type: j => !F.type.length || F.type.includes(j.type),
    work: j => !F.work.length || F.work.includes(j.work),
    city: j => !F.city.length || F.city.some(c => j.cities.includes(c)) || (j.work === 'remote' && !j.cities.length),
    sponsor: j => !F.sponsor.length || F.sponsor.some(v => v === 'h1b' ? j.h1b?.new > 0 && !refuses(j) : v === (j.sponsor || 'unstated')),
    company: j => !F.company.length || F.company.includes(j.company),
    source: j => !F.source.length || F.source.includes(j.source),
    match: j => F.match !== 'exact' || !j.related,
    salary: j => !F.salary || !!j.salary,
    everify: j => !F.everify || !!j.everify,
    capexempt: j => !F.capexempt || !!j.cap_exempt,
    saved: j => !F.saved || !!j.status,
    q: j => words.every(w => j.hay.includes(w)),
  };
  const passes = (j, skip) => Object.keys(test).every(k => k === skip || test[k](j));
  const count = (k, v) => {  // jobs shown if filter k were just v, with every other filter as it is
    const was = F[k]; F[k] = Array.isArray(was) ? [v] : v;
    const n = d.jobs.reduce((n, j) => n + (passes(j, k) && test[k](j)), 0);
    F[k] = was;
    return n;
  };
  const isSet = k => Array.isArray(F[k]) ? F[k].length > 0 : F[k] !== F0[k];
  const isOn = ({ k, v }) => Array.isArray(F[k]) ? F[k].includes(v) : F[k] === v;
  function pills() {  // each pill names what it's set to: "Past week", "Austin", "Experience: under 1 year"
    for (const x of PANELS) {
      const b = $(`[data-pop="${x.id}"]`), set = x.groups.flatMap(g => g.opts).filter(o => isSet(o.k) && isOn(o)).map(o => o.t), on = set.length > 0;
      $('span', b).textContent = on ? some(set) : x.idle;
      b.classList.toggle('on', on);
      b.setAttribute('aria-label', `${x.name}${on ? ': ' + set.join(', ') : x.mine ? ': ' + x.idle.replace(/^Experience: /, '') : ''}`);
    }
    $$('[data-t]').forEach(b => b.setAttribute('aria-pressed', F[b.dataset.t]));
    const nSaved = d.jobs.filter(j => j.status).length;
    $('#savedPill').textContent = nSaved ? `Saved (${fmtN(nSaved)})` : 'Saved';
    $('#fclear').hidden = !(Object.keys(F0).some(k => k !== 'sort' && isSet(k)) || words.length);
  }
  const optOf = el => { const [g, i] = el.dataset.o.split('.'); return PANELS.find(x => x.id === pop).groups[g].opts[i]; };
  function fillPop() {  // the open panel's options and counts; redrawn in place so focus stays where it is
    const x = PANELS.find(x => x.id === pop), box = $('#fpop');
    if (box.dataset.k !== x.id) {
      box.dataset.k = x.id; box.setAttribute('aria-label', x.name);
      box.innerHTML = `${x.note ? `<p class="fpop-note">${x.note}</p>` : ''}
        ${x.groups.length ? `<div class="fpop-list">${x.groups.map(g => { const of = (g.head || x.name).toLowerCase(); return `<div role="group" aria-label="${esc(g.head || x.name)}">${x.groups.length > 1 ? `<h3>${g.head}</h3>` : ''}
          ${g.opts.length > 8 ? `<input class="input fpop-find" type="search" placeholder="Find a ${of}…" aria-label="Find a ${of}" autocomplete="off">` : ''}
          ${g.opts.map((o, i) => `<label class="fopt" data-o="${x.groups.indexOf(g)}.${i}"><input type="${g.kind === 'radio' ? 'radio' : 'checkbox'}" name="f-${o.k}"><span class="ft">${esc(o.t)}${o.why ? `<small>${esc(o.why)}</small>` : ''}</span><span class="fn"></span></label>`).join('')}</div>`; }).join('')}</div>` : ''}
        <div class="fpop-foot"><button type="button" class="linkish" data-reset>Reset</button><button type="button" class="btn sm primary" data-done></button></div>`;
    }
    for (const o of $$('.fopt', box)) {
      const opt = optOf(o), n = count(opt.k, opt.v), inp = $('input', o);
      inp.checked = isOn(opt);
      $('.fn', o).textContent = fmtN(n);
      o.classList.toggle('none', !n && !inp.checked);
    }
    $('[data-reset]', box).hidden = !x.groups.some(g => g.opts.some(o => isSet(o.k)));
    $('[data-done]', box).textContent = `Show ${fmtN(list.length)} ${list.length === 1 ? 'job' : 'jobs'}`;
  }
  function openPop(k) {
    if (pop === k) return closePop(true);
    closePop();
    pop = k;
    const b = $(`[data-pop="${k}"]`), box = $('#fpop'), wrap = $('.fbar-wrap');
    b.setAttribute('aria-expanded', 'true');
    box.dataset.k = ''; fillPop(); box.hidden = false;
    if (innerWidth > 600) {  // under its pill, kept inside the page
      const left = b.getBoundingClientRect().left - wrap.getBoundingClientRect().left;
      box.style.left = Math.max(0, Math.min(left, wrap.clientWidth - box.offsetWidth)) + 'px';
    } else box.style.left = '';
    // the box to type in, where that's all there is; else what's chosen now
    ((PANELS.find(x => x.id === k).groups.length < 2 && $('.fpop-find', box)) || $('.fopt input:checked', box) || $('.fopt input', box) || $('[data-done]', box)).focus();
  }
  function closePop(focus) {
    if (!pop) return;
    const b = $(`[data-pop="${pop}"]`);
    b?.setAttribute('aria-expanded', 'false');
    $('#fpop').hidden = true; $('#fpop').dataset.k = '';
    pop = null;
    if (focus) b?.focus();
  }
  const changed = () => { keep(); draw(); pills(); if (pop) fillPop(); };
  $('.fbar').addEventListener('click', e => {
    const b = e.target.closest('[data-pop]'); if (b) return openPop(b.dataset.pop);
    const m = e.target.closest('#fmore');
    if (m) { const all = $('.fbar').classList.toggle('all'); m.setAttribute('aria-expanded', all); m.textContent = all ? 'Fewer filters' : 'More filters'; return; }
    const t = e.target.closest('[data-t]'); if (t) { F[t.dataset.t] = !F[t.dataset.t]; return changed(); }
    if (e.target.closest('#fclear')) { Object.assign(F, { ...F0, sort: F.sort }); LISTS.forEach(k => F[k] = []); $('#q').value = ''; readQ(); closePop(); changed(); }
  });
  $('#fpop').addEventListener('change', e => {
    const inp = e.target.closest('.fopt input'); if (!inp) return;
    const { k, v } = optOf(inp.closest('.fopt'));
    F[k] = Array.isArray(F[k]) ? inp.checked ? [...F[k], v] : F[k].filter(x => x !== v) : v === true ? inp.checked : v;
    changed();
  });
  $('#fpop').addEventListener('click', e => {
    if (e.target.closest('[data-done]')) return closePop(true);
    if (e.target.closest('[data-reset]')) { PANELS.find(x => x.id === pop).groups.flatMap(g => g.opts).forEach(({ k }) => { F[k] = Array.isArray(F[k]) ? [] : F0[k]; }); changed(); $('.fopt input', $('#fpop'))?.focus(); }
  });
  $('#fpop').addEventListener('input', e => {
    if (!e.target.matches('.fpop-find')) return;
    const s = e.target.value.trim().toLowerCase();
    $$('.fopt', e.target.parentElement).forEach(o => { o.hidden = !!s && !$('.ft', o).textContent.toLowerCase().includes(s); });
  });
  view.onclick = e => { if (pop && !e.target.closest('#fpop, [data-pop]')) closePop(); };  // Escape: pageKeys below
  $('#sort').onchange = e => { F.sort = e.target.value; keep(); draw(); };
  $('#q').addEventListener('input', () => { readQ(); draw(); pills(); if (pop) fillPop(); });
  $('#q').addEventListener('keydown', e => {  // Enter or ↓: into the results
    if (e.key !== 'Enter' && e.key !== 'ArrowDown') return;
    e.preventDefault(); e.stopPropagation();
    const r = $('.jrow'); if (!r) return;
    select(r.dataset.k, e.key === 'Enter'); r.focus({ preventScroll: true });
    $('.jobs-layout').scrollIntoView({ block: 'nearest' });
  });

  const PAGE = 60;
  let drawn = 0, first = true;
  const moreRows = new IntersectionObserver(es => {  // the next rows, a screen before they're needed
    const el = es.find(x => x.isIntersecting)?.target; if (!el?.isConnected) return;
    const next = list.slice(drawn, drawn += PAGE);
    el.insertAdjacentHTML('beforebegin', next.map(j => jobRowHTML(j, cmp.includes(j.key))).join(''));
    moreRows.unobserve(el);
    if (drawn < list.length) moreRows.observe(el); else el.remove();
  }, { rootMargin: '900px' });
  function draw() {
    list = d.jobs.filter(j => passes(j));
    const recent = (a, b) => (b.posted || b.seen || '').localeCompare(a.posted || a.seen || '');
    if (F.sort === 'posted') list.sort(recent);
    else if (F.sort === 'gain') list.sort((a, b) => (b.potential - b.score) - (a.potential - a.score) || b.potential - a.potential);
    else if (F.sort === 'score') list.sort((a, b) => b.score - a.score || recent(a, b));
    // the titles asked for first, then score, with a posting losing a point for every three days it's past two weeks old
    else list.sort((a, b) => a.related - b.related || relevance(b) - relevance(a) || recent(a, b));
    const over = F.exp === '' || F.exp === 'more' ? d.jobs.filter(j => !test.exp(j) && passes(j, 'exp')).length : 0;
    $('#count').innerHTML = `<b>${fmtN(list.length)}</b> ${list.length === 1 ? 'job' : 'jobs'}` + (over ? ` <button class="linkish" id="showOver">${fmtN(over)} more ask for more experience</button>` : '');
    $('#showOver')?.addEventListener('click', () => { F.exp = 'any'; changed(); });
    // What's typed is looked for among the jobs the filters leave; the ones they hide are counted, one press away.
    const hid = words.length ? d.jobs.reduce((n, j) => n + test.q(j), 0) - list.length : 0;
    if (hid && list.length) $('#count').innerHTML += ` <button type="button" class="linkish" id="allF">${fmtN(hid)} more match without your filters</button>`;
    drawn = PAGE;
    $('#rows').innerHTML = list.length ? list.slice(0, drawn).map(j => jobRowHTML(j, cmp.includes(j.key))).join('') + (list.length > drawn ? '<div class="more-rows"></div>' : '')
      : hid ? `<div class="jd-empty"><b>${fmtN(hid)} ${hid === 1 ? 'job matches' : 'jobs match'} “${esc($('#q').value.trim())}”</b>, but your filters hide ${hid === 1 ? 'it' : 'them'}.<br>
        <div class="ob-actions" style="justify-content:center;margin-top:14px"><button type="button" class="btn primary" id="allF">Show ${hid === 1 ? 'it' : 'them'}</button></div></div>`
      : words.length ? `<div class="jd-empty">None of your ${fmtN(d.jobs.length)} jobs mention “${esc($('#q').value.trim())}”.<br>
        <div class="ob-actions" style="justify-content:center;margin-top:14px"><button type="button" class="btn" id="clearF">Clear the search</button><button type="button" class="btn ghost" data-findall>Search every opening</button></div></div>`
      : F.saved && !d.jobs.some(j => j.status) ? `<div class="jd-empty">Nothing saved yet. Press <kbd>S</kbd> on a job, or its Save button, to keep it here.<br>
        <div class="ob-actions" style="justify-content:center;margin-top:12px"><button class="btn sm" id="clearF">Show all jobs</button></div></div>`
      : `<div class="jd-empty">No jobs fit these filters.${d.total ? '' : ' Try more titles, more cities or another way of working.'}<br>
        <div class="ob-actions" style="justify-content:center;margin-top:12px">${d.total ? '<button class="btn sm" id="clearF">Clear filters</button>' : ''}<a class="btn sm" href="/start?step=role">Change what I’m looking for</a></div></div>`;
    const widen = e => { Object.assign(F, { ...F0, sort: F.sort, exp: 'any' }); LISTS.forEach(k => F[k] = []); if (e.currentTarget.id === 'clearF') { $('#q').value = ''; readQ(); } changed(); };
    $('#clearF')?.addEventListener('click', widen); $('#allF')?.addEventListener('click', widen);
    moreRows.disconnect(); if ($('.more-rows')) moreRows.observe($('.more-rows'));
    // the panel follows the list: the job that was open while it's still in it, else the first
    if (!list.some(j => j.key === sel) && !(first && d.jobs.some(j => j.key === sel))) sel = list[0]?.key ?? null;
    first = false;
    select(sel, false);
  }
  // Filters remembered from last time that leave nothing at all in this list are let go, rather than opening on an empty page.
  if (!inUrl && !words.length && !d.jobs.some(j => passes(j))) { Object.assign(F, { ...F0, sort: F.sort }); LISTS.forEach(k => F[k] = []); }
  pills();

  function select(key, open = true, newTab) {
    if (newTab) tab = newTab; else if (key !== sel) tab = 'score';
    sel = key;
    $$('.jrow').forEach(r => { const on = r.dataset.k === key; r.classList.toggle('on', on); r.setAttribute('aria-selected', on); });
    const j = d.jobs.find(x => x.key === key);
    if (!j) { $('#detail').innerHTML = '<div class="jd-empty">Pick a job to see your score.</div>'; return; }
    syncUrl();
    if (tab === 'about' && !jd[key]) {
      jd[key] = { loading: true };
      api('/api/jobs/detail?key=' + encodeURIComponent(key)).then(r => jd[key] = r, e => jd[key] = { error: e.message })
        .then(() => { if (sel === key && tab === 'about') select(key, false, 'about'); });
    }
    if (tab === 'ai' && aiByJob[key] && !ai[key]) {  // the one written for this job before: fetch it in full
      ai[key] = { loading: true };
      api(`/api/ai-resume/${aiByJob[key].id}`).then(r => ai[key] = r, e => ai[key] = { error: e.message })
        .then(() => {
          if (sel === key && tab === 'ai') select(key, false, 'ai');
          const r = ai[key];  // made before page fitting existed, or the fit was cut short: fit it now
          if (r?.status === 'done' && r.resume && !r.resume.fit && !busy.has(key)) {
            const j = d.jobs.find(x => x.key === key); busy.add(key);
            fitResume(r).then(f => { ai[key] = f; aiByJob[key] = f; }, () => {}).finally(() => { busy.delete(key); if (sel === key && tab === 'ai') select(key, false, 'ai'); });
          }
        });
    }
    $('#detail').innerHTML = jobPanelHTML(j, tab, { jd: jd[key], ai: ai[key] || aiByJob[key], me: state.me, cfg, profile: state.profile, busy: busy.has(key),
                                                    comparing: cmp.includes(key) });
    if (open && innerWidth <= 900) $('#detail').classList.add('open');
    if (tab === 'ai') requestAnimationFrame(fitMini);
    if (tab === 'ai' && !state.plans) loadPlans().then(() => { if (sel === key && tab === 'ai') select(key, false, 'ai'); });  // the passes, with prices
  }

  async function write(j) {
    if (!state.me?.pro) return select(j.key, false, 'ai');  // the tab says what a pass does and what it costs
    const pasted = ($('#jdPaste')?.value || '').trim();
    ai[j.key] = { starting: true }; select(j.key, false, 'ai');
    let r;
    try { r = await api('/api/ai-resume', { method: 'POST', json: { job_key: j.key, jd: pasted } }); }
    catch (e) {
      if (e.status === 402 || e.status === 429) { await loadMe(); if (state.me) d.ai = state.me.ai; }  // the pass ended, or ran out in another tab
      ai[j.key] = e.status === 402 ? null : { error: e.message, start: true }; if (sel === j.key) select(j.key, false, 'ai'); return; }
    await polish(j, r);
  }
  async function polish(j, r, finish = false) {
    if (busy.has(j.key)) return;
    busy.add(j.key);
    if (r.usage) d.ai = state.me.ai = r.usage;
    ai[j.key] = r; aiByJob[j.key] = r; if (sel === j.key) select(j.key, false, 'ai');
    while (r.status !== 'done') {
      try { r = await api(`/api/ai-resume/${r.id}/next`, { method: 'POST', json: { finish } }); }
      catch (e) {
        if (e.status === 409) { await new Promise(ok => setTimeout(ok, 4000)); r = await api(`/api/ai-resume/${r.id}`).catch(() => r); if (r.status === 'busy') { r.status = 'running'; } continue; }
        r = { ...r, error: e.message };
      }
      if (r.usage) d.ai = state.me.ai = r.usage;
      ai[j.key] = r; aiByJob[j.key] = r;
      if (r.error) break;
      if (sel === j.key && tab === 'ai') select(j.key, false, 'ai');
    }
    if (r.status === 'done' && !r.resume?.fit) {
      if (sel === j.key && tab === 'ai') select(j.key, false, 'ai');
      try { r = await fitResume(r); } catch (e) { toast(e.message); }
      ai[j.key] = r; aiByJob[j.key] = r;
    }
    busy.delete(j.key);
    if (sel === j.key && tab === 'ai') select(j.key, false, 'ai');
    if (r.status === 'done') toast(`Your resume for ${j.title} is ready`);
  }

  /* Power tools: save (S), compare (C), open the posting (O). */
  const redrawRow = j => $(`.jrow[data-k="${CSS.escape(j.key)}"]`)?.replaceWith(htmlEl(jobRowHTML(j, cmp.includes(j.key))));
  async function toggleSave(j) {
    if (j.status && j.status !== 'saved') return toast(`Already in your tracker as ${statusLabel(j.status)}`);
    const on = !j.status;
    if (me) {
      try { await setStatus(j, on ? 'saved' : ''); } catch (err) { return toast(err.message); }
    } else {
      const mine = new Set(store.get('ho.saved', []));
      on ? mine.add(j.key) : mine.delete(j.key);
      store.set('ho.saved', [...mine]);
      j.status = on ? 'saved' : '';
      toast(on ? 'Saved. A free account keeps your saved jobs on every device.' : 'Removed from saved');
    }
    redrawRow(j); pills();
    if (F.saved && !on) draw(); else if (sel === j.key) select(sel, false);
  }
  function toggleCompare(j) {
    if (cmp.includes(j.key)) cmp = cmp.filter(k => k !== j.key);
    else {
      if (cmp.length >= 3) return toast('You can compare up to 3 jobs. Remove one first.');
      cmp = [...cmp, j.key];
    }
    redrawRow(j); tray(); syncUrl();
    if (sel === j.key) select(sel, false);
  }
  function tray() {
    const el = $('#cmpTray'); if (!el) return;
    const jobs = cmp.map(k => d.jobs.find(j => j.key === k)).filter(Boolean);
    el.hidden = !jobs.length;
    el.innerHTML = `<div class="cmp-in"><span class="cmp-label">Compare</span>
      <ul class="cmp-picks">${jobs.map(j => `<li>${logoHTML(j.company, false, j.domain)}<span class="cmp-t"><b>${esc(j.title)}</b><small>${esc(j.company)}</small></span>
        <button type="button" class="icon-btn" data-uncmp="${esc(j.key)}" aria-label="Remove ${esc(j.title)} from compare">✕</button></li>`).join('')}
        ${jobs.length < 3 ? `<li class="cmp-slot">${jobs.length < 2 ? 'Pick one more' : 'Add a third'} with <kbd>C</kbd></li>` : ''}</ul>
      <div class="cmp-acts"><button type="button" class="btn sm ghost" data-cmpclear>Clear</button>
        <button type="button" class="btn sm primary" data-cmpgo ${jobs.length < 2 ? 'disabled' : ''}>Compare ${jobs.length} jobs</button></div></div>`;
  }
  function openCompare() {
    const jobs = cmp.map(k => d.jobs.find(j => j.key === k)).filter(Boolean);
    if (jobs.length < 2) return toast('Pick at least two jobs to compare');
    const best = (vals, hi = true) => { const m = hi ? Math.max(...vals) : Math.min(...vals); return vals.map(v => vals.filter(x => x === m).length < vals.length && v === m); };
    const row = (label, cells, marks = []) => `<tr><th scope="row">${label}</th>${cells.map((c, i) => `<td${marks[i] ? ' class="cmp-best"' : ''}>${c}</td>`).join('')}</tr>`;
    const html = `<h2 class="cmp-h">Side by side</h2>
      <div class="cmp-wrap"><table class="cmp-table">
        <thead><tr><td></td>${jobs.map(j => `<th scope="col"><div class="cmp-head">${logoHTML(j.company, true, j.domain)}<b>${esc(j.title)}</b><span>${esc(j.company)}</span></div></th>`).join('')}</tr></thead>
        <tbody>
          ${row('Your score', jobs.map(j => `<b class="cmp-num" style="color:${tierColor(j.score)}">${j.score}</b>`), best(jobs.map(j => j.score)))}
          ${row('After a rewrite', jobs.map(j => `<b class="cmp-num" style="color:${tierColor(j.potential)}">${j.potential}</b>`), best(jobs.map(j => j.potential)))}
          ${PARTS.map(([k, label, max]) => row(label, jobs.map(j => `${j.parts[k]}<small>/${max}</small>`), best(jobs.map(j => j.parts[k])))).join('')}
          ${row('Experience asked', jobs.map(j => `<span class="${j.exp_ok ? '' : 'cmp-warn'}">${esc(expAsked(j))}</span>`))}
          ${row('Pay', jobs.map(j => j.salary ? esc(lpa(j.salary)) : '<span class="hint">Not stated</span>'))}
          ${row('Visa sponsorship', jobs.map(j => esc(SPONSOR_SHORT[j.sponsor] || 'Not stated')))}
          ${row('H-1B cap', jobs.map(j => j.cap_exempt ? `Usually exempt <small>· ${esc(j.cap_exempt.label)}</small>` : '<span class="hint">Lottery, as usual</span>'))}
          ${row('E-Verify (STEM OPT)', jobs.map(j => j.everify ? 'Enrolled' : '<span class="hint">Not found</span>'))}
          ${row('New H-1Bs (USCIS)', jobs.map(j => j.h1b ? `<span title="${esc(h1bTitle(j.h1b, j.company))}">${fmtN(j.h1b.new)}<small> in FY${j.h1b.fy}</small></span>` : '<span class="hint">No record found</span>'))}
          ${row('Where', jobs.map(j => `${esc(j.location || '')}<br><small>${esc(WORK_SHORT[j.work] || 'On-site')}</small>`))}
          ${row('Posted', jobs.map(j => j.posted ? ago(j.posted) : j.seen ? `Found ${ago(j.seen)}` : '<span class="hint">No date</span>'))}
          ${row('Skills you have', jobs.map(j => `<div class="chips">${chipsHTML(j.matched.slice(0, 8), 'ok') || '<span class="hint">None</span>'}</div>`), best(jobs.map(j => j.matched.length)))}
          ${row('Skills you’re missing', jobs.map(j => `<div class="chips">${chipsHTML(j.missing.filter(m => !j.can_add.includes(m)).slice(0, 8), 'miss') || '<span class="hint">None</span>'}</div>`))}
          <tr><th scope="row"></th>${jobs.map(j => `<td><a class="btn sm primary" href="${esc(j.url)}" target="_blank" rel="noopener">Apply ↗</a> <button type="button" class="btn sm" data-cmpopen="${esc(j.key)}">Open</button></td>`).join('')}</tr>
        </tbody></table></div>
      <p class="hint">Best in each row is marked. Scores are for the resume you uploaded.</p>`;
    openModal(html, true, true);
    $('#modalCard').classList.add('cmp-card');
    $('#modalCard').onclick = e => { const b = e.target.closest('[data-cmpopen]'); if (b) { closeModal(); select(b.dataset.cmpopen); $(`.jrow[data-k="${CSS.escape(b.dataset.cmpopen)}"]`)?.scrollIntoView({ block: 'center' }); } };
  }
  function keysHelp() {
    openModal(`<h2>Keyboard shortcuts</h2>
      <dl class="keys">${[['J or ↓', 'Next job'], ['K or ↑', 'Previous job'], ['S', 'Save or unsave the job'], ['C', 'Add to compare, or take it out'],
        ['O', 'Open the posting on the employer’s site'], ['/', 'Search pages, jobs and companies'], ['Ctrl K', 'Search, from anywhere'], ['Esc', 'Close a panel']]
        .map(([k, t]) => `<div><dt>${k.split(' or ').map(x => `<kbd>${x}</kbd>`).join(' or ')}</dt><dd>${t}</dd></div>`).join('')}</dl>`);
  }
  $('#keysHelp')?.addEventListener('click', keysHelp);
  $('#cmpTray').addEventListener('click', e => {
    const x = e.target.closest('[data-uncmp]'); if (x) { const j = d.jobs.find(y => y.key === x.dataset.uncmp); if (j) toggleCompare(j); return; }
    if (e.target.closest('[data-cmpclear]')) { const was = cmp; cmp = []; was.forEach(k => { const j = d.jobs.find(y => y.key === k); if (j) redrawRow(j); }); tray(); syncUrl(); if (sel) select(sel, false); return; }
    if (e.target.closest('[data-cmpgo]')) openCompare();
  });
  tray();

  $('#rows').addEventListener('click', e => { const r = e.target.closest('.jrow'); if (r) select(r.dataset.k); });
  $('#detail').addEventListener('click', async e => {
    const t = e.target.closest('[data-act]'); if (!t) return;
    const j = d.jobs.find(x => x.key === sel); if (!j) return;
    const act = t.dataset.act, cur = ai[sel] || aiByJob[sel];
    if (act === 'close') return $('#detail').classList.remove('open');
    if (act === 'save') return toggleSave(j);
    if (act === 'compare') return toggleCompare(j);
    if (act === 'tab') return select(sel, false, t.dataset.tab);
    if (act === 'write') { if (tab !== 'ai') select(sel, false, 'ai'); return write(j); }
    if (act === 'go-ai') return select(sel, false, 'ai');
    if (act === 'continue' && cur?.id) return polish(j, { ...cur, error: '' });
    if (act === 'finish' && cur?.id) return polish(j, { ...cur, error: '' }, true);
    if (act === 'login') return openAuth(act, false, { next: `/my-jobs?job=${encodeURIComponent(j.key)}&tab=ai`, after: () => { state.results = null; renderJobs(new URLSearchParams(`job=${encodeURIComponent(j.key)}&tab=ai`)); } });
    if (act === 'notify') { await notifyMe(''); return state.me && select(sel, false, 'ai'); }
    if (act === 'buy') { store.set('oo.wantJob', { key: j.key, title: j.title, at: Date.now() }); return checkout(t.dataset.plan); }  // afterPayment comes back to it
    if (act === 'pdf' && cur?.resume) return printResume(cur.resume);
    if (act === 'tex' && cur?.resume) return downloadTeX(cur.resume);
    if (act === 'builder' && cur?.resume) return toBuilder(cur.resume);
    if (act === 'copy') navigator.clipboard?.writeText($(t.dataset.src).innerText).then(() => toast('Copied'), () => toast('Copy failed, select the text instead'));
    if (act === 'applied') {
      try { await setStatus(j, 'applied'); redrawRow(j); pills(); select(sel, false); } catch (err) { toast(err.message); }
    }
  });
  $('#detail').addEventListener('change', async e => {
    if (e.target.dataset.act !== 'status') return;
    const j = d.jobs.find(x => x.key === sel);
    try { await setStatus(j, e.target.value); redrawRow(j); pills(); select(sel, false); }
    catch (err) { toast(err.message); }
  });
  pageKeys = e => {
    if (e.key === 'Escape' && pop) { e.preventDefault(); return closePop(true); }
    if (!$('#rows') || e.target.matches?.('input, textarea, select, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!$('#modal').hidden || $('dialog[open]')) return;  // a dialog has the keys
    const cur = d.jobs.find(x => x.key === sel);
    const k = e.key.toLowerCase();
    if (k === 's' && cur) { e.preventDefault(); return toggleSave(cur); }
    if (k === 'c' && cur) { e.preventDefault(); return toggleCompare(cur); }
    if (k === 'o' && cur) { e.preventDefault(); return window.open(cur.url, '_blank', 'noopener'); }
    if (e.key === '?') { e.preventDefault(); return keysHelp(); }
    const dir = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 }[e.key];
    if (!dir || !list.length) return;
    e.preventDefault();
    const i = Math.max(0, Math.min(list.length - 1, list.findIndex(x => x.key === sel) + dir));
    select(list[i].key, false);
    const row = $(`.jrow[data-k="${CSS.escape(list[i].key)}"]`);
    row?.focus({ preventScroll: true }); row?.scrollIntoView({ block: 'nearest' });
  };
  draw();
  if (typing) { const el = $('#q'); el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); }
  // The boards are asked which of the top postings have closed once the page is up; the ones that have leave the list.
  if (d.check?.length) api('/api/results/closed', { method: 'POST', json: { keys: d.check } }).then(r => {
    const gone = new Set(r.closed); if (!gone.size || !$('#rows')?.isConnected || state.results !== d) return;
    const was = d.jobs.length, open = gone.has(sel);
    d.jobs = d.jobs.filter(j => !gone.has(j.key)); d.check = [];
    if (d.jobs.length === was) return;
    cmp = cmp.filter(k => !gone.has(k)); tray();
    const y = scrollY; draw(); pills(); scrollTo(0, y);
    if (open) toast('That posting has just closed, so it’s off your list');
  }, () => {});
  const go = q?.get('write') === '1' && state.me && sel && d.jobs.find(x => x.key === sel);
  if (go) {
    history.replaceState(null, '', `/my-jobs?job=${encodeURIComponent(sel)}&tab=ai`);
    if (!aiByJob[sel]) write(go); else select(sel, false, 'ai');
  }
  if ((go || q?.get('job')) && sel && innerWidth <= 900) $('#detail').classList.add('open');  // phones: the job's sheet
}

function jobRowHTML(j, comparing = false) {
  const gain = j.potential - j.score;
  const where = (j.location || '').replace(/(^|,\s*)(work from home|remote|anywhere in india[^,]*)/gi, '').replace(/^[,\s]+|[,\s]+$/g, '');
  return `<button class="jrow${comparing ? ' in-cmp' : ''}" data-k="${esc(j.key)}" role="option" aria-label="${esc(`${j.title} at ${j.company}, score ${j.score}${j.status === 'saved' ? ', saved' : ''}${comparing ? ', in compare' : ''}`)}">
    ${logoHTML(j.company, false, j.domain)}
    <span class="jmain">
      <span class="jtitle">${esc(j.title)}</span>
      <span class="jco">${esc(j.company)}</span>
      <span class="jsub">${bits(where && esc(where), esc(WORK_SHORT[j.work] || 'On-site'), j.salary && esc(lpa(j.salary)),
        j.posted ? `<i class="${daysOld(j) <= 3 ? 'fresh' : ''}">${ago(j.posted)}</i>` : j.seen ? `found ${ago(j.seen)}` : '')}</span>
      <span class="jtags">${jobExpTag(j)}${j.type && j.type !== 'full-time' ? `<span class="tagx">${TYPE_SHORT[j.type]}</span>` : ''}${j.related ? '<span class="tagx rel" title="Not a title you searched for, but the same kind of work">Related title</span>' : ''}${SPONSOR_SHORT[j.sponsor] ? `<span class="tagx ${j.sponsor === 'yes' ? 'ok' : 'warn'}" title="From the posting’s own words">${SPONSOR_SHORT[j.sponsor]}</span>` : ''}${capTag(j)}${h1bTag(j)}</span>
    </span>
    <span class="jscore"><span class="pill" style="--t:${tierColor(j.score)}">${j.score}</span>${gain > 0 ? `<span class="gain" title="Up to ${j.potential} rewritten for this job">up to ${j.potential}</span>` : ''}${j.status ? `<span class="st-dot st-${j.status}">${esc(statusLabel(j.status))}</span>` : ''}${comparing ? '<span class="st-dot st-cmp">Comparing</span>' : ''}</span>
  </button>`;
}

// The visa answer in one look: what the posting refuses, or else the company's own H-1B record.
const stampFor = j => !window.Stamp ? '' : refuses(j) ? Stamp.no(j.sponsor === 'citizen' ? ['Citizens or', 'green card only'] : ['Won’t', 'sponsor'], 'The posting says so')
  : j.h1b?.new > 0 ? Stamp.svg({ name: j.company, h1b: j.h1b }) : '';
function jobPanelHTML(j, tab, ctx) {
  const tabs = [['score', 'Your score'], ['about', 'About the job'], ['ai', 'AI resume']];
  return `<div class="jd-in">
    <button class="icon-btn sheet-close" data-act="close" aria-label="Close">✕</button>
    <div class="jd-head"><div class="jd-who">${logoHTML(j.company, true, j.domain)}<div style="min-width:0"><h2>${esc(j.title)}</h2><div class="co">${esc(j.company)}</div></div></div>${stampFor(j)}</div>
    <dl class="jd-meta">${[
      ['Location', j.location && esc(j.location)], ['Work style', esc(WORK_SHORT[j.work] || 'On-site')],
      ['Experience', esc(expAsked(j, '')), j.exp_ok ? '' : 'm-bad'],
      ['Pay', j.salary && esc(lpa(j.salary))],
      ['Sponsorship', SPONSOR_SHORT[j.sponsor] && `<span title="From the posting’s own words">${SPONSOR_SHORT[j.sponsor]}</span>`, j.sponsor === 'yes' ? 'm-ok' : j.sponsor ? 'm-bad' : ''],
      ['E-Verify', j.everify ? 'Enrolled' : 'Not found', j.everify ? 'm-ok' : ''],
      [j.posted ? 'Posted' : 'Found', j.posted ? ago(j.posted) : j.seen ? ago(j.seen) : ''], ['Read from', esc(j.source)],
    ].map(([k, v, cls]) => `<div class="${v ? cls || '' : 'm-none'}"><dt>${k}</dt><dd>${v || 'Not stated'}</dd></div>`).join('')}</dl>
    ${j.exp_ok ? '' : `<div class="warn">This posting asks for <b>${j.min_years}+ years</b> of experience, more than the ${esc(expShort(state.results?.prefs?.yoe ?? 0).toLowerCase())} you told us. You can still apply, but expect it to be filtered.</div>`}
    <div class="jd-actions${ctx.me ? ' signed' : ''}">
      <a class="btn primary" href="${esc(j.url)}" target="_blank" rel="noopener">Apply on ${esc(j.source === 'Company site' ? 'the company site' : j.source)} ↗</a>
      ${!j.status || j.status === 'saved' ? `<button class="btn" data-act="save" aria-pressed="${j.status === 'saved'}" title="S">${j.status === 'saved' ? 'Saved' : 'Save'}</button>` : ''}
      <button class="btn" data-act="compare" aria-pressed="${!!ctx.comparing}" title="C">${ctx.comparing ? 'In compare' : 'Compare'}</button>
      ${ctx.me ? `${j.status ? '' : '<button class="btn" data-act="applied">I applied</button>'}
        <select class="input status-sel" data-act="status" aria-label="Tracker status"><option value="">${j.status ? 'Remove from tracker' : 'Track this job…'}</option>${STATUSES.map(([v, t]) => `<option value="${v}" ${j.status === v ? 'selected' : ''}>${t}</option>`).join('')}</select>` : ''}
    </div>
    <div class="dtabs" role="tablist">${tabs.map(([k, t]) => `<button role="tab" data-act="tab" data-tab="${k}" aria-selected="${tab === k}">${t}</button>`).join('')}</div>
    ${tab === 'about' ? jobAboutHTML(j, ctx.jd) : tab === 'ai' ? aiTabHTML(j, ctx) : scoreTabHTML(j, ctx)}
  </div>`;
}

function duoHTML(now, after, afterLabel) {
  return `<div class="score-duo">
    <div><b style="color:${tierColor(now)}">${now}</b><span>Your resume now</span></div>
    <span class="duo-arrow">${ARROW}</span>
    <div><b style="color:${tierColor(after)}">${after}</b><span>${esc(afterLabel)}</span></div></div>`;
}
function partsHTML(now, after) {
  return `<div class="parts" role="table" aria-label="What makes up the score">
    <div class="parts-row head" role="row"><span role="columnheader">Part</span><span role="columnheader">Now</span><span role="columnheader">${after ? 'After' : ''}</span></div>
    ${PARTS.map(([k, label, max]) => `<div class="parts-row" role="row"><span role="cell">${label}</span>
      <span role="cell" class="pv"><i style="--w:${Math.max(0, (now?.[k] || 0) / max * 100)}%"></i><b>${now?.[k] ?? 0}</b>/${max}</span>
      ${after ? `<span role="cell" class="pv after"><i style="--w:${Math.max(0, (after[k] || 0) / max * 100)}%"></i><b>${after[k] ?? 0}</b>/${max}</span>` : '<span></span>'}</div>`).join('')}</div>`;
}
const ARROW = '<svg class="to" viewBox="0 0 24 12" width="24" height="12" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false"><path d="M0 6h22M17 1l5 5-5 5"/></svg><span class="sr-only"> to </span>';
const chipsHTML = (xs, cls = '') => xs.map(s => `<span class="chip ${cls}">${esc(s)}</span>`).join('');

const midnight = u => `midnight Eastern (${new Date(u.resets_at * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })} your time)`;
function aiAllowance(ctx) {
  const u = state.results?.ai || ctx.me?.ai;
  if (!ctx.me?.pro || !u) return `AI resumes come with a pass${passes().length ? `, from ${money(Math.min(...passes().map(priceOf)))}` : ''}.`;
  if (!u.credits) return 'You’ve used every AI resume in your pass.';
  return `${aiResumes(u.credits)} left in your pass. ${u.left ? `You can write ${u.left}${u.used ? ' more' : ''} today.` : `More after ${midnight(u)}.`}`;
}

function scoreTabHTML(j, ctx) {
  const gain = j.potential - j.score;
  return `<div class="jd-sec">${duoHTML(j.score, j.potential, gain > 0 ? 'Up to, rewritten for this job' : 'Already about as high as a rewrite can go')}
      <p class="hint" style="margin:10px 0 0">How well your resume reads to this posting, the way an applicant tracking system and a recruiter read it.${j.partial ? ' This site lists only the job’s skills, so the score uses those.' : ''}</p></div>
    <div class="jd-sec">${partsHTML(j.parts, j.potential_parts)}
      <p class="hint" style="margin:10px 0 0">A rewrite puts the job title in your headline, names skills your resume already shows, and fixes the basics it can. It can’t add skills or experience you don’t have, so those stay as they are.</p></div>
    <div class="jd-sec"><h4>Keywords you have <i class="n">${j.matched.length}</i></h4><div class="chips">${chipsHTML(j.matched) || '<span class="hint">None detected yet.</span>'}</div></div>
    ${j.can_add.length ? `<div class="jd-sec"><h4>Your resume shows these but doesn’t name them <i class="n">${j.can_add.length}</i></h4><div class="chips">${chipsHTML(j.can_add, 'add')}</div><p class="hint" style="margin:8px 0 0">The rewrite names them, because your work already shows them.</p></div>` : ''}
    <div class="jd-sec"><h4>Keywords you don’t have <i class="n">${j.missing.filter(m => !j.can_add.includes(m)).length}</i></h4><div class="chips">${chipsHTML(j.missing.filter(m => !j.can_add.includes(m)), 'miss') || '<span class="hint">None. Your resume covers every skill this posting names.</span>'}</div>
      ${j.missing.length ? '<p class="hint" style="margin:8px 0 0">We never add these. If you do know one, add it to your resume first.</p>' : ''}</div>
    <div class="jd-sec ai-cta">${ctx.ai?.status === 'done' ? `<button class="btn primary" data-act="go-ai">See your resume for this job</button>`
      : `<button class="btn primary" data-act="write">Write my resume for this job</button>`}
      <p class="hint">${esc(aiAllowance(ctx))}</p></div>`;
}

// Two answers kept apart: what this posting says, and what the company has done (USCIS approvals in a past year).
function visaHTML(j) {
  const says = { yes: 'The posting says it sponsors visas.', no: 'The posting says it won’t sponsor a visa.', citizen: 'The posting asks for US citizenship or a green card.' }[j.sponsor] || 'The posting doesn’t say.';
  const h = j.h1b;
  const past = !h ? `We found no USCIS H-1B record for ${esc(j.company)}. That can mean it files under another legal name, not that it never sponsors.`
    : `USCIS approved <b>${fmtN(h.new)}</b> new H-1B petition${h.new === 1 ? '' : 's'} for ${esc(j.company)} in fiscal ${h.fy}${h.prev_new != null ? ` (${fmtN(h.prev_new)} the year before)` : ''}, and ${fmtN(h.cont)} extension${h.cont === 1 ? '' : 's'} and transfers.`;
  return `<div class="jd-sec"><h4>Visa sponsorship</h4><p>${says}</p><p>${past}</p>
    <p class="hint">Past approvals are the company’s history, not a promise for this job. <a class="linkish" href="${H1B_SRC}" target="_blank" rel="noopener">USCIS H-1B Employer Data Hub ↗</a></p></div>
    ${j.cap_exempt ? `<div class="jd-sec"><h4>H-1B cap: usually exempt</h4><p>${esc(j.cap_exempt.why)} Employers like this can usually file an H-1B outside the yearly cap, so without the lottery and at any time of year.</p>
    <p class="hint">How a role is filed is the employer’s call, so ask early. A cap-exempt H-1B doesn’t carry over: moving later to a regular company goes through the lottery.</p></div>` : ''}
    <div class="jd-sec"><h4>E-Verify, for STEM OPT</h4><p>${j.everify ? `${esc(j.company)} is enrolled in E-Verify, so this job can count toward a STEM OPT extension.`
      : `We found no E-Verify enrollment for ${esc(j.company)}. It may be enrolled under another legal name: ask before counting on a STEM OPT extension here.`}</p>
    <p class="hint">Enrollment can cover only some of a company’s offices. Ask the employer for its E-Verify company ID, which goes on your Form I-983. <a class="linkish" href="${EV_SRC}" target="_blank" rel="noopener">E-Verify Employer Search ↗</a></p></div>`;
}

function jobAboutHTML(j, r) {
  if (!r || r.loading) return `<div class="jd-sec"><div class="spinner"></div></div>`;
  if (r.error) return `<div class="jd-sec"><p class="hint">${esc(r.error)}</p></div>`;
  const lines = String(r.description || '').split(/\n+/).map(x => x.trim()).filter(Boolean);
  const body = lines.length ? lines.map(l => /^[-•*·]\s*/.test(l) ? `<li>${esc(l.replace(/^[-•*·]\s*/, ''))}</li>` : `<p>${esc(l)}</p>`).join('') : '';
  return `${r.closed ? `<div class="jd-sec exp-box bad" role="status"><h4>This posting has closed</h4><p>${esc(j.company)} took it off its job board since we last read it, so you can’t apply to it any more. It won’t show in your matches again.</p></div>` : ''}<div class="jd-sec exp-box ${j.exp_ok ? (r.min_years == null && !forNewGrads(j) ? '' : 'ok') : 'bad'}"><h4>Experience required</h4>
      <p class="exp-big">${esc(expAsked(j, 'Not stated in the posting'))}</p>
      ${r.experience_line ? `<blockquote>“${esc(r.experience_line)}”<cite>From the posting</cite></blockquote>` : ''}</div>
    ${visaHTML(j)}
    <div class="jd-sec"><h4>Job description</h4>
      ${r.partial ? `<p class="hint">${esc(j.source)} shows the full description only on its own site. Here are the skills it lists. <a href="${esc(j.url)}" target="_blank" rel="noopener" class="linkish">Read the full posting ↗</a></p>` : ''}
      <div class="jd-text">${body || '<p class="hint">The company hasn’t published a description here. Open the posting to read it.</p>'}</div>
      <p class="hint" style="margin-top:14px">From the original posting. <a class="linkish" href="${esc(j.url)}" target="_blank" rel="noopener">Open it ↗</a></p></div>`;
}

function aiTabHTML(j, ctx) {
  const r = ctx.ai;
  if (!ctx.me?.pro && !r?.id && !r?.loading) return paywallHTML(j);
  if (!r || r.start || r.starting) {
    if (r?.error) return `<div class="tool-empty"><p>${esc(r.error)}</p><button class="btn primary" data-act="write">Try again</button></div>`;
    if (r?.starting) return aiProgressHTML({ stage: 0, of: ctx.cfg?.writer ? 4 : 1, stages: ctx.cfg?.writer ? AI_STAGES : ['Tailoring your resume'] }, true);
    const u = state.results?.ai || ctx.me.ai;
    if (u && !u.credits) return paywallHTML(j, 'You’ve used every AI resume in your pass', 'Another pass adds its resumes and its days to what you have.');
    if (u && !u.left) return `<div class="tool-empty"><h4>That’s ${u.limit} AI resumes today</h4><p>${aiResumes(u.credits)} left in your pass. You can write more after ${midnight(u)}.</p></div>`;
    return `<div class="tool-empty ai-start">
      <h4>Your resume, rewritten for this job</h4>
      <ol class="ai-plan">${(ctx.cfg?.writer ? AI_STAGES : ['Tailored to this job']).map(s => `<li>${esc(s)}</li>`).join('')}</ol>
      <p>${ctx.cfg?.writer ? 'We write a draft, then review it as a recruiter would, check every keyword and format rule, and check every line against your original.' : 'The AI writer is off right now, so this version reorders and re-headlines your resume for the job. It rewords nothing.'} Your employers, dates, education and contact details stay exactly as they are, and nothing you haven’t done is added.</p>
      <details class="jd-paste" ${j.partial ? 'open' : ''}><summary>${j.partial ? 'This site shows only the skills. Paste the full description for a closer fit' : 'Paste the full job description (optional)'}</summary>
        <label for="jdPaste" class="sr-only">Job description</label><textarea class="input" id="jdPaste" rows="6" placeholder="Copy the description from the job’s page and paste it here…"></textarea></details>
      <button class="btn primary lg" data-act="write">Write my resume for this job</button>
      <p class="hint">${esc(aiAllowance(ctx))}</p></div>`;
  }
  if (r.loading) return '<div class="spinner" style="margin:40px auto"></div>';
  if (r.error && !r.resume) return `<div class="tool-empty"><p>${esc(r.error)}</p><button class="btn" data-act="tab" data-tab="ai">Reload</button></div>`;
  if (r.status !== 'done') return aiProgressHTML(r, ctx.busy) + (r.error ? `<div class="tool-empty"><p>${esc(r.error)}</p>
      <div class="ob-actions" style="justify-content:center"><button class="btn primary" data-act="continue">Try this step again</button><button class="btn" data-act="finish">Keep the version I have</button></div></div>`
    : ctx.busy ? '' : `<div class="tool-empty"><p>This one stopped before it was finished.</p>
      <div class="ob-actions" style="justify-content:center"><button class="btn primary" data-act="continue">Finish polishing it</button><button class="btn" data-act="finish">Keep the version I have</button></div></div>`);
  return aiDoneHTML(r, j);
}
const AI_STAGES = ['Draft written for this job', 'Recruiter review', 'Keyword and format check', 'Fact check and proofread'];

function aiProgressHTML(r, busy) {
  const stages = r.stages || AI_STAGES;
  return `<div class="jd-sec ai-progress" role="status" aria-live="polite">
    <h4>Writing your resume for this job</h4>
    <ol class="ai-steps">${stages.map((s, i) => {
      const st = i < r.stage ? 'done' : i === r.stage && busy ? 'now' : 'wait';
      return `<li class="${st}"><span class="dot" aria-hidden="true"></span>${esc(s)}<span class="sr-only">${st === 'done' ? ', done' : st === 'now' ? ', in progress' : ''}</span></li>`; }).join('')}</ol>
    ${r.score_after != null && r.stage ? `<p class="hint">Score so far: <b>${r.score_before}</b> ${ARROW} <b>${r.score_after}</b></p>` : '<p class="hint">Each step takes a few seconds. You can keep browsing other jobs.</p>'}</div>`;
}

/* In place of the write button for anyone without a pass, or whose pass has no AI resumes left: what they'd get for this
   job, and the passes to pick from. Picking one goes to sign-up first when needed, then checkout, then back to this job. */
function paywallHTML(j, title = 'AI resumes come with a pass', note = '') {
  const list = passes(), closed = state.plans?.mode === 'disabled' && !state.coupon, gain = j.potential > j.score;
  const el = closed ? 'div' : 'button';  // before passes are on sale, a price list
  const pick = p => `<${el} class="pass-pick"${closed ? '' : ` type="button" data-act="buy" data-plan="${p.id}" aria-label="Get ${esc(passName(p))}: ${aiResumes(p.resumes)}, ${PASS_LENGTH[p.id] || `${p.days} days`}, ${money(priceOf(p), p.currency)}"`}>
      <span><b>${esc(passName(p))}</b><small>${aiResumes(p.resumes)}, ${PASS_LENGTH[p.id] || `${p.days} days`}</small></span><b class="pp-price">${priceHTML(p)}</b></${el}>`;
  return `<div class="tool-empty ai-start paywall">
    <h4>${esc(title)}</h4>
    <p>${note ? esc(note) : `We rewrite your resume for <b>${esc(j.title)}</b> at ${esc(j.company)}${gain ? `, which can take your score from <b>${j.score}</b> to as high as <b>${j.potential}</b>` : ''}. It’s checked three more times and fitted to one page, and comes with a referral message and a cold email.`}</p>
    ${!state.plans ? '<div class="spinner" style="margin:24px auto"></div>' : list.length ? `<div class="pass-picks">${list.map(pick).join('')}</div>` : ''}
    ${!closed ? '' : store.get('oo.notified', false) ? '<p>Passes go on sale soon. We’ll email you when they do.</p>'
      : '<p>Passes go on sale soon.</p><button type="button" class="btn primary" data-act="notify">Email me when they do</button>'}
    <p class="hint">Paid once, never renews. Up to ${perDay()} AI resumes a day. ${REFUND}</p>
    ${state.me ? '' : '<p class="hint">Already have a pass? <button type="button" class="linkish" data-act="login">Log in</button></p>'}</div>`;
}

function aiDoneHTML(r, j) {
  const pairs = changedLines(r);
  const block = (id, title, text) => `<div class="jd-sec"><div class="sec-head"><h4>${title}</h4><button class="btn sm ghost" data-act="copy" data-src="#${id}">Copy</button></div><div class="copybox" id="${id}">${esc(text)}</div></div>`;
  return `<div class="jd-sec">${duoHTML(r.score_before, r.score_after, 'Your resume for this job')}
      <p class="hint" style="margin:10px 0 0">${r.ai ? `Drafted, then checked three times: recruiter review, keywords and format, and a fact check against your original.` : 'Tailored without the AI writer: reordered and re-headlined, nothing reworded.'}${r.used_jd ? ' Written from the description you pasted.' : ''}</p></div>
    ${r.flags?.length ? `<div class="jd-sec warn-list"><h4>Check before you send it</h4><ul>${r.flags.map(f => `<li>${esc(f)}</li>`).join('')}</ul></div>` : ''}
    <div class="jd-sec"><div class="ai-mini" role="img" aria-label="Preview of your resume for this job"><div class="ai-mini-in">${TeX.page(resumeTeX(r.resume), r.resume.fit)}</div></div>
      ${r.resume.fit ? '' : '<p class="hint" role="status">Fitting it to exactly one page…</p>'}
      <div class="ai-actions"><button class="btn primary" data-act="pdf">Download PDF</button><button class="btn" data-act="tex">Download .tex</button>
        <a class="btn" href="/resume?id=${r.id}">Open full page</a><button class="btn ghost" data-act="builder">Edit in the builder</button></div></div>
    ${r.to_fill_in?.length ? `<div class="jd-sec"><h4>Add these yourself</h4><ul class="plain">${r.to_fill_in.map(f => `<li>${esc(f)}</li>`).join('')}</ul></div>` : ''}
    ${r.changes?.length ? `<div class="jd-sec"><h4>What changed</h4><ul class="plain">${r.changes.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
      ${pairs.length ? `<details class="diff"><summary>See all ${pairs.length} line by line</summary>${pairs.map(([a, b]) => `<div class="dl">${a ? `<del>${esc(a)}</del>` : ''}<ins>${esc(b)}</ins></div>`).join('')}</details>` : ''}</div>` : ''}
    ${r.referral ? block('aiRef', 'Referral request (LinkedIn)', r.referral) + block('aiMail', 'Cold email', r.email) : state.me?.pro ? '' : `<div class="jd-sec fix-mini"><h4>Referral message and cold email</h4>
      <p class="hint">With a pass, every AI resume comes with both, for the same job, from the same facts.</p><a class="btn sm primary" href="/billing">See passes</a></div>`}`;
}

/* Which bullets were rewritten: each new bullet next to the original it's closest to. */
function changedLines(r) {
  const base = r.base, R = r.resume; if (!R) return [];
  const words = s => new Set(String(s).toLowerCase().replace(/\*\*/g, '').match(/[a-z0-9.+#]+/g) || []);
  const bl = X => [...(X?.experience || []), ...(X?.projects || [])].flatMap(e => String(e.bullets || '').split('\n').map(s => s.trim()).filter(Boolean));
  const old = bl(base), out = [];
  for (const b of bl(R)) {
    if (old.includes(b)) continue;
    const w = words(b); let best = '', score = 0;
    for (const o of old) { const ow = words(o); const inter = [...w].filter(x => ow.has(x)).length; const s = inter / (w.size + ow.size - inter || 1); if (s > score) { score = s; best = o; } }
    out.push([score >= 0.2 ? best : '', b]);
  }
  if ((base?.basics?.role || '') !== (R.basics?.role || '') && R.basics?.role) out.unshift([base?.basics?.role || '', R.basics.role]);
  if ((base?.summary || '') !== (R.summary || '') && R.summary) out.unshift([base?.summary || '', R.summary]);
  return out.slice(0, 30);
}

function fitMini() {
  $$('.ai-mini').forEach(box => {
    const inner = box.firstElementChild; if (!inner) return;
    const k = box.clientWidth / 794; inner.style.transform = `scale(${k})`;
    if (box.classList.contains('big')) box.style.height = Math.max(1122.5, inner.offsetHeight) * k + 'px';  // the whole resume, every page
  });
}
addEventListener('resize', () => requestAnimationFrame(fitMini));

/* ------------------------------------------------------------------ the AI resumes someone has */
async function renderResumes() {
  view.innerHTML = skeleton();
  let d; try { d = await api('/api/ai-resumes'); } catch (e) { return authFail(e); }
  const u = d.usage;
  // Next up: the best-scoring jobs that don't have a resume yet (a short list isn't a dead end, and today's count is there to use)
  const done = new Set(d.items.map(x => x.job_key));
  const res = u.left ? await api('/api/results').catch(() => null) : null;
  const next = (res?.jobs || []).filter(j => !done.has(j.key) && j.exp_ok !== false).sort((a, b) => b.score - a.score).slice(0, 4);
  view.innerHTML = `<div class="app wrap page-in mid">
    <div class="app-head"><div><h1>AI resumes</h1><div class="sub">${!u.pro ? `They come with a pass.${d.items.length ? ' The ones you have are yours to keep.' : ''}` : !u.credits ? 'You’ve used every one in your pass. Another pass adds more.'
        : `${u.credits} left in your pass. ${u.left ? `You can write ${u.left}${u.used ? ' more' : ''} today.` : `More after ${midnight(u)}.`}`}</div></div>
      <div class="right">${u.pro && u.credits ? '<a class="btn sm primary" href="/my-jobs">Find a job to write one for</a>' : '<a class="btn sm primary" href="/billing">See passes</a>'}</div></div>
    ${d.items.length ? `<div class="panel res-list">${d.items.map(x => `<a class="res-row" href="/resume?id=${x.id}">
        ${logoHTML(x.company)}<span style="min-width:0"><span class="jtitle">${esc(x.title)}</span><span class="jsub">${bits(esc(x.company), new Date(x.created * 1000).toLocaleDateString('en-US', { day: 'numeric', month: 'short' }), x.status !== 'done' && 'Not finished')}</span></span>
        <span class="res-score"><b style="color:${tierColor(x.score_before)}">${x.score_before}</b> ${ARROW} <b style="color:${tierColor(x.score_after ?? x.score_before)}">${x.score_after ?? '–'}</b></span></a>`).join('')}</div>`
      : `<div class="empty-card"><h2>No AI resumes yet</h2><p>${u.pro ? 'Open any job in your results and choose <b>Write my resume for this job</b>. It appears here with its PDF.' : 'Each one is your resume rewritten for one job, checked three times and fitted to a page.'}</p>${u.pro ? '<a class="btn primary" href="/my-jobs">See my jobs</a>' : '<a class="btn" href="/my-jobs">See my jobs</a>'}</div>`}
    ${next.length ? `<h2 class="res-next">Your best matches without one yet</h2>
      <div class="panel res-list">${next.map(j => `<a class="res-row" href="/my-jobs?job=${encodeURIComponent(j.key)}&tab=ai">
        ${logoHTML(j.company)}<span style="min-width:0"><span class="jtitle">${esc(j.title)}</span><span class="jsub">${bits(esc(j.company), j.location && esc(j.location))}</span></span>
        <span class="res-score"><b style="color:${tierColor(j.score)}">${j.score}</b>${j.potential > j.score ? ` ${ARROW} <b style="color:${tierColor(j.potential)}">${j.potential}</b>` : ''}</span></a>`).join('')}</div>` : ''}
  </div>`;
}

async function renderResume(q) {
  view.innerHTML = skeleton();
  let r; try { r = await api(`/api/ai-resume/${encodeURIComponent(q?.get('id') || '')}`); } catch (e) { return e.status === 401 ? authFail(e) : (view.innerHTML = `<div class="app wrap"><div class="empty-card"><h2>That resume isn’t here</h2><p>${esc(e.message)}</p><a class="btn" href="/resumes">All AI resumes</a></div></div>`); }
  if (r.status === 'done' && r.resume && !r.resume.fit) { try { r = await fitResume(r); } catch {} }
  if (!r.resume) { view.innerHTML = `<div class="app wrap"><div class="empty-card"><h2>Still being written</h2><p>Open the job to finish it.</p><a class="btn primary" href="/my-jobs?job=${encodeURIComponent(r.job_key)}&tab=ai">Open the job</a></div></div>`; return; }
  view.innerHTML = `<div class="app wrap page-in res-page">
    <div class="app-head"><div><h1>${esc(r.title)}</h1><div class="sub">${bits(esc(r.company), r.location && esc(r.location), `Score <b>${r.score_before}</b> ${ARROW} <b>${r.score_after}</b>`, r.status !== 'done' && 'Not finished')}</div></div>
      <div class="right"><button class="btn sm primary" id="pdf">Download PDF</button><button class="btn sm" id="tex">Download .tex</button><button class="btn sm" id="bld">Edit in the builder</button>
        ${r.url ? `<a class="btn sm" href="${esc(r.url)}" target="_blank" rel="noopener">Apply ↗</a>` : ''}</div></div>
    <div class="res-grid">
      <div class="res-sheet"><div class="ai-mini big"><div class="ai-mini-in">${TeX.page(resumeTeX(r.resume), r.resume.fit)}</div></div></div>
      <div class="res-side">
        ${r.flags?.length ? `<div class="panel warn-list"><h3>Check before you send it</h3><ul>${r.flags.map(f => `<li>${esc(f)}</li>`).join('')}</ul></div>` : ''}
        ${r.to_fill_in?.length ? `<div class="panel"><h3>Add these yourself</h3><ul class="plain">${r.to_fill_in.map(f => `<li>${esc(f)}</li>`).join('')}</ul></div>` : ''}
        ${r.changes?.length ? `<div class="panel"><h3>What changed</h3><ul class="plain">${r.changes.map(f => `<li>${esc(f)}</li>`).join('')}</ul></div>` : ''}
        ${r.referral ? `<div class="panel"><h3>Referral request</h3><div class="copybox" id="rRef">${esc(r.referral)}</div><button class="btn sm ghost" data-copy="#rRef">Copy</button></div>
          <div class="panel"><h3>Cold email</h3><div class="copybox" id="rMail">${esc(r.email)}</div><button class="btn sm ghost" data-copy="#rMail">Copy</button></div>` : ''}
        <a class="linkish" href="/my-jobs?job=${encodeURIComponent(r.job_key)}&tab=ai">Back to the job</a>
      </div></div></div>`;
  $('#pdf').onclick = () => printResume(r.resume);
  $('#tex').onclick = () => downloadTeX(r.resume);
  $('#bld').onclick = () => toBuilder(r.resume);
  $$('[data-copy]').forEach(b => b.onclick = () => navigator.clipboard?.writeText($(b.dataset.copy).innerText).then(() => toast('Copied')));
  requestAnimationFrame(fitMini);
}

/* PDF, .tex and the builder, shared by the builder, the job panel and the resume page */
function printResume(R) {
  const w = open('', '_blank');
  if (!w) return toast('Allow pop-ups to download the PDF');
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(fileBase(R))}</title>
    <link rel="stylesheet" href="${location.origin}/static/latex.css">
    <style>@page{size:A4;margin:0}html,body{margin:0;background:#fff}.tex-page{min-height:0;-webkit-box-decoration-break:clone;box-decoration-break:clone}.tex-page-break{border:0;margin:0}</style></head>
    <body><div class="tex-page" style="${TeX.fitStyle(R.fit)}">${TeX.render(resumeTeX(R)).html}</div></body></html>`);
  // From here, not from a script in that window: the site's security policy covers it too and allows no new scripts.
  w.addEventListener('load', () => w.document.fonts.ready.then(() => setTimeout(() => w.closed || w.print(), 250)));
  w.document.close();
}
function downloadTeX(R) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([resumeTeX(R)], { type: 'application/x-tex' })), download: fileBase(R) + '.tex' });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function toBuilder(R) {
  openModal(`<h2>Edit this version in the builder?</h2>
    <p class="m">It replaces what’s in your LaTeX builder now. Your job scores keep using your main resume.</p>
    <div class="ob-actions"><button class="btn primary" id="tbGo">Replace and open the builder</button><button class="btn" data-close>Cancel</button></div>`, false);
  $('#tbGo').onclick = async () => {
    try { await api('/api/builder', { method: 'PUT', json: { data: R, use_for_matching: false } }); closeModal(); OO.go('/builder'); }
    catch (e) { toast(e.message); }
  };
}

function authFail(e) {
  if (e.status === 401) { state.me = null; renderNav(); OO.go('/'); openAuth('login'); }
  else view.innerHTML = `<div class="app wrap"><div class="empty">${esc(e.message)}</div></div>`;
}

/* ------------------------------------------------------------------ resume builder (LaTeX) */
const VERBS = /^(built|led|designed|developed|implemented|created|launched|improved|reduced|increased|optimized|automated|engineered|architected|delivered|shipped|migrated|owned|drove|scaled|integrated|refactored|deployed|managed|mentored|analyzed|researched|streamlined|restructured|wrote|cut|won|trained|tested|added|ran|set up|grew|halved|doubled)\b/i;
const A4_PX = 1122.5;  // 297mm at 96 dpi
const CM_BASE = 'https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/';
let cmLoad = null;
function loadCodeMirror() {
  if (window.CodeMirror?.modes?.stex) return Promise.resolve(window.CodeMirror);
  const add = (tag, attrs) => new Promise((ok, no) => { const el = Object.assign(document.createElement(tag), { crossOrigin: 'anonymous' }, attrs); el.onload = ok; el.onerror = no; document.head.append(el); });
  cmLoad ||= add('link', { rel: 'stylesheet', href: CM_BASE + 'codemirror.min.css', integrity: 'sha384-zaeBlB/vwYsDRSlFajnDd7OydJ0cWk+c2OWybl3eSUf6hW2EbhlCsQPqKr3gkznT' })
    .then(() => add('script', { src: CM_BASE + 'codemirror.min.js', integrity: 'sha384-ZYmwuq4n2gOcNxMSiJ6jyTj+BbIrilr7p6dlq6q5nmSWKmsH9UU4K1qqjycMkfmR' }))
    .then(() => add('script', { src: CM_BASE + 'mode/stex/stex.min.js', integrity: 'sha384-n2wtKiiFdL2aVjOQU5/wAHr99MFhapi3cCgkCmuoYubaWJEBZ4pJQKZvwtPBC6Zj' }))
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
    extras: [{ title: '', items: '' }],
  };
}
const resumeTeX = R => R.tex || TeX.fromResume(R);
const fileBase = R => ((R.basics?.name || 'Resume').trim().replace(/[^\w\- ]+/g, '').replace(/\s+/g, '_') || 'Resume') + '_Resume';

async function renderBuilder() {
  view.innerHTML = skeleton();
  let R, imported = '';
  try {
    const got = await api('/api/builder'), blank = blankResume(state.me), saved = got.data || {};
    imported = got.imported || '';  // nothing saved yet: their uploaded resume, read into these sections
    // Merge with defaults so drafts saved by older versions (or partial API writes) still load.
    R = { ...blank, ...saved, basics: { ...blank.basics, ...(saved.basics || {}) } };
    for (const k of ['experience', 'projects', 'education', 'skills', 'extras']) if (!Array.isArray(R[k]) || !R[k].length) R[k] = blank[k];
    delete R.template;
  } catch (e) { return authFail(e); }
  let mode = store.get('oo.texMode', 'form'), editor = null, lastOut = null;

  view.innerHTML = `<div class="app wrap page-in">
    <div class="app-head"><div><h1>Resume builder</h1>
      <div class="sub">Typeset in LaTeX as you type, in the Jake’s Resume format recruiters know. Saved automatically.</div></div>
      <div class="right"><span class="hint" id="saveState"></span>
        <button class="btn sm" id="texDl" title="Download the LaTeX source">Download .tex</button>
        <button class="btn sm" id="overleaf" title="Open this LaTeX as a new Overleaf project">Open in Overleaf</button>
        <button class="btn sm" id="pdf">Download PDF</button>
        <button class="btn sm primary" id="useIt">Use this for my job search</button></div></div>
    <div class="builder tex-builder">
      <div class="editor-col">
        <div class="seg" role="tablist" aria-label="Edit with">
          <button role="tab" data-mode="form">Form</button><button role="tab" data-mode="tex">LaTeX</button><button role="tab" data-mode="preview" class="narrow-only">Preview</button></div>
        <div id="formWrap"><div class="tex-note" id="formNote" hidden></div>
          ${imported ? `<div class="tex-note b-import" id="importNote"><b>Filled in from ${esc(imported)}.</b> Check each section: PDFs sometimes split words or put a line under the wrong heading.</div>` : ''}
          <nav class="b-nav" id="bNav" aria-label="Resume sections"></nav>
          <form class="form" id="form"></form></div>
        <div id="texWrap" hidden><div class="tex-note" id="texNote"></div>
          <div class="tex-editor"><textarea id="texArea" spellcheck="false" autocapitalize="off" aria-label="LaTeX source"></textarea></div></div>
      </div>
      <div class="preview-col">
        <div class="fit-row"><button class="tex-status" id="texStatus" type="button"></button>
          <label class="switch inline" title="Tunes line spacing and gaps so the text ends exactly at the bottom of one page">
            <input type="checkbox" id="fitOn"><span></span><div>Fill exactly one page</div></label>
          <button type="button" class="linkish" id="toMatch">Match a job</button></div>
        <div class="tex-log" id="texLog" hidden></div>
        <div class="preview-stage flat" id="stage"><div class="sheet tex-sheet" id="sheet"><div class="sheet-inner" id="sheetInner"></div></div></div>
        <section class="panel b-match" id="bMatch" aria-labelledby="bMatchH"></section>
        <div class="panel ats" id="ats"></div>
      </div>
    </div></div>`;

  const form = $('#form');
  form.addEventListener('submit', e => e.preventDefault());
  // Wide screens: the preview stays in view beside the form (scrolling on its own), and shows the part of the page
  // being edited, so a change near the end of the resume is in sight as it's typed.
  const SECTION = { summary: 'Summary', education: 'Education', experience: 'Experience', projects: 'Projects', skills: 'Technical Skills' };
  form.addEventListener('focusin', e => {
    const col = $('.preview-col'), path = e.target.dataset?.p;
    if (!path || !col || getComputedStyle(col).overflowY !== 'auto') return;
    const [key, n] = path.split('.');
    const title = (key === 'extras' ? R.extras[+n]?.title : SECTION[key] || '').trim().toLowerCase();
    const h = $$('#sheetInner .tex-sec').find(x => x.textContent.trim().toLowerCase() === title);
    const top = key === 'basics' || !h ? 0 : h.getBoundingClientRect().top - col.getBoundingClientRect().top + col.scrollTop - 16;
    if (key === 'basics' || h) col.scrollTo({ top, behavior: reduce ? 'auto' : 'smooth' });
  });
  const sec = (id, title, body, open = true) => `<details class="sec" id="bs-${id}" ${open ? 'open' : ''}><summary>${title}</summary><div class="body">${body}</div></details>`;
  const fld = (path, label, v, opts = {}) => `<div class="field"><label for="bf-${path}">${label}</label>${opts.area
    ? `<textarea class="input" id="bf-${path}" data-p="${path}" rows="${opts.rows || 4}" placeholder="${esc(opts.ph || '')}">${esc(v)}</textarea>`
    : `<input class="input" id="bf-${path}" data-p="${path}" value="${esc(v)}" placeholder="${esc(opts.ph || '')}">`}</div>`;
  // An entry is headed by what it is ("SDE Intern · Zeta Labs"), so a long list reads at a glance.
  const ITEM_TITLE = { education: it => it.school || it.degree, experience: it => [it.role, it.company].filter(Boolean).join(', '),
                       projects: it => it.name, skills: it => it.group, extras: it => it.title };
  const itemTitle = (key, it) => (ITEM_TITLE[key](it) || '').replace(/\*\*/g, '').trim() || 'New entry';
  const tools = (key, i) => `<button type="button" class="icon-btn" data-up="${key}:${i}" title="Move up" aria-label="Move up">↑</button>
      <button type="button" class="icon-btn" data-del="${key}:${i}" title="Remove" aria-label="Remove">✕</button>`;
  const listSec = (key, title, fields, addLabel) => sec(key, title,
    R[key].map((it, i) => `<div class="item" data-item="${key}:${i}"><div class="item-head"><span class="item-title">${esc(itemTitle(key, it))}</span>${tools(key, i)}</div>
      ${fields(it, i)}</div>`).join('') + `<button type="button" class="btn sm" data-add="${key}">+ ${addLabel}</button>`);
  const coachBox = (key, i, text) => `<ul class="coach" id="coach-${key}-${i}" aria-live="polite">${coach(text)}</ul>`;

  function drawForm() {
    const b = R.basics;
    form.innerHTML = `<fieldset id="formFs" ${R.tex ? 'disabled' : ''}>` +
      sec('basics', 'Basics', `<div class="two">${fld('basics.name', 'Full name', b.name)}${fld('basics.role', 'Headline (optional)', b.role, { ph: 'Full-stack engineer' })}</div>
        <div class="two">${fld('basics.email', 'Email', b.email)}${fld('basics.phone', 'Phone', b.phone, { ph: '(555) 010-0144' })}</div>
        <div class="two">${fld('basics.location', 'Location', b.location, { ph: 'New York, NY' })}${fld('basics.links', 'Links', b.links, { ph: 'github.com/you · linkedin.com/in/you' })}</div>`) +
      sec('summary', 'Summary', fld('summary', '2–3 sentences: who you are, what you build, one proof point', R.summary, { area: true, rows: 3, ph: 'Frontend developer who builds fast React apps; cut load time 35% at Zeta Labs…' })) +
      listSec('education', 'Education', (it, i) => `
        <div class="two">${fld(`education.${i}.school`, 'College / school', it.school)}${fld(`education.${i}.degree`, 'Degree', it.degree, { ph: 'B.Tech in Computer Science' })}</div>
        <div class="three">${fld(`education.${i}.start`, 'Start', it.start, { ph: '2022' })}${fld(`education.${i}.end`, 'End', it.end, { ph: '2026' })}${fld(`education.${i}.score`, 'CGPA / % (optional)', it.score, { ph: 'CGPA 8.4' })}</div>`, 'Add education') +
      listSec('experience', 'Experience & internships', (it, i) => `
        <div class="two">${fld(`experience.${i}.role`, 'Role', it.role, { ph: 'SDE Intern' })}${fld(`experience.${i}.company`, 'Company', it.company)}</div>
        <div class="three">${fld(`experience.${i}.start`, 'Start', it.start, { ph: 'May 2026' })}${fld(`experience.${i}.end`, 'End', it.end, { ph: 'Present' })}${fld(`experience.${i}.location`, 'Location', it.location, { ph: 'Austin, TX' })}</div>
        ${fld(`experience.${i}.bullets`, 'What you did, one point per line. Start with a verb, add a number. **Bold** works.', it.bullets, { area: true, rows: 5, ph: 'Built a payments workflow handling 2k orders/day…' })}
        ${coachBox('experience', i, it.bullets)}`, 'Add experience') +
      listSec('projects', 'Projects', (it, i) => `
        <div class="two">${fld(`projects.${i}.name`, 'Project', it.name)}${fld(`projects.${i}.stack`, 'Tech stack', it.stack, { ph: 'React, FastAPI, PostgreSQL' })}</div>
        ${fld(`projects.${i}.link`, 'Link', it.link, { ph: 'github.com/you/project' })}
        ${fld(`projects.${i}.bullets`, 'What it does and what you did, one point per line. **Bold** works.', it.bullets, { area: true, rows: 3 })}
        ${coachBox('projects', i, it.bullets)}`, 'Add project') +
      sec('skills', 'Technical skills', `<p class="hint">One group per row: a short name, then its skills, comma separated.</p>` +
        R.skills.map((it, i) => `<div class="skill-row" data-item="skills:${i}">
          <input class="input" id="bf-skills.${i}.group" data-p="skills.${i}.group" value="${esc(it.group)}" placeholder="Group" aria-label="Skill group name">
          <input class="input" id="bf-skills.${i}.items" data-p="skills.${i}.items" value="${esc(it.items)}" placeholder="React, TypeScript, Node.js" aria-label="Skills in ${esc(it.group || 'this group')}">
          ${tools('skills', i)}</div>`).join('') + `<button type="button" class="btn sm" data-add="skills">+ Add skill group</button>`) +
      listSec('extras', 'Other sections: certifications, achievements, positions…', (it, i) => `${fld(`extras.${i}.title`, 'Section title', it.title, { ph: 'Achievements' })}
        ${fld(`extras.${i}.items`, 'One item per line. **Bold** works.', it.items, { area: true, rows: 3, ph: 'Winner, HackMIT 2025…' })}`, 'Add a section') +
      '</fieldset>';
    drawNav();
  }

  // Notes on a list of points, line by line, the way a recruiter reads them: how each line starts, whether it says
  // "I", whether it runs long, and whether the points carry numbers.
  const WEAK = /^(responsible for|worked on|working on|helped( with| to)?|assisted( in| with)?|involved in|participated in|tasked with|duties included|handled)\b/i;
  function coach(text) {
    const lines = (text || '').split('\n').map(l => l.replace(/\*\*/g, '').trim()).filter(Boolean);
    if (!lines.length) return '';
    const notes = [], at = i => `Line ${i + 1}`, list = v => v.length === 2 ? `${v[0]} and ${v[1]}` : v.join(', ');
    lines.forEach((l, i) => {
      if (WEAK.test(l)) notes.push(`${at(i)} starts with “${l.match(WEAK)[0]}”: start with what you did (Built, Led, Cut…).`);
      else if (!VERBS.test(l)) notes.push(`${at(i)}: start with an action verb, such as Built, Designed or Reduced.`);
      if (/\b(I|my|me|we|our)\b/.test(l)) notes.push(`${at(i)}: leave out “I” and “my”; resume lines speak without them.`);
      if (l.length > 210) notes.push(`${at(i)} runs past two lines on the page: cut it down to what changed.`);
    });
    const bare = lines.map((l, i) => /\d/.test(l) ? 0 : i + 1).filter(Boolean);
    if (bare.length && bare.length / lines.length > .5) notes.push(`${bare.length === 1 ? `Line ${bare[0]}` : `Lines ${list(bare)}`}: add a number where you have one (users, %, time saved, size).`);
    const starts = {};
    lines.forEach((l, i) => { const w = (l.match(/^[A-Za-z]+/) || [''])[0].toLowerCase(); if (w) (starts[w] ||= []).push(i + 1); });
    const rep = Object.entries(starts).find(([, v]) => v.length > 1);
    if (rep) notes.push(`Lines ${list(rep[1])} ${rep[1].length === 2 ? 'both' : 'all'} start with “${rep[0][0].toUpperCase() + rep[0].slice(1)}”: vary the verb.`);
    return notes.length ? notes.slice(0, 4).map(t => `<li>${esc(t)}</li>`).join('')
      : `<li class="ok">Every line starts with a verb${bare.length ? '' : ' and carries a number'}.</li>`;
  }

  // The section bar: a jump to each part, filled in once it has what a recruiter looks for.
  const NAV = [['basics', 'Basics'], ['summary', 'Summary'], ['education', 'Education'], ['experience', 'Experience'], ['projects', 'Projects'], ['skills', 'Skills'], ['extras', 'Other']];
  const filled = v => (v || '').trim().length > 0;
  const DONE = {
    basics: () => filled(R.basics.name) && filled(R.basics.email),
    summary: () => (R.summary || '').split(/\s+/).filter(Boolean).length >= 20,
    education: () => R.education.some(e => filled(e.school) || filled(e.degree)),
    experience: () => R.experience.some(e => filled(e.role) && filled(e.bullets)),
    projects: () => R.projects.some(p => filled(p.name) && filled(p.bullets)),
    skills: () => R.skills.some(g => filled(g.items)),
    extras: () => R.extras.some(x => filled(x.title) && filled(x.items)),
  };
  function drawNav() {
    $('#bNav').innerHTML = NAV.map(([k, t]) => {
      const ok = DONE[k]();
      return `<button type="button" data-jump="${k}" class="${ok ? 'done' : ''}" aria-label="${t}, ${ok ? 'done' : 'to do'}">${t}</button>`;
    }).join('');
  }
  $('#bNav').addEventListener('click', e => {
    const k = e.target.closest('[data-jump]')?.dataset.jump, el = k && $(`#bs-${k}`);
    if (!el) return;
    el.open = true;
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    el.querySelector('input, textarea')?.focus({ preventScroll: true });
  });

  const setPath = (path, v) => { const ks = path.split('.'); let o = R; ks.slice(0, -1).forEach(k => o = o[k]); o[ks.at(-1)] = v; };
  form.addEventListener('input', e => {
    const p = e.target.dataset.p;
    if (!p) return;
    setPath(p, e.target.value); update();
    const [key, i, field] = p.split('.');
    if (field === 'bullets') $(`#coach-${key}-${i}`).innerHTML = coach(e.target.value);
    const head = ITEM_TITLE[key] && $(`[data-item="${key}:${i}"] .item-title`);
    if (head) head.textContent = itemTitle(key, R[key][+i]);
    drawNav();
  });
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
    $$('[data-discard]').forEach(b => b.onclick = async () => {
      if (!await OO.ask({ title: 'Go back to the form’s version?', text: 'It replaces your LaTeX, and your edits to it will be lost.', ok: 'Replace my edits', cancel: 'Keep my edits', danger: true })) return;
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
    const m = R.fitOn !== false ? TeX.fit(resumeTeX(R)) : null;  // on unless they turned it off
    R.fit = m ? { t: m.t, lh: m.lh, gap: m.gap, z: m.z } : null;
    $('#sheetInner').innerHTML = `<div class="tex-page" style="${TeX.fitStyle(R.fit)}">${lastOut.html}</div>`;
    const pg = $('#sheetInner .tex-page'), pages = Math.max(1, Math.ceil((pg.scrollHeight - 2) / A4_PX));
    for (let p = 1; p < pages; p++) pg.insertAdjacentHTML('beforeend', `<div class="tex-pageline" style="top:${p * A4_PX}px"><span>Page ${p + 1}</span></div>`);
    fit();
    const w = lastOut.warnings;
    $('#texStatus').className = 'tex-status ' + (w.length ? 'warn' : pages > 1 ? 'warn' : 'ok');
    const fitNote = !m ? '' : m.status === 'ok' || m.status === 'tight' ? ` <span>Fills the page${m.status === 'tight' ? ', tightly: cutting a line or two would read better' : ''}</span>`
      : m.status === 'long' ? ` <span>(about ${m.lines} ${m.lines === 1 ? 'line' : 'lines'} too long even at the tightest spacing: trim a bullet or two)</span>`
      : ` <span>(about ${m.lines} ${m.lines === 1 ? 'line' : 'lines'} short of a full page: add a project or more detail)</span>`;
    $('#texStatus').innerHTML = `${w.length ? `${w.length} ${w.length === 1 ? 'warning' : 'warnings'}, ` : ''}${pages} ${pages === 1 ? 'page' : 'pages'}`
      + `${pages > 1 && !m ? ' <span>(recruiters expect one; trim bullets or projects)</span>' : fitNote}${w.length ? ' <span>Show log</span>' : ''}`;
    if (m && (m.status === 'long' || m.status === 'short')) $('#texStatus').className = 'tex-status warn';
    $('#texLog').innerHTML = w.map(x => `<button type="button" data-line="${x.line}">${esc(x.msg)}</button>`).join('');
    if (!w.length) $('#texLog').hidden = true;
    drawATS(pg, pages);
    drawMatch();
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
      <div class="score-line"><b>${score}%</b><div class="meter"><i style="width:${score}%"></i></div></div>
      <ul>${checks.map(([ok, t]) => `<li><b style="color:${ok ? 'var(--hi)' : 'var(--o)'}">${ok ? '✓' : '!'}</b>${esc(t)}</li>`).join('')}</ul>
      <p class="hint" style="margin:12px 0 0">The PDF keeps real, selectable text, so applicant tracking systems read every word.</p>
      ${gaps.length ? `<p class="hint" style="margin:10px 0 0">Employers matching you also ask for: ${gaps.map(g => `<span class="chip miss">${esc(g)}</span>`).join(' ')}. Add them if you genuinely know them.</p>` : ''}`;
  }

  /* Match a job, the panel Teal and Rezi put beside the editor: one posting's keywords, the ones this resume names,
     the ones its work already shows (one click adds them to Skills), and the ones it doesn't (add only what's true).
     Picked from the person's own search results or pasted; it follows the resume as it's edited. */
  let target = null, picks = null;
  const norm = s => ` ${(s || '').toLowerCase().replace(/\.js\b/g, 'js').replace(/[^a-z0-9+#]+/g, ' ').trim()} `;
  const names = (text, kw) => { const k = norm(kw).trim(); return !!k && [k, k.replace(/js$/, '').trim()].some(v => v && text.includes(` ${v} `)); };
  function drawMatchShell() {
    $('#bMatch').innerHTML = `<h3 id="bMatchH">Match a job</h3>
      <p class="hint">Pick one of your jobs, or paste a job description, to see which of its keywords your resume names.</p>
      <div class="m-pick"><select class="input" id="mJob" aria-label="One of your jobs"><option value="">${picks?.length ? 'Choose one of your jobs…' : picks ? 'No jobs yet: run a search first' : 'Loading your jobs…'}</option>
        ${(picks || []).map((j, i) => `<option value="${i}">${esc(j.title)}, ${esc(j.company)}</option>`).join('')}</select>
        <button type="button" class="linkish" id="mPasteBtn" aria-expanded="false" aria-controls="mPaste">Paste a description</button></div>
      <div id="mPaste" hidden><label class="sr-only" for="mPasteTxt">Job description</label>
        <textarea class="input" id="mPasteTxt" rows="5" placeholder="Paste the job description…"></textarea>
        <button type="button" class="btn sm" id="mPasteGo">Check its keywords</button></div>
      <div id="mOut" aria-live="polite"></div>`;
    $('#mJob').onchange = e => { const j = picks?.[+e.target.value]; target = j ? { label: `${j.title} at ${j.company}`, keys: [...j.matched, ...j.missing], canAdd: j.can_add || [] } : null; drawMatch(); };
    $('#mPasteBtn').onclick = e => { const box = $('#mPaste'); box.hidden = !box.hidden; e.target.setAttribute('aria-expanded', !box.hidden); if (!box.hidden) $('#mPasteTxt').focus(); };
    $('#mPasteGo').onclick = async e => {
      const text = $('#mPasteTxt').value.trim();
      if (text.length < 80) { $('#mOut').innerHTML = '<p class="err">Paste the whole description: its requirements are where the keywords are.</p>'; return; }
      e.target.disabled = true;
      try { const r = await api('/api/keywords', { method: 'POST', json: { text } }); target = { label: 'the pasted job', keys: r.skills, canAdd: [] }; $('#mJob').value = ''; drawMatch(); }
      catch (err) { $('#mOut').innerHTML = `<p class="err">${esc(err.message)}</p>`; }
      e.target.disabled = false;
    };
  }
  function drawMatch() {
    const out = $('#mOut');
    if (!out) return;
    if (!target) { out.innerHTML = ''; return; }
    if (!target.keys.length) { out.innerHTML = '<p class="hint">This posting doesn’t name skills we recognise. Read it for the duties it stresses instead.</p>'; return; }
    const text = norm($('#sheetInner .tex-body')?.innerText || '');
    const have = target.keys.filter(k => names(text, k)), rest = target.keys.filter(k => !names(text, k));
    const add = rest.filter(k => target.canAdd.includes(k)), lack = rest.filter(k => !target.canAdd.includes(k));
    const chips = (ks, cls) => ks.map(k => `<span class="chip ${cls}">${esc(k)}</span>`).join(' ');
    out.innerHTML = `<div class="score-line"><b>${have.length} of ${target.keys.length}</b><span>keywords from ${esc(target.label)} are on your resume</span></div>
      ${have.length ? `<p class="m-row"><span>Named</span>${chips(have, '')}</p>` : ''}
      ${add.length ? `<p class="m-row"><span>Your work shows these; add them</span>${add.map(k => `<button type="button" class="chip add" data-kw="${esc(k)}">+ ${esc(k)}</button>`).join(' ')}</p>` : ''}
      ${lack.length ? `<p class="m-row"><span>Not on your resume</span>${chips(lack, 'miss')}</p><p class="hint">Add one only if you’ve used it and can talk about it in an interview.</p>` : ''}`;
    $$('[data-kw]', out).forEach(b => b.onclick = () => addSkill(b.dataset.kw));
  }
  function addSkill(kw) {  // into the first skill group, or a new "Skills" group
    if (R.tex) { toast('You’re editing the LaTeX directly: add it to your skills there.'); return; }
    const g = R.skills.find(x => filled(x.items)) || R.skills[0] || (R.skills.push({ group: 'Skills', items: '' }), R.skills[0]);
    g.group ||= 'Skills';
    g.items = [g.items, kw].filter(filled).join(', ');
    const open = $$('.sec', form).map(s => s.open);
    drawForm(); $$('.sec', form).forEach((s, i) => s.open = open[i]); update();
    toast(`Added ${kw} to ${g.group}`);
  }
  $('#toMatch').onclick = () => {
    const col = $('.preview-col'), panel = $('#bMatch');
    if (getComputedStyle(col).overflowY === 'auto') col.scrollTo({ top: panel.offsetTop - col.offsetTop - 8, behavior: reduce ? 'auto' : 'smooth' });
    else panel.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    $('#mJob')?.focus({ preventScroll: true });
  };
  drawMatchShell();
  api('/api/results').then(d => { picks = (d.jobs || []).slice().sort((a, b) => b.score - a.score).slice(0, 40); }, () => { picks = []; })
    .finally(() => { const keep = target; drawMatchShell(); target = keep; drawMatch(); });

  $('#pdf').onclick = () => printResume(R);
  $('#texDl').onclick = () => downloadTeX(R);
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
      await loadMe(); state.results = null; state.profile = null; OO.go('/my-jobs');
    } catch (e) { toast(e.message); }
  };

  $('#fitOn').checked = R.fitOn !== false;
  $('#fitOn').onchange = e => { R.fitOn = e.target.checked; update(); };
  drawForm(); drawNotes(); setMode(mode); draw();
  texFonts().then(() => { if ($('#sheetInner')) draw(); });  // measure again with the real fonts
}

function resumeHTML(R) { return TeX.page(resumeTeX(R), R.fit); }

/* The CMU Serif faces must be loaded before a page is measured, or the fallback font's widths are measured. */
let texFontsReady = null;
const texFonts = () => texFontsReady ||= Promise.all(['400', '700'].flatMap(w => ['normal', 'italic'].map(st =>
  document.fonts.load(`${st} ${w} 11pt "CMU Serif"`)))).catch(() => {}).then(() => document.fonts.ready);

/* Make a finished AI resume fill exactly one page: measure it, let the server trim or fill it when the spacing dial
   alone can't, and save the spacing that fills the page so the preview and the PDF match. */
async function fitResume(r) {
  await texFonts();
  for (let k = 0; k < 4 && r?.resume && !r.resume.fit; k++) {
    const m = TeX.fit(resumeTeX(r.resume));
    // "tight" (fits only at the tightest spacing): trim once or twice for a cleaner page, then accept it
    const status = m.status === 'tight' ? ((r.fit_passes || 0) < 2 ? 'long' : 'ok') : m.status;
    r = await api(`/api/ai-resume/${r.id}/fit`, { method: 'POST', json: { status, lines: m.lines, t: m.t, lh: m.lh, gap: m.gap, z: m.z } });
  }
  return r;
}

/* ------------------------------------------------------------------ tracker */
async function renderTracker() {
  view.innerHTML = skeleton();
  let items;
  try { await migrateLocalTracker(); items = (await api('/api/tracker')).items; } catch (e) { return authFail(e); }
  const by = Object.fromEntries(STATUSES.map(([s]) => [s, items.filter(i => i.status === s)]));
  const week = items.filter(i => i.status !== 'saved' && Date.now() / 1000 - i.updated < 7 * 86400).length;
  view.innerHTML = `<div class="app wrap page-in">
    <div class="app-head"><div><h1>Application tracker</h1>
      <div class="sub">${items.length ? `${items.length} ${items.length === 1 ? 'job' : 'jobs'} tracked, ${week} moved forward this week` : 'Track jobs from your matches with “I applied” or the status menu.'}</div></div>
      <div class="right"><a class="btn sm primary" href="/my-jobs">Find more jobs</a></div></div>
    ${items.length ? `<div class="board">${STATUSES.map(([s, t]) => `<section class="col col-${s}"><h3>${t}<i>${by[s].length}</i></h3>
      ${by[s].map(cardHTML).join('') || '<p class="col-empty">Nothing here yet.</p>'}</section>`).join('')}</div>`
      : `<div class="empty-card"><h2>No applications yet</h2><p>When you apply to a job from your results, tap <b>“I applied”</b>. It shows up here so you can follow up, prepare for interviews and see your progress.</p><a class="btn primary" href="/my-jobs">Go to my jobs</a></div>`}
  </div>`;
  function cardHTML(i) {
    return `<article class="tcard" data-k="${esc(i.job_key)}">
      <div class="tc-top">${logoHTML(i.company, false, i.domain)}<div style="min-width:0"><div class="jtitle">${esc(i.title)}</div><div class="jsub">${bits(esc(i.company), i.location && esc(i.location))}</div></div></div>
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
  view.innerHTML = skeleton();
  const { drives } = await api('/api/drives').catch(() => ({ drives: [] }));
  const me = state.me, today = new Date(new Date().toDateString());
  const left = d => { if (!d) return ['Rolling / no deadline listed', '']; const n = Math.round((new Date(d) - today) / 864e5);
    const date = new Date(d).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
    return [n === 0 ? 'Closes today' : n === 1 ? 'Closes tomorrow' : n <= 30 ? `Closes in ${n} days` : `Apply by ${date}`, n <= 3 ? 'soon' : '']; };
  view.innerHTML = `<div class="app wrap page-in" style="--w:1000px">
    <div class="app-head"><div><h1>Off-campus drives</h1>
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
    ${drives.length ? `<div class="drives">${drives.map(d => { const [l, cls] = left(d.deadline); return `<article class="drive">
        <div class="tc-top">${logoHTML(d.company, true)}<div style="min-width:0"><h3>${esc(d.role)}</h3><div class="co">${esc(d.company)}</div></div></div>
        <div class="jd-meta">${d.batches ? `<span>${esc(d.batches)} batch</span>` : ''}${d.location ? `<span>${esc(d.location)}</span>` : ''}${d.ctc ? `<span>CTC ${esc(d.ctc)}</span>` : ''}<span class="dl ${cls}">${l}</span></div>
        ${d.notes ? `<p class="hint">${esc(d.notes)}</p>` : ''}
        <div class="tc-foot"><a class="btn sm primary" href="${esc(d.url)}" target="_blank" rel="noopener">Official link ↗</a>
          ${me?.admin ? `<button class="btn sm ghost" data-del="${d.id}">Delete</button>` : ''}</div>
      </article>`; }).join('')}</div>`
      : `<div class="empty-card"><h2>No open drives listed right now</h2><p>New drives are added as companies announce them. Meanwhile, search for openings that fit your resume.</p>${me ? '<a class="btn primary" href="/my-jobs">See my jobs</a>' : '<a class="btn primary" href="/start">Start with my resume</a>'}</div>`}
  </div>`;
  $('#driveForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    try { await api('/api/admin/drives', { method: 'POST', json: Object.fromEntries(new FormData(e.target)) }); toast('Drive added'); renderDrives(); }
    catch (err) { toast(err.message); }
  });
  $$('[data-del]').forEach(b => b.onclick = async () => {
    if (!await OO.ask({ title: 'Delete this drive?', ok: 'Delete', danger: true })) return;
    try { await api('/api/admin/drives/' + b.dataset.del, { method: 'DELETE' }); renderDrives(); } catch (err) { toast(err.message); }
  });
}

/* ------------------------------------------------------------------ Resume Fix (delivered) */
async function renderFix() {
  view.innerHTML = skeleton();
  let k;
  try { k = await api('/api/fix'); } catch (e) {
    if (e.status === 401) return authFail(e);
    view.innerHTML = `<div class="app wrap page-in" style="--w:760px"><div class="empty-card"><h2>${esc(e.message)}</h2>
      <p>We email you as soon as it’s done, within 48 hours of your payment being confirmed.</p><a class="btn primary" href="/billing">See my orders</a></div></div>`;
    return;
  }
  store.set('oo.fixSeen', true);
  const copyBlock = (id, title, text) => `<div class="jd-sec"><div class="sec-head"><h4>${esc(title)}</h4><button class="btn sm ghost" data-copy="#${id}">Copy</button></div><div class="copybox" id="${id}">${esc(text)}</div></div>`;
  view.innerHTML = `<div class="app wrap page-in fix-page">
    <div class="app-head"><div><h1>Your Resume Fix</h1>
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
        <div class="panel"><h3>Apply to these first <i class="n">${k.shortlist.length}</i></h3>
          <div class="fix-jobs">${k.shortlist.map(j => `<div class="fix-job">${logoHTML(j.company)}<div style="min-width:0"><div class="jtitle">${esc(j.title)}</div>
            <div class="jsub">${bits(esc(j.company), j.location && esc(j.location))}</div></div>
            <span class="pill" style="--t:${tierColor(j.score)}">${j.score}</span>
            ${j.open ? `<a class="btn sm" href="${esc(j.url)}" target="_blank" rel="noopener">Apply ↗</a>` : '<span class="hint">Closed</span>'}</div>`).join('')}</div></div>
        ${k.referrals?.length ? `<div class="panel"><h3>Referral messages</h3><p class="hint">Find an engineer at the company on LinkedIn, replace [Name], and send.</p>
          ${k.referrals.map((r, i) => copyBlock(`ref${i}`, `${r.company}, ${r.title}`, r.message)).join('')}</div>` : ''}
      </div>
    </div></div>`;
  const fit = () => { const sh = $('#fixSheet'); if (sh) $('#fixInner').style.transform = `scale(${sh.clientWidth / 794})`; };
  fit(); addEventListener('resize', fit, { once: true });
  view.onclick = e => { const b = e.target.closest('[data-copy]'); if (b) navigator.clipboard?.writeText($(b.dataset.copy).innerText).then(() => toast('Copied'), () => toast('Select the text to copy it')); };
  $('#loadFix')?.addEventListener('click', async () => {
    if (!await OO.ask({ title: 'Load your Resume Fix into the builder?', text: 'It replaces your current builder draft, and your matches are re-scored against it.', ok: 'Load it' })) return;
    try { await api('/api/fix/load', { method: 'POST' }); await loadMe(); toast('Loaded. Download it as a PDF from here.'); OO.go('/builder'); }
    catch (err) { toast(err.message); }
  });
}

/* ------------------------------------------------------------------ companies */
/* Companies: one search bar (company + where, the Airbnb pattern from design.hagicode.com), category chips under
   it, and cards ranked by open jobs. "Where" is a combobox: type to narrow, arrows to move, Enter to pick. */
const SEARCH_ICON = '<svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="7" cy="7" r="5"/><path d="m11 11 3.5 3.5"/></svg>';

async function renderCompanies(qs) {
  const S = { q: qs?.get('q') || '', loc: qs?.get('loc') ?? store.get('oo.coLoc', ''), cat: qs?.get('cat') || '', industry: qs?.get('industry') || '', hiring: qs?.get('hiring') === 'true' };
  const placeLabel = l => l || 'All of the US';
  view.innerHTML = `<div class="app wrap page-in companies-page">
    <div class="app-head"><div><h1>Companies</h1>
      <div class="sub" id="coSub">Every US employer with an H-1B approval on USCIS’s books in the last five years. The ones with jobs open today come first, read straight from their own careers sites.</div></div></div>
    <form class="co-search" id="coForm" role="search" aria-label="Search companies">
      <div class="co-seg co-seg-q"><label for="coQ">Company</label>
        <input id="coQ" type="search" placeholder="Any employer in the US" value="${esc(S.q)}" autocomplete="off" spellcheck="false"></div>
      <div class="co-seg co-seg-loc"><label for="coLocIn" id="coLocLbl">Where</label>
        <input id="coLocIn" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="coLocList" autocomplete="off"
          spellcheck="false" placeholder="All of the US" value="${esc(S.loc)}">
        <ul class="co-pop" id="coLocList" role="listbox" aria-labelledby="coLocLbl" hidden></ul></div>
      <button class="co-go" type="submit" aria-label="Search">${SEARCH_ICON}<span>Search</span></button>
    </form>
    <div class="co-tools"><div class="co-cats" id="coCats" role="group" aria-label="Category"></div>
      <select class="input" id="coInd" aria-label="Industry"><option value="">Every industry</option></select></div>
    <div class="co-count" id="coCount" aria-live="polite"></div>
    <div class="co-grid" id="coGrid"><div class="sk sk-cards" style="grid-column:1/-1">${Array.from({ length: 9 }, () => "<i></i>").join("")}</div></div>
  </div>`;

  let places = [], seq = 0, t, opts = [], at = -1, list_ = [], total = 0, busy = false;
  const query = (from = 0) => '/api/companies?' + new URLSearchParams(Object.entries({ q: S.q, loc: S.loc, cat: S.cat, industry: S.industry, hiring: S.hiring || '', offset: from || '' }).filter(x => x[1]));
  const sync = () => putUrl(query().replace('/api', '').replace(/\?$/, ''));
  // The page's own address was asked for while the scripts were still loading (index.html): that answer is this first
  // load's, if it's the same question, and nobody's after that.
  let pre = early('companies');
  if (query().replace(/\?$/, '') !== '/api/companies' + location.search) pre = null;
  const where = () => S.loc === 'Remote' ? 'remote' : `in ${S.loc || 'the US'}`;
  const card = (c, i) => {
    const jobsLine = c.tracked ? (c.jobs ? `<b>${fmtN(c.jobs)}</b> open ${c.jobs === 1 ? 'job' : 'jobs'} ${esc(where())}${c.fresher_jobs ? `, <b>${fmtN(c.fresher_jobs)}</b> open to new grads` : ''}`
      : `No openings ${esc(where())} right now${c.jobs_all ? `, ${fmtN(c.jobs_all)} elsewhere in the US` : ''}`)
      : c.listed ? 'Its jobs are on its own careers site, which has no public feed we can read.'
      : `${c.h1b.new ? (c.h1b.cont ? `Also ${fmtN(c.h1b.cont)} extension${c.h1b.cont === 1 ? '' : 's'} and transfers that year.` : 'No extensions or transfers that year.') : `${fmtN(c.h1b.cont)} extension${c.h1b.cont === 1 ? '' : 's'} and transfers in FY${c.h1b.fy}, for people already on an H-1B.`}`;
    const sure = [c.everify && `<span title="${esc(EV_TIP.replace('Only companies', 'Enrolled'))}">E-Verify</span>`,
      c.cap_exempt && `<span title="${esc(c.cap_exempt.why + ' Usually cap-exempt: an H-1B without the lottery.')}">No lottery</span>`].filter(Boolean);
    return `<article class="co-card ${c.tracked && c.jobs ? '' : 'quiet'}">
      <div class="co-stamp">${c.h1b?.new > 0 && window.Stamp ? `<span title="${esc(h1bTitle(c.h1b, c.name))}">${Stamp.svg(c)}</span>` : `<p>${c.h1b ? 'No new H-1Bs on record' : 'No H-1B record found'}</p>`}</div>
      <div class="tc-top">${logoHTML(c.name, true, c.domain)}<div style="min-width:0"><h3>${esc(c.name)}</h3><span class="co-kind">${esc(c.listed ? c.category : [`${c.city}, ${c.state}`, c.industry].filter(Boolean).join('. '))}</span></div></div>
      <p class="co-line">${jobsLine}</p>
      ${sure.length ? `<p class="jtags co-sure">${sure.map(x => x.replace('<span', '<span class="tagx ok"')).join('')}</p>` : ''}
      <div class="tc-foot">${c.tracked && c.jobs ? `<button class="btn sm" data-co="${esc(c.name)}">See ${fmtN(c.jobs)} ${c.jobs === 1 ? 'job' : 'jobs'}</button>` : ''}
        ${c.listed ? '' : `<button class="btn sm" data-emp="${i}">Its H-1B history</button><a class="btn sm ghost" href="${esc(careersSearch(c))}" target="_blank" rel="noopener">Find its jobs ↗</a>`}
        ${c.careers ? `<a class="btn sm ${c.tracked && c.jobs ? 'ghost' : ''}" href="${esc(c.careers)}" target="_blank" rel="noopener">Careers site</a>` : ''}</div>
    </article>`;
  };
  const endHTML = () => list_.length < total ? '<div class="co-end" id="coEnd" role="status"><span class="sr-only">Loading more companies</span><div class="search-bar" aria-hidden="true"><i></i></div></div>'
    : list_.length > 12 ? `<div class="co-end">That’s all ${fmtN(total)}.</div>` : '';
  const showing = () => { const el = $('#coShown'); if (el) el.textContent = `Showing ${fmtN(list_.length)}`; };
  // The next companies, a couple of screens before they're needed, until there are none left.
  const ahead = new IntersectionObserver(async es => {
    if (busy || !es.some(e => e.isIntersecting)) return;
    busy = true;
    const my = seq, r = await api(query(list_.length)).catch(() => null);
    busy = false;
    const end = $('#coEnd'); if (my !== seq || !end) return;
    if (!r) { end.innerHTML = '<button type="button" class="btn" id="coAgain">Load more</button>'; ahead.disconnect(); return; }
    const from = list_.length;
    list_.push(...r.companies); if (!r.companies.length) total = from;
    end.insertAdjacentHTML('beforebegin', r.companies.map((c, i) => card(c, from + i)).join(''));
    end.outerHTML = endHTML(); showing(); watchEnd();
  }, { rootMargin: '1800px 0px' });
  const watchEnd = () => {
    ahead.disconnect(); const el = $('#coEnd'); if (el) ahead.observe(el);
    document.body.classList.toggle('endless', !!el);
  };
  const load = async () => {
    const my = ++seq;
    $('#coGrid').classList.add('loading');
    let fail = '';
    const first = pre; pre = null;
    const r = (first && await first) || await api(query()).catch(e => { fail = e.status === 503 ? e.message : ''; return null; });  // 503: the server says what's paused
    if (my !== seq || !$('#coGrid')) return;  // a newer search, or the visitor has left the page
    $('#coGrid').classList.remove('loading');
    if (!r) { $('#coGrid').innerHTML = `<p class="hint">${esc(fail || 'Couldn’t load companies. Check your connection and try again.')}</p>`; return; }
    places = r.places; list_ = r.companies; total = r.matched; busy = false;
    const named = S.q ? ` named like “${esc(S.q)}”` : '';
    $('#coCount').innerHTML = S.hiring && !S.q ? `<b>${fmtN(total)}</b> ${total === 1 ? 'company has' : 'companies have'} jobs open ${esc(where())} today. <span id="coShown"></span>` : `<b>${fmtN(total)}</b> ${S.cat || S.hiring || S.loc === 'Remote' ? (total === 1 ? 'company' : 'companies') : (total === 1 ? 'employer' : 'employers')}${named}${S.loc && S.loc !== 'Remote' && !S.hiring ? ` ${esc(where())}` : ''}${S.industry ? `, ${esc(S.industry.toLowerCase())}` : ''}.
      ${r.hiring ? `<b>${fmtN(r.hiring)}</b> ${r.hiring === 1 ? 'has' : 'have'} jobs open ${esc(where())} today. ` : ''}<span id="coShown"></span>`;
    showing();
    $('#coCats').innerHTML = [['', 'All'], ['hiring', 'Hiring today'], ...r.categories.map(c => [c.name, c.name])].map(([v, name]) =>
      `<button type="button" class="co-cat" data-cat="${esc(v)}" aria-pressed="${v === 'hiring' ? S.hiring : v ? S.cat === v : !S.cat && !S.hiring}">${esc(name)}</button>`).join('');
    const ind = $('#coInd');
    if (ind.options.length < 2) ind.insertAdjacentHTML('beforeend', r.industries.map(x => `<option value="${esc(x.name)}" data-n="${fmtN(x.companies)}">${esc(x.name)}</option>`).join(''));
    ind.value = S.industry;
    const none = S.q && !total ? `<article class="co-card co-none"><h3>No employer called “${esc(S.q)}”</h3>
      <p class="co-line">USCIS has no H-1B approval under that name since FY${Math.min(...r.years)}. It may file under another legal name, so ask its recruiter.</p>
      <div class="tc-foot"><a class="btn sm" href="${esc(careersSearch({ name: S.q }))}" target="_blank" rel="noopener">Find its careers page ↗</a></div></article>` : '';
    $('#coGrid').innerHTML = none + list_.map(card).join('') + endHTML() || '<p class="hint">No companies fit these filters. Try another place or industry.</p>';
    watchEnd();
  };

  // "Where": a combobox over the places, each with its open-job count
  const inp = $('#coLocIn'), list = $('#coLocList');
  const drawOpts = () => {
    const q = inp.value.trim().toLowerCase();
    opts = [{ name: '', jobs: places.reduce((a, p) => a + (p.name === 'Remote' ? 0 : p.jobs), 0) }, ...places]
      .filter(p => !q || placeLabel(p.name).toLowerCase().includes(q) || (p.name === S.loc && q === S.loc.toLowerCase()));
    at = Math.min(Math.max(at, 0), opts.length - 1);
    list.innerHTML = opts.map((p, i) => `<li role="option" id="coOpt${i}" data-i="${i}" aria-selected="${i === at}">
      <span>${esc(placeLabel(p.name))}</span>${p.name !== '' && p.jobs ? `<small>${fmtN(p.jobs)} jobs</small>` : ''}</li>`).join('')
      || '<li class="none">No place matches. Try another city.</li>';
    inp.setAttribute('aria-activedescendant', opts.length ? `coOpt${at}` : '');
    list.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  };
  const openList = () => { list.hidden = false; inp.setAttribute('aria-expanded', 'true'); at = Math.max(0, opts.findIndex(p => p.name === S.loc)); drawOpts(); };
  const closeList = () => { list.hidden = true; inp.setAttribute('aria-expanded', 'false'); };
  const pick = p => { S.loc = p.name; inp.value = p.name; store.set('oo.coLoc', S.loc); closeList(); sync(); load(); };
  inp.addEventListener('focus', () => { inp.select(); openList(); });
  inp.addEventListener('input', () => { at = 0; if (list.hidden) openList(); else drawOpts(); });
  inp.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (list.hidden) return openList(); at = (at + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % (opts.length || 1); drawOpts(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (!list.hidden && opts[at]) pick(opts[at]); else load(); }
    else if (e.key === 'Escape') { inp.value = S.loc; closeList(); }
  });
  inp.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== inp) { inp.value = S.loc; closeList(); } }, 150));
  list.addEventListener('mousedown', e => { const li = e.target.closest('[data-i]'); if (li) { e.preventDefault(); pick(opts[+li.dataset.i]); } });

  $('#coQ').addEventListener('input', e => { S.q = e.target.value.trim(); clearTimeout(t); t = setTimeout(() => { sync(); load(); }, 250); });
  $('#coForm').onsubmit = e => { e.preventDefault(); S.q = $('#coQ').value.trim(); sync(); load(); };
  $('#coCats').onclick = e => { const b = e.target.closest('[data-cat]'); if (!b) return; S.hiring = b.dataset.cat === 'hiring'; S.cat = S.hiring ? '' : b.dataset.cat; sync(); load(); };
  $('#coInd').onchange = e => { S.industry = e.target.value; sync(); load(); };
  $('#coGrid').onclick = e => {
    if (e.target.closest('#coAgain')) { $('#coEnd').outerHTML = endHTML(); return watchEnd(); }
    const emp = e.target.closest('[data-emp]'); if (emp) return openEmployer(list_[+emp.dataset.emp]);
    const b = e.target.closest('[data-co]'); if (b) openCompany(b.dataset.co, S.loc);
  };
  // A way back up, once there's a way to go.
  const up = htmlEl('<button type="button" class="btn co-top-btn" hidden>Back to the top</button>');
  up.onclick = () => { scrollTo(0, 0); $('#coQ')?.focus({ preventScroll: true }); };
  $('.companies-page').append(up);
  const far = () => { if (!up.isConnected) return removeEventListener('scroll', far); up.hidden = scrollY < 2600; };
  addEventListener('scroll', far, { passive: true });
  load();
  // /companies?co=Name (from the search palette): that company's open jobs, straight away
  const co = qs?.get('co');
  if (co) { sync(); openCompany(co, S.loc); }
}

const careersSearch = c => `https://www.google.com/search?q=${encodeURIComponent([c.trade || c.name, c.city, 'careers'].filter(Boolean).join(' '))}`;
const yearsTable = years => `<table class="tbl co-years"><thead><tr><th scope="col">H-1B approvals (USCIS)</th>${years.map(y => `<th scope="col" class="num">FY${y.fy}</th>`).join('')}</tr></thead><tbody>
        <tr><th scope="row">New petitions</th>${years.map(y => `<td class="num"><b>${fmtN(y.new)}</b></td>`).join('')}</tr>
        <tr><th scope="row">Extensions and transfers</th>${years.map(y => `<td class="num">${fmtN(y.continuing)}</td>`).join('')}</tr></tbody></table>
        <p class="hint">Past filings, not a promise. <a class="linkish" href="${H1B_SRC}" target="_blank" rel="noopener">See the USCIS data</a></p>`;
// An employer from USCIS's list whose jobs we don't read: what it has filed, and where to look for its openings.
function openEmployer(c) {
  if (!c) return;
  openModal(`<div class="co-top"><div><h2>${esc(c.name)}</h2><p class="m">${esc([c.trade && `Trades as ${c.trade}`, `${c.city}, ${c.state}`, c.industry].filter(Boolean).join('. '))}</p></div>${c.h1b.new && window.Stamp ? Stamp.svg(c) : ''}</div>
    ${yearsTable(c.years)}
    <p class="co-h1b-full">We don’t read this company’s openings. Look for them on its own site, and ask its recruiter about sponsorship before you interview.</p>
    <div class="ob-actions"><a class="btn primary" href="${esc(careersSearch(c))}" target="_blank" rel="noopener">Find its careers page ↗</a></div>`, true, true);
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
      <div class="co-top"><div><h2>${esc(name)}</h2><p class="m">${r.jobs.length} open ${loc === 'Remote' ? 'remote' : `in ${esc(loc || 'the US')}`}</p></div>
        ${r.h1b && window.Stamp ? Stamp.svg({ name, h1b: r.h1b.years.find(y => y.new) || null }) : ''}</div>
      ${r.h1b ? yearsTable(r.h1b.years) : ''}
      ${r.cap_exempt ? `<p class="co-h1b-full">${esc(r.cap_exempt.why)} Usually cap-exempt: it can file an H-1B without the lottery. How a role is filed is its call, so ask early.</p>` : ''}
      ${r.everify ? `<p class="co-h1b-full">Enrolled in E-Verify, so its jobs can count toward a STEM OPT extension. <a class="linkish" href="${EV_SRC}" target="_blank" rel="noopener">Source ↗</a></p>` : ''}
      ${yoe != null ? `<label class="switch inline"><input type="checkbox" id="coFits" ${fitsOnly ? 'checked' : ''}><span></span><div>Only the ${r.jobs.filter(ok).length} that fit my experience (${yoe} yrs)</div></label>`
        : '<p class="hint">Sign in and add your resume to see your fit score for each job.</p>'}
      <div class="co-jobs">${rows.map(j => `<div class="co-job">
        <div style="min-width:0"><div class="jtitle">${esc(j.title)}</div><div class="jsub">${bits(j.location && esc(j.location), j.posted && ago(j.posted))}</div>
          <div class="jtags">${expTag({ ...j, exp_ok: yoe == null ? null : ok(j) })}${j.skills.map(s => `<span class="chip">${esc(s)}</span>`).join('')}</div></div>
        ${j.score != null ? `<span class="pill" style="--t:${tierColor(j.score)}" title="Fit with your resume">${j.score}</span>` : ''}
        <a class="btn sm" href="${esc(j.url)}" target="_blank" rel="noopener">Apply ↗</a></div>`).join('') || '<p class="hint">None of these fit your experience. Untick the filter to see them all.</p>'}</div>`;
    $('#coFits')?.addEventListener('change', e => { fitsOnly = e.target.checked; draw(); });
  };
  draw();
}

/* ------------------------------------------------------------------ login page (email or Google) */
async function loadConfig() { if (!state.config) state.config = await api('/api/config').catch(() => ({ google: false })); return state.config; }
// Beside the form: a visa page with the stamps the landing page opens with.
const authSide = () => !window.Stamp ? '' : `<div class="auth-side" aria-hidden="true"><svg class="pp-waves" viewBox="0 0 640 700" preserveAspectRatio="none"><path d="${Stamp.waves({ w: 640, h: 700, lines: 30, amp: 44, seed: 1.4, cycles: 1.4 })}" fill="none" stroke="currentColor" vector-effect="non-scaling-stroke"/></svg>
  ${(BOOT.h1b || []).slice(0, 4).map(c => `<div class="pp-stamp">${Stamp.svg(c)}</div>`).join('')}</div>`;
const googleBtn = (label, next = '') => `<a class="btn lg google-btn" href="/api/auth/google${next ? '?next=' + encodeURIComponent(next) : ''}"><svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.8c4.3-4 6.9-9.9 6.9-17.2z"/><path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.8c-2.1 1.4-4.8 2.3-8.5 2.3-6.2 0-11.5-4.1-13.4-9.9l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>${label}</a>`;

async function renderLogin(q, kind) {
  if (state.me) { OO.go('/my-jobs'); return; }
  const cfg = await loadConfig(), signup = kind === 'signup';
  view.innerHTML = `<div class="auth page-in"><div class="panel narrow login-card">
    <h1 class="h-sm">${signup ? 'Create your free account' : 'Log in to Offerava'}</h1>
    <p class="m">${signup ? 'Upload your resume and see jobs that fit your experience.' : 'Your matches, tracker and resume are waiting.'}</p>
    ${q?.get('error') === 'google' ? '<div class="warn" style="margin:0 0 14px">Google sign-in didn’t complete. Try again, or use your email below.</div>' : ''}
    ${cfg.google ? `${googleBtn('Continue with Google', '/my-jobs')}<div class="or"><span>or with email</span></div>` : ''}
    <form id="lpForm" class="stack-form">
      ${signup ? '<input class="input" name="name" placeholder="Your name" autocomplete="name">' : ''}
      <input class="input" name="email" type="email" placeholder="Email" required autocomplete="email">
      <input class="input" name="password" type="password" placeholder="Password${signup ? ' (8+ characters)' : ''}" required minlength="${signup ? 8 : 1}" autocomplete="${signup ? 'new-password' : 'current-password'}">
      <div class="err" id="lpErr"></div>
      <button class="btn primary lg" type="submit">${signup ? 'Create account' : 'Log in'}</button>
    </form>
    <div class="alt">${signup ? 'Already have an account? <a href="/login">Log in</a>' : 'New here? <a href="/signup">Create an account</a> <a data-auth="forgot">Forgot password?</a>'}</div>
    ${signup ? '<p class="fine">By signing up you agree to our <a href="/legal#terms" target="_blank">terms</a> and <a href="/legal#privacy" target="_blank">privacy policy</a>.</p>' : ''}
  </div>${authSide()}</div>`;
  $('#lpForm').onsubmit = async e => {
    e.preventDefault(); const btn = $('button[type=submit]', e.target); btn.disabled = true; $('#lpErr').textContent = '';
    try { await api(signup ? '/api/signup' : '/api/login', { method: 'POST', json: Object.fromEntries(new FormData(e.target)) }); await loadMe(); state.profile = null; OO.go('/my-jobs'); }
    catch (err) { $('#lpErr').textContent = err.message; btn.disabled = false; }
  };
}

/* ------------------------------------------------------------------ password reset + email verification */
function renderReset(q) {
  view.innerHTML = `<div class="auth solo page-in"><div class="panel narrow">
    <h1 class="h-sm">Choose a new password</h1>
    <form id="rsForm" class="stack-form"><input class="input" name="password" type="password" minlength="8" required placeholder="New password (8+ characters)" autocomplete="new-password">
      <div class="err" id="rsErr"></div><button class="btn primary lg" type="submit">Save and log in</button></form></div></div>`;
  $('#rsForm').onsubmit = async e => {
    e.preventDefault(); const btn = $('button', e.target); btn.disabled = true;
    try { await api('/api/password/reset', { method: 'POST', json: { token: q.get('t') || '', password: e.target.password.value } });
      await loadMe(); toast('Password updated. You’re logged in.'); OO.go('/my-jobs'); }
    catch (err) { $('#rsErr').textContent = err.message; btn.disabled = false; }
  };
}

async function renderVerify(q) {
  view.innerHTML = `<div class="auth solo page-in"><div class="panel narrow" id="vf"><div class="spinner" style="margin:20px auto"></div></div></div>`;
  try { await api('/api/verify', { method: 'POST', json: { token: q.get('t') || '' } }); await loadMe();
    $('#vf').innerHTML = `<h1 class="h-sm">Email confirmed</h1><p class="m">You’ll now get job alerts (with Pro) and can reset your password by email.</p><a class="btn primary" href="/my-jobs">Go to my jobs</a>`; }
  catch (err) { $('#vf').innerHTML = `<h1 class="h-sm">That link didn’t work</h1><p class="m">${esc(err.message)}</p>${state.me ? '<a class="btn" href="/settings">Send a new link from Settings</a>' : ''}`; }
}

/* ------------------------------------------------------------------ billing */
async function renderBilling(q) {
  const [, invite] = await Promise.all([loadPlans(), api('/api/referral').catch(() => null)]);
  const me = state.me, until = me.pro_until ? new Date(me.pro_until * 1000) : null;
  view.innerHTML = `<div class="app wrap page-in">
    <div class="app-head"><div><h1>${me.pro ? 'You’re on Pro' : 'Pay for the weeks you’re searching'}</h1>
      <div class="sub">${me.pro ? `Active until ${until.toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' })}, ${Math.ceil((me.pro_until - Date.now() / 1000) / 86400)} days left, with ${aiResumes(me.ai?.credits ?? 0)} to use. Buying again adds to both.` : 'One-time payment. Pro runs for the days you buy and stops by itself. Nothing auto-renews.'}</div></div></div>
    ${state.plans.mode === 'demo' ? `<div class="warn" style="margin-bottom:22px"><b>Demo mode.</b> No payment company is connected, so checkout pretends a card went through. Local development only.</div>` : ''}
    ${state.plans.test ? `<div class="warn" style="margin-bottom:22px"><b>Test checkout.</b> Pay with card 4242 4242 4242 4242, any future date and CVC 123. No real money moves.</div>` : ''}
    ${state.plans.mode === 'disabled' ? `<div class="nudge slim" style="margin-bottom:22px"><div><b>Passes go on sale in a few days.</b> ${store.get('oo.notified', false)
      ? `We’ll email ${esc(me.email)} when they do. Everything in Free works today.`
      : 'Everything in Free works today, and we can email you when checkout opens.'}</div>${store.get('oo.notified', false) ? '' : '<button class="btn sm" type="button" id="notifyMe">Email me</button>'}</div>` : ''}
    ${ordersHTML(me.orders || [])}
    ${pricingHTML()}
    ${invite ? invitePanelHTML(invite) : ''}
    ${historyHTML(me.payments)}
    <form class="code-form" id="codeForm">${state.coupon
      ? `<span>Code <b>${esc(state.coupon.code)}</b> applied: ${state.coupon.pct}% off${state.coupon.plans.length ? ' eligible plans' : ''}.</span><button class="btn sm ghost" type="button" id="codeOff">Remove</button>`
      : `<label for="code">Have a code?</label><input class="input" id="code" maxlength="24" placeholder="e.g. CU50" autocomplete="off"><button class="btn sm" type="submit">Apply</button><span class="err" id="codeErr"></span>`}</form>
    <div class="panel compare"><h3>Free vs Pro</h3><table class="tbl cmp"><thead><tr><th></th><th>Free</th><th>Pro</th></tr></thead><tbody>
      ${COMPARE(state.plans.limits)
        .map(([f, a, b]) => `<tr><td>${f}</td><td>${a}</td><td><b>${b}</b></td></tr>`).join('')}</tbody></table></div>
    <p class="hint" style="margin-top:22px">Payments are handled by Dodo Payments, our merchant of record, by card, Apple Pay or Google Pay; Dodo also takes care of any sales tax. Passes never renew. ${REFUND} See our <a href="/legal#refunds">refund policy</a>.</p>
  </div>`;
  $$('[data-plan]').forEach(b => b.onclick = () => checkout(b.dataset.plan));
  $('#notifyMe')?.addEventListener('click', () => notifyMe(''));
  $$('[data-receipt]').forEach(b => b.onclick = () => openReceipt(me.payments[+b.dataset.receipt]));
  $('#codeForm').onsubmit = async e => {
    e.preventDefault();
    const c = await loadCoupon($('#code').value.trim().toUpperCase());
    if (state.coupon) { store.set('oo.code', state.coupon.code); toast(`${state.coupon.pct}% off applied`); renderBilling(); }
    else $('#codeErr').textContent = c?.message || 'That code didn’t work';
  };
  $('#codeOff')?.addEventListener('click', () => { store.set('oo.code', ''); state.coupon = null; renderBilling(); });
  $('#inviteCopy')?.addEventListener('click', async () => {
    const f = $('#inviteLink');
    try { await navigator.clipboard.writeText(f.value); } catch { f.select(); document.execCommand('copy'); }
    toast('Invite link copied');
  });
  if (q?.has?.('invite')) $('#invite')?.scrollIntoView({ block: 'center' });
  // Back from Dodo's checkout (/billing/return sends them here), or a pass picked before signing in.
  if (q?.get?.('paid')) confirmPaid(q.get('paid'), q.has('failed'));
  else if (q?.get?.('buy') && state.plans.plans.some(p => p.id === q.get('buy'))) {
    history.replaceState(null, '', '/billing');
    checkout(q.get('buy'));
  }
}

/* Dodo sends the buyer back here. The server has usually confirmed the payment already (it looks it up, and Dodo's
   webhook says so too); if not yet, ask every couple of seconds for a minute and a half. */
async function confirmPaid(orderId, failed) {
  history.replaceState(null, '', '/billing');
  if (failed) {
    openModal(`<h2>The payment didn’t go through</h2><p class="m">Nothing was charged for this pass. Try again, or use another card.</p>
      <button class="btn primary" data-close>OK</button>`);
    return;
  }
  openModal(`<h2>Confirming your payment…</h2><p class="m">This usually takes a few seconds.</p><div class="spinner" style="margin:18px auto"></div>`, false);
  const t0 = Date.now();
  while (Date.now() - t0 < 90e3 && !$('#modal').hidden) {
    const r = await api('/api/billing/order/' + encodeURIComponent(orderId)).catch(() => null);
    if (r && (r.status === 'paid' || r.status === 'test_paid')) { closeModal(); await afterPayment(r.plan); return renderBilling(); }
    if (r && (r.status === 'failed' || r.status === 'refunded')) break;
    await new Promise(ok => setTimeout(ok, 2500));
  }
  if ($('#modal').hidden) return;
  $('#modalCard').innerHTML = `<button class="icon-btn x" data-close aria-label="Close">✕</button><h2>Still waiting on the card company</h2>
    <p class="m">If your payment went through, your pass switches on within a few minutes; refresh this page to check. If it doesn’t, email
    ${supportLink()} with your order number <b>${esc(orderId)}</b>.</p>
    <button class="btn primary" data-close>OK</button>`;
}

/* While passes aren't on sale: note who wants one, so they hear when checkout opens. */
async function notifyMe(plan) {
  if (!state.me) return openAuth('signup', false, { why: 'pass', next: `/billing${plan ? '?buy=' + plan : ''}` });
  try { await api('/api/billing/notify', { method: 'POST', json: { plan: plan || '' } }); } catch {}
  store.set('oo.notified', true);
  toast(`Thanks. We’ll email ${state.me.email} when passes go on sale.`);
  if (location.pathname === '/billing') renderBilling();
}

function ordersHTML(orders) {
  if (!orders.length) return '';
  const line = o => o.status === 'claimed' && o.early ? 'Pro is on while we check your UPI payment. The rest of your plan is added once it’s confirmed, usually within a few hours.'
    : o.status === 'claimed' ? 'Checking your UPI payment. Pro switches on as soon as it’s confirmed, usually within a few hours. We’ll email you.'
    : o.status === 'rejected' ? 'We couldn’t find this payment. If money left your account, email ${supportLink()} with a screenshot.'
    : o.delivered && o.has_kit ? 'Delivered ✓ <a href="/fix">Open your Resume Fix →</a>'
    : o.delivered ? 'Delivered ✓ Check your inbox (and spam) for your rewritten resume.'
    : `In progress. Your rewritten resume arrives by email by ${new Date((o.created + 172800) * 1000).toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' })}.`;
  return `<div class="panel orders"><h3>Your orders</h3>${orders.map(o => `<div class="order-row">
    <div><b>${esc(o.plan_name)}</b> ${money(o.amount, o.currency)}</div><p class="hint">${line(o)}</p></div>`).join('')}</div>`;
}

/* On load: a visitor from an invite link hears who sent it (once), and an inviter hears when a friend's plan added days. */
async function inviteArrived() {
  const me = state.me;
  if (me) {
    const key = 'oo.refpaid.' + me.email, seen = store.get(key, 0);
    if (me.ref_paid > seen) toast(`A friend you invited bought a plan. We added ${refBonus()} to your pass${me.ref_paid - seen > 1 ? ' for each' : ''}.`);
    store.set(key, me.ref_paid);
    return;
  }
  const code = inviteCode();
  if (!code) return;
  try { state.invite = await api('/api/invite/' + code); } catch { return; }
  const plans = $('.lx-passes');
  if (plans?.isConnected && !$('.invite-note', plans)) plans.insertAdjacentHTML('afterbegin', inviteNote());
  if (store.get('oo.invited', '') !== code) {
    store.set('oo.invited', code);
    toast(`${state.invite.name || 'A friend'} invited you. Your first plan comes with ${refBonus(state.invite.days)} extra.`);
  }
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
    if (done.length && done.every(o => o.early)) { await loadMe(); toast(`Payment confirmed. Pro runs until ${fmtDate(state.me.pro_until)}.`); route(); }
    else if (done.length) { await afterPayment(done.some(o => o.service) ? 'resume_fix' : done[0].plan); route(); }
    else if (refused.length) { await loadMe(); toast('We couldn’t find your payment, so Pro is off again. Check your email for next steps.'); route(); }
    if (!r.claimed.length || Date.now() - started > 6 * 3600e3) { clearInterval(payWatch); payWatch = null; }
  }, 8000);
}

/* What a payment bought, shown right after it goes through: the end date and the perks, so nobody has to guess. */
const fmtDate = ts => new Date(ts * 1000).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' });
const proBase = () => Math.max(Date.now() / 1000, state.me?.pro_until || 0);  // buying again adds on to what's left
async function afterPayment(plan) {
  // The pass may have been confirmed before this page even loaded (Dodo's return), so say what it adds and the end
  // date, rather than working out a difference.
  await loadMe();
  state.results = null;  // it carries how many AI resumes are left
  let want = store.get('oo.wantJob', null); store.set('oo.wantJob', null);  // the job they were on when they chose the pass
  if (want && Date.now() - want.at > 86400e3) want = null;
  const me = state.me, service = plan === 'resume_fix', p = state.plans?.plans.find(x => x.id === plan);
  openModal(`<h2>${service ? 'Paid. Your Resume Fix is underway' : 'You’re on Pro'}</h2>
    <p class="m">${p ? `${esc(passName(p))} adds ${PASS_LENGTH[p.id] || `${p.days} days`}${p.resumes ? ` and ${aiResumes(p.resumes)}` : ''}. ` : ''}Pro is active until <b>${fmtDate(me.pro_until)}</b>, and it doesn’t renew by itself.</p>
    ${service ? `<p class="m">Your rewritten resume arrives by email by <b>${new Date(Date.now() + 172800e3).toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' })}</b>, and shows up under Resume Fix here.</p>` : ''}
    <h3 class="perk-h">Unlocked now</h3>
    <ul class="perk-list">${PLAN_FEATURES(p).map(f => `<li>${esc(f)}</li>`).join('')}</ul>
    <div class="ob-actions">${want ? `<a class="btn primary" href="/my-jobs?job=${encodeURIComponent(want.key)}&tab=ai" data-close>Back to ${esc(want.title)}</a>` : '<a class="btn primary" href="/my-jobs" data-close>See my jobs</a>'}<a class="btn" href="/billing" data-close>Receipt</a></div>`, false);
  party(140);
}

function historyHTML(pays) {
  if (!pays?.length) return '';
  return `<div class="panel orders"><h3>Payment history</h3><div class="tbl-wrap"><table class="tbl pay-tbl"><thead><tr><th>Date</th><th>Plan</th><th>Amount</th><th>Pro valid till</th><th></th></tr></thead><tbody>
    ${pays.map((x, i) => `<tr><td>${fmtDate(x.paid_at)}</td><td>${esc(x.plan_name)}</td><td>${money(x.amount, x.currency)}${x.status === 'test_paid' ? ' <span class="tagx">test</span>' : ''}</td>
      <td>${x.valid_until ? fmtDate(x.valid_until) : '–'}</td><td><button class="linkish" data-receipt="${i}">Receipt</button></td></tr>`).join('')}</tbody></table></div></div>`;
}
function openReceipt(x) {
  const me = state.me, w = open('', '_blank');
  if (!w) return toast('Allow pop-ups to see the receipt');
  const row = (k, v) => `<tr><td>${k}</td><td>${v}</td></tr>`;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Offerava receipt ${esc(x.ref)}</title>
    <style>body{font:15px/1.5 system-ui,-apple-system,Arial,sans-serif;color:#16140f;max-width:640px;margin:40px auto;padding:0 20px}
    h1{font-size:22px;margin:0 0 4px}.m{color:#5c5a50;margin:0}table{width:100%;border-collapse:collapse;margin:24px 0}
    td{padding:10px 0;border-bottom:1px solid #e6e2d7;vertical-align:top}td:last-child{text-align:right;font-weight:600}
    button{font:inherit;padding:8px 16px;border-radius:8px;border:1px solid #16140f;background:#16140f;color:#fff;cursor:pointer}@media print{button{display:none}}</style></head><body>
    <h1>Offerava · payment receipt</h1><p class="m">${esc(location.host)} · ${esc(support())}</p>
    <table>${row('Billed to', `${esc(me.name || '')}<br>${esc(me.email)}`)}${row('Receipt no.', esc(x.ref))}${row('Date', fmtDate(x.paid_at))}
      ${row('Plan', esc(x.plan_name))}${row('Validity', `${x.days} days${x.valid_until ? ` · Pro until ${fmtDate(x.valid_until)}` : ''}`)}
      ${row('Paid with', esc(x.method) + (x.utr ? ` · UTR ${esc(x.utr)}` : ''))}${row('Amount', money(x.amount, x.currency))}</table>
    <p class="m">One-time payment. Nothing renews automatically.${(x.method || '').includes('Dodo') ? ' Your tax invoice comes from Dodo Payments, our merchant of record.' : ''} Refund policy: ${esc(location.host)}/legal#refunds</p>
    <p style="margin-top:22px"><button>Print or save as PDF</button></p></body></html>`);
  w.document.close();
  w.document.querySelector('button').onclick = () => w.print();
}

async function checkout(plan, notes) {
  if (!state.me) return openAuth('signup', false, { why: 'pass', next: `/billing?buy=${plan}` });
  await loadPlans();
  if (state.plans.mode === 'disabled' && !couponFor(plan)) return notifyMe(plan);
  const btns = $$(`[data-plan="${plan}"]`);
  let leaving = false;
  btns.forEach(b => { b.disabled = true; b.classList.add('busy'); b.setAttribute('aria-busy', 'true'); });
  try {
    const o = await api('/api/billing/order', { method: 'POST', json: { plan, notes: notes || '', coupon: couponFor(plan)?.code || '' } });
    if (o.mode === 'free') { closeModal(); await afterPayment(plan); route(); return; }
    if (o.mode === 'dodo') { leaving = true; location.href = o.checkout_url; return; }  // Dodo's page; back via /billing/return
    if (o.mode === 'demo') {
      openModal(`<h2>Demo checkout</h2><p class="m">${esc(o.plan_name.replace(' · ', ', '))} for ${money(o.amount, o.currency)}. No real money moves in demo mode.</p>
        <button class="btn primary lg" id="demoPay" style="width:100%;margin-top:22px">Pretend to pay</button>`);
      $('#demoPay').onclick = async () => {
        closeModal();
        try { await api('/api/billing/demo', { method: 'POST', json: { order_id: o.order_id } }); await afterPayment(plan); route(); }
        catch (e) { toast(e.message); }
      };
    }
  } catch (e) {
    if (e.status === 401) openAuth('login');
    else if (e.status === 400 && /code/i.test(e.message)) { toast(e.message); store.set('oo.code', ''); state.coupon = null; }
    else if (e.status === 503) notifyMe(plan);
    else toast(e.message);
  } finally {
    if (!leaving) btns.forEach(b => { b.disabled = false; b.classList.remove('busy'); b.removeAttribute('aria-busy'); });
  }
}

/* ------------------------------------------------------------------ settings */
function renderSettings() {
  if (!state.plans) { loadPlans().then(renderSettings); return; }  // the plan panel quotes the live free-match limit
  const me = state.me, yr = new Date().getFullYear();
  const years = Array.from({ length: 12 }, (_, i) => yr - 6 + i);
  view.innerHTML = `<div class="app wrap page-in" style="--w:800px">
    <div class="app-head"><div><h1>Account</h1><div class="sub">${esc(me.email)} ${me.verified ? '<span class="tagx ok">Confirmed</span>' : me.features?.email ? '<span class="tagx bad">not confirmed</span>' : ''}</div></div></div>
    <div class="settings">
      <form class="panel" id="setForm"><h3>Profile</h3>
        <div class="field"><label for="stName">Name</label><input class="input" id="stName" name="name" value="${esc(me.name || '')}" maxlength="100"></div>
        <div class="two">
          <div class="field"><label for="stYear">Graduation year (batch)</label><select class="input" id="stYear" name="grad_year"><option value="">Not set</option>${years.map(y => `<option ${me.grad_year === y ? 'selected' : ''}>${y}</option>`).join('')}</select>
            <span class="hint">Used to show which jobs are open to your batch.</span></div>
          <div class="field"><label for="stYoe">Years of work experience</label><input class="input" id="stYoe" name="yoe" type="number" step="0.5" min="0" max="40" value="${me.yoe ?? 0}">
            <span class="hint">Internships don’t count. New grads: 0.</span></div>
        </div>
        <label class="switch"><input type="checkbox" name="alerts" ${me.alerts ? 'checked' : ''}><span></span>
          <div><b>Email me new 70+ matches</b><div class="hint">${!me.pro ? 'Job alerts are part of Pro.' : me.features?.email && !me.verified ? 'Confirm your email to start receiving them.' : 'Sent after each refresh, at most twice a day.'}</div></div></label>
        <button class="btn primary" type="submit">Save</button>
      </form>
      <div class="panel"><h3>Your job search</h3><p class="m">${me.prefs?.titles?.length
          ? `${esc(listWords(me.prefs.titles))}. ${esc(placeLine({ titles: me.prefs.titles, cities: me.prefs.cities || [], work: me.prefs.work?.length ? me.prefs.work : ['remote', 'hybrid', 'onsite'] }))}`
          : 'You haven’t searched yet.'}</p>
        <a class="btn sm" href="/start?step=role">${me.prefs?.titles?.length ? 'Change the search' : 'Set up my search'}</a></div>
      <div class="panel plan-panel ${me.pro ? 'is-pro' : ''}"><h3>Your plan: ${me.pro ? 'Pro' : 'Free'}</h3>
        <p class="m">${me.pro ? `Pro until ${new Date(me.pro_until * 1000).toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' })}, ${Math.ceil((me.pro_until - Date.now() / 1000) / 86400)} days and ${aiResumes(me.ai?.credits ?? 0)} left.` : me.pro_until ? `Your Pro ended on ${fmtDate(me.pro_until)}. You’re on the free plan.` : 'You’re on the free plan.'}</p>
        <ul class="entitle">${COMPARE({ ...me.limits, free_matches: state.plans?.limits?.free_matches }).map(([f, a, b]) => {
          const yours = me.pro ? b : a, locked = !me.pro && (a === '–' || a !== b && a !== '✓');
          return `<li class="${a === '–' && !me.pro ? 'off' : ''}"><span>${esc(f)}</span><b>${esc(yours === '✓' ? 'Included' : yours === '–' ? 'Pro only' : yours)}</b>${locked ? '<i class="lock-chip">Pro: ' + esc(b === '✓' ? 'included' : b) + '</i>' : ''}</li>`; }).join('')}</ul>
        <a class="btn sm ${me.pro ? '' : 'primary'}" href="/billing">${me.pro ? 'Extend Pro' : 'Upgrade to Pro'}</a></div>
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
  $('#pwForm').onsubmit = async e => {
    e.preventDefault(); $('#pwErr').textContent = '';
    try { await api('/api/password/change', { method: 'POST', json: Object.fromEntries(new FormData(e.target)) }); e.target.reset(); toast('Password updated. Other devices were logged out.'); }
    catch (err) { $('#pwErr').textContent = err.message; }
  };
  $('#sendVerify')?.addEventListener('click', async e => { e.target.disabled = true; try { await api('/api/verify/send', { method: 'POST' }); toast('Sent. Check your inbox.'); } catch (err) { toast(err.message); e.target.disabled = false; } });
  $('#logout2').onclick = async () => { await api('/api/logout', { method: 'POST' }); state.me = null; OO.go('/'); renderNav(); };
}

/* ------------------------------------------------------------------ admin dashboard */
const fmtINR = paise => '₹' + Math.round(paise / 100).toLocaleString('en-US');
const usd = n => (n < 0 ? '−$' : '$') + Math.abs(n).toFixed(2);  // dollars, for what the AI costs
const fmtUSD = cents => '$' + Math.round(cents / 100).toLocaleString('en-US');
const fmtN = n => (n || 0).toLocaleString('en-US');
const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 + '%' : '–';

async function renderAdmin(days = 30) {
  if (!state.me?.admin) { OO.go('/my-jobs'); return; }
  view.innerHTML = skeleton();
  let d, q;
  try { [d, q] = await Promise.all([api('/api/admin/stats?days=' + days), api('/api/admin/orders')]); } catch (e) { return authFail(e); }
  const P = d.period, T = d.today, F = d.first_uploaders;
  // people at each step, in the order the product runs (guest upload first, account later): server.py _funnel
  const funnel = d.funnel.steps.map(x => [x.label, x.n]);
  const CH_COLS = [['Visited', 'visited'], ['Resume', 'uploaded'], ['Account', 'signed_up'], ['AI resume', 'ai'], ['Paid', 'paid']];
  const table = (rows, cols) => rows.length
    ? `<table class="tbl"><thead><tr>${cols.map(c => `<th${c[2] ? ' class="num"' : ''}>${c[0]}</th>`).join('')}</tr></thead>
       <tbody>${rows.map(r => `<tr>${cols.map(c => `<td${c[2] ? ' class="num"' : ''}>${c[1](r)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    : '<p class="hint">No data yet.</p>';
  const when = ts => new Date(ts * 1000).toLocaleString('en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  view.innerHTML = `<div class="app wrap page-in">
    <div class="app-head"><div><h1>Dashboard</h1><div class="sub">${fmtN(d.totals.users)} users, ${fmtN(d.totals.pro)} on Pro, ${fmtUSD(d.totals.revenue)} lifetime revenue${d.totals.revenue_inr ? ` (plus ${fmtINR(d.totals.revenue_inr)} before the US switch)` : ''}${d.totals.waitlist ? ` · ${fmtN(d.totals.waitlist)} waiting for passes` : ''}</div></div>
      <div class="right"><div class="tabs" id="range">${[7, 30, 90].map(n => `<button data-d="${n}" class="${n === days ? 'on' : ''}">${n} days</button>`).join('')}</div></div></div>

    <section class="panel queue"><h3>Needs you <i class="n">${q.orders.length}</i></h3>
      ${q.orders.length ? q.orders.map(o => `<div class="qrow">
        <div style="min-width:0"><b>${esc(o.email)}</b> · ${esc(o.plan_name)} · ${fmtINR(o.amount)} <span class="hint">${when(o.created)}</span>
          <div class="hint">${o.status === 'claimed' ? `UTR <code>${esc(o.payment_id)}</code>. Find it in your bank app before approving.${o.early ? ' Pro is already on for them; “Not received” takes those days back.' : ''}` : `Paid. Deliver by ${when(o.created + 172800)}.`}</div>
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
          <input class="input" name="resumes" type="number" min="0" max="200" placeholder="AI resumes (blank: one a day, 50 at most)" aria-label="AI resumes">
          <input class="input" name="note" maxlength="300" placeholder="Why, e.g. CU batch free month">
          <button class="btn primary" type="submit">Grant Pro</button>
        </form></details>
    </section>
    <section class="panel coupons" id="coupons"></section>

    <div class="tiles">
      ${[['Visitors', fmtN(P.visitors), `${fmtN(T.visitors)} today`],
         ['Signups', fmtN(P.signups), `${pct(P.signups, P.visitors)} of visitors`],
         ['First 50 uploaders who paid', `${F.paid} / ${F.of}`, F.of < F.target ? `${F.target - F.of} more uploads to a full read` : F.paid ? `${pct(F.paid, F.of)} paid` : '0 of 50: change the offer'],
         ['Revenue', fmtUSD(P.revenue), `${fmtN(P.buyers)} paying, ${fmtUSD(T.revenue)} today`]]
        .map(([l, v, s]) => `<div class="tile"><span>${l}</span><b>${v}</b><small>${s}</small></div>`).join('')}
    </div>

    <div class="charts">
      <figure class="chart-card"><figcaption>Daily visitors</figcaption><div class="chart" data-k="visitors"></div></figure>
      <figure class="chart-card"><figcaption>Daily signups</figcaption><div class="chart" data-k="signups"></div></figure>
      <figure class="chart-card"><figcaption>Daily revenue</figcaption><div class="chart" data-k="revenue" data-money="1"></div></figure>
    </div>

    <div class="admin-grid">
      <section class="panel"><h3>Conversion funnel, last ${days} days</h3>
        <div class="funnel">${funnel.map(([l, v], i) => `<div class="frow"><span>${l}</span>
          <div class="ftrack"><div class="ffill" style="width:${funnel[0][1] ? Math.max(2, v / funnel[0][1] * 100) : 0}%"></div></div>
          <b>${fmtN(v)}</b><small>${i ? pct(v, funnel[i - 1][1]) : ''}</small></div>`).join('')}</div>
        <p class="hint" style="margin:12px 0 0">People, not clicks: a guest who uploads and later signs up counts once. The % on each step is conversion from the step above; the biggest drop is where to focus.</p></section>
      <section class="panel"><h3>What each channel brought</h3>
        ${table(d.funnel.channels, [['First came from', r => esc(r.name)], ...CH_COLS.map(([l, k]) => [l, r => `${fmtN(r[k])}${k !== 'visited' && r.visited ? `<small class="hint"> ${pct(r[k], r.visited)}</small>` : ''}`, 1])])}
        <p class="hint" style="margin:6px 0 0">Each person is credited to where their first visit came from: its <code>utm_source</code>, else the referring site. Tag every link you post (<code>?utm_source=reddit_f1visa</code>) or it lands in direct.</p>
        <h3 style="margin-top:18px">SEO pages, ${fmtN(d.seo_views)} views</h3>
        ${table(d.seo_pages || [], [['Page', r => `<a href="${esc(r.name)}" target="_blank" rel="noopener">${esc(r.name)}</a>`], ['Views', r => fmtN(r.n), 1]])}
        <p class="hint" style="margin:6px 0 0">People only, crawlers left out. Clicks through to the app show up above as <code>seo</code>.</p></section>
      <section class="panel"><h3>Profit and AI spend</h3>
        ${table([[`Sales, last ${days} days`, usd(d.ai.kept + d.ai.fees + d.ai.spent)], ['Dodo’s fees, about', usd(-d.ai.fees)], ['AI', usd(-d.ai.spent)],
          ['Left after both', `<b>${usd(d.ai.kept)}</b>`]], [['', r => r[0]], ['', r => r[1], 1]])}
        <h3 style="margin-top:18px">AI spend</h3>
        ${table([['Today', `${usd(d.ai.today)} of ${usd(d.ai.daily_budget)}`], ['This month', `${usd(d.ai.month)} of ${usd(d.ai.monthly_budget)}`],
          [`AI resumes, last ${days} days`, fmtN(d.ai.resumes)], ['Average cost of one', d.ai.resumes ? usd(d.ai.per_resume) : '–'], ['Dearest one', d.ai.resumes ? usd(d.ai.dearest) : '–']],
          [['', r => r[0]], ['', r => r[1], 1]])}
        <p class="hint" style="margin:6px 0 0">At either budget the AI pauses for everyone and you get an email, as you do at 80%. Change them with <code>AI_DAILY_BUDGET_USD</code> and <code>AI_MONTHLY_BUDGET_USD</code>.</p>
        ${d.ai.top.length ? `<h3 style="margin-top:18px">Who used the most</h3>${table(d.ai.top, [['Account', r => esc(r.email)], ['Cost', r => usd(r.usd), 1]])}` : ''}</section>
      <section class="panel"><h3>Where visitors come from</h3>
        ${table(d.referrers, [['Referrer', r => esc(r.name)], ['Visitors', r => fmtN(r.visitors), 1]])}
</section>
      <section class="panel"><h3>Recent payments</h3>
        <p class="hint" style="margin:0 0 6px">A pass is refundable within 7 days of paying, with 5 or fewer AI resumes since. Refund it in Dodo.</p>
        ${table(d.payments, [['When', r => when(r.created)], ['Customer', r => esc(r.email)], ['Plan', r => esc(r.plan)], ['AI resumes since', r => r.ai_since == null ? '–' : fmtN(r.ai_since), 1],
          ['Status', r => `<span class="st ${r.status === 'paid' ? 'ok' : ''}">${r.status === 'paid' ? '● Paid' : '○ ' + esc(r.status)}</span>`], ['Amount', r => (r.currency === 'USD' ? fmtUSD : fmtINR)(r.amount), 1]])}</section>
      <section class="panel"><h3>Newest users</h3>
        ${table(d.recent_users, [['Email', r => esc(r.email)], ['Joined', r => when(r.created)], ['Plan', r => r.pro_until * 1000 > Date.now() ? 'Pro' : 'Free']])}
        <h3 style="margin-top:18px">Most searched companies</h3>
        ${table(d.company_searches || [], [['Search', r => esc(r.name)], ['Times', r => fmtN(r.n), 1]])}
        <p class="hint" style="margin:6px 0 0">Ones we don’t track yet are worth adding to <code>config.json</code>.</p>
        <h3 style="margin-top:18px">Top pages</h3>
        ${table(d.pages, [['Page', r => esc(r.name)], ['Visitors', r => fmtN(r.visitors), 1]])}</section>
    </div>
    <p class="hint" style="margin-top:20px">Card payments, refunds, payouts and sales tax live in your Dodo Payments dashboard. Heatmaps and session recordings are in Microsoft Clarity once <code>CLARITY_ID</code> is set.</p>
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
    const ask = { approve: { title: 'Approve this payment?', text: 'It switches on Pro.', ok: 'Approve' },
                  reject: { title: 'Mark as not received?', text: 'They get an email asking for a screenshot.', ok: 'Not received', danger: true },
                  delivered: { title: 'Mark as delivered?', ok: 'Mark delivered' } }[b.dataset.q];
    if (!await OO.ask(ask)) return;
    b.disabled = true;
    try { await api(`/api/admin/orders/${encodeURIComponent(b.dataset.o)}/${b.dataset.q}`, { method: 'POST' }); toast('Done'); renderAdmin(days); }
    catch (err) { toast(err.message); b.disabled = false; }
  };
  $('#grantForm').onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    try { await api('/api/admin/grant', { method: 'POST', json: { ...f, days: +f.days, resumes: f.resumes === '' ? null : +f.resumes } }); toast(`Gave ${f.email} ${f.days} days of Pro`); e.target.reset(); }
    catch (err) { toast(err.message); }
  };
  $$('.chart').forEach(el => barChart(el, d.series, el.dataset.k, el.dataset.money ? fmtUSD : fmtN));
  drawCoupons();
  // Keep "Needs you" current without a reload: a new UPI claim or Resume Fix order shows up within 20 seconds.
  clearInterval(adminWatch);
  const seen = q.orders.map(o => o.order_id + o.status).join();
  adminWatch = setInterval(async () => {
    if (location.pathname !== '/admin') return clearInterval(adminWatch);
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
    ${coupons.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Code</th><th class="num">Off</th><th class="num">Used</th><th>Plans</th><th>Expires</th><th></th></tr></thead><tbody>
      ${coupons.map(c => `<tr class="${live(c) ? '' : 'dead'}"><td><b>${esc(c.code)}</b>${c.note ? `<div class="hint">${esc(c.note)}</div>` : ''}</td><td class="num">${c.pct}%</td>
        <td class="num">${c.used}${c.max_uses ? ' / ' + c.max_uses : ''}</td><td>${esc(c.plans || 'all')}</td>
        <td>${c.expires ? new Date(c.expires * 1000).toLocaleDateString('en-US', { day: 'numeric', month: 'short' }) : 'never'}</td>
        <td>${live(c) ? `<button class="btn sm ghost" data-link="${esc(link(c.code))}">Copy link</button><button class="btn sm ghost" data-end="${esc(c.code)}">End</button>` : 'ended'}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="hint">No codes yet. A code in a WhatsApp link (e.g. <code>?code=CU50</code>) shows the discounted price as soon as someone opens it.</p>'}
    <form class="coupon-form" id="couponForm">
      <label class="field"><span>Code</span><input class="input" name="code" required pattern="[A-Za-z0-9-]{3,24}" placeholder="CU50"></label>
      <label class="field"><span>Percent off</span><input class="input" name="pct" type="number" min="1" max="100" value="50" required></label>
      <label class="field"><span>Most uses (0 for no limit)</span><input class="input" name="max_uses" type="number" min="0" value="50"></label>
      <label class="field"><span>Days it works (0 for always)</span><input class="input" name="days" type="number" min="0" step="1" value="7"></label>
      <label class="field"><span>Plans</span><select class="input" name="plans"><option value="">All plans</option>${plans.map(p => `<option>${esc(p)}</option>`).join('')}</select></label>
      <label class="field"><span>Note to yourself</span><input class="input" name="note" maxlength="200" placeholder="CU WhatsApp launch"></label>
      <button class="btn primary" type="submit">Create code</button>
    </form>
    <p class="hint" style="margin:12px 0 0">A code for 100% off unlocks a pass without payment, so limit its uses.</p>`;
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
    if (x && await OO.ask({ title: `End ${x.dataset.end} now?`, ok: 'End it', danger: true })) { await api('/api/admin/coupons/' + encodeURIComponent(x.dataset.end), { method: 'DELETE' }); drawCoupons(); }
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
    tip.innerHTML = `<b>${fmt(s[key] || 0)}</b><span>${new Date(s.date).toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' })}</span>`;
    const box = el.getBoundingClientRect();
    tip.style.left = Math.min(box.width - 120, Math.max(0, e.clientX - box.left + 12)) + 'px';
    tip.style.top = Math.max(0, e.clientY - box.top - 46) + 'px';
  });
  svg.addEventListener('pointerleave', () => { tip.hidden = true; $$('.hits rect', el).forEach(x => x.classList.remove('on')); });
}

/* ------------------------------------------------------------------ router */
const PRIVATE = { '/tracker': renderTracker, '/builder': renderBuilder, '/billing': renderBilling, '/settings': renderSettings,
                  '/admin': () => renderAdmin(), '/fix': renderFix, '/resumes': renderResumes, '/resume': renderResume };
const PUBLIC = { '/drives': renderDrives, '/reset': renderReset, '/verify': renderVerify, '/companies': renderCompanies,
                 '/login': q => renderLogin(q, 'login'), '/signup': q => renderLogin(q, 'signup'),
                 '/start': renderStart, '/my-jobs': renderJobs };
// Each screen names itself in the tab, the history list and bookmarks.
const TITLES = { '/my-jobs': 'My jobs', '/start': 'Upload your resume', '/companies': 'Companies', '/drives': 'Campus drives',
                 '/tracker': 'Tracker', '/builder': 'Resume builder', '/billing': 'Billing', '/settings': 'Settings',
                 '/admin': 'Dashboard', '/fix': 'Resume Fix', '/resumes': 'AI resumes', '/resume': 'AI resume',
                 '/login': 'Log in', '/signup': 'Create an account', '/reset': 'Choose a new password', '/verify': 'Confirm your email' };
const HOME_TITLE = document.title;
// A page change: the bar along the top runs until the new page has drawn, and the stars rush past once.
const routeBar = $('#routeBar');
let lastBase = null, barT = 0;
function barStart() {
  clearTimeout(barT);
  routeBar.classList.remove('done'); void routeBar.offsetWidth; routeBar.classList.add('go');
}
function barDone() { routeBar.classList.replace('go', 'done'); barT = setTimeout(() => routeBar.classList.remove('done'), 600); }

// The page being left steps back (ui.css #view.leaving) and stays out of sight until the next page puts something in
// the view, so a page that loads before it draws never shows the old one again. Not between the landing page's parts.
const screenOf = b => (b && (PUBLIC[b] || PRIVATE[b]) ? b : '/');
let leaveT = 0;
const viewWatch = new MutationObserver(() => { clearTimeout(leaveT); view.classList.remove('leaving'); });
viewWatch.observe(view, { childList: true });
function leave() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !view.firstElementChild) return Promise.resolve();
  view.classList.add('leaving');
  clearTimeout(leaveT); leaveT = setTimeout(() => view.classList.remove('leaving'), 1500);  // never stuck out of sight
  return new Promise(ok => setTimeout(ok, 150));
}

async function route() {
  const h = OO.here();
  const [path] = h.split('?');
  const base = path.split('#').slice(0, 2).join('#');
  const changed = lastBase !== null && base !== lastBase;
  const away = changed && screenOf(base) !== screenOf(lastBase);
  lastBase = base;
  if (changed) barStart();
  if (away) await leave();
  try { await routeTo(h); } finally { if (changed) barDone(); }
}

async function routeTo(h) {
  const [path, qs = ''] = h.split('?');
  const base = path.split('#').slice(0, 2).join('#');
  document.title = TITLES[base] ? `${TITLES[base]} · Offerava` : HOME_TITLE;
  renderNav();
  trackView();
  view.onkeydown = view.onchange = view.onfocusout = view.onclick = null;  // page-level handlers belong to the page being left
  pageKeys = null;
  document.body.classList.remove('endless');
  $('#detail')?.classList.remove('open');
  if (base === '/matches') { OO.go('/my-jobs', true); return; }  // the old results page
  if (PUBLIC[base] || PRIVATE[base]) { stopLandingFX(); stopLandingFX = () => {}; }
  if (PUBLIC[base]) { scrollTo(0, 0); return PUBLIC[base](new URLSearchParams(qs)); }
  if (PRIVATE[base]) {
    if (!state.me) { OO.go('/'); openAuth('login', false, { next: h }); return; }
    scrollTo(0, 0); return PRIVATE[base](new URLSearchParams(qs));
  }
  if (path !== '/' && !path.startsWith('/#') && !OO.APP.includes(path)) return renderNotFound();
  if (!$('.lx')) await renderLanding();
  const anchor = path.startsWith('/#') ? path.slice(2) : '';
  const smooth = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  const el = anchor && $('#' + CSS.escape(anchor));
  if (el) el.scrollIntoView({ behavior: smooth });
  else if (path === '/') scrollTo({ top: 0, behavior: smooth });
}
addEventListener('oo:route', route);

// An address that isn't a page (the server answers it with a 404): say so, and offer the ways in.
function renderNotFound() {
  stopLandingFX(); stopLandingFX = () => {};
  document.title = 'Page not found · Offerava';
  scrollTo(0, 0);
  const me = state.me;
  view.innerHTML = `<div class="app wrap page-in nf">
    <div class="app-head"><div><h1>This page isn’t here</h1>
      <div class="sub">The address may be old or mistyped. Here’s where to pick up.</div></div></div>
    <div class="ob-actions"><a class="btn primary" href="${me ? '/my-jobs' : '/start'}">${me ? 'Go to my jobs' : 'Score my resume'}</a>
      <a class="btn" href="/companies">Browse companies</a><a class="linkish" href="/">Home page</a></div></div>`;
}

(async () => {
  // A visitor who isn't signed in sees the landing page straight away; the account check runs alongside it.
  const early = location.pathname === '/' && !store.get('oo.in', false);
  const ready = Promise.all([loadMe(), loadConfig()]);
  if (early) route();
  await ready;
  if ((state.me?.orders || []).some(o => o.status === 'claimed')) watchPayments();
  inviteArrived();
  if (state.me && location.pathname === '/' && !location.hash) OO.go('/my-jobs', true);
  else if (!early) route();
})();
})();
