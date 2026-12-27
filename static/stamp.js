/* A company's H-1B record as a rubber stamp, and the fine line work of security paper.

   Stamp.svg({name, h1b, cap_exempt}) returns an <svg> string: the number of new H-1B petitions USCIS approved for the
   company in its latest year on record, or "No record found" when there is none. The shape and the ink come from the
   company's name, so the same company always gets the same stamp. Stamp.no() is a refusal. Stamp.waves() and Stamp.rosette() draw guilloche, the
   interlaced curves printed on passports and visas. */
(() => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hash = s => { let h = 2166136261; for (const c of String(s).toLowerCase()) h = Math.imul(h ^ c.codePointAt(0), 16777619); return h >>> 0; };
  const fmt = n => Number(n || 0).toLocaleString('en-US');
  const INKS = ['#2340d6', '#0b6e46', '#6a2bb0', '#10163a', '#0a6a8c'];
  const NONE = '#b01c3c';
  let uid = 0;

  // One line of stamp lettering, sized so it fits the width it's given. Condensed capitals run about .56em a letter.
  const line = (text, y, max, w, { x = 0, wt = 800, wd = 80, ls = .02 } = {}) => {
    const t = String(text).toUpperCase(), per = (wd <= 80 ? .56 : wd >= 120 ? .8 : .66) + ls;
    const size = Math.min(max, w / Math.max(1, t.length * per));
    return `<text x="${x}" y="${(y + size * .36).toFixed(1)}" text-anchor="middle" font-size="${size.toFixed(1)}" style="font-weight:${wt};font-stretch:${wd}%;letter-spacing:${ls}em">${esc(t)}</text>`;
  };
  const number = (n, y, max, w) => {
    const t = fmt(n), size = Math.min(max, w / (t.length * .66));
    return `<text x="0" y="${(y + size * .355).toFixed(1)}" text-anchor="middle" font-size="${size.toFixed(1)}" style="font-weight:900;font-stretch:112%;letter-spacing:-.03em">${t}</text>`;
  };
  const arc = (id, text, r, size, top) => {
    const t = String(text).toUpperCase(), span = Math.PI * r * .82, fit = Math.min(size, span / (t.length * .64));
    const d = top ? `M${-r} 0A${r} ${r} 0 0 1 ${r} 0` : `M${-r} 0A${r} ${r} 0 0 0 ${r} 0`;
    return `<path id="${id}" d="${d}" fill="none" stroke="none"/><text font-size="${fit.toFixed(1)}" text-anchor="middle" style="font-weight:800;font-stretch:80%;letter-spacing:.06em"${top ? '' : ` dy="${(fit * .72).toFixed(1)}"`}><textPath href="#${id}" startOffset="50%">${esc(t)}</textPath></text>`;
  };

  const SHAPES = [
    // a round seal: the name around the top, what was counted around the foot
    (c, id) => ({ box: [-104, -104, 208, 208], body: `
      <circle r="99" stroke-width="5"/><circle r="91" stroke-width="1.5"/><circle r="60" stroke-width="1.5"/>
      ${arc(id + 'a', c.name, 69, 19, true)}${arc(id + 'b', 'New H-1Bs approved', 69, 14, false)}
      ${number(c.n, -5, 50, 106)}${line('FY' + c.fy, 27, 16, 80, { ls: .08 })}` }),
    // a border post's block: the name in the head, the year in the foot
    (c) => ({ box: [-134, -84, 268, 168], body: `
      <rect x="-129" y="-79" width="258" height="158" rx="12" stroke-width="5"/><path d="M-129 -37H129M-129 43H129" stroke-width="2.5"/>
      ${line(c.name, -57, 26, 226)}${number(c.n, 3, 62, 220)}${line('New H-1Bs approved FY' + c.fy, 60.5, 17, 232)}` }),
    // an oval
    (c) => ({ box: [-140, -88, 280, 176], body: `
      <ellipse rx="135" ry="83" stroke-width="5"/><ellipse rx="126" ry="74" stroke-width="1.5"/>
      ${line(c.name, -43, 22, 168)}<path d="M-114 -25H114M-117 27H117" stroke-width="2"/>
      ${number(c.n, 1.5, 44, 190)}${line('New H-1Bs approved', 41, 15, 190)}${line('FY' + c.fy, 58, 13, 100, { ls: .08 })}` }),
    // an eight-sided one
    (c) => ({ box: [-108, -108, 216, 216], body: `
      <path d="M-43 -103H43L103 -43V43L43 103H-43L-103 43V-43Z" stroke-width="5" stroke-linejoin="round"/>
      <path d="M-39 -93H39L93 -39V39L39 93H-39L-93 39V-39Z" stroke-width="1.5" stroke-linejoin="round"/>
      ${line(c.name, -56, 24, 124)}${number(c.n, -8, 58, 168)}${line('New H-1Bs', 34, 19, 150)}${line('approved', 54, 19, 120)}${line('FY' + c.fy, 74, 14, 76, { ls: .08 })}` }),
    // a ticket with its corners cut
    (c) => ({ box: [-140, -76, 280, 152], body: `
      <path d="M-120 -71H120L135 -56V56L120 71H-120L-135 56V-56Z" stroke-width="5" stroke-linejoin="round"/><path d="M-74 -71V71" stroke-width="2.5" stroke-dasharray="7 6"/>
      <g transform="translate(-104 0) rotate(-90)">${line('FY' + c.fy, 0, 30, 124, { ls: .04 })}</g>
      <g transform="translate(31 0)">${line(c.name, -43, 24, 184)}${number(c.n, 0, 56, 184)}${line('New H-1Bs approved', 44, 18, 184)}</g>` }),
  ];
  const noRecord = c => ({ box: [-140, -64, 280, 128], body: `
      <rect x="-135" y="-59" width="270" height="118" rx="8" stroke-width="5"/>
      ${line(c.name, -30, 22, 236)}${line('No record found', 6, 34, 244)}${line(c.sub || 'USCIS H-1B data', 38, 15, 220)}` });

  // A refusal, stamped in red: no(['Won’t', 'sponsor'], 'The posting says so').
  function no(lines, sub) {
    return `<svg class="stamp" viewBox="-120 -72 240 144" width="240" height="144" role="img" aria-label="${esc(lines.join(' ') + '. ' + sub)}" style="--ink-c:${NONE}"><g fill="none" stroke="currentColor">
      <rect x="-115" y="-67" width="230" height="134" rx="8" stroke-width="5"/><rect x="-106" y="-58" width="212" height="116" rx="4" stroke-width="1.5"/>
      ${(line(lines[0], -30, 40, 192) + line(lines[1], 8, 40, 192) + line(sub, 40, 15, 190)).replace(/<text /g, '<text fill="currentColor" stroke="none" ')}</g></svg>`;
  }

  function svg(c, opts = {}) {
    const h = hash(c.name), id = 'st' + (++uid), has = !!c.h1b?.new;
    const s = has ? SHAPES[opts.shape ?? h % SHAPES.length]({ name: c.name, n: c.h1b.new, fy: c.h1b.fy }, id) : noRecord({ name: c.name });
    const ink = opts.ink || (has ? INKS[(h >>> 7) % INKS.length] : NONE);
    const label = has ? `${c.name}: ${fmt(c.h1b.new)} new H-1B petitions approved in fiscal ${c.h1b.fy}` : `${c.name}: no new H-1B approvals on record`;
    return `<svg class="stamp" viewBox="${s.box.join(' ')}" width="${s.box[2]}" height="${s.box[3]}" role="img" aria-label="${esc(label)}" style="--ink-c:${ink}">
      <g fill="none" stroke="currentColor"${opts.rough ? ' filter="url(#ink)"' : ''}><g class="stamp-in">${s.body.replace(/<text /g, '<text fill="currentColor" stroke="none" ')}</g></g></svg>`;
  }

  // The filter that makes ink look pressed: an uneven edge and thin patches. One copy for the page.
  const FILTER = `<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><filter id="ink" x="-5%" y="-5%" width="110%" height="110%" color-interpolation-filters="sRGB">
    <feTurbulence type="fractalNoise" baseFrequency=".045" numOctaves="2" seed="4" result="wob"/><feDisplacementMap in="SourceGraphic" in2="wob" scale="1.8" result="edge"/>
    <feTurbulence type="fractalNoise" baseFrequency=".55" numOctaves="2" seed="9"/><feColorMatrix values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -6 4.75" result="holes"/>
    <feComposite in="edge" in2="holes" operator="in"/></filter></svg>`;

  // Guilloche: a band of sine lines that swell and pinch as they cross.
  function waves({ w = 900, h = 500, lines = 26, amp = 46, seed = 1, cycles = 2.5 } = {}) {
    let d = '';
    for (let i = 0; i < lines; i++) {
      const k = i / (lines - 1), y0 = h * (k * 1.16 - .08), ph = seed + k * Math.PI * 2.2;
      for (let x = -10; x <= w + 10; x += 14) {
        const t = x / w, y = y0 + Math.sin(t * Math.PI * 2 * cycles + ph) * amp * (.35 + .65 * Math.sin(t * Math.PI + seed)) + Math.sin(t * Math.PI * 7 - ph * 2) * amp * .16;
        d += `${x === -10 ? 'M' : 'L'}${x} ${y.toFixed(1)}`;
      }
    }
    return d;
  }
  // A rosette: one closed curve, wound many times round.
  function rosette({ r = 100, seed = 'o', rings = 3 } = {}) {
    const h = hash(seed), lobes = 7 + h % 9, inner = .34 + (h >>> 5) % 30 / 100;
    let d = '';
    for (let q = 0; q < rings; q++) {
      const phase = q * Math.PI * 2 / (rings * lobes);
      for (let i = 0; i <= 360; i++) {
        const a = i / 360 * Math.PI * 2, rr = r * (1 - inner / 2 + inner / 2 * Math.cos(lobes * (a + phase)) * Math.cos(q * .5));
        d += `${i ? 'L' : 'M'}${(rr * Math.cos(a)).toFixed(1)} ${(rr * Math.sin(a)).toFixed(1)}`;
      }
      d += 'Z';
    }
    return d;
  }
  window.Stamp = { svg, no, waves, rosette, hash, filter: FILTER };
})();
