# Logo kit generator

Builds everything in `static/brand/` from numbers, so the logo can change in one place.

```
pip install fonttools brotli uharfbuzz pillow
python tools/brand/build.py     # SVG masters and favicon.svg
python tools/brand/render.py    # PNGs, favicon.ico and og-image.png (needs Node with Playwright)
```

| File | What it holds |
|---|---|
| `geo.py` | The orbit-with-a-bite path and the colours |
| `wordmark.py` | Geist shaped with HarfBuzz (kerning, the ff ligature), outlined, with a round dot on the i |
| `build.py` | The proportions: `U`, the 1:2:4:6 mark, `CAP` (lockup scale), `WM` (weight, tracking, dot), `NUDGE` (optical centring in tiles) |
| `render.py`, `render.js`, `og.html` | Rasterising, and the 1200 x 630 link preview |

The wordmark is outlined from `static/fonts/geist-latin.woff2` (SIL Open Font License), so the build needs no
installed fonts. The usage guide is `static/brand/README.md`.
