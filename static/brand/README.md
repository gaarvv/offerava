# OfferOrbit logo

**Your resume at the center. The right offer in orbit.**

OfferOrbit already explains itself with an orbit: every real opening circles your resume, and the closer it orbits,
the better it fits. The logo draws that. The ring is the orbit, the space inside it is you, and the blue satellite is
the offer. It is the only blue in the logo (one accent, on the action, the same rule the site follows), and it comes
back as the round dot on the *i* in Orbit.

## Files

| Use | File |
|---|---|
| Logo, light grounds (default) | `svg/offerorbit-logo.svg` |
| Logo, dark grounds | `svg/offerorbit-logo-reversed.svg` |
| Logo, one colour | `svg/offerorbit-logo-ink.svg`, `svg/offerorbit-logo-white.svg` |
| Stacked logo (square spaces, splash screens) | `svg/offerorbit-logo-stacked*.svg` |
| Mark alone | `svg/offerorbit-mark*.svg` |
| Mark alone at 24px and below | `svg/offerorbit-mark-small.svg`, `svg/offerorbit-mark-small-reversed.svg` |
| Wordmark alone | `svg/offerorbit-wordmark*.svg` |
| App icon (full-bleed square; the OS rounds it) | `svg/offerorbit-app-icon.svg`, `png/offerorbit-app-icon-1024.png` |
| App icon, blue alternative | `svg/offerorbit-app-icon-blue.svg`, `png/offerorbit-app-icon-blue-1024.png` |
| Social avatar (circle-safe) | `png/offerorbit-avatar-1024.png`, `png/offerorbit-avatar-blue-1024.png` |
| Browser tab | `favicon.svg` (follows the tab's light or dark theme), `favicon.ico` (16, 32, 48) |
| Home screen / PWA | `png/apple-touch-icon.png` (180), `png/icon-192.png`, `png/icon-512.png`, `png/icon-maskable-512.png` |
| Link previews | `png/og-image.png` (1200 x 630) |
| PNGs of every logo and mark | `png/offerorbit-logo*.png` (1600 wide), `png/offerorbit-mark*-1024.png` (transparent) |

Every SVG is plain filled paths (no masks, strokes, effects or live text), so it imports cleanly into Figma,
Illustrator, Canva or Keynote.

## Construction

Everything is measured in **u**, the width of the orbit's stroke.

| Part | Size |
|---|---|
| Orbit stroke | 1u |
| Orbit, outer diameter | 6u |
| Counter (the space inside) | 4u |
| Satellite | 2u diameter, centred on the orbit's centre line at 45 degrees |
| Clearance around the satellite | u/3 |

At 45 degrees a 2u satellite stays inside the orbit's 6u square, so the mark always lines up as a square.
Master files use u = 24, a 144 x 144 mark.

**Lockup.** The wordmark is Geist SemiBold at -0.02em tracking with Geist's own *ff* ligature, outlined. The dot on the
*i* is redrawn round (150/1000 em) in Orbit Blue. The mark is 1.3 x the cap height, centred on it, and sits 2u from
the wordmark.

**Small cut.** At 24px and below the mark on its own uses the small cut: orbit and satellite 20% heavier, a wider gap.
Next to the wordmark the regular mark holds up at every size, so lockups always use it.

## Colour

| Name | Hex | RGB | Use |
|---|---|---|---|
| Orbit Blue | `#3B5BFF` | 59 91 255 | The satellite and the dot on the *i*; the site's action colour |
| Ink | `#0C0D11` | 12 13 17 | The orbit and wordmark on light grounds |
| Night | `#07080C` | 7 8 12 | Dark ground; app icon |
| Paper | `#F4F3EF` | 244 243 239 | Light ground |
| Night Ink | `#F3F4F7` | 243 244 247 | The orbit and wordmark on dark grounds |

Contrast: Orbit Blue on Paper 4.6:1, on white 5.1:1, on Night 3.9:1 (graphics need 3:1); white on Orbit Blue 5.1:1.

## Rules

- **Clear space:** keep 2u (one satellite) free on every side.
- **Minimum size:** logo 96px wide on screen (25mm in print); mark 16px, using the small cut up to 24px.
- **Keep the orbit Ink or Night Ink and the satellite Orbit Blue.** One-colour versions are all Ink or all white.
- Don't move or resize the satellite, recolour the orbit blue, add gradients, glows or shadows, outline, stretch or
  rotate the logo, or set the name in another typeface.

## On the website

```html
<link rel="icon" href="/static/brand/favicon.ico" sizes="32x32">
<link rel="icon" href="/static/brand/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/static/brand/png/apple-touch-icon.png">
<meta property="og:image" content="https://offerorbit.vercel.app/static/brand/png/og-image.png">
```

## Typeface licence

The wordmark is outlined from [Geist](https://github.com/vercel/geist-font) (SIL Open Font License 1.1), the
typeface the site already uses. The OFL allows using and outlining it in a logo.

## Regenerating

The kit is generated, so proportions can change in one place: `tools/brand/` holds the geometry, the wordmark builder
and the renderer (`pip install fonttools brotli uharfbuzz`; PNGs need Node with Playwright). See its README.
