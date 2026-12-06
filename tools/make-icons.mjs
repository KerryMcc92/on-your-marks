/* Draw the Baseline kettlebell mark on the installed app's green icon tiles. Run: npm run icons. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const folder = fileURLToPath(new URL('../public/icons/', import.meta.url));
const mark = fs.readFileSync(path.join(folder, 'baseline-mark.svg')).toString('base64');
const icons = [
  { file: 'icon-192.png', size: 192, width: '62%' },
  { file: 'icon-512.png', size: 512, width: '62%' },
  { file: 'apple-touch-icon.png', size: 180, width: '62%' },
  { file: 'icon-maskable-512.png', size: 512, width: '52%' },
];

const browser = await chromium.launch();
try {
  const tab = await browser.newPage();
  for (const { file, size, width } of icons) {
    await tab.setViewportSize({ width: size, height: size });
    await tab.setContent(`<!doctype html><style>
      body { margin: 0; }
      .icon { display: grid; place-items: center; width: 100vw; height: 100vh; background: #143c2c; }
      .mark { width: ${width}; aspect-ratio: 112/110; background: #f8f5eb;
        mask: url(data:image/svg+xml;base64,${mark}) center / contain no-repeat; }
    </style><div class="icon"><div class="mark"></div></div>`);
    await tab.locator('.icon').screenshot({ path: path.join(folder, file) });
    console.log('drew', file);
  }
} finally {
  await browser.close();
}
