/* OfferOrbit 3D background: a glowing "resume core" with job cards orbiting it.
   window.Scene.setMode('landing' | 'app'), window.Scene.setCards([{title, company, score, skills}]) */
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const noop = { setMode() {}, setCards() {}, ok: false };
  if (!window.THREE || reduce) { window.Scene = noop; return; }

  const canvas = document.getElementById('scene');
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' }); }
  catch { window.Scene = noop; return; }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x06070d, 0.018);
  const cam = new THREE.PerspectiveCamera(50, 1, 0.1, 400);
  cam.position.set(0, 0, 34);

  const V = new THREE.Color('#8b5cf6'), C = new THREE.Color('#22d3ee'), P = new THREE.Color('#f472b6');

  /* soft round sprite so points aren't squares */
  const dot = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d'), r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(.3, 'rgba(255,255,255,.6)'); r.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = r; g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();

  /* ---------- starfield ---------- */
  const N = 2600, sp = new Float32Array(N * 3), sc = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const r = 60 + Math.random() * 120, th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1);
    sp.set([r * Math.sin(ph) * Math.cos(th), r * Math.sin(ph) * Math.sin(th), r * Math.cos(ph) - 40], i * 3);
    const col = V.clone().lerp(C, Math.random()).lerp(new THREE.Color('#ffffff'), Math.random() * .6);
    sc.set([col.r, col.g, col.b], i * 3);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(sp, 3));
  starGeo.setAttribute('color', new THREE.BufferAttribute(sc, 3));
  const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({
    size: 1.1, map: dot, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: .9 }));
  scene.add(stars);

  /* ---------- the core ---------- */
  const world = new THREE.Group(); scene.add(world);
  const core = new THREE.Group(); world.add(core);

  const fresnel = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { c1: { value: V }, c2: { value: C }, t: { value: 0 }, k: { value: 1 } },
    vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vP;
      void main(){ vec4 mv = modelViewMatrix * vec4(position,1.); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); vP = position;
      gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 c1; uniform vec3 c2; uniform float t; uniform float k; varying vec3 vN; varying vec3 vV; varying vec3 vP;
      void main(){ float f = pow(1. - max(dot(vN, vV), 0.), 2.2);
        float bands = .5 + .5*sin(vP.y*3. + t*1.5);
        vec3 col = mix(c1, c2, bands);
        gl_FragColor = vec4(col * (f*1.6 + .12) * k, (f*.95 + .08) * k); }`
  });
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(4.2, 64, 64), fresnel); core.add(sphere);
  const shell = new THREE.Mesh(new THREE.IcosahedronGeometry(5.4, 1),
    new THREE.MeshBasicMaterial({ color: C, wireframe: true, transparent: true, opacity: .16, blending: THREE.AdditiveBlending }));
  core.add(shell);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot, color: V, transparent: true, opacity: .55, blending: THREE.AdditiveBlending, depthWrite: false }));
  glow.scale.set(26, 26, 1); core.add(glow);

  /* ---------- orbit rings with travelling particles ---------- */
  const rings = [
    { r: 9, tilt: [1.2, 0, .3], speed: .12, color: V },
    { r: 12.5, tilt: [1.35, .5, -.4], speed: -.08, color: C },
    { r: 16, tilt: [1.05, -.4, .15], speed: .05, color: P },
  ].map(def => {
    const g = new THREE.Group(); g.rotation.set(...def.tilt); world.add(g);
    const pivot = new THREE.Group(); g.add(pivot);
    const torus = new THREE.Mesh(new THREE.TorusGeometry(def.r, .025, 8, 220),
      new THREE.MeshBasicMaterial({ color: def.color, transparent: true, opacity: .45, blending: THREE.AdditiveBlending }));
    g.add(torus);
    const M = 90, pp = new Float32Array(M * 3);
    for (let i = 0; i < M; i++) { const a = i / M * Math.PI * 2; pp.set([Math.cos(a) * def.r, Math.sin(a) * def.r, 0], i * 3); }
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(pp, 3));
    const parts = new THREE.Points(pg, new THREE.PointsMaterial({ size: .5, map: dot, color: def.color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    pivot.add(parts);
    return { ...def, g, pivot, torus, parts };
  });

  /* ---------- job cards (canvas textures) ---------- */
  const cards = [];
  function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
  function wrap(g, text, x, y, maxW, lh, lines) {
    const words = text.split(/\s+/); let line = '', n = 0;
    for (const w of words) {
      const t = line ? line + ' ' + w : w;
      if (g.measureText(t).width > maxW && line) { g.fillText(n === lines - 1 ? line + '…' : line, x, y + n * lh); if (++n >= lines) return; line = w; }
      else line = t;
    }
    if (line) g.fillText(line, x, y + n * lh);
  }
  function cardTexture(job) {
    const W = 640, H = 400, c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    const bg = g.createLinearGradient(0, 0, W, H); bg.addColorStop(0, 'rgba(38,42,82,0.96)'); bg.addColorStop(1, 'rgba(14,16,34,0.96)');
    roundRect(g, 4, 4, W - 8, H - 8, 40); g.fillStyle = bg; g.fill();
    const edge = g.createLinearGradient(0, 0, W, H); edge.addColorStop(0, 'rgba(139,92,246,.9)'); edge.addColorStop(1, 'rgba(34,211,238,.9)');
    g.lineWidth = 4; g.strokeStyle = edge; g.stroke();
    const s = job.score ?? 80, col = s >= 70 ? '#34d399' : s >= 50 ? '#fbbf24' : '#94a3b8';
    g.lineWidth = 12; g.strokeStyle = 'rgba(255,255,255,.1)'; g.beginPath(); g.arc(96, 104, 48, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = col; g.lineCap = 'round'; g.beginPath(); g.arc(96, 104, 48, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * s / 100); g.stroke();
    g.fillStyle = '#fff'; g.font = '700 40px "Space Grotesk", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(s, 96, 106);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    g.font = '600 38px "Space Grotesk", sans-serif'; g.fillStyle = '#f1f2ff'; wrap(g, job.title, 176, 92, W - 210, 44, 2);
    g.font = '500 28px Inter, sans-serif'; g.fillStyle = '#a3a8cc'; wrap(g, job.company, 176, 190, W - 210, 32, 1);
    let x = 40; g.font = '600 24px Inter, sans-serif';
    for (const k of (job.skills || []).slice(0, 4)) {
      const w = g.measureText(k).width + 34; if (x + w > W - 40) break;
      roundRect(g, x, 268, w, 48, 24); g.fillStyle = 'rgba(52,211,153,.16)'; g.fill();
      g.fillStyle = '#6ee7b7'; g.fillText(k, x + 17, 300); x += w + 12;
    }
    const t = new THREE.CanvasTexture(c); t.anisotropy = 4; return t;
  }
  function setCards(list) {
    cards.splice(0).forEach(m => { m.parent.remove(m); m.material.map.dispose(); m.material.dispose(); m.geometry.dispose(); });
    list.slice(0, 9).forEach((job, i) => {
      const ring = rings[i % 3];
      const m = new THREE.Mesh(new THREE.PlaneGeometry(4.8, 3), new THREE.MeshBasicMaterial({ map: cardTexture(job), transparent: true, side: THREE.DoubleSide, depthWrite: false }));
      const a = (i / 3 | 0) / 3 * Math.PI * 2 + i * .4;
      m.userData = { a, r: ring.r };
      m.position.set(Math.cos(a) * ring.r, Math.sin(a) * ring.r, 0);
      ring.pivot.add(m); cards.push(m);
    });
  }
  setCards([
    { title: 'Full Stack Engineer · SDE-1', company: 'Fintech · Bengaluru', score: 94, skills: ['React', 'Node.js', 'MongoDB'] },
    { title: 'Backend Developer (Node.js)', company: 'SaaS · Remote', score: 88, skills: ['TypeScript', 'Express.js', 'SQL'] },
    { title: 'GenAI Engineer', company: 'AI startup · Pune', score: 82, skills: ['Python', 'LLM', 'RAG'] },
    { title: 'Frontend Engineer I', company: 'E-commerce · Gurugram', score: 79, skills: ['React', 'Redux', 'Tailwind CSS'] },
    { title: 'Associate Software Engineer', company: 'Enterprise · Hyderabad', score: 76, skills: ['Java', 'SQL', 'Git'] },
    { title: 'Python Developer', company: 'Analytics · Remote', score: 72, skills: ['Python', 'FastAPI', 'Docker'] },
  ]);

  /* ---------- modes, input, loop ---------- */
  const target = { x: 0, y: 0, scale: 1, core: 1, cards: 1 };
  const cur = { ...target };
  let mode = 'landing', modeSet = false, mx = 0, my = 0, scrollF = 0, visW = 1;
  function layout() {
    const w = innerWidth, h = innerHeight;
    renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix();
    visW = 2 * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * cam.position.z * cam.aspect;
    applyMode();
  }
  function applyMode() {
    const wide = innerWidth > 960;
    if (mode === 'landing') Object.assign(target, wide ? { x: visW * .22, y: 0, scale: 1, core: 1, cards: 1 } : { x: 0, y: -6, scale: .72, core: .7, cards: .8 });
    else Object.assign(target, { x: wide ? visW * .34 : 0, y: wide ? -4 : -10, scale: wide ? .8 : .6, core: .35, cards: 0 });
  }
  addEventListener('resize', layout);
  addEventListener('pointermove', e => { mx = e.clientX / innerWidth - .5; my = e.clientY / innerHeight - .5; }, { passive: true });
  addEventListener('scroll', () => { scrollF = Math.min(1, scrollY / innerHeight); }, { passive: true });
  layout();

  const clock = new THREE.Clock();
  const tmp = new THREE.Vector3();
  (function loop() {
    requestAnimationFrame(loop);
    if (document.hidden) return;
    const t = clock.getElapsedTime(), k = .05;
    for (const p in target) cur[p] += (target[p] - cur[p]) * k;
    const lscroll = mode === 'landing' ? scrollF : 0;

    world.position.set(cur.x, cur.y + lscroll * 6, -lscroll * 14);
    world.scale.setScalar(cur.scale);
    world.rotation.y = mx * .35 + lscroll * .9;
    world.rotation.x = my * .2 + lscroll * .3;

    fresnel.uniforms.t.value = t;
    fresnel.uniforms.k.value = cur.core;
    shell.rotation.set(t * .12, t * .18, 0);
    shell.material.opacity = .16 * cur.core;
    glow.material.opacity = .5 * cur.core * (.9 + Math.sin(t * 1.4) * .1);
    sphere.scale.setScalar(1 + Math.sin(t * 1.2) * .02);

    rings.forEach((r, i) => { r.pivot.rotation.z = t * r.speed; r.torus.material.opacity = .25 + .2 * cur.core; r.parts.material.opacity = .7 * (.4 + cur.core * .6); });
    cards.forEach(m => {
      m.getWorldPosition(tmp);
      m.lookAt(cam.position.x + (tmp.x - cam.position.x) * .25, cam.position.y, cam.position.z);  // mostly face the camera, keep some 3D yaw
      m.material.opacity = cur.cards * THREE.MathUtils.clamp((tmp.z + 14) / 18, .15, 1);
      m.visible = cur.cards > .02;
    });

    stars.rotation.y = t * .006 + mx * .05;
    stars.rotation.x = my * .03;
    cam.position.x += (mx * 3 - cam.position.x) * .03;
    cam.position.y += (-my * 2 - cam.position.y) * .03;
    cam.lookAt(0, 0, 0);
    renderer.render(scene, cam);
  })();

  window.Scene = {
    ok: true,
    setMode(m) {
      const first = !modeSet; modeSet = true; mode = m; applyMode();
      if (first) Object.assign(cur, target);  // no fade-in on the first view of a page load
    },
    setCards,
  };
})();
