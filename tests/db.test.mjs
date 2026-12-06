/* On Your Marks – the database's checks (build 002). Run: npm run test:db
   Builds a real Postgres 18 in memory (PGlite) from db/migrations, then checks the rules hold: the Worker's login
   can reach nothing but the api functions, every table has row level security, the starting programme is all
   there, the read-only check files all say ok, and the shape matches what was saved from staging. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildDb, fingerprint, migrationFiles, ROOT } from './db/build.mjs';

const CHECKS = path.join(ROOT, 'db', 'checks');

/* Runs a statement as the Worker's login, and says whether Postgres refused it. */
async function asWorker(db, sql) {
  await db.exec('set role oym_worker');
  try {
    const result = await db.query(sql);
    return { ok: true, rows: result.rows };
  } catch (e) {
    return { ok: false, message: e.message, code: e.code };
  } finally {
    await db.exec('reset role');
  }
}

test('migrations run in order on a fresh database (build 002)', async () => {
  const db = await buildDb();
  const { rows } = await db.query('select name from private.migrations order by name');
  assert.deepEqual(
    rows.map((r) => r.name),
    migrationFiles().map((f) => f.replace(/\.sql$/, '')),
  );
});

test('every read-only check file says ok (build 002)', async () => {
  const db = await buildDb();
  for (const file of fs.readdirSync(CHECKS).filter((f) => f.endsWith('.check.sql'))) {
    const { rows } = await db.query(fs.readFileSync(path.join(CHECKS, file), 'utf8'));
    const problems = rows.filter((r) => r.result !== 'ok').map((r) => r.check_name);
    assert.deepEqual(problems, [], file + ': ' + problems.join(', '));
    assert.ok(rows.length > 0, file + ' returned nothing');
  }
});

test("the Worker's login can't read or change any table (build 002)", async () => {
  const db = await buildDb();
  for (const sql of [
    'select * from app.session_template',
    'select * from app.item_template',
    'select * from private.migrations',
    "insert into app.session_template (position, code, name, title, kind) values (6, 'x', 'x', 'x', 'rest')",
    'delete from app.item_template',
    "insert into private.migrations (name) values ('999_sneaky')",
  ]) {
    const r = await asWorker(db, sql);
    assert.equal(r.ok, false, 'allowed: ' + sql);
    assert.equal(r.code, '42501', sql + ' failed for another reason: ' + r.message);
  }
});

test("the Worker's login can't create anything (build 002)", async () => {
  const db = await buildDb();
  for (const sql of [
    'create table api.sneaky (x int)',
    'create table public.sneaky (x int)',
    'create function api.sneaky() returns int language sql as $$ select 1 $$',
    'create schema sneaky',
  ]) {
    const r = await asWorker(db, sql);
    assert.equal(r.ok, false, 'allowed: ' + sql);
  }
});

test("the Worker's login can run api.ping, which says nothing about Mark (build 002)", async () => {
  const db = await buildDb();
  const r = await asWorker(db, 'select api.ping() as answer');
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(r.rows[0].answer, { ok: true, migrations: migrationFiles().length });
});

test('nobody else can run api functions, and new functions are closed by default (build 002)', async () => {
  const db = await buildDb();
  await db.exec('create role someone_else login');
  await db.exec('set role someone_else');
  try {
    await assert.rejects(db.query('select api.ping()'), /permission denied/);
  } finally {
    await db.exec('reset role');
  }
  // A function added later without a grant can't be run by the Worker.
  await db.exec(
    "create function api.later() returns int language sql security definer set search_path = '' as $$ select 1 $$",
  );
  const r = await asWorker(db, 'select api.later()');
  assert.equal(r.ok, false, 'a new function was open to the Worker without a grant');
});

test('the programme: six sessions, four rounds each (Rest has none), 69 items (build 002)', async () => {
  const db = await buildDb();
  const sessions = (await db.query('select position, name, kind from app.session_template order by position')).rows;
  assert.deepEqual(
    sessions.map((s) => s.name),
    ['Strength A', 'Engine', 'Walk', 'Strength B', 'Steady + Balance', 'Rest'],
  );
  const perRound = (
    await db.query(
      'select session_position as p, round, count(*)::int as n from app.item_template group by 1, 2 order by 1, 2',
    )
  ).rows;
  for (const s of sessions) {
    const rounds = perRound.filter((r) => r.p === s.position).map((r) => r.round);
    assert.deepEqual(rounds, s.kind === 'rest' ? [] : [1, 2, 3, 4], s.name + ' rounds: ' + rounds);
  }
  assert.equal(
    perRound.reduce((a, r) => a + r.n, 0),
    69,
  );
});

test('the programme: rounds really differ, so it is never the same routine twice in a row (build 002)', async () => {
  const db = await buildDb();
  const { rows } = await db.query(
    "select session_position as p, round, string_agg(name || coalesce(sets::text, '') || coalesce(reps, '') || coalesce(duration, ''), '|' order by sort) as plan from app.item_template group by 1, 2 order by 1, 2",
  );
  for (const p of [1, 2, 4, 5]) {
    const plans = rows.filter((r) => r.p === p).map((r) => r.plan);
    for (let i = 1; i < plans.length; i++) assert.notEqual(plans[i], plans[i - 1], `session ${p} round ${i + 1}`);
  }
});

test('the programme refuses nonsense: round 5, no sets, a 200-letter name (build 002)', async () => {
  const db = await buildDb();
  for (const sql of [
    "insert into app.item_template (session_position, round, sort, name) values (1, 5, 9, 'x')",
    "insert into app.item_template (session_position, round, sort, name, sets) values (1, 1, 9, 'x', 0)",
    `insert into app.item_template (session_position, round, sort, name) values (1, 1, 9, '${'x'.repeat(200)}')`,
    "insert into app.item_template (session_position, round, sort, name, reps) values (1, 1, 9, 'x', '10')",
    "insert into app.item_template (session_position, round, sort, name) values (7, 1, 1, 'x')",
  ]) {
    await assert.rejects(db.query(sql), undefined, 'accepted: ' + sql);
  }
});

test('the shape matches staging (schema fingerprint) (build 002)', async () => {
  const saved = path.join(CHECKS, 'staging-fingerprint.json');
  assert.ok(fs.existsSync(saved), 'no staging fingerprint saved yet: run the migrations on staging, then save it');
  const expected = JSON.parse(fs.readFileSync(saved, 'utf8')).rows;
  const actual = await fingerprint(await buildDb());
  const key = (r) => r.join(' | ');
  const missing = expected.map(key).filter((k) => !actual.map(key).includes(k));
  const extra = actual.map(key).filter((k) => !expected.map(key).includes(k));
  assert.deepEqual(
    { onStagingNotInRepo: missing, inRepoNotOnStaging: extra },
    { onStagingNotInRepo: [], inRepoNotOnStaging: [] },
  );
});

/* ---------- build 003: signing in ---------- */

const TOKEN = 'a'.repeat(43);
const TOKEN2 = 'b'.repeat(43);
const CHALLENGE = 'c'.repeat(43);
const KEY = { id: 'credential-id-0123456789', publicKey: 'public-key-abcdefghijklmnopqrstuvwxyz' };

async function worker(db, sql, params = []) {
  await db.exec('set role oym_worker');
  try {
    const { rows } = await db.query(sql, params);
    return rows[0] ? rows[0].v : undefined;
  } finally {
    await db.exec('reset role');
  }
}

/** Kerry makes a code; Mark uses it to set up a passkey. Returns the code. */
async function setUp(db, token = TOKEN) {
  const code = (await db.query('select private.new_setup_code() as c')).rows[0].c;
  const started = await worker(db, 'select api.setup_start($1, $2) as v', [code, CHALLENGE]);
  const taken = await worker(db, 'select api.challenge_take($1::uuid, $2) as v', [started.challengeId, 'register']);
  await worker(db, 'select api.setup_finish($1::uuid, $2, $3, $4, $5::text[], $6) as v', [
    taken.setupCodeId,
    KEY.id,
    KEY.publicKey,
    0,
    ['internal'],
    token,
  ]);
  return code;
}

test('a setup code: looks right, works once, and makes Mark (build 003)', async () => {
  const db = await buildDb();
  const code = (await db.query('select private.new_setup_code() as c')).rows[0].c;
  assert.match(code, /^[A-HJKMNP-TV-Z2-9]{4}-[A-HJKMNP-TV-Z2-9]{4}-[A-HJKMNP-TV-Z2-9]{2}$/);
  const started = await worker(db, 'select api.setup_start($1, $2) as v', [code.toLowerCase(), CHALLENGE]);
  assert.equal(started.name, 'Mark');
  assert.deepEqual(started.existing, []);
  const taken = await worker(db, 'select api.challenge_take($1::uuid, $2) as v', [started.challengeId, 'register']);
  assert.equal(taken.challenge, CHALLENGE);
  const done = await worker(db, 'select api.setup_finish($1::uuid, $2, $3, $4, $5::text[], $6) as v', [
    taken.setupCodeId,
    KEY.id,
    KEY.publicKey,
    0,
    [],
    TOKEN,
  ]);
  assert.equal(done.name, 'Mark');
  // used: refused the second time
  const again = await worker(db, 'select api.setup_start($1, $2) as v', [code, CHALLENGE]);
  assert.equal(again.refused, 'code-not-recognised');
});

test('a setup code is only kept as a hash, and expires after 24 hours (build 003)', async () => {
  const db = await buildDb();
  const code = (await db.query('select private.new_setup_code() as c')).rows[0].c;
  const stored = (await db.query('select encode(code_hash, $$hex$$) as h from private.setup_code')).rows[0].h;
  assert.ok(!stored.toUpperCase().includes(code.replace(/-/g, '')), 'the code is stored as it is');
  await db.exec("update private.setup_code set expires_at = now() - interval '1 minute'");
  const r = await worker(db, 'select api.setup_start($1, $2) as v', [code, CHALLENGE]);
  assert.equal(r.refused, 'code-not-recognised');
});

test('ten wrong setup codes in an hour lock it, even for the right code (build 003)', async () => {
  const db = await buildDb();
  const code = (await db.query('select private.new_setup_code() as c')).rows[0].c;
  for (let i = 0; i < 10; i++) {
    const r = await worker(db, 'select api.setup_start($1, $2) as v', ['WRONG-CODE-' + i, CHALLENGE]);
    assert.equal(r.refused, 'code-not-recognised');
  }
  const r = await worker(db, 'select api.setup_start($1, $2) as v', [code, CHALLENGE]);
  assert.equal(r.refused, 'too-many-tries');
});

test('a challenge works once, for its own kind, within 5 minutes (build 003)', async () => {
  const db = await buildDb();
  const { challengeId } = await worker(db, 'select api.signin_start($1) as v', [CHALLENGE]);
  await assert.rejects(worker(db, 'select api.challenge_take($1::uuid, $2) as v', [challengeId, 'register']));
  const taken = await worker(db, 'select api.challenge_take($1::uuid, $2) as v', [challengeId, 'sign-in']);
  assert.equal(taken.challenge, CHALLENGE);
  await assert.rejects(worker(db, 'select api.challenge_take($1::uuid, $2) as v', [challengeId, 'sign-in']));
  const second = await worker(db, 'select api.signin_start($1) as v', [CHALLENGE]);
  await db.exec("update private.challenge set expires_at = now() - interval '1 second'");
  await assert.rejects(worker(db, 'select api.challenge_take($1::uuid, $2) as v', [second.challengeId, 'sign-in']));
});

test('signing in: a session starts; the counter may never go backwards (build 003)', async () => {
  const db = await buildDb();
  await setUp(db);
  const key = await worker(db, 'select api.passkey_for_signin($1) as v', [KEY.id]);
  assert.equal(key.publicKey, KEY.publicKey);
  const done = await worker(db, 'select api.signin_finish($1, $2, $3) as v', [KEY.id, 5, TOKEN2]);
  assert.equal(done.name, 'Mark');
  assert.equal((await worker(db, 'select api.whoami($1) as v', [TOKEN2])).name, 'Mark');
  await assert.rejects(worker(db, 'select api.signin_finish($1, $2, $3) as v', [KEY.id, 5, 'c'.repeat(43)]));
  await assert.rejects(worker(db, 'select api.signin_finish($1, $2, $3) as v', [KEY.id, 3, 'c'.repeat(43)]));
  // Apple's passkeys always say 0: allowed while the stored counter is 0 (it is 5 here, so 0 is refused)
  await assert.rejects(worker(db, 'select api.signin_finish($1, $2, $3) as v', [KEY.id, 0, 'c'.repeat(43)]));
});

test("signing in: a passkey with a counter of 0 (Apple's) keeps working (build 003)", async () => {
  const db = await buildDb();
  await setUp(db);
  for (const t of [TOKEN2, 'c'.repeat(43), 'd'.repeat(43)]) {
    const done = await worker(db, 'select api.signin_finish($1, $2, $3) as v', [KEY.id, 0, t]);
    assert.equal(done.name, 'Mark');
  }
});

test('sessions: last 90 days from last use, end on sign-out, refuse bad tokens (build 003)', async () => {
  const db = await buildDb();
  await setUp(db);
  assert.equal((await worker(db, 'select api.whoami($1) as v', [TOKEN])).name, 'Mark');
  const kept = (await db.query('select token_hash from private.session')).rows;
  assert.equal(kept.length, 1);
  assert.notEqual(Buffer.from(kept[0].token_hash).toString(), TOKEN, 'the token is stored as it is');
  // used a month ago: still fine, and pushed out to 90 days from now
  await db.exec("update private.session set expires_at = now() + interval '60 days'");
  await worker(db, 'select api.whoami($1) as v', [TOKEN]);
  const days = (await db.query('select extract(day from expires_at - now())::int as d from private.session')).rows[0].d;
  assert.ok(days >= 89, 'not pushed out: ' + days);
  // 90 days unused: gone
  await db.exec("update private.session set expires_at = now() - interval '1 second'");
  await assert.rejects(worker(db, 'select api.whoami($1) as v', [TOKEN]), /not signed in/);
  // bad tokens
  for (const bad of ['', 'short', 'a'.repeat(44), "a'; drop table private.session; --"]) {
    await assert.rejects(worker(db, 'select api.whoami($1) as v', [bad]), /not signed in/);
  }
});

test('signing out ends that session only (build 003)', async () => {
  const db = await buildDb();
  await setUp(db);
  await worker(db, 'select api.signin_finish($1, $2, $3) as v', [KEY.id, 0, TOKEN2]);
  await worker(db, 'select api.signout($1) as v', [TOKEN]);
  await assert.rejects(worker(db, 'select api.whoami($1) as v', [TOKEN]));
  assert.equal((await worker(db, 'select api.whoami($1) as v', [TOKEN2])).name, 'Mark');
});

test('a lost phone: revoking passkeys ends every session; a new code sets up again (build 003)', async () => {
  const db = await buildDb();
  await setUp(db);
  assert.equal((await db.query('select private.revoke_passkeys() as n')).rows[0].n, 1);
  await assert.rejects(worker(db, 'select api.whoami($1) as v', [TOKEN]));
  assert.equal(await worker(db, 'select api.passkey_for_signin($1) as v', [KEY.id]), null);
  await assert.rejects(worker(db, 'select api.signin_finish($1, $2, $3) as v', [KEY.id, 0, TOKEN2]));
  // a new code works for the same Mark, and he's still the only person
  const code = (await db.query('select private.new_setup_code() as c')).rows[0].c;
  const started = await worker(db, 'select api.setup_start($1, $2) as v', [code, CHALLENGE]);
  assert.equal(started.name, 'Mark');
  assert.equal((await db.query('select count(*)::int as n from app.person')).rows[0].n, 1);
});

test("the Worker's login can't make codes, revoke passkeys or read sign-in tables (build 003)", async () => {
  const db = await buildDb();
  await setUp(db);
  for (const sql of [
    'select private.new_setup_code()',
    'select private.revoke_passkeys()',
    'select private.tidy()',
    'select * from private.session',
    'select * from private.passkey',
    'select * from private.setup_code',
    'select * from app.person',
    "update private.session set expires_at = now() + interval '10 years'",
  ]) {
    const r = await asWorker(db, sql);
    assert.equal(r.ok, false, 'allowed: ' + sql);
    assert.equal(r.code, '42501', sql + ' failed for another reason: ' + r.message);
  }
});

/* ---------- build 004: Today ---------- */

/** Mark, signed in: a person and a session token straight in the database. */
async function mark(db) {
  await db.query('select private.new_setup_code()');
  await db.query(
    "insert into private.session (token_hash, person_id) select sha256(convert_to($1, 'UTF8')), id from app.person",
    [TOKEN],
  );
  return (sql, params = []) => worker(db, sql, [TOKEN, ...params]);
}

/** Ticks (or weighs) the nth exercise (1-based) of today's session, by its id. */
async function tickNth(as, n, done) {
  const t = await as('select api.today($1) as v');
  return as('select api.tick($1, $2::uuid, $3) as v', [t.items[n - 1].id, done]);
}
async function weighNth(as, n, kg) {
  const t = await as('select api.today($1) as v');
  return as('select api.set_weight($1, $2::uuid, $3) as v', [t.items[n - 1].id, kg]);
}

/** A day goes by: everything dated is moved one day into the past. */
async function aDayPasses(db, days = 1) {
  await db.query('update app.progress set available_from = available_from - $1::int', [days]);
  await db.query('update app.session_log set local_date = local_date - $1::int', [days]);
}

test('Today starts at Strength A, Round 1, with weight boxes on the kettlebell exercises (build 004)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  const t = await as('select api.today($1) as v');
  assert.equal(t.state, 'ready');
  assert.equal(t.session.name, 'Strength A');
  assert.equal(t.round, 1);
  assert.equal(t.position, 1);
  assert.deepEqual(
    t.items.map((i) => [i.name, i.weighted]),
    [
      ['Goblet squat', true],
      ['Kettlebell deadlift', true],
      ['Reverse lunge', false],
      ['Pogo hops', false],
      ['Side plank', false],
    ],
  );
  assert.equal(t.next.name, 'Engine');
});

test('ticking and unticking is kept; a weight is kept, and cleared (build 004)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await tickNth(as, 2, true);
  let t = await weighNth(as, 1, 16);
  assert.deepEqual(
    t.items.map((i) => i.done),
    [false, true, false, false, false],
  );
  assert.equal(Number(t.items[0].weightKg), 16);
  t = await tickNth(as, 2, false);
  assert.equal(t.items[1].done, false);
  t = await weighNth(as, 1, null);
  assert.equal(t.items[0].weightKg, null);
});

test('a weight must be sensible, and only on a kettlebell exercise (build 004)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  for (const kg of [0, -5, 301]) {
    await assert.rejects(weighNth(as, 1, kg), /out of range/);
  }
  await assert.rejects(weighNth(as, 3, 10), /no weight for this exercise/); // lunges
  await assert.rejects(
    as('select api.tick($1, $2::uuid, true) as v', ['00000000-0000-4000-8000-000000000000']),
    /no such exercise/,
  );
});

test('Finished, with how it felt: done for today; the next session appears tomorrow (build 004)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await tickNth(as, 1, true);
  await assert.rejects(as('select api.finish($1, $2) as v', ['brilliant']), /easy, right or hard/);
  let t = await as('select api.finish($1, $2) as v', ['right']);
  assert.equal(t.state, 'done');
  const { name, outcome, feel } = t.last; // build 011 added what he did; checked there
  assert.deepEqual({ name, outcome, feel }, { name: 'Strength A', outcome: 'done', feel: 'right' });
  assert.equal(t.session.name, 'Engine', 'tomorrow');
  // nothing more to tick today
  await assert.rejects(tickNth(as, 1, true), /nothing to do today/);
  await aDayPasses(db);
  t = await as('select api.today($1) as v');
  assert.equal(t.state, 'ready');
  assert.equal(t.session.name, 'Engine');
  assert.ok(
    t.items.every((i) => !i.done),
    'yesterday’s ticks carried over',
  );
});

test('finishing early is allowed (build 004)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  const t = await as('select api.finish($1, $2) as v', ['hard']);
  assert.equal(t.state, 'done');
  assert.equal(t.last.feel, 'hard');
});

test('a missed day changes nothing: the same session waits, ticks kept (build 004)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await tickNth(as, 1, true);
  await aDayPasses(db, 3);
  const t = await as('select api.today($1) as v');
  assert.equal(t.state, 'ready');
  assert.equal(t.session.name, 'Strength A');
  assert.equal(t.items[0].done, true);
});

test('Do it tomorrow keeps his place and his ticks; Do it today undoes it (build 004)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await tickNth(as, 1, true);
  let t = await as('select api.move_to_tomorrow($1) as v');
  assert.equal(t.state, 'moved');
  await assert.rejects(tickNth(as, 2, true), /nothing to do today/);
  t = await as('select api.do_it_today($1) as v');
  assert.equal(t.state, 'ready');
  await as('select api.move_to_tomorrow($1) as v');
  await aDayPasses(db);
  t = await as('select api.today($1) as v');
  assert.equal(t.state, 'ready');
  assert.equal(t.session.name, 'Strength A');
  assert.equal(t.items[0].done, true);
});

test('Skip moves on; the next session appears tomorrow; Do it today can’t undo a skip (build 004)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  let t = await as('select api.skip($1) as v');
  assert.equal(t.state, 'done');
  assert.equal(t.last.outcome, 'skipped');
  t = await as('select api.do_it_today($1) as v');
  assert.equal(t.state, 'done');
  await aDayPasses(db);
  t = await as('select api.today($1) as v');
  assert.equal(t.session.name, 'Engine');
});

test('a rest day ticks itself off once its day has passed (build 004)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  // to position 6 (Rest): five sessions done, a day apart
  for (let i = 0; i < 5; i++) {
    await as('select api.finish($1, $2) as v', ['right']);
    await aDayPasses(db);
  }
  let t = await as('select api.today($1) as v');
  assert.equal(t.state, 'rest');
  await assert.rejects(as('select api.skip($1) as v'), /nothing to do today/);
  await aDayPasses(db, 4); // he doesn't open the app for a few days
  t = await as('select api.today($1) as v');
  assert.equal(t.state, 'ready');
  assert.equal(t.session.name, 'Strength A');
  assert.equal(t.round, 2, 'round 2 after a full cycle');
  const rested = (await db.query("select count(*)::int as n from app.session_log where outcome = 'rested'")).rows[0].n;
  assert.equal(rested, 1);
});

test('after round 4 comes round 1 again, one lap on (build 004)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await as('select api.today($1) as v');
  await db.query('update app.progress set round = 4, position = 5');
  await as('select api.finish($1, $2) as v', ['easy']);
  await aDayPasses(db, 2); // the rest day passes
  const t = await as('select api.today($1) as v');
  assert.deepEqual([t.round, t.position, t.lap], [1, 1, 1]);
});

test('last time’s weight is offered when an exercise comes round again (build 004)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await weighNth(as, 1, 16); // goblet squat, round 1
  await as('select api.finish($1, $2) as v', ['easy']);
  await aDayPasses(db);
  await db.query('update app.progress set round = 4, position = 1'); // goblet squat again in round 4
  const t = await as('select api.today($1) as v');
  assert.equal(t.items[0].name, 'Goblet squat');
  assert.equal(Number(t.items[0].lastWeightKg), 16);
  assert.equal(t.items[0].weightKg, null);
});

test('Today needs a live session; the Worker’s login can’t touch the Today tables (build 004)', async () => {
  const db = await buildDb();
  await mark(db);
  for (const bad of ['b'.repeat(43), 'nope']) {
    await assert.rejects(worker(db, 'select api.today($1) as v', [bad]), /not signed in/);
  }
  for (const sql of [
    'select * from app.progress',
    'select * from app.session_log',
    'update app.item_log set weight_kg = 1',
    'select private.settle(gen_random_uuid())',
  ]) {
    const r = await asWorker(db, sql);
    assert.equal(r.ok, false, 'allowed: ' + sql);
    assert.equal(r.code, '42501', sql + ' failed for another reason: ' + r.message);
  }
});

/* ---------- build 005: Mark's own plan ---------- */

const planSession = (as, pos, rnd) => as('select api.plan_session($1, $2::smallint, $3::smallint) as v', [pos, rnd]);
const planSave = (as, item, pos, rnd, fields, scope) =>
  as('select api.plan_save($1, $2::uuid, $3::smallint, $4::smallint, $5::jsonb, $6) as v', [
    item,
    pos,
    rnd,
    fields,
    scope,
  ]);
const summary = (s) => s.items.map((i) => `${i.name}:${i.status}:${i.sets ?? ''}`);

test('Mark’s plan starts as the starting plan, unchanged (build 005)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  const plan = await as('select api.plan($1) as v');
  assert.deepEqual(
    plan.sessions.map((s) => [s.name, s.changed]),
    [
      ['Strength A', false],
      ['Engine', false],
      ['Walk', false],
      ['Strength B', false],
      ['Steady + Balance', false],
      ['Rest', false],
    ],
  );
  const s = await planSession(as, 1, 1);
  assert.equal(s.items.length, 5);
  assert.ok(s.items.every((i) => i.status === 'starting'));
});

test('an edit for this round changes that round only, and shows as edited (build 005)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  const s = await planSession(as, 1, 1);
  const after = await planSave(as, s.items[0].id, 1, 1, { name: 'Goblet squat', sets: '4', reps: '8' }, 'round');
  assert.equal(summary(after)[0], 'Goblet squat:edited:4');
  assert.equal(summary(await planSession(as, 1, 4))[0], 'Goblet squat:starting:2', 'round 4 changed too');
  assert.equal((await as('select api.plan($1) as v')).sessions[0].changed, true);
  // Today follows the plan
  const t = await as('select api.today($1) as v');
  assert.equal(t.items[0].sets, 4);
  assert.equal(t.items[0].reps, '8');
});

test('an edit for every round changes only what changed, wherever it appears (build 005)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  const s = await planSession(as, 1, 1);
  // a note for goblet squats everywhere; sets left as they were
  await planSave(
    as,
    s.items[0].id,
    1,
    1,
    { name: 'Goblet squat', sets: '3', reps: '10', note: 'heels down', weighted: true },
    'all',
  );
  const r4 = await planSession(as, 1, 4);
  assert.equal(r4.items[0].note, 'heels down');
  assert.equal(r4.items[0].sets, 2, 'round 4 should stay lighter');
  assert.equal((await planSession(as, 1, 2)).items[0].note, null, 'round 2 has no goblet squats to change');
});

test('adding: to this round, or to all four rounds, at the end (build 005)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  const one = await planSave(as, null, 1, 2, { name: 'Calf raises', sets: '2', reps: '15' }, 'round');
  assert.deepEqual(summary(one).at(-1), 'Calf raises:added:2');
  assert.equal((await planSession(as, 1, 1)).items.length, 5);
  await planSave(as, null, 4, 1, { name: 'Dead hang', duration: '20 s' }, 'all');
  for (const r of [1, 2, 3, 4]) {
    assert.equal((await planSession(as, 4, r)).items.at(-1).name, 'Dead hang', 'round ' + r);
  }
});

test('removing: this round, or every round; history keeps the exercise (build 005)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await tickNth(as, 4, true); // pogo hops ticked today
  const s = await planSession(as, 1, 1);
  const pogo = s.items[3];
  const after = await as('select api.plan_remove($1, $2::uuid, $3) as v', [pogo.id, 'all']);
  assert.ok(!after.items.some((i) => i.name === 'Pogo hops'));
  assert.ok(!(await planSession(as, 1, 4)).items.some((i) => i.name === 'Pogo hops'), 'round 4 still has pogo hops');
  const logged = (await db.query("select count(*)::int as n from app.item_log where name = 'Pogo hops'")).rows[0].n;
  assert.equal(logged, 1, 'the tick was lost');
  assert.equal((await as('select api.today($1) as v')).items.length, 4);
});

test('moving up and down; ticks stay on the right exercise (build 005)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await tickNth(as, 2, true); // kettlebell deadlift
  let s = await planSession(as, 1, 1);
  s = await as('select api.plan_move($1, $2::uuid, $3::smallint) as v', [s.items[1].id, -1]);
  assert.deepEqual(
    s.items.slice(0, 2).map((i) => i.name),
    ['Kettlebell deadlift', 'Goblet squat'],
  );
  s = await as('select api.plan_move($1, $2::uuid, $3::smallint) as v', [s.items[0].id, -1]); // already first
  assert.equal(s.items[0].name, 'Kettlebell deadlift');
  const t = await as('select api.today($1) as v');
  assert.equal(t.items[0].name, 'Kettlebell deadlift');
  assert.equal(t.items[0].done, true);
  assert.equal(t.items[1].done, false);
  assert.equal((await as('select api.plan($1) as v')).sessions[0].changed, true, 'a move counts as a change');
});

test('restoring a session, and the whole plan, brings the starting plan back (build 005)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  const s = await planSession(as, 1, 1);
  await planSave(as, s.items[0].id, 1, 1, { name: 'Box squat', sets: '3', reps: '10' }, 'round');
  await planSave(as, null, 4, 1, { name: 'Dead hang', duration: '20 s' }, 'all');
  const back = await as('select api.plan_restore($1, $2::smallint, $3::smallint) as v', [1, 1]);
  assert.equal(back.changed, false);
  assert.equal(back.items[0].name, 'Goblet squat');
  assert.equal((await as('select api.plan($1) as v')).sessions[3].changed, true, 'Strength B was restored too');
  const all = await as('select api.plan_restore($1, null, null) as v');
  assert.ok(all.sessions.every((x) => !x.changed));
  assert.equal((await planSession(as, 4, 1)).items.length, 5);
  const removed = (await db.query('select count(*)::int as n from app.plan_item where removed_at is not null')).rows[0]
    .n;
  assert.ok(removed > 0, 'old exercises were deleted, not kept for history');
  assert.equal((await db.query('select count(*)::int as n from app.item_template')).rows[0].n, 69);
});

test('the plan refuses nonsense: no name, silly sets, too long, rest days, 21 exercises (build 005)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  const s = await planSession(as, 1, 1);
  for (const [fields, why] of [
    [{ name: '' }, /needs a name/],
    [{ name: 'Squat', sets: 'lots' }, /must be a number/],
    [{ name: 'Squat', sets: '50' }, /won't fit/],
    [{ name: 'x'.repeat(61) }, /won't fit/],
    [{ name: 'Squat', note: 'y'.repeat(121) }, /won't fit/],
  ]) {
    await assert.rejects(planSave(as, s.items[0].id, 1, 1, fields, 'round'), why, JSON.stringify(fields));
  }
  await assert.rejects(planSave(as, null, 6, 1, { name: 'Stretch' }, 'round'), /rest days/);
  await assert.rejects(planSave(as, null, 1, 5, { name: 'Stretch' }, 'round'), /no such round/);
  await assert.rejects(planSave(as, null, 1, 1, { name: 'Stretch' }, 'sometimes'), /scope/);
  for (let i = 0; i < 15; i++) await planSave(as, null, 1, 1, { name: 'Extra ' + i }, 'round');
  await assert.rejects(planSave(as, null, 1, 1, { name: 'One too many' }, 'round'), /twenty/);
});

test('reps without sets means one set (build 005)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  const s = await planSave(as, null, 1, 1, { name: 'Squat hold', reps: '1 long one' }, 'round');
  assert.equal(s.items.at(-1).sets, 1);
});

test('only Mark’s own plan: another person’s exercise is refused (build 005)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await as('select api.today($1) as v');
  const other = (await db.query("insert into app.person (display_name) values ('Someone') returning id")).rows[0].id;
  await db.query('select private.ensure_plan($1)', [other]);
  const theirs = (await db.query('select id from app.plan_item where person_id = $1 limit 1', [other])).rows[0].id;
  await assert.rejects(as('select api.plan_remove($1, $2::uuid, $3) as v', [theirs, 'round']), /no such exercise/);
  await assert.rejects(as('select api.tick($1, $2::uuid, true) as v', [theirs]), /no such exercise/);
  await assert.rejects(planSave(as, theirs, 1, 1, { name: 'Mine now' }, 'round'), /no such exercise/);
});

test('the Worker’s login can’t touch the plan table or the copy functions (build 005)', async () => {
  const db = await buildDb();
  await mark(db);
  for (const sql of [
    'select * from app.plan_item',
    'delete from app.plan_item',
    'select private.copy_starting_plan(gen_random_uuid())',
    'select private.ensure_plan(gen_random_uuid())',
  ]) {
    const r = await asWorker(db, sql);
    assert.equal(r.ok, false, 'allowed: ' + sql);
    assert.equal(r.code, '42501', sql + ' failed for another reason: ' + r.message);
  }
});

test('migration 005 points existing ticks at plan exercises (build 005)', async () => {
  // a database at migration 004 with a tick on it, then 005
  const db = await buildDb('004_today.sql');
  await db.query('select private.new_setup_code()');
  await db.query(
    "insert into private.session (token_hash, person_id) select sha256(convert_to($1, 'UTF8')), id from app.person",
    [TOKEN],
  );
  await worker(db, 'select api.tick($1, 2::smallint, true) as v', [TOKEN]);
  const fs = await import('node:fs');
  const path = await import('node:path');
  await db.exec(fs.readFileSync(path.join(ROOT, 'db', 'migrations', '005_plan.sql'), 'utf8'));
  const t = await worker(db, 'select api.today($1) as v', [TOKEN]);
  assert.equal(t.items[1].name, 'Kettlebell deadlift');
  assert.equal(t.items[1].done, true);
});

/* ---------- build 007: alerts ---------- */

const PHONE = { endpoint: 'https://push.example/send/abc', p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) };

async function phoneOn(as, phone = PHONE) {
  return as('select api.push_subscribe($1, $2, $3, $4) as v', [phone.endpoint, phone.p256dh, phone.auth]);
}

/** A moment today (UK date) at a UK time, as the database's timestamp. */
async function ukToday(db, hhmm) {
  return (
    await db.query(
      "select (((now() at time zone 'Europe/London')::date + $1::time) at time zone 'Europe/London') as t",
      [hhmm],
    )
  ).rows[0].t;
}
const due = (db, at) => worker(db, 'select api.alerts_due($1::timestamptz) as v', [at]);

test('alert settings start at 7:30, 19:00 and rest days on; quarter hours only (build 007)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  const s = await as('select api.alert_settings($1) as v');
  assert.deepEqual(s, {
    morningOn: true,
    morning: '07:30',
    eveningOn: true,
    evening: '19:00',
    restOn: true,
    phones: 0,
  });
  const changed = await as('select api.alert_settings_save($1, $2::jsonb) as v', [{ morning: '06:45', restOn: false }]);
  assert.equal(changed.morning, '06:45');
  assert.equal(changed.restOn, false);
  assert.equal(changed.evening, '19:00', 'untouched settings changed');
  for (const bad of [{ morning: '07:10' }, { evening: 'teatime' }, { morningOn: 'maybe' }]) {
    await assert.rejects(as('select api.alert_settings_save($1, $2::jsonb) as v', [bad]), /quarter hours/);
  }
});

test('phones: turning on, the same phone again, turning off; only real addresses (build 007)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  assert.equal((await phoneOn(as)).phones, 1);
  assert.equal((await phoneOn(as)).phones, 1, 'the same phone counted twice');
  assert.equal((await phoneOn(as, { ...PHONE, endpoint: 'https://push.example/send/def' })).phones, 2);
  assert.equal((await as('select api.push_unsubscribe($1, $2) as v', [PHONE.endpoint])).phones, 1);
  for (const bad of [
    { ...PHONE, endpoint: 'http://push.example/x' },
    { ...PHONE, endpoint: 'javascript:alert(1)' },
    { ...PHONE, p256dh: 'short' },
    { ...PHONE, auth: 'x'.repeat(40) },
  ]) {
    await assert.rejects(phoneOn(as, bad), /alert address/, JSON.stringify(bad));
  }
});

test('the morning alert: from its time, for two hours, once a day, saying what’s on (build 007)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await phoneOn(as);
  assert.deepEqual(await due(db, await ukToday(db, '07:15')), [], 'sent early');
  const sent = await due(db, await ukToday(db, '07:30'));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'morning');
  assert.equal(sent[0].title, 'On your marks…');
  assert.equal(sent[0].body, 'Strength A – Legs, hips & bone. 5 exercises, about 40 minutes.');
  assert.deepEqual(
    sent[0].phones.map((p) => p.endpoint),
    [PHONE.endpoint],
  );
  assert.deepEqual(await due(db, await ukToday(db, '07:45')), [], 'sent twice');
});

test('the morning alert isn’t sent late: a run after 9:30 sends nothing (build 007)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await phoneOn(as);
  assert.deepEqual(await due(db, await ukToday(db, '09:30')), []);
});

test('a rest day gets the rest-day message, unless it’s switched off (build 007)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await phoneOn(as);
  await as('select api.today($1) as v');
  await db.query('update app.progress set position = 6');
  const sent = await due(db, await ukToday(db, '07:30'));
  assert.equal(sent[0].kind, 'rest');
  assert.equal(sent[0].body, 'Nothing on today – recover well. Strength A tomorrow.');
  const db2 = await buildDb();
  const as2 = await mark(db2);
  await phoneOn(as2);
  await as2('select api.alert_settings_save($1, $2::jsonb) as v', [{ restOn: false }]);
  await as2('select api.today($1) as v');
  await db2.query('update app.progress set position = 6');
  assert.deepEqual(await due(db2, await ukToday(db2, '07:30')), []);
});

test('the evening nudge: only if nothing’s ticked, and not after finishing (build 007)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await phoneOn(as);
  await as('select api.alert_settings_save($1, $2::jsonb) as v', [{ morningOn: false }]);
  assert.deepEqual(await due(db, await ukToday(db, '18:45')), []);
  const sent = await due(db, await ukToday(db, '19:00'));
  assert.equal(sent[0].kind, 'evening');
  assert.equal(sent[0].body, 'Strength A is waiting. Tap to start, or move it to tomorrow.');
  assert.deepEqual(await due(db, await ukToday(db, '20:00')), [], 'sent twice');

  const db2 = await buildDb();
  const as2 = await mark(db2);
  await phoneOn(as2);
  await tickNth(as2, 1, true);
  assert.deepEqual(await due(db2, await ukToday(db2, '19:00')), [], 'nudged after ticking');

  const db3 = await buildDb();
  const as3 = await mark(db3);
  await phoneOn(as3);
  await as3('select api.finish($1, $2) as v', ['right']);
  assert.deepEqual(await due(db3, await ukToday(db3, '19:00')), [], 'nudged after finishing');
});

test('no phones, no alerts; Do it tomorrow means no nudge (build 007)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  assert.deepEqual(await due(db, await ukToday(db, '07:30')), []);
  await phoneOn(as);
  await as('select api.move_to_tomorrow($1) as v');
  assert.deepEqual(await due(db, await ukToday(db, '07:30')), []);
  assert.deepEqual(await due(db, await ukToday(db, '19:00')), []);
});

test('sending results: a gone phone is forgotten; five failures in a row too (build 007)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await phoneOn(as);
  await phoneOn(as, { ...PHONE, endpoint: 'https://push.example/send/def' });
  const ids = (await db.query('select id, endpoint from private.push_subscription order by endpoint')).rows;
  await worker(db, 'select api.push_results($1::jsonb) as v', [[{ id: ids[0].id, gone: true }]]);
  for (let i = 0; i < 4; i++) {
    await worker(db, 'select api.push_results($1::jsonb) as v', [[{ id: ids[1].id, ok: false }]]);
  }
  assert.equal((await db.query('select count(*)::int as n from private.push_subscription')).rows[0].n, 1);
  await worker(db, 'select api.push_results($1::jsonb) as v', [[{ id: ids[1].id, ok: true }]]);
  for (let i = 0; i < 4; i++) {
    await worker(db, 'select api.push_results($1::jsonb) as v', [[{ id: ids[1].id, ok: false }]]);
  }
  assert.equal(
    (await db.query('select count(*)::int as n from private.push_subscription')).rows[0].n,
    1,
    'a success should reset the count',
  );
  await worker(db, 'select api.push_results($1::jsonb) as v', [[{ id: ids[1].id, ok: false }]]);
  assert.equal((await db.query('select count(*)::int as n from private.push_subscription')).rows[0].n, 0);
});

test('a test alert goes to this person’s phones; five an hour (build 007)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await phoneOn(as);
  for (let i = 0; i < 5; i++) {
    const t = await as('select api.alert_test($1) as v');
    assert.equal(t.phones.length, 1);
  }
  await assert.rejects(as('select api.alert_test($1) as v'), /five test alerts/);
});

test('the signing key: the first one kept wins; only the Worker’s functions see it (build 007)', async () => {
  const db = await buildDb();
  assert.equal(await worker(db, 'select api.push_public_key() as v'), null);
  const jwk = { kty: 'EC', crv: 'P-256', x: 'x', y: 'y', d: 'secret' };
  const first = await worker(db, 'select api.push_key_save($1, $2::jsonb) as v', ['K'.repeat(87), jwk]);
  const second = await worker(db, 'select api.push_key_save($1, $2::jsonb) as v', ['L'.repeat(87), jwk]);
  assert.equal(first, 'K'.repeat(87));
  assert.equal(second, 'K'.repeat(87), 'a second key replaced the first');
  for (const sql of [
    'select * from private.push_key',
    'select * from private.push_subscription',
    'select * from app.alert_settings',
  ]) {
    const r = await asWorker(db, sql);
    assert.equal(r.ok, false, 'allowed: ' + sql);
    assert.equal(r.code, '42501');
  }
});

/* ---------- build 008: dragging into a new order ---------- */

const reorder = (as, pos, rnd, ids) =>
  as('select api.plan_reorder($1, $2::smallint, $3::smallint, $4::uuid[]) as v', [pos, rnd, ids]);

test('a new order is saved in one go, and Today follows it with ticks kept (build 008)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await tickNth(as, 2, true); // kettlebell deadlift
  const s = await planSession(as, 1, 1);
  const ids = s.items.map((i) => i.id);
  const wanted = [ids[4], ids[1], ids[0], ids[3], ids[2]];
  const after = await reorder(as, 1, 1, wanted);
  assert.deepEqual(
    after.items.map((i) => i.id),
    wanted,
  );
  const t = await as('select api.today($1) as v');
  assert.deepEqual(
    t.items.map((i) => i.name),
    ['Side plank', 'Kettlebell deadlift', 'Goblet squat', 'Pogo hops', 'Reverse lunge'],
  );
  assert.equal(t.items[1].done, true);
  assert.equal(after.changed, true);
  assert.equal(summary(await planSession(as, 1, 4))[0], 'Goblet squat:starting:2', 'another round moved');
});

test('the order must be exactly that round’s exercises, once each (build 008)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  const ids = (await planSession(as, 1, 1)).items.map((i) => i.id);
  const otherRound = (await planSession(as, 1, 2)).items[0].id;
  for (const [bad, why] of [
    [ids.slice(1), 'one missing'],
    [[...ids, otherRound], 'one from another round'],
    [[ids[0], ids[0], ids[2], ids[3], ids[4]], 'a repeat'],
    [[otherRound, ...ids.slice(1)], 'swapped for another round’s'],
    [[], 'empty'],
  ]) {
    await assert.rejects(reorder(as, 1, 1, bad), /each exercise of the round once/, why);
  }
  assert.deepEqual(
    (await planSession(as, 1, 1)).items.map((i) => i.id),
    ids,
    'a refused order changed something',
  );
});

/* ---------- build 011: what he did, on the finished screen ---------- */

test('a finished day lists what was ticked, in plan order, with weights, out of how many (build 011)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await tickNth(as, 2, true); // kettlebell deadlift
  await weighNth(as, 2, 24);
  await tickNth(as, 1, true); // goblet squat, ticked second
  await weighNth(as, 1, 16);
  await tickNth(as, 5, true); // side plank
  await tickNth(as, 4, true);
  await tickNth(as, 4, false); // pogo hops, unticked again
  const t = await as('select api.finish($1, $2) as v', ['hard']);
  assert.equal(t.state, 'done');
  assert.equal(t.last.total, 5);
  assert.equal(t.last.minutes, 40);
  assert.deepEqual(t.last.items, [
    { name: 'Goblet squat', sets: 3, reps: '10', duration: null, weightKg: 16 },
    { name: 'Kettlebell deadlift', sets: 3, reps: '10', duration: null, weightKg: 24 },
    { name: 'Side plank', sets: 2, reps: null, duration: '30 s each side', weightKg: null },
  ]);
});

test('a skipped day lists nothing done (build 011)', async () => {
  const db = await buildDb();
  const as = await mark(db);
  await tickNth(as, 1, true);
  const t = await as('select api.skip($1) as v');
  assert.equal(t.last.outcome, 'skipped');
  assert.deepEqual(t.last.items, []);
});

test('setup remains available when the sign-in pool fills (Build 012, review 1)', async () => {
  const db = await buildDb();
  const code = (await db.query('select private.new_setup_code() as c')).rows[0].c;
  await db.query("insert into private.challenge (kind, challenge) select 'sign-in', $1 from generate_series(1, 250)", [
    CHALLENGE,
  ]);
  const busy = await worker(db, 'select api.signin_start_limited($1) as v', [CHALLENGE]);
  assert.equal(busy.refused, 'too-many-tries');
  const context = await worker(db, 'select api.setup_start_limited($1, $2) as v', [code, CHALLENGE]);
  assert.ok(context.challengeId, 'a full sign-in pool prevented recovery');
  assert.equal(context.name, 'Mark');
});

test('wrong setup codes and a full setup pool do not block other auth flows (Build 012, review 1)', async () => {
  const db = await buildDb();
  const code = (await db.query('select private.new_setup_code() as c')).rows[0].c;
  for (let i = 0; i < 11; i++) {
    const result = await worker(db, 'select api.setup_start_limited($1, $2) as v', ['BAD-CODE', CHALLENGE]);
    assert.equal(result.refused, 'code-not-recognised');
  }
  const recovery = await worker(db, 'select api.setup_start_limited($1, $2) as v', [code, CHALLENGE]);
  assert.ok(recovery.challengeId, 'other attempts blocked a valid code');
  await db.query(
    'insert into private.challenge (kind, challenge, person_id, setup_code_id) select c.kind, c.challenge, c.person_id, c.setup_code_id from private.challenge c cross join generate_series(1, 19) where c.id = $1',
    [recovery.challengeId],
  );
  const busy = await worker(db, 'select api.setup_start_limited($1, $2) as v', [code, CHALLENGE]);
  assert.equal(busy.refused, 'too-many-tries');
  const signIn = await worker(db, 'select api.signin_start_limited($1) as v', [CHALLENGE]);
  assert.ok(signIn.challengeId, 'a full setup pool prevented sign-in');
  await db.exec("update private.challenge set expires_at = now() - interval '1 second' where kind = 'register'");
  const retry = await worker(db, 'select api.setup_start_limited($1, $2) as v', [code, CHALLENGE]);
  assert.ok(retry.challengeId, 'expired challenges still counted');
});
