// node tools/brand/render.js jobs.json
// Each job: {src, out, w, h, transparent}. An SVG source is inlined and drawn at w x h; an HTML source is opened.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

(async () => {
  const jobs = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const browser = await chromium.launch();
  for (const j of jobs) {
    const page = await browser.newPage({ viewport: { width: j.w, height: j.h }, deviceScaleFactor: 1 });
    if (j.src.endsWith('.html')) await page.goto('file://' + path.resolve(j.src));
    else await page.setContent('<!doctype html><style>html,body{margin:0;background:transparent}' +
      `svg{display:block;width:${j.w}px;height:${j.h}px}</style>` + fs.readFileSync(j.src, 'utf8'));
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: j.out, omitBackground: !!j.transparent, clip: { x: 0, y: 0, width: j.w, height: j.h } });
    await page.close();
  }
  await browser.close();
})();
