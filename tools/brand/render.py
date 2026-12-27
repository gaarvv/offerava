"""Renders the logo kit's PNGs, favicon.ico and the link preview image from the SVG masters in static/brand/.

    python tools/brand/build.py && python tools/brand/render.py

Needs Node with Playwright (npm i playwright && npx playwright install chromium) and Pillow.
"""
import json
import re
import subprocess
import tempfile
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BRAND = ROOT / 'static' / 'brand'
SVG, PNG = BRAND / 'svg', BRAND / 'png'


def aspect(svg):
    w, h = map(float, re.search(r'viewBox="0 0 ([\d.]+) ([\d.]+)"', svg.read_text()).groups())
    return h / w


def main():
    PNG.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix='offerava-brand-'))
    jobs = []

    def job(src, out, w, h=None, transparent=True):
        jobs.append(dict(src=str(src), out=str(out), w=round(w), h=round(h or w), transparent=transparent))

    for s in (16, 32, 48):                                   # favicon.ico: the small cut on its tile, at real sizes
        job(SVG / 'offerava-icon-small.svg', tmp / f'fav-{s}.png', s, transparent=False)
    for out, s in (('apple-touch-icon.png', 180), ('icon-192.png', 192), ('icon-512.png', 512),
                   ('offerava-app-icon-1024.png', 1024)):
        job(SVG / 'offerava-app-icon.svg', PNG / out, s, transparent=False)
    job(SVG / 'offerava-app-icon-blue.svg', PNG / 'offerava-app-icon-blue-1024.png', 1024, transparent=False)
    job(SVG / 'offerava-icon-maskable.svg', PNG / 'icon-maskable-512.png', 512, transparent=False)
    job(SVG / 'offerava-avatar.svg', PNG / 'offerava-avatar-1024.png', 1024, transparent=False)
    job(SVG / 'offerava-avatar-blue.svg', PNG / 'offerava-avatar-blue-1024.png', 1024, transparent=False)
    for suf in ('', '-reversed', '-ink', '-white'):
        mark = SVG / f'offerava-mark{suf}.svg'
        job(mark, PNG / f'offerava-mark{suf}.png', 1024, 1024 * aspect(mark))
        logo, stacked = SVG / f'offerava-logo{suf}.svg', SVG / f'offerava-logo-stacked{suf}.svg'
        job(logo, PNG / f'offerava-logo{suf}.png', 1600, 1600 * aspect(logo))
        job(stacked, PNG / f'offerava-logo-stacked{suf}.png', 1200, 1200 * aspect(stacked))

    og = (HERE / 'og.html').read_text()
    og = og.replace('{{FONT_URL}}', (ROOT / 'static' / 'fonts' / 'mona-sans-latin.woff2').as_uri())
    og = og.replace('{{STAMP_JS}}', (ROOT / 'static' / 'stamp.js').read_text())
    og = og.replace('{{LOGO}}', (SVG / 'offerava-logo.svg').read_text().strip())
    (tmp / 'og.html').write_text(og)
    job(tmp / 'og.html', PNG / 'og-image.png', 1200, 630, transparent=False)

    (tmp / 'jobs.json').write_text(json.dumps(jobs))
    subprocess.run(['node', str(HERE / 'render.js'), str(tmp / 'jobs.json')], check=True)

    ims = [Image.open(tmp / f'fav-{s}.png').convert('RGBA') for s in (16, 32, 48)]
    ims[2].save(BRAND / 'favicon.ico', format='ICO', sizes=[(16, 16), (32, 32), (48, 48)], append_images=ims[:2])
    print(f'{len(jobs) - 3} PNGs and favicon.ico in {BRAND}')


if __name__ == '__main__':
    main()
