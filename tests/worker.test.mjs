/* On Your Marks – the Worker's own checks (build 001), with a stand-in for Cloudflare's file store.
   Run: node tests/worker.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { BUILD } from '../worker/build.js';
import { useDatabaseFactory } from '../worker/db.js';

const served = [];
const env = {
  ENVIRONMENT: 'checks',
  ASSETS: {
    fetch: async (request) => {
      served.push(new URL(request.url).pathname);
      return new Response('file', { status: 200 });
    },
  },
};
const call = (path, init) => worker.fetch(new Request('https://oym.test' + path, init), env);

test('health answers ok with the build and the environment (build 001)', async () => {
  const answer = await call('/api/health');
  assert.equal(answer.status, 200);
  assert.deepEqual(await answer.json(), { ok: true, build: BUILD, environment: 'checks', database: 'not-set' });
  assert.equal(answer.headers.get('cache-control'), 'no-store');
  assert.match(answer.headers.get('content-type'), /^application\/json/);
});

test('health refuses anything but GET (build 001)', async () => {
  const answer = await call('/api/health', { method: 'POST', body: '{}' });
  assert.equal(answer.status, 405);
  assert.equal(answer.headers.get('allow'), 'GET');
});

test('an unknown API address is a 404, never handed to the file store (build 001)', async () => {
  served.length = 0;
  const answer = await call('/api/secret-thing');
  assert.equal(answer.status, 404);
  assert.deepEqual(served, []);
});

test('everything else is handed to the file store (build 001)', async () => {
  served.length = 0;
  const answer = await call('/parts/core.js');
  assert.equal(answer.status, 200);
  assert.deepEqual(served, ['/parts/core.js']);
});

test('an API answer never carries internal error text (build 001)', async () => {
  const broken = {
    ...env,
    get ENVIRONMENT() {
      throw new Error('internal detail: database password is wrong');
    },
  };
  const answer = await worker.fetch(new Request('https://oym.test/api/health'), broken);
  assert.equal(answer.status, 500);
  const text = await answer.text();
  assert.ok(!/internal detail|password/.test(text), 'leaked: ' + text);
});

/* ---------- build 002: the database ---------- */

/** A stand-in for Neon's library: records each query, answers with `reply` (or throws it if it's an Error). */
function fakeDatabase(reply) {
  const seen = { urls: [], queries: [] };
  useDatabaseFactory((url) => {
    seen.urls.push(url);
    return {
      query: async (text, params) => {
        seen.queries.push({ text, params });
        if (reply instanceof Error) throw reply;
        return reply;
      },
    };
  });
  return seen;
}

test('health reaches the database through api.ping only (build 002)', async () => {
  const seen = fakeDatabase([{ answer: { ok: true, migrations: 2 } }]);
  const answer = await worker.fetch(new Request('https://oym.test/api/health'), {
    ...env,
    DATABASE_URL: 'postgresql://oym_worker:not-a-real-password@db.test/neondb',
  });
  const body = await answer.json();
  assert.equal(body.database, 'ok');
  assert.deepEqual(seen.urls, ['postgresql://oym_worker:not-a-real-password@db.test/neondb']);
  assert.deepEqual(
    seen.queries.map((q) => q.text),
    ['select api.ping() as answer'],
  );
});

test('health says unreachable – and nothing more – when the database fails (build 002)', async () => {
  fakeDatabase(new Error('password authentication failed for user "oym_worker" at db.test'));
  const answer = await worker.fetch(new Request('https://oym.test/api/health'), {
    ...env,
    DATABASE_URL: 'postgresql://oym_worker:not-a-real-password@db.test/neondb',
  });
  const text = await answer.text();
  assert.equal(answer.status, 200);
  assert.equal(JSON.parse(text).database, 'unreachable');
  assert.ok(!/password|oym_worker|db\.test/.test(text), 'leaked: ' + text);
});

test('health says unreachable when the database answers oddly (build 002)', async () => {
  fakeDatabase([]);
  const answer = await worker.fetch(new Request('https://oym.test/api/health'), {
    ...env,
    DATABASE_URL: 'postgresql://oym_worker:x@db.test/neondb',
  });
  assert.equal((await answer.json()).database, 'unreachable');
});
