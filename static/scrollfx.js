/* Landing-page scroll motion. No library: an IntersectionObserver for one-shot entrances and one rAF-throttled scroll
   listener for the parts that follow the scroll. Hidden start states live in CSS under html.lp-motion, which only this
   file sets, so if it never runs (or the visitor asks for reduced motion) the page shows everything, still.
   ScrollFX.landing(root) returns a function that stops it all; the router calls it when the landing page is left. */
window.ScrollFX = (() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const desk = matchMedia('(min-width: 901px)');
  const $ = (s, el) => el.querySelector(s);
  const $$ = (s, el) => [...el.querySelectorAll(s)];
  const clamp = x => Math.max(0, Math.min(1, x));
  const ease = k => 1 - Math.pow(1 - k, 3);

  // Wrap every word of el's text in a span (keeping <b> and the like). "mw" words get an inner span to slide up
  // inside a clipping box; "wl" words are lit one by one.
  function words(el, cls) {
    const out = [];
    (function walk(node) {
      for (const n of [...node.childNodes]) {
        if (n.nodeType === 1) { walk(n); continue; }
        if (n.nodeType !== 3) continue;
        const frag = document.createDocumentFragment();
        for (const part of n.textContent.split(/(\s+)/)) {
          if (!part) continue;
          if (!part.trim()) { frag.append(part); continue; }
          const s = document.createElement('span');
          s.className = cls;
          if (cls === 'mw') s.append(Object.assign(document.createElement('span'), { textContent: part }));
          else s.textContent = part;
          frag.append(s); out.push(s);
        }
        n.replaceWith(frag);
      }
    })(el);
    return out;
  }

  // How far el's top has travelled from `from` to `to` (fractions of the viewport height, measured from the top): 0..1.
  const travel = (el, from, to) => clamp((from - el.getBoundingClientRect().top / innerHeight) / (from - to));

  function countUp(el, from, to, ms, delay) {
    el.textContent = from;
    let raf, t0;
    const tick = t => {
      t0 ??= t;
      const k = clamp((t - t0) / ms);
      el.textContent = Math.round(from + (to - from) * ease(k));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    const timer = setTimeout(() => { raf = requestAnimationFrame(tick); }, delay);
    return () => { clearTimeout(timer); cancelAnimationFrame(raf); el.textContent = to; };
  }

  function landing(root) {
    if (reduce.matches || !('IntersectionObserver' in window) || !$('.lp-hero', root)) return () => {};
    const html = document.documentElement;
    html.classList.add('lp-motion');
    const stops = [], scrubs = [];
    const io = new IntersectionObserver(es => es.forEach(e => {
      if (!e.isIntersecting) return;
      io.unobserve(e.target);
      e.target.classList.add('in');
      e.target.dispatchEvent(new Event('lp:in'));
    }), { rootMargin: '0px 0px -10% 0px' });
    stops.push(() => io.disconnect());
    const enter = (el, d = 0) => { if (!el) return; el.classList.add('m-up'); el.style.setProperty('--d', d + 'ms'); io.observe(el); };
    const stagger = (els, d0, step) => els.forEach((el, i) => enter(el, d0 + i * step));
    const index = els => els.forEach((el, i) => el.style.setProperty('--i', i));

    // Section headings rise word by word out of their own line.
    $$('.lp-sec h2, .lp-close h2', root).forEach(h => {
      index(words(h, 'mw'));
      h.classList.add('m-words');
      io.observe(h);
    });

    // The hero has no entrance here: its copy is there from the first frame, and the bubbles inflating around it
    // (bubbles.js) are the entrance.
    // The sample rewrite plays once it's on screen: old lines are struck, new ones written, the score climbs.
    const demo = $('.lp-demo', root);
    if (demo) {
      index($$('.dl', demo));
      const after = $$('.score-duo b', demo)[1], before = $$('.score-duo b', demo)[0];
      const from = +before?.textContent, to = +after?.textContent;
      if (after && from && to) after.textContent = from;
      demo.addEventListener('lp:in', () => setTimeout(() => {
        demo.classList.add('play');
        if (after && from && to) stops.push(countUp(after, from, to, 1500, 250));
      }, 700), { once: true });
    }

    // The sources line lights up word by word as it crosses the screen. It is split once the web fonts are in: split
    // earlier, the swap rewraps it and every word that changes line counts as a layout shift.
    const band = $('.lp-band p', root);
    if (band) {
      let ws = [];
      document.fonts.ready.then(() => { if (band.isConnected) { ws = words(band, 'wl'); onScroll(); } });
      scrubs.push(() => {
        const lit = travel(band, 0.92, 0.42) * (ws.length + 3);
        ws.forEach((w, i) => { w.style.opacity = 0.2 + 0.8 * clamp(lit - i); });
      });
    }

    // How it works: on wide screens the product panel stays pinned while the steps scroll past it, and each step plays
    // its own small scene when it reaches the middle of the screen. Narrow screens keep the stacked steps.
    const steps = $('.lp-steps', root);
    if (steps) {
      const lis = $$(':scope > li', steps);
      const story = document.createElement('div');
      story.className = 'lp-story';
      const stage = document.createElement('div');
      stage.className = 'lp-stage';
      stage.setAttribute('aria-hidden', 'true');
      lis.forEach(li => stage.append($('.lp-step-ui', li).cloneNode(true)));
      steps.replaceWith(story);
      story.append(steps, stage);
      const panels = [...stage.children];
      panels.forEach(p => {
        index($$('.chip, .tchip, .pchip, .demo-row', p));
        index($$('.ai-steps li', p));
      });
      if (!desk.matches) lis.forEach(li => stagger([$('.lp-step-text', li), $('.lp-step-ui', li)], 0, 90));
      let on = -1;
      scrubs.push(() => {
        if (!desk.matches) return;
        let k = 0;
        lis.forEach((li, i) => { const r = li.getBoundingClientRect(); if (r.top + r.height / 2 < innerHeight * 0.6) k = i; });
        if (k === on) return;
        on = k;
        lis.forEach((li, i) => li.classList.toggle('on', i === k));
        panels.forEach((p, i) => p.classList.toggle('on', i === k));
      });
    }

    // Side-by-side sections: text first, then the figure.
    $$('.lp-split', root).forEach(s => {
      stagger($$('.lp-text > :not(h2)', s), 160, 70);
      enter($(':scope > figure', s), 240);
    });

    // Score parts: the bars grow to their values, "after" behind "now".
    const parts = $('.lp-sec .parts', root);
    if (parts) { index($$('.parts-row:not(.head)', parts)); io.observe(parts); }

    // The LaTeX page is typeset top to bottom as it comes up the screen.
    const clip = $('.lp-texclip', root);
    if (clip) {
      const wipe = Object.assign(document.createElement('div'), { className: 'lp-texwipe' });
      clip.append(wipe);
      scrubs.push(() => { wipe.style.transform = `scaleY(${1 - ease(travel(clip, 0.85, 0.15))})`; });
    }

    // Pricing and questions arrive in order.
    stagger($$('#pricing .lp-head p, #pricing .plan, #pricing .fix-band', root), 120, 70);
    stagger($$('#faq .faq > *', root), 120, 40);

    // The closing band opens out to the full width as it arrives.
    const close = $('.lp-close', root);
    if (close) {
      stagger($$('.lp-close p, .lp-close .btn', root), 200, 80);
      scrubs.push(() => { close.style.transform = `scale(${0.92 + 0.08 * ease(travel(close, 1, 0.4))})`; });
    }

    let queued = false;
    const frame = () => { queued = false; scrubs.forEach(f => f()); };
    const onScroll = () => { if (!queued) { queued = true; requestAnimationFrame(frame); } };
    addEventListener('scroll', onScroll, { passive: true });
    addEventListener('resize', onScroll);
    frame();
    stops.push(() => { removeEventListener('scroll', onScroll); removeEventListener('resize', onScroll); });

    return () => { stops.forEach(f => f()); html.classList.remove('lp-motion'); };
  }

  return { landing };
})();
