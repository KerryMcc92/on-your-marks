# Instructions for Claude (and any AI or developer) working in this repository

Read `README.md` first: it says what everything is, how to run the checks and how to make a build. This file is the routine and the standing rules. They come from Kerry, who builds and looks after this app for Mark. It follows Kerry's app build standard (the Life Laundry way), with the parts meant for businesses with customers left out (Kerry, 6 Dec 2026 – see `docs/spec.md`).

## Every session

1. **Start from this repository.** Pull `main` and work from what's there. Check the build number in `public/index.html` against what Kerry says is deployed.
2. **Run the checks before changing anything** (`npm run check`), so you know what already fails. Every check should pass; any failure is real.

## Every change

- **Talk before you build.** Before any code, set out the options, name the trade-offs plainly and give a recommendation. Build only once Kerry has chosen (often a single letter). When she asks "Is this right?" or "Why…?", answer and offer a fix; don't change anything until she says to.
- **Change only what was asked.** No tidying, rewording or "while I'm here" changes. If you spot something else, mention it.
- **Every fix gets a check**, named after its build and review item, and shown failing on the previous build before it passes on the new one.
- **Record why**, including what was rejected, in the commit message and in `docs/spec.md`.

## Every build

1. Bump the build number everywhere `README.md` lists (a check holds them together).
2. `npx prettier --write .`, then `npm run check`.
3. Commit to `main` with a message starting `Build NNN:` that says what changed and why, then push. Every build is committed.
4. Add an entry to `docs/spec.md` in the same commit.
5. Kerry deploys to staging (README section 4). Mark a build released in `docs/spec.md` only once Kerry confirms it's live.

## Never

- **Never ask for, accept, write down or commit a secret** – the database connection string or password, the push (VAPID) private key, the Cloudflare API token. Kerry types them into Cloudflare's or GitHub's secrets herself.
- **Never put anything in `public/` that isn't meant to be public.** Everything in it is published.
- **Never run SQL on production, or deploy to production,** without Kerry asking. Staging always comes first.
- **Never let the browser talk to the database.** Only the Worker does, through the `api` functions.
- **Never make a setup code or read sign-in data** (`private.new_setup_code()`, sessions, passkeys) through the Neon connection: a code is a key to Mark's account. Kerry makes codes in Neon's SQL Editor (README section 6).

## Wording

- Anything Mark reads is plain English, friendly and short, with no technical words.
- British spelling.
- **Spaced en dashes ( – ), never long dashes (—).** A check enforces this.
- When explaining to Kerry: plain language, short, phone-sized, and trade-offs named as trade-offs.

## The code's layout

- `public/` is the app (published as it is: no build step, no framework). `public/parts/core.js` and `public/parts/passkey.js` import nothing; no part imports `app.js`. Screens are built with `el()` from the core, which uses `textContent` – never `innerHTML`.
- A new file in `public/` goes in the offline list in `public/sw.js` (a check fails otherwise).
- `worker/` is the Cloudflare Worker: the API at `/api/…` and, from build 006, the alert schedule.
- The database (from build 002) lives in `db/`: numbered migrations, a read-only check file per migration, and checks run on a real Postgres in-process (PGlite).

## The database

- Rules live in the database, never only in the Worker: row level security on every table, a `private` schema with all access revoked, and `security definer` functions with `set search_path = ''` that check the session first (errcode 42501 when refused).
- The Worker logs in as a restricted role that can only run the `api` functions.
- A database change is a new numbered migration plus a check file (README section 5). Claude runs it on staging through Kerry's Neon connection (Kerry: "A", 6 Dec 2026), runs the check file, and saves the new staging fingerprint only when it matches. If Kerry pastes SQL herself, give it in parts of under about 3,500 characters (`node tools/sql-statements.mjs <file> --parts`).
- Never make or reset a database login through the Neon connection, and never fetch a connection string: they carry passwords. Kerry does those in Neon's dashboard and puts them straight into Cloudflare.
