/* On Your Marks – the Worker's own checks (build 001), with a stand-in for Cloudflare's file store.
   Run: node tests/worker.test.mjs */
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';
import { BUILD } from '../worker/build.js';
import { useDatabaseFactory } from '../worker/db.js';

const served = [];
const env = {
  ENVIRONMENT: 'checks',
  PUBLIC_API_LIMIT: { limit: async () => ({ success: true }) },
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

/* ---------- build 007: alerts ---------- */

import { encryptFor, fromBase64url, makeSigningKey, sendTo, toBase64url, vapidToken } from '../worker/push.js';
import { runAlerts } from '../worker/alerts.js';

/** A pretend phone: its own keys, as a real browser would make them, and a way to read what it's sent. */
async function pretendPhone(endpoint = 'https://push.example/send/abc') {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const p256dh = toBase64url(await crypto.subtle.exportKey('raw', pair.publicKey));
  const auth = toBase64url(crypto.getRandomValues(new Uint8Array(16)));
  const hkdf = async (salt, ikm, info, n) =>
    new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt, info },
        await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']),
        n * 8,
      ),
    );
  const te = new TextEncoder();
  async function read(body) {
    const b = new Uint8Array(body);
    const salt = b.slice(0, 16);
    const idlen = b[20];
    const asPublic = b.slice(21, 21 + idlen);
    const sealed = b.slice(21 + idlen);
    const theirs = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const shared = new Uint8Array(
      await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, pair.privateKey, 256),
    );
    const uaPublic = fromBase64url(p256dh);
    const info = new Uint8Array([...te.encode('WebPush: info\0'), ...uaPublic, ...asPublic]);
    const ikm = await hkdf(fromBase64url(auth), shared, info, 32);
    const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
    const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
    const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, sealed));
    assert.equal(plain.at(-1), 2, 'no end-of-message mark');
    return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
  }
  return { phone: { id: crypto.randomUUID(), endpoint, p256dh, auth }, read };
}

test('an alert is encrypted so only that phone can read it (RFC 8291) (build 007)', async () => {
  const { phone, read } = await pretendPhone();
  const body = await encryptFor(phone, JSON.stringify({ title: 'On your marks…', body: 'Strength A' }));
  assert.deepEqual(await read(body), { title: 'On your marks…', body: 'Strength A' });
  const other = await pretendPhone();
  await assert.rejects(other.read(body), 'another phone could read it');
});

test('each request is signed with the app’s key for that push service, 12 hours at most (VAPID) (build 007)', async () => {
  const key = await makeSigningKey();
  assert.match(key.publicKey, /^[A-Za-z0-9_-]{87}$/);
  const token = await vapidToken('https://push.example/send/abc', key, 'https://oym.test');
  const [h, c, sig] = token.split('.');
  const claims = JSON.parse(new TextDecoder().decode(fromBase64url(c)));
  assert.equal(claims.aud, 'https://push.example');
  assert.equal(claims.sub, 'https://oym.test');
  assert.ok(claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 12 * 3600 + 5);
  const pub = await crypto.subtle.importKey(
    'raw',
    fromBase64url(key.publicKey),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const good = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    pub,
    fromBase64url(sig),
    new TextEncoder().encode(`${h}.${c}`),
  );
  assert.ok(good, 'the signature does not check out');
});

test('sending: the right headers; 410 means the phone is gone (build 007)', async () => {
  const key = await makeSigningKey();
  const { phone, read } = await pretendPhone();
  const seen = [];
  const fakeFetch = async (url, init) => {
    seen.push({ url, init });
    return new Response(null, { status: seen.length === 1 ? 201 : 410 });
  };
  const first = await sendTo(phone, { title: 'T', body: 'B', kind: 'morning' }, key, 'https://oym.test', fakeFetch);
  const second = await sendTo(phone, { title: 'T', body: 'B', kind: 'morning' }, key, 'https://oym.test', fakeFetch);
  assert.deepEqual(first, { ok: true, gone: false });
  assert.deepEqual(second, { ok: false, gone: true });
  const h = seen[0].init.headers;
  assert.equal(seen[0].url, phone.endpoint);
  assert.equal(h['Content-Encoding'], 'aes128gcm');
  assert.match(h.Authorization, new RegExp(`^vapid t=[^,]+, k=${key.publicKey}$`));
  assert.deepEqual(await read(seen[0].init.body), { title: 'T', body: 'B', tag: 'morning' });
});

test('the schedule sends what’s due to every phone and reports back, in one go (build 007)', async () => {
  const key = await makeSigningKey();
  const a = await pretendPhone('https://push.example/a');
  const b = await pretendPhone('https://push.example/b');
  const queries = [];
  useDatabaseFactory(() => ({
    query: async (text, params) => {
      queries.push({ text, params });
      if (text.includes('alerts_due')) {
        return [{ v: [{ kind: 'morning', title: 'On your marks…', body: 'Strength A', phones: [a.phone, b.phone] }] }];
      }
      if (text.includes('push_signing_key')) return [{ v: key }];
      return [{ v: null }];
    },
  }));
  const sent = [];
  const fakeFetch = async (url, init) => {
    sent.push({ url, init });
    return new Response(null, { status: url.endsWith('/a') ? 201 : 410 });
  };
  const { database } = await import('../worker/db.js');
  const delivered = await runAlerts(database(signinEnv), signinEnv, fakeFetch);
  assert.equal(delivered, 1);
  assert.deepEqual(
    sent.map((s) => s.url),
    ['https://push.example/a', 'https://push.example/b'],
  );
  assert.equal((await a.read(sent[0].init.body)).body, 'Strength A');
  const report = queries.find((q) => q.text.includes('push_results'));
  assert.deepEqual(JSON.parse(report.params[0]), [
    { id: a.phone.id, ok: true, gone: false },
    { id: b.phone.id, ok: false, gone: true },
  ]);
  assert.equal(queries.length, 3, 'more database calls than needed: ' + queries.map((q) => q.text));
});

test('the schedule does nothing – not even fetch the key – when nothing is due (build 007)', async () => {
  const queries = [];
  useDatabaseFactory(() => ({
    query: async (text) => {
      queries.push(text);
      return [{ v: [] }];
    },
  }));
  const { database } = await import('../worker/db.js');
  assert.equal(await runAlerts(database(signinEnv), signinEnv, async () => assert.fail('sent something')), 0);
  assert.equal(queries.length, 1);
});

test('the Alerts screen: needs a session; refuses odd settings and addresses before the database (build 007)', async () => {
  const seen = fakeDatabase([{ v: {} }]);
  const noCookie = await worker.fetch(
    new Request(APP + '/api/alerts', { method: 'POST', headers: { Origin: APP }, body: '{}' }),
    signinEnv,
  );
  assert.equal(noCookie.status, 401);
  for (const [path, body] of [
    ['/api/alerts/save', { settings: { morning: 7 } }],
    ['/api/alerts/save', { settings: { restOn: 'yes' } }],
    ['/api/alerts/subscribe', { endpoint: 'http://push.example/x', keys: { p256dh: 'a', auth: 'b' } }],
    ['/api/alerts/subscribe', { endpoint: 'https://push.example/x', keys: { p256dh: 'a b', auth: 'b' } }],
    ['/api/alerts/unsubscribe', { endpoint: 'javascript:alert(1)' }],
  ]) {
    const answer = await worker.fetch(
      new Request(APP + path, { method: 'POST', headers: signedIn, body: JSON.stringify(body) }),
      signinEnv,
    );
    assert.equal(answer.status, 400, path + ' ' + JSON.stringify(body));
  }
  assert.equal(seen.queries.length, 0);
});

test('the Alerts screen makes the signing key once, and hands out only its public half (build 007)', async () => {
  let saved = null;
  useDatabaseFactory(() => ({
    query: async (text, params) => {
      if (text.includes('alert_settings')) return [{ v: { morning: '07:30', phones: 0 } }];
      if (text.includes('push_public_key')) return [{ v: saved && saved.publicKey }];
      if (text.includes('push_key_save')) {
        saved = saved || { publicKey: params[0], privateJwk: JSON.parse(params[1]) };
        return [{ v: saved.publicKey }];
      }
      return [{ v: null }];
    },
  }));
  const ask = () =>
    worker.fetch(new Request(APP + '/api/alerts', { method: 'POST', headers: signedIn, body: '{}' }), signinEnv);
  const first = await (await ask()).json();
  const second = await (await ask()).json();
  assert.match(first.publicKey, /^[A-Za-z0-9_-]{87}$/);
  assert.equal(second.publicKey, first.publicKey, 'a second key was made');
  assert.ok(!JSON.stringify(first).includes(saved.privateJwk.d), 'the private key was handed out');
});

test('a second, independent reading: the reference library (http_ece) decrypts an alert too (build 007)', async () => {
  const nodeCrypto = await import('node:crypto');
  const { default: ece } = await import('http_ece');
  const ua = nodeCrypto.createECDH('prime256v1');
  ua.generateKeys();
  const auth = nodeCrypto.randomBytes(16);
  const body = await encryptFor({ p256dh: toBase64url(ua.getPublicKey()), auth: toBase64url(auth) }, 'Rest day');
  const plain = ece.decrypt(Buffer.from(body), { version: 'aes128gcm', privateKey: ua, authSecret: auth });
  assert.equal(plain.toString(), 'Rest day');
});

test('an alert route is only ever one of its own – not a name every object has (build 007, Semgrep)', async () => {
  const { alertRoute } = await import('../worker/alerts.js');
  const request = new Request(APP + '/api/alerts/constructor', { headers: signedIn });
  await assert.rejects(
    alertRoute(fakeDatabase([]) && { query: async () => [] }, signinEnv, request, 'constructor', {}),
    (e) => e.status === 404,
  );
});

/* ---------- build 008: dragging into a new order ---------- */

const ID = '11111111-2222-4333-8444-555555555555';

test('a new order goes to the database as a list of exercise ids; odd lists are refused first (build 008)', async () => {
  const seen = fakeDatabase([{ v: { items: [] } }]);
  const post = (body) =>
    worker.fetch(
      new Request(APP + '/api/plan/reorder', { method: 'POST', headers: signedIn, body: JSON.stringify(body) }),
      signinEnv,
    );
  const ok = await post({ position: 1, round: 2, items: [ID, ID.replace('1111', '2222')] });
  assert.equal(ok.status, 200);
  assert.deepEqual(seen.queries[0].params, ['t'.repeat(43), 1, 2, [ID, ID.replace('1111', '2222')]]);
  for (const bad of [
    { position: 1, round: 2, items: [] },
    { position: 1, round: 2, items: 'x' },
    { position: 1, round: 2, items: ['nope'] },
    { position: 1, round: 2, items: Array(21).fill(ID) },
    { position: 9, round: 2, items: [ID] },
  ]) {
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal(seen.queries.length, 1);
});

test('public auth and health budgets are scoped per caller and flow before Neon (Build 012, review 1)', async () => {
  const seen = fakeDatabase([{ v: { refused: 'code-not-recognised' }, answer: { ok: true } }]);
  const spent = new Set();
  const rateLimit = {
    limit: async ({ key }) => {
      const success = !spent.has(key);
      spent.add(key);
      return { success };
    },
  };
  const request = (path, address) =>
    worker.fetch(
      new Request(APP + path, {
        method: path === '/api/health' ? 'GET' : 'POST',
        headers: { Origin: APP, 'CF-Connecting-IP': address, 'X-Forwarded-For': 'ignored' },
      }),
      { ...signinEnv, PUBLIC_API_LIMIT: rateLimit },
    );

  const caller = '192.0.2.1';
  assert.equal((await request('/api/setup/start', caller)).status, 401);
  const refused = await request('/api/setup/finish', caller);
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get('Retry-After'), '60');
  assert.deepEqual(await refused.json(), { error: 'too-many-tries' });
  assert.equal((await request('/api/setup/start', '192.0.2.2')).status, 401);
  assert.equal((await request('/api/signin/finish', caller)).status, 400);
  assert.equal((await request('/api/signin/start', caller)).status, 429);
  assert.equal((await request('/api/health', caller)).status, 200);
  assert.equal((await request('/api/health', caller)).status, 429);
  assert.equal(seen.queries.length, 3);
});

test('the sign-in challenge budget returns a clear 429 (Build 012, review 1)', async () => {
  fakeDatabase([{ v: { refused: 'too-many-tries' } }]);
  const answer = await worker.fetch(
    new Request(APP + '/api/signin/start', { method: 'POST', headers: { Origin: APP } }),
    signinEnv,
  );
  assert.equal(answer.status, 429);
  assert.equal(answer.headers.get('Retry-After'), '60');
});

test('a missing or failed edge limiter stops calls before Neon (Build 012, review 1)', async () => {
  const seen = fakeDatabase([]);
  for (const binding of [
    undefined,
    {
      limit: async () => {
        throw new Error('unavailable');
      },
    },
  ]) {
    const response = await worker.fetch(
      new Request(APP + '/api/setup/start', { method: 'POST', headers: { Origin: APP } }),
      { ...signinEnv, PUBLIC_API_LIMIT: binding },
    );
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'not-ready' });
  }
  assert.equal(seen.queries.length, 0);
});

test('deploy waits for the same commit’s full checks workflow (Build 012, review 2)', () => {
  const deploy = readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  const checks = readFileSync(new URL('../.github/workflows/checks.yml', import.meta.url), 'utf8');
  assert.match(checks, /^ {2}workflow_call:/m);
  for (const job of ['checks', 'safari', 'security']) {
    assert.match(checks, new RegExp('^  ' + job + ':', 'm'));
  }
  assert.match(deploy, /^ {2}verify:\n(?: {4}[^\n]+\n)*? {4}uses: \.\/\.github\/workflows\/checks\.yml$/m);
  assert.match(deploy, /^ {2}deploy:\n {4}needs: verify$/m);
});
