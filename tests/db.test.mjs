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
