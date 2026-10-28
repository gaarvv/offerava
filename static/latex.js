/* LaTeX for the resume builder.

   TeX.fromResume(R)  the builder's fields -> a .tex file in Jake's Resume format (compiles as is on Overleaf)
   TeX.render(src)    .tex source -> { html, warnings } so what you type shows up typeset, instantly, in the browser

   The renderer is a small TeX interpreter, not a full engine: it runs \newcommand macros (the template defines its
   own), the font and size switches, itemize/enumerate, tabular/tabular*, center, \section, \href, \hfill, \vspace,
   math-mode symbols and the usual escapes. Anything else shows as plain text plus a warning, like a LaTeX log. */
(() => {
  'use strict';

  /* ---------------------------------------------------------------- tokens */
  const SPECIAL = /[\\{}$&#~^_%\s]/;
  function tokenize(src) {
    const out = [], n = src.length;
    let i = 0, line = 1;
    while (i < n) {
      const c = src[i];
      if (c === '%') {  // comment: to the end of the line, plus the next line's indent
        while (i < n && src[i] !== '\n') i++;
        if (i < n) { i++; line++; while (i < n && (src[i] === ' ' || src[i] === '\t')) i++; }
        continue;
      }
      if (c === '\\') {
        let j = i + 1;
        while (j < n && /[a-zA-Z@]/.test(src[j])) j++;
        if (j > i + 1) {
          out.push({ t: 'cs', v: src.slice(i + 1, j), line });
          // spaces after a control word are skipped; one newline counts as a space, a blank line still ends a paragraph
          let k = j, nl = 0;
          while (k < n && /[ \t\r\n]/.test(src[k])) { if (src[k] === '\n' && ++nl > 1) break; k++; }
          if (nl <= 1) { line += nl; j = k; }
          i = j;
        } else {
          if (src[j] === '\n') line++;
          out.push({ t: 'cs', v: src[j] ?? '', line, sym: true });
          i = j + 1;
        }
        continue;
      }
      if (c === '{' || c === '}' || c === '$' || c === '&' || c === '^' || c === '_') { out.push({ t: c, line }); i++; continue; }
      if (c === '#') {
        if (/[1-9]/.test(src[i + 1] || '')) { out.push({ t: '#', v: +src[i + 1], line }); i += 2; }
        else { out.push({ t: 'txt', v: '#', line }); i++; }
        continue;
      }
      if (c === '~') { out.push({ t: 'txt', v: ' ', line }); i++; continue; }
      if (/\s/.test(c)) {
        let nl = 0;
        while (i < n && /\s/.test(src[i])) { if (src[i] === '\n') { nl++; line++; } i++; }
        out.push({ t: nl >= 2 ? 'par' : 'sp', line });
        continue;
      }
      let j = i;
      while (j < n && !SPECIAL.test(src[j])) j++;
      out.push({ t: 'txt', v: src.slice(i, j), line });
      i = j;
    }
    return out;
  }

  /* A stack of token lists, so macro expansion is a push instead of an array splice. */
  class Reader {
    constructor(toks) { this.frames = [{ toks, i: 0 }]; }
    _top() {
      while (this.frames.length) { const f = this.frames.at(-1); if (f.i < f.toks.length) return f; this.frames.pop(); }
      return null;
    }
    peek() { const f = this._top(); return f ? f.toks[f.i] : null; }
    next() { const f = this._top(); return f ? f.toks[f.i++] : null; }
    push(toks) { if (toks.length) this.frames.push({ toks, i: 0 }); }
    skipSpace() { let t; while ((t = this.peek()) && t.t === 'sp') this.next(); }
    // {balanced} -> its tokens; otherwise the single next token
    arg() {
      this.skipSpace();
      const t = this.next();
      if (!t) return [];
      if (t.t !== '{') return [t];
      const out = []; let depth = 1, u;
      while ((u = this.next())) {
        if (u.t === '{') depth++;
        else if (u.t === '}' && --depth === 0) return out;
        out.push(u);
      }
      this.unclosed = t.line;
      return out;
    }
    // [optional] -> its tokens, or null when there isn't one. Brackets live inside text tokens.
    opt(skip = true) {
      if (skip) this.skipSpace();
      const t = this.peek();
      if (!t || t.t !== 'txt' || t.v[0] !== '[') return null;
      this.next();
      const out = []; let depth = 0, first = true;
      const take = (tok) => {
        if (tok.t === '{') depth++;
        if (tok.t === '}') depth--;
        if (tok.t !== 'txt' || depth > 0) { out.push(tok); return false; }
        const s = first ? tok.v.slice(1) : tok.v; first = false;
        const k = s.indexOf(']');
        if (k < 0) { if (s) out.push({ ...tok, v: s }); return false; }
        if (k > 0) out.push({ ...tok, v: s.slice(0, k) });
        if (k + 1 < s.length) this.push([{ ...tok, v: s.slice(k + 1) }]);
        return true;
      };
      if (take(t)) return out;
      let u;
      while ((u = this.next())) { if (take(u)) return out; }
      return out;
    }
  }

  // tokens back to source text (for column specs, lengths, list options)
  const raw = toks => toks.map(t => t.t === '{' || t.t === '}' ? t.t : t.t === 'cs' ? '\\' + t.v + (t.sym ? '' : ' ')
    : t.t === 'txt' ? t.v : t.t === 'sp' ? ' ' : t.t === '#' ? '#' + t.v : t.t === 'par' ? '\n\n' : t.t).join('');
  const plain = toks => toks.map(t => t.t === 'txt' ? t.v : t.t === 'sp' ? ' ' : t.t === 'cs' && t.sym ? t.v
    : t.t === '_' ? '_' : t.t === '^' ? '^' : t.t === '&' ? '&' : t.t === '$' ? '$' : t.t === '#' ? '#' + t.v : '').join('').trim();

  /* ---------------------------------------------------------------- sizes, symbols */
  const SIZE_NAMES = ['tiny', 'scriptsize', 'footnotesize', 'small', 'normalsize', 'large', 'Large', 'LARGE', 'huge', 'Huge'];
  const SIZES = {
    10: [5, 7, 8, 9, 10, 12, 14.4, 17.28, 20.74, 24.88],
    11: [6, 8, 9, 10, 10.95, 12, 14.4, 17.28, 20.74, 24.88],
    12: [6, 8, 10, 10.95, 12, 14.4, 17.28, 20.74, 24.88, 24.88],
  };
  const SYM = {
    textbar: '|', textbullet: '•', bullet: '•', cdot: '·', cdotp: '·', sim: '~', textasciitilde: '~', textbackslash: '\\',
    ldots: '…', dots: '…', textellipsis: '…', textendash: '–', textemdash: '—', textquoteleft: '‘', textquoteright: '’',
    textquotedblleft: '“', textquotedblright: '”', textregistered: '®', copyright: '©', textcopyright: '©', S: '§', P: '¶',
    pounds: '£', euro: '€', texteuro: '€', textrupee: '₹', rupee: '₹', times: '×', pm: '±', div: '÷', rightarrow: '→',
    to: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐', leftrightarrow: '↔', uparrow: '↑', downarrow: '↓',
    infty: '∞', approx: '≈', geq: '≥', ge: '≥', leq: '≤', le: '≤', neq: '≠', ne: '≠', star: '⋆', ast: '∗', diamond: '⋄',
    circ: '∘', vert: '|', mid: '|', ell: 'ℓ', checkmark: '✓', degree: '°', textdegree: '°', textasciicircum: '^',
    textunderscore: '_', textless: '<', textgreater: '>', lt: '<', gt: '>', quad: ' ', qquad: '  ',
    enspace: ' ', thinspace: ' ', textperiodcentered: '·', textdagger: '†', dag: '†', ddag: '‡',
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', sigma: 'σ',
    tau: 'τ', phi: 'φ', omega: 'ω', Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω', faPhone: '☎', faMobile: '☎', faEnvelope: '✉',
    faAt: '@', faMapMarker: '⌖', faGlobe: '◍', faLink: '🔗', faGithub: '', faLinkedin: '', faLinkedinIn: '', faCode: '',
    Letter: '✉', Mobilefone: '☎', newline: '\n', ss: 'ß', ae: 'æ', AE: 'Æ', o: 'ø', O: 'Ø', aa: 'å', AA: 'Å', i: 'ı',
    LaTeX: '\u0001LaTeX', TeX: '\u0001TeX', LaTeXe: '\u0001LaTeX2e', today: '',
  };
  const SYM1 = { '&': '&', '%': '%', '$': '$', '#': '#', '_': '_', '{': '{', '}': '}', ' ': ' ', '\n': ' ', ',': ' ',
    ';': ' ', ':': ' ', '!': '', '/': '', '-': '', '@': '', '|': '‖', '\\': '\n' };
  const ACCENT = { "'": '́', '`': '̀', '^': '̂', '"': '̈', '~': '̃', '=': '̄', '.': '̇',
    c: '̧', u: '̆', v: '̌', H: '̋', d: '̣', b: '̱', k: '̨', r: '̊' };
  const COLORS = { black: '#000', white: '#fff', red: '#c00', green: '#080', blue: '#00c', cyan: '#0aa', magenta: '#a0a',
    yellow: '#cc0', gray: '#808080', grey: '#808080', darkgray: '#404040', lightgray: '#bfbfbf', brown: '#964b00',
    orange: '#ff8000', purple: '#7f007f', teal: '#008080', violet: '#7f00ff', olive: '#808000', lime: '#80ff00',
    pink: '#ffbfbf', navy: '#000080', NavyBlue: '#006eb8', RoyalBlue: '#0071bc', MidnightBlue: '#006795' };

  const LIGS = s => s.replace(/---/g, '—').replace(/--/g, '–').replace(/``/g, '“').replace(/''/g, '”')
    .replace(/`/g, '‘').replace(/'/g, '’').replace(/!‘/g, '¡').replace(/\?‘/g, '¿');
  const H = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const SAFE_URL = u => /^(https?:|mailto:|tel:)/i.test(u) ? u : /^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(u) ? 'https://' + u : '';
  const len2pt = (s, em = 10.95) => {  // "0.15in", "-2pt", "1.5em" -> points (null when it's relative to \textwidth etc.)
    const m = /^\s*(-?[\d.]+)\s*(pt|in|cm|mm|em|ex|bp|pc|px)?\s*$/.exec(s || '');
    if (!m) return null;
    const v = parseFloat(m[1]);
    return v * ({ pt: 1, in: 72.27, cm: 28.45, mm: 2.845, em: em, ex: em * 0.43, bp: 1.00375, pc: 12, px: 0.75 }[m[2] || 'pt']);
  };

  /* ---------------------------------------------------------------- interpreter */
  const block = (tag, cls = '', style = '', kind = tag) => ({ block: true, tag, cls, style, kind, kids: [], inl: false });

  class Interp {
    constructor(src) {
      this.src = src;
      this.macros = Object.create(null);
      this.envs = Object.create(null);
      this.colors = { ...COLORS };
      this.warnings = [];
      this.warned = new Set();
      this.base = 11;
      this.steps = 0;
      this.groups = 0;
      this.st = { size: 4, b: false, i: false, sc: false, tt: false, sf: false, u: false, color: '', href: '', math: false };
      this.saved = [];
      this.root = block('div', 'tex-body');
      this.stack = [this.root];
      this.body = !/\\begin\s*\{document\}/.test(src);  // a fragment without a preamble renders as a body
      this.done = false;
    }
    warn(line, msg, key = msg) {
      if (this.warned.has(key) || this.warnings.length > 40) return;
      this.warned.add(key); this.warnings.push({ line, msg });
    }
    get cur() { return this.stack.at(-1); }
    pt(size = this.st.size) { return SIZES[this.base][size]; }

    /* output */
    text(s) {
      if (!this.body || !s) return;
      const b = this.cur;
      if (!b.inl && !s.trim()) return;  // no leading spaces in a block
      const st = this.st, key = JSON.stringify([st.size, st.b, st.i, st.sc, st.tt, st.sf, st.u, st.color, st.href, st.math, st.sup, st.logo]);
      const last = b.kids.at(-1);
      if (last && last.t === 'run' && last.key === key) last.text += s;
      else b.kids.push({ t: 'run', key, st: { ...st }, text: s });
      b.inl = true; b.size = st.size;
    }
    item(it) { if (this.body) { this.cur.kids.push(it); if (it.t === 'br' || it.t === 'pbr') this.cur.inl = false; } }
    open(node) { if (!this.body) return node; node.size = this.st.size; this.cur.kids.push(node); this.stack.push(node); return node; }
    close(kind) {
      if (!this.body) return;
      const k = this.stack.findLastIndex(n => n.kind === kind);
      if (k <= 0) return;
      this.stack.length = k;
    }
    inside(kind) { return this.stack.some(n => n.kind === kind); }

    push() { this.saved.push({ ...this.st }); }
    pop(line) {
      if (!this.saved.length) { this.warn(line, `Line ${line}: there's an extra }.`, 'extra}'); return; }
      this.st = this.saved.pop();
    }
    // run tokens with a temporary style, then restore it
    styled(toks, patch, r) {
      r.push([{ t: 'pop' }]); r.push(toks); r.push([{ t: 'patch', v: patch }]);
    }

    run() {
      const r = this.reader = new Reader(tokenize(this.src));
      let t;
      while (!this.done && (t = r.next())) {
        if (++this.steps > 200000) { this.warn(t.line, 'Stopped: too many steps. Does a macro call itself?'); break; }
        switch (t.t) {
          case 'txt': this.text(this.st.math ? t.v : LIGS(t.v)); break;
          case 'sp': if (this.cur.inl) this.text(' '); break;
          case 'par':
            if (this.cur.inl && this.body) { this.item({ t: 'pbr' }); }
            break;
          case '{': this.push(); this.groups++; break;
          case '}': this.pop(t.line); this.groups--; break;
          case 'pop': this.st = this.saved.pop() || this.st; break;
          case 'patch': this.push(); Object.assign(this.st, t.v); break;
          case 'end': t.fn(); break;
          case '$': this.st.math = !this.st.math; break;
          case '&':
            if (this.inside('table')) this.cell();
            else { this.warn(t.line, `Line ${t.line}: & outside a table. Write \\& for an ampersand.`, '&'); this.text('&'); }
            break;
          case '^': case '_':
            if (this.st.math) this.styled(r.arg(), { sup: t.t }, r);
            else { this.warn(t.line, `Line ${t.line}: ${t.t} only works in math mode. Write \\${t.t} for the character.`, t.t); this.text(t.t); }
            break;
          case '#': this.warn(t.line, `Line ${t.line}: #${t.v} outside a macro.`, '#'); break;
          case 'cs': this.command(t); break;
        }
      }
      if (this.groups > 0) this.warn(0, 'A { is never closed with }.', 'open{');
      const openEnv = this.stack.slice(1).find(n => n.env);
      if (openEnv) this.warn(0, `\\begin{${openEnv.env}} is never closed with \\end{${openEnv.env}}.`, 'env');
      return this;
    }

    expand(t, m) {
      const r = this.reader;
      const args = [];
      let first = 0;
      if (m.opt !== undefined) { const o = r.opt(); args.push(o ?? tokenize(m.opt)); first = 1; }
      for (let k = first; k < m.n; k++) args.push(r.arg());
      const out = [];
      for (const b of m.body) {
        if (b.t === '#') out.push(...(args[b.v - 1] || []));
        else out.push(b);
      }
      r.push(out);
    }

    define(t, kind) {
      const r = this.reader;
      r.skipSpace();
      let nameTok = r.next();
      if (nameTok && nameTok.t === '{') { const inner = []; let u; while ((u = r.next()) && u.t !== '}') inner.push(u); nameTok = inner.find(x => x.t === 'cs'); }
      if (!nameTok || nameTok.t !== 'cs') { this.warn(t.line, `Line ${t.line}: \\${t.v} needs a command name like \\mycommand.`); return; }
      const nTok = r.opt(), n = nTok ? parseInt(plain(nTok), 10) || 0 : 0;
      const def = r.opt();
      const body = r.arg();
      if (kind === 'provide' && this.macros[nameTok.v]) return;
      this.macros[nameTok.v] = { n, body, opt: def ? plain(def) : undefined };
    }
    defTeX(t) {  // \def\name#1#2{body}
      const r = this.reader;
      const nameTok = r.next();
      let n = 0, u;
      while ((u = r.peek()) && u.t === '#') { r.next(); n = Math.max(n, u.v); }
      const body = r.arg();
      if (nameTok?.t === 'cs') this.macros[nameTok.v] = { n, body };
    }

    command(t) {
      const r = this.reader, name = t.v;
      if (t.sym) {
        if (name === '\\') return this.newline();
        if (ACCENT[name]) return this.accent(name);
        if (name in SYM1) return this.text(SYM1[name]);
        return this.text(name);
      }
      const m = this.macros[name];
      if (m) return this.expand(t, m);
      if (ACCENT[name] && name.length === 1) return this.accent(name);
      const f = BUILTIN[name];
      if (f) return f.call(this, t, r);
      if (name in SYM) {
        const v = SYM[name];
        if (v.startsWith('\u0001')) return this.logo(v.slice(1));
        if (name === 'today') return this.text(new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }));
        return this.text(v);
      }
      if (SIZE_NAMES.includes(name)) { this.st.size = SIZE_NAMES.indexOf(name); return; }
      if (this.body) this.warn(t.line, `Line ${t.line}: \\${name} isn't supported in the preview, so its text is shown as is.`, name);
    }

    accent(a) {
      const g = this.reader.arg();
      const s = plain(g);
      this.text(s ? (s[0] === 'i' && a !== 'c' ? 'ı' : s[0]) + ACCENT[a] + s.slice(1) : ACCENT[a]);
    }
    logo(word) {
      this.push(); this.st.logo = true;
      this.text(word);
      this.pop();
    }
    newline() {
      const r = this.reader, p = r.peek();
      if (p?.t === 'txt' && p.v[0] === '*') { r.next(); if (p.v.length > 1) r.push([{ ...p, v: p.v.slice(1) }]); }
      const o = r.opt(false);
      if (this.inside('table') && this.innermostTable()) return this.row();
      this.item({ t: 'br', pt: o ? len2pt(plain(o), this.pt()) : 0 });
    }
    innermostTable() {
      for (let k = this.stack.length - 1; k >= 0; k--) {
        const n = this.stack[k];
        if (n.kind === 'table') return true;
        if (n.kind === 'list' || n.kind === 'center' || n.kind === 'env') return false;
      }
      return false;
    }

    /* tables */
    table(spec, width, env) {
      // drop @{..} !{..} >{..} <{..} (with nested braces), then read l c r X p{..} m{..} b{..} *{n}{..}
      let s = raw(spec).replace(/\s+/g, '');
      for (let k; (k = s.search(/[@!<>]\{/)) >= 0;) {
        let d = 0, e = k + 1;
        for (; e < s.length; e++) { if (s[e] === '{') d++; else if (s[e] === '}' && --d === 0) break; }
        s = s.slice(0, k) + s.slice(e + 1);
      }
      const cols = [];
      for (let k = 0; k < s.length; k++) {
        const c = s[k];
        if ('lcrX'.includes(c)) cols.push(c === 'X' ? 'l' : c);
        else if ('pmb'.includes(c) && s[k + 1] === '{') { cols.push('p'); k = s.indexOf('}', k); }
        else if (c === '*') {
          const mm = /^\*\{(\d+)\}\{([^}]*)\}/.exec(s.slice(k));
          if (mm) { for (let q = 0; q < Math.min(+mm[1], 20); q++) cols.push(...mm[2].replace(/[^lcr]/g, '').split('')); k += mm[0].length - 1; }
        }
      }
      const w = width ? /^([\d.]*)\\(?:textwidth|linewidth|columnwidth|hsize)$/.exec(raw(width).replace(/\s+/g, '')) : null;
      const tb = block('table', 'tex-tab', w ? `width:${(parseFloat(w[1] || '1') * 100).toFixed(2)}%` : '', 'table');
      tb.cols = cols.length ? cols : ['l']; tb.env = env; tb.st0 = { ...this.st };
      this.open(tb);
      this.row(true);
    }
    row(first) {
      if (!this.body) return;
      const k = this.stack.findLastIndex(n => n.kind === 'table');
      if (k < 0) return;
      const tb = this.stack[k];
      this.stack.length = k + 1;
      if (!first) tb.rows.at(-1).ended = true; else tb.rows = [];
      const tr = block('tr', '', '', 'tr'); tr.cells = 0;
      tb.rows.push(tr); tb.kids.push(tr); this.stack.push(tr);
      this.cell(true);
    }
    cell(first) {
      if (!this.body) return;
      const k = this.stack.findLastIndex(n => n.kind === 'tr');
      if (k < 0) return;
      const tr = this.stack[k], tb = this.stack[k - 1];
      this.stack.length = k + 1;
      if (!first) tr.cells++;
      if (tr.cells >= tb.cols.length) this.warn(0, 'A table row has more & than its columns.', 'cols');
      const al = tb.cols[Math.min(tr.cells, tb.cols.length - 1)];
      const td = block('td', 'tex-' + al, '', 'td');
      this.st = { ...tb.st0 };  // each cell is a group in LaTeX: \small in one cell doesn't leak into the next
      td.size = this.st.size;
      tr.kids.push(td); this.stack.push(td);
    }

    /* environments */
    begin(t) {
      const r = this.reader, env = plain(r.arg());
      if (env === 'document') { this.body = true; return; }
      if (!this.body) return;
      const custom = this.envs[env];
      if (custom) {
        const args = []; for (let k = 0; k < custom.n; k++) args.push(r.arg());
        const sub = toks => toks.flatMap(b => b.t === '#' ? (args[b.v - 1] || []) : [b]);
        this.push();
        const node = this.open(block('div', 'tex-env', '', 'env')); node.env = env; node.endToks = sub(custom.end);
        r.push(sub(custom.begin));
        return;
      }
      const star = env.replace(/\*$/, '');
      if (star === 'itemize' || star === 'enumerate' || star === 'description') {
        const o = r.opt();
        const opts = o ? raw(o) : '';
        const depth = this.stack.filter(n => n.kind === 'list').length;
        const nolabel = /label\s*=\s*\{\s*\}|label\s*=\s*(,|$)/.test(opts) || star === 'description';
        const lm = /leftmargin\s*=\s*([^,\]]+)/.exec(opts);
        const lmPt = lm ? len2pt(lm[1].replace(/[{}]/g, ''), this.pt()) : null;
        const ul = block(star === 'enumerate' ? 'ol' : 'ul', `tex-list d${Math.min(depth, 3)}${nolabel ? ' nolabel' : ''}`,
          lmPt != null ? `padding-left:${lmPt.toFixed(2)}pt` : '', 'list');
        ul.env = env;
        this.push();
        this.open(ul);
        return;
      }
      if (star === 'tabular' || star === 'tabularx' || star === 'tabular*' || env === 'tabular*') {
        const width = env !== 'tabular' ? r.arg() : null;
        r.opt();
        const spec = r.arg();
        this.push();
        this.table(spec, width, env);
        return;
      }
      const cls = { center: 'tex-center', flushleft: 'tex-left', flushright: 'tex-right', minipage: 'tex-mini', quote: 'tex-quote',
        multicols: 'tex-env', adjustwidth: 'tex-env' }[star];
      if (star === 'minipage') { r.opt(); const w = raw(r.arg()).replace(/\s+/g, ''); const mm = /^([\d.]*)\\(?:textwidth|linewidth)$/.exec(w);
        this.push(); const node = this.open(block('div', cls, mm ? `width:${(parseFloat(mm[1] || '1') * 100).toFixed(1)}%;display:inline-block;vertical-align:top` : '', 'env')); node.env = env; return; }
      if (star === 'multicols') r.arg();
      if (star === 'adjustwidth') { r.arg(); r.arg(); }
      if (!cls) this.warn(t.line, `Line ${t.line}: the ${env} environment isn't supported in the preview; its text is shown as is.`, 'env:' + env);
      this.push();
      const node = this.open(block('div', cls || 'tex-env', '', star === 'center' ? 'center' : 'env'));
      node.env = env;
    }
    end(t) {
      const r = this.reader, env = plain(r.arg());
      if (env === 'document') { this.done = true; return; }
      if (!this.body) return;
      const k = this.stack.findLastIndex(n => n.env === env);
      if (k <= 0) { this.warn(t.line, `Line ${t.line}: \\end{${env}} has no matching \\begin{${env}}.`, 'end:' + env); return; }
      const node = this.stack[k];
      if (node.endToks) {  // custom environment: run its end code, then close
        const toks = node.endToks; node.endToks = null;
        r.push([{ t: 'end', fn: () => { this.stack.length = k; this.st = this.saved.pop() || this.st; } }]);
        r.push(toks);
        return;
      }
      if (node.kind === 'table') { const last = node.rows.at(-1); if (last && last.ended !== true && !last.kids.some(td => td.kids.length)) { node.kids.pop(); node.rows.pop(); } }
      this.stack.length = k;
      this.st = this.saved.pop() || this.st;
    }
  }

  const textArg = (patch) => function (t, r) { this.styled(r.arg(), patch, r); };
  const decl = (patch) => function () { Object.assign(this.st, patch); };
  const skipArgs = (n, opt = 0) => function (t, r) { for (let k = 0; k < opt; k++) r.opt(); for (let k = 0; k < n; k++) r.arg(); };

  const BUILTIN = {
    documentclass(t, r) { const o = r.opt(); r.arg(); const m = /(10|11|12)pt/.exec(o ? plain(o) : ''); this.base = m ? +m[1] : 10; },
    usepackage: skipArgs(1, 1), RequirePackage: skipArgs(1, 1), input: skipArgs(1), include: skipArgs(1),
    pagestyle: skipArgs(1), thispagestyle: skipArgs(1), linespread: skipArgs(1),  // spacing comes from TeX.fit() in the preview fancyhf: skipArgs(1), fancyfoot: skipArgs(1, 1), fancyhead: skipArgs(1, 1),
    addtolength: skipArgs(2), setlength: skipArgs(2), urlstyle: skipArgs(1), titleformat(t, r) { r.arg(); r.opt(); for (let k = 0; k < 4; k++) r.arg(); r.opt(); },
    titlespacing(t, r) { if (r.peek()?.t === 'cs' && r.peek().v === '*') r.next(); for (let k = 0; k < 4; k++) r.arg(); r.opt(); },
    setlist: skipArgs(1, 1), geometry: skipArgs(1), hypersetup: skipArgs(1), pdfgentounicode() { const s = this.reader; s.skipSpace(); if (s.peek()?.t === 'txt' && s.peek().v.startsWith('=')) s.next(); },
    raggedbottom() {}, raggedright() {}, centering() {}, noindent() {}, indent() {}, par() { if (this.cur.inl) this.item({ t: 'pbr' }); },
    maketitle() {}, protect() {}, relax() {}, nopagebreak() {}, smallskip() { this.item({ t: 'vs', pt: 3 }); },
    medskip() { this.item({ t: 'vs', pt: 6 }); }, bigskip() { this.item({ t: 'vs', pt: 12 }); }, hline() {}, toprule() {}, midrule() {},
    bottomrule() {}, cline: skipArgs(1), titlerule() { this.item({ t: 'rule' }); }, hrule() { this.item({ t: 'rule' }); },
    newcommand(t) { this.define(t, 'new'); }, renewcommand(t) { this.define(t, 'renew'); }, providecommand(t) { this.define(t, 'provide'); },
    DeclareRobustCommand(t) { this.define(t, 'new'); }, def(t) { this.defTeX(t); }, let(t, r) { const a = r.next(); r.skipSpace(); if (r.peek()?.t === 'txt' && r.peek().v === '=') r.next(); const b = r.next(); if (a?.t === 'cs' && b?.t === 'cs') this.macros[a.v] = this.macros[b.v] || { n: 0, body: [b] }; },
    newenvironment(t, r) { const name = plain(r.arg()); const n = r.opt(); r.opt(); const begin = r.arg(), end = r.arg(); this.envs[name] = { n: n ? +plain(n) : 0, begin, end }; },
    renewenvironment(t, r) { BUILTIN.newenvironment.call(this, t, r); },
    definecolor(t, r) {
      const name = plain(r.arg()), model = plain(r.arg()), v = plain(r.arg());
      let hex = '';
      if (/^html$/i.test(model)) hex = '#' + v.replace(/[^0-9a-f]/gi, '').slice(0, 6);
      else if (model === 'RGB') hex = '#' + v.split(',').map(x => (+x).toString(16).padStart(2, '0')).join('');
      else if (model === 'rgb') hex = '#' + v.split(',').map(x => Math.round(+x * 255).toString(16).padStart(2, '0')).join('');
      else if (model === 'gray') hex = '#' + Math.round(+v * 255).toString(16).padStart(2, '0').repeat(3);
      if (/^#[0-9a-f]{6}$/i.test(hex)) this.colors[name] = hex;
    },
    begin(t) { this.begin(t); }, end(t) { this.end(t); },
    item(t, r) {
      const o = r.opt();
      const k = this.stack.findLastIndex(n => n.kind === 'list');
      if (k < 0) { this.warn(t.line, `Line ${t.line}: \\item outside a list (itemize).`, 'item'); return; }
      this.stack.length = k + 1;
      this.open(block('li', o ? 'custom' : '', '', 'li'));
      if (o) this.styled([...o, { t: 'txt', v: ' ' }], {}, r);  // \item[label]: the label starts the line
    },
    section(t, r) { this.heading(t, r, 'tex-sec'); }, subsection(t, r) { this.heading(t, r, 'tex-subsec'); },
    subsubsection(t, r) { this.heading(t, r, 'tex-subsubsec'); }, paragraph(t, r) { this.heading(t, r, 'tex-para'); },
    textbf: textArg({ b: true }), textit: textArg({ i: true }), emph: textArg({ i: true }), textsl: textArg({ i: true }),
    textsc: textArg({ sc: true }), texttt: textArg({ tt: true }), textsf: textArg({ sf: true }), textrm: textArg({ tt: false, sf: false }),
    textup: textArg({ i: false }), textmd: textArg({ b: false }), textnormal: textArg({ b: false, i: false, sc: false, tt: false, sf: false }),
    underline: textArg({ u: true }), uline: textArg({ u: true }), text: textArg({ math: false }), mathrm: textArg({}), mathbf: textArg({ b: true }),
    mathit: textArg({ i: true }), mbox: textArg({}), hbox: textArg({}), vcenter: textArg({}), fbox: textArg({}), makebox(t, r) { r.opt(); r.opt(); this.styled(r.arg(), {}, r); },
    parbox(t, r) { r.opt(); r.arg(); this.styled(r.arg(), {}, r); }, raisebox(t, r) { r.arg(); r.opt(); r.opt(); this.styled(r.arg(), {}, r); },
    bfseries: decl({ b: true }), itshape: decl({ i: true }), em: decl({ i: true }), slshape: decl({ i: true }), scshape: decl({ sc: true }),
    upshape: decl({ i: false }), mdseries: decl({ b: false }), ttfamily: decl({ tt: true }), sffamily: decl({ sf: true }),
    rmfamily: decl({ tt: false, sf: false }), normalfont: decl({ b: false, i: false, sc: false, tt: false, sf: false }),
    bf: decl({ b: true }), it: decl({ i: true }), sc: decl({ sc: true }), tt: decl({ tt: true }),
    color(t, r) { r.opt(); const c = this.colors[plain(r.arg())]; if (c) this.st.color = c; },
    textcolor(t, r) { r.opt(); const c = this.colors[plain(r.arg())]; this.styled(r.arg(), c ? { color: c } : {}, r); },
    colorbox(t, r) { r.opt(); r.arg(); this.styled(r.arg(), {}, r); },
    href(t, r) { const url = SAFE_URL(plain(r.arg()).replace(/\\/g, '')); this.styled(r.arg(), { href: url }, r); },
    url(t, r) { const u = plain(r.arg()).replace(/\\/g, ''); this.push(); Object.assign(this.st, { href: SAFE_URL(u), tt: false }); this.text(u); this.pop(); },
    vspace(t, r) { if (r.peek()?.t === 'cs' && r.peek().v === '*') r.next(); const v = len2pt(plain(r.arg()), this.pt()); if (v > 0) this.item({ t: 'vs', pt: v }); },
    hspace(t, r) { if (r.peek()?.t === 'cs' && r.peek().v === '*') r.next(); const v = len2pt(plain(r.arg()), this.pt()); if (v > 0) this.item({ t: 'hs', pt: v }); },
    hfill() { this.item({ t: 'hfill' }); }, hfil() { this.item({ t: 'hfill' }); }, dotfill() { this.item({ t: 'hfill' }); },
    extracolsep: skipArgs(1), newline() { this.item({ t: 'br', pt: 0 }); }, linebreak(t, r) { r.opt(); this.item({ t: 'br', pt: 0 }); },
    newpage() { this.item({ t: 'page' }); }, clearpage() { this.item({ t: 'page' }); }, pagebreak(t, r) { r.opt(); this.item({ t: 'page' }); },
    footnote(t, r) { r.opt(); r.arg(); }, label: skipArgs(1), ref: skipArgs(1), cite: skipArgs(1, 1), vfill() {},
    includegraphics(t, r) { r.opt(); r.arg(); this.warn(t.line, `Line ${t.line}: images aren't shown in the preview.`, 'img'); },
    multicolumn(t, r) { r.arg(); r.arg(); this.styled(r.arg(), {}, r); },
    hyphenation: skipArgs(1), selectlanguage: skipArgs(1), setcounter: skipArgs(2), addtocounter: skipArgs(2),
  };

  Interp.prototype.heading = function (t, r, cls) {
    if (r.peek()?.t === 'cs' && r.peek().v === '*') r.next();
    r.opt();
    const title = r.arg();
    if (!this.body) return;
    // headings sit at the top level (or in a custom environment / minipage); close anything left open
    while (this.stack.length > 1 && this.stack.at(-1).kind !== 'env') {
      const n = this.stack.pop();
      if (n.env) this.warn(t.line, `Line ${t.line}: \\${t.v} inside an unclosed ${n.env}. Add \\end{${n.env}} before it.`, 'secenv');
    }
    const h = block(cls === 'tex-sec' ? 'h2' : 'h3', cls, '', 'heading');
    h.title = plain(title);
    this.open(h);
    const patch = cls === 'tex-sec' ? { sc: true, size: 5, b: false, i: false } : { b: true, size: cls === 'tex-subsec' ? 5 : 4 };
    r.push([{ t: 'end', fn: () => { this.close('heading'); } }, { t: 'pop' }]);
    r.push(title);
    r.push([{ t: 'patch', v: patch }]);
  };

  /* ---------------------------------------------------------------- serialize */
  function runHTML(it, base, blockSize) {
    const st = it.st, cls = [];
    if (st.b) cls.push('b'); if (st.i) cls.push('i'); if (st.sc) cls.push('sc'); if (st.tt) cls.push('tt'); if (st.sf) cls.push('sf');
    if (st.u) cls.push('u'); if (st.logo) cls.push('logo');
    const style = [];
    if (st.size !== blockSize) style.push(`font-size:${SIZES[base][st.size]}pt`);
    if (st.color) style.push(`color:${st.color}`);
    // Small caps are drawn as real capitals at a smaller size (not the font's smcp glyphs, which PDF text extraction
    // can't map back to letters), so an ATS reads "EDUCATION" rather than "E".
    let text = st.sc && !st.b
      ? it.text.split(/([a-zà-ÿ]+)/).map((x, k) => k % 2 ? `<span class="scl">${H(x)}</span>` : H(x)).join('').replace(/\n/g, '<br>')
      : H(it.text).replace(/\n/g, '<br>');
    if (st.logo) text = text.replace(/LaTeX(2e)?|TeX/g, m => m.startsWith('La') ? `L<sup>a</sup>T<sub>e</sub>X${m.endsWith('2e') ? '2ε' : ''}` : 'T<sub>e</sub>X');
    if (st.sup === '^') text = `<sup>${text}</sup>`; else if (st.sup === '_') text = `<sub>${text}</sub>`;
    const attrs = (cls.length ? ` class="${cls.join(' ')}"` : '') + (style.length ? ` style="${style.join(';')}"` : '');
    if (st.href) return `<a href="${H(st.href)}" target="_blank" rel="noopener"${attrs}>${text}</a>`;
    return attrs ? `<span${attrs}>${text}</span>` : text;
  }

  function inlineHTML(items, base, size) {
    // split into lines at breaks; a line holding \hfill becomes a flex row with its parts pushed apart
    const lines = [[]];
    for (const it of items) { lines.at(-1).push(it); if (it.t === 'br' || it.t === 'pbr') lines.push([]); }
    return lines.map(line => {
      if (!line.some(x => x.t === 'hfill')) return line.map(x => itemHTML(x, base, size)).join('');
      const parts = [[]], tail = [];
      for (const x of line) { if (x.t === 'hfill') parts.push([]); else if (x.t === 'br' || x.t === 'pbr') tail.push(x); else parts.at(-1).push(x); }
      return `<span class="tex-hline">${parts.map(p => `<span>${p.map(x => itemHTML(x, base, size)).join('').trim() || ''}</span>`).join('')}</span>`
        + tail.filter(x => x.t === 'pbr').map(() => '<span class="tex-pbr"></span>').join('');
    }).join('');
  }

  function itemHTML(it, base, size) {
    switch (it.t) {
      case 'run': return runHTML(it, base, size);
      case 'br': return it.pt > 0 ? `<br><span class="tex-vs" style="height:${it.pt.toFixed(1)}pt"></span>` : '<br>';
      case 'pbr': return '<span class="tex-pbr"></span>';
      case 'vs': return `<span class="tex-vs" style="height:${it.pt.toFixed(1)}pt"></span>`;
      case 'hs': return `<span class="tex-hs" style="width:${it.pt.toFixed(1)}pt"></span>`;
      case 'rule': return '<span class="tex-rule"></span>';
      case 'page': return '<span class="tex-page-break"></span>';
      case 'hfill': return ' ';
      default: return '';
    }
  }

  function nodeHTML(n, base) {
    const size = n.size ?? 4;
    let inner = '', pending = [];
    const flush = () => { if (pending.length) { inner += inlineHTML(pending, base, size); pending = []; } };
    for (const k of n.kids) {
      if (k.block) { flush(); inner += nodeHTML(k, base); }
      else pending.push(k);
    }
    flush();
    inner = inner.replace(/^(\s|<br>)+/, '').replace(/(\s|<br>|<span class="tex-pbr"><\/span>)+$/, '');
    if (n.tag === 'table') {
      return `<table class="${n.cls}"${n.style ? ` style="${n.style}"` : ''}><tbody>${inner}</tbody></table>`;
    }
    const style = [n.style, n.tag === 'tr' ? '' : `font-size:${SIZES[base][size]}pt`].filter(Boolean).join(';');
    const attrs = `${n.cls ? ` class="${n.cls}"` : ''}${style ? ` style="${style}"` : ''}${n.title ? ` data-title="${H(n.title)}"` : ''}`;
    return `<${n.tag}${attrs}>${inner}</${n.tag}>`;
  }

  function render(src) {
    const it = new Interp(String(src || '')).run();
    if (it.reader.unclosed) it.warn(it.reader.unclosed, `Line ${it.reader.unclosed}: a { is never closed with }.`, 'open{');
    const html = nodeHTML(it.root, it.base);
    return { html, warnings: it.warnings, base: it.base };
  }

  /* ---------------------------------------------------------------- builder fields -> .tex */
  const esc = s => String(s ?? '').trim()
    .replace(/[\\{}$&#%_^~]/g, c => ({ '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '$': '\\$', '&': '\\&', '#': '\\#',
      '%': '\\%', '_': '\\_', '^': '\\textasciicircum{}', '~': '\\textasciitilde{}' })[c])
    .replace(/\*\*(.+?)\*\*/g, '\\textbf{$1}');  // **bold** in a field
  const lines = s => String(s || '').split('\n').map(x => x.trim().replace(/^[-•*]\s+/, '')).filter(Boolean);
  const dates = (a, b) => [a, b].map(x => esc(x)).filter(Boolean).join(' -- ');
  const linkTeX = raw => {
    const s = raw.trim();
    if (!s) return '';
    if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(s)) return `\\href{mailto:${s}}{\\underline{${esc(s)}}}`;
    if (/^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(s)) {
      const shown = s.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
      const url = /^https?:/i.test(s) ? s : 'https://' + s;
      return `\\href{${url.replace(/[%#\\{}]/g, c => '\\' + c)}}{\\underline{${esc(shown)}}}`;
    }
    return esc(s);
  };

  const PREAMBLE = String.raw`%-------------------------
% Resume in LaTeX, made with OfferOrbit (offerorbit.vercel.app)
% Format: Jake Gutierrez's resume template, MIT licence (github.com/jakegut/resume)
% Compiles on Overleaf as is: New Project > Upload, or paste this into main.tex
%------------------------

\documentclass[a4paper,11pt]{article}

\usepackage{latexsym}
\usepackage[empty]{fullpage}
\usepackage{titlesec}
\usepackage{marvosym}
\usepackage[usenames,dvipsnames]{color}
\usepackage{verbatim}
\usepackage{enumitem}
\usepackage[hidelinks]{hyperref}
\usepackage{fancyhdr}
\usepackage[english]{babel}
\usepackage{tabularx}
\input{glyphtounicode}

\pagestyle{fancy}
\fancyhf{}
\fancyfoot{}
\renewcommand{\headrulewidth}{0pt}
\renewcommand{\footrulewidth}{0pt}

% Adjust margins
\addtolength{\oddsidemargin}{-0.5in}
\addtolength{\evensidemargin}{-0.5in}
\addtolength{\textwidth}{1in}
\addtolength{\topmargin}{-.5in}
\addtolength{\textheight}{1.0in}

\urlstyle{same}

\raggedbottom
\raggedright
\setlength{\tabcolsep}{0in}

% Sections formatting
\titleformat{\section}{
  \vspace{-4pt}\scshape\raggedright\large
}{}{0em}{}[\color{black}\titlerule \vspace{-5pt}]

% Ensure that generated PDF is machine readable/ATS parsable
\pdfgentounicode=1

%-------------------------
% Custom commands
\newcommand{\resumeItem}[1]{
  \item\small{
    {#1 \vspace{-2pt}}
  }
}

\newcommand{\resumeSubheading}[4]{
  \vspace{-2pt}\item
    \begin{tabular*}{0.97\textwidth}[t]{l@{\extracolsep{\fill}}r}
      \textbf{#1} & #2 \\
      \textit{\small#3} & \textit{\small #4} \\
    \end{tabular*}\vspace{-7pt}
}

\newcommand{\resumeProjectHeading}[2]{
    \item
    \begin{tabular*}{0.97\textwidth}{l@{\extracolsep{\fill}}r}
      \small#1 & #2 \\
    \end{tabular*}\vspace{-7pt}
}

\newcommand{\resumeSubItem}[1]{\resumeItem{#1}\vspace{-4pt}}

\renewcommand\labelitemii{$\vcenter{\hbox{\tiny$\bullet$}}$}

\newcommand{\resumeSubHeadingListStart}{\begin{itemize}[leftmargin=0.15in, label={}]}
\newcommand{\resumeSubHeadingListEnd}{\end{itemize}}
\newcommand{\resumeItemListStart}{\begin{itemize}}
\newcommand{\resumeItemListEnd}{\end{itemize}\vspace{-5pt}}

%-------------------------------------------
%%%%%%  RESUME STARTS HERE  %%%%%%%%%%%%%%%%%%%%%%%%%%%%
`;

  function fromResume(R) {
    R = R || {};
    const b = R.basics || {}, out = [PREAMBLE, '\\begin{document}', ''];
    // Spacing chosen by TeX.fit() so the page is exactly full (the preview's dial, as near as LaTeX allows)
    if (R.fit && R.fit.lh && Math.abs(R.fit.lh - 1.22) > 0.005) out.splice(1, 0, `\\linespread{${(R.fit.lh / 1.22).toFixed(3)}}`);
    const contact = [b.phone, b.email, ...(b.links || '').split(/\s*[·|,]\s*|\s{2,}/), b.location].map(x => (x || '').trim()).filter(Boolean);
    out.push('%----------HEADING----------',
      '\\begin{center}',
      `    \\textbf{\\Huge \\scshape ${esc(b.name) || 'Your Name'}} \\\\ \\vspace{1pt}`);
    if ((b.role || '').trim()) out.push(`    \\small ${esc(b.role)} \\\\ \\vspace{1pt}`);
    // The contact line stays one line: a long one is set a size smaller rather than wrapping a link onto its own line
    const contactLen = contact.map(c => c.replace(/^https?:\/\/(www\.)?/i, '')).join(' | ').length;
    if (contact.length) out.push(`    ${contactLen > 108 ? '\\footnotesize' : '\\small'} ${contact.map(linkTeX).join(' $|$ ')}`);
    out.push('\\end{center}', '');

    const has = (arr, ...ks) => (arr || []).filter(x => ks.some(k => (x[k] || '').trim()));
    // A line that starts in **bold** is a sub-heading (a project inside a job): a list item with no bullet.
    const items = s => { const l = lines(s); return l.length ? ['      \\resumeItemListStart', ...l.map(x => /^\*\*/.test(x)
      ? `        \\item[]\\small{${esc(x)}\\vspace{-2pt}}` : `        \\resumeItem{${esc(x)}}`), '      \\resumeItemListEnd'] : []; };

    if ((R.summary || '').trim()) {
      out.push('%-----------SUMMARY-----------', '\\section{Summary}', ' \\begin{itemize}[leftmargin=0.15in, label={}]',
        `    \\small{\\item{${esc(R.summary.replace(/\s*\n\s*/g, ' '))}}}`, ' \\end{itemize}', '');
    }
    const edu = has(R.education, 'school', 'degree');
    if (edu.length) {
      out.push('%-----------EDUCATION-----------', '\\section{Education}', '  \\resumeSubHeadingListStart');
      for (const e of edu) out.push('    \\resumeSubheading', `      {${esc(e.school)}}{${dates(e.start, e.end)}}`, `      {${esc(e.degree)}}{${esc(e.score)}}`);
      out.push('  \\resumeSubHeadingListEnd', '');
    }
    const exp = has(R.experience, 'company', 'role');
    if (exp.length) {
      out.push('%-----------EXPERIENCE-----------', '\\section{Experience}', '  \\resumeSubHeadingListStart', '');
      for (const e of exp) out.push('    \\resumeSubheading', `      {${esc(e.role)}}{${dates(e.start, e.end)}}`, `      {${esc(e.company)}}{${esc(e.location)}}`, ...items(e.bullets), '');
      out.push('  \\resumeSubHeadingListEnd', '');
    }
    const proj = has(R.projects, 'name');
    if (proj.length) {
      out.push('%-----------PROJECTS-----------', '\\section{Projects}', '    \\resumeSubHeadingListStart');
      for (const p of proj) {
        // One line per heading: the stack loses its last items (they're in Technical Skills) until name, stack and
        // link fit about one line, keeping at least two.
        const shownLink = (p.link || '').replace(/^https?:\/\/(www\.)?/i, '');
        let stack = (p.stack || '').split(/\s*,\s*/).filter(Boolean);
        const width = () => p.name.length * 1.15 + stack.join(', ').length + shownLink.length + 4;  // bold is wider
        while (stack.length > 2 && width() > 90) stack.pop();
        const head = `\\textbf{${esc(p.name)}}${stack.length ? ` $|$ \\emph{${esc(stack.join(', '))}}` : ''}`;
        out.push('      \\resumeProjectHeading', `          {${head}}{${p.link ? linkTeX(p.link) : ''}}`, ...items(p.bullets));
      }
      out.push('    \\resumeSubHeadingListEnd', '');
    }
    const sk = (R.skills || []).filter(s => (s.items || '').trim());
    if (sk.length) {
      out.push('%-----------SKILLS-----------', '\\section{Technical Skills}', ' \\begin{itemize}[leftmargin=0.15in, label={}]', '    \\small{\\item{');
      sk.forEach((s, k) => out.push(`     \\textbf{${esc(s.group || 'Skills')}}{: ${esc(s.items)}}${k < sk.length - 1 ? ' \\\\' : ''}`));
      out.push('    }}', ' \\end{itemize}', '');
    }
    // Other sections (certifications, achievements, positions of responsibility...): a heading and its items
    for (const x of (R.extras || []).filter(x => (x.title || '').trim() && lines(x.items).length)) {
      out.push(`%-----------${esc(x.title).toUpperCase()}-----------`, `\\section{${esc(x.title)}}`, '  \\resumeItemListStart',
        ...lines(x.items).map(i => `    \\resumeItem{${esc(i)}}`), '  \\resumeItemListEnd', '');
    }
    out.push('%-------------------------------------------', '\\end{document}', '');
    return out.join('\n');
  }

  /* ---------------------------------------------------------------- one full page
     A resume should fill exactly one A4 page: no spill onto a second, no empty band at the bottom. fit() typesets
     the page off screen and searches one dial, t from -1 (tightest) to +1 (loosest), that moves line height,
     the space around sections and lists, and (a little) the type size together, for the setting where the text
     ends at the bottom margin. Beyond the dial's range it reports how many lines too long or too short the
     content is, so the writer can trim or add, and the dial finishes the job. */
  // Tightest still reads comfortably (past it, the writer trims instead); loosest still looks set, not padded.
  const FIT = { lh: [1.15, 1.22, 1.45], gap: [0.7, 1, 2.1], z: [0.96, 1, 1.05] };
  const at = (r, t) => t < 0 ? r[1] + (r[1] - r[0]) * t : r[1] + (r[2] - r[1]) * t;
  const dial = t => ({ t: +t.toFixed(3), lh: +at(FIT.lh, t).toFixed(3), gap: +at(FIT.gap, t).toFixed(3), z: +at(FIT.z, t).toFixed(3) });
  const fitStyle = f => f ? `--fit-lh:${f.lh};--fit-gap:${f.gap};--fit-z:${f.z}` : '';
  const PAGE_H = 1122.52, MARGIN = 96;  // A4 at 96 dpi; 0.5in top and bottom
  const LINE = 10.95 * 1.22 * 96 / 72;  // one line of body text, in px

  function fit(src) {
    const box = document.createElement('div');
    box.setAttribute('aria-hidden', 'true');
    box.style.cssText = 'position:absolute;left:-10000px;top:0;visibility:hidden;pointer-events:none';
    box.innerHTML = `<div class="tex-page">${render(src).html}</div>`;
    document.body.append(box);
    const pg = box.firstElementChild, body = pg.querySelector('.tex-body');
    const need = PAGE_H - MARGIN;  // the height the text may use
    const h = t => { const f = dial(t); pg.style.cssText = fitStyle(f); return body.getBoundingClientRect().height; };
    let out;
    const lo = h(-1), hi = h(1), base = h(0);
    if (lo > need + 1) out = { ...dial(-1), status: 'long', lines: Math.ceil((lo - need) / LINE), over: lo - need };
    else if (hi < need - LINE * 0.6) out = { ...dial(1), status: 'short', lines: Math.floor((need - hi) / LINE), over: hi - need };
    else {
      let a = -1, b = 1;  // height grows with t: find the largest t whose text still fits
      for (let k = 0; k < 18; k++) { const m = (a + b) / 2; if (h(m) <= need) a = m; else b = m; }
      out = { ...dial(a), status: 'ok', lines: 0, over: h(a) - need };
      // Fits, but only near the tightest spacing: a cleaner page cuts a line or two instead ("tight", with how many
      // lines to lose to fit at comfortable spacing). Callers may trim or accept it.
      if (a < -0.55) out = { ...out, status: 'tight', lines: Math.max(1, Math.ceil((h(-0.3) - need) / LINE)) };
    }
    out.natural = Math.round((base - need) / LINE);  // lines over (+) or under (-) one page at the default spacing
    box.remove();
    return out;
  }

  const page = (src, f) => `<div class="tex-page"${f ? ` style="${fitStyle(f)}"` : ''}>${render(src).html}</div>`;

  window.TeX = { render, fromResume, page, tokenize, fit, fitStyle };
})();
