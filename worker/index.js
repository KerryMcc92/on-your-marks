/* On Your Marks – the Worker.

   One Cloudflare Worker does everything (Kerry: "A", 6 Dec 2026):
   - serves the app's files (from public/, with the headers in public/_headers);
   - answers the app's API at /api/… (only these requests run this code first – wrangler.jsonc, run_worker_first);
   - from build 006, sends the alerts on a schedule.

   /api/health says the Worker is up, which build and environment it is, and (build 002) whether it can reach the
   database – through api.ping(), which says nothing about Mark. The Worker is the only thing that talks to the
   database (worker/db.js); the browser never holds a database key.

   Every API answer: JSON, never cached, the same protections as the app's files, and never internal error text. */

import { BUILD } from './build.js';
import { database } from './db.js';
import {
  Refusal,
  checkOrigin,
  clearCookie,
  readJson,
  sessionCookie,
  setupFinish,
  setupStart,
  signinFinish,
  signinStart,
  signout,
  tokenFrom,
  whoami,
} from './auth.js';
import { TODAY_ROUTES, todayRoute } from './today.js';
import { PLAN_ROUTES, planRoute } from './plan.js';
import { ALERT_ROUTES, alertRoute, runAlerts } from './alerts.js';

const API_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Strict-Transport-Security': 'max-age=31536000',
};

export function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...API_HEADERS, ...extra } });
}

/* 'ok', 'not-set' (no DATABASE_URL secret yet) or 'unreachable' – never the reason, which could carry details. */
async function databaseHealth(env) {
  const sql = database(env);
  if (!sql) return 'not-set';
  try {
    const rows = await sql.query('select api.ping() as answer');
    return rows && rows[0] && rows[0].answer && rows[0].answer.ok === true ? 'ok' : 'unreachable';
  } catch {
    return 'unreachable';
  }
}

/* Signing in (build 003), Today (build 004), the Plan (build 005) and Alerts (build 007). Each route and its method; a POST changes something, so its Origin
   must be the app's. */
const ROUTES = {
  ...TODAY_ROUTES,
  ...PLAN_ROUTES,
  ...ALERT_ROUTES,
  '/api/me': 'GET',
  '/api/setup/start': 'POST',
  '/api/setup/finish': 'POST',
  '/api/signin/start': 'POST',
  '/api/signin/finish': 'POST',
  '/api/signout': 'POST',
};

/* The Cloudflare-provided client address stays at the edge. Use a shared bucket if it is absent. */
async function publicApiLimit(request, env, flow) {
  const address = request.headers.get('CF-Connecting-IP') || 'unknown';
  const limiter = env.PUBLIC_API_LIMIT;
  if (!limiter) return json({ error: 'not-ready' }, 503);
  try {
    const result = await limiter.limit({ key: flow + ':' + address });
    if (!result.success) return json({ error: 'too-many-tries' }, 429, { 'Retry-After': '60' });
  } catch {
    return json({ error: 'not-ready' }, 503);
  }
  return null;
}

async function signedInRoute(request, env, path) {
  const method = ROUTES[path];
  if (request.method !== method) return json({ error: 'not-allowed' }, 405, { Allow: method });
  if (method === 'POST') checkOrigin(request, env);
  const flow = path.startsWith('/api/setup/') ? 'setup' : path.startsWith('/api/signin/') ? 'signin' : null;
  if (flow) {
    const limited = await publicApiLimit(request, env, flow);
    if (limited) return limited;
  }
  const sql = database(env);
  if (!sql) return json({ error: 'not-ready' }, 503);

  if (path === '/api/me') {
    const me = await whoami(sql, env, request);
    const token = tokenFrom(request, env);
    // Signed in: the cookie is sent again, so it keeps going for 90 days after each use, as the session does.
    if (me) return json({ signedIn: true, name: me.name }, 200, { 'Set-Cookie': sessionCookie(env, token) });
    return json({ signedIn: false }, 200, token ? { 'Set-Cookie': clearCookie(env) } : {});
  }
  if (path === '/api/signout') {
    await signout(sql, env, request);
    return json({ signedIn: false }, 200, { 'Set-Cookie': clearCookie(env) });
  }
  if (path === '/api/signin/start') return json(await signinStart(sql, env));
  if (Object.hasOwn(PLAN_ROUTES, path)) return json(await planRoute(sql, env, request, path, await readJson(request)));
  if (Object.hasOwn(ALERT_ROUTES, path))
    return json(await alertRoute(sql, env, request, path, await readJson(request)));
  if (Object.hasOwn(TODAY_ROUTES, path)) {
    const body = method === 'POST' ? await readJson(request) : {};
    return json(await todayRoute(sql, env, request, path, body));
  }
  const body = await readJson(request);
  if (path === '/api/setup/start') return json(await setupStart(sql, env, body));
  const done = path === '/api/setup/finish' ? await setupFinish(sql, env, body) : await signinFinish(sql, env, body);
  return json({ signedIn: true, name: done.name }, 200, { 'Set-Cookie': sessionCookie(env, done.token) });
}

async function api(request, env, url) {
  if (url.pathname === '/api/health') {
    if (request.method !== 'GET') return json({ error: 'not-allowed' }, 405, { Allow: 'GET' });
    const limited = await publicApiLimit(request, env, 'health');
    if (limited) return limited;
    return json({
      ok: true,
      build: BUILD,
      environment: env.ENVIRONMENT || 'unknown',
      database: await databaseHealth(env),
    });
  }
  if (Object.hasOwn(ROUTES, url.pathname)) {
    try {
      return await signedInRoute(request, env, url.pathname);
    } catch (e) {
      if (e instanceof Refusal) {
        const headers = e.status === 429 ? { 'Retry-After': '60' } : {};
        return json({ error: e.code }, e.status, headers);
      }
      throw e;
    }
  }
  return json({ error: 'not-found' }, 404);
}

export default {
  /* The alert schedule (build 007): every 15 minutes (wrangler.jsonc, triggers). Never lets a failure escape:
     the next run simply tries again, and nothing it sends is claimed twice. */
  async scheduled(event, env, ctx) {
    const sql = database(env);
    if (!sql || !env.APP_ORIGIN) return;
    ctx.waitUntil(runAlerts(sql, env).catch(() => {}));
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await api(request, env, url);
      } catch {
        return json({ error: 'server' }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
};
