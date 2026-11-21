"""Builds the OfferOrbit logo kit's SVG masters into static/brand/ (run render.py afterwards for the PNGs).

The mark, measured in u (the orbit's stroke):
  orbit: outer diameter 6u, counter 4u, stroke 1u
  satellite: diameter 2u, centred on the orbit's centre line at 45 degrees, with u/3 clear around it
Masters use u = 24, so the mark is a 144 x 144 square.

    python tools/brand/build.py
"""
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from geo import ACC, INK, NIGHT, NIGHT_INK, PAPER, WHITE, bitten_ring, circle_path, f, pt  # noqa: E402
from wordmark import build  # noqa: E402

OUT = Path(__file__).resolve().parents[2] / 'static' / 'brand'

U = 24.0                       # the orbit's stroke in the masters
D = 6 * U                      # the mark: 144 x 144
WM = dict(weight=600, tracking=-20, tittle=150, tittle_cy=656)   # Geist SemiBold, -0.02em, round dot (font units)
CAP = 111.0                    # cap height in the lockup, so the mark is 1.3x the cap height
NUDGE = .15                    # optical centring in tiles: the satellite pulls the eye up-right, the orbit moves down-left

SCHEMES = {                    # suffix: (orbit and name, satellite and dot)
    '': (INK, ACC),            # colour, for light grounds
    '-reversed': (NIGHT_INK, ACC),
    '-ink': (INK, INK),        # one colour
    '-white': (WHITE, WHITE),  # one colour, knocked out
}


def mark_paths(cx, cy, u, ring, sat, small=False):
    """[(d, fill)] for the mark centred at (cx, cy). small=True is the cut for the mark alone at 24px and below:
    orbit and satellite 20% heavier, a wider gap."""
    if small:
        dm = 6 * u; w = .2 * dm; R = dm / 2 - w / 2; r = .2 * dm; k = r + dm / 11
    else:
        w = u; R = 2.5 * u; r = u; k = u + u / 3
    S = pt(cx, cy, R, 45)
    return [(bitten_ring(cx, cy, R, w, 45, k), ring), (circle_path(S[0], S[1], r), sat)]


def translate_d(d, dx, dy):
    """Shifts absolute path data (M/L/H/V/Q/C/Z, as SVGPathPen writes it) by (dx, dy)."""
    out, nums, cmd = [], [], None

    def flush():
        if cmd in ('M', 'L', 'Q', 'C'):
            pts = [(float(nums[i]) + dx, float(nums[i + 1]) + dy) for i in range(0, len(nums), 2)]
            out.append(cmd + ' '.join(f'{f(x)} {f(y)}' for x, y in pts))
        elif cmd == 'H': out.append('H' + ' '.join(f(float(n) + dx) for n in nums))
        elif cmd == 'V': out.append('V' + ' '.join(f(float(n) + dy) for n in nums))
        elif cmd == 'Z': out.append('Z')
        elif cmd is not None: raise ValueError(f'unexpected path command {cmd}')

    for t in re.findall(r'[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?', d):
        if t.isalpha():
            flush(); cmd, nums = t, []
        else:
            nums.append(t)
    flush()
    return ''.join(out)


def wordmark_paths(x0, top, ink, dot):
    w = build(size=CAP, x0=x0, **WM)
    return [(translate_d(w['d'], 0, top), ink)] + [(circle_path(cx, cy + top, r), dot) for cx, cy, r in w['dots']], w


def svg_doc(paths, w, h):
    body = ''.join(f'<path d="{d}" fill="{c}"/>' for d, c in paths)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {f(w)} {f(h)}" width="{f(w)}" height="{f(h)}" '
            f'role="img" aria-label="OfferOrbit"><title>OfferOrbit</title>{body}</svg>\n')


def icon(bg, ring, sat, size=1024, scale=.56):
    """A full-bleed square tile (the OS rounds app icons itself); scale = the orbit's diameter / the tile."""
    u = size * scale / 6; off = NUDGE * u
    return svg_doc([(f'M0 0H{size}V{size}H0Z', bg)] + mark_paths(size / 2 - off, size / 2 + off, u, ring, sat), size, size)


def main():
    (OUT / 'svg').mkdir(parents=True, exist_ok=True)
    files = {}

    # the mark
    for suf, (ring, sat) in SCHEMES.items():
        files[f'svg/offerorbit-mark{suf}.svg'] = svg_doc(mark_paths(D / 2, D / 2, U, ring, sat), D, D)
    files['svg/offerorbit-mark-small.svg'] = svg_doc(mark_paths(D / 2, D / 2, U, INK, ACC, small=True), D, D)
    files['svg/offerorbit-mark-small-reversed.svg'] = svg_doc(mark_paths(D / 2, D / 2, U, NIGHT_INK, ACC, small=True), D, D)

    # the wordmark alone, in a tight box (the O's overshoot and the dot set its top and bottom)
    probe = build(size=CAP, **WM)
    wm_w = probe['width']
    over = 16 / 710 * CAP
    wm_top = -min(min(cy - r for _, cy, r in probe['dots']), -over)
    wm_h = wm_top + CAP + over
    for suf, (ink, dot) in SCHEMES.items():
        files[f'svg/offerorbit-wordmark{suf}.svg'] = svg_doc(wordmark_paths(0, wm_top, ink, dot)[0], wm_w, wm_h)

    # the logo: mark, 2u, then the name, centred on the cap height
    lx = D + 2 * U
    for suf, (ring, sat) in SCHEMES.items():
        files[f'svg/offerorbit-logo{suf}.svg'] = svg_doc(
            mark_paths(D / 2, D / 2, U, ring, sat) + wordmark_paths(lx, (D - CAP) / 2, ring, sat)[0], lx + wm_w, D)

    # stacked: a bigger mark over the name
    sd = 2.6 * CAP; su = sd / 6; sw = max(wm_w, sd); sh = sd + 1.75 * su + wm_top + CAP + over
    for suf, (ring, sat) in SCHEMES.items():
        files[f'svg/offerorbit-logo-stacked{suf}.svg'] = svg_doc(
            mark_paths(sw / 2, sd / 2, su, ring, sat) + wordmark_paths((sw - wm_w) / 2, sd + 1.75 * su + wm_top, ring, sat)[0],
            sw, sh)

    # app icons and avatars
    files['svg/offerorbit-app-icon.svg'] = icon(NIGHT, NIGHT_INK, ACC)
    files['svg/offerorbit-app-icon-blue.svg'] = icon(ACC, WHITE, WHITE)
    files['svg/offerorbit-app-icon-paper.svg'] = icon(PAPER, INK, ACC)
    files['svg/offerorbit-icon-maskable.svg'] = icon(NIGHT, NIGHT_INK, ACC, scale=.5)   # inside Android's safe circle
    files['svg/offerorbit-avatar.svg'] = icon(NIGHT, NIGHT_INK, ACC, scale=.5)          # shown as a circle
    files['svg/offerorbit-avatar-blue.svg'] = icon(ACC, WHITE, WHITE, scale=.5)

    # the favicon: the small cut, Ink on light tabs and Night Ink on dark ones
    ring_d, sat_d = (d for d, _ in mark_paths(D / 2, D / 2, U, None, None, small=True))
    files['favicon.svg'] = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 152 152">'
                            f'<style>.o{{fill:{INK}}}@media (prefers-color-scheme:dark){{.o{{fill:{NIGHT_INK}}}}}</style>'
                            f'<path class="o" d="{ring_d}"/><path fill="{ACC}" d="{sat_d}"/></svg>\n')

    for rel, text in files.items():
        (OUT / rel).write_text(text)
    print(f'{len(files)} SVG files in {OUT}')


if __name__ == '__main__':
    main()
