"""Geometry for the OfferOrbit mark, written as exact filled paths (no masks, no strokes) so the SVGs import cleanly
into Figma, Illustrator or Canva and render the same everywhere.

Coordinates are SVG (y down). Angles are maths angles: degrees, counter-clockwise from +x.
"""
import math

INK, PAPER, NIGHT, NIGHT_INK, ACC, WHITE = '#0c0d11', '#f4f3ef', '#07080c', '#f3f4f7', '#3b5bff', '#ffffff'


def f(v):
    """A number for path data: three decimals at most, no trailing zeros."""
    s = f'{v:.3f}'.rstrip('0').rstrip('.')
    return '0' if s in ('-0', '') else s


def pt(cx, cy, rad, ang):
    a = math.radians(ang)
    return (cx + rad * math.cos(a), cy - rad * math.sin(a))


def _cross(c, p, q):
    """z of (p-c) x (q-c) on screen; > 0 means p->q turns clockwise on screen (SVG sweep-flag 1)."""
    return (p[0] - c[0]) * (q[1] - c[1]) - (p[1] - c[1]) * (q[0] - c[0])


def circle_path(cx, cy, r):
    return f'M{f(cx - r)} {f(cy)}a{f(r)} {f(r)} 0 1 0 {f(2 * r)} 0a{f(r)} {f(r)} 0 1 0 {f(-2 * r)} 0Z'


def bitten_ring(cx, cy, R, w, theta, k):
    """The orbit: a ring of centre-line radius R and width w, with a round bite of radius k taken out, centred on the
    centre-line at angle theta. One closed path, a C with concave round ends."""
    ro, ri = R + w / 2, R - w / 2
    S = pt(cx, cy, R, theta)
    phio = math.degrees(math.acos((ro * ro + R * R - k * k) / (2 * ro * R)))
    phii = math.degrees(math.acos((ri * ri + R * R - k * k) / (2 * ri * R)))
    O1, O2 = pt(cx, cy, ro, theta + phio), pt(cx, cy, ro, theta - phio)
    I1, I2 = pt(cx, cy, ri, theta + phii), pt(cx, cy, ri, theta - phii)
    s1 = 1 if _cross(S, O2, I2) > 0 else 0
    s2 = 1 if _cross(S, I1, O1) > 0 else 0
    return (f'M{f(O1[0])} {f(O1[1])}'
            f'A{f(ro)} {f(ro)} 0 1 0 {f(O2[0])} {f(O2[1])}'      # outer edge, the long way round
            f'A{f(k)} {f(k)} 0 0 {s1} {f(I2[0])} {f(I2[1])}'      # the bite
            f'A{f(ri)} {f(ri)} 0 1 1 {f(I1[0])} {f(I1[1])}'       # inner edge, back the long way
            f'A{f(k)} {f(k)} 0 0 {s2} {f(O1[0])} {f(O1[1])}Z')    # the bite
