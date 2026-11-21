# Logo kit generator

Builds everything in `static/brand/` from numbers, so the logo can change in one place.

```
pip install fonttools brotli uharfbuzz skia-pathops pillow
python tools/brand/build.py     # SVG masters and favicon.svg
python tools/brand/render.py    # PNGs, favicon.ico and og-image.png (needs Node with Playwright)
cp static/brand/png/og-image.png static/og.png    # the link preview the site serves
```

| File | What it holds |
|---|---|
| `geo.py` | The planet and its ring: path booleans for the over-and-under, written out as filled paths |
| `wordmark.py` | Unbounded shaped with HarfBuzz (kerning, the ff ligature) and outlined |
| `build.py` | The proportions: `MARK` (planet, ring, gaps, tilt), `SMALL` (the cut for 24px and below), `WM` (weight, tracking), `RATIO` and `GAP` (the lockup) |
| `render.py`, `render.js`, `og.html` | Rasterising, and the 1200 x 630 link preview |
| `fonts/` | Unbounded (SIL Open Font License 1.1, `OFL-Unbounded.txt`) |

The site's nav and footer use the logo as an SVG symbol (`#oo-logo` in `static/index.html`), and the SEO pages read
`static/brand/svg/offerorbit-logo.svg` (`growth.py`). After changing the logo, paste the new paths into the symbol.
The usage guide is `static/brand/README.md`.
