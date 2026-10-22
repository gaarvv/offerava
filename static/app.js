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
async function api(path, opts = {}) {
  const init = { credentials: 'same-origin', ...opts, headers: { ...(opts.headers || {}) } };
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
    ? [['#/matches', 'Matches'], ['#/builder', 'Resume builder'], ['#/billing', 'Billing'], ['#/settings', 'Settings']]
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
  if (!fine || reduce) return;
  $$('[data-tilt]', root).forEach(el => {
    const max = +el.dataset.tilt || 8, base = getComputedStyle(el).transform;
    const keep = base && base !== 'none' ? base + ' ' : '';
    el.addEventListener('pointermove', e => {
      const r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5;
      el.style.transition = 'transform .08s linear';
      el.style.transform = `${keep}rotateY(${x * max * 2}deg) rotateX(${-y * max * 2}deg) translateZ(14px)`;
    });
    el.addEventListener('pointerleave', () => { el.style.transition = ''; el.style.transform = ''; });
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
        .map(([t, d], i) => `<div class="step reveal" data-tilt="7" style="--d:${i * .12}s"><div class="num">0${i + 1}</div><h3>${t}</h3><p>${d}</p></div>`).join('')}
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
    <div class="features">${FEATURES.map(([i, t, d], k) => `<div class="feature reveal" data-tilt="9" style="--d:${(k % 3) * .1}s"><div class="ico">${i}</div><h3>${t}</h3><p>${d}</p></div>`).join('')}</div>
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
    <div class="cta-band reveal" data-tilt="3">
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
  return `<div class="plan reveal ${tag ? 'hot' : ''}" data-tilt="6">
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
      <div class="sub">Ranked against ${me.resume?.skills.length || 0} skills from <b>${esc(me.resume?.filename || 'your resume')}</b> · index of ${d.pool_size.toLocaleString('en-IN')} jobs · matched in ${d.ms} ms</div></div>
      <div class="right"><label class="btn sm" style="cursor:pointer">Replace resume<input type="file" accept=".pdf,.docx,.txt" hidden id="reup"></label>
      <a class="btn sm" href="#/builder">Edit in builder</a></div>
    </div>
    <div class="stats">
      ${[['Matches', d.total], ['Strong fits (70+)', d.strong], ['New for you', fresh], ['Jobs in index', d.pool_size]]
        .map(([l, v], i) => `<div class="stat" style="--d:${i * .08}s" data-tilt="10"><span>${l}</span><b data-n="${v}">0</b></div>`).join('')}
    </div>
    ${d.gaps.length ? `<div class="panel" style="margin-bottom:6px"><h3>Skills your best matches want that aren’t on your resume</h3>
      <div class="gap">${d.gaps.map(([s, n]) => `<button data-s="${esc(s)}">${esc(s)}<i>${n}</i></button>`).join('')}</div></div>` : ''}
    <div class="bar">
      <input type="search" id="q" placeholder="Search title, company, city, skill…" aria-label="Search">
      <div class="seg" id="seg"><button data-v="all" class="on">All</button><button data-v="new">New</button><button data-v="saved">★ Saved</button><button data-v="applied">Applied</button></div>
      <select id="sort" aria-label="Sort"><option value="score">Best match</option><option value="posted">Newest</option><option value="company">Company A–Z</option></select>
      <label class="range">Min <input type="range" id="min" min="0" max="100" value="0"><b id="minv">0</b></label>
      <span class="count" id="count"></span>
    </div>
    <section class="grid" id="grid"></section>
  </div>`;
  $$('.stat b').forEach(b => countUp(b, +b.dataset.n));
  tiltify();
  $('#reup').onchange = e => uploadResume(e.target.files[0]);
  let seg = 'all';
  $('#seg').onclick = e => { const b = e.target.closest('button'); if (!b) return; seg = b.dataset.v; $$('#seg button').forEach(x => x.classList.toggle('on', x === b)); draw(); };
  ['q', 'sort', 'min'].forEach(id => $('#' + id).addEventListener('input', draw));
  $('.gap')?.addEventListener('click', e => { const b = e.target.closest('button'); if (b) { $('#q').value = b.dataset.s; draw(); } });

  function draw() {
    const q = $('#q').value.trim().toLowerCase(), min = +$('#min').value, sort = $('#sort').value;
    $('#minv').textContent = min;
    const list = d.jobs.filter(j => j.score >= min &&
      (seg === 'all' || (seg === 'new' && j.new) || (seg === 'saved' && saved.has(j.key)) || (seg === 'applied' && applied.has(j.key))) &&
      (!q || [j.title, j.company, j.location, j.source, ...j.matched, ...j.missing].join(' ').toLowerCase().includes(q)))
      .sort(sort === 'posted' ? (a, b) => (b.posted || '').localeCompare(a.posted || '') : sort === 'company' ? (a, b) => a.company.localeCompare(b.company) : (a, b) => b.score - a.score);
    $('#count').textContent = `${list.length} shown`;
    $('#grid').innerHTML = (list.length ? list.map(cardHTML).join('') : '<div class="empty">No jobs match these filters.</div>') + (d.locked ? lockedHTML(d) : '');
    animateCards();
    $('#grid [data-plan]')?.addEventListener('click', () => { location.hash = '#/billing'; });
  }
  draw();
}

function cardHTML(j, i) {
  const off = 163.4 - 163.4 * j.score / 100;
  return `<article class="card" data-k="${esc(j.key)}" style="--d:${(i % 9) * .06}s;--edge:${tierColor(j.score)}">
  <div class="tilt"><div class="flip">
    <div class="face front"><div class="glare"></div>
      <div class="top">
        <div class="ring" data-off="${off}"><svg width="60" height="60"><circle class="track" cx="30" cy="30" r="26"/><circle class="val" cx="30" cy="30" r="26"/></svg><b>${j.score}</b></div>
        <div style="min-width:0"><div class="title">${esc(j.title)}</div><div class="co">${esc(j.company)}</div></div>
      </div>
      <div class="meta"><span>📍 ${esc(j.location || '—')}</span>${j.posted ? `<span>🕒 ${ago(j.posted)}</span>` : ''}${j.min_years != null ? `<span>⏳ ${j.min_years}+ yrs</span>` : ''}</div>
      <div class="chips">${j.matched.slice(0, 8).map(s => `<span class="chip">${esc(s)}</span>`).join('')}</div>
      <div class="foot">
        ${j.new ? '<span class="badge">NEW</span>' : ''}
        <button class="icon-btn ${saved.has(j.key) ? 'on' : ''}" data-act="save" title="Save" aria-label="Save">★</button>
        <button class="icon-btn ${applied.has(j.key) ? 'on' : ''}" data-act="applied" title="Mark applied" aria-label="Mark applied">✓</button>
        <span class="src">${esc(j.source)}</span>
        <a class="btn sm primary" href="${esc(j.url)}" target="_blank" rel="noopener" data-act="open">Apply ↗</a>
      </div>
    </div>
    <div class="face back"><div class="glare"></div>
      <div class="title" style="-webkit-line-clamp:1">${esc(j.title)}</div>
      <div class="co" style="margin-bottom:10px">${esc(j.company)}${j.posted ? ' · ' + esc(j.posted) : ''}</div>
      <div class="scroll">
        ${j.reasons.length ? `<div class="why">Why this score: ${esc(j.reasons.join(' · '))}</div>` : ''}
        <h4>You have (${j.matched.length})</h4>
        <div class="chips">${j.matched.map(s => `<span class="chip">${esc(s)}</span>`).join('') || '<span class="co">—</span>'}</div>
        <h4>They also want (${j.missing.length})</h4>
        <div class="chips">${j.missing.map(s => `<span class="chip miss">${esc(s)}</span>`).join('') || '<span class="co">Nothing extra 🎉</span>'}</div>
      </div>
      <div class="foot"><span class="src" style="margin-left:0">Click to flip back</span>
        <a class="btn sm primary" style="margin-left:auto" href="${esc(j.url)}" target="_blank" rel="noopener" data-act="open">Open posting ↗</a></div>
    </div>
  </div></div></article>`;
}

function lockedHTML(d) {
  return `<div class="locked">
    <div class="deck">${d.locked_scores.slice(0, 5).map((s, i) => {
      const a = (i - 2) * 9;
      return `<div class="ghost" style="--d:${i * .3}s;transform:rotate(${a}deg) translateX(${(i - 2) * 70}px) translateZ(${-Math.abs(i - 2) * 40}px)">
        <div class="mini-ring" style="--s:${s}"><span>${s}</span></div><div style="flex:1"><i style="width:80%"></i><i style="width:55%"></i></div></div>`;
    }).join('')}</div>
    <h3>${d.locked} more matches are waiting</h3>
    <p>Including scores up to ${d.locked_scores[0] ?? ''}. Unlock every match, all resume templates and NEW-job flags.</p>
    <button class="btn primary lg" data-plan="1">Unlock with Pro →</button>
  </div>`;
}

let cardIO;
function animateCards() {
  const show = c => { c.classList.add('in'); const r = $('.ring', c); $('.val', r).style.strokeDashoffset = r.dataset.off; };
  if (reduce || !('IntersectionObserver' in window)) return $$('.card').forEach(show);
  cardIO ??= new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { show(e.target); cardIO.unobserve(e.target); } }), { threshold: .1 });
  $$('.card').forEach(c => cardIO.observe(c));
}

view.addEventListener('click', e => {
  const card = e.target.closest('.card'); if (!card) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'open') return;
  if (act === 'save' || act === 'applied') {
    const set = act === 'save' ? saved : applied, k = card.dataset.k;
    set.has(k) ? set.delete(k) : set.add(k);
    store.set(act === 'save' ? 'ho.saved' : 'ho.applied', [...set]);
    e.target.closest('button').classList.toggle('on', set.has(k));
    return;
  }
  card.classList.toggle('flipped');
});
if (fine && !reduce) {
  view.addEventListener('pointermove', e => {
    const card = e.target.closest('.card'); if (!card) return;
    const t = $('.tilt', card), r = card.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    t.style.transition = 'transform .08s linear';
    t.style.transform = `rotateY(${(x - .5) * 20}deg) rotateX(${(.5 - y) * 16}deg) translateZ(24px)`;
    $$('.face', card).forEach(f => { f.style.setProperty('--gx', x * 100 + '%'); f.style.setProperty('--gy', y * 100 + '%'); f.style.setProperty('--ang', Math.atan2(y - .5, x - .5) * 57.3 + 'deg'); });
  });
  view.addEventListener('pointerout', e => {
    const card = e.target.closest('.card'); if (!card || card.contains(e.relatedTarget)) return;
    const t = $('.tilt', card); t.style.transition = ''; t.style.transform = '';
  });
}

/* ------------------------------------------------------------------ upload */
function renderUpload() {
  view.innerHTML = `<div class="app wrap page-in" style="max-width:820px">
    <div class="drop" id="drop" data-tilt="4">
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

/* ------------------------------------------------------------------ router */
const PRIVATE = { '#/matches': renderMatches, '#/builder': renderBuilder, '#/billing': renderBilling, '#/settings': renderSettings };
async function route() {
  const h = location.hash || '#/';
  const base = h.split('#').slice(0, 2).join('#');
  renderNav();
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
