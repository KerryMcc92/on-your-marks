/* ESLint: catches names used without being imported or defined, and other slips, in every part of the code. */
import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/', '.wrangler/', 'public/fonts/'] },
  js.configs.recommended,
  {
    files: ['public/**/*.js'],
    languageOptions: { sourceType: 'module', globals: { ...globals.browser } },
  },
  {
    files: ['public/sw.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.serviceworker } },
  },
  {
    files: ['worker/**/*.js'],
    languageOptions: { sourceType: 'module', globals: { ...globals.serviceworker } },
  },
  {
    // The checks and tools also hand small functions to the browser (page.evaluate), so both sets of names count.
    files: ['tests/**/*.mjs', 'tools/**/*.mjs', 'eslint.config.mjs'],
    languageOptions: { sourceType: 'module', globals: { ...globals.node, ...globals.browser } },
  },
];
