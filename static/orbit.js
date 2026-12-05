/* The landing page's 3D scene: your resume at the centre, today's openings in orbit around it.

   Orbit.mount(canvas, opts) draws it with three.js (global THREE, r128) and returns a handle:
     setJobs(jobs, focus)  today's openings from /api/sample; focus is the one the story rewrites the resume for
     setStory(s)           where the reader is, 0..4, with fractions while the page glides between chapters:
                             0  arrival: the resume at the centre, openings circling it
                             1  sources: the camera pulls back; postings stream in from the companies' own boards
                             2  ghosts: stale and test postings grey out and fall out of the orbit
                             3  fit: from above, every opening moves to the ring of its score, best fits closest
                             4  rewrite: in close on the resume, the focus job beside it, its score climbing
     layout()              fit each chapter's shot to opts.area(k) again (call when the words beside it change size)
     stop()                stops drawing and frees the GPU memory
   opts.area(k) is the free space chapter k may use, in the canvas's CSS pixels {x0, x1, y0, y1}. Each chapter is a
   fixed camera shot fitted into that space, so the scene never covers the words, and it comes to rest whenever the
   page does. opts.hud is an element laid over the canvas for the scene's labels (crisp DOM text, not textures).
   opts.resume is the resume set on the page at the centre (landing.js's sample), drawn as real typeset text.
   opts.onPoint(job | null, x, y): a card pointed at (mouse) or tapped (touch). Dragging sideways spins the orbit.
   Without WebGL the page reads the same; with reduced motion (opts.still) there is no arrival and no drift, only a
   still frame per chapter. */
(() => {
  const DPR = Math.min(window.devicePixelRatio || 1, 2);
  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp01 = t => (t < 0 ? 0 : t > 1 ? 1 : t);
  const smooth = t => t * t * (3 - 2 * t);
  const outCubic = t => 1 - Math.pow(1 - t, 3);
  const outExpo = t => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
  const span = (s, a, b) => smooth(clamp01((s - a) / (b - a)));      // 0 before a, 1 after b
  const bump = (s, c, w) => smooth(clamp01(1 - Math.abs(s - c) / w)); // 1 at c, 0 beyond c ± w
  const wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a));
  // the same opening: today's jobs carry no ids, and many share a title
  const same = (a, b) => !!a && !!b && a.title === b.title && a.company === b.company && (a.where || '') === (b.where || '');

  // Postings a scraped feed carries and OfferOrbit leaves out (chapter 2). Clearly labelled as such.
  const GHOSTS = [
    { title: 'Software Engineer', company: 'Posted 7 months ago', ghost: 'old' },
    { title: 'Software engineer test', company: 'A recruiter’s test listing', ghost: 'test' },
    { title: 'Junior Developer', company: 'Reposted 6 times', ghost: 'dupe' },
  ];
  // Where the jobs come from (chapter 1): the boards and career sites the copy names.
  const SOURCES = ['Greenhouse', 'Lever', 'Ashby', 'Workday', 'Amazon', 'Google', 'Microsoft', 'Apple'];
  const SANS = 'Geist, system-ui, -apple-system, "Segoe UI", sans-serif';
  const SERIF = '"CMU Serif", "Latin Modern Roman", Georgia, "Times New Roman", serif';

  /* ------------------------------------------------------------------ the faces, drawn on 2D canvases */
  function roundRect(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  // One line cut to maxW with an ellipsis; up to n lines of wrapped text, the last one cut when the rest doesn't fit.
  function fitLine(g, s, maxW) {
    if (g.measureText(s).width <= maxW) return s;
    let t = s;
    while (t.length > 1 && g.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t.replace(/[\s,·–-]+$/, '') + '…';
  }
  function wrap(g, text, maxW, n) {
    const words = String(text || '').split(/\s+/).filter(Boolean), out = [];
    let line = '';
    for (let i = 0; i < words.length; i++) {
      const t = line ? `${line} ${words[i]}` : words[i];
      if (g.measureText(t).width <= maxW || !line) { line = t; continue; }
      out.push(line); line = words[i];
      if (out.length === n) { out[n - 1] = fitLine(g, `${out[n - 1]} ${words.slice(i).join(' ')}`, maxW); return out; }
    }
    if (line) out.push(line);
    return out.map(l => fitLine(g, l, maxW));
  }
  const hue = s => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  const initials = s => (String(s).replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('') || '?').toUpperCase();
  const tone = s => (s >= 70 ? ['#d9f4e4', '#0d6636'] : s >= 50 ? ['#fcefd5', '#7f4900'] : ['#ebeae6', '#55544e']);

  /* One opening's card: its mark, its score, the title in two lines at most, then company and place. The type is set
     large for the card, so it stays readable when the card is small on screen; the canvas is 2x for sharp edges. */
  function cardCanvas(j, o = {}) {
    const k = o.small ? .75 : 1, c = o.canvas || document.createElement('canvas');
    c.width = 1024 * k; c.height = 512 * k;
    const g = c.getContext('2d');
    g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, 1024, 512);
    const ghost = !!j.ghost, out = ghost && o.out;
    g.fillStyle = out ? '#a9aab3' : ghost ? '#e9eaf0' : '#f7f8fb'; roundRect(g, 0, 0, 1024, 512, 56); g.fill();
    const h = hue(j.company);
    g.fillStyle = out ? '#c3c4cc' : ghost ? '#d6d7de' : `hsl(${h} 64% 90%)`; roundRect(g, 56, 56, 112, 112, 30); g.fill();
    g.fillStyle = ghost ? '#6f707a' : `hsl(${h} 50% 28%)`; g.font = `600 46px ${SANS}`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(ghost ? '×' : initials(j.company), 112, 114);
    if (!ghost && j.score != null) {
      const s = Math.round(o.score ?? j.score), [bg, fg] = tone(s);
      g.fillStyle = bg; roundRect(g, 1024 - 56 - 176, 62, 176, 100, 50); g.fill();
      g.fillStyle = fg; g.font = `700 60px ${SANS}`; g.fillText(String(s), 1024 - 56 - 88, 114);
    } else if (out) {
      g.fillStyle = '#5d5e68'; roundRect(g, 1024 - 56 - 236, 62, 236, 100, 50); g.fill();
      g.fillStyle = '#ffffff'; g.font = `600 42px ${SANS}`; g.fillText('Left out', 1024 - 56 - 118, 114);
    }
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.fillStyle = out ? '#3c3d45' : ghost ? '#45464f' : '#0f1013'; g.font = `600 70px ${SANS}`;
    const tl = wrap(g, j.title, 1024 - 112, 2);
    let y = tl.length > 1 ? 262 : 300;
    tl.forEach((l, i) => g.fillText(l, 56, y + i * 80));
    y += (tl.length - 1) * 80 + 76;
    g.fillStyle = out ? '#43444c' : ghost ? '#62636d' : '#565764'; g.font = `400 48px ${SANS}`;
    g.fillText(fitLine(g, `${j.company}${j.where ? ' · ' + j.where : ''}`, 1024 - 112), 56, y);
    return c;
  }

  /* The resume at the centre, typeset like the pages the product writes (Jake's layout, Computer Modern): real text,
     so the close-up in chapter 4 reads. With o.words, the skills the focus job asks for that the resume already shows
     are marked, which is what an honest rewrite works with. */
  function sheetCanvas(r, o = {}) {
    const W = o.small ? 1240 : 1600, k = W / 1600, c = document.createElement('canvas');
    c.width = W; c.height = Math.round(2263 * k);
    const g = c.getContext('2d');
    g.setTransform(k, 0, 0, k, 0, 0);
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 1600, 2263);
    if (!r) return c;
    const L = 104, R = 1496, BODY = 30, LH = 37.5, ink = '#121212', blue = '#1d3fd6', mark = '#dfe6ff';
    const font = (b, it, px) => `${it ? 'italic ' : ''}${b ? 700 : 400} ${px}px ${SERIF}`;
    const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const words = (o.words || []).filter(Boolean).sort((a, b) => b.length - a.length);
    const re = words.length ? new RegExp(`(^|[^A-Za-z0-9+#])(${words.map(escRe).join('|')})(?![A-Za-z0-9+#])`, 'gi') : null;
    const runs = s => String(s || '').split(/(\*\*[^*]+\*\*)/).filter(Boolean)
      .map(t => (t.startsWith('**') && t.endsWith('**') ? { t: t.slice(2, -2), b: 1 } : { t, b: 0 }));
    let y = 0;
    // a paragraph of runs between x0 and x1, from the baseline y; the marked words get a highlight
    function para(rs, x0, x1, px = BODY, lh = LH, it = false) {
      const plain = rs.map(q => q.t).join(''), hot = new Uint8Array(plain.length);
      if (re) { re.lastIndex = 0; let m; while ((m = re.exec(plain))) { const s0 = m.index + m[1].length; hot.fill(1, s0, s0 + m[2].length); } }
      const toks = []; let pos = 0;
      for (const q of rs) for (const part of q.t.split(/(\s+)/)) {
        if (!part) continue;
        if (/^\s+$/.test(part)) { toks.push(null); pos += part.length; continue; }
        const segs = []; let cur = null;
        for (let i = 0; i < part.length; i++) {
          const h = hot[pos + i];
          if (!cur || cur.h !== h) segs.push(cur = { s: '', h });
          cur.s += part[i];
        }
        g.font = font(q.b, it, px);
        const wd = segs.reduce((a, sg) => a + (sg.w = g.measureText(sg.s).width), 0);
        toks.push({ segs, b: q.b, w: wd }); pos += part.length;
      }
      g.font = font(0, it, px); const sp = g.measureText(' ').width;
      let x = x0, line = [];
      const flush = () => {
        let xx = x0;
        for (const t of line) {
          if (!t) { xx += sp; continue; }
          g.font = font(t.b, it, px);
          for (const sg of t.segs) {
            if (sg.h) { g.fillStyle = mark; roundRect(g, xx - 4, y - px * .8, sg.w + 8, px * 1.08, 6); g.fill(); }
            g.fillStyle = sg.h ? blue : ink; g.fillText(sg.s, xx, y); xx += sg.w;
          }
        }
      };
      for (const t of toks) {
        if (!t) { if (line.length) { line.push(null); x += sp; } continue; }
        if (x + t.w > x1 && line.some(Boolean)) {
          while (line.length && !line[line.length - 1]) line.pop();
          flush(); y += lh; x = x0; line = [];
        }
        line.push(t); x += t.w;
      }
      while (line.length && !line[line.length - 1]) line.pop();
      if (line.length) flush();
      y += lh;
    }
    const text = (s, x, b, it, px, align = 'left', color = ink) => {
      g.font = font(b, it, px); g.fillStyle = color; g.textAlign = align; g.fillText(s, x, y); g.textAlign = 'left';
    };
    const head = t => {
      y += 26;
      g.fillStyle = ink; let x = L;
      for (const [i, ch] of [...t].entries()) {
        const big = i === 0 || t[i - 1] === ' ';
        g.font = font(0, 0, big ? 36 : 28.5); g.fillText(big ? ch : ch.toUpperCase(), x, y);
        x += g.measureText(big ? ch : ch.toUpperCase()).width + .6;
      }
      g.fillRect(L, y + 11, R - L, 1.8);
      y += 50;
    };
    const twoCol = (l, rr, b, it, px = BODY) => { text(l, L, b, it, px); if (rr) text(rr, R, 0, it, px, 'right'); y += LH; };
    const bullets = s => String(s || '').split('\n').filter(Boolean).forEach(line => {
      g.fillStyle = ink; g.beginPath(); g.arc(L + 30, y - 10, 4.2, 0, Math.PI * 2); g.fill();
      para(runs(line), L + 52, R);
    });
    const b = r.basics || {};
    y = 168; text(b.name || '', 800, 0, 0, 78, 'center');
    y += 54; text([b.phone, b.email, b.location].filter(Boolean).join('  ·  '), 800, 0, 0, 26, 'center');
    y += 36; text(b.links || '', 800, 0, 0, 26, 'center');
    y += 18;
    if (r.education?.length) {
      head('Education');
      for (const e of r.education) { twoCol(e.school, `${e.start} – ${e.end}`, 1, 0); twoCol(e.degree, e.score, 0, 1); y += 6; }
    }
    if (r.experience?.length) {
      head('Experience');
      for (const e of r.experience) {
        twoCol(e.role, `${e.start} – ${e.end}`, 1, 0);
        twoCol(e.company, e.location, 0, 1);
        bullets(e.bullets); y += 10;
      }
    }
    if (r.projects?.length) {
      head('Projects');
      for (const p of r.projects) {
        g.font = font(1, 0, BODY); const nw = g.measureText(p.name).width;
        text(p.name, L, 1, 0, BODY); text(` | ${p.stack}`, L + nw, 0, 1, BODY); y += LH;
        bullets(p.bullets); y += 8;
      }
    }
    if (r.skills?.length) {
      head('Technical Skills');
      for (const s of r.skills) para([{ t: s.group, b: 1 }, { t: `: ${s.items}`, b: 0 }], L, R);
    }
    for (const x of r.extras || []) { head(x.title); bullets(x.items); }
    if (o.job) {
      y = 2263 - 78; g.font = `600 27px ${SANS}`; g.fillStyle = blue; g.textAlign = 'right';
      g.fillText(fitLine(g, `Rewritten for ${o.job}`, R - L), R, y); g.textAlign = 'left';
    }
    return c;
  }

  /* ------------------------------------------------------------------ geometry */
  // A rounded slab, its front face mapped 0..1 so a canvas lands on it whole. Groups: 0 the faces, 1 the edges.
  function slab(w, h, r, depth) {
    const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
    s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r); s.lineTo(x + w, y + h - r);
    s.quadraticCurveTo(x + w, y + h, x + w - r, y + h); s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
    s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
    const geo = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: depth * .4, bevelSize: depth * .4, bevelSegments: 2, curveSegments: 8 });
    geo.translate(0, 0, -depth / 2);
    const pos = geo.attributes.position, uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) - x) / w, (pos.getY(i) - y) / h);
    return geo;
  }

  function mount(canvas, opts = {}) {
    if (!window.THREE) return null;
    let renderer;
    try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' }); }
    catch { return null; }
    const still = !!opts.still, small = innerWidth < 700;
    renderer.setPixelRatio(DPR);
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.setClearColor(0x000000, 0);
    const ANISO = renderer.capabilities.getMaxAnisotropy();
    const tex = cv => {
      const t = new THREE.CanvasTexture(cv);
      t.anisotropy = ANISO; t.encoding = THREE.sRGBEncoding;
      t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
      return t;
    };
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, 1, .1, 400);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x1b2140, 1));
    const key = new THREE.DirectionalLight(0xffffff, .8); key.position.set(4, 7, 9); scene.add(key);
    const world = new THREE.Group(); scene.add(world);

    // Sizes. The orbit's three rings while the cards circle; in chapter 3 the same rings become score levels.
    const RADII = small ? [2.5, 3.35, 4.2] : [2.9, 3.95, 5];
    const SCORE_RING = [80, 60, 40];
    const LABEL_A = Math.PI / 2, LABEL_GAP = small ? .5 : .4;  // chapter 3's labels sit on the near side of each ring
    const scoreR = s => (small ? 1.5 : 1.6) + (100 - s) * (small ? .07 : .082);
    const CW = 1.8, CH = .9, CARD = small ? 1.5 : 1.3;
    const SHEET_W = 2.1, SHEET_H = 2.97;
    const R_SRC = small ? 5.2 : 6.8;

    // Rings: lines drawn as they arrive, faint, never over a card.
    const N_RING = 180;
    const rings = RADII.map(() => {
      const pts = []; for (let i = 0; i <= N_RING; i++) { const a = i / N_RING * Math.PI * 2; pts.push(new THREE.Vector3(Math.cos(a), 0, Math.sin(a))); }
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color: 0x9aabff, transparent: true, opacity: 0, depthWrite: false }));
      line.renderOrder = -2; world.add(line); return line;
    });

    // Points: the postings streaming in from each source (chapter 1), soft round dots.
    const pointMat = (color, size) => new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: 0 }, uSize: { value: size * DPR }, uH: { value: 800 } },
      vertexShader: `attribute float alpha; varying float vA; uniform float uSize; uniform float uH;
        void main(){ vA = alpha; vec4 mv = modelViewMatrix * vec4(position, 1.); gl_PointSize = uSize * uH / 900. * (6. / -mv.z); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform vec3 uColor; uniform float uOpacity; varying float vA;
        void main(){ float d = length(gl_PointCoord - .5); if (d > .5) discard; gl_FragColor = vec4(uColor, smoothstep(.5, .1, d) * vA * uOpacity); }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const PER = small ? 16 : 30, N_STREAM = SOURCES.length * PER;
    const streamPos = new Float32Array(N_STREAM * 3), streamA = new Float32Array(N_STREAM);
    const streamGeo = new THREE.BufferGeometry();
    streamGeo.setAttribute('position', new THREE.BufferAttribute(streamPos, 3));
    streamGeo.setAttribute('alpha', new THREE.BufferAttribute(streamA, 1));
    const streamMat = pointMat(0xaebcff, small ? 12 : 15);
    const stream = new THREE.Points(streamGeo, streamMat); stream.renderOrder = -1; stream.frustumCulled = false; world.add(stream);
    // heights: on a phone, neighbours alternate between two rows so their labels have room
    const SRC_Y = small ? [2.1, .5, 2.1, .5, 2.1, .5, 2.1, .5] : [1.05, .45, 1.4, .7, 1.25, .35, 1.1, .6];
    const camA = az => Math.atan2(Math.cos(az), Math.sin(az));   // where a shot's camera stands, as an angle round the orbit
    const SRC_A = camA(-.42) + Math.PI, SRC_SPREAD = small ? 2.3 : 2.7;
    const srcAt = i => {
      const a = SRC_A + (i / (SOURCES.length - 1) - .5) * SRC_SPREAD, r = R_SRC + (i % 2 ? .55 : -.25);
      return new THREE.Vector3(Math.cos(a) * r, SRC_Y[i], Math.sin(a) * r);
    };
    const nodes = SOURCES.map((_, i) => srcAt(i));
    const nodePos = new Float32Array(nodes.length * 3), nodeA = new Float32Array(nodes.length).fill(1);
    nodes.forEach((p, i) => nodePos.set([p.x, p.y, p.z], i * 3));
    const nodeGeo = new THREE.BufferGeometry();
    nodeGeo.setAttribute('position', new THREE.BufferAttribute(nodePos, 3));
    nodeGeo.setAttribute('alpha', new THREE.BufferAttribute(nodeA, 1));
    const nodeMat = pointMat(0xdfe5ff, small ? 26 : 32);
    const nodePts = new THREE.Points(nodeGeo, nodeMat); nodePts.frustumCulled = false; world.add(nodePts);
    const seeds = Array.from({ length: N_STREAM }, (_, i) => ({ src: Math.floor(i / PER), ph: (i % PER) / PER + Math.random() * .03, v: .16 + Math.random() * .1, tw: Math.random() * .5 + .2 }));

    // The resume: the page as set, and over it the same page with the job's skills marked (chapter 4).
    const sheetGeo = slab(SHEET_W, SHEET_H, .035, .02);
    const edgeMat = () => new THREE.MeshStandardMaterial({ color: 0xe4e7ef, roughness: .6, metalness: 0, transparent: true });
    const sheetTexA = tex(sheetCanvas(null, { small }));
    const sheetFaceA = new THREE.MeshBasicMaterial({ map: sheetTexA, transparent: true });
    const sheet = new THREE.Mesh(sheetGeo, [sheetFaceA, edgeMat()]);
    world.add(sheet);
    let sheetTexB = tex(sheetCanvas(null, { small }));
    const sheetFaceB = new THREE.MeshBasicMaterial({ map: sheetTexB, transparent: true, opacity: 0, depthWrite: false });
    const sheetB = new THREE.Mesh(new THREE.PlaneGeometry(SHEET_W - .02, SHEET_H - .02), sheetFaceB);
    sheetB.position.z = .02; sheetB.renderOrder = 2; sheet.add(sheetB);
    function drawSheet(focus) {
      const r = opts.resume;
      sheetTexA.image = sheetCanvas(r, { small }); sheetTexA.needsUpdate = true;
      const words = focus ? [...(focus.matched || []), ...(focus.can_add || [])] : [];
      sheetTexB.image = sheetCanvas(r, { small, words, job: focus ? `${focus.title} at ${focus.company}` : '' });
      sheetTexB.needsUpdate = true;
    }

    // HUD: labels for the sources and the score rings, placed over the canvas each frame.
    const hud = opts.hud;
    const label = (cls, text) => { if (!hud) return null; const el = document.createElement('div'); el.className = `hud ${cls}`; el.textContent = text; el.style.opacity = 0; hud.append(el); return el; };
    const srcLabels = SOURCES.map(s => label('hud-src', s));
    const ringLabels = SCORE_RING.map((s, i) => label('hud-ring', i === 0 ? `Score ${s}` : String(s)));

    const cardGeo = slab(CW, CH, .11, .03);
    let cards = [], focusJob = null;

    function setJobs(jobs, focus) {
      cards.forEach(c => { world.remove(c.mesh); c.tex.dispose(); c.face.dispose(); c.edge.dispose(); });
      if (cards.length) { hover = pinned = -1; opts.onPoint?.(null); }
      const n = small ? 6 : 9;
      let real = (jobs || []).slice(0, n).map(j => ({ ...j }));
      if (focus && !real.some(j => same(j, focus))) real = [{ ...focus }, ...real.slice(0, n - 1)];
      focusJob = real.find(j => same(j, focus)) || real[0] || null;
      const all = [...real, ...GHOSTS.slice(0, small ? 2 : 3).map(j => ({ ...j }))];
      // spread around the rings, the ghosts mixed in among the real ones
      const order = all.map((j, i) => ({ j, k: (i * .618034) % 1 })).sort((a, b) => a.k - b.k).map(x => x.j);
      let gi = 0;
      cards = order.map((j, i) => {
        const cv = cardCanvas(j, { small }), t = tex(cv);
        const face = new THREE.MeshBasicMaterial({ map: t, transparent: true }), edge = edgeMat();
        const mesh = new THREE.Mesh(cardGeo, [face, edge]);
        mesh.userData.card = i; world.add(mesh);
        const ring = i % 3, a0 = (i / order.length) * Math.PI * 2;
        // where it starts, before arriving: far out and behind, on a curve of its own
        const fa = a0 + 1.6 + Math.random() * .8, fr = 26 + Math.random() * 18;
        return { j, mesh, face, edge, tex: t, canvas: cv, ring, a0, ang: 0, speed: [.075, .055, .04][ring],
                 fitR: j.ghost ? RADII[2] : scoreR(j.score ?? 50), from: new THREE.Vector3(Math.cos(fa) * fr, 6 + Math.random() * 8, Math.sin(fa) * fr - 10),
                 delay: .12 + i * .075, drop: Math.random(), axis: new THREE.Vector3(Math.random() - .5, Math.random() - .5, Math.random() - .5).normalize(),
                 focus: j === focusJob, scoreShown: j.score, out: false, lift: 0, born: performance.now(), gi: j.ghost ? gi++ : -1 };
      });
      // chapter 3: the real ones spread evenly around the rings in the order they circle, leaving the gap the labels use
      const reals = cards.filter(c => !c.j.ghost).sort((a, b) => a.a0 - b.a0);
      reals.forEach((c, r) => { c.fitA = LABEL_A + LABEL_GAP + (r + .5) / reals.length * (Math.PI * 2 - 2 * LABEL_GAP); });
      drawSheet(focusJob);
      if (!ready && real.length) jobsIn = true;
      if (w) shots = SHOT.map((_, k) => solve(k));  // chapter 3's frame depends on the scores
    }

    /* Hands on: drag sideways to spin the orbit (it coasts a little after you let go); point at a card, or tap it, to
       read it. A card being read stops in its orbit and comes forward. */
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
    let spin = 0, spinV = 0, drag = null, hover = -1, pinned = -1;
    const fine = matchMedia('(pointer: fine)').matches;
    function cardAt(e) {
      const r = canvas.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const hit = ray.intersectObjects(cards.filter(c => c.mesh.visible && c.face.opacity > .4).map(c => c.mesh), false)[0];
      return hit ? hit.object.userData.card : -1;
    }
    function point(i, e) {
      if (i === hover) { if (i >= 0) opts.onPoint?.(cards[i].j, e.clientX, e.clientY); return; }
      hover = i;
      canvas.classList.toggle('hovering', i >= 0);
      opts.onPoint?.(i >= 0 ? cards[i].j : null, e.clientX, e.clientY);
    }
    const onDown = e => { if (e.button > 0) return; drag = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false, id: e.pointerId }; spinV = 0; };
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
      canvas.classList.remove('dragging'); drag = null;
      if (tapped && !fine) {  // touch: a tap reads the card under it, a second tap (or one elsewhere) puts it away
        const i = cardAt(e);
        pinned = i === pinned ? -1 : i;
        opts.onPoint?.(pinned >= 0 ? cards[pinned].j : null, e.clientX, e.clientY);
      }
    };
    const onLeave = () => { if (!drag && fine) point(-1, { clientX: 0, clientY: 0 }); };
    const putAway = e => { if (pinned >= 0 && e.target !== canvas) { pinned = -1; opts.onPoint?.(null); } };
    canvas.addEventListener('pointerdown', onDown);
    addEventListener('pointermove', onMove, { passive: true });
    addEventListener('pointerup', onUp);
    addEventListener('pointercancel', onUp);
    addEventListener('pointerdown', putAway, true);
    addEventListener('scroll', putAway, { passive: true });
    canvas.addEventListener('pointerleave', onLeave);

    /* The camera. Each chapter is a shot: a direction (azimuth, elevation), what it looks at, and the points that must
       be in frame. resize() finds, for each shot, how far back the camera stands and where the view is shifted so those
       points fill the chapter's free space; frame() moves between the shots as the story moves, eased at both ends. */
    const SHOT = [
      { az: 0, el: .52, tgt: [0, .2, 0] },       // 0 arrival: from above the plane, the rings open
      { az: -.42, el: .5, tgt: [0, 0, 0] },      // 1 sources: pulled back and turned, the boards all around
      { az: .3, el: .2, tgt: [0, -.25, 0] },     // 2 ghosts: low, watching them fall away
      { az: 0, el: 1.08, tgt: [0, 0, 0] },       // 3 fit: from above, distance from the centre reads as fit
      { az: .08, el: .04, tgt: [.34, .62, 0] },  // 4 rewrite: level with the page, in close
    ];
    const SHEET4 = new THREE.Vector3(-.5, 0, 0), DOCK = new THREE.Vector3(1.62, .78, .35), CARD4 = small ? 1.25 : 1.12;
    // chapter 2: the left-out postings, pulled to the front of the orbit and hanging under it
    const GHOST_A = camA(SHOT[2].az), GHOST_STEP = small ? .7 : .52;
    const ghostAt = (gi, out = new THREE.Vector3()) => {
      const a = GHOST_A + (gi - 1) * GHOST_STEP, r = RADII[2] * 1.06;
      return out.set(Math.cos(a) * r, -1.55 - (gi % 2) * .55, Math.sin(a) * r);
    };
    const ring = (r, y, n = 24) => Array.from({ length: n }, (_, i) => { const a = i / n * Math.PI * 2; return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r); });
    const box = (c, hw, hh) => [new THREE.Vector3(c.x - hw, c.y - hh, c.z), new THREE.Vector3(c.x + hw, c.y - hh, c.z), new THREE.Vector3(c.x - hw, c.y + hh, c.z), new THREE.Vector3(c.x + hw, c.y + hh, c.z)];
    function fitPoints(k) {
      const cw = CW / 2 * CARD, ch = CH / 2 * CARD + .12, sheetBox = box(new THREE.Vector3(), SHEET_W / 2, SHEET_H / 2);
      if (k === 4) {  // the top of the page (its lower part runs off the bottom) and the job beside it
        const top = SHEET_H / 2, cut = top - SHEET_H * .62;
        return [new THREE.Vector3(SHEET4.x - SHEET_W / 2, SHEET4.y + top, 0), new THREE.Vector3(SHEET4.x + SHEET_W / 2, SHEET4.y + top, 0),
                new THREE.Vector3(SHEET4.x - SHEET_W / 2, SHEET4.y + cut, 0), ...box(DOCK, CW / 2 * CARD4 * 1.08, CH / 2 * CARD4 * 1.08)];
      }
      if (k === 3) {  // the outer score ring, and every card at its score's distance
        const far = Math.max(scoreR(SCORE_RING[2]) + .25, ...cards.filter(c => !c.j.ghost).map(c => c.fitR + cw * .8));
        return [...ring(far, 0), ...sheetBox];
      }
      const pts = [...ring(RADII[2] + cw * .85, ch), ...ring(RADII[2] + cw * .85, -ch), ...sheetBox];
      if (k === 2) for (let gi = 0; gi < (small ? 2 : 3); gi++) pts.push(...box(ghostAt(gi), cw * 1.05, ch * 1.05));
      if (k === 1) pts.push(...nodes.map(p => p.clone().multiplyScalar(1.08).setY(p.y + .5)), ...nodes.map(p => p.clone().multiplyScalar(1.08).setY(p.y - .3)));
      return pts;
    }
    const tmp = new THREE.PerspectiveCamera(30, 1, .1, 400), pv = new THREE.Vector3();
    const dirOf = (az, el) => new THREE.Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
    function solve(k) {
      const sh = SHOT[k], a = opts.area?.(k) || { x0: w * .5, x1: w, y0: 0, y1: h };
      const tgt = new THREE.Vector3(...sh.tgt), dir = dirOf(sh.az, sh.el), pts = fitPoints(k);
      const aw = Math.max(40, a.x1 - a.x0), ah = Math.max(40, a.y1 - a.y0);
      tmp.aspect = w / h; tmp.updateProjectionMatrix();
      const bounds = d => {
        tmp.position.copy(tgt).addScaledVector(dir, d); tmp.lookAt(tgt); tmp.updateMatrixWorld();
        let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
        for (const p of pts) {
          pv.copy(p).project(tmp);
          if (pv.z > 1) return null;
          const x = pv.x * w / 2, y = -pv.y * h / 2;
          x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        }
        return { x0, x1, y0, y1 };
      };
      let lo = 2, hi = 260, bb = null;
      for (let i = 0; i < 28; i++) {
        const d = (lo + hi) / 2, b = bounds(d);
        if (b && b.x1 - b.x0 <= aw && b.y1 - b.y0 <= ah) { hi = d; bb = b; } else lo = d;
      }
      bb = bb || bounds(hi) || { x0: 0, x1: 0, y0: 0, y1: 0 };
      const cx = (a.x0 + a.x1) / 2 - (bb.x0 + bb.x1) / 2, cy = (a.y0 + a.y1) / 2 - (bb.y0 + bb.y1) / 2;
      return { az: sh.az, el: sh.el, tgt, d: hi, vx: w / 2 - cx, vy: h / 2 - cy };
    }
    let w = 0, h = 0, shots = [];
    function resize() {
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      w = r.width; h = r.height;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      streamMat.uniforms.uH.value = nodeMat.uniforms.uH.value = h;
      shots = SHOT.map((_, k) => solve(k));
    }

    let story = 0, target = 0, raf = 0, running = false, visible = true, last = performance.now(), t0 = last;
    let ready = false, jobsIn = false, introT0 = 0, frozen = false;
    const v = new THREE.Vector3(), camTgt = new THREE.Vector3(), camDir = new THREE.Vector3();

    function place(el, p, o) {
      if (!el) return;
      if (o < .01) { if (el._o !== 0) { el.style.opacity = 0; el._o = 0; } return; }
      pv.copy(p).project(camera);
      if (pv.z > 1) { el.style.opacity = 0; el._o = 0; return; }
      const x = Math.round((pv.x + 1) / 2 * w), y = Math.round((1 - pv.y) / 2 * h);
      el.style.transform = `translate3d(${x}px,${y}px,0)`;
      if (Math.abs((el._o ?? -1) - o) > .01) { el.style.opacity = o.toFixed(2); el._o = o; }
    }

    function frame(now) {
      if (!shots.length) resize();
      if (!shots.length) { if (running && !still) raf = requestAnimationFrame(frame); return; }
      const dt = Math.min(.05, (now - last) / 1000); last = now;
      const time = still ? 0 : (now - t0) / 1000;
      story = still ? target : lerp(story, target, 1 - Math.pow(.0025, dt));
      if (Math.abs(story - target) < .0005) story = target;
      const s = Math.max(0, Math.min(4, story)), exit = smooth(clamp01(story - 4));
      // the arrival: 0..1 over its first seconds (1 at once when still)
      const q = still || !introT0 ? 1 : clamp01((now - introT0) / 2600);

      // the shot, eased between chapters
      const k0 = Math.min(3, Math.floor(s)), f = smooth(s - k0), A = shots[k0], B = shots[k0 + 1];
      const az = lerp(A.az, B.az, f) + (1 - outCubic(q)) * -.75 + (still ? 0 : Math.sin(time * .06) * .035 * (1 - span(s, 2.5, 3.2)));
      const el = lerp(A.el, B.el, f) + (1 - outCubic(q)) * .38;
      const d = Math.exp(lerp(Math.log(A.d), Math.log(B.d), f)) * lerp(2.5, 1, outExpo(q)) * lerp(1, .45, exit);
      camTgt.lerpVectors(A.tgt, B.tgt, f);
      camera.position.copy(camTgt).addScaledVector(camDir.copy(dirOf(az, el)), d);
      camera.lookAt(camTgt);
      camera.setViewOffset(w, h, lerp(A.vx, B.vx, f), lerp(A.vy, B.vy, f), w, h);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();  // the labels below are placed with this frame's camera, not the last one's

      // chapter weights
      const src = bump(s, 1, .8), fitW = span(s, 2.2, 2.95), rew = span(s, 3.15, 3.8);
      const motion = still ? 0 : lerp(1, .45, span(s, .6, 1.4)) * (1 - fitW);

      // rings: drawn on arrival; they become score levels in chapter 3, then fade for the close-up
      rings.forEach((rg, i) => {
        const r = lerp(RADII[i], scoreR(SCORE_RING[i]), fitW);
        rg.scale.set(r, 1, r);
        rg.geometry.setDrawRange(0, Math.max(2, Math.round((N_RING + 1) * clamp01(q * 1.6 - i * .12))));
        rg.material.opacity = (.13 + fitW * .26) * (1 - rew) * clamp01(q * 2);
      });

      // the streams from the sources
      streamMat.uniforms.uOpacity.value = src * .95; nodeMat.uniforms.uOpacity.value = src;
      stream.visible = nodePts.visible = src > .005;
      if (stream.visible) {
        for (let i = 0; i < N_STREAM; i++) {
          const sd = seeds[i], n = nodes[sd.src], t = ((still ? sd.ph : time * sd.v + sd.ph) % 1);
          const a = Math.atan2(n.z, n.x), r0 = R_SRC, r1 = RADII[1] + (i % 3 - 1) * .5;
          const am = a + .55 * t * t + t * .35, r = lerp(r0, r1, outCubic(t));
          streamPos[i * 3] = Math.cos(am) * r; streamPos[i * 3 + 1] = lerp(n.y, 0, t); streamPos[i * 3 + 2] = Math.sin(am) * r;
          streamA[i] = Math.sin(Math.PI * t) * (.55 + sd.tw);
        }
        streamGeo.attributes.position.needsUpdate = true; streamGeo.attributes.alpha.needsUpdate = true;
      }
      srcLabels.forEach((lb, i) => place(lb, v.copy(nodes[i]).setY(nodes[i].y + .32), src * clamp01(q * 3 - 1)));
      ringLabels.forEach((lb, i) => { const r = scoreR(SCORE_RING[i]); place(lb, v.set(Math.cos(LABEL_A) * r, 0, Math.sin(LABEL_A) * r), bump(s, 3, .75) * (1 - exit)); });

      // the resume: turns a little while the cards circle; faces you in close-up, marked for the job
      const sheetIn = still ? 1 : outCubic(clamp01((q - .05) / .55));
      sheet.position.lerpVectors(v.set(0, still ? 0 : Math.sin(time * .5) * .05, 0), SHEET4, span(s, 3.15, 3.8));
      sheet.lookAt(camera.position);
      sheet.rotateY(lerp(-.34 + (still ? 0 : Math.sin(time * .22) * .1), 0, Math.max(fitW, span(s, 3.1, 3.7))) + (1 - sheetIn) * -1.3);
      sheet.scale.setScalar(lerp(.7, 1, sheetIn));
      sheetFaceA.opacity = sheet.material[1].opacity = sheetIn;
      sheetFaceB.opacity = span(s, 3.45, 3.9) * sheetIn;

      // the cards
      if (!drag && Math.abs(spinV) > .001) { spin += spinV * dt; spinV *= Math.pow(.05, dt); }
      cards.forEach((c, i) => {
        const held = i === hover || i === pinned;
        c.lift = still ? (held ? 1 : 0) : lerp(c.lift, held ? 1 : 0, 1 - Math.pow(.0005, dt));
        c.ang += dt * c.speed * motion * (1 - c.lift);
      });
      for (const c of cards) {
        const j = c.j;
        // the orbit angle; in chapter 3 every card goes to its own place around the rings, evenly spread
        let ang = c.a0 + c.ang + spin * (1 - fitW);
        if (!j.ghost) ang += wrapAngle(c.fitA - ang) * fitW;
        let r = lerp(RADII[c.ring], c.fitR, j.ghost ? 0 : fitW), y = (still ? 0 : Math.sin(time * .55 + c.a0 * 3) * .07) * (1 - fitW);
        let op = 1, sc = CARD, tumble = 0;
        if (j.ghost) {
          // Greyed and marked "Left out" as chapter 2 nears; pulled out of the orbit to its front, where they hang under
          // it while the chapter reads; then they fall away before chapter 3.
          const out = s > 1.3;
          if (out !== c.out) { c.out = out; cardCanvas(j, { small, out, canvas: c.canvas }); c.tex.needsUpdate = true; }
          const ej = outCubic(clamp01((s - 1.3 - c.drop * .15) / .6)), gone = span(s, 2.25 + c.drop * .12, 2.8);
          ghostAt(c.gi, v);
          ang += wrapAngle(Math.atan2(v.z, v.x) - ang) * ej;
          r = lerp(r, Math.hypot(v.x, v.z), ej); y = lerp(y, v.y, ej) - gone * gone * 7;
          tumble = ej * (.18 + c.drop * .22) + gone * 1.8; op = 1 - gone;
        }
        v.set(Math.cos(ang) * r, y, Math.sin(ang) * r);
        if (j.ghost) { /* placed above */ } else if (c.focus) {  // comes in beside the resume; its score climbs to the rewrite's
          v.lerp(DOCK, rew); sc = lerp(CARD, CARD4, rew);
          const shown = Math.round(lerp(j.score ?? 0, j.after ?? j.score ?? 0, span(s, 3.55, 3.95)));
          if (shown !== c.scoreShown) { c.scoreShown = shown; cardCanvas(j, { small, score: shown, canvas: c.canvas }); c.tex.needsUpdate = true; }
        } else {        // the rest step back for the close-up
          const away = span(s, 3.1, 3.55); v.x *= 1 + away * .6; v.z *= 1 + away * .6; op = 1 - away;
        }
        // arriving: from far out, along a curve, staggered (cards that come later, with today's jobs, arrive then)
        const qa = still || !introT0 ? 1 : clamp01((now - Math.max(introT0, c.born)) / 2600);
        if (qa < 1) {
          const a = outCubic(clamp01((qa * 2.6 - c.delay) / 1.35));
          const bend = Math.sin(Math.PI * a) * 3;
          v.set(lerp(c.from.x, v.x, a) + bend * Math.cos(c.a0), lerp(c.from.y, v.y, a), lerp(c.from.z, v.z, a) + bend * Math.sin(c.a0));
          op *= clamp01(a * 2.2); sc *= lerp(.55, 1, a);
        }
        if (c.lift > .001) v.lerp(camera.position, c.lift * .1);
        c.mesh.position.copy(v);
        c.mesh.lookAt(camera.position);
        c.mesh.rotateY((c.focus ? lerp(.16, -.08, rew) : .16) * (1 - c.lift) * (1 - fitW * .6));
        if (tumble) c.mesh.rotateOnAxis(c.axis, tumble);
        c.mesh.scale.setScalar(sc * (1 + c.lift * .12));
        c.face.opacity = c.edge.opacity = op;
        // depth: the back of the orbit sinks into the night (not in the top-down view or the close-up)
        const far = clamp01((v.distanceTo(camera.position) - camera.position.distanceTo(camTgt)) / (RADII[2] * 1.3));
        const shade = lerp(1, .38, far * (1 - fitW) * (1 - rew) * (1 - c.lift));
        c.face.color.setScalar(shade); c.edge.color.setHex(0xe4e7ef).multiplyScalar(shade);
        c.mesh.visible = op > .01;
        c.mesh.renderOrder = c.lift > .5 ? 4 : c.focus ? 3 : 1;
      }
      renderer.render(scene, camera);
      if (running && !still) raf = requestAnimationFrame(frame);
    }

    function start() { if (running || !visible || !ready) return; running = true; last = performance.now(); raf = requestAnimationFrame(frame); }
    function pause() { running = false; cancelAnimationFrame(raf); }
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; visible && !document.hidden ? start() : pause(); });
    io.observe(canvas);
    const onVis = () => (document.hidden ? pause() : visible && start());
    document.addEventListener('visibilitychange', onVis);
    const ro = new ResizeObserver(() => { resize(); if (still && ready) frame(performance.now()); });
    ro.observe(canvas);
    resize();
    setJobs(opts.jobs || [], opts.focus);

    // The first frame waits for the faces' fonts (and, briefly, today's jobs), so nothing arrives in a stand-in face.
    const fonts = document.fonts ? Promise.all([`600 70px ${SANS}`, `400 48px ${SANS}`, `400 30px ${SERIF}`, `700 30px ${SERIF}`, `italic 400 30px ${SERIF}`]
      .map(f => document.fonts.load(f).catch(() => null))) : Promise.resolve();
    const waitJobs = new Promise(ok => { const t = setInterval(() => { if (jobsIn || frozen) { clearInterval(t); ok(); } }, 60); setTimeout(() => { clearInterval(t); ok(); }, 1600); });
    Promise.race([Promise.all([fonts, waitJobs]), new Promise(ok => setTimeout(ok, 2400))]).then(() => {
      if (frozen) return;
      cards.forEach(c => { cardCanvas(c.j, { small, out: c.out, score: c.scoreShown, canvas: c.canvas }); c.tex.needsUpdate = true; });
      drawSheet(focusJob);
      ready = true; introT0 = performance.now(); t0 = introT0;
      opts.onReady?.();
      if (still) frame(performance.now()); else start();
    });

    return {
      setJobs(jobs, focus) { setJobs(jobs, focus); if (ready) { introT0 = introT0 || performance.now(); if (still) frame(performance.now()); } },
      setStory(s) { target = s; if (still && ready) frame(performance.now()); },
      layout() { resize(); if (still && ready) frame(performance.now()); },
      stop() {
        frozen = true; pause(); io.disconnect(); ro.disconnect(); document.removeEventListener('visibilitychange', onVis);
        canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointerleave', onLeave);
        removeEventListener('pointermove', onMove); removeEventListener('pointerup', onUp); removeEventListener('pointercancel', onUp);
        removeEventListener('pointerdown', putAway, true); removeEventListener('scroll', putAway);
        cards.forEach(c => { c.tex.dispose(); c.face.dispose(); c.edge.dispose(); });
        sheetTexA.dispose(); sheetTexB.dispose(); streamGeo.dispose(); nodeGeo.dispose(); renderer.dispose();
        hud && (hud.textContent = '');
      },
    };
  }

  window.Orbit = { mount };
})();
