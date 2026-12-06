# On Your Marks

Mark's exercise app. It tells him each day what to do, from a rotating six-day cycle of workouts (strength, BikeErg intervals, walking, balance), with new exercises each round. He ticks things off, and it reminds him on his iPhone.

Built and looked after by Kerry. The standing rules for any AI or developer are in `CLAUDE.md`; the running record of builds and decisions is `docs/spec.md`.

## 1. What's where

| Folder / file | What it is |
| --- | --- |
| `public/` | The app itself – published exactly as it is. `index.html` (every screen), `app.js` (start-up, tabs, offline copy), `parts/` (the screens and helpers), `app.css`, `sw.js` (offline copy), `manifest.json`, `icons/`, `fonts/` (self-hosted), `_headers` (security headers), `404.html`, `robots.txt` |
| `worker/` | The Cloudflare Worker: serves the app, answers `/api/…` (`auth.js` signing in, `today.js` the Today screen, `plan.js` the Plan screen, `alerts.js` and `push.js` alerts, `db.js` the database), and (from build 006) sends the alerts on a schedule |
| `wrangler.jsonc` | Cloudflare settings. A plain deploy goes to **staging**; production only with `--env production` |
| `db/` | The database: `migrations/` (numbered, run in order), `checks/` (a read-only check file per migration – every line must say ok – and `staging-fingerprint.json`), `fingerprint.sql` (section 6) |
| `tests/` | The checks (section 3) |
| `tools/` | Small helpers: `make-icons.mjs` draws the icons, `copy-fonts.mjs` copies the fonts from npm, `sql-statements.mjs` splits a migration into statements (or phone-sized parts), `fingerprint.mjs` works out the schema fingerprint |
| `security/accepted-findings.json` | Security-scan findings already looked at, each with a reason |
| `.github/workflows/` | `checks.yml` runs every check on every push (no secrets); `deploy.yml` deploys when Kerry presses Run |
| `docs/spec.md` | What each build changed and why, and the decisions in force |

## 2. How it fits together

- **Alerts (build 007):** every 15 minutes the Worker's schedule (`wrangler.jsonc`, triggers) asks the database what's due (`api.alerts_due`, which claims each alert so it's never sent twice), encrypts each one for the phone it's going to and signs it (`worker/push.js`: Web Push, RFC 8291 and 8292), and reports back. The signing key is made by the Worker the first time it's needed and kept in the database's private area – nobody sees or types it. On iPhone, alerts need the app on the Home Screen; the Alerts tab explains.
- **The Plan (build 005):** Mark's own copy of the plan (`app.plan_item`), made from the starting plan (`app.item_template`, never changed) the first time it's needed; Today reads it. He can edit, add, remove and move exercises for this round or every round, and restore one session or the whole plan. From build 008 he can drag exercises into a new order (the grip on each row; `api.plan_reorder`).
- **Today (build 004):** the database knows where Mark is – round 1–4, session 1–6, lap – and what he has ticked and lifted. The app asks `/api/today` and redraws from the answer; each tap (tick, weight, Finished + how it felt, Do it tomorrow, Skip) sends one change and gets the whole screen back. The next session appears the next morning (UK time); a rest day ticks itself off once its day has passed; the cycle never moves just because a day passes.

- **One Cloudflare Worker** serves the app's files and its API, on a free `workers.dev` address. Staging and production are separate Workers (`on-your-marks-staging`, `on-your-marks`).
- **The database is Neon Postgres 18** in London: staging is the Neon project `on-your-marks-staging`; production gets its own project at launch, built fresh from the same migration files. Only the Worker talks to it (`worker/db.js`, Neon's library over HTTPS), logging in as `oym_worker`, which can run the `api` functions and nothing else. The browser never holds a database address or key.
- **Sign-in is a passkey** – Face ID on Mark's iPhone (`worker/auth.js`, SimpleWebAuthn; `public/parts/account.js` and `passkey.js` in the app). The first passkey is set up with a one-time code from Kerry (section 6). The session cookie is HttpOnly, SameSite=Strict and `__Host-`; it lasts until 90 days unused. Changes are only accepted from the app's own page (the Origin must be `APP_ORIGIN`, set per environment in `wrangler.jsonc`).
- **Alerts (build 006)** are web push, sent by the Worker's schedule. On iPhone they need the app added to the Home Screen (iOS 16.4 or later).

## 3. Checks

Needs Node 22 or later.

```
npm ci
npx playwright install chromium
npm run check
```

`npm run check` runs, in order: Prettier (layout), ESLint (code slips), the Worker's checks, the database's checks (`tests/db.test.mjs`: a real Postgres 18 in memory – PGlite – built from the migrations), and the app's checks in a real browser (`tests/run-tests.mjs`). The app checks run under the real security headers, against a small stand-in for Cloudflare that hands `/api/…` to the real Worker code.

- One check only: `node tests/run-tests.mjs "Today"`.
- In Safari's engine: `npx playwright install webkit`, then `OYM_BROWSER=webkit npm test` (PowerShell: `$env:OYM_BROWSER='webkit'; npm test`).
- The security scan (Semgrep and npm audit) runs on GitHub after every push.

## 4. Making a build and deploying it

**The build number** is in five places, held together by a check:

- `public/index.html` – the `oym-build` meta tag and the `build-stamp` text
- `public/parts/core.js` – `BUILD`
- `public/sw.js` – `CACHE` (`on-your-marks-vNNN`): this is what makes phones pick up the new version
- `worker/build.js` – `BUILD`

**Deploying staging:** automatic. Cloudflare (Workers Builds, connected to this repository in the dashboard on the `on-your-marks-staging` Worker) deploys every push to `main` within a couple of minutes. Push to a `build/*` branch to run the full GitHub checks before pushing that commit to `main`. Cloudflare does not run the checks on its automatic deployment.

Staging: https://on-your-marks-staging.mccullough-kerry.workers.dev (health: `/api/health`).

**Deploying production:** configuration and approval are still required before launch. The manual Deploy workflow requires `main`, typed confirmation, and successful Chromium, WebKit and security checks on the same commit. Apply the database migrations to the production database before releasing the matching Worker. Kerry adds any required Cloudflare secrets to GitHub.

## 5. The database: making a change

1. A new numbered file in `db/migrations/` and a read-only check file in `db/checks/`. Every new rule, and every fix to one, gets a check in `tests/db.test.mjs`, shown failing first.
2. `npm run test:db` passes except the fingerprint check (staging hasn't got the change yet).
3. **Staging:** Claude runs the migration through Kerry's Neon connection (Kerry: "A", 6 Dec 2026), one statement at a time (`node tools/sql-statements.mjs <file>`), then the check file – every line must say ok. Kerry can instead paste it into Neon's SQL Editor in parts: `node tools/sql-statements.mjs <file> --parts`.
4. Run `node tools/fingerprint.mjs --query` on staging. Its `n` and `hash` must equal `node tools/fingerprint.mjs`; only then save it with `node tools/fingerprint.mjs --save` and commit.
5. **Production:** never without Kerry asking.

**The Worker's database login (once per database, Kerry):** the `oym_worker` login is made by migration 001 with a random password nobody knows. To connect the Worker: Neon dashboard → the project → **Roles** → `oym_worker` → **Reset password**; then **Connect**, choose role `oym_worker`, copy the connection string; then Cloudflare → Workers & Pages → the Worker → **Settings → Variables and Secrets → Add** → type **Secret**, name `DATABASE_URL`, paste, **Deploy**. `/api/health` then says `"database":"ok"`. Never make this login in Neon's dashboard: dashboard-made roles are administrators.

## 6. Signing Mark in (Kerry)

- **A setup code:** Neon → the project → **SQL Editor** → run `select private.new_setup_code();` It shows a code like `K7QM-3XPD-T2`, once. It works once, within 24 hours. Give it to Mark; he taps **First time on this phone?** and types it in, then Face ID. (If the app says you’ve tried too often, wait a minute and retry.)
- **A new phone, or a lost passkey:** make a new code the same way. His plan and history stay.
- **A lost or stolen phone:** run `select private.revoke_passkeys();` – every passkey stops working and every session ends – then make a new code.
- Each address has its own passkeys: one on staging (for testing) doesn't work on the live app, and the other way round.
- The AI never makes codes: they are keys to Mark's account.

## 7. Security in short

The database's rules live in the database: row level security on every table, a `private` schema nobody can reach, and `security definer` functions with an empty search path as the only way in. Strict security headers on everything (`public/_headers`, and the same on API answers); no scripts, handlers or styles written into pages; fonts and code served from the app's own address only; screens built with `textContent`, never `innerHTML`; nothing secret in the repository or in `public/`.
