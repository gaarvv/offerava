/* UX layer: skill roadmap, drag-and-drop tracker, weekly goal. Talks to app.js only through the DOM. */
(() => {
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const view = $('#view');
const toast = m => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 2800); };
const celebrate = () => { if (!reduce) window.OO?.load('confetti').then(() => confetti({ particleCount: 140, spread: 80, origin: { y: .7 }, colors: ['#3b5bff', '#10163a', '#ffc6d5', '#0b6e46', '#ffe05c'] })).catch(() => {}); };
const dialog = OO.dialog;  // controls.js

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
    <p class="lead" style="margin-top:18px">Tip: build one small project, then add it under Projects in the resume builder so ATS picks up “${esc(skill)}”.</p>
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
    $('button', el).onclick = async () => { const v = await OO.ask({ title: 'How many applications is your goal?', number: g, ok: 'Set my goal' }); if (v > 0) { try { localStorage.setItem(GOAL_KEY, v); } catch {} goal(); } };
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

let tick;
new MutationObserver(() => { clearTimeout(tick); tick = setTimeout(() => { enhanceBoard(); }, 30); }).observe(view, { childList: true, subtree: true });
})();
