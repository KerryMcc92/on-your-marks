/* Copies the app's fonts from the pinned npm packages into public/fonts, so they are served from the app's own
   address (no font services: the security policy allows fonts from 'self' only). Run after changing a font
   package's version: npm run fonts. The files keep the package's own names, which include the weight. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FONTS = [
  ['@fontsource/barlow-condensed', 'barlow-condensed-latin-600-normal.woff2'],
  ['@fontsource/barlow-condensed', 'barlow-condensed-latin-800-normal.woff2'],
  ['@fontsource/inter', 'inter-latin-400-normal.woff2'],
  ['@fontsource/inter', 'inter-latin-500-normal.woff2'],
  ['@fontsource/inter', 'inter-latin-600-normal.woff2'],
];
for (const [pkg, file] of FONTS) {
  fs.copyFileSync(path.join(ROOT, 'node_modules', pkg, 'files', file), path.join(ROOT, 'public', 'fonts', file));
  console.log('copied', file);
}
