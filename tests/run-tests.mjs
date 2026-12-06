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
import crypto from 'node:crypto';
import worker from '../worker/index.js';
import { BUILD as WORKER_BUILD } from '../worker/build.js';
import { useDatabaseFactory } from '../worker/db.js';
import { buildDb, workerConnection } from './db/build.mjs';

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
  '.svg': 'image/svg+xml',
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
const server = { offline: false, dead: new Set() }; // dead: addresses that get no answer at all

/* Build 003: a real database for the Worker – Postgres 18 in memory, built from the migrations, reached as
   oym_worker exactly as on Neon. owner() runs things as the database owner (Kerry's SQL Editor). */
const DB = await buildDb();
useDatabaseFactory(() => workerConnection(DB));
const owner = async (sql, params) => (await DB.query(sql, params)).rows;

/* Build 007: the phones' push services, faked. The Worker's alerts to https://push.example/… land here instead of
   leaving the machine. */
const pushed = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith('https://push.example/')) {
    pushed.push({ url: String(url), init });
    return new Response(null, { status: 201 });
  }
  return realFetch(url, init);
};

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
  PUBLIC_API_LIMIT: { limit: async () => ({ success: true }) },
  DATABASE_URL: 'postgresql://checks@stand-in/neondb',
  APP_ORIGIN: '', // set once the server knows its port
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
      const p = decodeURIComponent(req.url.split('?')[0]);
      if (server.offline || server.dead.has(p)) return req.socket.destroy(); // no signal: not even an answer
      if (p.startsWith('/api/')) {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const request = new Request(ENV.APP_ORIGIN + req.url, {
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
    srv.listen(0, () => resolve(srv));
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
/* Build 003: Mark signed in – a session made straight in the database (as the sign-in would), and its cookie. */
async function signedInCookie(base) {
  const token = crypto.randomBytes(32).toString('base64url');
  const people = await owner('select id from app.person');
  if (!people.length) await owner('select private.new_setup_code()');
  await owner(
    "insert into private.session (token_hash, person_id) select sha256(convert_to($1, 'UTF8')), id from app.person limit 1",
    [token],
  );
  return { name: 'oym_session', value: token, url: base, httpOnly: true, sameSite: 'Strict' };
}

/* Build 004: a fresh start – Mark back at Strength A, Round 1, nothing logged. */
async function freshPlan() {
  await owner('delete from app.session_log');
  await owner('delete from app.progress');
  await owner('delete from app.plan_item'); // build 005: Mark's plan back to a fresh copy of the starting plan
}

async function open(
  ctx,
  base,
  { width = 390, height = 844, serviceWorkers = 'block', signedIn = true, fresh = true, permissions = [] } = {},
) {
  if (fresh) await freshPlan();
  const context = await ctx.browser.newContext({ viewport: { width, height }, serviceWorkers, permissions });
  if (signedIn) await context.addCookies([await signedInCookie(base)]);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push('script error: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push('console: ' + m.text());
  });
  await page.goto(base + '/');
  await page.waitForSelector(signedIn ? '#today-title:not(:empty)' : '#screen-signin:not([hidden])');
  return { context, page, problems };
}

/* A pretend Face ID for Chromium (its WebAuthn test tools): makes and uses real passkeys, always says yes. */
async function virtualFaceId(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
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
  'Module rules: the core and the passkey part import nothing; no part imports app.js (build 001, 004)',
  () => {
    for (const f of ['core.js', 'passkey.js']) {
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

/* Build 006, fix: on an iPhone the app runs full-screen under the status bar (viewport-fit=cover with a
   see-through status bar), so every screen's top must leave room for it. The browsers used for these checks have
   no status bar, so this reads the styles. Seen failing on build 005: Today's and the Plan's tops sat under it
   once build 004 removed the preview banner that had been making the room. */
check(
  'Every screen’s top leaves room for the iPhone status bar (build 006, Kerry’s iPhone)',
  () => {
    const css = read('public/app.css');
    const html = read('public/index.html');
    assert(/viewport-fit=cover/.test(html), 'the page no longer runs under the status bar – recheck this check');
    for (const selector of ['.track-head', '.plain-head', '.signin-head']) {
      const blocks = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)]
        .map((m) => ({ selectors: m[1].split(',').map((x) => x.trim()), body: m[2] }))
        .filter((b) => b.selectors.includes(selector));
      assert(blocks.length, 'no styles for ' + selector);
      assert(
        blocks.some((b) => /padding(-top)?\s*:[^;]*env\(safe-area-inset-top\)/.test(b.body)),
        selector + ' has no room for the status bar (env(safe-area-inset-top))',
      );
    }
  },
  { browser: false },
);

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

check('Today: shows Strength A, Round 1, from the real plan (build 001, 004)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  const kicker = await page.textContent('#today-kicker');
  const title = await page.textContent('#today-title');
  const names = await page.locator('#today-list .exercise-name').allTextContents();
  const details = await page.locator('#today-list .exercise-detail').allTextContents();
  const badge = await page.textContent('#today-badge');
  const progress = await page.textContent('#today-progress-text');
  const boxes = await page.locator('#today-list .weight-input').count();
  const next = await page.textContent('#today-next');
  await context.close();
  assert(kicker === 'Strength A · Round 1', 'kicker: ' + kicker);
  assert(title === 'Legs, hips & bone', 'title: ' + title);
  assert(
    names.join('|') === 'Goblet squat|Kettlebell deadlift|Reverse lunge|Pogo hops|Side plank',
    'exercises: ' + names,
  );
  assert(details[0] === '3 × 10' && details[3] === '3 × 10 · soft, quiet landings', 'details: ' + details);
  assert(details[4] === '2 × 30 s each side', 'side plank: ' + details[4]);
  assert(badge === '1', 'badge: ' + badge);
  assert(progress.startsWith('0 of 5 done'), 'progress: ' + progress);
  assert(boxes === 2, boxes + ' weight boxes (goblet squat and deadlift should have one)');
  assert(next === 'Up next: Engine – BikeErg intervals', 'next: ' + next);
});

/* Waits until the progress line says `text` (each tap redraws the screen from the Worker's answer). */
const progressIs = (page, text) =>
  page.waitForFunction((t) => document.getElementById('today-progress-text').textContent.startsWith(t), text);

check(
  'Today: ticking moves the progress bar, unticking moves it back, and ticks are saved (build 001, 004)',
  async (ctx) => {
    const { context, page } = await open(ctx, ctx.base);
    const tick = (n) => page.locator('#today-list .exercise-tick').nth(n);
    await tick(0).click();
    await progressIs(page, '1 of 5 done');
    assert((await tick(0).getAttribute('aria-pressed')) === 'true', 'first exercise not marked done');
    assert((await page.getAttribute('#today-progress', 'aria-valuenow')) === '1', 'progress bar value not 1');
    await tick(0).click();
    await progressIs(page, '0 of 5 done');
    await tick(2).click();
    await progressIs(page, '1 of 5 done');
    await page.reload();
    await page.waitForSelector('#today-list li');
    const pressed = await tick(2).getAttribute('aria-pressed');
    await context.close();
    assert(pressed === 'true', 'the tick was not saved');
  },
);

check('Baseline Today highlights the first unticked exercise as progress changes (Build 013)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  try {
    assert((await page.title()) === 'Baseline', 'the window title does not use the new brand');
    const mark = await page.request.get(ctx.base + '/icons/baseline-mark.svg');
    assert(mark.ok() && mark.headers()['content-type'] === 'image/svg+xml', 'the header mark is not served as SVG');
    const ticks = page.locator('#today-list .exercise-tick');
    const highlighted = () => page.locator('#today-list [aria-current="step"] .exercise-name').allTextContents();
    assert((await highlighted()).join() === 'Goblet squat', 'the first exercise is not highlighted');
    await ticks.nth(2).click();
    await progressIs(page, '1 of 5 done');
    assert((await highlighted()).join() === 'Goblet squat', 'an out-of-order tick moved the highlight');
    await ticks.nth(0).click();
    await progressIs(page, '2 of 5 done');
    assert((await highlighted()).join() === 'Kettlebell deadlift', 'the highlight did not advance');
    await ticks.nth(0).click();
    await progressIs(page, '1 of 5 done');
    assert((await highlighted()).join() === 'Goblet squat', 'the highlight did not move back');
  } finally {
    await context.close();
  }
});

check('Today: all ticked → How did it feel? → done for today, Engine tomorrow (build 004)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  assert(!(await page.isVisible('#feel-card')), 'the feel question showed too early');
  for (let n = 0; n < 5; n++) {
    await page.locator('#today-list .exercise-tick').nth(n).click();
    await progressIs(page, n === 4 ? 'All 5 done' : `${n + 1} of 5 done`);
  }
  assert(await page.isVisible('#feel-card'), 'How did it feel? did not appear');
  await page.click('#feel-card [data-feel="right"]');
  await page.waitForFunction(() => document.getElementById('today-kicker').textContent === 'Done for today');
  const title = await page.textContent('#today-title');
  const message = await page.textContent('#today-message');
  const next = await page.textContent('#today-next');
  const listShowing = await page.isVisible('#today-list');
  const summary = await page.textContent('#today-completion');
  await context.close();
  assert(title === 'Session complete', 'title: ' + title);
  assert(/about right/.test(message), 'message: ' + message);
  assert(next === 'Tomorrow: Engine – BikeErg intervals', 'next: ' + next);
  assert(!listShowing, 'exercises still showing');
  assert(summary === 'Strength A · 5 of 5 done', 'completion summary: ' + summary);
});

check('Today: Finished early asks how it felt too (build 004)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  await page.click('#btn-finish');
  assert(await page.isVisible('#feel-card'), 'no feel question');
  await page.click('#feel-card [data-feel="hard"]');
  await page.waitForFunction(() => document.getElementById('today-kicker').textContent === 'Done for today');
  const message = await page.textContent('#today-message');
  await context.close();
  assert(/felt hard/.test(message), 'message: ' + message);
});

check('Today: the weight box saves, and offers last time’s weight next time (build 004)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  await page.fill('#weight-1', '16');
  await page.locator('#weight-1').blur();
  await page.waitForFunction(() => document.querySelector('label[for="weight-1"]')?.textContent === 'kg used');
  await page.click('#btn-finish');
  await page.click('#feel-card [data-feel="easy"]');
  await page.waitForFunction(() => document.getElementById('today-kicker').textContent === 'Done for today');
  // a few days on, goblet squats come round again in round 4
  await owner('update app.progress set round = 4, position = 1, available_from = available_from - 1');
  await page.reload();
  await page.waitForSelector('#weight-1');
  const value = await page.inputValue('#weight-1');
  const label = await page.textContent('label[for="weight-1"]');
  await context.close();
  assert(value === '16', 'weight offered: ' + value);
  assert(label === 'kg last time', 'label: ' + label);
});

check('Today: Do it tomorrow, then Do it today after all (build 004)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  await page.click('#btn-tomorrow');
  await page.waitForFunction(() => document.getElementById('today-kicker').textContent === 'Moved to tomorrow');
  assert(await page.isVisible('#btn-do-today'), 'no way back');
  await page.click('#btn-do-today');
  await page.waitForSelector('#today-list li');
  const kicker = await page.textContent('#today-kicker');
  await context.close();
  assert(kicker === 'Strength A · Round 1', 'kicker: ' + kicker);
});

check('Today: Skip moves on – but not after ticking, which asks for Finished (build 004)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  await page.locator('#today-list .exercise-tick').first().click();
  await progressIs(page, '1 of 5 done');
  await page.click('#btn-skip');
  const said = await page.textContent('#today-status');
  assert(/Finished/.test(said), 'said: ' + said);
  await page.locator('#today-list .exercise-tick').first().click();
  await progressIs(page, '0 of 5 done');
  await page.click('#btn-skip');
  await page.waitForFunction(() => document.getElementById('today-kicker').textContent === 'Done for today');
  const title = await page.textContent('#today-title');
  await context.close();
  assert(title === 'Strength A skipped', 'title: ' + title);
});

check('Today: a rest day says so, with nothing to tick (build 004)', async (ctx) => {
  await freshPlan();
  const { context, page } = await open(ctx, ctx.base);
  await owner('update app.progress set position = 6');
  await page.reload();
  await page.waitForFunction(() => document.getElementById('today-title').textContent === 'Rest day');
  const message = await page.textContent('#today-message');
  const finish = await page.isVisible('#btn-finish');
  const next = await page.textContent('#today-next');
  await context.close();
  assert(/gentle walk/.test(message), 'message: ' + message);
  assert(!finish, 'Finished shows on a rest day');
  assert(next === 'Tomorrow: Strength A – Legs, hips & bone', 'next: ' + next);
});

check('Today: signed out elsewhere → back to the sign-in screen, not an error (build 004)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  await owner('delete from private.session');
  await page.locator('#today-list .exercise-tick').first().click();
  await page.waitForSelector('#screen-signin:not([hidden])');
  await context.close();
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

/* ---------- build 005: the Plan ---------- */

async function openPlan(ctx) {
  const opened = await open(ctx, ctx.base);
  await opened.page.click('.tab[data-screen="plan"]');
  await opened.page.waitForSelector('#plan-sessions li');
  return opened;
}
const statusSays = (page, text) =>
  page.waitForFunction((t) => document.getElementById('plan-status').textContent.includes(t), text);

check('Plan: the cycle shows six sessions, where Mark is, nothing edited yet (build 005)', async (ctx) => {
  const { context, page, problems } = await openPlan(ctx);
  const names = await page.locator('#plan-sessions .session-name').allTextContents();
  const where = await page.textContent('#plan-where');
  const edited = await page.locator('#plan-sessions .tag-edited').count();
  await context.close();
  assert(names.length === 6, names.length + ' sessions');
  assert(names[0] === 'Strength ANOW', 'first: ' + names[0]);
  assert(names[5] === 'Rest', 'last: ' + names[5]);
  assert(where === 'Round 1 of 4', 'where: ' + where);
  assert(edited === 0, edited + ' marked edited');
  assert(!problems.length, problems.join(' | '));
});

check('Plan: change an exercise for this round – marked EDITED, and Today shows it (build 005)', async (ctx) => {
  const { context, page } = await openPlan(ctx);
  await page.click('.session-row[data-position="1"]');
  await page.waitForSelector('#plan-items li');
  assert((await page.getAttribute('#plan-rounds [data-round="1"]', 'aria-pressed')) === 'true', 'not on round 1');
  await page.click('#plan-items li:first-child button.btn-small');
  assert((await page.inputValue('#pf-name')) === 'Goblet squat', 'form not filled in');
  await page.fill('#pf-sets', '4');
  await page.fill('#pf-reps', '8');
  await page.click('#plan-form button[type="submit"]');
  await statusSays(page, 'Saved');
  const first = await page.textContent('#plan-items li:first-child');
  assert(/EDITED/.test(first) && /4 × 8/.test(first), 'row: ' + first);
  // round 4 untouched
  await page.click('#plan-rounds [data-round="4"]');
  await page.waitForFunction(
    () => document.querySelector('#plan-rounds [data-round="4"]').getAttribute('aria-pressed') === 'true',
  );
  const r4 = await page.textContent('#plan-items li:first-child');
  assert(/2 × 10/.test(r4) && !/EDITED/.test(r4), 'round 4: ' + r4);
  // back to the cycle: Strength A is marked
  await page.click('#btn-plan-back');
  await page.waitForSelector('#plan-sessions .tag-edited');
  // Today follows
  await page.click('.tab[data-screen="today"]');
  await page.waitForFunction(() =>
    /4 × 8/.test(document.querySelector('#today-list .exercise-detail')?.textContent || ''),
  );
  await context.close();
});

check('Plan: add an exercise to every round – marked YOURS in all four (build 005)', async (ctx) => {
  const { context, page } = await openPlan(ctx);
  await page.click('.session-row[data-position="4"]');
  await page.waitForSelector('#plan-items li');
  await page.click('#btn-plan-add');
  await page.fill('#pf-name', 'Dead hang');
  await page.fill('#pf-duration', '20 s');
  await page.check('#pf-scope-all');
  await page.click('#plan-form button[type="submit"]');
  await statusSays(page, 'Saved');
  for (const r of [1, 2, 3, 4]) {
    await page.click(`#plan-rounds [data-round="${r}"]`);
    await page.waitForFunction(
      (n) => document.querySelector(`#plan-rounds [data-round="${n}"]`).getAttribute('aria-pressed') === 'true',
      r,
    );
    const last = await page.textContent('#plan-items li:last-child');
    assert(/Dead hang/.test(last) && /YOURS/.test(last), `round ${r}: ` + last);
  }
  await context.close();
});

check('Plan: move up, and remove (build 005)', async (ctx) => {
  const { context, page } = await openPlan(ctx);
  await page.click('.session-row[data-position="1"]');
  await page.waitForSelector('#plan-items li');
  await page.click('#plan-items li:nth-child(2) button.btn-small'); // kettlebell deadlift
  await page.click('#btn-pf-up');
  await statusSays(page, 'Moved up');
  let names = await page.locator('#plan-items .exercise-name').allTextContents();
  assert(names[0].startsWith('Kettlebell deadlift'), 'after moving: ' + names);
  await page.click('#plan-items li:nth-child(4) button.btn-small'); // pogo hops
  await page.click('#btn-pf-remove');
  await statusSays(page, 'Removed');
  names = await page.locator('#plan-items .exercise-name').allTextContents();
  await context.close();
  assert(names.length === 4 && !names.some((n) => n.startsWith('Pogo hops')), 'after removing: ' + names);
});

check('Plan: restoring needs a second tap, then puts it back (build 005)', async (ctx) => {
  const { context, page } = await openPlan(ctx);
  await page.click('.session-row[data-position="1"]');
  await page.waitForSelector('#plan-items li');
  await page.click('#plan-items li:first-child button.btn-small');
  await page.fill('#pf-name', 'Box squat');
  await page.click('#plan-form button[type="submit"]');
  await statusSays(page, 'Saved');
  await page.click('#btn-restore-session');
  const asked = await page.textContent('#btn-restore-session');
  assert(/Tap again/.test(asked), 'no second tap asked: ' + asked);
  assert((await page.textContent('#plan-items li:first-child')).includes('Box squat'), 'restored on one tap');
  await page.click('#btn-restore-session');
  await statusSays(page, 'starting plan');
  const first = await page.textContent('#plan-items li:first-child');
  await context.close();
  assert(first.includes('Goblet squat'), 'not restored: ' + first);
});

check('Plan: a nameless exercise isn’t saved, in plain words (build 005)', async (ctx) => {
  const { context, page } = await openPlan(ctx);
  await page.click('.session-row[data-position="1"]');
  await page.waitForSelector('#plan-items li');
  await page.click('#btn-plan-add');
  await page.click('#plan-form button[type="submit"]');
  const said = await page.textContent('#plan-status');
  await context.close();
  assert(/name/.test(said), 'said: ' + said);
});

check('Plan: the rest day has nothing to change (build 005)', async (ctx) => {
  const { context, page } = await openPlan(ctx);
  await page.click('.session-row[data-position="6"]');
  await page.waitForFunction(() => !document.getElementById('plan-rest-note').hidden);
  const add = await page.isVisible('#btn-plan-add');
  await context.close();
  assert(!add, 'Add shows on the rest day');
});

/* ---------- build 011: what he did, once a workout is finished ---------- */

check('Finished: Today lists what was ticked, with weights, out of how many (build 011)', async (ctx) => {
  const { context, page, problems } = await open(ctx, ctx.base);
  await page.fill('#weight-1', '16');
  await page.locator('#weight-1').blur();
  await page.waitForFunction(() => document.querySelector('label[for="weight-1"]')?.textContent === 'kg used');
  await page.locator('#today-list .exercise-tick').nth(0).click();
  await progressIs(page, '1 of 5 done');
  await page.locator('#today-list .exercise-tick').nth(4).click();
  await progressIs(page, '2 of 5 done');
  await page.click('#btn-finish');
  await page.click('#feel-card [data-feel="hard"]');
  await page.waitForSelector('#today-recap:not([hidden])');
  const count = await page.textContent('#recap-count');
  const rows = await page.$$eval('#recap-list li', (lis) =>
    lis.map((li) =>
      [...li.querySelectorAll('.recap-name, .recap-detail, .recap-weight')].map((e) => e.textContent).join('|'),
    ),
  );
  const pill = await page.textContent('#today-message .feel-pill');
  const card = await page.isVisible('#today-next-card');
  const line = await page.isVisible('#today-next');
  const cardText = await page.textContent('#today-next-card');
  await context.close();
  assert(count === '2 of 5 · 40 min', 'count: ' + count);
  assert(rows.join(' / ') === 'Goblet squat|3 × 10|16 kg / Side plank|2 × 30 s each side', 'rows: ' + rows.join(' / '));
  assert(pill === 'felt hard', 'pill: ' + pill);
  assert(card && !line, 'Tomorrow card not shown in place of the line');
  assert(/Engine – BikeErg intervals/.test(cardText) && /35 min/.test(cardText), 'card: ' + cardText);
  assert(!problems.length, problems.join(' | '));
});

check('Finished: tapping Tomorrow opens that session in the Plan (build 011)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  await page.click('#btn-finish');
  await page.click('#feel-card [data-feel="right"]');
  await page.waitForSelector('#today-next-card:not([hidden])');
  await page.click('#today-next-card');
  await page.waitForSelector('#screen-plan:not([hidden])');
  await page.waitForSelector('#plan-detail:not([hidden]) #plan-items li');
  const names = await page.locator('#plan-items .exercise-name').allTextContents();
  const tab = await page.getAttribute('.tab[data-screen="plan"]', 'aria-current');
  await context.close();
  assert(tab === 'page', 'the Plan tab is not marked as showing');
  assert(names.join('|').startsWith('Warm-up ride'), 'not the Engine session: ' + names.join('|'));
});

check('Skipped: no list of what was done or how it felt; Tomorrow still shows (build 011)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  await page.click('#btn-skip'); // a skip only happens with nothing ticked
  await page.waitForFunction(() => /skipped/.test(document.getElementById('today-title').textContent));
  const card = await page.isVisible('#today-next-card');
  const recap = await page.isVisible('#today-recap');
  const pill = await page.locator('#today-message .feel-pill').count();
  await context.close();
  assert(!recap, 'a skipped day listed what was done');
  assert(pill === 0, 'a skipped day showed how it felt');
  assert(card, 'no Tomorrow card after a skip');
});

/* ---------- build 010, fix: the tab bar sat too high when the app first opened on an iPhone ----------
   Build 009's re-measure didn't work on Kerry's iPhone and was taken out (its two checks with it). iOS only measures
   the screen properly once a page is longer than it, so every page is made at least the status bar's height longer.
   These browsers have no status bar, so the first check reads the style and the second makes sure that, here, a
   short page still doesn't scroll and the tab bar still ends at the very bottom. */

check(
  'Every page is at least a status bar longer than the screen (build 010, iPhone)',
  () => {
    const css = read('public/app.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (css.match(/(^|\n)html\s*\{([^}]*)\}/) || [])[2] || '';
    assert(
      /min-height:\s*calc\(100%\s*\+\s*env\(safe-area-inset-top\)\)/.test(rule),
      'html has no min-height that adds the status bar: ' + rule.trim(),
    );
  },
  { browser: false },
);

check('Without a status bar, a short page doesn’t scroll and the tab bar is at the bottom (build 010)', async (ctx) => {
  const { context, page, problems } = await open(ctx, ctx.base, { fresh: false, height: 1400 });
  const r = await page.evaluate(() => ({
    extra: document.documentElement.scrollHeight - window.innerHeight,
    gap: window.innerHeight - document.getElementById('tabs').getBoundingClientRect().bottom,
  }));
  await context.close();
  assert(r.extra <= 0, `the page scrolls by ${r.extra}px`);
  assert(Math.abs(r.gap) < 1, `tab bar not at the bottom (gap ${r.gap})`);
  assert(!problems.length, problems.join(' | '));
});

/* ---------- build 008: dragging into a new order ---------- */

async function openSessionOne(ctx) {
  const opened = await openPlan(ctx);
  await opened.page.click('.session-row[data-position="1"]');
  await opened.page.waitForSelector('#plan-items li');
  return opened;
}
const planNames = (page) =>
  page.$$eval('#plan-items .exercise-name', (els) => els.map((e) => e.firstChild.textContent));

check('Plan: drag an exercise with the mouse to a new place; the order is saved (build 008)', async (ctx) => {
  const { context, page, problems } = await openSessionOne(ctx);
  const handle = await page.locator('#plan-items li:nth-child(1) .drag-handle').boundingBox();
  const target = await page.locator('#plan-items li:nth-child(3)').boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  for (let y = handle.y; y <= target.y + target.height * 0.8; y += 12) {
    await page.mouse.move(handle.x + handle.width / 2, y);
  }
  await page.mouse.up();
  await statusSays(page, 'Order saved');
  const names = await planNames(page);
  assert(names.join('|') === 'Kettlebell deadlift|Reverse lunge|Goblet squat|Pogo hops|Side plank', 'order: ' + names);
  await page.reload();
  await page.click('.tab[data-screen="today"]');
  await page.waitForSelector('#today-list li');
  const today = await page.locator('#today-list .exercise-name').allTextContents();
  await context.close();
  assert(today[2] === 'Goblet squat', 'Today: ' + today);
  assert(!problems.length, problems.join(' | '));
});

check(
  'Plan: drag with a finger (touch) works too, up the list (build 008, iPhone)',
  async (ctx) => {
    const { context, page } = await openSessionOne(ctx);
    const cdp = await context.newCDPSession(page);
    const handle = await page.locator('#plan-items li:nth-child(5) .drag-handle').boundingBox();
    const target = await page.locator('#plan-items li:nth-child(2)').boundingBox();
    const x = handle.x + handle.width / 2;
    const touch = (type, y) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await touch('touchStart', handle.y + handle.height / 2);
    for (let y = handle.y + handle.height / 2; y >= target.y + target.height * 0.2; y -= 10)
      await touch('touchMove', y);
    await touch('touchEnd');
    await statusSays(page, 'Order saved');
    const names = await planNames(page);
    await context.close();
    assert(
      names.join('|') === 'Goblet squat|Side plank|Kettlebell deadlift|Reverse lunge|Pogo hops',
      'order: ' + names,
    );
  },
  { webkit: false }, // touch is sent with Chromium's test tools
);

check('Plan: the grip also moves an exercise with the arrow keys (build 008)', async (ctx) => {
  const { context, page } = await openSessionOne(ctx);
  await page.focus('#plan-items li:nth-child(2) .drag-handle');
  await page.keyboard.press('ArrowUp');
  await statusSays(page, 'Order saved');
  const names = await planNames(page);
  const focused = await page.evaluate(
    () => document.activeElement.closest('li')?.querySelector('.exercise-name')?.firstChild.textContent,
  );
  await context.close();
  assert(names[0] === 'Kettlebell deadlift', 'order: ' + names);
  assert(focused === 'Kettlebell deadlift', 'focus lost: ' + focused);
});

check('Plan: a drag that ends where it started saves nothing (build 008)', async (ctx) => {
  const { context, page } = await openSessionOne(ctx);
  const handle = await page.locator('#plan-items li:nth-child(2) .drag-handle').boundingBox();
  await page.mouse.move(handle.x + 10, handle.y + 10);
  await page.mouse.down();
  await page.mouse.move(handle.x + 10, handle.y + 18);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const said = await page.textContent('#plan-status');
  const changed = await page.locator('#plan-items .tag-edited').count();
  await context.close();
  assert(!/saved/.test(said) && changed === 0, 'something was saved: ' + said);
});

/* ---------- build 007: alerts ---------- */

/* A pretend phone that can take alerts: notifications allowed, a push service that hands out a made-up address
   (a real one needs Google's or Apple's push service, which checks can't reach). Keys are real P-256 keys. */
async function pushReadyPage(context) {
  await context.addInitScript(() => {
    let subscription = null;
    const make = async () => {
      const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
      const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
      const b64 = (b) =>
        btoa(String.fromCharCode(...b))
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/, '');
      const endpoint = 'https://push.example/send/' + crypto.randomUUID();
      return {
        endpoint,
        toJSON: () => ({ endpoint, keys: { p256dh: b64(raw), auth: b64(crypto.getRandomValues(new Uint8Array(16))) } }),
        unsubscribe: async () => {
          subscription = null;
          return true;
        },
      };
    };
    const pushManager = {
      getSubscription: async () => subscription,
      subscribe: async (options) => {
        window.__appKey = options.applicationServerKey;
        subscription = await make();
        return subscription;
      },
    };
    const reg = { pushManager };
    window.PushManager = function PushManager() {};
    Object.defineProperty(navigator, 'serviceWorker', {
      value: { ready: Promise.resolve(reg), register: async () => reg, addEventListener() {}, controller: null },
    });
    window.Notification = { permission: 'default', requestPermission: async () => 'granted' };
  });
}

async function openAlerts(ctx) {
  await freshPlan();
  await owner('delete from private.push_subscription');
  await owner('delete from app.alert_settings');
  await owner('delete from private.alert_test');
  const context = await ctx.browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await context.addCookies([await signedInCookie(ctx.base)]);
  await pushReadyPage(context);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push('script error: ' + e.message));
  await page.goto(ctx.base + '/');
  await page.waitForSelector('#today-title:not(:empty)');
  await page.click('.tab[data-screen="alerts"]');
  await page.waitForFunction(() => document.getElementById('alerts-phone-status').textContent.length > 0);
  return { context, page, problems };
}
const alertsSay = (page, text) =>
  page.waitForFunction((t) => document.getElementById('alerts-status').textContent.includes(t), text);

check('Alerts: the starting times show, and a change is saved (build 007)', async (ctx) => {
  const { context, page, problems } = await openAlerts(ctx);
  assert(
    (await page.inputValue('#alert-morning')) === '07:30',
    'morning: ' + (await page.inputValue('#alert-morning')),
  );
  assert((await page.inputValue('#alert-evening')) === '19:00', 'evening');
  assert(await page.isChecked('#alert-rest'), 'rest-day message off');
  const label = await page.textContent('#alert-morning option[value="07:30"]');
  assert(label === '7:30am', 'time words: ' + label);
  await page.selectOption('#alert-morning', '06:45');
  await alertsSay(page, 'Saved');
  const kept = (await owner("select to_char(morning, 'HH24:MI') as m from app.alert_settings"))[0].m;
  await context.close();
  assert(kept === '06:45', 'saved as ' + kept);
  assert(!problems.length, problems.join(' | '));
});

check('Alerts: turning on this phone, a test alert, turning off (build 007)', async (ctx) => {
  const { context, page } = await openAlerts(ctx);
  assert(await page.isVisible('#btn-alerts-on'), 'no Turn on button');
  await page.click('#btn-alerts-on');
  await alertsSay(page, 'Alerts are on');
  assert(await page.isVisible('#btn-alerts-off'), 'no Turn off button');
  const keyLength = await page.evaluate(() => window.__appKey && window.__appKey.length);
  assert(keyLength === 65, 'the app’s public key was not handed to the phone: ' + keyLength);
  const phones = (await owner('select count(*)::int as n from private.push_subscription'))[0].n;
  assert(phones === 1, phones + ' phones saved');
  const before = pushed.length;
  await page.click('#btn-alerts-test');
  await alertsSay(page, 'Sent');
  assert(pushed.length === before + 1, 'nothing reached the push service');
  const sent = pushed.at(-1);
  assert(sent.init.headers['Content-Encoding'] === 'aes128gcm', 'not encrypted');
  assert(/^vapid t=/.test(sent.init.headers.Authorization), 'not signed');
  await page.click('#btn-alerts-off');
  await alertsSay(page, 'Alerts are off');
  const left = (await owner('select count(*)::int as n from private.push_subscription'))[0].n;
  await context.close();
  assert(left === 0, left + ' phones still saved');
});

check('Alerts: a test with no phone turned on says what to do (build 007)', async (ctx) => {
  const { context, page } = await openAlerts(ctx);
  await page.click('#btn-alerts-test');
  await alertsSay(page, 'Turn on alerts');
  await context.close();
});

check('Alerts: on an iPhone in Safari (not the Home Screen app), it shows how to add it (build 007)', async (ctx) => {
  const context = await ctx.browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  });
  await context.addCookies([await signedInCookie(ctx.base)]);
  const page = await context.newPage();
  await page.goto(ctx.base + '/');
  await page.waitForSelector('#today-title:not(:empty)');
  await page.click('.tab[data-screen="alerts"]');
  await page.waitForFunction(() => !document.getElementById('alerts-home-guide').hidden);
  const turnOn = await page.isVisible('#btn-alerts-on');
  const words = await page.textContent('#alerts-home-guide');
  await context.close();
  assert(!turnOn, 'Turn on shows where it can’t work');
  assert(/Add to Home Screen/.test(words), 'guide: ' + words);
});

check(
  'Alerts: an alert arriving shows on the phone with its words (build 007)',
  async (ctx) => {
    // Chromium's lightweight "headless shell" refuses notifications, so this check uses the full browser.
    const full = await chromium.launch({ channel: 'chromium' });
    const { context, page } = await open({ browser: full }, ctx.base, {
      serviceWorkers: 'allow',
      permissions: ['notifications'],
    });
    await page.evaluate(() => navigator.serviceWorker.ready);
    const cdp = await context.newCDPSession(page);
    const registrations = [];
    cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => registrations.push(...e.registrations));
    await cdp.send('ServiceWorker.enable');
    await page.waitForTimeout(300);
    const reg = registrations.find((r) => r.scopeURL.startsWith(ctx.base) && !r.isDeleted);
    assert(reg, 'no offline worker registered');
    await cdp.send('ServiceWorker.deliverPushMessage', {
      origin: ctx.base,
      registrationId: reg.registrationId,
      data: JSON.stringify({ title: 'On your marks…', body: 'Strength A – Legs, hips & bone.', tag: 'morning' }),
    });
    let shown = [];
    for (let i = 0; i < 30 && !shown.length; i++) {
      await page.waitForTimeout(100);
      shown = await page.evaluate(async () =>
        (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => [n.title, n.body, n.tag]),
      );
    }
    await context.close();
    await full.close();
    assert(
      JSON.stringify(shown[0]) === JSON.stringify(['Baseline', 'Strength A – Legs, hips & bone.', 'morning']),
      'shown: ' + JSON.stringify(shown),
    );
  },
  { webkit: false }, // Chromium's test tools deliver the alert
);

/* ---------- build 003: signing in ---------- */

check('Signed out: only the sign-in screen shows (build 003)', async (ctx) => {
  const { context, page, problems } = await open(ctx, ctx.base, { signedIn: false });
  const tabs = await page.isVisible('#tabs');
  const today = await page.isVisible('#today-title');
  const button = await page.isVisible('#btn-signin');
  await context.close();
  assert(button, 'no Sign in button');
  assert(!tabs && !today, 'the app shows while signed out');
  assert(!problems.length, problems.join(' | '));
});

check(
  'Face ID end to end: set up with a code, sign out, sign in, stay signed in (build 003)',
  async (ctx) => {
    const code = (await owner('select private.new_setup_code() as c'))[0].c;
    const { context, page, problems } = await open(ctx, ctx.base, { signedIn: false });
    await virtualFaceId(page);
    await page.click('#btn-show-setup');
    await page.fill('#setup-code', code.toLowerCase().replace(/-/g, ' '));
    await page.click('#btn-setup');
    await page.waitForSelector('#today-list li', { state: 'visible' });
    const cookies = await context.cookies();
    const session = cookies.find((c) => c.name === 'oym_session');
    assert(session && session.httpOnly && session.sameSite === 'Strict', 'session cookie: ' + JSON.stringify(session));
    assert((await page.textContent('#account-name')) === 'Mark', 'not signed in as Mark');
    // sign out
    await page.click('.tab[data-screen="alerts"]');
    await page.click('#btn-signout');
    await page.waitForSelector('#screen-signin:not([hidden])');
    // sign in with Face ID
    await page.click('#btn-signin');
    await page.waitForSelector('#today-list li', { state: 'visible' });
    // still signed in after a reload
    await page.reload();
    await page.waitForSelector('#today-list li', { state: 'visible' });
    await context.close();
    assert(!problems.length, problems.join(' | '));
  },
  { webkit: false }, // WebKit has no pretend Face ID
);

check(
  'A used setup code is refused, in plain words (build 003)',
  async (ctx) => {
    const code = (await owner('select private.new_setup_code() as c'))[0].c;
    const first = await open(ctx, ctx.base, { signedIn: false });
    await virtualFaceId(first.page);
    await first.page.click('#btn-show-setup');
    await first.page.fill('#setup-code', code);
    await first.page.click('#btn-setup');
    await first.page.waitForSelector('#today-list li', { state: 'visible' });
    await first.context.close();
    const second = await open(ctx, ctx.base, { signedIn: false });
    await virtualFaceId(second.page);
    await second.page.click('#btn-show-setup');
    await second.page.fill('#setup-code', code);
    await second.page.click('#btn-setup');
    await second.page.waitForFunction(() => document.getElementById('signin-status').textContent.length > 0);
    const said = await second.page.textContent('#signin-status');
    await second.context.close();
    assert(/didn't work/.test(said), 'said: ' + said);
  },
  { webkit: false },
);

check('A wrong setup code gets a kind message, not a technical one (build 003)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base, { signedIn: false });
  await page.click('#btn-show-setup');
  await page.fill('#setup-code', 'NOPE-NOPE-NO');
  await page.click('#btn-setup');
  await page.waitForFunction(() => document.getElementById('signin-status').textContent.length > 0);
  const said = await page.textContent('#signin-status');
  await context.close();
  await owner('delete from private.setup_attempt'); // so the hourly limit doesn't trip later checks
  assert(/didn't work|Face ID can/.test(said), 'said: ' + said);
});

check('Signing out sticks on the phone even with no signal (build 003, lesson from Life Laundry)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base);
  server.dead.add('/api/signout');
  try {
    await page.click('.tab[data-screen="alerts"]');
    await page.click('#btn-signout');
    await page.waitForSelector('#screen-signin:not([hidden])');
    await page.reload(); // the server never heard; the session is still live there
    await page.waitForSelector('#screen-signin:not([hidden])');
    assert(!(await page.isVisible('#tabs')), 'signed back in by itself after a reload');
  } finally {
    server.dead.delete('/api/signout');
  }
  // with signal back, opening the app tells the server again, which ends the session
  const before = (await owner('select count(*)::int as n from private.session'))[0].n;
  await page.reload();
  await page.waitForSelector('#screen-signin:not([hidden])');
  await page.waitForTimeout(300);
  const after = (await owner('select count(*)::int as n from private.session'))[0].n;
  await context.close();
  assert(after === before - 1, `session not ended: ${before} then ${after}`);
});

check('Changes are only accepted from the app’s own page (build 003)', async (ctx) => {
  for (const headers of [{ Origin: 'https://evil.example' }, {}]) {
    const answer = await fetch(ctx.base + '/api/signin/start', { method: 'POST', headers, body: '{}' });
    assert(answer.status === 403, 'answered ' + answer.status + ' to ' + JSON.stringify(headers));
  }
  const fine = await fetch(ctx.base + '/api/signin/start', { method: 'POST', headers: { Origin: ctx.base } });
  assert(fine.status === 200, 'the app’s own page was refused: ' + fine.status);
});

check('An odd setup error gets plain words in Chromium and WebKit (Build 012, review 2)', async (ctx) => {
  const { context, page } = await open(ctx, ctx.base, { signedIn: false });
  await page.route('**/api/setup/start', (route) =>
    route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"constructor"}' }),
  );
  await page.click('#btn-show-setup');
  await page.fill('#setup-code', 'ABCD-EFGH-JK');
  await page.evaluate(() => {
    // pretend this browser can do passkeys, so the request is made
    if (typeof window.PublicKeyCredential !== 'function') window.PublicKeyCredential = function () {};
    if (!navigator.credentials) Object.defineProperty(navigator, 'credentials', { value: {} });
  });
  await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === '/api/setup/start'),
    page.click('#btn-setup'),
  ]);
  await page.waitForFunction(() => document.getElementById('signin-status').textContent.length > 0);
  const said = await page.textContent('#signin-status');
  await context.close();
  assert(said === 'Something went wrong. Try again.', 'said: ' + said);
});

/* ---------- run ---------- */
const srv = await startServer();
const base = 'http://localhost:' + srv.address().port; // passkeys need a name, not a number, for the address
ENV.APP_ORIGIN = base;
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
