/* Section-to-section scrolling for the landing page. A push of the mouse wheel, a swipe of a trackpad or a press of an
   arrow key (Page Down, Space) glides the page to the next stop, and it settles there: the story's chapters and each
   section after them. A section taller than the screen gets stops down through it, so nothing is skipped.

   One push moves one stop: the notches of one turn of the wheel, or a swipe and all of its coasting, never take two.
   Keep pushing (the wheel still turning, a new swipe, a second turn, a key held down) and the page goes on to the next
   stop as the glide comes in to land, at the speed it is already moving, so it never stalls between them. A trackpad's
   coasting dies away, which is how it is told apart from a push. Turning the other way turns back straight away.

   Glide.mount({ stops }) starts it and returns { stop(), to(y), toEl(el) }. stops() lists the scroll positions to stop
   at (any order; recomputed on every move, so sections that grow, like an opened question, are taken into account).
   Only for a mouse or trackpad: touch screens keep their own scrolling (landing.js snaps the story there with CSS), and
   reduced motion keeps the browser's (it isn't mounted). Text fields, dialogs and the Ctrl/⌘ shortcuts are left alone. */
(() => {
  // cubic-bezier(x1, y1, x2, y2), solved for y at x
  function bezier(x1, y1, x2, y2) {
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const X = t => ((ax * t + bx) * t + cx) * t, Y = t => ((ay * t + by) * t + cy) * t, dX = t => (3 * ax * t + 2 * bx) * t + cx;
    return x => {
      if (x <= 0) return 0; if (x >= 1) return 1;
      let t = x;
      for (let i = 0; i < 8; i++) { const e = X(t) - x, d = dX(t); if (Math.abs(e) < 1e-6 || !d) break; t -= e / d; }
      return Y(Math.min(1, Math.max(0, t)));
    };
  }
  // moves off with the gesture, then a long, soft landing on the stop
  const ease = bezier(.3, .05, .08, 1);
  // the calm glide (opts.calm: the story, where the whole 3D scene moves with the page): eases in and out, at well under
  // half the top speed, so a chapter turns over rather than whips past
  const calmEase = bezier(.37, 0, .4, 1);
  // the speed a glide takes over with, fading out over its first third: leaves at slope 1, ends at 0
  const carry = u => u * Math.pow(1 - u, 6);

  function mount({ stops, calm }) {
    const max = () => Math.max(0, document.documentElement.scrollHeight - innerHeight);
    const busy = () => document.querySelector('dialog[open], .modal:not([hidden]), .nav-sheet:not([hidden])');
    let anim = null, raf = 0, restI = -1;
    /* Wheel input, read as pushes. A push starts after a pause, on a change of direction, or when input rises again out
       of a coast (a new swipe); it runs on through its coast. recent: the latest event sizes; peak: the push's largest;
       floor: its smallest since that peak; fresh: the push hasn't moved the page yet; acc: what it has added up to. */
    const PAUSE = 200;
    const recent = [];
    let lastT = -Infinity, lastDir = 0, acc = 0, peak = 0, floor = Infinity, fresh = false;
    const mean = n => { const k = Math.min(n, recent.length); let t = 0; for (let i = recent.length - k; i < recent.length; i++) t += recent[i]; return k ? t / k : 0; };

    const list = () => [...new Set(stops().map(y => Math.round(Math.max(0, Math.min(max(), y)))))].sort((a, b) => a - b);
    // a box under the pointer that scrolls on its own, and can still go that way, keeps the wheel
    function scrollsInside(el, dy) {
      for (; el && el.nodeType === 1 && el !== document.body && el !== document.documentElement; el = el.parentElement) {
        if (el.matches?.('textarea, select')) return true;
        if (el.scrollHeight <= el.clientHeight + 1) continue;
        const oy = getComputedStyle(el).overflowY;
        if (oy !== 'auto' && oy !== 'scroll') continue;
        if (dy > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0) return true;
      }
      return false;
    }
    // where a glide has the page at a moment: the eased move, plus the speed it took over with, fading out
    const posAt = (a, now) => {
      const u = Math.min(1, Math.max(0, (now - a.t0) / a.dur));
      return a.from + (a.to - a.from) * a.ease(u) + a.v0 * a.dur * carry(u);
    };
    const progress = now => (anim ? (now - anim.t0) / anim.dur : 1);
    function to(y, dur) {
      y = Math.round(Math.max(0, Math.min(max(), y)));
      const from = scrollY, now = performance.now();
      // taking over from a glide under way: start at the speed the page is moving (a little of it when turning back)
      let v0 = anim ? (posAt(anim, now) - posAt(anim, now - 16)) / 16 : 0;
      if (Math.sign(v0) !== Math.sign(y - from)) v0 *= .3;
      cancelAnimationFrame(raf);
      if (Math.abs(y - from) < 2) { anim = null; return; }
      const dist = Math.min(2.4, Math.abs(y - from) / innerHeight), slow = !!calm?.(from, y);
      anim = { from, to: y, v0, t0: now, ease: slow ? calmEase : ease, dir: Math.sign(y - from),
               dur: dur ?? (slow ? 1450 + 250 * dist : Math.min(1500, 940 + 230 * dist)) };
      raf = requestAnimationFrame(step);
    }
    function step(now) {
      if (!anim) return;
      scrollTo(0, posAt(anim, now));
      if (now - anim.t0 < anim.dur) raf = requestAnimationFrame(step);
      else {
        const el = anim.el; restI = list().indexOf(anim.to); anim = null;
        // headed for an element whose place moved on the way (fonts, images, a page still drawing): finish the move
        const off = el?.isConnected ? Math.round(el.getBoundingClientRect().top) : 0;
        if (Math.abs(off) > 2 && Math.abs(off) < innerHeight * 3) to(scrollY + off, 320);
      }
    }
    // the next stop that way: past the stop already headed for when going on the same way, else from here
    function next(dir) {
      const ys = list(), at = anim && anim.dir === dir ? anim.to : scrollY;
      if (dir > 0) return ys.find(y => y > at + 3) ?? max();
      for (let i = ys.length - 1; i >= 0; i--) if (ys[i] < at - 3) return ys[i];
      return 0;
    }
    const go = dir => to(next(dir));

    function onWheel(e) {
      if (e.ctrlKey || e.defaultPrevented || busy()) return;   // pinch zoom, or a dialog or menu is open
      const dy = e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? innerHeight : 1);
      if (Math.abs(e.deltaX) > Math.abs(dy) || scrollsInside(e.target, dy)) return;
      e.preventDefault();
      const dir = Math.sign(dy), size = Math.abs(dy), t = e.timeStamp || performance.now();
      if (!dir) return;
      let start = t - lastT > PAUSE || dir !== lastDir;
      lastT = t; lastDir = dir;
      if (start) recent.length = 0;
      recent.push(size); if (recent.length > 12) recent.shift();
      // rising again out of a coast: a new swipe (a coast only dies away, give or take a pixel)
      if (!start && recent.length >= 3 && mean(3) > Math.max(floor * 2, floor + 10)) start = true;
      if (start) { peak = 0; floor = Infinity; acc = 0; fresh = true; }
      if (size >= peak) peak = floor = size; else floor = Math.min(floor, size);
      acc += dy;
      if (Math.abs(acc) < 12) return;   // a nudge, or a trickle at the end of a coast
      // Holding up: a wheel turning at a steady rate, or a hand still moving on the trackpad. A coast falls away from
      // its peak and never holds up, so the push that set a glide off can't carry the page past the next stop.
      const steady = mean(8) >= peak * .8;
      if (!fresh && !steady) return;
      if (anim && anim.dir === dir) {
        // Going on the same way: a new push once the glide is under way, a steady one as it comes in to land. Either
        // way the next stop is taken at the speed the page is already moving.
        if (progress(performance.now()) < (fresh ? .2 : .55)) return;
      }
      acc = 0; fresh = false;
      go(dir);
    }
    function onKey(e) {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || busy()) return;
      const t = e.target;
      if (t.closest?.('input, textarea, select, [contenteditable]')) return;
      let dir = 0;
      if (e.key === 'ArrowDown' || e.key === 'PageDown') dir = 1;
      else if (e.key === 'ArrowUp' || e.key === 'PageUp') dir = -1;
      else if (e.key === ' ' && !t.closest?.('button, a, summary, [role="button"]')) dir = e.shiftKey ? -1 : 1;
      else if (e.key === 'Home') { e.preventDefault(); to(0); return; }
      else if (e.key === 'End') { e.preventDefault(); to(max()); return; }
      if (!dir) return;
      e.preventDefault();
      if (e.repeat && anim && progress(performance.now()) < .55) return;   // held: on to the next as each glide lands
      go(dir);
    }
    // a hand on the page (a scrollbar drag, a touch) takes over from a glide
    const cancel = e => {
      if (e.target.closest?.('a, button, input, summary, canvas')) return;
      restI = -1;
      if (anim) { cancelAnimationFrame(raf); anim = null; }
    };
    // after a resize, a page resting on a stop stays on that stop, wherever it has moved to
    let rt = 0;
    const onResize = () => {
      clearTimeout(rt);
      rt = setTimeout(() => { if (!anim && restI >= 0) { const y = list()[restI]; if (y != null) scrollTo(0, y); } }, 160);
    };
    addEventListener('wheel', onWheel, { passive: false });
    addEventListener('keydown', onKey);
    addEventListener('pointerdown', cancel, { passive: true });
    addEventListener('resize', onResize);
    return {
      to: y => to(y),
      toEl: el => { if (!el) return; to(el.getBoundingClientRect().top + scrollY); if (anim) anim.el = el; },
      stop() {
        cancelAnimationFrame(raf); anim = null; clearTimeout(rt);
        removeEventListener('wheel', onWheel); removeEventListener('keydown', onKey);
        removeEventListener('pointerdown', cancel); removeEventListener('resize', onResize);
      },
    };
  }
  window.Glide = { mount };
})();
