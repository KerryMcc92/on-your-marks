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

async function api(request, env, url) {
  if (url.pathname === '/api/health') {
    if (request.method !== 'GET') return json({ error: 'not-allowed' }, 405, { Allow: 'GET' });
    return json({
      ok: true,
      build: BUILD,
      environment: env.ENVIRONMENT || 'unknown',
      database: await databaseHealth(env),
    });
  }
  return json({ error: 'not-found' }, 404);
}

export default {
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
