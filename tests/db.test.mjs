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
