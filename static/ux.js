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

/* ------------------------------------------------ command palette: pages, your jobs, companies */
const PAGES = [['#/', 'Home'], ['#/jobs', 'My jobs'], ['#/companies', 'Companies'], ['#/start', 'Score my resume'],
  ['#/start?step=role', 'Change my job search'], ['#/builder', 'Resume builder'], ['#/resumes', 'AI resumes'],
  ['#/tracker', 'Application tracker'], ['#/#pricing', 'Pricing'], ['#/#faq', 'Questions'], ['#/billing', 'Billing'], ['#/settings', 'Settings']];
let jobsCache = null;
async function loadJobs() {
  if (jobsCache) return jobsCache;
  try { const r = await fetch('/api/results', { credentials: 'same-origin' }); jobsCache = r.ok ? (await r.json()).jobs || [] : []; }
  catch { jobsCache = []; }
  return jobsCache;
}
addEventListener('hashchange', () => { if (location.hash.startsWith('#/jobs')) jobsCache = null; });  // a new search
const ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
async function openPalette() {
  if ($('#cmdk')) return;
  const d = dialog(`<div class="cmdk-in">${ICON}<input id="cmdkq" role="combobox" aria-expanded="true" aria-controls="cmdkList" aria-autocomplete="list"
      placeholder="Jump to a page, a job or a company…" autocomplete="off" spellcheck="false" aria-label="Search pages, jobs and companies"><kbd>Esc</kbd></div>
    <div class="cmdk-list" id="cmdkList" role="listbox" aria-label="Results"></div>
    <div class="cmdk-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Ctrl</kbd> <kbd>K</kbd> anywhere</span></div>`,
    { id: 'cmdk', light: true, label: 'Search' });
  let items = [], at = 0, jobs = [], cos = [], coQ = '', coT = 0;
  const input = $('#cmdkq', d);
  const run = it => {
    d.dismiss();
    if (it.href) location.hash = it.href;
    if (it.q) setTimeout(() => { const q = $('#q'); if (q) { q.value = it.q; q.dispatchEvent(new Event('input')); } }, 450);
  };
  const findCompanies = q => {
    clearTimeout(coT);
    if (q.length < 2) { cos = []; return; }
    coT = setTimeout(async () => {
      coQ = q;
      try { const r = await fetch(`/api/companies?q=${encodeURIComponent(q)}`, { credentials: 'same-origin' }); cos = r.ok ? (await r.json()).companies.slice(0, 5) : []; }
      catch { cos = []; }
      if (coQ === input.value.trim().toLowerCase() && d.open) draw();
    }, 160);
  };
  const logo = (name, domain) => window.OO_logoHTML ? window.OO_logoHTML(name, false, domain) : '';
  const draw = () => {
    const q = (input.value || '').trim().toLowerCase();
    const pages = PAGES.filter(p => !q || p[1].toLowerCase().includes(q)).slice(0, q ? 5 : 8).map(p => ({ href: p[0], t: p[1], g: 'Pages' }));
    const js = q.length < 2 ? [] : jobs.filter(j => `${j.title} ${j.company} ${j.location}`.toLowerCase().includes(q)).slice(0, 6)
      .map(j => ({ href: `#/jobs?job=${encodeURIComponent(j.key)}`, t: j.title, g: 'Your jobs', s: `${j.company} · ${j.score}`, logo: logo(j.company, j.domain) }));
    const cs = q.length < 2 ? [] : cos.map(c => ({
      href: `#/companies?q=${encodeURIComponent(c.name)}`, t: c.name, g: 'Companies', logo: logo(c.name, c.domain),
      s: c.tracked ? (c.jobs ? `${c.jobs} open ${c.jobs === 1 ? 'job' : 'jobs'}` : 'No openings right now') : 'Careers site' }));
    const skills = q.length < 2 ? [] : [...new Set(jobs.flatMap(j => [...j.matched, ...j.missing]))].filter(s => s.toLowerCase().includes(q)).slice(0, 3)
      .map(s => ({ href: '#/jobs', q: s, t: `Your jobs that ask for ${s}`, g: 'Skills' }));
    items = [...pages, ...js, ...cs, ...skills]; at = Math.min(at, Math.max(0, items.length - 1));
    let last = '';
    $('#cmdkList', d).innerHTML = items.map((it, n) => (it.g !== last ? `<h4>${last = it.g}</h4>` : '') +
      `<button type="button" class="cmdk-item${it.logo ? ' with-logo' : ''}" role="option" id="cmdk${n}" data-n="${n}" aria-selected="${n === at}">${it.logo || ''}<span class="cmdk-t">${esc(it.t)}</span>${it.s ? `<small>${esc(it.s)}</small>` : ''}</button>`).join('')
      || `<p class="cmdk-none">Nothing matches “${esc(input.value)}”. Try a company name or a job title.</p>`;
    input.setAttribute('aria-activedescendant', items.length ? `cmdk${at}` : '');
    $('.cmdk-item[aria-selected=true]', d)?.scrollIntoView({ block: 'nearest' });
  };
  d.addEventListener('input', () => { at = 0; findCompanies(input.value.trim().toLowerCase()); draw(); });
  d.addEventListener('click', e => { const b = e.target.closest('.cmdk-item'); if (b) run(items[+b.dataset.n]); });
  d.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % (items.length || 1); draw(); }
    if (e.key === 'Enter' && items[at]) { e.preventDefault(); run(items[at]); }
  });
  draw(); input.focus();
  jobs = await loadJobs(); if (d.open) draw();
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
