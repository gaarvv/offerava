"""The OfferOrbit wordmark: Geist (SIL Open Font Licence, the site's own typeface) at a chosen weight, shaped with
HarfBuzz so Geist's kerning and ff ligature apply, outlined to paths. The i's square dot is replaced by a round one,
returned separately so it can take the accent colour."""
import io
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

FONT = Path(__file__).resolve().parents[2] / 'static' / 'fonts' / 'geist-latin.woff2'
_cache = {}


def instance(weight):
    """Geist at one weight, as (TTFont, raw bytes)."""
    if weight not in _cache:
        ft = instancer.instantiateVariableFont(TTFont(FONT), {'wght': weight})
        buf = io.BytesIO(); ft.flavor = None; ft.save(buf)
        _cache[weight] = (TTFont(io.BytesIO(buf.getvalue())), buf.getvalue())
    return _cache[weight]


def shape(text, weight, features):
    ft, data = instance(weight)
    font = hb.Font(hb.Face(data))
    b = hb.Buffer(); b.add_str(text); b.guess_segment_properties()
    hb.shape(font, b, features)
    order = ft.getGlyphOrder()
    return [(order[i.codepoint], p.x_advance, p.x_offset, p.y_offset) for i, p in zip(b.glyph_infos, b.glyph_positions)]


def glyph_d(ft, name, dx, dy, scale, baseline, x0):
    gs = ft.getGlyphSet()
    sp = SVGPathPen(gs, ntos=lambda v: f'{v:.2f}'.rstrip('0').rstrip('.'))
    # font units are y-up, SVG is y-down: x' = x0 + (x + dx) * s, y' = baseline - (y + dy) * s
    gs[name].draw(TransformPen(sp, (scale, 0, 0, -scale, x0 + dx * scale, baseline - dy * scale)))
    return sp.getCommands()


def bounds(ft, name):
    gs = ft.getGlyphSet(); bp = BoundsPen(gs); gs[name].draw(bp); return bp.bounds


def build(text='OfferOrbit', weight=600, tracking=0, liga=True, tittle=None, tittle_cy=None, size=100.0, x0=0.0):
    """Outlines `text` with its cap height = `size` px, cap line at y = 0 and baseline at y = size.

    tracking: font units added between glyphs. tittle: None keeps the font's i dot; a diameter (font units) draws a
    round one instead, centred over the stem at height tittle_cy. Returns dict(d, dots=[(cx, cy, r)], width)."""
    ft, _ = instance(weight)
    s = size / ft['OS/2'].sCapHeight
    run = shape(text, weight, {'kern': True, 'liga': liga})
    x = 0.0; parts = []; dots = []
    for idx, (name, adv, xo, yo) in enumerate(run):
        if name == 'i' and tittle:
            parts.append(glyph_d(ft, 'dotlessi', x + xo, yo, s, size, x0))
            sx0, _, sx1, _ = bounds(ft, 'dotlessi')
            r = tittle / 2
            cy = tittle_cy if tittle_cy is not None else bounds(ft, 'uni0307')[3] - r
            dots.append((x0 + ((sx0 + sx1) / 2 + x + xo) * s, size - cy * s, r * s))
        else:
            parts.append(glyph_d(ft, name, x + xo, yo, s, size, x0))
        x += adv + (tracking if idx < len(run) - 1 else 0)
    return dict(d=''.join(parts), dots=dots, width=x * s)
