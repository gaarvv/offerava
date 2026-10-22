/* HireOrbit frontend: hash router + views. No build step. */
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
  try { state.me = await api('/api/me'); } catch { state.me = null; }
  renderNav();
}

/* ------------------------------------------------------------------ toast */
let toastT;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3200);
}

/* ------------------------------------------------------------------ nav */
function renderNav() {
  const me = state.me, route = location.hash || '#/';
  const links = me
    ? [['#/matches', 'Matches'], ['#/builder', 'Resume builder'], ['#/billing', 'Billing'], ['#/settings', 'Settings'], ...(me.admin ? [['#/admin', 'Dashboard']] : [])]
    : [['#/', 'Home'], ['#/#how', 'How it works'], ['#/#pricing', 'Pricing'], ['#/#faq', 'FAQ']];
  $('#navLinks').innerHTML = links.map(([h, t]) => `<a href="${h}" class="${route === h ? 'on' : ''}">${t}</a>`).join('');
  $('#navCta').innerHTML = me
    ? `${me.pro ? '<span class="pro-pill">PRO</span>' : '<a class="btn sm primary" href="#/billing">Upgrade</a>'}
       <button class="btn sm ghost" id="logout">Log out</button>`
    : `<button class="btn sm ghost" data-auth="login">Log in</button><button class="btn sm primary" data-auth="signup">Get started</button>`;
  $('#logout')?.addEventListener('click', async () => { await api('/api/logout', { method: 'POST' }); state.me = null; location.hash = '#/'; renderNav(); });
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
function openModal(html) {
  const m = $('#modal'); $('#modalCard').innerHTML = `<button class="icon-btn x" data-close aria-label="Close">✕</button>` + html;
  m.hidden = false; document.body.style.overflow = 'hidden';
  setTimeout(() => $('#modalCard input')?.focus(), 50);
}
function closeModal() { $('#modal').hidden = true; document.body.style.overflow = ''; }
$('#modal').addEventListener('click', e => { if (e.target.closest('[data-close]')) closeModal(); });
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

function openAuth(kind, swap) {
  const signup = kind === 'signup';
  openModal(`
    <h2>${signup ? 'Create your account' : 'Welcome back'}</h2>
    <p class="m">${signup ? 'Free forever plan. No card needed.' : 'Log in to see your matches.'}</p>
    <form id="authForm">
      ${signup ? '<input class="input" name="name" placeholder="Your name" autocomplete="name">' : ''}
      <input class="input" name="email" type="email" placeholder="Email" required autocomplete="email">
      <input class="input" name="password" type="password" placeholder="Password${signup ? ' (8+ characters)' : ''}" required minlength="${signup ? 8 : 1}" autocomplete="${signup ? 'new-password' : 'current-password'}">
      <div class="err" id="authErr"></div>
      <button class="btn primary lg" type="submit">${signup ? 'Create account' : 'Log in'}</button>
    </form>
    <div class="alt">${signup ? 'Already have an account? <a data-swap="login">Log in</a>' : 'New here? <a data-swap="signup">Create an account</a>'}</div>`);
  if (swap) { const c = $('#modalCard'); c.classList.remove('swap'); void c.offsetWidth; c.classList.add('swap'); }
  $('[data-swap]').onclick = e => openAuth(e.target.dataset.swap, true);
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

/* ------------------------------------------------------------------ landing */
const FEATURES = [
  ['🛰️', 'Fresh every few hours', 'We pull new openings from the career pages of top tech companies and remote boards, so you see roles days before they go stale.'],
  ['🎯', 'Ranked by real fit', 'Every job is scored 0–100 on your actual skills, the seniority it asks for, and how recently it was posted.'],
  ['🧩', 'See the skill gap', 'Each match shows what you already have and what the role wants that your resume is missing.'],
  ['📄', 'ATS-ready resume builder', 'Live preview, clean templates and an instant checklist that flags weak bullets before a recruiter does.'],
  ['⚡', 'Instant matching', 'Your matches are computed in milliseconds against the whole index. No waiting, no spreadsheets.'],
  ['🔒', 'Private by default', 'Your resume is only used to rank jobs for you. It is never shared or sold.'],
];
const FAQ = [
  ['Where do the jobs come from?', 'From public career pages of companies (Greenhouse, Lever and Ashby job boards) and public remote job boards. Every listing links to the original posting, where you apply directly.'],
  ['How is the match score calculated?', 'We extract your skills from your resume and compare them with each job’s description, weighted by how specific each skill is. Senior roles or ones asking for far more experience than you have are pushed down; entry-level and recent postings are pushed up.'],
  ['What do I get for free?', 'Unlimited resume uploads, your top 5 matches at any time, the skill-gap report and the Classic resume template with PDF export.'],
  ['Can I cancel?', 'Plans are one-time payments for a fixed period: nothing auto-renews, so there is nothing to cancel.'],
  ['Which payment methods work?', 'UPI, cards, net banking and wallets via Razorpay.'],
];

async function renderLanding() {
  Scene.setMode('landing');
  if (!state.plans) state.plans = await api('/api/plans').catch(() => ({ plans: [], free_limit: 5, mode: 'disabled' }));
  const P = Object.fromEntries(state.plans.plans.map(p => [p.id, p]));
  const hasPlans = !!P.pro_month;
  view.innerHTML = `
  <section class="hero"><div class="wrap hero-grid">
    <div>
      <span class="kicker"><span class="live-dot"></span><span id="liveCount">Live job index</span><b>NEW</b></span>
      <h1><span class="line"><span>Your resume,</span></span><span class="line"><span>in orbit around</span></span><span class="line"><span class="grad-text">jobs that fit.</span></span></h1>
      <p class="lead">Upload your resume once. HireOrbit scans fresh openings from top company career pages, scores every one against your skills, and shows you exactly what to apply for and what to learn next.</p>
      <div class="ctas">
        <button class="btn primary lg" data-auth="signup">Upload resume, it’s free →</button>
        <a class="btn lg" href="#/#pricing">See pricing</a>
      </div>
      <div class="proof">
        <div><b id="pJobs">—</b><span>Jobs indexed</span></div>
        <div><b id="pCos">—</b><span>Companies</span></div>
        <div><b>&lt;1s</b><span>To match</span></div>
      </div>
    </div>
    <div class="stack" id="heroStack" aria-hidden="true">${Scene.ok ? '' : heroStackHTML()}</div>
  </div></section>

  <section class="block" id="how"><div class="wrap">
    <div class="eyebrow reveal">How it works</div>
    <h2 class="reveal" style="--d:.05s">Three steps. <span class="grad-text">Zero job-board doom-scrolling.</span></h2>
    <p class="section-lead reveal" style="--d:.1s">You bring the resume. We do the searching, reading and ranking.</p>
    <div class="steps">
      ${[['Upload or build', 'Drop in a PDF or DOCX, or build a polished resume right here. We pick out your skills automatically.'],
         ['We scan & score', 'Thousands of fresh openings, each scored 0–100 on skills, seniority and recency.'],
         ['Apply with focus', 'Open your best matches, see the gaps, fix your resume, repeat. New jobs are flagged every visit.']]
        .map(([t, d], i) => `<div class="step reveal" data-spot style="--d:${i * .12}s"><div class="num">0${i + 1}</div><h3>${t}</h3><p>${d}</p></div>`).join('')}
    </div>
  </div></section>

  <section class="block"><div class="wrap">
    <div class="eyebrow reveal">Live from the index</div>
    <h2 class="reveal">Entry-level roles, <span class="grad-text">posted this week.</span></h2>
    <div class="carousel-stage reveal"><div class="carousel" id="carousel"></div></div>
  </div></section>

  <section class="block"><div class="wrap">
    <div class="eyebrow reveal">Features</div>
    <h2 class="reveal">Built for people who’d rather <span class="grad-text">be interviewing.</span></h2>
    <p class="section-lead reveal">Everything you need between “I need a job” and “I got the offer”.</p>
    <div class="features">${FEATURES.map(([i, t, d], k) => `<div class="feature reveal" data-spot style="--d:${(k % 3) * .1}s"><div class="ico">${i}</div><h3>${t}</h3><p>${d}</p></div>`).join('')}</div>
  </div></section>

  <section class="block" id="pricing"><div class="wrap">
    <div class="eyebrow reveal">Pricing</div>
    <h2 class="reveal">Less than one coffee <span class="grad-text">a week.</span></h2>
    <p class="section-lead reveal">Start free. Upgrade when you want every match and every template. One-time payments, nothing auto-renews.</p>
    <div class="pricing">
      ${planCard({ name: 'Free', amount: 0 }, null, [`Top ${state.plans.free_limit} matches`, 'Skill-gap report', 'Classic resume template', 'PDF export'], ['All matches', 'Pro templates'])}
      ${hasPlans ? planCard(P.pro_month, 'month', ['Every match, unlocked', 'Skill-gap report', 'All 3 resume templates', 'NEW-job flags every visit']) : ''}
      ${hasPlans ? planCard(P.pro_quarter, '3 months', ['Everything in Monthly', 'Best for an active search', `${inr(Math.round(P.pro_quarter.amount / 300) * 100)}/month`], [], 'Most popular') : ''}
      ${hasPlans ? planCard(P.pro_year, 'year', ['Everything in Pro', 'Stay ready all year', `${inr(Math.round(P.pro_year.amount / 1200) * 100)}/month`]) : ''}
    </div>
  </div></section>

  <section class="block" id="faq"><div class="wrap">
    <div class="eyebrow reveal" style="text-align:center">FAQ</div>
    <h2 class="reveal" style="text-align:center">Questions, answered.</h2>
    <div class="faq reveal">${FAQ.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}</div>
    <div class="cta-band reveal" data-spot>
      <h2>Your next offer is <span class="grad-text">already posted.</span></h2>
      <p class="section-lead" style="margin:0 auto 24px">Find it in under a minute.</p>
      <button class="btn primary lg" data-auth="signup">Get my matches →</button>
    </div>
  </div></section>
  ${footerHTML()}`;

  $$('[data-plan]').forEach(b => b.onclick = () => state.me ? checkout(b.dataset.plan) : openAuth('signup'));
  reveals(); tiltify();

  const [stats, sample] = await Promise.all([api('/api/stats').catch(() => null), api('/api/sample').catch(() => ({ jobs: [] }))]);
  if (stats) {
    countUp($('#pJobs'), stats.jobs); countUp($('#pCos'), stats.companies);
    $('#liveCount').textContent = `${stats.jobs.toLocaleString('en-IN')} live jobs indexed`;
  }
  const jobs = sample.jobs.length ? sample.jobs : [];
  if (jobs.length) {
    Scene.setCards(jobs.map((j, i) => ({ ...j, score: 96 - i * 3 })));
    const n = jobs.length, R = Math.round(150 / Math.tan(Math.PI / n));
    $('#carousel').innerHTML = jobs.map((j, i) => `<div class="cell" style="transform:rotateY(${i * 360 / n}deg) translateZ(${R}px)">
      <span class="badge">NEW</span><div class="t">${esc(j.title)}</div><div class="c">${esc(j.company)}</div><div class="loc">📍 ${esc(j.location)}</div>
      <div class="chips">${j.skills.map(s => `<span class="chip">${esc(s)}</span>`).join('')}</div></div>`).join('');
  } else $('#carousel').closest('section').remove();
}

function planCard(p, per, yes, no = [], tag) {
  const free = !p.amount;
  return `<div class="plan reveal ${tag ? 'hot' : ''}" data-spot>
    ${tag ? `<span class="tag">${tag}</span>` : ''}
    <h3>${esc(free ? 'Free' : p.name)}</h3>
    <div class="price">${free ? '₹0' : inr(p.amount)}<small>${free ? 'forever' : '/ ' + per}</small></div>
    <div class="per">${!free && per !== 'month' ? `Save ${Math.round((1 - p.amount / (p.days / 30 * (state.plans.plans[0]?.amount || p.amount))) * 100)}% vs monthly` : ''}</div>
    <ul>${yes.map(x => `<li>${esc(x)}</li>`).join('')}${no.map(x => `<li class="no">${esc(x)}</li>`).join('')}</ul>
    ${free ? `<button class="btn" data-auth="signup">Start free</button>` : `<button class="btn ${tag ? 'primary' : ''}" data-plan="${p.id}">Get ${esc(per === 'month' ? 'Monthly' : per === 'year' ? 'Yearly' : '3 months')}</button>`}
  </div>`;
}

function heroStackHTML() {
  const c = [['Full Stack Engineer · SDE-1', 'Fintech · Bengaluru', 94, ['React', 'Node.js', 'MongoDB']],
             ['Backend Developer', 'SaaS · Remote', 86, ['TypeScript', 'Express.js']],
             ['GenAI Engineer', 'AI startup · Pune', 79, ['Python', 'LLM', 'RAG']]];
  return `<div class="float">${c.map(([t, co, s, sk], i) => `<div class="mcard m${i + 1}"><div class="row"><div class="mini-ring" style="--s:${s}"><span>${s}</span></div>
    <div><div class="t">${t}</div><div class="c">${co}</div></div></div><div class="chips">${sk.map(x => `<span class="chip">${x}</span>`).join('')}</div></div>`).join('')}</div>`;
}

function footerHTML() {
  return `<footer><div class="wrap"><div><a class="brand" href="#/" style="margin-bottom:8px"><span class="orb"></span>HireOrbit</a>
    <div>© ${new Date().getFullYear()} HireOrbit. Jobs link to their original postings.</div></div>
    <div><a href="/legal#terms">Terms</a><a href="/legal#privacy">Privacy</a><a href="/legal#refunds">Refunds</a><a href="/legal#contact">Contact</a></div></div></footer>`;
}

/* ------------------------------------------------------------------ matches */
const tierColor = s => s >= 70 ? 'var(--hi)' : s >= 50 ? 'var(--mid)' : 'var(--lo)';
const ago = d => { if (!d) return ''; const n = Math.round((Date.now() - new Date(d)) / 864e5); return n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${n}d ago`; };
const saved = new Set(store.get('ho.saved', [])), applied = new Set(store.get('ho.applied', []));
const hue = s => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const initials = s => (String(s).replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('') || '?').toUpperCase();
const logoHTML = (co, lg) => `<span class="logo ${lg ? 'lg' : ''}" style="--h:${hue(co)}" aria-hidden="true">${esc(initials(co))}</span>`;

async function renderMatches() {
  Scene.setMode('app');
  view.innerHTML = `<div class="app wrap page-in"><div class="spinner"></div></div>`;
  let d;
  try { d = state.matches = await api('/api/matches'); } catch (e) { return authFail(e); }
  const me = state.me;
  if (d.need_resume) return renderUpload();

  const fresh = d.jobs.filter(j => j.new).length;
  view.innerHTML = `<div class="app wrap page-in">
    <div class="app-head">
      <div><h1>Hi${me.name ? ', ' + esc(me.name.split(' ')[0]) : ''}. <span class="grad-text">${d.total} jobs fit you.</span></h1>
      <div class="sub">Ranked against ${me.resume?.skills.length || 0} skills from <b>${esc(me.resume?.filename || 'your resume')}</b>, matched in ${d.ms} ms</div></div>
      <div class="right"><label class="btn sm" style="cursor:pointer">Replace resume<input type="file" accept=".pdf,.docx,.txt" hidden id="reup"></label>
      <a class="btn sm" href="#/builder">Edit in builder</a></div>
    </div>
    <div class="kpis">
      ${[[d.total, 'matches'], [d.strong, 'strong fits (70+)'], [fresh, 'new since last visit'], [d.pool_size, 'jobs in the index']]
        .map(([v, l]) => `<div class="kpi"><b data-n="${v}">0</b><span>${l}</span></div>`).join('')}
    </div>
    ${d.gaps.length ? `<div class="gaps-row">Skills your matches ask for that aren’t on your resume:
      <div class="gap">${d.gaps.slice(0, 10).map(([s, n]) => `<button data-s="${esc(s)}" title="Show jobs asking for ${esc(s)}">${esc(s)}<i>${n}</i></button>`).join('')}</div></div>` : ''}
    <div class="jobs-layout">
      <section class="jobs-list" aria-label="Job matches">
        <div class="jl-bar">
          <input type="search" class="input" id="q" placeholder="Search title, company, city, skill" aria-label="Search">
          <div class="tabs" id="tabs" role="tablist">${[['all', 'All'], ['new', 'New'], ['saved', 'Saved'], ['applied', 'Applied']]
            .map(([v, t], i) => `<button data-v="${v}" class="${i ? '' : 'on'}" role="tab">${t}</button>`).join('')}</div>
          <select id="sort" class="input" aria-label="Sort"><option value="score">Best match</option><option value="posted">Newest</option><option value="company">Company A–Z</option></select>
        </div>
        <div class="jl-count" id="count"></div>
        <div id="rows"></div>
      </section>
      <aside class="job-detail" id="detail" aria-live="polite"></aside>
    </div>
  </div>`;
  $$('.kpi b').forEach(b => countUp(b, +b.dataset.n, 900));
  $('#reup').onchange = e => uploadResume(e.target.files[0]);

  let tab = 'all', list = [], sel = null;
  $('#tabs').onclick = e => { const b = e.target.closest('button'); if (!b) return; tab = b.dataset.v; $$('#tabs button').forEach(x => x.classList.toggle('on', x === b)); draw(); };
  ['q', 'sort'].forEach(id => $('#' + id).addEventListener('input', draw));
  $('.gap')?.addEventListener('click', e => { const b = e.target.closest('button'); if (b) { $('#q').value = b.dataset.s; draw(); } });

  function draw() {
    const q = $('#q').value.trim().toLowerCase(), sort = $('#sort').value;
    list = d.jobs.filter(j =>
      (tab === 'all' || (tab === 'new' && j.new) || (tab === 'saved' && saved.has(j.key)) || (tab === 'applied' && applied.has(j.key))) &&
      (!q || [j.title, j.company, j.location, j.source, ...j.matched, ...j.missing].join(' ').toLowerCase().includes(q)))
      .sort(sort === 'posted' ? (a, b) => (b.posted || '').localeCompare(a.posted || '') : sort === 'company' ? (a, b) => a.company.localeCompare(b.company) : (a, b) => b.score - a.score);
    $('#count').textContent = `${list.length} ${list.length === 1 ? 'job' : 'jobs'}${d.locked ? ` · ${d.locked} more with Pro` : ''}`;
    $('#rows').innerHTML = (list.length ? list.map(rowHTML).join('') : '<div class="jd-empty">No jobs match these filters.</div>') + (d.locked && tab === 'all' && !q ? lockedHTML(d) : '');
    $('#rows .unlock .btn')?.addEventListener('click', () => { location.hash = '#/billing'; });
    if (!list.some(j => j.key === sel)) sel = list[0]?.key ?? null;
    select(sel, false);
  }

  function select(key, open = true) {
    sel = key;
    $$('.jrow').forEach(r => { const on = r.dataset.k === key; r.classList.toggle('on', on); r.setAttribute('aria-selected', on); });
    const j = d.jobs.find(x => x.key === key);
    $('#detail').innerHTML = j ? detailHTML(j) : '<div class="jd-empty">Pick a job to see why it matches.</div>';
    if (j) requestAnimationFrame(() => { const v = $('#detail .big-ring .val'); if (v) v.style.strokeDashoffset = v.dataset.off; $$('#detail .fill').forEach(f => f.style.width = f.dataset.w); });
    if (open && innerWidth <= 900 && j) $('#detail').classList.add('open');
  }

  $('#rows').addEventListener('click', e => { const r = e.target.closest('.jrow'); if (r) select(r.dataset.k); });
  $('#detail').addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'close') return $('#detail').classList.remove('open');
    if (act !== 'save' && act !== 'applied') return;
    const set = act === 'save' ? saved : applied;
    set.has(sel) ? set.delete(sel) : set.add(sel);
    store.set(act === 'save' ? 'ho.saved' : 'ho.applied', [...set]);
    select(sel, false);
  });
  // j/k or arrow keys move through the list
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

function rowHTML(j, i) {
  return `<button class="jrow" data-k="${esc(j.key)}" style="--d:${Math.min(i, 12) * .03}s" role="option">
    ${logoHTML(j.company)}
    <span style="min-width:0">
      <span class="jtitle">${esc(j.title)}</span>
      <span class="jsub">${esc(j.company)}${j.location ? ' · ' + esc(j.location) : ''}${j.posted ? ' · ' + ago(j.posted) : ''}</span>
      <span class="jtags">${j.matched.slice(0, 3).map(s => `<span class="chip">${esc(s)}</span>`).join('')}${j.missing.length ? `<span class="chip miss">+${j.missing.length} to learn</span>` : ''}</span>
    </span>
    <span class="jscore"><span class="pill" style="--t:${tierColor(j.score)}">${j.score}%</span>${j.new ? '<span class="newdot">NEW</span>' : ''}${applied.has(j.key) ? '<span class="newdot" style="color:var(--hi)">APPLIED</span>' : ''}</span>
  </button>`;
}

function detailHTML(j) {
  const C = 2 * Math.PI * 44, p = j.parts || {};
  const bars = [['Skills', p.skills, 50], ['Role fit', p.title, 25], ['Experience', p.experience, 15], ['Freshness', p.recency, 5]];
  const why = [
    j.matched.length && `You have ${j.matched.length} of the skills this posting mentions.`,
    ...j.reasons.map(r => ({ 'title match': 'The title matches roles you’re targeting.', 'entry-level title': 'It’s an entry-level role.', 'senior title': 'It’s a senior role, so it ranks lower for you.', '0-1 yrs ok': 'It accepts 0–1 years of experience.', 'title only, no description': 'Scored from the title only; the full description wasn’t available.' }[r] || (r.startsWith('needs') ? `It asks for ${r.slice(6)} of experience.` : r))),
  ].filter(Boolean);
  return `<div class="jd-in">
    <button class="icon-btn sheet-close" data-act="close" aria-label="Close">✕</button>
    <div class="jd-head">${logoHTML(j.company, true)}<div style="min-width:0"><h2>${esc(j.title)}</h2><div class="co">${esc(j.company)}</div></div></div>
    <div class="jd-meta">${j.location ? `<span>${esc(j.location)}</span>` : ''}${j.posted ? `<span>Posted ${ago(j.posted)}</span>` : ''}${j.min_years != null ? `<span>${j.min_years}+ yrs asked</span>` : ''}<span>via ${esc(j.source)}</span></div>
    <div class="jd-actions">
      <a class="btn primary" href="${esc(j.url)}" target="_blank" rel="noopener">Apply on ${esc(j.source === 'LinkedIn' ? 'LinkedIn' : 'company site')} ↗</a>
      <button class="btn ${saved.has(j.key) ? 'on' : ''}" data-act="save">${saved.has(j.key) ? '★ Saved' : '☆ Save'}</button>
      <button class="btn" data-act="applied">${applied.has(j.key) ? '✓ Applied' : 'Mark applied'}</button>
    </div>
    <div class="jd-sec"><h4>Match breakdown</h4><div class="breakdown">
      <div class="big-ring" style="--t:${tierColor(j.score)}"><svg width="104" height="104"><circle class="track" cx="52" cy="52" r="44"/>
        <circle class="val" cx="52" cy="52" r="44" stroke-dasharray="${C}" stroke-dashoffset="${C}" data-off="${C * (1 - j.score / 100)}"/></svg><b>${j.score}</b><small>match</small></div>
      <div class="bars">${bars.map(([l, v = 0, max]) => `<div class="barrow"><span>${l}</span><div class="track"><div class="fill ${v < 0 ? 'neg' : ''}" style="width:0" data-w="${Math.min(100, Math.abs(v) / max * 100)}%"></div></div><b>${l === 'Experience' && v > 0 ? '+' : ''}${v}</b></div>`).join('')}</div>
    </div></div>
    ${why.length ? `<div class="jd-sec"><h4>Why it’s here</h4><ul class="why-list">${why.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
    <div class="jd-sec"><h4>Skills you have · ${j.matched.length}</h4><div class="chips">${j.matched.map(s => `<span class="chip">${esc(s)}</span>`).join('') || '<span class="hint">None detected in the posting.</span>'}</div></div>
    <div class="jd-sec"><h4>Skills to add · ${j.missing.length}</h4><div class="chips">${j.missing.map(s => `<span class="chip miss">${esc(s)}</span>`).join('') || '<span class="hint">Nothing missing. Apply with confidence.</span>'}</div>
      ${j.missing.length ? `<p class="hint" style="margin:12px 0 0">Know any of these? <a href="#/builder" style="color:var(--c)">Add them in the resume builder</a> and your scores update.</p>` : ''}</div>
  </div>`;
}

function lockedHTML(d) {
  const fake = d.locked_scores.slice(0, 4).map((s, i) => rowHTML({ key: 'locked' + i, score: s, title: 'Software Engineer, Platform', company: 'Hidden company ' + i,
    location: 'Bengaluru, India', posted: '', matched: ['React', 'Node.js', 'SQL'], missing: [], new: false }, 0)).join('');
  return `<div class="locked-rows">${fake}<div class="unlock"><h3>${d.locked} more matches</h3>
    <p>Scores up to ${d.locked_scores[0] ?? ''}%. Unlock all of them with Pro.</p><button class="btn primary">Unlock with Pro →</button></div></div>`;
}

/* ------------------------------------------------------------------ upload */
function renderUpload() {
  view.innerHTML = `<div class="app wrap page-in" style="max-width:820px">
    <div class="drop" id="drop" data-spot>
      <div class="paper"><div></div><div></div><div><i></i><i></i><i style="width:80%"></i><i></i><i style="width:65%"></i><i></i><i style="width:70%"></i></div></div>
      <h2>Drop your resume to see your matches</h2>
      <p>PDF, DOCX or TXT, up to 5 MB. We only read the text to find your skills.</p>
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

/* ------------------------------------------------------------------ resume builder */
const TEMPLATES = [['classic', 'Classic', false], ['modern', 'Modern', true], ['minimal', 'Minimal', true]];
const VERBS = /^(built|led|designed|developed|implemented|created|launched|improved|reduced|increased|optimized|automated|engineered|architected|delivered|shipped|migrated|owned|drove|scaled|integrated|refactored|deployed|managed|mentored|analyzed|researched|streamlined|restructured)\b/i;

function blankResume(me) {
  return {
    template: 'classic',
    basics: { name: me?.name || '', role: '', email: me?.email || '', phone: '', location: '', links: '' },
    summary: '',
    experience: [{ company: '', role: '', start: '', end: 'Present', location: '', bullets: '' }],
    projects: [{ name: '', stack: '', link: '', bullets: '' }],
    education: [{ school: '', degree: '', start: '', end: '', score: '' }],
    skills: [{ group: 'Languages', items: '' }, { group: 'Frameworks', items: '' }, { group: 'Tools', items: '' }],
  };
}

async function renderBuilder() {
  Scene.setMode('app');
  view.innerHTML = `<div class="app wrap page-in"><div class="spinner"></div></div>`;
  let R;
  try {
    const blank = blankResume(state.me), saved = (await api('/api/builder')).data || {};
    // Merge with defaults so drafts saved by older versions (or partial API writes) still load.
    R = { ...blank, ...saved, basics: { ...blank.basics, ...(saved.basics || {}) } };
    for (const k of ['experience', 'projects', 'education', 'skills']) if (!Array.isArray(R[k]) || !R[k].length) R[k] = blank[k];
  } catch (e) { return authFail(e); }
  const pro = state.me?.pro;

  view.innerHTML = `<div class="app wrap page-in">
    <div class="app-head"><div><h1>Resume <span class="grad-text">builder</span></h1><div class="sub">Edits save automatically. Your preview updates as you type.</div></div>
      <div class="right"><span class="hint" id="saveState"></span>
        <button class="btn sm" id="pdf">Download PDF</button>
        <button class="btn sm primary" id="useIt">Save & find matches →</button></div></div>
    <div class="builder">
      <div class="form" id="form"></div>
      <div class="preview-col">
        <div class="tpls" id="tpls">${TEMPLATES.map(([id, n, p]) => `<button class="tpl" data-t="${id}">${n}${p && !pro ? '<small>PRO</small>' : ''}</button>`).join('')}</div>
        <div class="preview-stage" id="stage"><div class="sheet-3d" id="sheet3d"><div class="sheet" id="sheet"><div class="sheet-inner" id="sheetInner"></div></div></div></div>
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
      <button class="icon-btn" data-up="${key}:${i}" title="Move up" aria-label="Move up">↑</button>
      <button class="icon-btn" data-del="${key}:${i}" title="Remove" aria-label="Remove">✕</button></div>
      ${fields(it, i)}</div>`).join('') + `<button class="btn sm" data-add="${key}">+ ${addLabel}</button>`);

  function drawForm() {
    const b = R.basics;
    form.innerHTML =
      sec('👤 Basics', `<div class="two">${fld('basics.name', 'Full name', b.name)}${fld('basics.role', 'Headline', b.role, { ph: 'Software Engineer | Full-Stack Developer' })}</div>
        <div class="two">${fld('basics.email', 'Email', b.email)}${fld('basics.phone', 'Phone', b.phone)}</div>
        <div class="two">${fld('basics.location', 'Location', b.location, { ph: 'Bengaluru, India' })}${fld('basics.links', 'Links', b.links, { ph: 'github.com/you · linkedin.com/in/you' })}</div>`) +
      sec('✍️ Summary', fld('summary', '2–3 sentences: who you are, what you build, one proof point', R.summary, { area: true, rows: 3 })) +
      listSec('experience', '💼 Experience', (it, i) => `
        <div class="two">${fld(`experience.${i}.role`, 'Role', it.role)}${fld(`experience.${i}.company`, 'Company', it.company)}</div>
        <div class="two">${fld(`experience.${i}.start`, 'Start', it.start, { ph: 'Jan 2026' })}${fld(`experience.${i}.end`, 'End', it.end, { ph: 'Present' })}</div>
        ${fld(`experience.${i}.bullets`, 'Achievements, one per line. Start with a verb, add a number.', it.bullets, { area: true, rows: 5, ph: 'Built a payments workflow handling 2k orders/day…' })}`, 'Add experience') +
      listSec('projects', '🚀 Projects', (it, i) => `
        <div class="two">${fld(`projects.${i}.name`, 'Project', it.name)}${fld(`projects.${i}.stack`, 'Tech stack', it.stack, { ph: 'React, FastAPI, PostgreSQL' })}</div>
        ${fld(`projects.${i}.link`, 'Link', it.link)}
        ${fld(`projects.${i}.bullets`, 'What it does and what you did, one per line', it.bullets, { area: true, rows: 3 })}`, 'Add project') +
      listSec('education', '🎓 Education', (it, i) => `
        <div class="two">${fld(`education.${i}.school`, 'School', it.school)}${fld(`education.${i}.degree`, 'Degree', it.degree)}</div>
        <div class="two">${fld(`education.${i}.start`, 'Start', it.start)}${fld(`education.${i}.end`, 'End', it.end)}</div>
        ${fld(`education.${i}.score`, 'CGPA / % (optional)', it.score)}`, 'Add education') +
      listSec('skills', '🧠 Skills', (it, i) => `<div class="two">${fld(`skills.${i}.group`, 'Group', it.group)}${fld(`skills.${i}.items`, 'Skills (comma separated)', it.items)}</div>`, 'Add skill group');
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

  $('#tpls').onclick = e => {
    const b = e.target.closest('[data-t]'); if (!b || b.dataset.t === R.template) return;
    R.template = b.dataset.t; const sh = $('#sheet'); sh.classList.remove('turn'); void sh.offsetWidth; sh.classList.add('turn');
    setTimeout(update, 360);
  };

  // scale the A4 page into the preview column
  const fit = () => { const sh = $('#sheet'); if (sh) $('#sheetInner').style.transform = `scale(${sh.clientWidth / 794})`; };
  const ro = new ResizeObserver(() => $('#sheet') ? fit() : ro.disconnect());
  ro.observe($('#sheet'));
  if (fine && !reduce) {
    const st = $('#stage'), s3 = $('#sheet3d');
    st.addEventListener('pointermove', e => { const r = st.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5;
      s3.style.transform = `rotateY(${x * 10}deg) rotateX(${-y * 6}deg)`; });
    st.addEventListener('pointerleave', () => s3.style.transform = 'rotateY(-6deg) rotateX(3deg)');
    s3.style.transform = 'rotateY(-6deg) rotateX(3deg)';
  }

  let saveT;
  function update() {
    $$('#tpls .tpl').forEach(t => t.classList.toggle('on', t.dataset.t === R.template));
    $('#sheetInner').innerHTML = resumeHTML(R);
    fit(); drawATS();
    $('#saveState').textContent = 'Saving…';
    clearTimeout(saveT);
    saveT = setTimeout(async () => {
      try { await api('/api/builder', { method: 'PUT', json: { data: R, use_for_matching: false } }); $('#saveState').textContent = 'Saved ✓'; }
      catch { $('#saveState').textContent = 'Not saved, check your connection'; }
    }, 900);
  }

  function drawATS() {
    const allBul = [...R.experience, ...R.projects].flatMap(x => (x.bullets || '').split('\n').map(s => s.trim()).filter(Boolean));
    const quant = allBul.filter(b => /\d/.test(b)).length, verbs = allBul.filter(b => VERBS.test(b.replace(/^[-•*]\s*/, ''))).length;
    const skills = R.skills.flatMap(s => s.items.split(',').map(x => x.trim()).filter(Boolean));
    const words = $('#sheetInner').innerText.split(/\s+/).filter(Boolean).length;
    const sumW = R.summary.trim().split(/\s+/).filter(Boolean).length;
    const checks = [
      [!!(R.basics.name && R.basics.email && R.basics.phone), 'Name, email and phone at the top'],
      [sumW >= 20 && sumW <= 80, `Summary of 20–80 words (now ${sumW})`],
      [allBul.length >= 6, `At least 6 achievement bullets (now ${allBul.length})`],
      [allBul.length && quant / allBul.length >= .5, `Half your bullets include a number (now ${quant}/${allBul.length})`],
      [allBul.length && verbs / allBul.length >= .6, `Bullets start with action verbs (now ${verbs}/${allBul.length})`],
      [skills.length >= 8, `8+ skills listed (now ${skills.length})`],
      [words >= 250 && words <= 750, `250–750 words, about one page (now ${words})`],
    ];
    const score = Math.round(checks.filter(c => c[0]).length / checks.length * 100);
    const gaps = (state.matches?.gaps || []).slice(0, 6).map(g => g[0]).filter(g => !skills.some(s => s.toLowerCase() === g.toLowerCase()));
    $('#ats').innerHTML = `<h3>ATS readiness</h3>
      <div class="score-line"><b style="font:700 26px 'Space Grotesk'">${score}%</b><div class="meter"><i style="width:${score}%"></i></div></div>
      <ul>${checks.map(([ok, t]) => `<li><b style="color:${ok ? 'var(--hi)' : 'var(--o)'}">${ok ? '✓' : '!'}</b>${esc(t)}</li>`).join('')}</ul>
      ${gaps.length ? `<p class="hint" style="margin:12px 0 0">Employers matching you also ask for: ${gaps.map(g => `<span class="chip miss">${esc(g)}</span>`).join(' ')}. Add them if you genuinely know them.</p>` : ''}`;
  }

  $('#pdf').onclick = () => {
    const isPro = TEMPLATES.find(t => t[0] === R.template)[2];
    if (isPro && !state.me?.pro) { toast('Modern and Minimal templates are part of Pro'); location.hash = '#/billing'; return; }
    const w = open('', '_blank');
    if (!w) return toast('Allow pop-ups to download the PDF');
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(R.basics.name || 'Resume')}</title>
      <link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;700&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
      <link rel="stylesheet" href="${location.origin}/static/app.css">
      <style>@page{size:A4;margin:0}html,body{background:#fff!important;margin:0}body{width:794px}.r{min-height:1123px}</style></head>
      <body>${resumeHTML(R)}<script>document.fonts.ready.then(()=>setTimeout(()=>{print()},300))<\/script></body></html>`);
    w.document.close();
  };
  $('#useIt').onclick = async () => {
    try {
      const r = await api('/api/builder', { method: 'PUT', json: { data: R, use_for_matching: true } });
      toast(`Using your built resume: ${r.skills.length} skills found`);
      await loadMe(); location.hash = '#/matches';
    } catch (e) { toast(e.message); }
  };

  drawForm(); update();
}

function resumeHTML(R) {
  const b = R.basics, lines = s => (s || '').split('\n').map(x => x.trim().replace(/^[-•*]\s*/, '')).filter(Boolean);
  const ul = s => { const l = lines(s); return l.length ? `<ul>${l.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''; };
  const contact = [b.email, b.phone, b.location, ...(b.links || '').split(/[·|,]/)].map(x => (x || '').trim()).filter(Boolean);
  const has = (arr, k) => arr.some(x => x[k]);
  const exp = has(R.experience, 'company') || has(R.experience, 'role') ? `<h2>Experience</h2>${R.experience.filter(x => x.company || x.role).map(x => `<div class="r-item">
    <div class="r-row"><span>${esc(x.role)}${x.company ? ' · ' + esc(x.company) : ''}</span><span>${esc([x.start, x.end].filter(Boolean).join(' – '))}</span></div>${ul(x.bullets)}</div>`).join('')}` : '';
  const proj = has(R.projects, 'name') ? `<h2>Projects</h2>${R.projects.filter(x => x.name).map(x => `<div class="r-item">
    <div class="r-row"><span>${esc(x.name)}</span><span>${esc(x.link)}</span></div>${x.stack ? `<div class="r-subrow">${esc(x.stack)}</div>` : ''}${ul(x.bullets)}</div>`).join('')}` : '';
  const edu = has(R.education, 'school') ? `<h2>Education</h2>${R.education.filter(x => x.school).map(x => `<div class="r-item">
    <div class="r-row"><span>${esc(x.degree)}${x.degree && x.school ? ' · ' : ''}${esc(x.school)}</span><span>${esc([x.start, x.end].filter(Boolean).join(' – '))}</span></div>
    ${x.score ? `<div class="r-subrow">${esc(x.score)}</div>` : ''}</div>`).join('')}` : '';
  const sk = R.skills.some(s => s.items.trim()) ? `<h2>Skills</h2><div class="r-skills">${R.skills.filter(s => s.items.trim()).map(s => `<div><b>${esc(s.group)}:</b> ${esc(s.items)}</div>`).join('')}</div>` : '';
  const sum = R.summary.trim() ? `<h2>Summary</h2><div>${esc(R.summary)}</div>` : '';
  const head = `<h1>${esc(b.name || 'Your Name')}</h1><div class="r-role">${esc(b.role || 'Your headline')}</div>`;
  if (R.template === 'modern') {
    return `<div class="r modern"><aside class="side">${head}<h2>Contact</h2><div class="r-contact">${contact.map(c => `<span>${esc(c)}</span>`).join('')}</div>${sk}${edu}</aside>
      <div class="main">${sum}${exp}${proj}</div></div>`;
  }
  return `<div class="r ${R.template === 'minimal' ? 'minimal' : ''}">${head}<div class="r-contact">${contact.map(c => `<span>${esc(c)}</span>`).join('')}</div>${sum}${exp}${proj}${edu}${sk}</div>`;
}

/* ------------------------------------------------------------------ billing */
async function renderBilling() {
  Scene.setMode('app');
  if (!state.plans) state.plans = await api('/api/plans').catch(() => ({ plans: [], mode: 'disabled', free_limit: 5 }));
  const me = state.me, until = me.pro_until ? new Date(me.pro_until * 1000) : null;
  const P = Object.fromEntries(state.plans.plans.map(p => [p.id, p]));
  view.innerHTML = `<div class="app wrap page-in">
    <div class="app-head"><div><h1>${me.pro ? 'You’re on <span class="grad-text">Pro</span>' : 'Unlock <span class="grad-text">every match</span>'}</h1>
      <div class="sub">${me.pro ? `Active until ${until.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}. Buying again extends it.` : 'One-time payment. UPI, cards and net banking. Nothing auto-renews.'}</div></div></div>
    ${state.plans.mode === 'demo' ? `<div class="panel" style="margin-bottom:22px;border-color:var(--mid)"><b style="color:var(--mid)">Demo mode.</b> Razorpay keys aren’t set, so checkout simulates a successful payment. Don’t run this in production.</div>` : ''}
    ${state.plans.mode === 'disabled' ? `<div class="panel" style="margin-bottom:22px">Payments are coming soon.</div>` : ''}
    <div class="pricing" style="grid-template-columns:repeat(3,1fr)">
      ${P.pro_month ? planCard(P.pro_month, 'month', ['Every match, unlocked', 'All 3 resume templates', 'NEW-job flags']) : ''}
      ${P.pro_quarter ? planCard(P.pro_quarter, '3 months', ['Everything in Monthly', `${inr(Math.round(P.pro_quarter.amount / 300) * 100)}/month`], [], 'Most popular') : ''}
      ${P.pro_year ? planCard(P.pro_year, 'year', ['Everything in Pro', `${inr(Math.round(P.pro_year.amount / 1200) * 100)}/month`]) : ''}
    </div>
    <p class="hint" style="margin-top:22px">Payments are processed securely by Razorpay. See our <a href="/legal#refunds" style="color:var(--c)">refund policy</a>.</p>
  </div>`;
  $$('[data-plan]').forEach(b => b.onclick = () => checkout(b.dataset.plan));
  reveals(); tiltify();
}

function loadRazorpay() {
  return new Promise((res, rej) => {
    if (window.Razorpay) return res();
    const s = document.createElement('script'); s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = res; s.onerror = () => rej(new Error('Could not load Razorpay checkout')); document.head.append(s);
  });
}

async function checkout(plan) {
  try {
    const o = await api('/api/billing/order', { method: 'POST', json: { plan } });
    const done = async resp => {
      await api('/api/billing/verify', { method: 'POST', json: resp });
      await loadMe(); toast('Payment successful. Welcome to Pro! 🎉'); location.hash = '#/matches';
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
      name: 'HireOrbit', description: o.plan_name, prefill: { email: o.email, name: o.name },
      theme: { color: '#8b5cf6' },
      handler: resp => done(resp).catch(e => toast(e.message)),
    }).open();
  } catch (e) { e.status === 401 ? openAuth('login') : toast(e.message); }
}

/* ------------------------------------------------------------------ settings */
function renderSettings() {
  Scene.setMode('app');
  const me = state.me;
  view.innerHTML = `<div class="app wrap page-in">
    <div class="app-head"><div><h1>Settings</h1><div class="sub">${esc(me.email)}</div></div></div>
    <form class="settings panel" id="setForm">
      <div class="field"><label>Name</label><input class="input" name="name" value="${esc(me.name || '')}"></div>
      <div class="field"><label>Years of professional experience</label><input class="input" name="yoe" type="number" step="0.5" min="0" max="40" value="${me.yoe ?? 0}">
        <span class="hint">Used to push roles that ask for far more experience down your list.</span></div>
      <button class="btn primary" type="submit">Save</button>
    </form></div>`;
  $('#setForm').onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    try { await api('/api/settings', { method: 'PATCH', json: { name: f.name, yoe: +f.yoe || 0 } }); await loadMe(); toast('Saved'); }
    catch (err) { toast(err.message); }
  };
}

/* ------------------------------------------------------------------ admin dashboard */
const fmtINR = paise => '₹' + Math.round(paise / 100).toLocaleString('en-IN');
const fmtN = n => (n || 0).toLocaleString('en-IN');
const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 + '%' : '–';

async function renderAdmin(days = 30) {
  Scene.setMode('app');
  if (!state.me?.admin) { location.hash = '#/matches'; return; }
  view.innerHTML = `<div class="app wrap page-in"><div class="spinner"></div></div>`;
  let d;
  try { d = await api('/api/admin/stats?days=' + days); } catch (e) { return authFail(e); }
  const P = d.period, T = d.today;
  const funnel = [['Visitors', P.visitors], ['Signed up', P.signups], ['Added a resume', P.uploads], ['Started checkout', P.checkouts], ['Paid', P.buyers]];
  const table = (rows, cols) => rows.length
    ? `<table class="tbl"><thead><tr>${cols.map(c => `<th${c[2] ? ' class="num"' : ''}>${c[0]}</th>`).join('')}</tr></thead>
       <tbody>${rows.map(r => `<tr>${cols.map(c => `<td${c[2] ? ' class="num"' : ''}>${c[1](r)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    : '<p class="hint">No data yet.</p>';
  const when = ts => new Date(ts * 1000).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  view.innerHTML = `<div class="app wrap page-in">
    <div class="app-head"><div><h1>Dashboard</h1><div class="sub">${fmtN(d.totals.users)} users · ${fmtN(d.totals.pro)} on Pro · ${fmtINR(d.totals.revenue)} lifetime revenue</div></div>
      <div class="right"><div class="tabs" id="range">${[7, 30, 90].map(n => `<button data-d="${n}" class="${n === days ? 'on' : ''}">${n} days</button>`).join('')}</div></div></div>

    <div class="tiles">
      ${[['Visitors', fmtN(P.visitors), `${fmtN(T.visitors)} today`],
         ['Signups', fmtN(P.signups), `${pct(P.signups, P.visitors)} of visitors`],
         ['Paying customers', fmtN(P.buyers), `${pct(P.buyers, P.signups)} of signups`],
         ['Revenue', fmtINR(P.revenue), `${fmtINR(T.revenue)} today`]]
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
        <h3 style="margin-top:18px">Top pages</h3>
        ${table(d.pages, [['Page', r => esc(r.name)], ['Visitors', r => fmtN(r.visitors), 1]])}</section>
    </div>
    <p class="hint" style="margin-top:20px">Card and UPI settlements, refunds and payouts live in your Razorpay dashboard. Heatmaps and session recordings are in Microsoft Clarity once <code>CLARITY_ID</code> is set.</p>
  </div>`;

  $('#range').onclick = e => { const b = e.target.closest('button'); if (b) renderAdmin(+b.dataset.d); };
  $$('.chart').forEach(el => barChart(el, d.series, el.dataset.k, el.dataset.money ? fmtINR : fmtN));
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
const PRIVATE = { '#/matches': renderMatches, '#/builder': renderBuilder, '#/billing': renderBilling, '#/settings': renderSettings, '#/admin': () => renderAdmin() };
async function route() {
  const h = location.hash || '#/';
  const base = h.split('#').slice(0, 2).join('#');
  renderNav();
  trackView();
  if (PRIVATE[base]) {
    if (!state.me) { location.hash = '#/'; openAuth('login'); return; }
    scrollTo(0, 0); return PRIVATE[base]();
  }
  if (!$('.hero')) await renderLanding();
  const anchor = h.slice(2).startsWith('#') ? h.slice(3) : '';
  if (anchor) $('#' + anchor)?.scrollIntoView({ behavior: 'smooth' }); else if (h === '#/') scrollTo({ top: 0, behavior: 'smooth' });
}
addEventListener('hashchange', route);

(async () => {
  await loadMe();
  if (state.me && (!location.hash || location.hash === '#/')) location.hash = '#/matches';
  route();
})();
})();
