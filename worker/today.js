/* The Today screen's API (build 004). Every call needs Mark's session; the database works out where he is in the
   cycle and refuses anything that doesn't fit today (ticking on a rest day, a weight on lunges, an unknown feel).
   Each answer is the whole Today screen, so the app redraws from one reply. */

import { Refusal, call, tokenFrom } from './auth.js';

const STEPS = {
  '/api/today': { method: 'GET', sql: 'select api.today($1) as v', params: () => [] },
  '/api/today/tick': {
    method: 'POST',
    sql: 'select api.tick($1, $2::smallint, $3) as v',
    params: (b) => [whole(b.sort), yesNo(b.done)],
  },
  '/api/today/weight': {
    method: 'POST',
    sql: 'select api.set_weight($1, $2::smallint, $3::numeric) as v',
    params: (b) => [whole(b.sort), kilos(b.weightKg)],
  },
  '/api/today/finish': { method: 'POST', sql: 'select api.finish($1, $2) as v', params: (b) => [feel(b.feel)] },
  '/api/today/skip': { method: 'POST', sql: 'select api.skip($1) as v', params: () => [] },
  '/api/today/tomorrow': { method: 'POST', sql: 'select api.move_to_tomorrow($1) as v', params: () => [] },
  '/api/today/today': { method: 'POST', sql: 'select api.do_it_today($1) as v', params: () => [] },
};

export const TODAY_ROUTES = Object.fromEntries(Object.entries(STEPS).map(([path, s]) => [path, s.method]));

function whole(v) {
  if (!Number.isInteger(v) || v < 1 || v > 20) throw new Refusal(400, 'bad-request');
  return v;
}
function yesNo(v) {
  if (typeof v !== 'boolean') throw new Refusal(400, 'bad-request');
  return v;
}
function kilos(v) {
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Refusal(400, 'bad-request');
  return v;
}
function feel(v) {
  if (!['easy', 'right', 'hard'].includes(v)) throw new Refusal(400, 'bad-request');
  return v;
}

export async function todayRoute(sql, env, request, path, body) {
  const token = tokenFrom(request, env);
  if (!token) throw new Refusal(401, 'not-signed-in');
  const step = STEPS[path];
  return call(sql, step.sql, [token, ...step.params(body || {})], 'not-signed-in');
}
