/* UX layer: command palette, skill roadmap, drag-and-drop tracker, weekly goal, motion. Talks to app.js only through the DOM. */
(() => {
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const view = $('#view');
const toast = m => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 2800); };
const celebrate = () => { if (!reduce) window.OO?.load('confetti').then(() => confetti({ particleCount: 140, spread: 80, origin: { y: .7 }, colors: ['#3b5bff', '#9cadff', '#62d597', '#f0b45c'] })).catch(() => {}); };
// A native modal <dialog>: focus stays inside while it's open and goes back where it was when it closes; Esc closes it,
// and so does a click outside when opts.light is set. d.dismiss() closes it with its exit animation.
const dialog = (html, opts = {}) => {
  const d = document.createElement('dialog');
  d.className = 'dlg'; if (opts.id) d.id = opts.id; if (opts.label) d.setAttribute('aria-label', opts.label);
  d.innerHTML = html; document.body.append(d);
  d.dismiss = () => {
    if (!d.open || d.classList.contains('closing')) return;
    d.classList.add('closing'); setTimeout(() => d.close(), reduce ? 0 : 150);
  };
  d.addEventListener('close', () => d.remove());
  d.addEventListener('cancel', e => { e.preventDefault(); d.dismiss(); });
  if (opts.light) d.addEventListener('click', e => { if (e.target === d) d.dismiss(); });
  d.showModal();
  return d;
};

/* ------------------------------------------------ search palette: pages, your jobs, today's openings, companies
   Ctrl/⌘ K or / anywhere. What you type is set large at the top; results on the left; the one under the cursor is read
   out on the right (on phones the list alone). Today's openings come from /api/find for everyone; signed in, your own
   scored jobs come first. */
const PAGES = [
  ['/', 'Home', 'What OfferOrbit does, today’s numbers, and the prices.'],
  ['/my-jobs', 'My jobs', 'Today’s openings scored against your resume, best fit first.'],
  ['/companies', 'Companies', 'Every company we read, with its open jobs and its H-1B history.'],
  ['/start', 'Score my resume', 'Upload a resume and see every opening scored against it.'],
  ['/start?step=role', 'Change my job search', 'The roles, places and experience your job list is built from.'],
  ['/builder', 'Resume builder', 'Build and edit your resume, typeset on one page.'],
  ['/resumes', 'AI resumes', 'The resumes written for the jobs you picked.'],
  ['/tracker', 'Application tracker', 'Every application, from saved to applied, interview and offer.'],
  ['/#pricing', 'Pricing', 'Searching is free. Passes add tailored resumes, paid once.'],
  ['/#faq', 'Questions', 'Where the jobs come from, how scores work, and what the AI changes.'],
  ['/billing', 'Billing', 'Your pass, and when it ends.'],
  ['/settings', 'Settings', 'Your profile, alerts and account.'],
];
let jobsCache = null;
async function loadJobs() {
  if (jobsCache) return jobsCache;
  try { const r = await fetch('/api/results', { credentials: 'same-origin' }); jobsCache = r.ok ? (await r.json()).jobs || [] : []; }
  catch { jobsCache = []; }
  return jobsCache;
}
addEventListener('oo:route', () => { if (location.pathname === '/my-jobs') jobsCache = null; });  // a new search
const ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
const ARROW = '<svg class="cmdk-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const fmtN = n => Number(n || 0).toLocaleString('en-US');
const agoP = d => { const n = Math.round((Date.now() - new Date(d)) / 864e5); return !d ? '' : n < 1 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`; };
const expP = y => (y == null ? 'Experience not stated' : y === 0 ? 'New grads OK' : `${y}+ years`);
const SPONSOR_P = { yes: 'Says it sponsors visas', no: 'Says it doesn’t sponsor visas', citizen: 'Citizens or green card holders only' };
const toneP = s => (s >= 70 ? 'hi' : s >= 50 ? 'mid' : 'lo');
const coHref = name => `/companies?q=${encodeURIComponent(name)}&co=${encodeURIComponent(name)}`;

async function openPalette() {
  if ($('#cmdk')) return;
  const d = dialog(`<div class="cmdk-in">${ICON}<input id="cmdkq" role="combobox" aria-expanded="true" aria-controls="cmdkList" aria-autocomplete="list"
      placeholder="Search jobs, companies and pages" autocomplete="off" spellcheck="false" aria-label="Search jobs, companies and pages"><kbd>Esc</kbd><button type="button" class="cmdk-cancel">Cancel</button></div>
    <div class="cmdk-body"><div class="cmdk-list first" id="cmdkList" role="listbox" aria-label="Results"></div><aside class="cmdk-pv" id="cmdkPv" aria-live="polite"></aside></div>
    <div class="cmdk-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> to move</span><span><kbd>Enter</kbd> to open</span><span><kbd>Esc</kbd> to close</span></div>`,
    { id: 'cmdk', light: true, label: 'Search' });
  setTimeout(() => $('#cmdkList', d)?.classList.remove('first'), 600);
  let items = [], at = 0, mine = [], found = [], cos = [], wait = 0, seq = 0, t = 0, moved = false;  // moved: the reader picked a row
  const input = $('#cmdkq', d), list = $('#cmdkList', d), pv = $('#cmdkPv', d);
  $('.cmdk-cancel', d).addEventListener('click', () => d.dismiss());   // phones have no Esc key
  const logo = (name, domain, lg) => window.OO_logoHTML ? window.OO_logoHTML(name, lg, domain) : '';
  const run = it => {
    d.dismiss();
    if (it.href) OO.go(it.href);
    if (it.q) setTimeout(() => { const q = $('#q'); if (q) { q.value = it.q; q.dispatchEvent(new Event('input')); } }, 450);
  };
  // Today's openings and companies for what's typed, a moment after the typing stops; the newest answer wins.
  const fetchFor = q => {
    clearTimeout(t);
    const my = ++seq;  // answers to anything typed before this are dropped
    if (q.length < 2) { found = []; cos = []; wait = 0; return; }
    wait = 2;
    t = setTimeout(() => {
      const get = (url, put) => fetch(url, { credentials: 'same-origin' }).then(r => (r.ok ? r.json() : null)).catch(() => null)
        .then(r => { if (my !== seq || !d.open) return; put(r); wait = Math.max(0, wait - 1); draw(true); });
      get(`/api/find?q=${encodeURIComponent(q)}`, r => { found = r?.jobs || []; });
      get(`/api/companies?q=${encodeURIComponent(q)}`, r => { cos = (r?.companies || []).slice(0, 4); });
    }, 120);
  };
  const preview = it => {
    if (!it) return '';
    const go = label => `<p class="cmdk-pv-go"><kbd>Enter</kbd> ${label}</p>`;
    if (it.kind === 'page') return `<h3 class="cmdk-pv-t">${esc(it.t)}</h3><p class="cmdk-pv-d">${esc(it.d)}</p>${go('to open')}`;
    if (it.kind === 'skill') return `<h3 class="cmdk-pv-t">${esc(it.skill)}</h3><p class="cmdk-pv-d">Your job list, narrowed to the openings that ask for ${esc(it.skill)}.</p>${go('to filter')}`;
    if (it.kind === 'company') {
      const c = it.c;
      const line = c.tracked ? (c.jobs ? `<b>${fmtN(c.jobs)}</b> open ${c.jobs === 1 ? 'job' : 'jobs'} in the US, read from its own careers site today.` : 'No openings right now. We check its careers site every day.')
        : 'Its jobs are on its own careers site, which has no public feed we can read.';
      return `<div class="cmdk-pv-co">${logo(c.name, c.domain, true)}<span>${esc(c.category || '')}</span></div>
        <h3 class="cmdk-pv-t">${esc(c.name)}</h3><p class="cmdk-pv-d">${line}</p>
        ${c.h1b?.new > 0 ? `<p class="cmdk-pv-note">USCIS approved <b>${fmtN(c.h1b.new)}</b> new H-1B petition${c.h1b.new === 1 ? '' : 's'} for ${esc(c.name)} in fiscal ${c.h1b.fy}: its history, not a promise.</p>` : ''}
        ${go(c.tracked && c.jobs ? 'to see its jobs' : 'to open it in Companies')}`;
    }
    const j = it.j, url = /^https?:\/\//.test(j.url || '') ? j.url : '';
    const facts = [j.where || j.location, j.posted && `Posted ${agoP(j.posted)}`, expP(j.min_years), j.salary, SPONSOR_P[j.sponsor]].filter(Boolean);
    const head = `<div class="cmdk-pv-co">${logo(j.company, j.domain, true)}<span>${esc(j.company)}</span></div><h3 class="cmdk-pv-t">${esc(j.title)}</h3>`;
    const factList = `<ul class="cmdk-pv-facts">${facts.map(f => `<li>${esc(f)}</li>`).join('')}</ul>`;
    if (it.kind === 'mine') {
      return `<div class="cmdk-pv-score"><b class="tone-${toneP(j.score)}">${j.score}</b><span>your score<br>out of 100</span></div>${head}${factList}
        <div class="cmdk-pv-chips">${(j.matched || []).slice(0, 4).map(s => `<span class="chip ok">${esc(s)}</span>`).join('')}${(j.missing || []).slice(0, 3).map(s => `<span class="chip miss">${esc(s)}</span>`).join('')}</div>
        ${go('to open the job')}`;
    }
    return `${head}${factList}${j.skills?.length ? `<div class="cmdk-pv-chips">${j.skills.map(s => `<span class="chip">${esc(s)}</span>`).join('')}</div>` : ''}
      ${go(`to see ${esc(j.company)}’s jobs`)}${url ? `<a class="cmdk-pv-link" href="${esc(url)}" target="_blank" rel="noopener">The posting on its own site ↗</a>` : ''}`;
  };
  const showPreview = () => {
    const it = items[at];
    pv.innerHTML = preview(it);
    pv.hidden = !it;
    pv.classList.remove('swap'); void pv.offsetWidth; pv.classList.add('swap');
  };
  const select = (n, scroll) => {
    if (n === at && list.querySelector('[aria-selected=true]')) return;
    list.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
    at = n;
    const b = $(`#cmdk${n}`, d);
    if (b) { b.setAttribute('aria-selected', 'true'); if (scroll) b.scrollIntoView({ block: 'nearest' }); }
    input.setAttribute('aria-activedescendant', b ? b.id : '');
    showPreview();
  };
  const draw = keep => {
    const raw = (input.value || '').trim(), q = raw.toLowerCase();
    const was = keep && moved && items[at] ? items[at].href + items[at].t : '';
    const pages = PAGES.filter(p => !q || p[1].toLowerCase().includes(q)).slice(0, q ? 4 : 8)
      .map(([href, t, dd]) => ({ kind: 'page', href, t, d: dd, g: 'Pages' }));
    const words = q.split(/\s+/).filter(Boolean);
    const myJobs = q.length < 2 ? [] : mine.filter(j => { const h = `${j.title} ${j.company} ${j.location}`.toLowerCase(); return words.every(w => h.includes(w)); }).slice(0, 5)
      .map(j => ({ kind: 'mine', href: `/my-jobs?job=${encodeURIComponent(j.key)}`, t: j.title, s: `${j.company} · ${j.score}`, logo: logo(j.company, j.domain), j, g: 'Your jobs' }));
    const mineKeys = new Set(myJobs.map(x => x.j.key));
    const open = found.filter(j => !mineKeys.has(j.key))
      .map(j => ({ kind: 'job', href: coHref(j.company), t: j.title, s: `${j.company}${j.where ? ' · ' + j.where : ''}`, logo: logo(j.company, j.domain), j, g: 'Open today' }));
    const cs = cos.map(c => ({
      kind: 'company', href: c.tracked && c.jobs ? coHref(c.name) : `/companies?q=${encodeURIComponent(c.name)}`, t: c.name, c, g: 'Companies', logo: logo(c.name, c.domain),
      s: c.tracked ? (c.jobs ? `${fmtN(c.jobs)} open ${c.jobs === 1 ? 'job' : 'jobs'}` : 'No openings right now') : 'Careers site' }));
    const skills = q.length < 2 ? [] : [...new Set(mine.flatMap(j => [...(j.matched || []), ...(j.missing || [])]))].filter(s => s.toLowerCase().includes(q)).slice(0, 3)
      .map(s => ({ kind: 'skill', href: '/my-jobs', q: s, skill: s, t: `Your jobs that ask for ${s}`, g: 'Skills' }));
    // a company's name typed: the company first; otherwise the openings first
    const coFirst = cs.some(c => c.t.toLowerCase().startsWith(q));
    items = [...pages, ...myJobs, ...(coFirst ? [...cs, ...open] : [...open, ...cs]), ...skills];
    at = was ? Math.max(0, items.findIndex(it => it.href + it.t === was)) : 0;
    if (at >= items.length) at = 0;
    let last = '';
    list.innerHTML = items.map((it, n) => (it.g !== last ? `<h4>${last = it.g}</h4>` : '') +
      `<button type="button" class="cmdk-item" role="option" id="cmdk${n}" data-n="${n}" style="--n:${n}" aria-selected="${n === at}">${it.logo || ''}<span class="cmdk-tx"><span class="cmdk-t">${esc(it.t)}</span>${it.s ? `<small>${esc(it.s)}</small>` : ''}</span>${ARROW}</button>`).join('')
      + (wait && q.length >= 2 ? '<p class="cmdk-wait">Looking through today’s openings…</p>' : '')
      || `<p class="cmdk-none">Nothing matches “${esc(raw)}” in today’s openings.</p><div class="cmdk-try">${['Stripe', 'Data engineer', 'Intern', 'React']
        .map(x => `<button type="button" data-try="${x}">Try “${x}”</button>`).join('')}</div>`;
    input.setAttribute('aria-activedescendant', items.length ? `cmdk${at}` : '');
    $(`#cmdk${at}`, d)?.scrollIntoView({ block: 'nearest' });
    showPreview();
  };
  d.addEventListener('input', () => { moved = false; fetchFor((input.value || '').trim()); draw(); });
  list.addEventListener('click', e => {
    const tr = e.target.closest('[data-try]');
    if (tr) { input.value = tr.dataset.try; input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); return; }
    const b = e.target.closest('.cmdk-item'); if (b) run(items[+b.dataset.n]);
  });
  list.addEventListener('pointermove', e => { const b = e.target.closest('.cmdk-item'); if (b && +b.dataset.n !== at) { moved = true; select(+b.dataset.n, false); } });
  d.addEventListener('keydown', e => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && items.length) { e.preventDefault(); moved = true; select((at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length, true); }
    // Enter in the box opens the selected row; on a focused link or button it does that one's own thing
    if (e.key === 'Enter' && items[at] && !e.target.closest('a, button')) { e.preventDefault(); run(items[at]); }
  });
  draw(); input.focus();
  mine = await loadJobs(); if (d.open && mine.length) draw(true);
}
window.OO_openPalette = openPalette;
addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
  else if (e.key === '/' && !e.target.closest?.('input, textarea, select, [contenteditable]') && !$('dialog[open]')) { e.preventDefault(); openPalette(); }
});
const nav = $('#nav');
const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const searchBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'nav-search', onclick: openPalette,
  innerHTML: `${ICON}<span>Search jobs and companies</span><span class="kbd" aria-hidden="true">${mac ? '⌘' : 'Ctrl'} K</span>` });
searchBtn.setAttribute('aria-label', 'Search pages, jobs and companies');
searchBtn.setAttribute('aria-keyshortcuts', mac ? 'Meta+K' : 'Control+K');
nav.insertBefore(searchBtn, $('#navCta'));

/* ------------------------------------------------ skill roadmap */
const q = encodeURIComponent;
view.addEventListener('click', e => {
  const b = e.target.closest('.gap button'); if (!b) return;
  const skill = b.dataset.s, n = +($('i', b)?.textContent || 0);
  const total = $$('.jrow').length;
  const d = dialog(`<div class="road"><h2>Learn ${esc(skill)}</h2>
    <p class="lead">${n} of your matches ask for it. Adding it to your resume lifts every one of them.</p>
    <div class="road-stats"><div><b>${n}</b>jobs ask for it</div><div><b>${total ? Math.round(n / Math.max(total, n) * 100) : 0}%</b>of your visible matches</div></div>
    <div class="road-links">
      <a href="https://www.youtube.com/results?search_query=${q(skill + ' crash course for beginners')}" target="_blank" rel="noopener">Crash course on YouTube <span>↗</span></a>
      <a href="https://www.freecodecamp.org/news/search?query=${q(skill)}" target="_blank" rel="noopener">freeCodeCamp guides <span>↗</span></a>
      <a href="https://roadmap.sh/search?q=${q(skill)}" target="_blank" rel="noopener">roadmap.sh path <span>↗</span></a>
      <a href="https://github.com/search?q=${q(skill + ' project beginner')}&type=repositories" target="_blank" rel="noopener">Starter projects on GitHub <span>↗</span></a>
    </div>
    <p class="lead" style="font-size:13px">Tip: build one small project, then add it under Projects in the resume builder so ATS picks up “${esc(skill)}”.</p>
    <button type="button" class="btn primary" id="roadGo">Show the ${n} jobs</button></div>`, { light: true, label: `Learn ${skill}` });
  $('#roadGo', d).onclick = () => d.dismiss();
});

/* ------------------------------------------------ tracker: drag & drop + weekly goal */
function enhanceBoard() {
  const board = $('.board:not([data-ux])'); if (!board) return;
  board.dataset.ux = 1;
  const put = (job_key, status) => fetch('/api/tracker', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ job_key, status }) });
  const GOAL_KEY = 'oo.goal';
  const goal = () => {
    let g = 10; try { g = +localStorage.getItem(GOAL_KEY) || 10; } catch {}
    const done = ['applied', 'interview', 'offer'].reduce((a, s) => a + $$(`.col-${s} .tcard`, board).length, 0);
    let el = $('.goal'); if (!el) { el = document.createElement('div'); el.className = 'goal'; board.before(el); }
    el.innerHTML = `<b>Application goal</b><progress max="100" value="${Math.min(100, Math.round(done / g * 100))}" aria-label="Applications toward your goal"></progress><b>${done}/${g}</b><button>Change</button>`;
    $('button', el).onclick = () => { const v = +prompt('How many applications is your goal?', g); if (v > 0) { try { localStorage.setItem(GOAL_KEY, v); } catch {} goal(); } };
    try { if (done >= g && sessionStorage.getItem('oo.goalHit') !== String(g)) { sessionStorage.setItem('oo.goalHit', g); celebrate(); toast('Goal reached. Nice work.'); } } catch {}
  };
  const recount = () => {
    $$('.col', board).forEach(c => {
      const n = $$('.tcard', c).length; $('h3 i', c).textContent = n;
      if (!n && !$('.col-empty', c)) c.insertAdjacentHTML('beforeend', '<p class="col-empty">Nothing here yet.</p>'); else if (n) $('.col-empty', c)?.remove();
    });
    goal();
  };
  goal();
  window.OO?.load('sortable').then(() => board.isConnected && $$('.col', board).forEach(col => new Sortable(col, {
    group: 'board', draggable: '.tcard', filter: 'textarea,select,a', preventOnFilter: false, animation: 180, ghostClass: 'sortable-ghost',
    onStart: () => $$('.col', board).forEach(c => c.classList.add('drop-hot')),
    onEnd: async ev => {
      $$('.col', board).forEach(c => c.classList.remove('drop-hot'));
      const to = ev.to.className.match(/col-(\w+)/)?.[1], from = ev.from.className.match(/col-(\w+)/)?.[1];
      if (!to || to === from) return;
      const card = ev.item, sel = $('[data-status]', card); if (sel) sel.value = to;
      recount();
      try { const r = await put(card.dataset.k, to); if (!r.ok) throw 0; toast(`Moved to ${$('h3', ev.to).firstChild.textContent.trim()}`); if (to === 'offer') celebrate(); }
      catch { toast('Could not save the move'); }
    },
  }))).catch(() => {});
}

/* ------------------------------------------------ motion on rendered content */
const seen = new WeakSet();
function motion() {
  if (reduce || !Element.prototype.animate) return;
  const rise = (els, y, step) => els.forEach((el, i) => { seen.add(el); el.animate([{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: 'none' }],
    { duration: 380, delay: i * step, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'backwards' }); });
  rise($$('#rows .jrow').slice(0, 14).filter(r => !seen.has(r)), 10, 28);
  rise($$('.tcard, .kpi, .co-card').filter(c => !seen.has(c)).slice(0, 18), 14, 36);
}
/* the job strip needs its cards twice so the loop has no seam */
function loopJobs() {
  const c = $('#carousel'); if (!c || c.dataset.loop || !c.children.length) return;
  c.dataset.loop = 1; c.innerHTML += c.innerHTML;
  $$('.cell', c).slice(c.children.length / 2).forEach(el => el.setAttribute('aria-hidden', 'true'));
}
let tick;
new MutationObserver(() => { clearTimeout(tick); tick = setTimeout(() => { enhanceBoard(); loopJobs(); motion(); }, 30); }).observe(view, { childList: true, subtree: true });
})();
