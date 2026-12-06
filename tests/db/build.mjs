/* Builds a fresh database in memory (PGlite – real Postgres 18, the same version as Neon) from the migration files,
   in order, exactly as they would be run on staging. Used by tests/db.test.mjs and tools/fingerprint.mjs. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const MIGRATIONS = path.join(ROOT, 'db', 'migrations');

export function migrationFiles() {
  return fs
    .readdirSync(MIGRATIONS)
    .filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f))
    .sort();
}

/** A fresh database with the migrations up to and including `upTo` (a file name), or all of them. */
export async function buildDb(upTo) {
  const db = new PGlite();
  for (const file of migrationFiles()) {
    await db.exec(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
    if (file === upTo) break;
  }
  return db;
}

export const fingerprintSql = () => fs.readFileSync(path.join(ROOT, 'db', 'fingerprint.sql'), 'utf8');

export async function fingerprint(db) {
  const { rows } = await db.query(fingerprintSql());
  return rows.map((r) => [r.kind, r.name, r.detail]);
}

/** The Worker's view of a database: every query runs as oym_worker, as on Neon. Same shape as Neon's library
    (query(text, params) gives the rows; a refusal throws with its code). */
export function workerConnection(db) {
  return {
    query: (text, params = []) =>
      db.transaction(async (tx) => {
        await tx.exec('set local role oym_worker');
        return (await tx.query(text, params)).rows;
      }),
  };
}
