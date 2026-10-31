/* Landing page: glossy 3D bubbles. In the hero the big one is your resume and the small ones circling it are openings.
   As the page scrolls most of them shrink away with the hero, and a few stay with the reader down the page, out in
   the side margins, drawing slow little loops as the page moves. Two of them carry a live opening inside, a new one
   every screen or so.
   Raw WebGL, no library: each frame one fragment shader ray-marches up to 8 spheres joined by a smooth minimum, so
   bubbles that touch run together like liquid and pull apart again. With a mouse a bubble can be dragged and flung;
   on touch, a tap sets one wobbling. The hero's cluster sits around its .lp-orbit box, so the CSS decides where.
   Bubbles.mount(hero) returns { tags(jobs), stop() }; the router stops it when the landing page is left. With reduced
   motion one still frame is drawn in the hero; without WebGL the hero shows flat discs. */
window.Bubbles = (() => {
  const MAX = 8;
  const BLUE = [.137, .259, .878], SKY = [.56, .64, 1], PEARL = [.94, .945, .97], INK = [.11, .11, .14];
  // One row per bubble. In the hero: orbit radius, start angle, speed (rad/s), size, colour, tilt of the orbit away
  // from the screen, turn of the orbit within it; lengths are fractions of half the .lp-orbit box. Down the page: null
  // stays with the hero (your resume), false shrinks away as the hero leaves, or [height on the screen, start of its
  // loop, loops per 1000 px scrolled, left (-1) or right (1) margin, also on phones, carries an opening inside].
  const SPEC = [
    [0, 0, 0, .44, BLUE, 0, 0, null],  // your resume
    [.84, .5, .14, .19, PEARL, 1.05, -.25, [.3, .3, .35, -1, true, true]],
    [.8, 2.3, .11, .23, SKY, 1.15, .2, [.62, 2.2, .3, 1, true, true]],
    [.95, 3.6, .1, .13, INK, 1, -.12, false],
    [.76, 4.6, .13, .16, BLUE, 1.1, .35, false],
    [1.02, 5.6, .085, .095, SKY, 1.2, -.3, [.84, 4.1, .4, -1, false]],
    [.56, 1.2, .22, .085, PEARL, .9, .5, [.16, 1.2, .45, 1, false]],  // these two skim the big bubble in the hero
    [.58, 4.2, .19, .075, INK, .8, -.6, false],
  ];
  const TAGGED = [1, 2, 4];  // the satellites that carry an opening's name (only the first on narrow screens)

  const VERT = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
  const FRAG = `precision highp float;
uniform vec3 uRes;     // css width, css height, device pixels per css pixel
uniform vec4 uB[${MAX}];    // x, y (css px from the top left), z (towards the viewer), radius
uniform vec4 uC[${MAX}];    // colour, opacity
uniform int uN;
uniform float uK;      // how close two bubbles get before they run together (css px)
uniform float uD;      // camera distance
uniform float uT;
uniform vec3 uBg;      // the page colour, seen in the reflections
float map(vec3 q, out vec4 col) {
  float d = 1e5; col = vec4(0.);
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= uN) break;
    if (uB[i].w <= 0.) continue;
    float di = length(q - uB[i].xyz) - uB[i].w;
    float h = clamp(.5 + .5 * (d - di) / uK, 0., 1.);
    d = mix(d, di, h) - uK * h * (1. - h);
    col = mix(col, uC[i], h);
  }
  return d;
}
float dist(vec3 q) { vec4 c; return map(q, c); }
void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y * uRes.z - gl_FragCoord.y) / uRes.z;
  vec3 ro = vec3(uRes.xy * .5, uD);
  vec3 rd = normalize(vec3(px - ro.xy, -uD));
  // march only between the first and last bounding-sphere hits; most of the screen is empty and costs one test each
  float t0 = 1e9, t1 = -1.;
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= uN) break;
    if (uB[i].w <= 0.) continue;
    vec3 oc = ro - uB[i].xyz;
    float r = uB[i].w + uK, b = dot(oc, rd), h = b * b - dot(oc, oc) + r * r;
    if (h > 0.) { h = sqrt(h); t0 = min(t0, -b - h); t1 = max(t1, -b + h); }
  }
  if (t1 < 0.) { gl_FragColor = vec4(0.); return; }
  float t = max(t0, 0.), d, dm = 1e5, tm = t;
  for (int s = 0; s < 64; s++) {
    d = dist(ro + rd * t);
    if (d < dm) { dm = d; tm = t; }
    if (d < .25 || t > t1) break;
    t += d;
  }
  float a = 1. - smoothstep(.25, 1.25, dm);  // the edge fades over about a pixel instead of stepping
  if (a <= 0.) { gl_FragColor = vec4(0.); return; }
  vec3 q = ro + rd * tm;
  vec4 base;
  map(q, base);
  vec2 e = vec2(.5, -.5);
  vec3 n = normalize(e.xyy * dist(q + e.xyy) + e.yyx * dist(q + e.yyx) + e.yxy * dist(q + e.yxy) + e.xxx * dist(q + e.xxx));
  vec3 L = normalize(vec3(-.5, -.8, .55));  // key light, up and to the left (y runs down the page)
  float dif = clamp(dot(n, L) * .5 + .5, 0., 1.);
  float fre = pow(1. - clamp(dot(n, -rd), 0., 1.), 2.5);
  float occ = 0.;  // darker in the creases where bubbles meet
  for (int i = 1; i <= 3; i++) { float h = 7. * float(i); occ += (h - dist(q + n * h)) / h; }
  occ = clamp(1. - occ * .2, 0., 1.);
  vec3 r = reflect(rd, n);
  vec3 env = mix(uBg * .88, vec3(1.), 1. - smoothstep(-.6, .3, r.y));  // a white studio above, the page below
  float box = smoothstep(.74, .93, dot(r, normalize(vec3(-.45, -.75, .5))));  // the softbox window
  float spec = pow(clamp(dot(r, L), 0., 1.), 90.);
  vec3 c = base.rgb * (.3 + .82 * dif * dif) * occ;
  c = mix(c, env, fre * .55) + box * .42 + spec * .85;
  c += (.5 + .5 * cos(6.2831 * (fre * 1.2 + vec3(0., .33, .67)) + uT * .3)) * fre * .14;  // thin-film shimmer
  a *= base.a;
  gl_FragColor = vec4(min(c, 1.) * a, a);
}`;

  const easeBack = u => u <= 0 ? 0 : u >= 1 ? 1 : 1 + 2.2 * (u - 1) ** 3 + 1.2 * (u - 1) ** 2;
  const ease = u => u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u);
  const clamp01 = u => Math.max(0, Math.min(1, u));

  function mount(hero) {
    const heroLayer = hero.querySelector('.lp-bubbles'), box = hero.querySelector('.lp-orbit');
    if (!heroLayer || !box) return { tags() {}, stop() {} };
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches, mouse = matchMedia('(pointer: fine)').matches;
    const root = hero.parentElement;  // the landing page: bubbles can be poked anywhere on it that isn't text
    const canvas = document.createElement('canvas');
    const B = SPEC.map((s, i) => ({ i, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, r: 0, r0: 0, p: 0, pv: 0, sx: 0, sy: 0, sr: 0, a: 1, e: 0, fade: 0 }));
    let W = 1, H = 1, C = { x: 0, y: 0 }, S = 1, D = 1, T = 0, boxL = 0, q = Math.min(devicePixelRatio || 1, 2);
    let gl, prog, U = {}, raf = 0, last = 0, held = -1, slow = 0, frames = 0, flat = null, tagEls = [], layer, page = false;
    let jobs = [], jobEls = [];  // the openings the hero names, and the labels inside the bubbles that carry them on
    let lastScroll = scrollY;
    const ptr = { x: 0, y: 0, on: false, down: null };
    const uB = new Float32Array(MAX * 4), uC = new Float32Array(MAX * 4);

    // Where a bubble belongs in the hero, circling the resume...
    function orbit(i, t) {
      const [R, a0, w, , , tau, rho] = SPEC[i], th = a0 + w * t;
      const ox = Math.cos(th) * R, oy = Math.sin(th) * R * Math.cos(tau), oz = Math.sin(th) * R * Math.sin(tau);
      return [C.x + (ox * Math.cos(rho) - oy * Math.sin(rho)) * S,
              C.y + (ox * Math.sin(rho) + oy * Math.cos(rho)) * S + Math.sin(t * .7 + i * 1.7) * .025 * S, oz * S];
    }
    // ...and, for the few that stay with the reader, where it belongs down the page: in the middle of a side margin
    // (on a phone, half off the screen's edge), drawing a small loop as the page scrolls.
    const travels = i => !!SPEC[i][7] && (W >= 700 || SPEC[i][7][4]);
    const gutter = () => (W - Math.min(W, 1200)) / 2;
    // A bubble carrying an opening is just big enough for its name, and fits the margin where there's room for it.
    const carries = i => W >= 700 && !!SPEC[i][7]?.[5] && jobs.length > 0;
    const jobR = () => Math.max(46, Math.min(64, gutter() / 2 - 6));
    function travel(i, s, t) {
      const [lane, ph, k, side] = SPEC[i][7], th = ph + s / 1000 * k * 6.2832 + t * .12;
      const job = carries(i), loop = W < 700 ? 8 : job ? 6 : 16;
      const inset = W < 700 ? 0 : job ? Math.max(gutter() / 2, jobR() + 16) : gutter() > 80 ? gutter() / 2 : 16;
      return [(side < 0 ? inset : W - inset) + Math.cos(th) * loop, H * lane + Math.sin(th) * loop * .7, 0];
    }
    const project = b => {
      const k = D / (D - b.z);
      b.sx = W / 2 + (b.x - W / 2) * k; b.sy = H / 2 + (b.y - H / 2) * k; b.sr = b.r * k;
    };
    // How far each bubble has left the hero: 0 while the hero fills the screen, 1 once it has scrolled away. The
    // satellites go one after another; the resume never leaves.
    const progress = () => {
      if (!page) return 0;
      const r = hero.getBoundingClientRect();
      return clamp01(-r.top / (r.height * .7));
    };
    const leaving = (b, pr) => SPEC[b.i][7] === null ? 0 : ease((pr - (b.i - 1) * .045) / .55);

    function measure() {  // the cluster's centre and size, in the layer's own pixels
      const o = box.getBoundingClientRect(), l = page ? { left: 0, top: 0 } : hero.getBoundingClientRect();
      C = { x: o.left - l.left + o.width / 2, y: o.top - l.top + o.height / 2 };
      boxL = o.left - l.left;
      return o;
    }
    function layout() {
      const first = S === 1;
      const o = measure();
      W = Math.max(1, page ? innerWidth : hero.clientWidth); H = Math.max(1, page ? innerHeight : hero.clientHeight);
      S = Math.max(40, Math.min(o.width / 2, o.height / 1.3));  // the orbits are wider than they are tall
      D = H / 2 / Math.tan(16 * Math.PI / 180);
      B.forEach(b => {
        b.r0 = SPEC[b.i][3] * S;
        if (first || still) [b.x, b.y, b.z] = orbit(b.i, T);
        if (still || flat) b.r = b.r0;
        project(b);
      });
      if (gl) {
        canvas.width = Math.round(W * q); canvas.height = Math.round(H * q);
        gl.viewport(0, 0, canvas.width, canvas.height);
      }
      tagEls.forEach(t => { t.w = t.el.offsetWidth; t.h = t.el.offsetHeight; });
      if (flat) drawFlat();
      if (still && gl) draw();
      if (page) measureTexts();
      placeTags();
    }

    function step(dt) {
      T += dt;
      measure();
      const pr = progress(), dy = scrollY - lastScroll;
      lastScroll = scrollY;
      for (const b of B) {
        const e = b.e = leaving(b, pr), go = travels(b.i);
        b.y -= dy * (go ? 1 - e : 1);  // whatever is still held by the hero moves with the page exactly
        let hx, hy, hz;
        if (b.i === held) { const k = (D - b.z) / D; hx = W / 2 + (ptr.x - W / 2) * k; hy = H / 2 + (ptr.y - H / 2) * k; hz = .3 * S; }
        else {
          const home = orbit(b.i, T), away = go ? travel(b.i, scrollY, T) : null;
          [hx, hy, hz] = e && away ? home.map((v, k) => v + (away[k] - v) * e) : home;
        }
        const k = b.i === held ? 240 : 24, c = b.i === held ? 28 : 6.5;
        b.vx += (k * (hx - b.x) - c * b.vx) * dt;
        b.vy += (k * (hy - b.y) - c * b.vy) * dt;
        b.vz += (k * (hz - b.z) - c * b.vz) * dt;
        if (ptr.on && held < 0) {  // the cursor parts the bubbles it passes through
          const dx = b.sx - ptr.x, dy2 = b.sy - ptr.y, reach = b.sr + 90, d = Math.hypot(dx, dy2);
          if (d < reach && d > .01) { const f = (1 - d / reach) ** 2 * 2600 * dt; b.vx += dx / d * f; b.vy += dy2 / d * f; }
        }
      }
      for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) {  // overlapping bubbles push apart
        const a = B[i], b = B[j], dx = b.x - a.x, dy3 = b.y - a.y, dz = b.z - a.z, d = Math.hypot(dx, dy3, dz);
        const min = (a.r + b.r) * .9;
        if (d >= min || d < .01) continue;
        const ma = a.r ** 3, mb = b.r ** 3, wa = mb / (ma + mb || 1), o = min - d, nx = dx / d, ny = dy3 / d, nz = dz / d;
        a.x -= nx * o * wa; a.y -= ny * o * wa; a.z -= nz * o * wa;
        b.x += nx * o * (1 - wa); b.y += ny * o * (1 - wa); b.z += nz * o * (1 - wa);
        const rv = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny + (b.vz - a.vz) * nz;
        if (rv < 0) {
          a.vx += nx * rv * wa; a.vy += ny * rv * wa; a.vz += nz * rv * wa;
          b.vx -= nx * rv * (1 - wa); b.vy -= ny * rv * (1 - wa); b.vz -= nz * rv * (1 - wa);
        }
      }
      for (const b of B) {
        b.x += b.vx * dt; b.y += b.vy * dt; b.z = Math.max(-.6 * D, Math.min(.8 * S, b.z + b.vz * dt));
        b.pv += (-150 * b.p - 7 * b.pv) * dt; b.p += b.pv * dt;  // the wobble after a tap or a throw
        // the ones that stay with the reader settle at half their size (or the size of the opening they carry); the
        // rest shrink away with the hero
        const away = carries(b.i) ? jobR() : travels(b.i) ? b.r0 * .5 : 0;
        b.r = (b.r0 + (away - b.r0) * b.e) * easeBack((T - .1 - b.i * .07) / .9) * (1 + b.p);
        project(b);
        // A travelling bubble that drifts over text is nudged to the nearer side of it, and fades by how much of it
        // still covers words, so it never fights the text in front of it.
        let cover = 0;
        const job = carries(b.i);  // a bubble carrying an opening also steps back behind cards, where its name would hide
        if (b.e > 0 && b.sr > 1) for (const t of job ? texts.concat(cards, pinned()) : texts) {
          const top = t.t - scrollY, bot = t.b - scrollY;
          if (b.sy + b.sr < top || b.sy - b.sr > bot) continue;
          const w = Math.min(b.sx + b.sr, t.r) - Math.max(b.sx - b.sr, t.l);
          if (w <= 0) continue;
          const f = w / (2 * b.sr);
          cover = Math.max(cover, f);
          if (f > .2 && b.i !== held && !job) b.vx += (b.sx < (t.l + t.r) / 2 ? -1 : 1) * 1500 * dt * b.e;
        }
        b.fade += (ease((cover - (job ? .05 : .12)) / .38) - b.fade) * Math.min(1, dt * 8);
        b.a = 1 - b.e * ((job ? .06 : .3) + .55 * b.fade);  // see-through once out of the hero; an opening's a little less
      }
    }

    // The words on the page, in page coordinates, so each frame only subtracts the scroll. Text inside a card isn't
    // listed: the card's own background already hides whatever passes behind it.
    let texts = [], cards = [], textsAt = 0, pinAt = -1, pinRect = [];
    // "How it works" pins its panel while the steps scroll past, so that one is measured on the screen each frame
    const stage = root.querySelector('.lp-stage');
    const pinned = () => {
      if (pinAt === T) return pinRect;
      pinAt = T;
      const r = stage?.offsetParent ? stage.getBoundingClientRect() : null;
      return pinRect = r && r.height ? [{ l: r.left, r: r.right, t: r.top + scrollY, b: r.bottom + scrollY }] : [];
    };
    const CARDS = '.lp-demo,.lp-frag,.lp-step-ui,.lp-texpage,.plan,.fix-band,.lp-close,.bub-tag,.lp-stage';
    function measureTexts() {
      textsAt = performance.now();
      const rect = el => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top + scrollY, b: r.bottom + scrollY }; };
      texts = [...root.querySelectorAll('h1,h2,h3,p,li,dt,dd,wa-details')].filter(el => !el.closest(CARDS) && el.offsetParent)
        .map(rect).filter(t => t.r > t.l && t.b > t.t);
      cards = [...root.querySelectorAll('.lp-demo,.lp-frag,.lp-step-ui,.lp-texpage,.plan,.fix-band')].filter(el => el.offsetParent && !el.closest('.lp-stage')).map(rect);
    }

    function draw() {
      B.forEach((b, i) => {
        uB.set([b.x, b.y, b.z, Math.max(0, b.r)], i * 4);
        uC.set([...SPEC[i][4], b.a], i * 4);
      });
      gl.uniform3f(U.uRes, W, H, canvas.width / W);
      gl.uniform4fv(U.uB, uB); gl.uniform4fv(U.uC, uC);
      gl.uniform1i(U.uN, B.length);
      gl.uniform1f(U.uK, .075 * S); gl.uniform1f(U.uD, D); gl.uniform1f(U.uT, T);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    function placeTags() {
      for (const t of tagEls) {
        // A label hangs under its bubble while it circles the resume, and only on the near side of its orbit (the
        // lower arc, clear of the big bubble). It never leaves the orbit box or covers the copy, and it goes once the
        // bubble leaves the hero.
        const b = B[t.i], x = Math.max(Math.max(8, boxL), Math.min(W - 8 - t.w, b.sx - t.w / 2));
        const front = Math.max(0, Math.min(1, b.z / (.15 * S) + .3)), grown = b.r0 ? Math.min(1, b.r / b.r0) : 0;
        t.el.style.transform = `translate3d(${x.toFixed(1)}px,${(b.sy + b.sr + 6).toFixed(1)}px,0)`;
        t.el.style.opacity = (front * grown * (1 - b.e)).toFixed(2);
      }
    }

    // The openings carried down the page: each label sits inside its bubble, fades in once the bubble has left the
    // hero (taking over from the chip that hung under it there), fades with the bubble over text, and moves on to the
    // next opening every 800 px or so, the bubble wobbling as it takes it on.
    function placeJobs() {
      if (!page) return;
      const turn = Math.floor(Math.max(0, scrollY - hero.offsetHeight * .5) / 800);
      B.filter(b => SPEC[b.i][7]?.[5]).forEach((b, k) => {
        let j = jobEls[k];
        if (!j) {
          const el = layer.appendChild(Object.assign(document.createElement('span'), { className: 'bub-job' }));
          el.append(document.createElement('b'), document.createElement('span'));
          j = jobEls[k] = { el, idx: -1, w: 0, h: 0 };
        }
        const show = carries(b.i) ? clamp01((b.e - .55) / .35) * (1 - b.fade) : 0;
        j.el.style.opacity = show.toFixed(2);
        if (!show) return;
        const idx = (k + 2 * turn) % jobs.length;
        if (idx !== j.idx) {
          if (j.idx >= 0) b.pv += 1.6;
          j.idx = idx; j.h = 0;
          j.el.firstChild.textContent = jobs[idx].title; j.el.lastChild.textContent = jobs[idx].company;
        }
        const w = Math.round(b.sr * 1.62);
        if (Math.abs(w - j.w) > 3) { j.w = w; j.el.style.width = w + 'px'; j.h = 0; }
        j.h ||= j.el.offsetHeight;
        j.el.style.transform = `translate3d(${(b.sx - j.w / 2).toFixed(1)}px,${(b.sy - j.h / 2).toFixed(1)}px,0)`;
      });
    }

    function drawFlat() {  // no WebGL: flat discs where the bubbles would be
      flat.forEach((el, i) => {
        const b = B[i];
        Object.assign(el.style, { width: `${2 * b.sr}px`, height: `${2 * b.sr}px`, transform: `translate(${b.sx - b.sr}px,${b.sy - b.sr}px)`,
          background: `rgb(${SPEC[i][4].map(v => Math.round(v * 255)).join(',')})`, zIndex: Math.round(b.z + 1000) });
      });
    }

    function frame(now) {
      raf = 0;
      if (document.hidden) return;
      raf = requestAnimationFrame(frame);
      const ms = last ? now - last : 16;
      last = now;
      if (now - textsAt > 2000) measureTexts();  // the page reflows as fonts arrive and the motion rearranges it
      step(Math.min(ms, 34) / 1000);
      draw(); placeTags(); placeJobs();
      // keep it smooth on slow GPUs: if frames run long, draw fewer pixels (down to half resolution)
      if (++frames > 20 && ms > 26 && ++slow > 12 && q > .55) { q = Math.max(.5, q * .8); slow = 0; layout(); }
    }
    const run = () => { if (!raf && page && !document.hidden) { last = 0; raf = requestAnimationFrame(frame); } };

    function setup() {
      gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
      if (!gl || !(gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)?.precision > 0)) return false;
      const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
      prog = gl.createProgram();
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, 'p');
      gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      ['uRes', 'uB', 'uC', 'uN', 'uK', 'uD', 'uT', 'uBg'].forEach(k => { U[k] = gl.getUniformLocation(prog, k); });
      const bg = (getComputedStyle(document.documentElement).getPropertyValue('--bg').trim().match(/^#([0-9a-f]{6})$/i) || [, 'f3f3f0'])[1];
      gl.uniform3f(U.uBg, ...[0, 2, 4].map(k => parseInt(bg.slice(k, k + 2), 16) / 255));
      canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); cancelAnimationFrame(raf); raf = 0; gl = null; page = false; });
      return true;
    }
    if (setup() && !still) {  // live bubbles: a layer over the whole viewport, behind the page's content
      page = true;
      layer = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'bub-layer' }));
      layer.setAttribute('aria-hidden', 'true');
    } else layer = heroLayer;  // a still frame or flat discs: they stay in the hero and scroll with it
    if (gl) layer.prepend(canvas);
    else flat = B.map(() => layer.appendChild(Object.assign(document.createElement('i'), { className: 'bub-flat' })));
    document.documentElement.classList.add('bubbles-on');  // the bubbles are this page's 3D; the wireframes step back

    // Pointer: drag and fling with a mouse; a tap on a touch screen sets a bubble wobbling. Anywhere on the landing
    // page that isn't text or a control.
    const local = e => { const r = page ? { left: 0, top: 0 } : hero.getBoundingClientRect(); ptr.x = e.clientX - r.left; ptr.y = e.clientY - r.top; };
    const busy = t => t.closest('a,button,input,label,select,textarea,summary,p,h1,h2,h3,h4,li,dt,dd,figure,wa-details,.plan,.lp-close');
    const hit = () => {
      let best = -1, bz = -1e9;
      for (const b of B) if (b.r > 4 && Math.hypot(b.sx - ptr.x, b.sy - ptr.y) < b.sr + 6 && b.z > bz) { best = b.i; bz = b.z; }
      return best;
    };
    const onMove = e => {
      if (e.pointerType !== 'mouse') return;
      local(e); ptr.on = true;
      root.style.cursor = held >= 0 ? 'grabbing' : hit() >= 0 && !busy(e.target) ? 'grab' : '';
    };
    const onDown = e => {
      if (e.button > 0 || busy(e.target)) return;
      local(e);
      const i = hit();
      if (i < 0) return;
      if (e.pointerType === 'mouse') {
        e.preventDefault();
        held = i; ptr.down = { x: ptr.x, y: ptr.y, t: performance.now() };
        root.setPointerCapture(e.pointerId); root.style.cursor = 'grabbing';
      } else {
        const b = B[i], a = Math.random() * 6.28;
        b.vx += Math.cos(a) * 260; b.vy += Math.sin(a) * 260; b.pv += 2.4;
      }
    };
    const onUp = e => {
      if (held < 0) return;
      const b = B[held], d = ptr.down;
      if (d && Math.hypot(ptr.x - d.x, ptr.y - d.y) < 6 && performance.now() - d.t < 350) b.pv += 2.4;  // a click: boing
      held = -1; ptr.down = null; root.style.cursor = '';
      if (root.hasPointerCapture?.(e.pointerId)) root.releasePointerCapture(e.pointerId);
    };
    const onLeave = () => { ptr.on = false; };
    const events = { pointermove: onMove, pointerdown: onDown, pointerup: onUp, pointercancel: onUp, pointerleave: onLeave };
    if (page) {  // only live bubbles can be moved, and then the caption says how
      Object.entries(events).forEach(([t, f]) => root.addEventListener(t, f));
      hero.querySelector('.lp-orbit-note')?.append(mouse ? ' Drag one.' : ' Tap one.');
    }

    const ro = new ResizeObserver(() => layout());
    ro.observe(hero); ro.observe(box);
    const onResize = () => layout();
    if (page) addEventListener('resize', onResize);
    const onVis = () => run();
    document.addEventListener('visibilitychange', onVis);
    layout();
    run();

    return {
      tags(list) {  // name the openings: a title and its company, under the hero's bubbles and inside the travellers
        jobs = list || [];
        tagEls.forEach(t => t.el.remove());
        tagEls = jobs.slice(0, W < 600 ? 1 : TAGGED.length).map((j, n) => {
          const el = document.createElement('span');
          el.className = 'bub-tag';
          el.append(Object.assign(document.createElement('b'), { textContent: j.title }),
                    Object.assign(document.createElement('span'), { textContent: j.company }));
          layer.append(el);
          return { el, i: TAGGED[n], w: el.offsetWidth, h: el.offsetHeight };
        });
        placeTags();
      },
      stop() {
        cancelAnimationFrame(raf); raf = 0;
        ro.disconnect();
        removeEventListener('resize', onResize);
        document.removeEventListener('visibilitychange', onVis);
        Object.entries(events).forEach(([t, f]) => root.removeEventListener(t, f));
        root.style.cursor = '';
        document.documentElement.classList.remove('bubbles-on');
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
        if (page) layer.remove();
      },
    };
  }

  return { mount };
})();
