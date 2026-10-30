/* Landing hero: glossy 3D bubbles in orbit. The big one is your resume; the small ones circling it are openings.
   Raw WebGL, no library: each frame one fragment shader ray-marches up to 9 spheres joined by a smooth minimum, so
   bubbles that touch run together like liquid and pull apart again. With a mouse a bubble can be dragged and flung;
   on touch, a tap sets one wobbling. The scene is laid out in CSS pixels around the hero's .lp-orbit box, so the CSS
   decides where the cluster sits at every width.
   Bubbles.mount(hero) returns { tags(jobs), stop() }; the router stops it when the landing page is left. Without
   WebGL the bubbles are flat CSS discs; with reduced motion one still frame is drawn and nothing moves. */
window.Bubbles = (() => {
  const MAX = 9;
  const BLUE = [.137, .259, .878], SKY = [.56, .64, 1], PEARL = [.94, .945, .97], INK = [.11, .11, .14];
  // One row per bubble: orbit radius, start angle, speed (rad/s), size, colour, tilt of the orbit away from the
  // screen, turn of the orbit within it. Lengths are fractions of half the .lp-orbit box; the first is your resume.
  const SPEC = [
    [0, 0, 0, .44, BLUE, 0, 0],
    [.84, .5, .14, .19, PEARL, 1.05, -.25],
    [.8, 2.3, .11, .23, SKY, 1.15, .2],
    [.95, 3.6, .1, .13, INK, 1, -.12],
    [.76, 4.6, .13, .16, BLUE, 1.1, .35],
    [1.02, 5.6, .085, .095, SKY, 1.2, -.3],
    [.56, 1.2, .22, .085, PEARL, .9, .5],  // these two skim the big bubble, running into it and out again
    [.58, 4.2, .19, .075, INK, .8, -.6],
  ];
  const TAGGED = [1, 2, 4];  // the satellites that carry an opening's name (only the first on narrow screens)

  const VERT = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
  const FRAG = `precision highp float;
uniform vec3 uRes;     // css width, css height, device pixels per css pixel
uniform vec4 uB[${MAX}];    // x, y (css px from the top left), z (towards the viewer), radius
uniform vec3 uC[${MAX}];    // colour
uniform int uN;
uniform float uK;      // how close two bubbles get before they run together (css px)
uniform float uD;      // camera distance
uniform float uT;
uniform vec3 uBg;      // the page colour, seen in the reflections
float map(vec3 q, out vec3 col) {
  float d = 1e5; col = vec3(0.);
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= uN) break;
    float di = length(q - uB[i].xyz) - uB[i].w;
    float h = clamp(.5 + .5 * (d - di) / uK, 0., 1.);
    d = mix(d, di, h) - uK * h * (1. - h);
    col = mix(col, uC[i], h);
  }
  return d;
}
float dist(vec3 q) { vec3 c; return map(q, c); }
void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y * uRes.z - gl_FragCoord.y) / uRes.z;
  vec3 ro = vec3(uRes.xy * .5, uD);
  vec3 rd = normalize(vec3(px - ro.xy, -uD));
  // march only between the first and last bounding-sphere hits; most of the hero is empty and costs one test
  float t0 = 1e9, t1 = -1.;
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= uN) break;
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
  vec3 q = ro + rd * tm, base;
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
  vec3 c = base * (.3 + .82 * dif * dif) * occ;
  c = mix(c, env, fre * .55) + box * .42 + spec * .85;
  c += (.5 + .5 * cos(6.2831 * (fre * 1.2 + vec3(0., .33, .67)) + uT * .3)) * fre * .14;  // thin-film shimmer
  gl_FragColor = vec4(min(c, 1.) * a, a);
}`;

  const easeBack = u => u <= 0 ? 0 : u >= 1 ? 1 : 1 + 2.2 * (u - 1) ** 3 + 1.2 * (u - 1) ** 2;

  function mount(hero) {
    const layer = hero.querySelector('.lp-bubbles'), box = hero.querySelector('.lp-orbit');
    if (!layer || !box) return { tags() {}, stop() {} };
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches, mouse = matchMedia('(pointer: fine)').matches;
    const canvas = document.createElement('canvas');
    layer.prepend(canvas);
    const B = SPEC.map((s, i) => ({ i, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, r: 0, r0: 0, p: 0, pv: 0, sx: 0, sy: 0, sr: 0 }));
    let W = 1, H = 1, C = { x: 0, y: 0 }, S = 1, D = 1, T = 0, boxL = 0, q = Math.min(devicePixelRatio || 1, 2);
    let gl, prog, U = {}, raf = 0, last = 0, seen = true, held = -1, slow = 0, frames = 0, flat = null, tagEls = [];
    const ptr = { x: 0, y: 0, on: false, down: null };
    const uB = new Float32Array(MAX * 4), uC = new Float32Array(MAX * 3);

    function orbit(i, t) {
      const [R, a0, w, , , tau, rho] = SPEC[i], th = a0 + w * t;
      const ox = Math.cos(th) * R, oy = Math.sin(th) * R * Math.cos(tau), oz = Math.sin(th) * R * Math.sin(tau);
      return [C.x + (ox * Math.cos(rho) - oy * Math.sin(rho)) * S,
              C.y + (ox * Math.sin(rho) + oy * Math.cos(rho)) * S + Math.sin(t * .7 + i * 1.7) * .025 * S, oz * S];
    }
    const project = b => {
      const k = D / (D - b.z);
      b.sx = W / 2 + (b.x - W / 2) * k; b.sy = H / 2 + (b.y - H / 2) * k; b.sr = b.r * k;
    };

    function layout() {
      const r = hero.getBoundingClientRect(), o = box.getBoundingClientRect();
      const first = S === 1;
      W = Math.max(1, r.width); H = Math.max(1, r.height);
      C = { x: o.left - r.left + o.width / 2, y: o.top - r.top + o.height / 2 };
      boxL = o.left - r.left;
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
      if (still) draw();
      placeTags();
    }

    function step(dt) {
      T += dt;
      for (const b of B) {
        let hx, hy, hz;
        if (b.i === held) { const k = (D - b.z) / D; hx = W / 2 + (ptr.x - W / 2) * k; hy = H / 2 + (ptr.y - H / 2) * k; hz = .3 * S; }
        else [hx, hy, hz] = orbit(b.i, T);
        const k = b.i === held ? 240 : 24, c = b.i === held ? 28 : 6.5;
        b.vx += (k * (hx - b.x) - c * b.vx) * dt;
        b.vy += (k * (hy - b.y) - c * b.vy) * dt;
        b.vz += (k * (hz - b.z) - c * b.vz) * dt;
        if (ptr.on && held < 0) {  // the cursor parts the bubbles it passes through
          const dx = b.sx - ptr.x, dy = b.sy - ptr.y, reach = b.sr + 90, d = Math.hypot(dx, dy);
          if (d < reach && d > .01) { const f = (1 - d / reach) ** 2 * 2600 * dt; b.vx += dx / d * f; b.vy += dy / d * f; }
        }
      }
      for (let i = 0; i < B.length; i++) for (let j = i + 1; j < B.length; j++) {  // overlapping bubbles push apart
        const a = B[i], b = B[j], dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, d = Math.hypot(dx, dy, dz);
        const min = (a.r + b.r) * .9;
        if (d >= min || d < .01) continue;
        const ma = a.r ** 3, mb = b.r ** 3, wa = mb / (ma + mb || 1), o = min - d, nx = dx / d, ny = dy / d, nz = dz / d;
        a.x -= nx * o * wa; a.y -= ny * o * wa; a.z -= nz * o * wa;
        b.x += nx * o * (1 - wa); b.y += ny * o * (1 - wa); b.z += nz * o * (1 - wa);
        const rv = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny + (b.vz - a.vz) * nz;
        if (rv < 0) {
          a.vx += nx * rv * wa; a.vy += ny * rv * wa; a.vz += nz * rv * wa;
          b.vx -= nx * rv * (1 - wa); b.vy -= ny * rv * (1 - wa); b.vz -= nz * rv * (1 - wa);
        }
      }
      for (const b of B) {
        b.x += b.vx * dt; b.y += b.vy * dt; b.z = Math.max(-.8 * S, Math.min(.8 * S, b.z + b.vz * dt));
        b.pv += (-150 * b.p - 7 * b.pv) * dt; b.p += b.pv * dt;  // the wobble after a tap or a throw
        b.r = b.r0 * easeBack((T - .1 - b.i * .07) / .9) * (1 + b.p);
        project(b);
      }
    }

    function draw() {
      B.forEach((b, i) => {
        uB.set([b.x, b.y, b.z, Math.max(0, b.r)], i * 4);
        uC.set(SPEC[i][4], i * 3);
      });
      gl.uniform3f(U.uRes, W, H, canvas.width / W);
      gl.uniform4fv(U.uB, uB); gl.uniform3fv(U.uC, uC);
      gl.uniform1i(U.uN, B.length);
      gl.uniform1f(U.uK, .075 * S); gl.uniform1f(U.uD, D); gl.uniform1f(U.uT, T);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    function placeTags() {
      for (const t of tagEls) {
        // A label hangs under its bubble, and shows only while the bubble is on the near side of its orbit: the lower
        // arc, so the space under it is clear of the big bubble. It never leaves the orbit box (or covers the copy).
        const b = B[t.i], x = Math.max(Math.max(8, boxL), Math.min(W - 8 - t.w, b.sx - t.w / 2));
        const front = Math.max(0, Math.min(1, b.z / (.15 * S) + .3)), grown = b.r0 ? Math.min(1, b.r / b.r0) : 0;
        t.el.style.transform = `translate3d(${x.toFixed(1)}px,${(b.sy + b.sr + 6).toFixed(1)}px,0)`;
        t.el.style.opacity = (front * grown).toFixed(2);
      }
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
      if (!seen || document.hidden) return;
      raf = requestAnimationFrame(frame);
      const ms = last ? now - last : 16;
      last = now;
      step(Math.min(ms, 34) / 1000);
      draw(); placeTags();
      // keep it smooth on slow GPUs: if frames run long, draw fewer pixels (down to half resolution)
      if (++frames > 20 && ms > 26 && ++slow > 12 && q > .55) { q = Math.max(.5, q * .8); slow = 0; layout(); }
    }
    const run = () => { if (!raf && !still && !flat && seen && !document.hidden) { last = 0; raf = requestAnimationFrame(frame); } };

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
      canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); cancelAnimationFrame(raf); raf = 0; gl = null; flat = []; });
      return true;
    }
    if (!setup()) {
      gl = null; canvas.remove();
      flat = B.map(() => layer.appendChild(Object.assign(document.createElement('i'), { className: 'bub-flat' })));
    }

    // Pointer: drag and fling with a mouse; a tap on touch screens just sets the bubble wobbling.
    const local = e => { const r = hero.getBoundingClientRect(); ptr.x = e.clientX - r.left; ptr.y = e.clientY - r.top; };
    const hit = () => {
      let best = -1, bz = -1e9;
      for (const b of B) if (Math.hypot(b.sx - ptr.x, b.sy - ptr.y) < b.sr + 6 && b.z > bz) { best = b.i; bz = b.z; }
      return best;
    };
    const onMove = e => {
      if (e.pointerType !== 'mouse') return;
      local(e); ptr.on = true;
      hero.style.cursor = held >= 0 ? 'grabbing' : hit() >= 0 && !e.target.closest('a,button') ? 'grab' : '';
    };
    const onDown = e => {
      if (still || flat || e.button > 0 || e.target.closest('a,button,input,label,summary')) return;
      local(e);
      const i = hit();
      if (i < 0) return;
      if (e.pointerType === 'mouse') {
        e.preventDefault();
        held = i; ptr.down = { x: ptr.x, y: ptr.y, t: performance.now() };
        hero.setPointerCapture(e.pointerId); hero.style.cursor = 'grabbing';
      } else {
        const b = B[i], a = Math.random() * 6.28;
        b.vx += Math.cos(a) * 260; b.vy += Math.sin(a) * 260; b.pv += 2.4;
      }
      run();
    };
    const onUp = e => {
      if (held < 0) return;
      const b = B[held], d = ptr.down;
      if (d && Math.hypot(ptr.x - d.x, ptr.y - d.y) < 6 && performance.now() - d.t < 350) b.pv += 2.4;  // a click: boing
      held = -1; ptr.down = null; hero.style.cursor = '';
      if (hero.hasPointerCapture?.(e.pointerId)) hero.releasePointerCapture(e.pointerId);
    };
    const onLeave = () => { ptr.on = false; };
    if (gl && !still) {  // only live bubbles can be moved, and then the caption says how
      hero.addEventListener('pointermove', onMove);
      hero.addEventListener('pointerdown', onDown);
      hero.addEventListener('pointerup', onUp);
      hero.addEventListener('pointercancel', onUp);
      hero.addEventListener('pointerleave', onLeave);
      hero.querySelector('.lp-orbit-note')?.append(mouse ? ' Drag one.' : ' Tap one.');
    }

    const ro = new ResizeObserver(() => layout());
    ro.observe(hero); ro.observe(box);
    // While the hero is on screen the bubbles are the 3D; the wireframe backdrop (gl.js) steps back until it's gone.
    const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; document.documentElement.classList.toggle('bubbles-on', seen); run(); });
    io.observe(hero);
    const onVis = () => run();
    document.addEventListener('visibilitychange', onVis);
    layout();
    if (still && gl) { B.forEach(b => { b.r = b.r0; }); draw(); }
    run();

    return {
      tags(jobs) {  // name the openings: "Frontend Developer · Acme"
        tagEls.forEach(t => t.el.remove());
        tagEls = (jobs || []).slice(0, W < 600 ? 1 : TAGGED.length).map((j, n) => {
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
        ro.disconnect(); io.disconnect();
        document.documentElement.classList.remove('bubbles-on');
        document.removeEventListener('visibilitychange', onVis);
        ['pointermove', 'pointerdown', 'pointerup', 'pointercancel', 'pointerleave'].forEach((t, k) =>
          hero.removeEventListener(t, [onMove, onDown, onUp, onUp, onLeave][k]));
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
      },
    };
  }

  return { mount };
})();
