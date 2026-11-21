"""The OfferOrbit wordmark: Unbounded (SIL Open Font Licence, fonts/OFL-Unbounded.txt) shaped with HarfBuzz so the
font's own kerning and ff ligature apply, then outlined to a single path."""
import io
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

FONT = Path(__file__).resolve().parent / 'fonts' / 'unbounded-latin-wght.woff2'
_cache = {}


def _instance(weight):
    if weight not in _cache:
        ft = instancer.instantiateVariableFont(TTFont(FONT), {'wght': weight})
        buf = io.BytesIO(); ft.flavor = None; ft.save(buf)
        _cache[weight] = (TTFont(io.BytesIO(buf.getvalue())), buf.getvalue())
    return _cache[weight]


def outline(text='OfferOrbit', weight=600, tracking=0, cap=100.0, x0=0.0, y0=0.0):
    """Outlines text with its cap height = cap, cap line at y0 and baseline at y0 + cap.
    tracking is in font units (1/1000 em). Returns dict(d, width, ink=(x0, y0, x1, y1))."""
    ft, data = _instance(weight)
    s = cap / ft['OS/2'].sCapHeight
    font = hb.Font(hb.Face(data))
    buf = hb.Buffer(); buf.add_str(text); buf.guess_segment_properties()
    hb.shape(font, buf, {'kern': True, 'liga': True})
    order, gs = ft.getGlyphOrder(), ft.getGlyphSet()
    pen = SVGPathPen(gs, ntos=lambda v: f'{v:.2f}'.rstrip('0').rstrip('.') or '0')
    x, ink, n = 0.0, [float('inf'), float('inf'), float('-inf'), float('-inf')], len(buf.glyph_infos)
    for i, (gi, gp) in enumerate(zip(buf.glyph_infos, buf.glyph_positions)):
        g = gs[order[gi.codepoint]]
        ox, oy = x0 + (x + gp.x_offset) * s, y0 + cap - gp.y_offset * s
        g.draw(TransformPen(pen, (s, 0, 0, -s, ox, oy)))
        bp = BoundsPen(gs); g.draw(bp)
        if bp.bounds:
            bx0, by0, bx1, by1 = bp.bounds
            ink = [min(ink[0], ox + bx0 * s), min(ink[1], oy - by1 * s), max(ink[2], ox + bx1 * s), max(ink[3], oy - by0 * s)]
        x += gp.x_advance + (tracking if i < n - 1 else 0)
    return dict(d=pen.getCommands(), width=x * s, ink=tuple(ink))
