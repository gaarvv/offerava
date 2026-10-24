/* Subtle 3D background: slow wireframe solids that drift, parallax with scroll and pointer.
   Sits behind the page (canvas#gl, pointer-events none). Skips itself for reduced-motion or no WebGL. */
(() => {
  if (!window.THREE || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = document.getElementById('gl');
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true }); } catch { return; }
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));

  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  cam.position.z = 22;

  const ACC = 0x2342e0, WARM = 0xc2410c, INK = 0x16140f;
  const geos = [new THREE.IcosahedronGeometry(1, 1), new THREE.OctahedronGeometry(1.1, 0),
                new THREE.TorusGeometry(1, .28, 12, 40), new THREE.TetrahedronGeometry(1.2, 0), new THREE.TorusKnotGeometry(.8, .22, 80, 10)];
  const items = [];
  const COUNT = innerWidth < 700 ? 7 : 12;
  for (let i = 0; i < COUNT; i++) {
    const g = geos[i % geos.length];
    const color = i % 5 === 0 ? WARM : i % 3 === 0 ? INK : ACC;
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: color === ACC ? .16 : .1 }));
    const side = i % 2 ? 1 : -1;
    const base = {
      x: side * (5 + Math.random() * 9), y: -i * 3.2 + Math.random() * 3, z: -4 - Math.random() * 10,
      s: 1.2 + Math.random() * 2.2, rx: (Math.random() - .5) * .25, ry: (Math.random() - .5) * .3, ph: Math.random() * 6.28, depth: .4 + Math.random() * .8,
    };
    m.scale.setScalar(base.s);
    m.userData = base; items.push(m); scene.add(m);
  }

  let mx = 0, my = 0, sy = 0, sTarget = 0, docH = 1;
  function layout() {
    renderer.setSize(innerWidth, innerHeight, false);
    cam.aspect = innerWidth / innerHeight; cam.updateProjectionMatrix();
    docH = Math.max(1, document.documentElement.scrollHeight - innerHeight);
  }
  addEventListener('resize', layout);
  addEventListener('hashchange', () => setTimeout(layout, 400));
  addEventListener('pointermove', e => { mx = e.clientX / innerWidth - .5; my = e.clientY / innerHeight - .5; }, { passive: true });
  addEventListener('scroll', () => { sTarget = scrollY; }, { passive: true });
  layout();
  setInterval(layout, 3000);   // page height changes as views render
  canvas.classList.add('on');

  const clock = new THREE.Clock();
  (function loop() {
    requestAnimationFrame(loop);
    if (document.hidden) return;
    const t = clock.getElapsedTime();
    sy += (sTarget - sy) * .06;
    const span = items.length * 3.2;
    cam.position.y = -(sy / docH) * span * .85 + 2;
    cam.position.x += (mx * 2 - cam.position.x) * .04;
    items.forEach(m => {
      const u = m.userData;
      m.rotation.x += u.rx * .01; m.rotation.y += u.ry * .01;
      m.position.set(u.x + Math.sin(t * .2 + u.ph) * .6 - mx * u.depth * 2, u.y + Math.cos(t * .25 + u.ph) * .5 + my * u.depth, u.z);
    });
    renderer.render(scene, cam);
  })();
})();
