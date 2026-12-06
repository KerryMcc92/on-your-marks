/* On Your Marks – the Worker's own checks (build 001), with a stand-in for Cloudflare's file store.
   Run: node tests/worker.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { BUILD } from '../worker/build.js';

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
  assert.deepEqual(await answer.json(), { ok: true, build: BUILD, environment: 'checks' });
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
