"""Builds the OfferOrbit logo kit's SVG masters into static/brand/ (run render.py afterwards for the PNGs).

The mark is a blue planet with a tilted ring: the ring passes behind the planet at the top and in front of it at the
bottom, rising to the right. Proportions (planet radius = 100): ring centre-line 162 x 46, ring width 30, a 16 gap at
each crossing, tilted 25 degrees. The name is Unbounded SemiBold, outlined.

    python tools/brand/build.py
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from geo import ACC, INK, NIGHT, NIGHT_INK, PAPER, WHITE, bounds, f, planet_mark, rect, to_d  # noqa: E402
from wordmark import outline  # noqa: E402

OUT = Path(__file__).resolve().parents[2] / 'static' / 'brand'

MARK = dict(rp=100.0, a=162.0, b=46.0, w=30.0, gap=16.0, deg=-25.0)
SMALL = dict(MARK, w=40.0, gap=22.0)       # the mark alone at 24px and below: a heavier ring, wider gaps
WM = dict(weight=600, tracking=-15)        # Unbounded SemiBold, -0.015em
CAP = 100.0                                # the name's cap height in the lockups
RATIO = 1.5                                # planet diameter = 1.5 x cap height
GAP = 0.32                                 # mark to name = 0.32 x planet diameter

SCHEMES = {                                # suffix: (ring and name, planet)
    '': (INK, ACC),                        # colour, for light grounds
    '-reversed': (NIGHT_INK, ACC),         # colour, for dark grounds
    '-ink': (INK, INK),                    # one colour
    '-white': (WHITE, WHITE),              # one colour, knocked out
}


def mark_size(kw=MARK):
    x0, y0, x1, y1 = bounds(*planet_mark(0, 0, 1.0, **kw))
    return x1 - x0, y1 - y0                # centred on the planet, so the box is symmetric


def mark_paths(cx, cy, s, ring, planet, kw=MARK):
    p, r = planet_mark(cx, cy, s, **kw)
    return [(to_d(p), planet), (to_d(r), ring)]


def svg_doc(paths, w, h, vb=None):
    body = ''.join(f'<path d="{d}" fill="{c}"/>' for d, c in paths)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb or f"0 0 {f(w)} {f(h)}"}" width="{f(w)}" height="{f(h)}" '
            f'role="img" aria-label="OfferOrbit"><title>OfferOrbit</title>{body}</svg>\n')


def tile(bg, ring, planet, size=1024, width=.68, radius=0.0, kw=MARK):
    """A square tile with the mark centred, `width` of the tile wide. radius > 0 rounds the corners (as a share)."""
    mw, _ = mark_size(kw)
    s = size * width / mw
    ground = to_d(rect(0, 0, size, size, size * radius))
    return svg_doc([(ground, bg)] + mark_paths(size / 2, size / 2, s, ring, planet, kw), size, size)


def main():
    (OUT / 'svg').mkdir(parents=True, exist_ok=True)
    files = {}
    mw, mh = mark_size()

    # the mark
    for suf, (ring, planet) in SCHEMES.items():
        files[f'svg/offerorbit-mark{suf}.svg'] = svg_doc(mark_paths(mw / 2, mh / 2, 1.0, ring, planet), mw, mh)
    sw_, sh_ = mark_size(SMALL)
    for suf in ('', '-reversed'):
        ring, planet = SCHEMES[suf]
        files[f'svg/offerorbit-mark-small{suf}.svg'] = svg_doc(mark_paths(sw_ / 2, sh_ / 2, 1.0, ring, planet, SMALL), sw_, sh_)

    # the name alone, in its ink box
    ink = outline(cap=CAP, **WM)['ink']
    for suf, (col, _) in SCHEMES.items():
        w = outline(cap=CAP, x0=-ink[0], y0=-ink[1], **WM)
        files[f'svg/offerorbit-wordmark{suf}.svg'] = svg_doc([(w['d'], col)], ink[2] - ink[0], ink[3] - ink[1])

    # the logo: mark, gap, name, the name centred on the planet
    s = RATIO * CAP / (2 * MARK['rp'])
    lw, lh = mw * s, mh * s
    x_name = lw + GAP * 2 * MARK['rp'] * s
    for suf, (ring, planet) in SCHEMES.items():
        w = outline(cap=CAP, x0=x_name - ink[0], y0=(lh - CAP) / 2, **WM)
        files[f'svg/offerorbit-logo{suf}.svg'] = svg_doc(mark_paths(lw / 2, lh / 2, s, ring, planet) + [(w['d'], ring)],
                                                         w['ink'][2], lh)

    # stacked: the mark half the name's width, over it
    nw = ink[2] - ink[0]
    ss = nw * .5 / mw
    smw, smh = mw * ss, mh * ss
    top_name = smh + .3 * 2 * MARK['rp'] * ss
    for suf, (ring, planet) in SCHEMES.items():
        w = outline(cap=CAP, x0=-ink[0], y0=top_name - ink[1], **WM)
        files[f'svg/offerorbit-logo-stacked{suf}.svg'] = svg_doc(
            mark_paths(nw / 2, smh / 2, ss, ring, planet) + [(w['d'], ring)], nw, w['ink'][3])

    # app icons (full-bleed squares: the OS rounds them), a maskable icon, avatars, and a rounded tile for favicon.ico
    files['svg/offerorbit-app-icon.svg'] = tile(NIGHT, NIGHT_INK, ACC)
    files['svg/offerorbit-app-icon-blue.svg'] = tile(ACC, WHITE, WHITE)
    files['svg/offerorbit-app-icon-paper.svg'] = tile(PAPER, INK, ACC)
    files['svg/offerorbit-icon-maskable.svg'] = tile(NIGHT, NIGHT_INK, ACC, width=.56)      # inside Android's safe circle
    files['svg/offerorbit-avatar.svg'] = tile(NIGHT, NIGHT_INK, ACC, width=.6)              # shown as a circle
    files['svg/offerorbit-avatar-blue.svg'] = tile(ACC, WHITE, WHITE, width=.6)
    files['svg/offerorbit-icon-small.svg'] = tile(NIGHT, NIGHT_INK, ACC, size=48, width=.84, radius=.22, kw=SMALL)

    # the favicon: the small cut on a transparent square; the ring is Ink on light tabs and Night Ink on dark ones
    side = sw_ * 1.04
    (pd, _), (rd, _) = mark_paths(side / 2, side / 2, 1.0, None, None, SMALL)
    files['favicon.svg'] = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {f(side)} {f(side)}">'
                            f'<style>.r{{fill:{INK}}}@media (prefers-color-scheme:dark){{.r{{fill:{NIGHT_INK}}}}}</style>'
                            f'<path fill="{ACC}" d="{pd}"/><path class="r" d="{rd}"/></svg>\n')

    for rel, text in files.items():
        (OUT / rel).write_text(text)
    print(f'{len(files)} SVG files in {OUT}')


if __name__ == '__main__':
    main()
