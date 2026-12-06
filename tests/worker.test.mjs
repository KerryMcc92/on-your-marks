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

/* ---------- build 003: signing in ---------- */

const APP = 'https://oym.test';
const signinEnv = { ...env, APP_ORIGIN: APP, DATABASE_URL: 'postgresql://oym_worker:x@db.test/neondb' };

test('changes are refused unless they come from the app’s own page (build 003)', async () => {
  const seen = fakeDatabase([{ v: { challengeId: '00000000-0000-4000-8000-000000000000' } }]);
  for (const origin of [null, 'https://evil.example', 'http://oym.test']) {
    const headers = origin ? { Origin: origin } : {};
    const answer = await worker.fetch(
      new Request(APP + '/api/signin/start', { method: 'POST', headers, body: '{}' }),
      signinEnv,
    );
    assert.equal(answer.status, 403, 'origin ' + origin);
  }
  assert.equal(seen.queries.length, 0, 'the database was asked anyway');
});

test('not signed in: /api/me says so, without asking the database for a missing cookie (build 003)', async () => {
  const seen = fakeDatabase([]);
  const answer = await worker.fetch(new Request(APP + '/api/me'), signinEnv);
  assert.deepEqual(await answer.json(), { signedIn: false });
  assert.equal(seen.queries.length, 0);
});

test('signed in: the cookie is refreshed for another 90 days, HttpOnly, Secure, SameSite=Strict (build 003)', async () => {
  fakeDatabase([{ v: { name: 'Mark' } }]);
  const token = 't'.repeat(43);
  const answer = await worker.fetch(
    new Request(APP + '/api/me', { headers: { Cookie: '__Host-oym_session=' + token } }),
    signinEnv,
  );
  assert.deepEqual(await answer.json(), { signedIn: true, name: 'Mark' });
  const set = answer.headers.get('set-cookie');
  assert.match(set, /^__Host-oym_session=t{43}; Path=\/; Max-Age=7776000; HttpOnly; Secure; SameSite=Strict$/);
});

test('a refused session clears the cookie (build 003)', async () => {
  const refused = Object.assign(new Error('not signed in'), { code: '42501' });
  fakeDatabase(refused);
  const answer = await worker.fetch(
    new Request(APP + '/api/me', { headers: { Cookie: '__Host-oym_session=' + 't'.repeat(43) } }),
    signinEnv,
  );
  assert.deepEqual(await answer.json(), { signedIn: false });
  assert.match(answer.headers.get('set-cookie'), /Max-Age=0/);
});

test('sign-in refuses a bad body and a missing database, without details (build 003)', async () => {
  fakeDatabase([]);
  const bad = await worker.fetch(
    new Request(APP + '/api/setup/start', { method: 'POST', headers: { Origin: APP }, body: 'not json' }),
    signinEnv,
  );
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: 'bad-request' });
  const big = await worker.fetch(
    new Request(APP + '/api/setup/start', { method: 'POST', headers: { Origin: APP }, body: 'x'.repeat(30000) }),
    signinEnv,
  );
  assert.equal(big.status, 413);
  const noDb = await worker.fetch(
    new Request(APP + '/api/signin/start', { method: 'POST', headers: { Origin: APP }, body: '{}' }),
    { ...env, APP_ORIGIN: APP },
  );
  assert.equal(noDb.status, 503);
});

test('a wrong setup code is a 401 with a code the app can put in plain words (build 003)', async () => {
  fakeDatabase([{ v: { refused: 'code-not-recognised' } }]);
  const answer = await worker.fetch(
    new Request(APP + '/api/setup/start', {
      method: 'POST',
      headers: { Origin: APP },
      body: JSON.stringify({ code: 'NOPE' }),
    }),
    signinEnv,
  );
  assert.equal(answer.status, 401);
  assert.deepEqual(await answer.json(), { error: 'code-not-recognised' });
});

/* ---------- build 004: Today ---------- */

const signedIn = { Origin: APP, Cookie: '__Host-oym_session=' + 't'.repeat(43) };

test('Today needs Mark’s session, and never asks the database without one (build 004)', async () => {
  const seen = fakeDatabase([{ v: { state: 'ready' } }]);
  const answer = await worker.fetch(new Request(APP + '/api/today'), signinEnv);
  assert.equal(answer.status, 401);
  assert.equal(seen.queries.length, 0);
});

test('Today passes the session and the tap to the database, exactly (build 004)', async () => {
  const seen = fakeDatabase([{ v: { state: 'ready' } }]);
  const post = (path, body) =>
    worker.fetch(new Request(APP + path, { method: 'POST', headers: signedIn, body: JSON.stringify(body) }), signinEnv);
  await post('/api/today/tick', { item: '11111111-2222-4333-8444-555555555555', done: true });
  await post('/api/today/weight', { item: '11111111-2222-4333-8444-555555555555', weightKg: 16 });
  await post('/api/today/weight', { item: '11111111-2222-4333-8444-555555555555', weightKg: null });
  await post('/api/today/finish', { feel: 'right' });
  await post('/api/today/tomorrow', {});
  assert.deepEqual(
    seen.queries.map((q) => [q.text, q.params]),
    [
      ['select api.tick($1, $2::uuid, $3) as v', ['t'.repeat(43), '11111111-2222-4333-8444-555555555555', true]],
      [
        'select api.set_weight($1, $2::uuid, $3::numeric) as v',
        ['t'.repeat(43), '11111111-2222-4333-8444-555555555555', 16],
      ],
      [
        'select api.set_weight($1, $2::uuid, $3::numeric) as v',
        ['t'.repeat(43), '11111111-2222-4333-8444-555555555555', null],
      ],
      ['select api.finish($1, $2) as v', ['t'.repeat(43), 'right']],
      ['select api.move_to_tomorrow($1) as v', ['t'.repeat(43)]],
    ],
  );
});

test('Today refuses odd taps before reaching the database (build 004)', async () => {
  const seen = fakeDatabase([{ v: {} }]);
  for (const [path, body] of [
    ['/api/today/tick', { item: 2, done: true }],
    ['/api/today/tick', { item: '11111111-2222-4333-8444-555555555555', done: 'yes' }],
    ['/api/today/tick', { item: "x'; drop table app.plan_item; --", done: true }],
    ['/api/today/weight', { item: '11111111-2222-4333-8444-555555555555', weightKg: '16' }],
    ['/api/today/finish', { feel: 'brilliant' }],
  ]) {
    const answer = await worker.fetch(
      new Request(APP + path, { method: 'POST', headers: signedIn, body: JSON.stringify(body) }),
      signinEnv,
    );
    assert.equal(answer.status, 400, path + ' ' + JSON.stringify(body));
  }
  assert.equal(seen.queries.length, 0);
});

test('“Not now” from the database (e.g. ticking on a rest day) is a 409, without details (build 004)', async () => {
  fakeDatabase(Object.assign(new Error('nothing to do today'), { code: '55000' }));
  const answer = await worker.fetch(
    new Request(APP + '/api/today/skip', { method: 'POST', headers: signedIn, body: '{}' }),
    signinEnv,
  );
  assert.equal(answer.status, 409);
  assert.deepEqual(await answer.json(), { error: 'not-now' });
});

/* ---------- build 005: the Plan ---------- */

test('the Plan needs Mark’s session and the app’s own page (build 005)', async () => {
  const seen = fakeDatabase([{ v: {} }]);
  const noCookie = await worker.fetch(
    new Request(APP + '/api/plan', { method: 'POST', headers: { Origin: APP }, body: '{}' }),
    signinEnv,
  );
  assert.equal(noCookie.status, 401);
  const elsewhere = await worker.fetch(
    new Request(APP + '/api/plan', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', Cookie: signedIn.Cookie },
      body: '{}',
    }),
    signinEnv,
  );
  assert.equal(elsewhere.status, 403);
  assert.equal(seen.queries.length, 0);
});

test('the Plan passes only the known fields, as text, to the database (build 005)', async () => {
  const seen = fakeDatabase([{ v: { items: [] } }]);
  const answer = await worker.fetch(
    new Request(APP + '/api/plan/save', {
      method: 'POST',
      headers: signedIn,
      body: JSON.stringify({
        item: null,
        position: 1,
        round: 2,
        scope: 'all',
        fields: { name: 'Calf raises', sets: 2, reps: '15', weighted: false, sneaky: 'drop table' },
      }),
    }),
    signinEnv,
  );
  assert.equal(answer.status, 200);
  const [token, item, position, round, fields, scope] = seen.queries[0].params;
  assert.deepEqual([token, item, position, round, scope], ['t'.repeat(43), null, 1, 2, 'all']);
  assert.deepEqual(JSON.parse(fields), {
    name: 'Calf raises',
    sets: '2',
    reps: '15',
    duration: '',
    note: '',
    weighted: false,
  });
});

test('the Plan refuses odd requests before the database (build 005)', async () => {
  const seen = fakeDatabase([{ v: {} }]);
  for (const [path, body] of [
    ['/api/plan/session', { position: 7, round: 1 }],
    ['/api/plan/session', { position: 1, round: 5 }],
    ['/api/plan/save', { item: null, position: 1, round: 1, scope: 'sometimes', fields: { name: 'x' } }],
    ['/api/plan/save', { item: null, position: 1, round: 1, scope: 'round', fields: 'x' }],
    ['/api/plan/save', { item: null, position: 1, round: 1, scope: 'round', fields: { name: 'x'.repeat(500) } }],
    ['/api/plan/move', { item: '11111111-2222-4333-8444-555555555555', step: 2 }],
    ['/api/plan/remove', { item: 'nope', scope: 'round' }],
  ]) {
    const answer = await worker.fetch(
      new Request(APP + path, { method: 'POST', headers: signedIn, body: JSON.stringify(body) }),
      signinEnv,
    );
    assert.equal(answer.status, 400, path + ' ' + JSON.stringify(body));
  }
  assert.equal(seen.queries.length, 0);
});
