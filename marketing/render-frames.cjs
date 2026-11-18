// Render each scene to 1920x1080 PNG using project's Playwright Chromium.
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require(path.resolve(__dirname, '..', 'node_modules', 'playwright'));

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(__dirname, 'frames');

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  await page.goto('file:///' + path.join(__dirname, 'scenes.html').replace(/\\/g, '/'));
  await page.waitForTimeout(300);
  const ids = await page.$$eval('.scene', els => els.map(e => e.id));
  for (const id of ids) {
    await page.evaluate(i => show(i), id);
    await page.waitForTimeout(120);
    await page.screenshot({ path: path.join(OUT, `${id}.png`), clip: { x: 0, y: 0, width: 1920, height: 1080 } });
    console.log('rendered', id);
  }
  await browser.close();
  console.log('DONE');
})().catch(e => { console.error(e); process.exit(1); });
