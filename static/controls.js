/* The controls a browser would otherwise draw its own way: dropdowns, and the questions a page asks before it does
   something that can't be undone.

   Every <select> gets a button and a list in the site's own design. The <select> stays in the page, out of sight, and
   stays the truth: forms send it, code reads and sets its value, and picking from the list fires its change event. */
(() => {
const OO = window.OO ||= {};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const CHEV = '<svg class="sel-chev" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5"/></svg>';
const TICK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 8.5 3.4 3.4L13 4.8"/></svg>';

/* ---------- a modal: focus stays inside while it's open and goes back where it was; Esc closes it, and so does a click
   outside when opts.light is set. d.dismiss() closes it with its exit animation. ---------- */
OO.dialog = (html, opts = {}) => {
  const d = document.createElement('dialog');
  d.className = 'dlg' + (opts.cls ? ' ' + opts.cls : ''); if (opts.id) d.id = opts.id; if (opts.label) d.setAttribute('aria-label', opts.label);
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

// OO.ask({ title, text, ok, danger }) → true or false. With opts.number, a field: → the number, or null.
OO.ask = ({ title, text = '', ok = 'OK', cancel = 'Cancel', danger = false, number }) => new Promise(done => {
  const field = number === undefined ? '' : `<input class="input" type="number" min="1" max="999" inputmode="numeric" value="${esc(number)}" aria-label="${esc(title)}" required>`;
  const d = OO.dialog(`<form class="ask" method="dialog"><h2>${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ''}${field}
    <div class="ask-acts"><button type="button" class="btn ghost" data-no>${esc(cancel)}</button><button type="submit" class="btn primary${danger ? ' danger' : ''}">${esc(ok)}</button></div></form>`,
    { light: true, label: title, cls: 'dlg-ask' });
  let answer = number === undefined ? false : null;
  d.querySelector('[data-no]').onclick = () => d.dismiss();
  d.querySelector('form').onsubmit = e => {
    e.preventDefault();
    answer = number === undefined ? true : Math.round(+d.querySelector('input').value) || null;
    d.dismiss();
  };
  d.addEventListener('close', () => done(answer));
  const first = d.querySelector(number === undefined ? (danger ? '[data-no]' : '[type=submit]') : 'input');
  first.focus(); first.select?.();
});

/* ---------- dropdowns ---------- */
let open = null, uid = 0;   // the one list that's open: { sel, btn, list, at, close }
const native = k => Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, k);
const VALUE = native('value'), INDEX = native('selectedIndex');
const nameOf = sel => sel.getAttribute('aria-label') || [...(sel.labels || [])].map(l => (l.querySelector('span') || l).textContent.trim())[0] || '';

function dress(sel) {
  if (sel.dataset.dressed || sel.multiple) return;
  sel.dataset.dressed = 1;
  const box = document.createElement('span'), btn = document.createElement('button');
  box.className = 'sel'; if (sel.id) box.dataset.for = sel.id;
  for (const c of sel.classList) if (c !== 'input') box.classList.add('sel-' + c);
  Object.assign(btn, { type: 'button', className: 'sel-btn input' });
  for (const [k, v] of Object.entries({ role: 'combobox', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' })) btn.setAttribute(k, v);
  btn.innerHTML = `<span class="sel-now"></span>${CHEV}`;
  sel.replaceWith(box); box.append(btn, sel);
  sel.classList.add('sel-native'); sel.tabIndex = -1; sel.setAttribute('aria-hidden', 'true');

  const sync = () => {
    const o = sel.options[INDEX.get.call(sel)];
    btn.firstChild.textContent = o ? o.textContent : '';
    btn.classList.toggle('empty', !o || !o.value);   // a prompt ("Add a city…"), not an answer
    btn.disabled = sel.disabled;
    const n = nameOf(sel); if (n) btn.setAttribute('aria-label', `${n}: ${btn.firstChild.textContent}`);
    if (open?.sel === sel) open.fill();
  };
  // code that sets the value sees the button follow
  for (const [k, d] of [['value', VALUE], ['selectedIndex', INDEX]]) {
    Object.defineProperty(sel, k, { configurable: true, get() { return d.get.call(this); }, set(v) { d.set.call(this, v); sync(); } });
  }
  new MutationObserver(sync).observe(sel, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'selected'] });
  sel.addEventListener('change', sync);
  sel.addEventListener('focus', () => btn.focus());          // its label was pressed
  sel.form?.addEventListener('reset', () => setTimeout(sync));
  btn.addEventListener('click', () => (open?.sel === sel ? open.close() : show(sel, btn)));
  btn.addEventListener('keydown', e => keys(e, sel, btn));
  btn.addEventListener('blur', () => setTimeout(() => { if (open?.sel === sel && document.activeElement !== btn) open.close(); }));
  sync();
}

function show(sel, btn, first) {
  open?.close();
  if (sel.disabled) return;
  const id = 'sel' + (++uid), sheet = matchMedia('(max-width:640px)').matches, name = nameOf(sel);
  const pop = document.createElement('div');
  pop.className = 'sel-pop' + (sheet ? ' foot' : '');
  pop.innerHTML = `${sheet && name ? `<p class="sel-name">${esc(name)}</p>` : ''}<ul class="sel-list" id="${id}" role="listbox"${name ? ` aria-label="${esc(name)}"` : ''}></ul>`;
  const back = sheet ? Object.assign(document.createElement('div'), { className: 'sel-back' }) : null;
  const home = btn.closest('dialog[open]') || document.body;  // a modal dialog covers everything outside it
  home.append(...(back ? [back, pop] : [pop]));
  const list = pop.querySelector('ul');
  const o = open = { sel, btn, list, at: Math.max(0, first ?? INDEX.get.call(sel)), typed: '', typedAt: 0 };
  o.fill = () => {
    let group = null;
    list.innerHTML = [...sel.options].map((x, i) => {
      const g = x.parentElement.tagName === 'OPTGROUP' ? x.parentElement.label : null, head = g && g !== group ? `<li class="sel-group" role="presentation">${esc(g)}</li>` : '';
      group = g;
      return `${head}<li role="option" id="${id}-${i}" data-i="${i}" aria-selected="${i === INDEX.get.call(sel)}"${x.disabled ? ' aria-disabled="true"' : ''}><span>${esc(x.textContent)}</span>${x.dataset.n ? `<small>${esc(x.dataset.n)}</small>` : ''}${TICK}</li>`;
    }).join('');
    o.mark(Math.min(o.at, sel.options.length - 1));
  };
  o.mark = (i, scroll = true) => {
    o.at = i;
    for (const li of list.querySelectorAll('.at')) li.classList.remove('at');
    const li = list.querySelector(`[data-i="${i}"]`);
    li?.classList.add('at'); if (scroll) li?.scrollIntoView({ block: 'nearest' });
    li ? btn.setAttribute('aria-activedescendant', li.id) : btn.removeAttribute('aria-activedescendant');
  };
  const place = () => {
    if (sheet) return;
    const r = btn.getBoundingClientRect(), under = innerHeight - r.bottom - 16, over = r.top - 16, want = Math.min(pop.scrollHeight, 380);
    const up = under < Math.min(want, 220) && over > under;
    pop.classList.toggle('up', up);
    pop.style.maxHeight = Math.min(380, up ? over : under) + 'px';
    pop.style.minWidth = r.width + 'px';
    const w = pop.offsetWidth, left = r.left + r.width / 2 > innerWidth * .6 ? r.right - w : r.left;  // on the right of the page, right edges line up
    pop.style.left = Math.max(12, Math.min(left, innerWidth - w - 12)) + 'px';
    pop.style.top = up ? 'auto' : r.bottom + 6 + 'px';
    pop.style.bottom = up ? innerHeight - r.top + 6 + 'px' : 'auto';
  };
  const away = e => { if (!pop.contains(e.target) && !btn.contains(e.target)) o.close(); };
  const scrolled = e => { if (!pop.contains(e.target)) o.close(); };
  o.close = () => {
    if (open === o) open = null;
    btn.setAttribute('aria-expanded', 'false'); btn.removeAttribute('aria-activedescendant'); btn.removeAttribute('aria-controls');
    removeEventListener('pointerdown', away, true); removeEventListener('scroll', scrolled, true); removeEventListener('resize', o.close);
    pop.remove(); back?.remove();
  };
  o.pick = i => {
    const x = sel.options[i]; if (!x || x.disabled) return;
    const same = i === INDEX.get.call(sel);
    o.close(); btn.focus({ preventScroll: true });
    if (same) return;
    sel.selectedIndex = i;
    for (const t of ['input', 'change']) sel.dispatchEvent(new Event(t, { bubbles: true }));
  };
  pop.addEventListener('pointerdown', e => e.preventDefault());   // the button keeps the focus
  pop.addEventListener('mousedown', e => e.preventDefault());
  pop.addEventListener('click', e => { e.stopPropagation(); const li = e.target.closest('[data-i]'); if (li) o.pick(+li.dataset.i); });
  pop.addEventListener('pointermove', e => { const li = e.target.closest('[data-i]'); if (li && +li.dataset.i !== o.at) o.mark(+li.dataset.i, false); });
  addEventListener('pointerdown', away, true); addEventListener('scroll', scrolled, true); addEventListener('resize', o.close);
  btn.setAttribute('aria-expanded', 'true'); btn.setAttribute('aria-controls', id);
  o.fill(); place(); o.mark(o.at);
}

function keys(e, sel, btn) {
  if (e.ctrlKey || e.metaKey || e.altKey && !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
  const on = open?.sel === sel ? open : null, last = sel.options.length - 1;
  const step = (from, by) => { let i = from; do { i += by; } while (sel.options[i]?.disabled); return sel.options[i] ? i : from; };
  const eat = () => { e.preventDefault(); e.stopPropagation(); };  // so a page's own keys, or a dialog's Esc, don't answer too
  if (!on) {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { eat(); return show(sel, btn); }
  } else {
    if (e.key === 'Escape') { eat(); return on.close(); }
    if (e.key === 'Tab') return on.close();
    if (e.key === 'Enter' || (e.key === ' ' && !(on.typed && e.timeStamp - on.typedAt < 700))) { eat(); return on.pick(on.at); }
    const to = { ArrowDown: () => step(on.at, 1), ArrowUp: () => step(on.at, -1), Home: () => step(-1, 1), End: () => step(last + 1, -1),
                 PageDown: () => Math.min(last, on.at + 8), PageUp: () => Math.max(0, on.at - 8) }[e.key];
    if (to) { eat(); return on.mark(to()); }
  }
  if (e.key.length === 1 && /\S| /.test(e.key)) {   // typing a name goes to it
    eat();
    if (!on) show(sel, btn);
    const o = open; if (!o) return;
    o.typed = e.timeStamp - o.typedAt < 700 ? o.typed + e.key.toLowerCase() : e.key.toLowerCase(); o.typedAt = e.timeStamp;
    const all = [...sel.options].map(x => x.textContent.trim().toLowerCase());
    const from = o.typed.length > 1 ? o.at : o.at + 1, hit = [...all.keys()].map(k => (k + from) % all.length).find(i => all[i].startsWith(o.typed));
    if (hit !== undefined) o.mark(hit);
  }
}

const dressAll = () => { for (const s of document.querySelectorAll('select:not([data-dressed])')) dress(s); if (open && !open.btn.isConnected) open.close(); };
dressAll();
new MutationObserver(dressAll).observe(document.body, { childList: true, subtree: true });
})();
