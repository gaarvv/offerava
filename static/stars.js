/* The sky behind every page: a starfield drawn with raw WebGL on canvas#stars, so it needs no library and is up
   before anything else on the page.

   What's in it:
     - about one star per 1,000 px² in three depths; most faint, a few bright with a soft halo, the brightest few with
       the four-point spikes a telescope gives them; colours run from blue-white to orange, the way real stars do;
     - a faint band of dense, dim stars across the sky with a little dust light along it, like the Milky Way;
     - every star twinkles at its own rate; scrolling moves the near stars more than the far ones, and so does the
       pointer, a little;
     - now and then a shooting star;
     - Stars.warp() rushes the stars outward for a moment: the page change.
   Reduced motion gets the same sky, still. Without WebGL it's drawn once on a 2D canvas. When the tab is hidden it
   stops drawing; when the page is idle it drops to 30 frames a second.

   window.Stars = { warp(), setMode('landing' | 'app' | ...) }, and window.Scene.setMode is pointed at it. */
(() => {
  const canvas = document.getElementById('stars');
  if (!canvas) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const coarse = matchMedia('(pointer: coarse)').matches;
  const GROUND = [5 / 255, 6 / 255, 10 / 255];

  // A seeded random, so the sky is the same on every visit and every page.
  let seed = 20261122;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const gauss = () => { let u = 0, v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

  // Star colours by temperature, with how common each is among the stars we see.
  const TEMPS = [[[0.67, 0.75, 1.0], .16], [[0.82, 0.87, 1.0], .22], [[1.0, 0.98, 0.96], .3], [[1.0, 0.93, 0.82], .17],
                 [[1.0, 0.82, 0.62], .1], [[1.0, 0.68, 0.45], .05]];
  const pickColor = () => { let r = rnd(); for (const [c, p] of TEMPS) { if ((r -= p) <= 0) return c; } return TEMPS[2][0]; };

  // The band runs from lower left to upper right of the screen.
  const BAND = { x0: 0, y0: .92, x1: 1, y1: .08 };
  const bandPoint = () => {
    const t = rnd(), across = gauss() * .075 * (1 + .6 * Math.sin(t * 9.0));
    const dx = BAND.x1 - BAND.x0, dy = BAND.y1 - BAND.y0, len = Math.hypot(dx, dy);
    return [BAND.x0 + dx * t - dy / len * across, BAND.y0 + dy * t + dx / len * across];
  };

  function makeStars(w, h) {
    seed = 20261122;
    const n = Math.round(Math.max(320, Math.min(2200, (w * h) / (coarse ? 1250 : 950))));
    const data = new Float32Array(n * 10);  // x, y, depth, size, r, g, b, twinkle speed, phase, magnitude
    for (let i = 0; i < n; i++) {
      const inBand = rnd() < .34;
      const [x, y] = inBand ? bandPoint() : [rnd(), rnd()];
      const depth = inBand ? rnd() * .3 : Math.pow(rnd(), 1.6);
      // Brightness: a steep power law, so most stars are faint and a few are bright.
      let mag = Math.pow(rnd(), inBand ? 5.5 : 3.6);
      mag = .16 + mag * .84;
      const bright = mag > .86;
      const size = bright ? 15 + rnd() * 16 : 2.6 + mag * 6.5 + depth * 1.5;
      const c = pickColor();
      data.set([((x % 1) + 1) % 1, ((y % 1) + 1) % 1, depth, size, c[0], c[1], c[2],
                .6 + rnd() * 2.4, rnd() * 6.283, Math.min(1, mag * (inBand ? .9 : 1.05))], i * 10);
    }
    return { data, n };
  }

  // The faint light of the band and some dust, drawn once into a small texture and stretched over the screen.
  function skyTexture(size = 128) {
    const c = document.createElement('canvas'); c.width = c.height = size;
    const g = c.getContext('2d'), img = g.createImageData(size, size), d = img.data;
    // Value noise, tileable at the texture's size so the sky has no seam when it repeats.
    const P = 16, grid = []; seed = 7;
    for (let i = 0; i < P * P; i++) grid.push(rnd());
    const at = (x, y, f) => grid[((y % f + f) % f) * P + ((x % f + f) % f)];
    const smooth = t => t * t * (3 - 2 * t);
    const noise = (u, v, f) => {
      const x = u * f, y = v * f, xi = Math.floor(x), yi = Math.floor(y), xf = smooth(x - xi), yf = smooth(y - yi);
      const a = at(xi, yi, f), b = at(xi + 1, yi, f), cc = at(xi, yi + 1, f), dd = at(xi + 1, yi + 1, f);
      return a + (b - a) * xf + (cc - a) * yf + (a - b - cc + dd) * xf * yf;
    };
    const fbm = (u, v) => .5 * noise(u, v, 4) + .28 * noise(u + .31, v + .17, 8) + .14 * noise(u + .7, v + .41, 16) + .08 * noise(u, v + .5, 16);
    const dx = BAND.x1 - BAND.x0, dy = BAND.y1 - BAND.y0, len = Math.hypot(dx, dy);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size;
      const across = ((u - BAND.x0) * -dy + (v - BAND.y0) * dx) / len;   // distance from the band's centre line
      const n = fbm(u, v), lanes = fbm(u * 1.7 + .2, v * 1.7);
      const band = Math.exp(-across * across / .018) * (.55 + .9 * n) * (1 - .75 * Math.max(0, lanes - .5) * 2);
      const haze = Math.max(0, n - .52) * .9;
      const i = (y * size + x) * 4;
      // cool light in the band, a warmer glow at its heart, and a little blue haze elsewhere
      d[i] = Math.min(255, 255 * (band * .055 + band * band * .05 + haze * .012));
      d[i + 1] = Math.min(255, 255 * (band * .06 + band * band * .035 + haze * .02));
      d[i + 2] = Math.min(255, 255 * (band * .095 + band * band * .02 + haze * .05));
      d[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  /* ------------------------------------------------------------ WebGL */
  let gl = null;

  const VS_STARS = `
    attribute vec2 aPos; attribute float aDepth; attribute float aSize; attribute vec3 aColor; attribute vec2 aTw; attribute float aMag;
    uniform vec2 uCss; uniform float uDpr; uniform float uTime; uniform float uScroll; uniform vec2 uPointer; uniform float uWarp; uniform float uDim; uniform float uSpikes; uniform vec4 uMask;
    varying vec3 vColor; varying float vAlpha; varying float vSpike; varying float vSize;
    void main(){
      float par = mix(.012, .11, aDepth);
      vec2 p = aPos * uCss + vec2(0., -uScroll * par) + uPointer * mix(2., 16., aDepth);
      p = mod(p, uCss);
      vec2 c = uCss * .5, d = p - c;
      p = c + d * (1. + uWarp * (.12 + aDepth * .5));
      vec2 clip = p / uCss * 2. - 1.;
      gl_Position = vec4(clip.x, -clip.y, 0., 1.);
      // behind words: stars fade to a quarter, softly over the edge's last 70 px
      vec2 inside = min(p - uMask.xy, uMask.zw - p);
      float behind = clamp(min(inside.x, inside.y) / 70., 0., 1.);
      float tw = .72 + .28 * sin(uTime * aTw.x + aTw.y);
      tw *= .9 + .1 * sin(uTime * aTw.x * 2.7 + aTw.y * 1.9);
      vAlpha = aMag * tw * uDim * (1. + uWarp * 1.4) * (1. - behind * .75);
      vColor = aColor;
      vSpike = step(.86, aMag) * uSpikes * (1. - behind);
      vSize = aSize;
      gl_PointSize = aSize * uDpr * (1. + uWarp * .6);
    }`;
  const FS_STARS = `
    precision mediump float;
    varying vec3 vColor; varying float vAlpha; varying float vSpike; varying float vSize;
    void main(){
      vec2 q = gl_PointCoord * 2. - 1.;
      float r2 = dot(q, q);
      float big = step(14., vSize);  // the bright few: a tight core and a wider halo, with or without their spikes
      float core = exp(-r2 * mix(14., 90., big));
      float halo = exp(-r2 * mix(4., 7., big)) * mix(.22, .28, big);
      float spikes = vSpike * (exp(-abs(q.x) * 55.) * exp(-q.y * q.y * 3.) + exp(-abs(q.y) * 55.) * exp(-q.x * q.x * 3.)) * .7;
      float a = (core + halo + spikes) * vAlpha * smoothstep(1., .82, sqrt(r2));
      gl_FragColor = vec4(mix(vColor, vec3(1.), core * .6) * a, 1.);
    }`;
  const VS_SKY = `
    attribute vec2 aPos; varying vec2 vUv; uniform vec2 uOff; uniform vec2 uScale;
    void main(){ vUv = (aPos * .5 + .5) * uScale + uOff; vUv.y = 1. - vUv.y; gl_Position = vec4(aPos, 0., 1.); }`;
  const FS_SKY = `
    precision mediump float; varying vec2 vUv; uniform sampler2D uTex; uniform vec3 uGround; uniform float uDim;
    void main(){ gl_FragColor = vec4(uGround + texture2D(uTex, vUv).rgb * uDim, 1.); }`;
  const VS_METEOR = `
    attribute vec2 aCorner; uniform vec2 uCss; uniform vec2 uHead; uniform vec2 uDir; uniform float uLen; uniform float uWidth;
    varying vec2 vC;
    void main(){
      vec2 perp = vec2(-uDir.y, uDir.x);
      vec2 p = uHead - uDir * uLen * (1. - aCorner.x) + perp * uWidth * aCorner.y;
      vec2 clip = p / uCss * 2. - 1.;
      vC = aCorner; gl_Position = vec4(clip.x, -clip.y, 0., 1.);
    }`;
  const FS_METEOR = `
    precision mediump float; varying vec2 vC; uniform float uAlpha;
    void main(){
      float a = pow(vC.x, 2.4) * (1. - vC.y * vC.y) * uAlpha;
      a += smoothstep(.93, 1., vC.x) * (1. - vC.y * vC.y) * uAlpha * .8;
      gl_FragColor = vec4(vec3(.85, .9, 1.) * a, 1.);
    }`;

  function program(vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}, a = {};
    for (let i = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i--;) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); }
    for (let i = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); i--;) { const n = gl.getActiveAttrib(p, i).name; a[n] = gl.getAttribLocation(p, n); }
    return { p, u, a };
  }

  let P, starBuf, skyBuf, meteorBuf, skyTex, stars = { n: 0 };
  function init() {
    gl = gl || canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
    if (!gl) return false;
    try {
      P = { stars: program(VS_STARS, FS_STARS), sky: program(VS_SKY, FS_SKY), meteor: program(VS_METEOR, FS_METEOR) };
    } catch (e) { console.warn('stars:', e.message); return false; }
    starBuf = gl.createBuffer();
    skyBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, skyBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    meteorBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, meteorBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 0, 1, 0, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    skyTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, skyTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, skyTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.clearColor(0, 0, 0, 1);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);  // light adds up
    stars = { n: 0 };
    resize(true);
    return true;
  }

  const DPR = () => Math.min(window.devicePixelRatio || 1, coarse ? 1.5 : 2);
  let W = 0, H = 0, dpr = 1;
  function resize(force) {
    const w = innerWidth, h = innerHeight, d = DPR();
    if (!force && w === W && Math.abs(h - H) < 120 && d === dpr) { H = h; return; }  // a phone's address bar showing or hiding
    const remake = force || Math.abs(w - W) > 40 || Math.abs(h - H) > 160;
    W = w; H = h; dpr = d;
    canvas.width = Math.round(w * d); canvas.height = Math.round(h * d);
    gl.viewport(0, 0, canvas.width, canvas.height);
    if (remake) {
      stars = makeStars(w, h);
      gl.bindBuffer(gl.ARRAY_BUFFER, starBuf);
      gl.bufferData(gl.ARRAY_BUFFER, stars.data, gl.STATIC_DRAW);
    }
    dirty = true;
  }

  /* ------------------------------------------------------------ state and the frame loop */
  let dim = 1, dimTo = 1, spikes = 1, spikesTo = 1, mask = [0, 0, 0, 0], warp = 0, warpT = -1, pointer = [0, 0], pointerTo = [0, 0], scroll = scrollY;
  let raf = 0, last = 0, lastActive = 0, dirty = true, meteor = null, nextMeteor = performance.now() + 4000 + Math.random() * 5000;
  const t0 = performance.now();

  function spawnMeteor(now) {
    const left = Math.random() < .5;
    const ang = (left ? 205 : 335) * Math.PI / 180 + (Math.random() - .5) * .5;
    const dir = [Math.cos(ang), -Math.sin(ang)];  // screen y grows downward
    meteor = { x: W * (.15 + Math.random() * .7), y: H * (.05 + Math.random() * .4), dir, speed: 850 + Math.random() * 650,
               len: 120 + Math.random() * 130, life: .75 + Math.random() * .45, born: now };
    nextMeteor = now + 7000 + Math.random() * 9000;
  }

  function attr(prog, name, size, stride, off) {
    const loc = prog.a[name]; if (loc === undefined || loc < 0) return;
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride * 4, off * 4);
  }
  function off(prog) { for (const k in prog.a) if (prog.a[k] >= 0) gl.disableVertexAttribArray(prog.a[k]); }

  function draw(now) {
    const time = reduce ? 0 : (now - t0) / 1000;
    gl.clear(gl.COLOR_BUFFER_BIT);
    // sky: the texture is shown at 90%, so the scroll and the pointer can move it a little without reaching an edge
    const s = P.sky;
    gl.useProgram(s.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, skyBuf); attr(s, 'aPos', 2, 2, 0);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, skyTex);
    gl.uniform1i(s.u.uTex, 0);
    gl.uniform3fv(s.u.uGround, GROUND);
    gl.uniform1f(s.u.uDim, dim);
    gl.uniform2f(s.u.uScale, .9, .9);
    gl.uniform2f(s.u.uOff, .05 - pointer[0] * .006, .05 - Math.min(.05, (reduce ? 0 : scroll) * .000006) - pointer[1] * .006 + .006);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    off(s);
    // stars
    const st = P.stars;
    gl.useProgram(st.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, starBuf);
    attr(st, 'aPos', 2, 10, 0); attr(st, 'aDepth', 1, 10, 2); attr(st, 'aSize', 1, 10, 3); attr(st, 'aColor', 3, 10, 4);
    attr(st, 'aTw', 2, 10, 7); attr(st, 'aMag', 1, 10, 9);
    gl.uniform2f(st.u.uCss, W, H); gl.uniform1f(st.u.uDpr, dpr); gl.uniform1f(st.u.uTime, time);
    gl.uniform1f(st.u.uScroll, reduce ? 0 : scroll); gl.uniform2f(st.u.uPointer, pointer[0], pointer[1]);
    gl.uniform1f(st.u.uWarp, warp); gl.uniform1f(st.u.uDim, dim); gl.uniform1f(st.u.uSpikes, spikes); gl.uniform4fv(st.u.uMask, mask);
    gl.drawArrays(gl.POINTS, 0, stars.n);
    off(st);
    // a shooting star
    if (meteor) {
      const age = (now - meteor.born) / 1000, k = age / meteor.life;
      if (k >= 1) meteor = null;
      else {
        const m = P.meteor, fade = Math.min(1, k / .12) * Math.min(1, (1 - k) / .35);
        gl.useProgram(m.p);
        gl.bindBuffer(gl.ARRAY_BUFFER, meteorBuf); attr(m, 'aCorner', 2, 2, 0);
        gl.uniform2f(m.u.uCss, W, H);
        gl.uniform2f(m.u.uHead, meteor.x + meteor.dir[0] * meteor.speed * age, meteor.y + meteor.dir[1] * meteor.speed * age);
        gl.uniform2f(m.u.uDir, meteor.dir[0], meteor.dir[1]);
        gl.uniform1f(m.u.uLen, meteor.len * Math.min(1, k * 3)); gl.uniform1f(m.u.uWidth, 1.1);
        gl.uniform1f(m.u.uAlpha, fade * .9 * dim);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        off(m);
      }
    }
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    const sy = scrollY;
    if (sy !== scroll) { scroll = sy; lastActive = now; }
    const dt = Math.min(.05, (now - (last || now)) / 1000);
    // ease the pointer, the dimming and the warp
    const e = 1 - Math.pow(.004, dt);
    pointer[0] += (pointerTo[0] - pointer[0]) * e; pointer[1] += (pointerTo[1] - pointer[1]) * e;
    if (Math.abs(pointerTo[0] - pointer[0]) + Math.abs(pointerTo[1] - pointer[1]) > .002) lastActive = now;
    if (Math.abs(dimTo - dim) > .002) { dim += (dimTo - dim) * (1 - Math.pow(.02, dt)); lastActive = now; } else dim = dimTo;
    if (Math.abs(spikesTo - spikes) > .002) { spikes += (spikesTo - spikes) * (1 - Math.pow(.02, dt)); lastActive = now; } else spikes = spikesTo;
    if (warpT >= 0) {
      const k = (now - warpT) / 700;
      warp = k >= 1 ? 0 : Math.sin(Math.min(1, k) * Math.PI) * (1 - k * .4);
      if (k >= 1) warpT = -1;
      lastActive = now;
    }
    if (!reduce && !meteor && now > nextMeteor && !document.hidden) spawnMeteor(now);
    if (meteor) lastActive = now;
    // Idle: twinkling alone doesn't need 60 frames a second.
    const idle = now - lastActive > 1500;
    if (!dirty && idle && now - last < 33) return;
    dirty = false; last = now;
    draw(now);
  }

  function start() { if (!raf && !document.hidden) { last = 0; raf = requestAnimationFrame(frame); } }
  function stop() { cancelAnimationFrame(raf); raf = 0; }

  // Modes: 'landing' is the full sky; 'calm' (the landing's reading sections) and 'app' (every other page) are dimmer,
  // without the spikes, so the stars never compete with words.
  const MODES = { landing: [1, 1], calm: [.6, 0], app: [.58, 0] };
  let booted = false;
  const api = {
    warp() { if (!reduce && booted) { warpT = performance.now(); } },
    setMode(m) {
      [dimTo, spikesTo] = MODES[m] || MODES.app;
      if (!booted || reduce) { dim = dimTo; spikes = spikesTo; }
      if (booted && reduce) draw(performance.now());
    },
    // A rectangle (CSS px, viewport) the words sit in: stars dim behind it. null takes it away.
    setMask(r) {
      const next = r ? [r[0], r[1], r[2], r[3]] : [0, 0, 0, 0];
      if (next.some((v, i) => Math.abs(v - mask[i]) > .5)) { mask = next; dirty = true; if (booted && reduce) draw(performance.now()); }
    },
  };
  window.Stars = api;
  // The page may have set a mode before this script ran (index.html's stand-in keeps it).
  const prior = window.Scene && window.Scene.mode;
  window.Scene = { ok: true, setMode: api.setMode };
  api.setMode(prior || (/^#\/(#.*)?$/.test(location.hash || '#/') ? 'landing' : 'app'));

  // The sky starts once the page has painted its words: it's the backdrop, not something to wait for.
  function boot() {
    if (!init()) return flat();
    booted = true;
    addEventListener('resize', () => { resize(false); if (reduce) draw(performance.now()); }, { passive: true });
    document.addEventListener('visibilitychange', () => (document.hidden ? stop() : reduce ? draw(performance.now()) : start()));
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); stop(); });
    canvas.addEventListener('webglcontextrestored', () => { if (init()) reduce ? draw(performance.now()) : start(); });
    if (!reduce && !coarse) {
      addEventListener('pointermove', e => { pointerTo = [(e.clientX / W - .5) * 2, (e.clientY / H - .5) * 2]; }, { passive: true });
    }
    if (reduce) draw(performance.now()); else start();
  }
  requestAnimationFrame(() => setTimeout(boot, 0));

  /* ------------------------------------------------------------ no WebGL: the same stars, drawn once */
  function flat() {
    const g = canvas.getContext('2d'); if (!g) return;
    const paint = () => {
      const w = innerWidth, h = innerHeight, d = Math.min(devicePixelRatio || 1, 2);
      canvas.width = w * d; canvas.height = h * d; g.setTransform(d, 0, 0, d, 0, 0);
      g.fillStyle = '#05060a'; g.fillRect(0, 0, w, h);
      const sky = skyTexture(128); g.globalAlpha = 1; g.imageSmoothingEnabled = true;
      g.globalCompositeOperation = 'lighter'; g.drawImage(sky, 0, 0, w, h);
      const { data, n } = makeStars(w, h);
      for (let i = 0; i < n; i++) {
        const o = i * 10, x = data[o] * w, y = data[o + 1] * h, m = data[o + 9], r = Math.max(.5, data[o + 3] * .12);
        g.fillStyle = `rgba(${data[o + 4] * 255 | 0},${data[o + 5] * 255 | 0},${data[o + 6] * 255 | 0},${m})`;
        g.beginPath(); g.arc(x, y, r, 0, 6.283); g.fill();
      }
      g.globalCompositeOperation = 'source-over';
    };
    paint();
    addEventListener('resize', paint, { passive: true });
    window.Stars = { warp() {}, setMode() {}, setMask() {} };
  }
})();
