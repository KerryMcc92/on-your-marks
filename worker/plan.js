/* The Plan screen's API (build 005): Mark's own copy of the plan – the whole cycle, one session's round, and his
   changes (edit, add, remove, move, restore). The database checks every one against his session and his plan; the
   Worker only refuses obviously odd input first. Each answer is what the screen shows next. */

import { Refusal, call, tokenFrom } from './auth.js';
import { itemId } from './today.js';

const position = (v) => {
  if (!Number.isInteger(v) || v < 1 || v > 6) throw new Refusal(400, 'bad-request');
  return v;
};
const round = (v) => {
  if (!Number.isInteger(v) || v < 1 || v > 4) throw new Refusal(400, 'bad-request');
  return v;
};
const scope = (v) => {
  if (v !== 'round' && v !== 'all') throw new Refusal(400, 'bad-request');
  return v;
};
const TEXT = { name: 60, sets: 3, reps: 30, duration: 40, note: 120 };
/** Only the known fields, as short text (or a yes/no for weighted). The database has the real limits. */
function fields(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Refusal(400, 'bad-request');
  const out = {};
  for (const [key, max] of Object.entries(TEXT)) {
    const value = v[key] ?? '';
    if (typeof value !== 'string' && typeof value !== 'number') throw new Refusal(400, 'bad-request');
    const text = String(value);
    if (text.length > max + 20) throw new Refusal(400, 'bad-request');
    out[key] = text;
  }
  if (v.weighted !== undefined && typeof v.weighted !== 'boolean') throw new Refusal(400, 'bad-request');
  out.weighted = v.weighted === true;
  return out;
}

const STEPS = {
  '/api/plan': { method: 'POST', sql: 'select api.plan($1) as v', params: () => [] },
  '/api/plan/session': {
    method: 'POST',
    sql: 'select api.plan_session($1, $2::smallint, $3::smallint) as v',
    params: (b) => [position(b.position), round(b.round)],
  },
  '/api/plan/save': {
    method: 'POST',
    sql: 'select api.plan_save($1, $2::uuid, $3::smallint, $4::smallint, $5::jsonb, $6) as v',
    params: (b) => [
      b.item === null ? null : itemId(b.item),
      position(b.position),
      round(b.round),
      JSON.stringify(fields(b.fields)),
      scope(b.scope),
    ],
  },
  '/api/plan/remove': {
    method: 'POST',
    sql: 'select api.plan_remove($1, $2::uuid, $3) as v',
    params: (b) => [itemId(b.item), scope(b.scope)],
  },
  '/api/plan/move': {
    method: 'POST',
    sql: 'select api.plan_move($1, $2::uuid, $3::smallint) as v',
    params: (b) => {
      if (b.step !== -1 && b.step !== 1) throw new Refusal(400, 'bad-request');
      return [itemId(b.item), b.step];
    },
  },
  '/api/plan/reorder': {
    method: 'POST',
    sql: 'select api.plan_reorder($1, $2::smallint, $3::smallint, $4::uuid[]) as v',
    params: (b) => {
      if (!Array.isArray(b.items) || b.items.length < 1 || b.items.length > 20) throw new Refusal(400, 'bad-request');
      return [position(b.position), round(b.round), b.items.map(itemId)];
    },
  },
  '/api/plan/restore': {
    method: 'POST',
    sql: 'select api.plan_restore($1, $2::smallint, $3::smallint) as v',
    params: (b) => (b.position === null ? [null, null] : [position(b.position), round(b.round)]),
  },
};

export const PLAN_ROUTES = Object.fromEntries(Object.entries(STEPS).map(([path, s]) => [path, s.method]));

export async function planRoute(sql, env, request, path, body) {
  const token = tokenFrom(request, env);
  if (!token) throw new Refusal(401, 'not-signed-in');
  const step = STEPS[path];
  return call(sql, step.sql, [token, ...step.params(body || {})], 'not-signed-in');
}
