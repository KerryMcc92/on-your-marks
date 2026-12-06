/* The Worker's way into the database (build 002).

   - Only the Worker talks to the database, and only through the api functions (the database refuses everything
     else to this login). The browser never holds a database address or key.
   - The connection string is the secret DATABASE_URL, which Kerry puts into Cloudflare herself. It logs in as
     oym_worker. It is never written in the repository or seen by the AI.
   - Neon's own library sends each query over an ordinary HTTPS request (Kerry: "A", rather than Cloudflare
     Hyperdrive), which suits a Worker: no connection to keep open.

   The checks swap the library for a stand-in with useDatabaseFactory(), so they never reach a real database. */

import { neon } from '@neondatabase/serverless';

let factory = (url) => neon(url);

/** For the checks only: replace how a connection is made. */
export function useDatabaseFactory(makeConnection) {
  factory = makeConnection;
}

/** A query function for this request, or null when no database is set up (the secret is missing). */
export function database(env) {
  if (!env.DATABASE_URL) return null;
  return factory(env.DATABASE_URL);
}
