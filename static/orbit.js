/* The landing page's 3D scene: your resume at the centre, today's openings in orbit around it.

   Orbit.mount(canvas, opts) draws it with three.js (global THREE, r128) and returns a handle:
     setJobs(jobs, focus)  today's openings from /api/sample, each with the link to its posting; focus is the one the
                           story rewrites the resume for
     setStory(s)           where the reader is, 0..4, with fractions while the page glides between chapters:
                             0  arrival: the resume at the centre, the openings circling it on one ring
                             1  sources: the camera pulls back; postings stream in from the companies' own boards
                             2  ghosts: stale and test postings fly at the orbit, are marked "Left out" and fall away
                             3  fit: from above, every opening moves to the ring of its score, best fits closest
                             4  rewrite: in close on the resume, the focus job beside it, its score climbing
     layout()              fit each chapter's shot to opts.area(k) again (call when the words beside it change size)
     rects()               where each card and the page sit on screen now, in CSS pixels (for tests)
     stop()                stops drawing and frees the GPU memory
   opts.area(k) is the free space chapter k may use, in the canvas's CSS pixels {x0, x1, y0, y1}. Each chapter is a
   fixed camera shot fitted into that space, so the scene never covers the words, and it comes to rest whenever the
   page does. opts.hud is an element laid over the canvas for the scene's labels (crisp DOM text, not textures).
   opts.links is an element over the canvas for the openings' links: one real <a> per card, kept on its card every
   frame, so a click, a middle-click or Tab and Enter opens the posting on the employer's own site.
   opts.resume is the resume set on the page at the centre (landing.js's sample), drawn as real typeset text.
   opts.onPoint(job | null, x, y): a card pointed at, focused or tapped. Dragging sideways spins the orbit.

   Cards never overlap. The openings share one ring, evenly spaced and turning together, and every shot looks down on
   it steeply enough that neighbours clear each other and the page at the centre. The left-out postings never join the
   ring; they hang below its front, and chapter 3 spreads its places apart where scores bunch up.
   Without WebGL the page reads the same; with reduced motion (opts.still) there is no arrival and no drift, only a
   still frame per chapter. */
(() => {
  const DPR = Math.min(window.devicePixelRatio || 1, 2);
  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp01 = t => (t < 0 ? 0 : t > 1 ? 1 : t);
  const smooth = t => t * t * (3 - 2 * t);
  const smoother = t => t * t * t * (t * (t * 6 - 15) + 10);          // no jolt where a move starts or ends
  const outCubic = t => 1 - Math.pow(1 - t, 3);
  const outQuart = t => 1 - Math.pow(1 - t, 4);
  const span = (s, a, b) => smooth(clamp01((s - a) / (b - a)));      // 0 before a, 1 after b
  const bump = (s, c, w) => smooth(clamp01(1 - Math.abs(s - c) / w)); // 1 at c, 0 beyond c ± w
  const wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a));
  // the same opening: the key when both have one, else what it says
  const same = (a, b) => !!a && !!b && (a.key && b.key ? a.key === b.key
    : a.title === b.title && a.company === b.company && (a.where || '') === (b.where || ''));

  // Postings a scraped feed carries and Offerava leaves out (chapter 2). Clearly labelled as such, and never links.
  const GHOSTS = [
    { title: 'Software Engineer', company: 'Posted 7 months ago', ghost: 'old' },
    { title: 'Software engineer test', company: 'A recruiter’s test listing', ghost: 'test' },
    { title: 'Junior Developer', company: 'Reposted 6 times', ghost: 'dupe' },
  ];
  // Where the jobs come from (chapter 1): the boards and career sites the copy names.
  const SOURCES = ['Greenhouse', 'Lever', 'Ashby', 'Workday', 'Amazon', 'Google', 'Microsoft', 'Apple'];
  const SANS = 'Geist, system-ui, -apple-system, "Segoe UI", sans-serif';
  const DISPLAY = '"Instrument Serif", "Iowan Old Style", Georgia, serif';
  const SERIF = '"CMU Serif", "Latin Modern Roman", Georgia, "Times New Roman", serif';

  /* ------------------------------------------------------------------ the faces, drawn on 2D canvases */
  function roundRect(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  const track = (g, px) => { if ('letterSpacing' in g) g.letterSpacing = `${px}px`; };
  // One line cut to maxW with an ellipsis; up to n lines of wrapped text, the last one cut when the rest doesn't fit.
  function fitLine(g, s, maxW) {
    if (g.measureText(s).width <= maxW) return s;
    let t = s;
    while (t.length > 1 && g.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t.replace(/[\s,·–/-]+$/, '') + '…';
  }
  function wrap(g, text, maxW, n) {
    const words = String(text || '').split(/\s+/).filter(Boolean), out = [];
    // Two lines when it takes two: broken where the lines come out most even, as a headline is set.
    if (n === 2 && g.measureText(words.join(' ')).width > maxW) {
      let best = null;
      for (let i = 1; i < words.length; i++) {
        const a = words.slice(0, i).join(' '), b = words.slice(i).join(' ');
        const wa = g.measureText(a).width, wb = g.measureText(b).width, worst = Math.max(wa, wb);
        if (wa <= maxW && wb <= maxW && (!best || worst < best.worst)) best = { a, b, worst };
      }
      if (best) return [best.a, best.b];
    }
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
  const tone = s => (s >= 70 ? ['#dcf3e5', '#0b6232'] : s >= 50 ? ['#fbefd6', '#7a4500'] : ['#ecebe7', '#55544e']);

  // A company's logo, from the site's own origin (/api/logo) so it can go into a WebGL texture; null when it has none.
  const LOGOS = new Map();
  function logoFor(domain) {
    if (!domain) return Promise.resolve(null);
    if (!LOGOS.has(domain)) LOGOS.set(domain, new Promise(ok => {
      const im = new Image();
      im.decoding = 'async';
      im.onload = () => ok(im.naturalWidth > 16 ? im : null);
      im.onerror = () => ok(null);
      im.src = `/api/logo?d=${encodeURIComponent(domain)}`;
    }));
    return LOGOS.get(domain);
  }

  /* The card, laid out on a 1024 x 512 grid and drawn at scale k: each face is redrawn at the size it is seen at
     (see sharpen() in mount), so its type is set by the browser at screen resolution, as crisp as the page's own.
     One grid: a 64 px margin all round. Top row: the company's mark and the score. Bottom: the title in at most two
     lines, then company and place. Geist for the words, tracked in a little as display sizes are; Instrument Serif for
     the score, as everywhere on the site. */
  const CARD_W = 1024, CARD_H = 512, PAD = 64, MARK = 124, BADGE_W = 204, BADGE_H = 124, GROUND = '#f6f7fa', K0 = .6;
  function drawBadge(g, x, y, score) {            // the score pill, its top-left corner at x, y
    const [bg, fg] = tone(score);
    g.fillStyle = bg; roundRect(g, x, y, BADGE_W, BADGE_H, BADGE_H / 2); g.fill();
    g.fillStyle = fg; g.font = `400 112px ${DISPLAY}`; track(g, -1);
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    const m = g.measureText(String(score)), asc = m.actualBoundingBoxAscent || 78, desc = m.actualBoundingBoxDescent || 0;
    g.fillText(String(score), x + BADGE_W / 2, y + (BADGE_H + asc - desc) / 2);
    g.textAlign = 'left'; track(g, 0);
  }
  function cardCanvas(j, o = {}) {
    const c = o.canvas || document.createElement('canvas'), k = o.k ?? c._k ?? K0;
    const W = Math.max(2, Math.round(CARD_W * k)), H = Math.max(1, Math.round(CARD_H * k));
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    c._k = k;
    const g = c.getContext('2d');
    g.setTransform(W / CARD_W, 0, 0, H / CARD_H, 0, 0); g.clearRect(0, 0, CARD_W, CARD_H);
    const ghost = !!j.ghost, out = ghost && o.out, big = !!o.small;   // phones see the cards smaller: larger type
    g.fillStyle = out ? '#9b9da7' : ghost ? '#e3e4ea' : GROUND; g.fillRect(0, 0, CARD_W, CARD_H);
    // the mark: the company's logo on a tile a step darker than the card, or its initials on a colour of its own
    const h = hue(j.company);
    if (!ghost && o.logo) {
      g.fillStyle = '#e9ebf1'; roundRect(g, PAD, PAD, MARK, MARK, 32); g.fill();
      g.save(); roundRect(g, PAD + 18, PAD + 18, MARK - 36, MARK - 36, 14); g.clip();
      g.drawImage(o.logo, PAD + 18, PAD + 18, MARK - 36, MARK - 36); g.restore();
    } else {
      g.fillStyle = out ? '#b9bbc4' : ghost ? '#cfd1d9' : `hsl(${h} 62% 89%)`; roundRect(g, PAD, PAD, MARK, MARK, 32); g.fill();
      g.fillStyle = ghost ? '#5d5f69' : `hsl(${h} 48% 27%)`; g.font = `600 ${ghost ? 64 : 50}px ${SANS}`; track(g, ghost ? 0 : -1);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(ghost ? '×' : initials(j.company), PAD + MARK / 2, PAD + MARK / 2 + 3);
      g.textAlign = 'left'; g.textBaseline = 'alphabetic'; track(g, 0);
    }
    // the score, or "Left out"
    if (!ghost && j.score != null && !o.noScore) drawBadge(g, CARD_W - PAD - BADGE_W, PAD, Math.round(o.score ?? j.score));
    else if (out) {
      g.font = `600 42px ${SANS}`; track(g, -.4);
      const bw = g.measureText('Left out').width + 72;
      g.fillStyle = '#383942'; roundRect(g, CARD_W - PAD - bw, PAD + 12, bw, 100, 50); g.fill();
      g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('Left out', CARD_W - PAD - bw / 2, PAD + 64); g.textAlign = 'left'; g.textBaseline = 'alphabetic'; track(g, 0);
    }
    // the words, from the foot up: company and place, then the title above it
    const tSize = big ? 82 : 78, mSize = big ? 52 : 50, foot = CARD_H - PAD - 6;
    g.font = `500 ${mSize}px ${SANS}`; track(g, -.2);
    g.fillStyle = out ? '#3f4049' : ghost ? '#5f616b' : '#4b4e5a';
    g.fillText(fitLine(g, `${j.company}${j.where ? ' · ' + j.where : ''}`, CARD_W - 2 * PAD), PAD, foot);
    g.font = `600 ${tSize}px ${SANS}`; track(g, -tSize * .022);
    g.fillStyle = out ? '#2f3038' : ghost ? '#41424b' : '#0d0e12';
    const tl = wrap(g, String(j.title || '').replace(/\s*\/\s*/g, ' / '), CARD_W - 2 * PAD, 2), lh = tSize * 1.08, last = foot - mSize - 34;
    tl.forEach((l, i) => g.fillText(l, PAD, last - (tl.length - 1 - i) * lh));
    track(g, 0);
    return c;
  }
  // The focus card's score on a canvas of its own, so the number can climb without redrawing the whole card: the
  // patch of the card it covers, ground and all (an opaque patch on the same ground shows no seam, nor any fringe).
  const BADGE_M = 12;
  // Drawn at its card's scale, so the two share one texel grid.
  function badgeCanvas(score, c = document.createElement('canvas'), k = c._k ?? K0) {
    const bw = BADGE_W + 2 * BADGE_M, bh = BADGE_H + 2 * BADGE_M;
    const W = Math.max(2, Math.round(bw * k)), H = Math.max(1, Math.round(bh * k));
    c.width = W; c.height = H; c._k = k;   // (setting the width clears it too)
    const g = c.getContext('2d'); g.setTransform(W / bw, 0, 0, H / bh, 0, 0);
    g.fillStyle = GROUND; g.fillRect(0, 0, bw, bh);
    drawBadge(g, BADGE_M, BADGE_M, score);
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
    // A card's face: drawn at the size it is seen at, so it needs no smaller copies; it is read as it is.
    const faceTex = cv => {
      const t = new THREE.CanvasTexture(cv);
      t.anisotropy = ANISO; t.encoding = THREE.sRGBEncoding;
      t.minFilter = THREE.LinearFilter; t.generateMipmaps = false;
      return t;
    };
    /* The page (drawn once, at one size): past about 1.4 texels a pixel, the GPU's filter starts blending in the next
       copy down of a texture and the words go soft. Leaning each lookup 0.6 of a step toward the sharper copy keeps
       them crisp without the shimmer of reading the full-size page at 2.5 texels a pixel. */
    const SHARP = THREE.ShaderChunk.map_fragment.replace('texture2D( map, vUv )', 'texture2D( map, vUv, -0.6 )');
    const sharp = m => { m.onBeforeCompile = sh => { sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', SHARP); }; return m; };
    const scene = new THREE.Scene();
    // A long lens: cards keep one size across the orbit, and their type stays square to the eye.
    const camera = new THREE.PerspectiveCamera(24, 1, .1, 800);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x1b2140, 1));
    const key = new THREE.DirectionalLight(0xffffff, .8); key.position.set(4, 7, 9); scene.add(key);
    const world = new THREE.Group(); scene.add(world);

    // Sizes. The openings share one ring (R); the lines either side of it become chapter 3's score levels.
    const N = small ? 6 : 8;
    const R = small ? 4.4 : 5.2;
    const RADII = [R * .64, R, R * 1.3];
    const SCORE_RING = [80, 60, 40];
    const LABEL_A = Math.PI / 2, LABEL_GAP = small ? .5 : .42;  // chapter 3's labels sit on the near side of each ring
    const scoreR = s => (small ? 1.4 : 1.6) + (100 - s) * (small ? .08 : .09);
    const CW = 1.8, CH = .9, CARD = small ? 1.4 : 1.3, CARD3 = CARD * .92;
    const SHEET_W = 2.1, SHEET_H = 2.97, SHEET0 = small ? .78 : .86;   // the page sits a little smaller while the cards circle it
    const SPEED = .05;                                    // the ring's turn, radians a second

    // Rings: lines drawn as they arrive, faint.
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
        void main(){ vA = alpha; vec4 mv = modelViewMatrix * vec4(position, 1.); gl_PointSize = uSize * uH / 900. * (10. / -mv.z); gl_Position = projectionMatrix * mv; }`,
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
    // heights: neighbours alternate between two rows, so their labels never meet
    const SRC_Y = small ? [3.1, 1.2, 3.1, 1.2, 3.1, 1.2, 3.1, 1.2] : [1.15, 2.1, 1.15, 2.1, 1.15, 2.1, 1.15, 2.1];
    const camA = az => Math.atan2(Math.cos(az), Math.sin(az));   // where a shot's camera stands, as an angle round the orbit
    // In a straight line behind the ring as chapter 1's camera sees it, evenly spaced: two level rows on screen (on an
    // arc, the ends swing toward the camera and the rows bend into each other).
    const FAR = camA(-.42) + Math.PI, fx = Math.cos(FAR), fz = Math.sin(FAR);
    const SRC_D = small ? 5.4 : 6.4, SRC_HALF = small ? 5.2 : 6.6;
    const srcAt = i => {
      const x = (i / (SOURCES.length - 1) - .5) * 2 * SRC_HALF;
      return new THREE.Vector3(fx * SRC_D - fz * x, SRC_Y[i], fz * SRC_D + fx * x);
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
    const sheetFaceA = sharp(new THREE.MeshBasicMaterial({ map: sheetTexA, transparent: true }));
    const sheet = new THREE.Mesh(sheetGeo, [sheetFaceA, edgeMat()]);
    world.add(sheet);
    let sheetTexB = tex(sheetCanvas(null, { small }));
    const sheetFaceB = sharp(new THREE.MeshBasicMaterial({ map: sheetTexB, transparent: true, opacity: 0, depthWrite: false }));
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

    /* ------------------------------------------------------------------ the cards */
    const cardGeo = slab(CW, CH, .11, .03);
    const U = CW / CARD_W;                                   // card units per canvas pixel
    const links = opts.links;
    let cards = [], ghosts = [], focusJob = null;
    const items = () => [...cards, ...ghosts];

    function dispose(c) {
      world.remove(c.mesh); c.face.dispose(); c.edge.dispose();
      [c.tex, c.texIn, c.texOut].forEach(t => t?.dispose());
      if (c.badge) { c.badge.tex.dispose(); c.badge.mat.dispose(); c.badge.mesh.geometry.dispose(); }
      c.link?.remove();
    }
    // Redraws a card at its scale (c.k), its score plate with it.
    const paint = c => {
      cardCanvas(c.j, { small, logo: c.logo, noScore: !!c.badge, canvas: c.canvas, k: c.k }); c.tex.needsUpdate = true;
      if (c.badge) { badgeCanvas(Math.round(c.shown ?? 0), c.badge.canvas, c.k); c.badge.tex.needsUpdate = true; }
    };

    function makeCard(j, i, n) {
      const isFocus = j === focusJob;
      const cv = cardCanvas(j, { small, noScore: isFocus, k: K0 }), t = faceTex(cv);
      const face = new THREE.MeshBasicMaterial({ map: t, transparent: true }), edge = edgeMat();
      const mesh = new THREE.Mesh(cardGeo, [face, edge]);
      world.add(mesh);
      const c = { j, mesh, face, edge, tex: t, canvas: cv, k: K0, a: i / n * Math.PI * 2, lift: 0, focus: isFocus, shown: j.score,
                  born: performance.now(), delay: .08 + i * .07, rect: { x0: 0, y0: 0, x1: 0, y1: 0 }, on: false };
      mesh.userData.item = c;
      if (isFocus) {  // its score on a plate of its own, so it can climb in chapter 4 without redrawing the card
        const bc = badgeCanvas(Math.round(j.score ?? 0), undefined, K0), bt = faceTex(bc);
        const bm = new THREE.MeshBasicMaterial({ map: bt, transparent: true, depthWrite: false });
        const bmesh = new THREE.Mesh(new THREE.PlaneGeometry((BADGE_W + 2 * BADGE_M) * U, (BADGE_H + 2 * BADGE_M) * U), bm);
        bmesh.position.set((CARD_W - PAD - BADGE_W / 2 - CARD_W / 2) * U, (CARD_H / 2 - PAD - BADGE_H / 2) * U, .031);
        bmesh.renderOrder = 6; mesh.add(bmesh);
        c.badge = { mesh: bmesh, mat: bm, tex: bt, canvas: bc };
      }
      if (links && /^https?:\/\//.test(j.url || '')) {
        const a = document.createElement('a');
        let host = ''; try { host = new URL(j.url).hostname.replace(/^www\./, ''); } catch {}
        a.className = 'orbit-link'; a.href = j.url; a.target = '_blank'; a.rel = 'noopener';
        a.draggable = false; a.style.visibility = 'hidden';
        const sr = document.createElement('span'); sr.className = 'sr-only';
        sr.textContent = `${j.full || j.title} at ${j.company}${j.where ? ', ' + j.where : ''}. Scores ${j.score} for the sample resume`
          + `${j.after > j.score ? `, ${j.after} after a rewrite` : ''}. Opens the posting${host ? ' on ' + host : ''} in a new tab.`;
        a.append(sr);
        a.addEventListener('focus', () => { focusI = items().indexOf(c); const r = c.rect; opts.onPoint?.(j, r.x1 + canvasLeft() - 12, r.y0 + canvasTop() + 6); });
        a.addEventListener('blur', () => { focusI = -1; if (hover < 0) opts.onPoint?.(null); });
        links.append(a); c.link = a;
      }
      return c;
    }
    function makeGhost(j, gi) {
      const cvIn = cardCanvas(j, { small, k: K0 }), cvOut = cardCanvas(j, { small, out: true, k: K0 });
      const texIn = faceTex(cvIn), texOut = faceTex(cvOut);
      const face = new THREE.MeshBasicMaterial({ map: texIn, transparent: true, opacity: 0 }), edge = edgeMat();
      const mesh = new THREE.Mesh(cardGeo, [face, edge]); mesh.visible = false;
      world.add(mesh);
      const c = { j, mesh, face, edge, texIn, texOut, gi, out: false, lift: 0, drop: (gi * .37) % 1,
                  axis: new THREE.Vector3(.3 + gi * .2, -.5, .4 - gi * .3).normalize(), rect: { x0: 0, y0: 0, x1: 0, y1: 0 } };
      mesh.userData.item = c;
      return c;
    }

    function setJobs(jobs, focus) {
      [...cards, ...ghosts].forEach(dispose);
      hover = focusI = pinned = -1; opts.onPoint?.(null);
      let real = (jobs || []).filter(j => !j.ghost).slice(0, N).map(j => ({ ...j }));
      if (focus && !real.some(j => same(j, focus))) real = [{ ...focus }, ...real.slice(0, N - 1)];
      focusJob = real.find(j => same(j, focus)) || real[0] || null;
      // Round the ring, the strongest fits alternate with the weakest, so in chapter 3 neighbours sit at different
      // distances from the centre and never bunch up.
      const byScore = [...real].sort((a, b) => (b.score ?? 0) - (a.score ?? 0)), order = [];
      while (byScore.length) { order.push(byScore.shift()); if (byScore.length) order.push(byScore.pop()); }
      cards = order.map((j, i) => makeCard(j, i, order.length));
      ghosts = GHOSTS.slice(0, small ? 2 : 3).map((j, gi) => makeGhost({ ...j }, gi));
      fitPlaces();
      fitPlan = null;
      drawSheet(focusJob);
      if (!ready && real.length) jobsIn = true;
      if (w) shots = SHOT.map((_, k) => solve(k));  // chapter 3's frame depends on the scores
      // logos: a card is redrawn when its company's arrives (the first frame waits a moment for them)
      for (const c of cards) logoFor(c.j.domain).then(im => { if (im && cards.includes(c)) { c.logo = im; paint(c); } });
    }

    /* Chapter 3's places: each opening at its score's distance, spread round the ring in ring order, clear of the
       labels' gap. Seen from the shot above, where two would touch they are eased apart along the ring, and one that
       would touch the page at the centre moves out along its bearing (a hair further than its score says). */
    function fitPlaces() {
      const n = cards.length;
      if (!n) return;
      const lo = LABEL_A + LABEL_GAP + .16, hi = LABEL_A + Math.PI * 2 - LABEL_GAP - .16;
      const s3 = Math.sin(SHOT[3].el), hw = CW / 2 * CARD3 * 1.16, hh = CH / 2 * CARD3 * 1.24;   // half sizes, with room
      const pw = SHEET_W / 2 * SHEET0 + .14, ph = SHEET_H / 2 * SHEET0 + .14;
      const A = cards.map((_, i) => lo + (i + .5) / n * (hi - lo)), r = cards.map(c => scoreR(c.j.score ?? 50));
      const X = i => r[i] * Math.cos(A[i]), Y = i => r[i] * Math.sin(A[i]) * s3;   // where the shot from above puts it
      for (let it = 0; it < 1500; it++) {
        let moved = false;
        for (let i = 0; i < n; i++) {
          if (Math.abs(X(i)) < pw + hw && Math.abs(Y(i)) < ph + hh) { r[i] += .03; moved = true; }
          for (let k = i + 1; k < n; k++) {
            if (Math.abs(X(i) - X(k)) < 2 * hw && Math.abs(Y(i) - Y(k)) < 2 * hh) { A[i] -= .003; A[k] += .003; moved = true; }
          }
        }
        for (let i = 0; i < n; i++) A[i] = Math.min(hi, Math.max(lo, A[i]));
        if (!moved) break;
      }
      cards.forEach((c, i) => { c.fitA = A[i]; c.fitR = r[i]; });
    }

    /* Hands on: drag sideways to spin the orbit (it coasts a little after you let go). Point at a card, or Tab to it,
       to read it: the ring stops while you do, and that card comes forward. A click opens the posting (its link); a
       left-out posting only explains itself. */
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
    let spin = 0, spinV = 0, drag = null, hover = -1, focusI = -1, pinned = -1, hold = 0, rot = 0, fitNow = 0;
    const fine = matchMedia('(pointer: fine)').matches;
    const canvasLeft = () => canvas.getBoundingClientRect().left, canvasTop = () => canvas.getBoundingClientRect().top;
    function itemAt(e) {
      const r = canvas.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const list = items().filter(c => c.mesh.visible && c.face.opacity > .4);
      const hit = ray.intersectObjects(list.map(c => c.mesh), false)[0];
      return hit ? items().indexOf(hit.object.userData.item) : -1;
    }
    function point(i, e) {
      if (i === hover) { if (i >= 0) opts.onPoint?.(items()[i].j, e.clientX, e.clientY); return; }
      hover = i;
      if (i >= 0) opts.onPoint?.(items()[i].j, e.clientX, e.clientY);
      else if (focusI < 0) opts.onPoint?.(null);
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
          const d = -dx * .0065 * (1 - fitNow);   // the front of the ring follows the hand
          // the speed it's let go at: averaged over the last few moves and capped, so a flick turns it gently on
          const v = Math.max(-2.2, Math.min(2.2, d / Math.max(.016, (now - drag.t) / 1000)));
          spin += d; spinV = spinV * .6 + v * .4;
          drag.x = e.clientX; drag.t = now;
          if (still) frame(performance.now());
        }
        return;
      }
      if (!fine || e.pointerType === 'touch') return;
      const t = e.target;
      if (t?.classList?.contains('orbit-link')) point(cards.findIndex(c => c.link === t), e);
      else point(t === canvas ? itemAt(e) : -1, e);  // over the words, nothing is pointed at
    };
    const onUp = e => {
      if (!drag || e.pointerId !== drag.id) return;
      const moved = drag.moved;
      canvas.classList.remove('dragging'); drag = null;
      if (moved) {  // a drag that began on a card spins the orbit; it doesn't also open the posting
        const kill = ev => { ev.preventDefault(); ev.stopPropagation(); };
        addEventListener('click', kill, { capture: true, once: true });
        setTimeout(() => removeEventListener('click', kill, { capture: true }), 0);
        return;
      }
      if (!fine && e.target === canvas) {  // touch: a tap on a left-out posting explains it; a second tap puts it away
        const i = itemAt(e);
        pinned = i === pinned || i < cards.length ? -1 : i;
        opts.onPoint?.(pinned >= 0 ? items()[pinned].j : null, e.clientX, e.clientY);
      }
    };
    const onLeave = e => { if (!drag && fine && !e.relatedTarget?.classList?.contains('orbit-link') && e.relatedTarget !== canvas) point(-1, { clientX: 0, clientY: 0 }); };
    const putAway = e => {
      if (e.type === 'scroll' && hover >= 0 && !drag) point(-1, e);
      if (pinned >= 0 && e.target !== canvas) { pinned = -1; opts.onPoint?.(null); }
    };
    canvas.addEventListener('pointerdown', onDown);
    links?.addEventListener('pointerdown', onDown);
    addEventListener('pointermove', onMove, { passive: true });
    addEventListener('pointerup', onUp);
    addEventListener('pointercancel', onUp);
    addEventListener('pointerdown', putAway, true);
    addEventListener('scroll', putAway, { passive: true });
    canvas.addEventListener('pointerleave', onLeave);
    links?.addEventListener('pointerout', onLeave);

    /* The camera. Each chapter is a shot: a direction (azimuth, elevation), what it looks at, and the points that must
       be in frame. resize() finds, for each shot, how far back the camera stands and where the view is shifted so those
       points fill the chapter's free space; frame() moves between the shots as the story moves. Every shot looks down
       on the ring at 29° or more, which is what keeps neighbouring cards clear of each other. */
    const SHOT = [
      { az: 0, el: .56, tgt: [0, .15, 0] },      // 0 arrival: from above the plane, the ring open
      { az: -.42, el: .52, tgt: [0, 0, 0] },     // 1 sources: pulled back and turned, the boards all around
      { az: .3, el: .5, tgt: [0, -.7, 0] },      // 2 ghosts: the left-out postings hanging under the ring's front
      { az: 0, el: 1.12, tgt: [0, 0, 0] },       // 3 fit: from above, distance from the centre reads as fit
      { az: .08, el: .04, tgt: [.34, .62, 0] },  // 4 rewrite: level with the page, in close
    ];
    const SHEET4 = new THREE.Vector3(-.5, 0, 0), DOCK = new THREE.Vector3(small ? 1.78 : 1.66, .78, .35), CARD4 = small ? 1.25 : 1.12;
    // chapter 2: the left-out postings, held off in front of the ring and below it, apart from each other
    const GHOST_A = camA(SHOT[2].az), GHOST_STEP = small ? .62 : .44;
    const ghostAt = (gi, out = new THREE.Vector3(), spread = 1) => {
      const n = small ? 2 : 3, a = GHOST_A + (gi - (n - 1) / 2) * GHOST_STEP * spread, r = R * 1.16;
      return out.set(Math.cos(a) * r, -2.3 - (gi % 2) * .6, Math.sin(a) * r);
    };
    const ring = (r, y, n = 24) => Array.from({ length: n }, (_, i) => { const a = i / n * Math.PI * 2; return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r); });
    const box = (c, hw, hh) => [new THREE.Vector3(c.x - hw, c.y - hh, c.z), new THREE.Vector3(c.x + hw, c.y - hh, c.z), new THREE.Vector3(c.x - hw, c.y + hh, c.z), new THREE.Vector3(c.x + hw, c.y + hh, c.z)];
    function fitPoints(k) {
      const cw = CW / 2 * CARD, ch = CH / 2 * CARD + .12, sheetBox = box(new THREE.Vector3(), SHEET_W / 2 * SHEET0, SHEET_H / 2 * SHEET0);
      if (k === 4) {  // the top of the page (its lower part runs off the bottom) and the job beside it
        const top = SHEET_H / 2, cut = top - SHEET_H * .62;
        return [new THREE.Vector3(SHEET4.x - SHEET_W / 2, SHEET4.y + top, 0), new THREE.Vector3(SHEET4.x + SHEET_W / 2, SHEET4.y + top, 0),
                new THREE.Vector3(SHEET4.x - SHEET_W / 2, SHEET4.y + cut, 0), ...box(DOCK, CW / 2 * CARD4 * 1.08, CH / 2 * CARD4 * 1.08)];
      }
      if (k === 3) {  // the outer score ring, and every card at its score's distance
        const far = Math.max(scoreR(SCORE_RING[2]) + .25, ...cards.map(c => c.fitR + CW / 2 * CARD3 * .9));
        return [...ring(far, 0), ...sheetBox];
      }
      const pts = [...ring(R + cw * 1.02, ch), ...ring(R + cw * 1.02, -ch), ...sheetBox];
      if (k === 2) for (let gi = 0; gi < (small ? 2 : 3); gi++) pts.push(...box(ghostAt(gi), cw * 1.05, ch * 1.05));
      if (k === 1) pts.push(...nodes.map(p => p.clone().multiplyScalar(1.08).setY(p.y + .5)), ...nodes.map(p => p.clone().multiplyScalar(1.08).setY(p.y - .3)));
      return pts;
    }
    const tmp = new THREE.PerspectiveCamera(camera.fov, 1, .1, 800), pv = new THREE.Vector3();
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
      let lo = 2, hi = 400, bb = null;
      for (let i = 0; i < 30; i++) {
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

    let story = 0, storyV = 0, target = 0, raf = 0, running = false, visible = true, last = performance.now(), t0 = last;
    let ready = false, jobsIn = false, introT0 = 0, frozen = false, fitPlan = null;
    const v = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), camTgt = new THREE.Vector3(), camDir = new THREE.Vector3(), camUp = new THREE.Vector3();

    function place(el, p, o) {
      if (!el) return;
      if (o < .01) { if (el._o !== 0) { el.style.opacity = 0; el._o = 0; } return; }
      pv.copy(p).project(camera);
      if (pv.z > 1) { el.style.opacity = 0; el._o = 0; return; }
      const x = Math.round((pv.x + 1) / 2 * w), y = Math.round((1 - pv.y) / 2 * h);
      el.style.transform = `translate3d(${x}px,${y}px,0)`;
      if (Math.abs((el._o ?? -1) - o) > .01) { el.style.opacity = o.toFixed(2); el._o = o; }
    }
    // A card's outline on screen (CSS px in the canvas): its four corners through the camera.
    const CORNERS = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, y]) => new THREE.Vector3(x * CW / 2, y * CH / 2, .03));
    const SHEET_CORNERS = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, y]) => new THREE.Vector3(x * SHEET_W / 2, y * SHEET_H / 2, .02));
    function screenRect(mesh, out, corners = CORNERS) {
      mesh.updateMatrixWorld();
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (const p of corners) {
        pv.copy(p).applyMatrix4(mesh.matrixWorld).project(camera);
        if (pv.z > 1) return null;
        const x = (pv.x + 1) / 2 * w, y = (1 - pv.y) / 2 * h;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      out.x0 = x0; out.y0 = y0; out.x1 = x1; out.y1 = y1;
      return out;
    }
    // Each link sits on its card while the card can be read; otherwise it is out of the way and out of the tab order.
    function placeLink(c, on) {
      const a = c.link;
      if (!a) return;
      if (on && screenRect(c.mesh, c.rect) && c.rect.x1 > 0 && c.rect.x0 < w && c.rect.y1 > 0 && c.rect.y0 < h) {
        const r = c.rect, x = Math.round(r.x0), y = Math.round(r.y0), cw = Math.round(r.x1 - r.x0), ch = Math.round(r.y1 - r.y0);
        if (a._x !== x || a._y !== y) { a.style.transform = `translate3d(${x}px,${y}px,0)`; a._x = x; a._y = y; }
        if (a._w !== cw || a._h !== ch) { a.style.width = `${cw}px`; a.style.height = `${ch}px`; a._w = cw; a._h = ch; }
        if (!c.on) { a.style.visibility = ''; c.on = true; }
      } else if (c.on) {
        a.style.visibility = 'hidden'; c.on = false;
        if (document.activeElement === a) a.blur();
      }
    }
    /* Sharp type at every size. A face is drawn at about 1.4 texels to each screen pixel it covers: enough over 1 that
       the filter never smears a letter across two pixels, under 2 so no texel is skipped as it moves (which would
       shimmer). When a card's size on screen takes it outside 1.1 to 1.85, it is redrawn to fit, the furthest out
       first, a few a frame (all at once in a still frame). */
    const TPP = 1.4, TPP_LO = 1.1, TPP_HI = 1.85, sr = { x0: 0, y0: 0, x1: 0, y1: 0 }, due = [];
    function sharpen(budget) {
      const pr = renderer.getPixelRatio();
      due.length = 0;
      for (const c of items()) {
        if (!c.mesh.visible || !screenRect(c.mesh, sr)) continue;
        const px = Math.max(sr.x1 - sr.x0, (sr.y1 - sr.y0) * CARD_W / CARD_H) * pr;   // its width in device pixels
        if (px < 16) continue;
        const r = CARD_W * c.face.map.image._k / px;
        if (r < TPP_LO || r > TPP_HI) due.push({ c, off: Math.abs(Math.log(r / TPP)), k: Math.min(2, px * TPP / CARD_W) });
      }
      if (due.length > budget) due.sort((a, b) => b.off - a.off);
      for (let i = 0; i < due.length && i < budget; i++) {
        const { c, k } = due[i];
        if (c.j.ghost) { cardCanvas(c.j, { small, out: c.out, canvas: c.face.map.image, k }); c.face.map.needsUpdate = true; }
        else { c.k = k; paint(c); }
      }
    }

    function frame(now) {
      if (!shots.length) resize();
      if (!shots.length) { if (running && !still) raf = requestAnimationFrame(frame); return; }
      const dt = Math.min(.05, (now - last) / 1000); last = now;
      const time = still ? 0 : (now - t0) / 1000;
      // The story follows the page on a critically damped spring: it sets off gently and settles without overshoot.
      if (still) { story = target; storyV = 0; } else {
        const om = 2 / .26, x = om * dt, ex = 1 / (1 + x + .48 * x * x + .235 * x * x * x), ch = story - target, tm = (storyV + om * ch) * dt;
        storyV = (storyV - om * tm) * ex; story = target + (ch + tm) * ex;
        if (Math.abs(story - target) < 1e-4 && Math.abs(storyV) < 1e-3) { story = target; storyV = 0; }
      }
      const s = Math.max(0, Math.min(4, story)), exit = smooth(clamp01(story - 4));
      // the arrival: 0..1 over its first seconds (1 at once when still)
      const q = still || !introT0 ? 1 : clamp01((now - introT0) / 3000), qi = outQuart(q);

      // the shot, eased between chapters
      const k0 = Math.min(3, Math.floor(s)), f = lerp(s - k0, smoother(s - k0), .4), A = shots[k0], B = shots[k0 + 1];
      const az = lerp(A.az, B.az, f) + (1 - qi) * -.6 + (still ? 0 : Math.sin(time * .06) * .03 * (1 - span(s, 2.5, 3.2)));
      const el = lerp(A.el, B.el, f) + (1 - qi) * .3;
      const d = Math.exp(lerp(Math.log(A.d), Math.log(B.d), f)) * lerp(2.1, 1, qi) * lerp(1, .5, exit);
      camTgt.lerpVectors(A.tgt, B.tgt, f);
      camera.position.copy(camTgt).addScaledVector(camDir.copy(dirOf(az, el)), d);
      camera.lookAt(camTgt);
      camera.setViewOffset(w, h, lerp(A.vx, B.vx, f), lerp(A.vy, B.vy, f), w, h);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();  // the labels below are placed with this frame's camera, not the last one's
      camUp.set(0, 1, 0).applyQuaternion(camera.quaternion);

      // chapter weights
      const src = bump(s, 1, .8), fitW = span(s, 2.2, 2.95), rew = span(s, 3.15, 3.8);
      fitNow = fitW;
      const motion = still ? 0 : lerp(1, .5, span(s, .6, 1.4)) * (1 - fitW);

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
          const a = Math.atan2(n.z, n.x), r0 = Math.hypot(n.x, n.z), r1 = R + (i % 3 - 1) * .5;
          const am = a + .55 * t * t + t * .35, r = lerp(r0, r1, outCubic(t));
          streamPos[i * 3] = Math.cos(am) * r; streamPos[i * 3 + 1] = lerp(n.y, 0, t); streamPos[i * 3 + 2] = Math.sin(am) * r;
          streamA[i] = Math.sin(Math.PI * t) * (.55 + sd.tw);
        }
        streamGeo.attributes.position.needsUpdate = true; streamGeo.attributes.alpha.needsUpdate = true;
      }
      srcLabels.forEach((lb, i) => place(lb, v.copy(nodes[i]).setY(nodes[i].y + .32), src * clamp01(q * 3 - 1)));
      ringLabels.forEach((lb, i) => { const r = scoreR(SCORE_RING[i]); place(lb, v.set(Math.cos(LABEL_A) * r, 0, Math.sin(LABEL_A) * r), bump(s, 3, .45) * (1 - exit)); });  // once the cards have settled

      // the resume: turns a little while the cards circle; faces you in close-up, marked for the job
      const sheetIn = still ? 1 : outCubic(clamp01((q - .05) / .55));
      sheet.position.lerpVectors(v.set(0, still ? 0 : Math.sin(time * .5) * .05, 0), SHEET4, span(s, 3.15, 3.8));
      sheet.up.copy(camUp); sheet.lookAt(camera.position);
      sheet.rotateY(lerp(-.3 + (still ? 0 : Math.sin(time * .22) * .08), 0, Math.max(fitW, span(s, 3.1, 3.7))) + (1 - sheetIn) * -1.3);
      sheet.scale.setScalar(lerp(.7, 1, sheetIn) * lerp(SHEET0, 1, rew));
      sheetFaceA.opacity = sheet.material[1].opacity = sheetIn;
      sheetFaceB.opacity = span(s, 3.45, 3.9) * sheetIn;

      // The ring turns as one, and stops while an opening is being read.
      const held = (hover >= 0 && hover < cards.length) || focusI >= 0;
      hold = still ? (held ? 1 : 0) : lerp(hold, held ? 1 : 0, 1 - Math.pow(.001, dt));
      if (!drag && Math.abs(spinV) > .001) { spin += spinV * dt; spinV *= Math.pow(.05, dt); }
      rot += dt * SPEED * motion * (1 - hold);
      const turn = rot + spin;
      // Chapter 3: the move to the fit places is planned once, from where the ring stood as it began, as one turn of
      // the whole ring (the shorter way round) plus each card's own small step, so no card crosses another.
      if (fitW <= 0) fitPlan = null;
      else if (!fitPlan && cards.length) {
        let sx = 0, sy = 0;
        const diffs = cards.map(c => { const dd = wrapAngle(c.fitA - (turn + c.a)); sx += Math.cos(dd); sy += Math.sin(dd); return dd; });
        const common = Math.atan2(sy, sx);
        fitPlan = cards.map((c, i) => turn + c.a + common + wrapAngle(diffs[i] - common));
      }

      cards.forEach((c, i) => {
        const j = c.j, isHeld = i === hover || i === focusI;
        c.lift = still ? (isHeld ? 1 : 0) : lerp(c.lift, isHeld ? 1 : 0, 1 - Math.pow(.0005, dt));
        const base = turn + c.a, ang = fitPlan ? lerp(base, fitPlan[i], fitW) : base;
        const r = lerp(R, c.fitR, fitW), y = (still ? 0 : Math.sin(time * .5 + c.a * 3) * .05) * (1 - fitW);
        let op = 1, sc = lerp(CARD, CARD3, fitW);
        v.set(Math.cos(ang) * r, y, Math.sin(ang) * r);
        if (c.focus) {  // comes in beside the resume; its score climbs to the rewrite's
          v.lerp(DOCK, rew); sc = lerp(sc, CARD4, rew);
          const shown = Math.round(lerp(j.score ?? 0, j.after ?? j.score ?? 0, span(s, 3.55, 3.95)));
          if (shown !== c.shown && c.badge) { c.shown = shown; badgeCanvas(shown, c.badge.canvas); c.badge.tex.needsUpdate = true; }
        } else {        // the rest step back for the close-up
          const away = span(s, 3.1, 3.55); v.x *= 1 + away * .6; v.z *= 1 + away * .6; op = 1 - away;
        }
        // arriving: each card flies straight in to its own place, from far out along its own bearing, one after another
        const qa = still || !introT0 ? 1 : clamp01((now - Math.max(introT0, c.born)) / 3000);
        if (qa < 1) {
          const a = outCubic(clamp01((qa * 2.4 - c.delay) / 1.3));
          v2.set(Math.cos(ang) * (R + 22), 9, Math.sin(ang) * (R + 22));
          v3.copy(v); v.lerpVectors(v2, v3, a);
          op *= clamp01(a * 2); sc *= lerp(.6, 1, a);
        }
        if (c.lift > .001) v.lerp(camera.position, c.lift * .05);
        c.mesh.position.copy(v);
        c.mesh.up.copy(camUp); c.mesh.lookAt(camera.position);
        c.mesh.rotateY((c.focus ? lerp(.12, -.08, rew) : .12) * (1 - c.lift) * (1 - fitW));
        c.mesh.scale.setScalar(sc * (1 + c.lift * .05));
        c.face.opacity = c.edge.opacity = op;
        if (c.badge) c.badge.mat.opacity = op;
        // depth: the back of the orbit sinks into the night (not in the top-down view or the close-up)
        const far = clamp01((v.distanceTo(camera.position) - camera.position.distanceTo(camTgt)) / (R * 1.3));
        const shade = lerp(1, .88, far * (1 - fitW) * (1 - rew) * (1 - c.lift));
        c.face.color.setScalar(shade); c.edge.color.setHex(0xe4e7ef).multiplyScalar(shade);
        if (c.badge) c.badge.mat.color.setScalar(shade);
        c.mesh.visible = op > .01;
        c.mesh.renderOrder = c.lift > .5 ? 4 : c.focus ? 3 : 1;
        placeLink(c, op > .5 && q > .55 && !stageWaiting());
      });

      // The left-out postings: they fly at the orbit as chapter 2 nears, are marked "Left out" and held off in front
      // of it, below the ring, then fall away before chapter 3. They never join the ring.
      for (const c of ghosts) {
        const inA = smoother(clamp01((s - 1.1 - c.gi * .07) / .8)), gone = span(s, 2.25 + c.drop * .12, 2.8);
        const out = s > 1.7;
        if (out !== c.out) { c.out = out; c.face.map = out ? c.texOut : c.texIn; c.face.needsUpdate = true; }
        ghostAt(c.gi, v2, 1 + gone * 1.2);   // falling, they part as they go
        // In from the side each one hangs on (the middle one rises from below), low, under the ring's plane all the
        // way: no flight crosses an opening or another flight.
        const off = c.gi - ((small ? 2 : 3) - 1) / 2;
        if (!off) v3.set(v2.x, v2.y - 7, v2.z);
        else {
          const from = GHOST_A + Math.sign(off) * (1.2 + Math.abs(off) * .2);
          v3.set(Math.cos(from) * (R + 14), v2.y - .4, Math.sin(from) * (R + 14));
        }
        v.lerpVectors(v3, v2, inA);
        v.y += (still ? 0 : Math.sin(time * .6 + c.gi * 2) * .04) - gone * gone * 7;
        const op = clamp01(inA * 1.5) * (1 - gone);
        c.mesh.position.copy(v);
        c.mesh.up.copy(camUp); c.mesh.lookAt(camera.position);
        c.mesh.rotateY(.1);
        c.mesh.rotateZ((c.gi % 2 ? .05 : -.05) * inA);
        if (gone > 0) c.mesh.rotateOnAxis(c.axis, gone * 1.8);
        c.mesh.scale.setScalar(CARD * lerp(.6, 1, inA));
        c.face.opacity = c.edge.opacity = op;
        c.mesh.visible = op > .01;
      }

      sharpen(still ? Infinity : 3);
      renderer.render(scene, camera);
      if (running && !still) raf = requestAnimationFrame(frame);
    }
    const stageWaiting = () => !!canvas.parentElement?.classList.contains('is-waiting');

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

    // The first frame waits for the faces' fonts, today's jobs and their logos (briefly), so nothing arrives in a
    // stand-in face or swaps its mark mid-flight.
    const fonts = document.fonts ? Promise.all([`600 74px ${SANS}`, `500 44px ${SANS}`, `400 112px ${DISPLAY}`, `400 30px ${SERIF}`, `700 30px ${SERIF}`, `italic 400 30px ${SERIF}`]
      .map(f => document.fonts.load(f).catch(() => null))) : Promise.resolve();
    const waitJobs = new Promise(ok => { const t = setInterval(() => { if (jobsIn || frozen) { clearInterval(t); ok(); } }, 60); setTimeout(() => { clearInterval(t); ok(); }, 1600); });
    const waitLogos = waitJobs.then(() => Promise.race([Promise.all(cards.map(c => logoFor(c.j.domain))), new Promise(ok => setTimeout(ok, 900))]));
    Promise.race([Promise.all([fonts, waitJobs, waitLogos]), new Promise(ok => setTimeout(ok, 2800))]).then(() => {
      if (frozen) return;
      cards.forEach(paint);
      ghosts.forEach(c => { cardCanvas(c.j, { small, canvas: c.texIn.image }); cardCanvas(c.j, { small, out: true, canvas: c.texOut.image }); c.texIn.needsUpdate = c.texOut.needsUpdate = true; });
      drawSheet(focusJob);
      ready = true; introT0 = performance.now(); t0 = introT0;
      opts.onReady?.();
      if (still) frame(performance.now()); else start();
    });

    return {
      setJobs(jobs, focus) { setJobs(jobs, focus); if (ready) { introT0 = introT0 || performance.now(); if (still) frame(performance.now()); } },
      setStory(s) { target = s; if (still && ready) frame(performance.now()); },
      layout() { resize(); if (still && ready) frame(performance.now()); },
      spinBy(a) { spin += a; if (still && ready) frame(performance.now()); },
      rects() {
        const out = [], r = {};
        for (const c of items()) {
          if (!c.mesh.visible || c.face.opacity < .3 || !screenRect(c.mesh, r)) continue;
          out.push({ kind: c.j.ghost ? 'ghost' : 'card', title: c.j.title, company: c.j.company, op: +c.face.opacity.toFixed(2),
                     tex: c.face.map.image.width, x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 });
        }
        if (sheetFaceA.opacity > .3 && screenRect(sheet, r, SHEET_CORNERS)) out.push({ kind: 'sheet', x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 });
        return out;
      },
      stop() {
        frozen = true; pause(); io.disconnect(); ro.disconnect(); document.removeEventListener('visibilitychange', onVis);
        canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointerleave', onLeave);
        links?.removeEventListener('pointerdown', onDown); links?.removeEventListener('pointerout', onLeave);
        removeEventListener('pointermove', onMove); removeEventListener('pointerup', onUp); removeEventListener('pointercancel', onUp);
        removeEventListener('pointerdown', putAway, true); removeEventListener('scroll', putAway);
        [...cards, ...ghosts].forEach(dispose);
        sheetTexA.dispose(); sheetTexB.dispose(); streamGeo.dispose(); nodeGeo.dispose(); renderer.dispose();
        hud && (hud.textContent = '');
        links && (links.textContent = '');
      },
    };
  }

  window.Orbit = { mount };
})();
