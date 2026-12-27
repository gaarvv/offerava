/* The search: a visa page that opens out of the Search button and takes the whole screen.

   Before anything is typed it's covered in the H-1B stamps of companies hiring today; pressing one searches for that
   company. What's typed is set as large as the screen allows. Under it, today's openings (/api/find), each opening in
   place into a slip with its facts and the way to apply, and beside them the companies of that name (/api/companies,
   which knows every US employer USCIS has approved an H-1B for). Ctrl/⌘ K or / opens it anywhere. */
(() => {
const OO = window.OO;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtN = n => Number(n || 0).toLocaleString('en-US');
const many = (n, one, more = one + 's') => `${fmtN(n)} ${+n === 1 ? one : more}`;
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
const get = url => fetch(url, { credentials: 'same-origin' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
const ago = d => { const n = Math.round((Date.now() - new Date(d)) / 864e5); return !d ? '' : n < 1 ? 'today' : n === 1 ? 'yesterday' : n < 45 ? `${n} days ago` : `${Math.round(n / 30)} months ago`; };
const years = j => j.min_years > 0 ? `${j.min_years}+ years` : j.level === 'intern' ? 'Internship' : j.level === 'fresher' || j.min_years === 0 ? 'New grads welcome' : 'Not stated';
const VISA = { yes: 'Says it sponsors', no: 'Says it won’t sponsor', citizen: 'Citizens or green card holders only' };
const tone = s => (s >= 70 ? 'hi' : s >= 50 ? 'mid' : 'lo');
const logo = (name, domain) => window.OO_logoHTML ? window.OO_logoHTML(name, false, domain) : '';
const coHref = name => `/companies?q=${encodeURIComponent(name)}&co=${encodeURIComponent(name)}`;
const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m20.5 20.5-5-5"/></svg>';
const CHEV = '<svg class="sx-chev" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5"/></svg>';

const PAGES = [['/my-jobs', 'My jobs'], ['/companies', 'Companies'], ['/start', 'Score my resume'], ['/start?step=role', 'Change my job search'],
  ['/builder', 'Resume builder'], ['/resumes', 'AI resumes'], ['/tracker', 'Application tracker'], ['/#pricing', 'Pricing'], ['/#faq', 'Questions'],
  ['/billing', 'Billing'], ['/settings', 'Settings and account']];
const NARROW = [['newgrad', 'New grads welcome'], ['remote', 'Remote'], ['visa', 'Doesn’t rule out visas'], ['record', 'Has sponsored H-1Bs']];

// The stamps to start from: companies with openings today and new H-1Bs on record. Asked for once, as the pointer
// reaches the button.
let wallAsk = null;
const wall = () => wallAsk ||= get('/api/companies?limit=90&hiring=true').then(r => {
  const c = (r?.companies || []).filter(x => x.h1b?.new > 0);
  if (!c.length) wallAsk = null;
  return c;
});
// The visitor's own scores, when they have a resume with us: each opening here carries the same number as in My jobs.
let mineAsk = null;
const mine = () => mineAsk ||= !store.get('oo.resume', false) ? Promise.resolve(new Map())
  : Promise.resolve(OO.results?.() || get('/api/results')).then(r => new Map((r?.jobs || []).map(j => [j.key, j.score])));
addEventListener('oo:route', () => { mineAsk = null; });

let up = null;       // the open search
let ownBack = false; // the history step being taken is ours, taken on closing

function openSearch(text = '') {
  if (up) { if (text) up.look(text); return; }
  const r = btn.getBoundingClientRect(), seen = r.width > 0;
  const d = document.createElement('dialog');
  d.id = 'sx'; d.setAttribute('aria-label', 'Search');
  // it grows out of the button
  for (const [k, v] of Object.entries(seen ? { t: r.top, r: innerWidth - r.right, b: innerHeight - r.bottom, l: r.left } : { t: 0, r: 0, b: innerHeight, l: 0 })) d.style.setProperty(`--from-${k}`, `${Math.round(v)}px`);
  const waves = window.Stamp ? `<svg class="sx-waves" viewBox="0 0 1200 800" preserveAspectRatio="none" aria-hidden="true"><path d="${Stamp.waves({ w: 1200, h: 800, lines: 34, amp: 54, seed: 2.1, cycles: 1.7 })}" fill="none" stroke="currentColor" vector-effect="non-scaling-stroke"/></svg>` : '';
  d.innerHTML = `${waves}
    <header class="sx-head">
      <div class="sx-field"><input id="sxq" type="text" inputmode="search" enterkeyhint="search" placeholder="Who’s hiring?" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Search jobs and companies" aria-describedby="sxSay"><span class="sx-ghost" aria-hidden="true"></span></div>
      <button type="button" class="sx-close"><span>Close</span><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m3.5 3.5 9 9m0-9-9 9"/></svg></button>
      <div class="sx-line"><i></i></div>
      <p class="sx-say" id="sxSay"></p>
    </header>
    <div class="sx-body" tabindex="-1"></div>`;
  document.body.append(d);
  d.showModal();
  history.pushState({ search: 1 }, '', location.href);  // so Back closes the search, not the page under it

  const input = $('#sxq', d), body = $('.sx-body', d), say = $('.sx-say', d), ghost = $('.sx-ghost', d);
  const on = new Set();              // the narrowing buttons that are pressed
  let q = '', seq = 0, timer = 0, jobs = [], openings = 0, cos = null, asked = '', loading = false, enter = false, scores = new Map(), last = '';

  /* ---- the words, as large as they fit ---- */
  const fit = () => {
    const word = input.value || input.placeholder, tight = d.classList.contains('tight');
    ghost.textContent = word;
    const room = input.clientWidth - 4, full = ghost.offsetWidth || 1, phone = innerWidth <= 640;
    const max = tight ? (phone ? 30 : 42) : q.length > 1 ? (phone ? 44 : 84) : phone ? 58 : Math.min(148, innerWidth * .11);
    input.style.fontSize = Math.max(phone ? 26 : 34, Math.min(max, 100 * room / full)).toFixed(1) + 'px';
  };

  /* ---- before anything is typed: the stamps ---- */
  const HINT = 'Type a company, a job title, a skill or a city. Or press a stamp.';
  const drawWall = async () => {
    d.classList.remove('found', 'tight');
    const past = store.get('oo.looked', []);
    say.innerHTML = HINT;
    body.innerHTML = `${past.length ? `<p class="sx-past">You looked for ${past.map(x => `<button type="button" data-look="${esc(x)}">${esc(x)}</button>`).join('')}</p>` : ''}<div class="sx-wall"></div>`;
    const cs = await wall();
    const el = $('.sx-wall', d); if (!el || el.firstChild) return;
    const cols = Math.max(2, Math.floor(innerWidth / (innerWidth <= 640 ? 150 : 186))), rows = Math.ceil((innerHeight * .8) / (innerWidth <= 640 ? 112 : 136));
    el.style.setProperty('--cols', cols);
    el.innerHTML = cs.slice(0, cols * rows).map((c, i) => {
      const h = Stamp.hash(c.name);
      return `<button type="button" class="sx-stamp" data-look="${esc(c.name)}" data-i="${i}" style="--turn:${h % 27 - 13}deg;--dx:${h % 23 - 11}px;--dy:${(h >>> 5) % 25 - 12}px;--k:${(.96 + (h >>> 9) % 22 / 100).toFixed(2)};--d:${(reduce ? 0 : 240 + (h % 11) * 34 + Math.floor(i / cols) * 46)}ms">${Stamp.svg(c)}</button>`;
    }).join('');
    const tell = e => { const b = e.target.closest?.('.sx-stamp'); const c = b && cs[+b.dataset.i];
      say.innerHTML = c ? `<b>${esc(c.name)}</b> has ${many(c.jobs, 'job')} open and ${many(c.h1b.new, 'new H-1B')} approved in FY${c.h1b.fy}.` : HINT; };
    el.onpointerover = el.onfocusin = tell;
    el.onpointerleave = el.onfocusout = () => { say.innerHTML = HINT; };
  };

  /* ---- results ---- */
  const jobHTML = j => {
    const s = scores.get(j.key);
    return `<li class="sx-job"><button type="button" class="sx-row" aria-expanded="false" data-k="${esc(j.key)}">
      ${logo(j.company, j.domain)}<span class="sx-what"><b>${esc(j.title)}</b><span>${esc(j.company)}${j.where ? `, ${esc(j.where)}` : ''}${j.places > 1 ? ` and ${many(j.places - 1, 'more place')}` : ''}</span></span>
      <span class="sx-side">${j.sponsor === 'no' || j.sponsor === 'citizen' ? '<span class="sx-no">Won’t sponsor</span>' : years(j) === 'New grads welcome' ? 'New grads welcome' : j.salary ? esc(j.salary) : ''}<small>${esc(ago(j.posted))}</small></span>
      ${s != null ? `<span class="sx-score tone-${tone(s)}" title="Your score out of 100">${s}</span>` : ''}${CHEV}</button><div class="sx-slip" hidden></div></li>`;
  };
  const coLine = c => c.jobs ? `${many(c.jobs, 'job')} open` : c.city ? `${c.city}, ${c.state}` : 'No openings right now';
  // Beside the openings when what's typed is a company's name, or there's nothing else to show: not for a job title that
  // a small firm happens to have in its name.
  const hasCos = () => { const a = cos?.companies?.[0]; return !!a && (!openings || a.name.toLowerCase().startsWith(q.toLowerCase())); };
  const cosHTML = () => {
    if (!hasCos()) return '';
    const [a, ...rest] = cos.companies.slice(0, 7), more = cos.matched - 1 - rest.length;
    const href = c => (c.jobs ? coHref(c.name) : `/companies?q=${encodeURIComponent(c.name)}`);
    const rec = c => (c.h1b?.new > 0 ? `${many(c.h1b.new, 'new H-1B')} in FY${c.h1b.fy}` : c.h1b?.cont ? 'Extensions only' : 'No H-1B record found');
    return `<aside class="sx-cos" aria-label="Companies"><a class="sx-lead" href="${esc(href(a))}">${window.Stamp && a.h1b?.new > 0 ? Stamp.svg(a) : ''}
        <b>${esc(a.name)}</b><span>${esc(coLine(a))}</span><span class="sx-go">${a.jobs ? `See ${a.jobs === 1 ? 'the job' : `its ${fmtN(a.jobs)} jobs`}` : 'Open in Companies'}</span></a>
      ${rest.length ? `<ul>${rest.map(c => `<li><a class="sx-co" href="${esc(href(c))}"><b>${esc(c.name)}</b><span>${esc(coLine(c))}</span><small>${esc(rec(c))}</small></a></li>`).join('')}</ul>` : ''}
      ${more > 0 ? `<a class="sx-all" href="/companies?q=${encodeURIComponent(q)}">All ${fmtN(cos.matched)} companies named like this</a>` : ''}</aside>`;
  };
  const TRY = ['Data engineer', 'New grad', 'Python in Austin', 'Stripe'];
  const drawFound = () => {
    if (q.length < 2) return;
    d.classList.add('found');
    const pages = PAGES.filter(p => p[1].toLowerCase().split(' ').some(w => w.startsWith(q.toLowerCase())) || p[1].toLowerCase().startsWith(q.toLowerCase()));
    say.innerHTML = openings ? `<b>${fmtN(openings)}</b> ${openings === 1 ? 'opening' : 'openings'} today` : on.size ? 'Nothing open today with all of these on.' : `Nothing open today mentions “${esc(q)}”.`;
    const lone = !openings && !on.size && hasCos() && !cos.companies[0].jobs ? cos.companies[0] : null;  // a company we know, whose jobs we don't read
    if (lone) say.innerHTML = `We don’t read the openings at <b>${esc(lone.name)}</b>, but USCIS has its H-1B record.`;
    body.innerHTML = `<div class="sx-narrow" role="group" aria-label="Narrow it down"${openings || on.size ? '' : ' hidden'}>${NARROW.map(([k, t]) => `<button type="button" data-on="${k}" aria-pressed="${on.has(k)}">${t}</button>`).join('')}</div>
      ${pages.length ? `<p class="sx-pages">Go to ${pages.map(([h, t]) => `<a class="sx-page" href="${h}">${esc(t)}</a>`).join('')}</p>` : ''}
      <div class="sx-cols${hasCos() ? '' : ' alone'}"><div><ul class="sx-jobs">${jobs.map(jobHTML).join('')}</ul>${jobs.length < openings ? '<div class="sx-more" aria-hidden="true"></div>'
        : jobs.length ? '' : lone ? `<div class="sx-none"><p>It may well be hiring: look on its own site, and ask its recruiter about sponsorship before you interview.</p>
          <a class="btn" href="https://www.google.com/search?q=${encodeURIComponent([lone.trade || lone.name, lone.city, 'careers'].filter(Boolean).join(' '))}" target="_blank" rel="noopener">Find its careers page</a></div>`
        : `<div class="sx-none"><p>Check the spelling, or try something broader.</p>${TRY.map(x => `<button type="button" class="btn" data-look="${x}">${x}</button>`).join('')}</div>`}</div>${cosHTML()}</div>`;
    watchEnd();
  };
  const url = from => `/api/find?q=${encodeURIComponent(q)}&offset=${from}${[...on].map(k => `&${k}=true`).join('')}`;
  const ends = new IntersectionObserver(async es => {   // more, a screen before it's needed
    if (loading || !es.some(e => e.isIntersecting)) return;
    loading = true;
    const my = seq, r = await get(url(jobs.length));
    loading = false;
    if (my !== seq || !up) return;
    const fresh = (r?.jobs || []).filter(j => !jobs.some(x => x.key === j.key));
    if (!r || !fresh.length) return $('.sx-more', d)?.remove();
    jobs.push(...fresh);
    $('.sx-jobs', d).insertAdjacentHTML('beforeend', fresh.map(jobHTML).join(''));
    if (jobs.length >= openings) $('.sx-more', d)?.remove(); else watchEnd();
  }, { root: body, rootMargin: '700px' });
  const watchEnd = () => { ends.disconnect(); const el = $('.sx-more', d); if (el) ends.observe(el); };

  const ask = async () => {
    const my = ++seq, text = q;
    d.classList.add('busy');
    const [f, c] = await Promise.all([get(url(0)), asked === text ? cos : get(`/api/companies?q=${encodeURIComponent(text)}&limit=7`)]);
    if (my !== seq || !up) return;
    d.classList.remove('busy');
    if (!f && !c) { say.textContent = 'The search didn’t answer. Check your connection and type again.'; return; }
    jobs = f?.jobs || []; openings = f?.openings || 0; cos = c; asked = text;
    body.scrollTop = 0; d.classList.remove('tight');
    drawFound(); fit();
    if (enter) { enter = false; const first = $('.sx-row, .sx-lead, .sx-page', body); first?.focus(); if (first?.matches('.sx-row')) first.click(); }
  };
  const typed = now => {
    const was = q; q = input.value.trim(); fit();
    clearTimeout(timer);
    if (q.length < 2) { seq++; d.classList.remove('busy'); if (was.length >= 2) drawWall(); return; }
    timer = setTimeout(ask, now ? 0 : 130);
  };
  const look = text => { input.value = text; input.focus(); typed(true); };
  const remember = () => { if (q.length > 1 && q !== last) { last = q; store.set('oo.looked', [q, ...store.get('oo.looked', []).filter(x => x.toLowerCase() !== q.toLowerCase())].slice(0, 5)); } };

  /* ---- a row opens into its slip ---- */
  const slip = async row => {
    const li = row.parentElement, box = $('.sx-slip', li), j = jobs.find(x => x.key === row.dataset.k), opening = row.getAttribute('aria-expanded') !== 'true';
    for (const r of $$('.sx-row[aria-expanded=true]', body)) { r.setAttribute('aria-expanded', 'false'); r.nextElementSibling.hidden = true; }
    if (!opening) return;
    remember();
    row.setAttribute('aria-expanded', 'true'); box.hidden = false;
    const s = scores.get(j.key), site = /^https?:\/\//.test(j.url || '') ? j.url : '';
    const facts = [['Where', j.where], ['Posted', ago(j.posted)], ['Experience', years(j)], ['Pay', j.salary || 'Not stated'], ['Visa', VISA[j.sponsor] || 'Doesn’t say']];
    box.innerHTML = `<dl>${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v || 'Not stated')}</dd></div>`).join('')}</dl>
      <div class="sx-paper"><div><p class="sx-quote" hidden></p>${j.skills?.length ? `<p class="sx-skills">Asks for ${j.skills.map(x => `<button type="button" data-look="${esc(x)}">${esc(x)}</button>`).join('')}</p>` : ''}
        <div class="sx-acts">${site ? `<a class="btn primary" href="${esc(site)}" target="_blank" rel="noopener">Apply on ${esc(j.company)}’s site</a>` : ''}
          <a class="btn" href="${s != null ? `/my-jobs?job=${encodeURIComponent(j.key)}` : '/start'}">${s != null ? `See why you score ${s}` : 'Score my resume against it'}</a>
          <a class="linkish" href="${esc(coHref(j.company))}">All jobs at ${esc(j.company)}</a></div></div>
        ${j.h1b?.new > 0 && window.Stamp ? Stamp.svg({ name: j.company, h1b: j.h1b }) : ''}</div>`;
    row.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    const more = await get(`/api/jobs/detail?key=${encodeURIComponent(j.key)}`);
    const p = $('.sx-quote', box); if (!more || !p) return;
    if (more.closed) { p.hidden = false; p.className = 'sx-quote gone'; p.textContent = 'This posting has just closed on the company’s site.'; $('.btn.primary', box)?.remove(); }
    else if (more.experience_line) { p.hidden = false; p.innerHTML = `The posting says: <mark>${esc(more.experience_line)}</mark>`; }
  };

  /* ---- leaving ---- */
  const shut = step => {   // step: also take back the history entry opened for the search
    if (!up) return;
    up = null; seq++; clearTimeout(timer); ends.disconnect(); remember();
    if (step) { ownBack = true; history.back(); }
    d.classList.add('shutting');
    setTimeout(() => { d.close(); d.remove(); if (seen) btn.focus({ preventScroll: true }); }, reduce ? 0 : 260);
  };
  up = { look, shut };

  d.addEventListener('cancel', e => { e.preventDefault(); shut(true); });
  input.addEventListener('input', () => typed());
  $('.sx-close', d).onclick = () => shut(true);
  d.addEventListener('click', e => {
    const w = e.target.closest('[data-look]'); if (w) return look(w.dataset.look);
    const n = e.target.closest('[data-on]');
    if (n) { on.has(n.dataset.on) ? on.delete(n.dataset.on) : on.add(n.dataset.on); n.setAttribute('aria-pressed', on.has(n.dataset.on)); return ask(); }
    const row = e.target.closest('.sx-row'); if (row) return slip(row);
    const a = e.target.closest('a[href]');
    if (a && !a.target && !(e.metaKey || e.ctrlKey || e.shiftKey)) {   // a page of ours takes the search's place in the history
      e.preventDefault(); e.stopPropagation();
      const to = a.getAttribute('href'); shut(false); OO.go(to, true);
    }
  });
  body.addEventListener('scroll', () => {   // reading: the words step back
    if (!d.classList.contains('found')) return;
    const t = d.classList.contains('tight');
    if (!t && body.scrollTop > 60) { d.classList.add('tight'); fit(); } else if (t && body.scrollTop < 4) { d.classList.remove('tight'); fit(); }
  }, { passive: true });
  d.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const at = document.activeElement;
    if (at === input && e.key === 'Enter') { e.preventDefault(); if (d.classList.contains('busy') || q !== asked) enter = true; else { const f = $('.sx-row, .sx-lead, .sx-page', body); f?.focus(); if (f?.matches('.sx-row')) f.click(); } return; }
    const inWall = at.classList?.contains('sx-stamp'), arrows = { ArrowDown: 1, ArrowUp: -1, ...(inWall ? { ArrowRight: 1, ArrowLeft: -1 } : {}) };
    if (e.key in arrows) {
      const all = $$('.sx-page, .sx-row, .sx-lead, .sx-co, .sx-stamp', body); if (!all.length) return;
      const cols = +$('.sx-wall', body)?.style.getPropertyValue('--cols') || 1, by = inWall && /Up|Down/.test(e.key) ? cols : 1;
      const i = all.indexOf(at.closest?.('.sx-job') ? $('.sx-row', at.closest('.sx-job')) : at), to = i + arrows[e.key] * by;
      if (at === input && e.key === 'ArrowUp') return;
      e.preventDefault();
      to < 0 ? input.focus() : all[Math.min(to, all.length - 1)]?.focus();
    } else if (at !== input && e.key.length === 1 && e.key !== ' ' && !at.closest?.('.sx-slip')) input.focus();  // keep typing from anywhere
  });
  const refit = () => fit(); addEventListener('resize', refit); d.addEventListener('close', () => removeEventListener('resize', refit));
  mine().then(m => { scores = m; if (up && jobs.length && m.size) drawFound(); });
  input.value = text; q = text.trim();
  fit(); document.fonts?.ready.then(() => up && fit());
  input.focus();
  if (q.length > 1) ask(); else drawWall();
}

// Back while it's open closes it; and the step back we take ourselves on closing isn't a page change.
addEventListener('popstate', e => {
  if (ownBack) { ownBack = false; e.stopImmediatePropagation(); return; }
  if (up) { e.stopImmediatePropagation(); up.shut(false); }
}, true);

const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'nav-search', innerHTML: `${ICON}<span>Search jobs and companies</span>` });
btn.setAttribute('aria-label', 'Search jobs and companies');
btn.setAttribute('aria-keyshortcuts', mac ? 'Meta+K' : 'Control+K');
btn.title = `Search (${mac ? '⌘' : 'Ctrl'} K)`;
btn.onclick = () => openSearch();
btn.addEventListener('pointerenter', wall, { once: true });
$('#navCta').before(btn);
OO.search = openSearch;

addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); up ? $('#sxq').focus() : openSearch(); }
  else if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.target.closest?.('input, textarea, select, [contenteditable]') && !$('dialog[open]')) { e.preventDefault(); openSearch(); }
});
document.addEventListener('click', e => { const b = e.target.closest?.('[data-findall]'); if (b) openSearch($('#q')?.value.trim() || ''); });
})();
