# On Your Marks

Mark's exercise app. It tells him each day what to do, from a rotating six-day cycle of workouts (strength, BikeErg intervals, walking, balance), with new exercises each round. He ticks things off, and it reminds him on his iPhone.

Built and looked after by Kerry. The standing rules for any AI or developer are in `CLAUDE.md`; the running record of builds and decisions is `docs/spec.md`.

## 1. What's where

| Folder / file | What it is |
| --- | --- |
| `public/` | The app itself – published exactly as it is. `index.html` (every screen), `app.js` (start-up, tabs, offline copy), `parts/` (the screens and helpers), `app.css`, `sw.js` (offline copy), `manifest.json`, `icons/`, `fonts/` (self-hosted), `_headers` (security headers), `404.html`, `robots.txt` |
| `worker/` | The Cloudflare Worker: serves the app, answers `/api/…`, and (from build 006) sends the alerts on a schedule |
| `wrangler.jsonc` | Cloudflare settings. A plain deploy goes to **staging**; production only with `--env production` |
| `tests/` | The checks (section 3) |
| `tools/` | Small helpers: `make-icons.mjs` draws the icons, `copy-fonts.mjs` copies the fonts from npm |
| `security/accepted-findings.json` | Security-scan findings already looked at, each with a reason |
| `.github/workflows/` | `checks.yml` runs every check on every push (no secrets); `deploy.yml` deploys when Kerry presses Run |
| `docs/spec.md` | What each build changed and why, and the decisions in force |

## 2. How it fits together

- **One Cloudflare Worker** serves the app's files and its API, on a free `workers.dev` address. Staging and production are separate Workers (`on-your-marks-staging`, `on-your-marks`).
- **The database (from build 002) is Neon Postgres**: separate staging and production projects, both built from the same migration files. Only the Worker talks to it; the browser never holds a database key.
- **Sign-in (build 003) is a passkey** – Face ID on Mark's iPhone. The first passkey is set up with a one-time code from Kerry.
- **Alerts (build 006)** are web push, sent by the Worker's schedule. On iPhone they need the app added to the Home Screen (iOS 16.4 or later).

## 3. Checks

Needs Node 22 or later.

```
npm ci
npx playwright install chromium
npm run check
```

`npm run check` runs, in order: Prettier (layout), ESLint (code slips), the Worker's checks, and the app's checks in a real browser (`tests/run-tests.mjs`). The app checks run under the real security headers, against a small stand-in for Cloudflare that hands `/api/…` to the real Worker code.

- One check only: `node tests/run-tests.mjs "Today"`.
- In Safari's engine: `npx playwright install webkit`, then `OYM_BROWSER=webkit npm test` (PowerShell: `$env:OYM_BROWSER='webkit'; npm test`).
- The security scan (Semgrep and npm audit) runs on GitHub after every push.

## 4. Making a build and deploying it

**The build number** is in five places, held together by a check:

- `public/index.html` – the `oym-build` meta tag and the `build-stamp` text
- `public/parts/core.js` – `BUILD`
- `public/sw.js` – `CACHE` (`on-your-marks-vNNN`): this is what makes phones pick up the new version
- `worker/build.js` – `BUILD`

**Deploying (Kerry):** on GitHub, open **Actions → Deploy → Run workflow**, choose **staging**, and press Run. It runs every check first and deploys only if they all pass. Production: choose **production** and type the word `production` in the confirm box. Staging always comes first.

One-time set-up for deploying (Kerry, in GitHub: **Settings → Secrets and variables → Actions → New repository secret**):

- `CLOUDFLARE_API_TOKEN` – in Cloudflare, **My Profile → API Tokens → Create Token**, using the **Edit Cloudflare Workers** template
- `CLOUDFLARE_ACCOUNT_ID` – shown on Cloudflare's **Workers & Pages** overview page

Afterwards, staging's health can be seen at `https://on-your-marks-staging.<your-subdomain>.workers.dev/api/health`.

## 5. Security in short

Strict security headers on everything (`public/_headers`, and the same on API answers); no scripts, handlers or styles written into pages; fonts and code served from the app's own address only; screens built with `textContent`, never `innerHTML`; nothing secret in the repository or in `public/`.
