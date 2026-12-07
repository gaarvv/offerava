/* Section-to-section scrolling for the landing page. One turn of a mouse wheel, one swipe of a trackpad or one press of
   an arrow key (Page Down, Space) glides the page to the next stop, and it settles there: the story's chapters and each
   section after them. A section taller than the screen gets stops down through it, so nothing is skipped.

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

  function mount({ stops }) {
    const max = () => Math.max(0, document.documentElement.scrollHeight - innerHeight);
    const busy = () => document.querySelector('dialog[open], .modal:not([hidden]), .nav-sheet:not([hidden])');
    let anim = null, raf = 0, restI = -1;
    // wheel input: when the last event came, the way the current gesture went (0: none), and what has built up so far
    const QUIET = 250;
    let lastT = -Infinity, gestureDir = 0, acc = 0;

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
    function to(y, dur) {
      y = Math.round(Math.max(0, Math.min(max(), y)));
      const from = scrollY;
      cancelAnimationFrame(raf);
      if (Math.abs(y - from) < 2) { anim = null; return; }
      const dist = Math.abs(y - from) / innerHeight;
      anim = { from, to: y, t0: performance.now(), dur: dur ?? Math.min(1700, 1050 + 280 * Math.min(2.4, dist)), dir: Math.sign(y - from) };
      raf = requestAnimationFrame(step);
    }
    function step(now) {
      if (!anim) return;
      const k = Math.min(1, (now - anim.t0) / anim.dur);
      scrollTo(0, anim.from + (anim.to - anim.from) * ease(k));
      if (k < 1) raf = requestAnimationFrame(step);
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
      const now = e.timeStamp || performance.now(), sign = Math.sign(dy), gap = now - lastT;
      lastT = now;
      // A gesture is a run of wheel events with no pause longer than QUIET: a mouse wheel's notches, or a trackpad swipe
      // and all of its coasting. It moves the page one stop, never two. Anything that arrives while the glide runs, or
      // while the gesture is still coasting after it lands, only keeps the gesture going; the next stop takes a pause
      // first. Turning the other way is a new gesture straight away.
      if (gestureDir) {
        const reverse = sign && sign !== gestureDir && Math.abs(dy) >= 4;
        if (!reverse && (anim || gap <= QUIET)) return;
        gestureDir = 0; acc = 0;
      }
      if (gap > QUIET) acc = 0;
      acc += dy;
      if (Math.abs(acc) < 12 || Math.abs(dy) < 4) return;   // a coasting tail's last trickle never starts one
      gestureDir = Math.sign(acc); acc = 0;
      go(gestureDir);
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
      if (e.repeat && anim) return;   // a held key moves on once each glide has landed, not a stop per repeat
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
