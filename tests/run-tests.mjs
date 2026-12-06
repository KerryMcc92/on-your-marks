#!/usr/bin/env node
/* =====================================================================
   On Your Marks – the app's checks (build 001)

     node tests/run-tests.mjs              every check, in Chromium
     node tests/run-tests.mjs "Today"      only checks whose names contain "Today"
     OYM_BROWSER=webkit node tests/run-tests.mjs   the browser checks in WebKit (Safari's engine; iPhones use it)
       PowerShell:  $env:OYM_BROWSER='webkit'; node tests/run-tests.mjs

   What it does: starts its own small server that behaves like Cloudflare for this app – it serves public/ with the
   headers in public/_headers (so every check runs under the real security policy), redirects /index.html to /,
   answers unknown addresses with 404.html, and hands /api/… to the real Worker code (worker/index.js). Then it
   opens the app in a real browser engine and checks what Mark would see and do. Prints PASS / FAIL for each and
   exits non-zero if anything fails.

   What it does NOT prove – still needs a look on staging and on Mark's iPhone: installing to the Home Screen,
   how it looks and feels, and (from build 002) the real database.

   Adding a check: every fix that can be checked this way gets one, named after its build and review item, shown
   failing on the previous build before it passes on the new one.
   ===================================================================== */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import worker from '../worker/index.js';
import { BUILD as WORKER_BUILD } from '../worker/build.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const WEBKIT = /^webkit$/i.test(process.env.OYM_BROWSER || '');
const only = process.argv[2] || '';

/* ---------- a small stand-in for Cloudflare ---------- */
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/* public/_headers, as Cloudflare reads it: a line starting at the margin is an address pattern, indented lines
   under it are its headers. */
function readHeaderRules() {
  const rules = [];
  let current = null;
  for (const line of fs.readFileSync(path.join(PUBLIC, '_headers'), 'utf8').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (/^\S/.test(line)) {
      current = { pattern: line.trim(), headers: {} };
      rules.push(current);
    } else if (current) {
      const m = line.match(/^\s+([A-Za-z-]+):\s*(.+)$/);
      if (m) current.headers[m[1]] = m[2].trim();
    }
  }
  return rules;
}
const HEADER_RULES = readHeaderRules();
function headersFor(p) {
  const out = {};
  for (const rule of HEADER_RULES) {
    const re = new RegExp('^' + rule.pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
    if (re.test(p)) Object.assign(out, rule.headers);
  }
  return out;
}

const NOT_SERVED = new Set(['/_headers']);
const server = { offline: false };

function serveAsset(p) {
  if (/\/index\.html$/.test(p)) return { status: 307, headers: { Location: p.slice(0, -'index.html'.length) } };
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(PUBLIC, p);
  if (NOT_SERVED.has(p) || !file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    return {
      status: 404,
      headers: { ...headersFor(p), 'Content-Type': TYPES['.html'] },
      body: fs.readFileSync(path.join(PUBLIC, '404.html')),
    };
  }
  return {
    status: 200,
    headers: { ...headersFor(p), 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' },
    body: fs.readFileSync(file),
  };
}

const ENV = {
  ENVIRONMENT: 'checks',
  ASSETS: {
    fetch: async (request) => {
      const a = serveAsset(new URL(request.url).pathname);
      return new Response(a.body || null, { status: a.status, headers: a.headers });
    },
  },
};

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer(async (req, res) => {
      if (server.offline) return req.socket.destroy(); // no signal: not even an answer comes back
      const p = decodeURIComponent(req.url.split('?')[0]);
      if (p.startsWith('/api/')) {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const request = new Request('http://localhost' + req.url, {
          method: req.method,
          headers: req.headers,
          body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
        });
        const answer = await worker.fetch(request, ENV);
        res.writeHead(answer.status, Object.fromEntries(answer.headers));
        return res.end(Buffer.from(await answer.arrayBuffer()));
      }
      const a = serveAsset(p);
      res.writeHead(a.status, a.headers);
      res.end(a.body);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

/* ---------- the checks ---------- */
const checks = [];
const check = (name, fn, { browser = true, webkit = true } = {}) => checks.push({ name, fn, browser, webkit });
const assert = (ok, message) => {
  if (!ok) throw new Error(message);
};
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/* Opens the app in a fresh browser context, collecting script errors and security-policy refusals. */
async function open(ctx, base, { width = 390, height = 844, serviceWorkers = 'block' } = {}) {
  const context = await ctx.browser.newContext({ viewport: { width, height }, serviceWorkers });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push('script error: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push('console: ' + m.text());
  });
  await page.goto(base + '/');
  await page.waitForSelector('#today-list li');
  return { context, page, problems };
}

check(
  'Build numbers agree (build 001)',
  () => {
    const page = read('public/index.html');
    const found = {
      'index.html meta': (page.match(/name="oym-build" content="(\d+)"/) || [])[1],
      'index.html stamp': (page.match(/id="build-stamp">(\d+)</) || [])[1],
      'parts/core.js': (read('public/parts/core.js').match(/BUILD = '(\d+)'/) || [])[1],
      'sw.js cache': (read('public/sw.js').match(/on-your-marks-v(\d+)'/) || [])[1],
      'worker/build.js': WORKER_BUILD,
    };
    const values = new Set(Object.values(found));
    assert(values.size === 1 && !values.has(undefined), 'build numbers differ: ' + JSON.stringify(found));
  },
  { browser: false },
);

check(
  'Pages hold no scripts, handlers or styles of their own (build 001)',
  () => {
    for (const file of ['public/index.html', 'public/404.html']) {
      const html = read(file);
      assert(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), file + ' has a <script> block');
      assert(!/\son[a-z]+\s*=/i.test(html), file + ' has an on…= handler');
      assert(!/\sstyle\s*=/i.test(html), file + ' has a style="…" attribute');
    }
  },
  { browser: false },
);

check(
  'Offline copy lists every app file, and only real ones (build 001)',
  () => {
    const shell = [...read('public/sw.js').matchAll(/^\s+'(\/[^']*)',?$/gm)].map((m) => m[1]);
    const skip = /^\/(sw\.js|_headers|robots\.txt|404\.html|fonts\/.*LICENSE\.txt)$/;
    const files = [];
    const walk = (dir) => {
      for (const f of fs.readdirSync(dir)) {
        const full = path.join(dir, f);
        if (fs.statSync(full).isDirectory()) walk(full);
        else files.push('/' + path.relative(PUBLIC, full).split(path.sep).join('/'));
      }
    };
    walk(PUBLIC);
    const missing = files.filter((f) => !skip.test(f) && f !== '/index.html' && !shell.includes(f));
    assert(!missing.length, 'not in the offline copy: ' + missing.join(', '));
    assert(shell.includes('/'), 'the page itself (/) is not in the offline copy');
    const ghosts = shell.filter((f) => f !== '/' && !files.includes(f));
    assert(!ghosts.length, 'offline copy names files that do not exist: ' + ghosts.join(', '));
  },
  { browser: false },
);

check(
  'Module rules: the core and the sample import nothing; no part imports app.js (build 001)',
  () => {
    for (const f of ['core.js', 'sample.js']) {
      assert(!/^\s*import\s/m.test(read('public/parts/' + f)), f + ' imports something');
    }
    for (const f of fs.readdirSync(path.join(PUBLIC, 'parts'))) {
      assert(!/from '\.\.\/app\.js'/.test(read('public/parts/' + f)), f + ' imports app.js');
    }
  },
  { browser: false },
);

/* Wording is checked on what the browser shows (every screen's words, hidden ones included, and the 404 page), so
   code, comments and settings such as theme-color are never mistaken for words people read. */
check('Wording: British spelling and spaced en dashes, never long dashes (build 001)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  const app = await page.evaluate(() => document.body.textContent);
  await page.goto(ctx.base + '/no-such-page');
  const notFound = await page.evaluate(() => document.body.textContent);
  await context.close();
  for (const [where, text] of [
    ['the app', app],
    ['the 404 page', notFound],
  ]) {
    assert(!text.includes('\u2014'), where + ' shows a long dash: use a spaced en dash ( \u2013 )');
    const us = text.match(/\b(favorite|organize|realize|color|program|center|gray|meters?)\b/i);
    assert(!us, where + ' shows an American spelling: ' + (us && us[0]));
  }
});

check('Pages load with no script errors or security-policy refusals (build 001)', async (ctx) => {
  const { context, page, problems } = await open(ctx, ctx.base);
  await page.waitForTimeout(300);
  await context.close();
  assert(!problems.length, problems.join(' | '));
});

check('Security headers: the app and the API are both protected (build 001)', async (ctx) => {
  const page = await fetch(ctx.base + '/');
  const csp = page.headers.get('content-security-policy') || '';
  assert(/script-src 'self'(;|$)/.test(csp), 'page CSP does not limit scripts to this site: ' + csp);
  assert(/frame-ancestors 'none'/.test(csp), 'page can be framed');
  for (const h of ['x-content-type-options', 'x-frame-options', 'strict-transport-security', 'referrer-policy']) {
    assert(page.headers.get(h), 'page is missing ' + h);
  }
  const api = await fetch(ctx.base + '/api/health');
  assert(api.headers.get('cache-control') === 'no-store', 'API answer may be cached');
  assert(/default-src 'none'/.test(api.headers.get('content-security-policy') || ''), 'API answer has no CSP');
  assert(api.headers.get('x-content-type-options') === 'nosniff', 'API answer is missing nosniff');
});

check('Worker health: says it is up, with the right build (build 001)', async (ctx) => {
  const answer = await fetch(ctx.base + '/api/health');
  const body = await answer.json();
  assert(answer.status === 200 && body.ok === true, 'health is not ok');
  assert(body.build === WORKER_BUILD, 'health reports build ' + body.build);
  const unknown = await fetch(ctx.base + '/api/nothing-here');
  assert(unknown.status === 404, 'an unknown API address answered ' + unknown.status);
});

check('Today: shows Strength A, Round 1, with five exercises to tick (build 001)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  const kicker = await page.textContent('#today-kicker');
  const title = await page.textContent('#today-title');
  const count = await page.locator('#today-list .exercise-tick').count();
  const badge = await page.textContent('#today-badge');
  const progress = await page.textContent('#today-progress-text');
  await context.close();
  assert(kicker === 'Strength A · Round 1', 'kicker: ' + kicker);
  assert(title === 'Legs, hips & bone', 'title: ' + title);
  assert(count === 5, count + ' exercises');
  assert(badge === '1', 'badge: ' + badge);
  assert(progress.startsWith('0 of 5 done'), 'progress: ' + progress);
});

check('Today: ticking an exercise moves the progress bar, and unticking moves it back (build 001)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  const first = page.locator('#today-list .exercise-tick').first();
  await first.click();
  assert((await first.getAttribute('aria-pressed')) === 'true', 'first exercise not marked done');
  assert((await page.textContent('#today-progress-text')).startsWith('1 of 5 done'), 'progress did not move');
  assert((await page.getAttribute('#today-progress', 'aria-valuenow')) === '1', 'progress bar value not 1');
  await first.click();
  assert((await first.getAttribute('aria-pressed')) === 'false', 'first exercise still marked done');
  assert((await page.textContent('#today-progress-text')).startsWith('0 of 5 done'), 'progress did not go back');
  for (const b of await page.locator('#today-list .exercise-tick').all()) await b.click();
  const done = await page.textContent('#today-progress-text');
  await context.close();
  assert(done === 'All 5 done – well run', 'all done text: ' + done);
});

check('Today: Do it tomorrow and Skip say they are not working yet (build 001)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  await page.click('#btn-tomorrow');
  const status = await page.textContent('#today-status');
  await context.close();
  assert(/later build/.test(status), 'no message: ' + status);
});

check('Tabs: Plan and Alerts open, and Today comes back (build 001)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  await page.click('.tab[data-screen="plan"]');
  assert(await page.isVisible('#plan-title'), 'Plan did not open');
  assert(!(await page.isVisible('#today-title')), 'Today still showing under Plan');
  assert((await page.getAttribute('.tab[data-screen="plan"]', 'aria-current')) === 'page', 'Plan tab not current');
  await page.click('.tab[data-screen="alerts"]');
  assert(await page.isVisible('#alerts-title'), 'Alerts did not open');
  await page.click('.tab[data-screen="today"]');
  const back = await page.isVisible('#today-title');
  await context.close();
  assert(back, 'Today did not come back');
});

check('Phone width (390px and 320px): nothing scrolls sideways (build 001)', async (ctx) => {
  for (const width of [390, 320]) {
    const { context, page } = await open(ctx, ctx.base, { width });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    await context.close();
    assert(!wide, 'the page scrolls sideways at ' + width + 'px');
  }
});

check('Accessibility basics: every button has a name, one heading per screen (build 001)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  const unnamed = await page.evaluate(
    () =>
      [...document.querySelectorAll('button')].filter((b) => !b.textContent.trim() && !b.getAttribute('aria-label'))
        .length,
  );
  const lang = await page.getAttribute('html', 'lang');
  const headings = await page.locator('#screen-today h1').count();
  const visibleText = await page.evaluate(() => document.body.innerText);
  await context.close();
  assert(unnamed === 0, unnamed + ' button(s) with no name');
  assert(lang === 'en-GB', 'page language: ' + lang);
  assert(headings === 1, headings + ' headings on Today');
  assert(!visibleText.includes('—'), 'a long dash is showing');
});

check('Not found: an unknown address gets the 404 page, with a real 404 (build 001)', async (ctx) => {
  const answer = await fetch(ctx.base + '/no-such-page');
  const text = await answer.text();
  assert(answer.status === 404, 'status ' + answer.status);
  assert(text.includes('Wrong lane'), 'not the 404 page');
});

check(
  'Offline copy: once installed, the app opens with no signal (build 001)',
  async (ctx) => {
    const { context, page } = await open(ctx, ctx.base, { serviceWorkers: 'allow' });
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); // now under the service worker
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    server.offline = true;
    try {
      await page.reload();
      await page.waitForSelector('#today-list li', { timeout: 5000 });
      const title = await page.textContent('#today-title');
      assert(title === 'Legs, hips & bone', 'offline title: ' + title);
    } finally {
      server.offline = false;
      await context.close();
    }
  },
  { webkit: false }, // WebKit's checks block the service worker, so this one runs in Chromium only
);

/* ---------- run ---------- */
const srv = await startServer();
const base = 'http://127.0.0.1:' + srv.address().port;
const engine = WEBKIT ? webkit : chromium;
const browser = await engine.launch();
let failed = 0;
let ran = 0;
for (const c of checks) {
  if (only && !c.name.includes(only)) continue;
  if (WEBKIT && (!c.browser || !c.webkit)) continue; // file checks don't change with the browser; see each check
  ran++;
  try {
    await c.fn({ browser, base });
    console.log('PASS  ' + c.name);
  } catch (e) {
    failed++;
    console.log('FAIL  ' + c.name + '\n      ' + e.message);
  }
}
await browser.close();
srv.close();
console.log(`\n${ran - failed} of ${ran} passed${WEBKIT ? ' (WebKit)' : ''}`);
process.exit(failed ? 1 : 0);
