/* The landing page's 3D scene: a resume at the centre, real openings in orbit around it.

   Orbit.mount(canvas, opts) draws it with three.js (global THREE, r128) and returns a handle:
     setJobs(jobs)   today's openings from /api/sample: {title, company, where, source, score, after, posted}
     setStory(s)     scroll position through the story, 0..4 (fractions in between):
                       0  the orbit: every job circling the resume
                       1  sources: each card shows the company site it came from, postings stream in from far out
                       2  ghosts: the stale and test postings grey out and fall away
                       3  fit: the rest move to an orbit set by their score, best fits closest
                       4  rewrite: the best fit pulls in beside the resume, and its score climbs to the rewrite's
     stop()          stops drawing and frees the GPU memory
     layout()        fit the scene to opts.area() again (call when the words beside it change size)
   opts.area() returns the free space the scene may use, in the canvas's CSS pixels: {x0, x1, y0, y1, side}, side true
   when that space is beside the words, false when it is above them. The scene fits inside it, so it never covers them.
   opts.onPoint(job | null, x, y) is called when a card is pointed at (mouse) or tapped (touch), and with null when
   nothing is. Dragging sideways spins the orbit.
   Nothing on the page depends on it: without WebGL, or with reduced motion, the page reads the same (reduced motion
   gets still frames that change per step, no drifting). */
(() => {
  const DPR = Math.min(window.devicePixelRatio || 1, 2);
  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp01 = t => Math.max(0, Math.min(1, t));
  const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  const span = (s, a, b) => ease(clamp01((s - a) / (b - a)));  // 0 before a, 1 after b

  // Ghost postings for step 2: what a feed of scraped listings carries and OfferOrbit leaves out. Clearly labelled.
  const GHOSTS = [
    { title: 'Software Engineer', company: 'Posted 7 months ago', where: 'Left out', ghost: 'old' },
    { title: 'Software engineer test', company: 'A recruiter’s test listing', where: 'Left out', ghost: 'test' },
    { title: 'Junior Developer', company: 'Reposted 6 times', where: 'Left out', ghost: 'dupe' },
    { title: 'Data Analyst', company: 'Posted 5 months ago', where: 'Left out', ghost: 'old' },
  ];

  function roundRect(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function wrapText(g, text, x, y, maxW, lineH, maxLines) {
    const words = String(text).split(/\s+/); let line = '', n = 0;
    for (let i = 0; i < words.length; i++) {
      const test = line ? line + ' ' + words[i] : words[i];
      if (g.measureText(test).width > maxW && line) {
        if (++n === maxLines) { g.fillText(line.replace(/\s*\S*$/, '') + '…', x, y); return; }
        g.fillText(line, x, y); y += lineH; line = words[i];
      } else line = test;
    }
    g.fillText(line, x, y);
  }
  const hue = s => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  const initials = s => (String(s).replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('') || '?').toUpperCase();
  const scoreTone = s => s >= 70 ? ['#e4f6ea', '#11683a'] : s >= 50 ? ['#fbf0dc', '#8a4f00'] : ['#efeeea', '#5c5b55'];

  // One job card's face, drawn on a 2D canvas: the logo square, the title, company and place, and its score.
  function cardCanvas(j, opt = {}) {
    const W = 640, H = 360, c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    const ghost = !!j.ghost;
    g.fillStyle = ghost ? '#d9d8d2' : '#ffffff'; roundRect(g, 0, 0, W, H, 36); g.fill();
    const h = hue(j.company);
    g.fillStyle = ghost ? '#bdbcb5' : `hsl(${h} 60% 92%)`; roundRect(g, 36, 36, 84, 84, 18); g.fill();
    g.fillStyle = ghost ? '#77766f' : `hsl(${h} 45% 32%)`; g.font = '600 34px Geist, system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(ghost ? '×' : initials(j.company), 78, 80);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillStyle = ghost ? '#6f6e68' : '#121214'; g.font = '600 38px Geist, system-ui, sans-serif';
    wrapText(g, j.title, 36, 178, W - 72, 44, 2);
    g.fillStyle = ghost ? '#8a8982' : '#5b5b62'; g.font = '400 28px Geist, system-ui, sans-serif';
    g.fillText(`${j.company}${j.where ? ' · ' + j.where : ''}`.slice(0, 40), 36, 274);
    g.font = '500 24px Geist, system-ui, sans-serif'; g.fillStyle = ghost ? '#9a9993' : '#8b8b92';
    g.fillText(ghost ? 'Not shown to you' : `via ${j.source || 'Company site'}`, 36, 320);
    if (!ghost && j.score != null) {
      const s = opt.score ?? j.score, [bg, fg] = scoreTone(s);
      g.fillStyle = bg; roundRect(g, W - 156, 32, 120, 72, 36); g.fill();
      g.fillStyle = fg; g.font = '700 40px Geist, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(String(Math.round(s)), W - 96, 69);
    }
    return c;
  }

  // The resume: a one-page sheet set like the LaTeX ones the product writes. Lines stand in for text, except the
  // name and section heads; after the rewrite, the lines it changed are marked.
  function resumeCanvas(rewritten) {
    const W = 600, H = 848, c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#111'; g.textAlign = 'center';
    g.font = '400 46px "CMU Serif", Georgia, serif'; g.fillText('Maya Chen', W / 2, 92);
    g.fillStyle = '#555'; g.font = '400 17px "CMU Serif", Georgia, serif';
    g.fillText('maya.chen@example.com · github.com/mayachen · New York, NY', W / 2, 124);
    g.textAlign = 'left';
    let y = 170;
    const rule = () => { g.fillStyle = '#222'; g.fillRect(48, y + 8, W - 96, 2); y += 30; };
    const head = t => { g.fillStyle = '#111'; g.font = '600 21px "CMU Serif", Georgia, serif'; g.fillText(t, 48, y); rule(); };
    const lines = (n, mark) => {
      for (let i = 0; i < n; i++) {
        const w = (W - 120) * (0.62 + ((i * 37) % 31) / 100);
        if (rewritten && mark && mark.includes(i)) { g.fillStyle = 'rgba(59,91,255,.18)'; g.fillRect(60, y - 13, w + 12, 20); }
        g.fillStyle = rewritten && mark && mark.includes(i) ? '#2a45e0' : '#9a9a9a';
        g.fillRect(66, y - 6, w, 7); y += 24;
      }
      y += 10;
    };
    head('Education'); lines(2);
    head('Experience'); lines(5, [0, 2, 3]); lines(3, [1]);
    head('Projects'); lines(4, [0, 2]);
    head('Skills'); lines(2, [0]);
    if (rewritten) {
      g.fillStyle = '#2a45e0'; g.font = '600 18px Geist, system-ui, sans-serif'; g.textAlign = 'right';
      g.fillText('Rewritten for this job', W - 48, H - 36);
    }
    return c;
  }

  function texture(canvas, renderer) {
    const t = new THREE.CanvasTexture(canvas);
    t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    t.encoding = THREE.sRGBEncoding;
    return t;
  }

  function roundedSlab(w, h, r, depth) {
    const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
    s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r); s.lineTo(x + w, y + h - r);
    s.quadraticCurveTo(x + w, y + h, x + w - r, y + h); s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
    s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
    const geo = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: depth * .4, bevelSize: depth * .4, bevelSegments: 2, curveSegments: 6 });
    geo.translate(0, 0, -depth / 2);
    // Map the front face's UVs to 0..1 so a canvas texture lands on it whole.
    const pos = geo.attributes.position, uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) - x) / w, (pos.getY(i) - y) / h);
    return geo;
  }

  function mount(canvas, opts = {}) {
    if (!window.THREE) return null;
    let renderer;
    try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' }); }
    catch { return null; }
    const still = !!opts.still;
    renderer.setPixelRatio(DPR);
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.setClearColor(0x000000, 0);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, .1, 200);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x1b2140, 1.05));
    const key = new THREE.DirectionalLight(0xffffff, .9); key.position.set(4, 7, 9); scene.add(key);
    const rim = new THREE.DirectionalLight(0x8fa2ff, .55); rim.position.set(-8, -2, -6); scene.add(rim);

    const world = new THREE.Group(); scene.add(world);
    const tilt = new THREE.Group(); tilt.rotation.x = .22; world.add(tilt);  // near side down: the orbits open toward the viewer

    // Orbit rings: where the cards travel. Faint, drawn first and never over a card.
    const RADII = [2.7, 3.75, 4.8], R_OUT = 4.8 + 1;
    const rings = RADII.map(r => {
      const pts = []; for (let i = 0; i <= 160; i++) { const a = i / 160 * Math.PI * 2; pts.push(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r)); }
      const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color: 0x8ea0ff, transparent: true, opacity: .16, depthWrite: false }));
      line.renderOrder = -2;
      tilt.add(line); return line;
    });

    // Postings streaming in from company sites (step 1): small points falling inward.
    const N_DUST = innerWidth < 700 ? 260 : 700;
    const dustGeo = new THREE.BufferGeometry(), dustPos = new Float32Array(N_DUST * 3), dustSeed = [];
    for (let i = 0; i < N_DUST; i++) dustSeed.push({ a: Math.random() * Math.PI * 2, r: 8 + Math.random() * 14, y: (Math.random() - .5) * 6, v: .3 + Math.random() * .9 });
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({ color: 0xb8c4ff, size: .045, transparent: true, opacity: 0, depthWrite: false }));
    dust.renderOrder = -1;
    tilt.add(dust);

    // The resume at the centre.
    const sheetGeo = roundedSlab(2.1, 2.97, .06, .03);
    const sheetTex = [texture(resumeCanvas(false), renderer), texture(resumeCanvas(true), renderer)];
    const sheetMat = new THREE.MeshStandardMaterial({ map: sheetTex[0], roughness: .55, metalness: 0 });
    const sheet = new THREE.Mesh(sheetGeo, sheetMat); world.add(sheet);

    const cardGeo = roundedSlab(1.6, .9, .1, .035);
    let cards = [];
    const ringOf = i => RADII[i % RADII.length];

    function setJobs(jobs) {
      cards.forEach(c => { world.remove(c.mesh); c.tex.dispose(); c.mat.dispose(); });
      if (cards.length) { hover = pinned = -1; opts.onPoint?.(null); }
      const n = innerWidth < 700 ? 7 : 9;
      const real = (jobs || []).slice(0, n).map(j => ({ ...j }));  // copies: the cards keep their own state
      const all = [...real, ...GHOSTS.slice(0, 3).map(j => ({ ...j }))];
      // Spread them around the rings, ghosts mixed in among the real ones.
      const order = all.map((j, i) => ({ j, k: (i * 0.618034) % 1 })).sort((a, b) => a.k - b.k).map(x => x.j);
      const best = real.reduce((b, j) => (b == null || (j.score ?? 0) > (b.score ?? 0) ? j : b), null);
      // Orbit by fit (step 3): best fits on the inner ring.
      const ranked = real.slice().sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
      cards = order.map((j, i) => {
        const tex = texture(cardCanvas(j), renderer);
        const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: .5, metalness: 0, transparent: true, opacity: 1 });
        const mesh = new THREE.Mesh(cardGeo, mat);
        world.add(mesh);
        const rank = ranked.indexOf(j);
        const fitR = j.ghost ? 9 : 2.45 + (rank / Math.max(1, ranked.length - 1)) * 2.7;
        mesh.userData.card = i;
        return { j, mesh, mat, tex, a0: (i / order.length) * Math.PI * 2, ang: 0, r0: ringOf(i), fitR, speed: .06 + (i % 3) * .018,
                 drop: Math.random() * .6, best: j === best, scoreShown: j.score, lift: 0 };
      });
    }

    /* Hands on: drag sideways to spin the orbit (it carries on a little after you let go); point at a card, or tap it,
       to read it. A pointed-at card stops in its orbit and comes forward. */
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
    let spin = 0, spinV = 0, drag = null, hover = -1, pinned = -1;
    const fine = matchMedia('(pointer: fine)').matches;
    function cardAt(e) {
      const r = canvas.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const hit = ray.intersectObjects(cards.filter(c => c.mesh.visible && c.mat.opacity > .3).map(c => c.mesh), false)[0];
      return hit ? hit.object.userData.card : -1;
    }
    function point(i, e) {
      if (i === hover) { if (i >= 0) opts.onPoint?.(cards[i].j, e.clientX, e.clientY); return; }
      hover = i;
      canvas.classList.toggle('hovering', i >= 0);
      opts.onPoint?.(i >= 0 ? cards[i].j : null, e.clientX, e.clientY);
    }
    const onDown = e => {
      if (e.button > 0) return;
      drag = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false, id: e.pointerId };
      spinV = 0;
    };
    const onMove = e => {
      if (drag && e.pointerId === drag.id) {
        const dx = e.clientX - drag.x, now = performance.now();
        if (!drag.moved && Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(e.clientY - drag.y)) {
          drag.moved = true; canvas.classList.add('dragging'); canvas.setPointerCapture?.(e.pointerId);
          if (pinned >= 0) { pinned = -1; opts.onPoint?.(null); }
        }
        if (drag.moved) {
          const d = dx * .0065;
          spin += d; spinV = d / Math.max(.008, (now - drag.t) / 1000);
          drag.x = e.clientX; drag.t = now;
          if (still) frame(performance.now());
        }
        return;
      }
      if (fine) point(e.target === canvas ? cardAt(e) : -1, e);  // over the words, nothing is pointed at
    };
    const onUp = e => {
      if (!drag || e.pointerId !== drag.id) return;
      const tapped = !drag.moved;
      canvas.classList.remove('dragging');
      drag = null;
      if (tapped && !fine) {  // touch: a tap reads the card under it, a second tap (or one elsewhere) puts it away
        const i = cardAt(e);
        pinned = i === pinned ? -1 : i;
        opts.onPoint?.(pinned >= 0 ? cards[pinned].j : null, e.clientX, e.clientY);
      }
    };
    const onLeave = () => { if (!drag && fine) point(-1, { clientX: 0, clientY: 0 }); };
    // A tapped card is put away by a tap anywhere else (the menu, a button) or by scrolling on.
    const putAway = e => { if (pinned >= 0 && e.target !== canvas) { pinned = -1; opts.onPoint?.(null); } };
    canvas.addEventListener('pointerdown', onDown);
    addEventListener('pointermove', onMove, { passive: true });
    addEventListener('pointerup', onUp);
    addEventListener('pointercancel', onUp);
    addEventListener('pointerdown', putAway, true);
    addEventListener('scroll', putAway, { passive: true });
    canvas.addEventListener('pointerleave', onLeave);

    let story = 0, target = 0, w = 0, h = 0, raf = 0, running = false, t0 = performance.now(), last = t0, visible = true;
    const v = new THREE.Vector3();

    // Where the scene sits on screen: in the free space opts.area() names, beside the words on wide screens and
    // above them on narrow ones (by default the right half, or the top half). The camera backs off until the outer
    // orbit, its cards and their spin fit that space, and the view is shifted rather than the scene, so the
    // perspective stays centred on the resume.
    // the fit glides when the space changes (a new step's words), and is exact on the first frame and when still
    let dist = 20, wide = true, cardScale = 1, fit = null, view = null;
    function resize() {
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      w = r.width; h = r.height;
      const a = opts.area?.() || (w > 900 ? { x0: w * .49, x1: w, y0: 0, y1: h, side: true }
                                          : { x0: 0, x1: w, y0: 0, y1: h * .5, side: false });
      wide = a.side;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      const tanH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const aw = Math.max(1, a.x1 - a.x0), ah = Math.max(1, a.y1 - a.y0);
      // share of the width the outer orbit and its cards span, with room for a card swinging out at either side
      const fillW = aw / w * (wide ? .9 : .94);
      const scale = wide ? 1 : .8;
      world.scale.setScalar(scale);
      cardScale = wide ? 1.22 : 1.35;
      let d = Math.max(14, Math.min(60, (R_OUT * scale / fillW) / (tanH * camera.aspect)));
      // and its height: seen from a little above, the orbit and its cards stand about 0.7 of its radius tall
      d = Math.max(d, (R_OUT * scale * .7) / (2 * tanH * (ah / h) * .9));
      // the scene's centre sits a little above the middle of its space: the near cards hang lower than the far ones
      const cx = (a.x0 + a.x1) / 2, cy = (a.y0 + a.y1) / 2 - ah * .06;
      fit = { d, x: w / 2 - cx, y: h / 2 - cy };
      if (!view || still) { view = { ...fit }; dist = fit.d; aim(); }
    }
    function aim() { camera.setViewOffset(w, h, view.x, view.y, w, h); camera.updateProjectionMatrix(); }
    function glide(dt) {
      if (!fit || (Math.abs(view.d - fit.d) < .01 && Math.abs(view.x - fit.x) < .5 && Math.abs(view.y - fit.y) < .5)) return;
      const k = 1 - Math.pow(.004, dt);
      view.d = lerp(view.d, fit.d, k); view.x = lerp(view.x, fit.x, k); view.y = lerp(view.y, fit.y, k);
      dist = view.d; aim();
    }

    function frame(now) {
      const dt = Math.min(.05, (now - last) / 1000); last = now;
      const time = still ? 0 : (now - t0) / 1000;
      story = still ? target : lerp(story, target, 1 - Math.pow(.0015, dt));
      if (!still) glide(dt);
      const s = story;
      // Step 4 moves in on the resume and the job it's rewritten for.
      // Step 3 rises to look down on the orbits, so each card's distance from the resume reads as its fit;
      // step 4 comes back down and in, on the resume and the job it's rewritten for.
      const close = span(s, 3.2, 4), above = span(s, 2.3, 3.1) * (1 - span(s, 3.2, 3.9));
      camera.position.set(Math.sin(time * .05) * .4, lerp(lerp(dist * .2, dist * .58, above), .9, close),
                          dist * lerp(lerp(1, .88, above), .6, close));
      camera.lookAt(lerp(0, .45, close), 0, 0);

      // The resume floats and turns a little; at step 4 it faces the viewer and takes the rewritten page.
      const rewrite = span(s, 3.35, 3.9);
      sheet.rotation.y = lerp(Math.sin(time * .35) * .22 - .18, .12, rewrite);
      sheet.rotation.x = lerp(Math.sin(time * .27) * .05, 0, rewrite);
      sheet.position.y = Math.sin(time * .6) * .06;
      sheet.position.x = lerp(0, -.75, rewrite);
      sheetMat.map = rewrite > .5 ? sheetTex[1] : sheetTex[0];

      dust.material.opacity = span(s, .4, 1) * (1 - span(s, 1.8, 2.4)) * .85;
      if (dust.material.opacity > 0) {
        for (let i = 0; i < N_DUST; i++) {
          const d = dustSeed[i], k = ((time * d.v * .12) + i / N_DUST) % 1, r = lerp(d.r, 2.2, k);
          dustPos[i * 3] = Math.cos(d.a + k * 1.6) * r; dustPos[i * 3 + 1] = d.y * (1 - k); dustPos[i * 3 + 2] = Math.sin(d.a + k * 1.6) * r;
        }
        dustGeo.attributes.position.needsUpdate = true;
      }
      rings.forEach(ring => { ring.material.opacity = .16 + (span(s, 2.4, 3) - span(s, 3.3, 3.8)) * .22; });

      const fall = span(s, 1.6, 2.5), sort = span(s, 2.4, 3.3), pull = span(s, 3.3, 3.95);
      // a flick keeps spinning for a moment, then settles
      if (!drag && Math.abs(spinV) > .001) { spin += spinV * dt; spinV *= Math.pow(.06, dt); }
      cards.forEach((c, i) => {
        const held = i === hover || i === pinned;
        c.lift = still ? (held ? 1 : 0) : lerp(c.lift, held ? 1 : 0, 1 - Math.pow(.0005, dt));
        if (!still) c.ang += dt * c.speed * (1 - sort * .55) * (1 - c.lift);
      });
      for (const c of cards) {
        const ang = c.a0 + c.ang + spin;
        let r = lerp(c.r0, c.fitR, c.j.ghost ? 0 : sort);
        v.set(Math.cos(ang) * r, Math.sin(ang * 2 + c.a0) * .18, Math.sin(ang) * r).applyEuler(tilt.rotation);
        if (c.j.ghost) {  // greyed already from step 1's end; they drop out of the orbit in step 2
          const f = clamp01(fall * 1.4 - c.drop * .4);
          v.y -= f * f * 7; v.x *= 1 + f * .4;
          c.mat.opacity = 1 - f;
          c.mesh.visible = f < .99;
        } else {
          c.mat.opacity = c.best ? 1 : 1 - pull;
          c.mesh.visible = c.mat.opacity > .02;
        }
        if (c.best && pull > 0) {  // the best fit comes in beside the resume
          const tx = 1.45, ty = .6, tz = .9;
          v.set(lerp(v.x, tx, pull), lerp(v.y, ty, pull), lerp(v.z, tz, pull));
          const shown = Math.round(lerp(c.j.score, c.j.after ?? c.j.score, span(s, 3.6, 3.98)));
          if (shown !== c.scoreShown) {  // redraw the score as it climbs to the rewrite's
            c.scoreShown = shown; const cv = cardCanvas(c.j, { score: shown });
            c.tex.image = cv; c.tex.needsUpdate = true;
          }
        }
        if (c.lift > .001) v.lerp(camera.position, c.lift * .12);  // the card being read comes toward you
        c.mesh.position.copy(v);
        c.mesh.lookAt(camera.position);  // world space: the card faces the viewer, then turns a little
        c.mesh.rotateY((c.best ? lerp(.18, -.14, pull) : .18) * (1 - c.lift));
        c.mesh.scale.setScalar(cardScale * (c.best ? 1 + pull * .3 : 1) * (1 + c.lift * .14));
        c.mesh.renderOrder = c.lift > .5 ? 3 : c.best ? 2 : 1;
      }
      renderer.render(scene, camera);
      if (running && !still) raf = requestAnimationFrame(frame);
    }

    function start() { if (running || !visible) return; running = true; last = performance.now(); raf = requestAnimationFrame(frame); }
    function pause() { running = false; cancelAnimationFrame(raf); }
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; visible && !document.hidden ? start() : pause(); });
    io.observe(canvas);
    const onVis = () => (document.hidden ? pause() : visible && start());
    document.addEventListener('visibilitychange', onVis);
    const ro = new ResizeObserver(() => { resize(); if (still) frame(performance.now()); });
    ro.observe(canvas);
    resize();
    setJobs(opts.jobs || []);
    if (still) frame(performance.now()); else start();

    return {
      setJobs(jobs) { setJobs(jobs); if (still) frame(performance.now()); },
      setStory(s) { target = s; if (still) frame(performance.now()); },
      layout() { resize(); if (still) frame(performance.now()); },
      stop() {
        pause(); io.disconnect(); ro.disconnect(); document.removeEventListener('visibilitychange', onVis);
        canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointerleave', onLeave);
        removeEventListener('pointermove', onMove); removeEventListener('pointerup', onUp); removeEventListener('pointercancel', onUp);
        removeEventListener('pointerdown', putAway, true); removeEventListener('scroll', putAway);
        cards.forEach(c => { c.tex.dispose(); c.mat.dispose(); });
        sheetTex.forEach(t => t.dispose()); renderer.dispose();
      },
    };
  }

  window.Orbit = { mount };
})();
