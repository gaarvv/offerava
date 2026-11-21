# OfferOrbit logo

**A blue planet, with real jobs in orbit around it.**

The mark draws the name. The planet is your world: your resume at the centre of the search. The ring is the orbit
of real openings around it, and the openings that fit best pass in front. The ring tilts up and to the right. The
name is set in Unbounded, whose wide, round letters echo the planet. Space is the language of ambition for the
people OfferOrbit is for, and a planet makes the name easy to remember.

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
| App icon, blue or paper alternative | `svg/offerorbit-app-icon-blue.svg`, `svg/offerorbit-app-icon-paper.svg` |
| Social avatar (circle-safe) | `png/offerorbit-avatar-1024.png`, `png/offerorbit-avatar-blue-1024.png` |
| Browser tab | `favicon.svg` (follows the tab's light or dark theme), `favicon.ico` (16, 32, 48, on a night tile) |
| Home screen / PWA | `png/apple-touch-icon.png` (180), `png/icon-192.png`, `png/icon-512.png`, `png/icon-maskable-512.png` |
| Link previews | `png/og-image.png` (1200 x 630; the site serves the same image as `/static/og.png`) |
| PNGs of every logo and mark | `png/offerorbit-logo*.png` (1600 wide), `png/offerorbit-mark*.png` (1024 wide), transparent |

Every SVG is plain filled paths (no masks, strokes, effects or live text), so it imports cleanly into Figma,
Illustrator, Canva or Keynote.

## Construction

Measured against the planet's radius, r:

| Part | Size |
|---|---|
| Planet | radius r |
| Ring | an ellipse through the planet's centre, 1.62r by 0.46r along its centre line, 0.30r wide |
| Tilt | 25 degrees, the right end up |
| Gaps | 0.16r wherever the ring crosses the planet: it passes behind at the top and in front at the bottom |

**Lockup.** The name is Unbounded SemiBold at -0.015em, with the font's own *ff* ligature, outlined. The planet is 1.5 x
the cap height, centred on it, and the name starts 0.32 x the planet's diameter after the ring.

**Small cut.** At 24px and below the mark on its own uses the small cut: the ring is a third heavier and the gaps
wider, so the ring stays separate from the planet in a browser tab. Next to the name the regular mark holds up at
every size.

## Colour

| Name | Hex | RGB | Use |
|---|---|---|---|
| Orbit Blue | `#3B5BFF` | 59 91 255 | The planet; the site's action colour |
| Ink | `#0C0D11` | 12 13 17 | The ring and the name on light grounds |
| Night | `#07080C` | 7 8 12 | Dark ground; app icon |
| Paper | `#F4F3EF` | 244 243 239 | Light ground |
| Night Ink | `#F3F4F7` | 243 244 247 | The ring and the name on dark grounds |

Contrast: Orbit Blue on Paper 4.6:1, on white 5.1:1, on Night 3.9:1 (graphics need 3:1); white on Orbit Blue 5.1:1.

## Rules

- **Clear space:** keep half the planet's diameter free on every side.
- **Minimum size:** logo 110px wide on screen (30mm in print); mark 20px wide, using the small cut up to 24px.
- **The planet is Orbit Blue, the ring and name Ink or Night Ink.** One-colour versions are all Ink or all white.
- Don't recolour the ring blue, rotate or re-tilt the ring, close the gaps, add gradients, glows or shadows, stretch
  the logo, or set the name in another typeface.

## On the website

The site draws the logo from one SVG symbol in `static/index.html` (`#oo-logo`): the planet is Orbit Blue and the ring
and name take the text colour, so the nav switches between the night and paper sections by itself.

```html
<link rel="icon" href="/static/brand/favicon.ico" sizes="32x32">
<link rel="icon" href="/static/brand/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/static/brand/png/apple-touch-icon.png">
<meta property="og:image" content="https://offerorbit.vercel.app/static/og.png">
```

## Typeface licence

The name is outlined from [Unbounded](https://github.com/googlefonts/unbounded) (SIL Open Font License 1.1), which
allows using and outlining it in a logo. The font file and its licence are in `tools/brand/fonts/`.

## Regenerating

The kit is generated, so proportions can change in one place: see `tools/brand/README.md`.
