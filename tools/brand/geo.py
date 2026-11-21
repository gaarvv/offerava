"""Geometry for the OfferOrbit mark: a planet with a tilted ring that passes behind it at the top and in front of it at
the bottom, with clear gaps where the two cross. Built with path booleans (skia-pathops) and written out as plain
filled paths, so the SVGs import cleanly into Figma, Illustrator or Canva.

Coordinates are SVG (y down). A negative tilt raises the ring's right end: up and to the right.
"""
import math

import pathops
from fontTools.pens.svgPathPen import SVGPathPen

INK, PAPER, NIGHT, NIGHT_INK, ACC, WHITE = '#0c0d11', '#f4f3ef', '#07080c', '#f3f4f7', '#3b5bff', '#ffffff'
_K = 0.5522847498307936  # cubic Bezier constant for a quarter circle


def _rot(x, y, cx, cy, deg):
    t = math.radians(deg)
    return cx + math.cos(t) * x - math.sin(t) * y, cy + math.sin(t) * x + math.cos(t) * y


def ellipse(cx, cy, rx, ry, deg=0.0):
    pts = [(rx, 0), (rx, ry * _K), (rx * _K, ry), (0, ry), (-rx * _K, ry), (-rx, ry * _K), (-rx, 0), (-rx, -ry * _K),
           (-rx * _K, -ry), (0, -ry), (rx * _K, -ry), (rx, -ry * _K), (rx, 0)]
    P = [_rot(x, y, cx, cy, deg) for x, y in pts]
    p = pathops.Path()
    p.moveTo(*P[0])
    for i in range(1, 13, 3):
        p.cubicTo(*P[i], *P[i + 1], *P[i + 2])
    p.close()
    return p


def rect(x0, y0, x1, y1, r=0.0):
    """A rectangle, with round corners of radius r."""
    if not r:
        p = pathops.Path(); p.moveTo(x0, y0); p.lineTo(x1, y0); p.lineTo(x1, y1); p.lineTo(x0, y1); p.close(); return p
    k = r * (1 - _K)
    p = pathops.Path()
    p.moveTo(x0 + r, y0); p.lineTo(x1 - r, y0); p.cubicTo(x1 - k, y0, x1, y0 + k, x1, y0 + r)
    p.lineTo(x1, y1 - r); p.cubicTo(x1, y1 - k, x1 - k, y1, x1 - r, y1)
    p.lineTo(x0 + r, y1); p.cubicTo(x0 + k, y1, x0, y1 - k, x0, y1 - r)
    p.lineTo(x0, y0 + r); p.cubicTo(x0, y0 + k, x0 + k, y0, x0 + r, y0)
    p.close()
    return p


def _half(cx, cy, deg, front, big=1e5):
    """The half of the plane in front of (below) or behind (above) the ring's long axis."""
    y0, y1 = (0, big) if front else (-big, 0)
    p = pathops.Path()
    pts = [_rot(x, y, cx, cy, deg) for x, y in ((-big, y0), (big, y0), (big, y1), (-big, y1))]
    p.moveTo(*pts[0])
    for q in pts[1:]:
        p.lineTo(*q)
    p.close()
    return p


def _band(cx, cy, a, b, w, deg):
    return pathops.op(ellipse(cx, cy, a + w / 2, b + w / 2, deg), ellipse(cx, cy, a - w / 2, b - w / 2, deg),
                      pathops.PathOp.DIFFERENCE)


def planet_mark(cx, cy, s=1.0, rp=100.0, a=162.0, b=46.0, w=30.0, gap=16.0, deg=-25.0):
    """The mark centred on the planet at (cx, cy), scaled by s. Returns (planet, ring) paths.

    rp: planet radius. a, b: the ring's centre-line semi-axes. w: ring width. gap: clearance at each crossing."""
    rp, a, b, w, gap = rp * s, a * s, b * s, w * s, gap * s
    I, D, U = pathops.PathOp.INTERSECTION, pathops.PathOp.DIFFERENCE, pathops.PathOp.UNION
    band = _band(cx, cy, a, b, w, deg)
    front = pathops.op(band, _half(cx, cy, deg, True), I)
    back = pathops.op(band, _half(cx, cy, deg, False), I)
    clear_front = pathops.op(_band(cx, cy, a, b, w + 2 * gap, deg), _half(cx, cy, deg, True), I)
    planet = pathops.op(ellipse(cx, cy, rp, rp), clear_front, D)                 # the ring passes in front: cut a gap
    ring = pathops.op(pathops.op(back, ellipse(cx, cy, rp + gap, rp + gap), D), front, U)   # and behind: hide it
    return planet, ring


def bounds(*paths):
    bs = [p.bounds for p in paths]
    return min(b[0] for b in bs), min(b[1] for b in bs), max(b[2] for b in bs), max(b[3] for b in bs)


def to_d(path):
    sp = SVGPathPen(None, ntos=lambda v: f'{v:.2f}'.rstrip('0').rstrip('.') or '0')
    path.draw(sp)
    return sp.getCommands()


def f(v):
    s = f'{v:.2f}'.rstrip('0').rstrip('.')
    return '0' if s in ('-0', '') else s
