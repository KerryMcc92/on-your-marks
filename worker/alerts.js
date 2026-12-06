/* Alerts (build 007): the Alerts screen's API, and the schedule that sends the morning, evening and rest-day
   alerts. The database decides what's due and claims it (so nothing goes twice); this sends it. */

import { Refusal, call, tokenFrom } from './auth.js';
import { makeSigningKey, sendTo } from './push.js';

const MOST_PER_RUN = 40; // a Worker run may make 50 requests in all (lesson): sends plus a few database calls

/** The public half of the signing key, made (once, ever) if there isn't one yet. */
async function publicKey(sql) {
  const existing = await call(sql, 'select api.push_public_key() as v', []);
  if (existing) return existing;
  const made = await makeSigningKey();
  return call(sql, 'select api.push_key_save($1, $2::jsonb) as v', [made.publicKey, JSON.stringify(made.privateJwk)]);
}

/** Sends alerts to phones and tells the database how it went. Returns how many were delivered. */
async function deliver(sql, env, alerts, fetchFn) {
  const jobs = [];
  for (const alert of alerts) for (const phone of alert.phones || []) jobs.push({ alert, phone });
  if (!jobs.length) return 0;
  const key = await call(sql, 'select api.push_signing_key() as v', []);
  if (!key) return 0;
  const subject = new URL(env.APP_ORIGIN).origin;
  const results = [];
  for (const { alert, phone } of jobs.slice(0, MOST_PER_RUN)) {
    const r = await sendTo(phone, alert, key, subject, fetchFn);
    results.push({ id: phone.id, ok: r.ok, gone: r.gone });
  }
  await call(sql, 'select api.push_results($1::jsonb) as v', [JSON.stringify(results)]);
  return results.filter((r) => r.ok).length;
}

/** The schedule (every 15 minutes): whatever's due now. */
export async function runAlerts(sql, env, fetchFn = fetch) {
  const due = await call(sql, 'select api.alerts_due() as v', []);
  return deliver(sql, env, due || [], fetchFn);
}

const ENDPOINT = /^https:\/\/[^\s]{1,990}$/;
const KEY = /^[A-Za-z0-9_-]{1,200}$/;

const STEPS = {
  '/api/alerts': async (sql, token) => ({
    ...(await call(sql, 'select api.alert_settings($1) as v', [token], 'not-signed-in')),
    publicKey: await publicKey(sql),
  }),
  '/api/alerts/save': (sql, token, body) => {
    const s = body.settings;
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Refusal(400, 'bad-request');
    const settings = {};
    for (const k of ['morningOn', 'eveningOn', 'restOn']) {
      if (s[k] !== undefined) {
        if (typeof s[k] !== 'boolean') throw new Refusal(400, 'bad-request');
        settings[k] = s[k];
      }
    }
    for (const k of ['morning', 'evening']) {
      if (s[k] !== undefined) {
        if (typeof s[k] !== 'string' || !/^\d{2}:\d{2}$/.test(s[k])) throw new Refusal(400, 'bad-request');
        settings[k] = s[k];
      }
    }
    return call(
      sql,
      'select api.alert_settings_save($1, $2::jsonb) as v',
      [token, JSON.stringify(settings)],
      'not-signed-in',
    );
  },
  '/api/alerts/subscribe': (sql, token, body) => {
    const keys = body.keys || {};
    if (!ENDPOINT.test(body.endpoint || '') || !KEY.test(keys.p256dh || '') || !KEY.test(keys.auth || '')) {
      throw new Refusal(400, 'bad-request');
    }
    return call(
      sql,
      'select api.push_subscribe($1, $2, $3, $4) as v',
      [token, body.endpoint, keys.p256dh, keys.auth],
      'not-signed-in',
    );
  },
  '/api/alerts/unsubscribe': (sql, token, body) => {
    if (!ENDPOINT.test(body.endpoint || '')) throw new Refusal(400, 'bad-request');
    return call(sql, 'select api.push_unsubscribe($1, $2) as v', [token, body.endpoint], 'not-signed-in');
  },
  '/api/alerts/test': async (sql, token, body, env, fetchFn) => {
    const test = await call(sql, 'select api.alert_test($1) as v', [token], 'not-signed-in');
    const sent = await deliver(sql, env, [test], fetchFn);
    return { phones: test.phones.length, sent };
  },
};

export const ALERT_ROUTES = Object.fromEntries(Object.keys(STEPS).map((path) => [path, 'POST']));

export async function alertRoute(sql, env, request, path, body, fetchFn = fetch) {
  const token = tokenFrom(request, env);
  if (!token) throw new Refusal(401, 'not-signed-in');
  // Only the routes listed above – never a name every object has (Semgrep, build 007).
  const step = Object.hasOwn(STEPS, path) ? STEPS[path] : null;
  if (typeof step !== 'function') throw new Refusal(404, 'not-found');
  return step(sql, token, body || {}, env, fetchFn);
}
