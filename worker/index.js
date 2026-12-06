/* On Your Marks – the Worker.

   One Cloudflare Worker does everything (Kerry: "A", 6 Dec 2026):
   - serves the app's files (from public/, with the headers in public/_headers);
   - answers the app's API at /api/… (only these requests run this code first – wrangler.jsonc, run_worker_first);
   - from build 006, sends the alerts on a schedule.

   Build 001: only /api/health, which says the Worker is up and which build and environment it is.
   The Worker will be the only thing that talks to the database (build 002); the browser never holds a database key.

   Every API answer: JSON, never cached, the same protections as the app's files, and never internal error text. */

import { BUILD } from './build.js';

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

async function api(request, env, url) {
  if (url.pathname === '/api/health') {
    if (request.method !== 'GET') return json({ error: 'not-allowed' }, 405, { Allow: 'GET' });
    return json({ ok: true, build: BUILD, environment: env.ENVIRONMENT || 'unknown' });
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
