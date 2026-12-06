/* The schema fingerprint, worked out from the migration files (in memory), as a count and a single hash – and the
   query that gives the same count and hash on a real database, to run on staging after a migration.
     node tools/fingerprint.mjs            prints { n, hash } for the repo's migrations
     node tools/fingerprint.mjs --query    prints the SQL to run on staging (same columns)
     node tools/fingerprint.mjs --save     saves the repo's fingerprint rows as db/checks/staging-fingerprint.json –
                                           ONLY after staging's { n, hash } has been seen to match */
import fs from 'node:fs';
import path from 'node:path';
import { buildDb, fingerprintSql, ROOT } from '../tests/db/build.mjs';

export function hashQuery() {
  const inner = fingerprintSql()
    .split('\n')
    .filter((l) => !l.startsWith('--'))
    .join('\n')
    .replace(/;\s*$/, '');
  return (
    "select count(*)::int as n, md5(string_agg(kind || '|' || name || '|' || detail, chr(10) " +
    'order by kind collate "C", name collate "C")) as hash from (' +
    inner +
    ') f'
  );
}

const flag = process.argv[2];
if (flag === '--query') {
  console.log(hashQuery());
} else {
  const db = await buildDb();
  const { rows } = await db.query(hashQuery());
  if (flag === '--save') {
    const list = (await db.query(fingerprintSql())).rows.map((r) => [r.kind, r.name, r.detail]);
    const file = path.join(ROOT, 'db', 'checks', 'staging-fingerprint.json');
    const body = { savedAt: new Date().toISOString(), n: rows[0].n, hash: rows[0].hash, rows: list };
    fs.writeFileSync(file, JSON.stringify(body, null, 1) + '\n');
    console.log('saved', path.relative(ROOT, file));
  }
  console.log(JSON.stringify(rows[0]));
}
