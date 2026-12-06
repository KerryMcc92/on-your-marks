/* Draws the app's icons (track red, painted lane lines, a white lane disc with "OYM") in a browser and saves them
   as PNGs in public/icons. Run after changing the design: npm run icons. Uses the app's own font files. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const font = fs
  .readFileSync(path.join(ROOT, 'public/fonts/barlow-condensed-latin-800-normal.woff2'))
  .toString('base64');

/* size: the picture's size; disc: the white disc's share of it (smaller for the maskable icon, whose edges a
   phone may crop to a circle). */
const ICONS = [
  { file: 'icon-192.png', size: 192, disc: 0.62 },
  { file: 'icon-512.png', size: 512, disc: 0.62 },
  { file: 'apple-touch-icon.png', size: 180, disc: 0.62 },
  { file: 'icon-maskable-512.png', size: 512, disc: 0.5 },
];

const page = (size, disc) => `<!doctype html><html><head><style>
@font-face { font-family: B; font-weight: 800; src: url(data:font/woff2;base64,${font}) format('woff2'); }
html, body { margin: 0; }
.icon { width: ${size}px; height: ${size}px; display: flex; align-items: center; justify-content: center;
  background-color: #B83A25;
  background-image: repeating-linear-gradient(90deg, transparent 0 ${size * 0.18}px,
    rgba(255,255,255,0.25) ${size * 0.18}px ${size * 0.195}px); }
.disc { width: ${size * disc}px; height: ${size * disc}px; border-radius: 50%; background: #fff; color: #B83A25;
  display: flex; align-items: center; justify-content: center;
  font: 800 ${size * disc * 0.42}px/1 B; letter-spacing: ${size * 0.004}px; }
</style></head><body><div class="icon"><div class="disc">OYM</div></div></body></html>`;

const browser = await chromium.launch();
const tab = await browser.newPage();
for (const icon of ICONS) {
  await tab.setViewportSize({ width: icon.size, height: icon.size });
  await tab.setContent(page(icon.size, icon.disc));
  await tab.evaluate(() => document.fonts.ready); // runs in the browser
  await tab.locator('.icon').screenshot({ path: path.join(ROOT, 'public/icons', icon.file) });
  console.log('drew', icon.file);
}
await browser.close();
