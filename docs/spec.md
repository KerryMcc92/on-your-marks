# Baseline – running spec

What the app is, the decisions in force (with what was rejected), and what each build changed and why. Newest build first. The full workout programme and the build plan are also kept in the "Exercise app" Project on claude.ai.

## Decisions in force

- **For:** Mark (47), one user. Goals: strength, balance, cardio, VO2 max, bone density. Kit: kettlebells, Concept2 BikeErg, resistance bands, walking.
- **Name and look:** Baseline (formerly On Your Marks) – forest green and warm ivory, with a kettlebell inside the lowercase b.
- **Programme:** comes ready-made. A six-day cycle (Strength A, Engine, Walk, Strength B, Steady + Balance, Rest), four rounds with different exercises each round, Round 4 lighter, then round again a notch harder. Mark can edit, add, remove or swap exercises for this round or every round, and restore the starting plan. *Rejected:* a weekly (Mon–Sun) plan; Mark typing in every exercise himself.
- **Moving on:** the cycle moves on when Mark finishes or skips a session, never just because a day passes. "Do it tomorrow" keeps his place.
- **Recorded:** ticks, the weight actually used, how a session felt (easy / about right / hard), and his history. Used to suggest going heavier.
- **Alerts:** morning heads-up at his time; evening nudge only if nothing's ticked; a rest-day message.
- **Hosting:** one Cloudflare Worker serving the app, the API and the alert schedule, on a free `workers.dev` address (Kerry: "A"). *Rejected:* Cloudflare Pages plus a separate Worker for the schedule (two things to deploy and keep in step).
- **Database:** Neon Postgres, separate staging and production projects built from the same migrations; only the Worker talks to it, using Neon's library over HTTPS. Claude runs staging migrations through Kerry's Neon connection; production only when Kerry asks. *Rejected:* Supabase (Kerry prefers Neon for new apps); Cloudflare Hyperdrive (nothing gained for one person); Kerry pasting SQL from her phone (slower; still possible).
- **One account, Mark's (Kerry: "A", 6 Dec 2026):** Kerry may set up her own passkey on Mark's account (one setup code per phone) to see and help with his plan; anything ticked counts as his. *Rejected for now:* separate accounts each with their own plan, history and alerts.
- **Sign-in:** passkey (Face ID). Lost passkey: Kerry makes a new one-time setup code and Mark re-registers; his data is kept. *Rejected:* emailed codes; a private link with no sign-in; a recovery code Mark keeps.
- **Accounts:** Kerry's own GitHub, Cloudflare and Neon accounts (a family app, not a business), with two-step sign-in on each.
- **Build standard:** Kerry's app build standard, without the parts meant for businesses with customers – no owner area, pause switch, formal privacy notice or owner guide; Mark gets a one-page guide instead. Everything else stays (Kerry: "Yes", 6 Dec 2026).
- **Deploying:** staging is deployed by Cloudflare (Workers Builds) on every push to `main` – no keys needed (Kerry, 6 Dec 2026). Checks run on GitHub after each push and Claude runs them all before pushing, but they report rather than block staging. Production: to be decided before launch (the manual Deploy workflow, or a second Cloudflare connection on a `production` branch). *Rejected for staging:* GitHub Deploy workflow with Cloudflare keys (more set-up); a preview address per branch (passkeys only work on one address).
- **Passkeys belong to one web address.** Moving to a different address later means Mark registers again.

## Builds

### Build 013 – Baseline branding and workout flow (6 Dec 2026)

- Kerry approved the green kettlebell identity and the two Today mockups. The first unfinished exercise gets a visible label and a soft highlight. Each exercise has a segment in the progress bar, with counts still in plain text. All exercises remain available in any order.
- A completed session has a distinct heading and shows the exact number of exercises finished, the existing recap and how it felt, plus the link to tomorrow’s session. Completing early, skipping and moving to tomorrow keep their existing rules. The mockups guide the visual hierarchy rather than adding a guided sequence or new workout metrics.
- Baseline is used across the interface, install metadata, app icons, new passkey prompts and alert headings. The existing app address, passkey identity and saved workout data carry across.
- Status: prepared for staging.

### Build 012 – protect sign-in and gate production releases (6 Dec 2026)

- Kerry approved the first two priorities from the Build 011 adversarial review. Sign-in, setup and health each have a per-client Cloudflare limit of 10 requests per minute before Neon. A refused request gets 429 and a retry hint. Cloudflare counts separately by location, and people sharing an address also share its budget.
- Migration 009 gives sign-in and setup separate five-minute challenge pools. Only a valid setup code uses a setup slot. The earlier functions remain available for a Build 011 rollback. A large distributed volume can still fill the bounded sign-in pool.
- The manual Deploy workflow checks the selected commit with the same Chromium, WebKit and security jobs as the Checks workflow. GitHub runs Checks on build branches for pre-staging verification. The WebKit error-message test now supplies both browser APIs that the app's passkey check requires.
- Status: prepared for staging. A real iPhone sign-in remains the final device check.

### Build 011 – what you did, once a workout is finished (6 Dec 2026)

- Kerry: "The today screen looks so empty when a workout is finished". Four options were mocked up on a design canvas (https://claude.ai/artifact/51YkZPARVPvTGX2QkEnnkM): A what you did, B this week (days ticked, sessions, days in a row), C tomorrow in full, D round the track. Kerry chose **A**. Rejected for now: B (needs the history work, so it comes with that), C (says nothing about what he's just done), D (fiddly to draw on small phones). My suggestion to add D's round count to A wasn't taken.
- Once finished: the message card gains a "felt hard" (etc.) tag; a **What you did** card lists each exercise he ticked, in plan order, with its sets and reps or time and the weight he logged, headed "2 of 5 · 40 min"; and the Tomorrow line becomes a card ("Engine – BikeErg intervals · 35 min") that opens that session in the Plan. A skipped day shows no list and no tag, just the Tomorrow card.
- Migration 008: only `private.today_for` changes – its `last` part gains `minutes`, `total` and `items` (ticked exercises of a finished day; none for a skip). The details come from his plan, so an exercise he's edited since shows as it is now.
- The build 004 check "Finished, with how it felt…" compared the whole `last` part; it now compares its own three keys, as the new ones are checked in build 011's.
- Checks: 2 database checks (what's listed, order, weights, total, minutes; a skip lists nothing); 3 app checks (the list and count, the tag and Tomorrow card; tapping Tomorrow opens Engine in the Plan; a skip shows no list or tag), all shown failing on build 010 first. Run on staging by Claude; every check-file line ok; fingerprint 411 rows, matching.
- To try on staging: tick a few exercises (put in a weight), tap Finished, pick how it felt.
- Status: built and pushed; staging deploys from `main`.

### Build 010 – fix, second try: the tab bar sat too high when the app first opened (6 Dec 2026)

- Build 009's re-measure didn't fix it on Kerry's iPhone. More digging: a known iOS bug, with other people reporting the same status-bar-sized gap under a bar pinned to the bottom of a Home Screen web app. iOS only measures the screen properly once a page is longer than it – which is why going to Plan (a long page) and back put it right, and why the short "Done for today" page showed it.
- Kerry: "Try A" – every page is at least the status bar's height longer than the screen (`html { min-height: calc(100% + env(safe-area-inset-top)) }`, the workaround others report works). Build 009's re-measure is taken out, as it didn't help. Trade-off, accepted: on a short page Mark may be able to scroll up and down by about a finger's width. Rejected for now: B, a fixed-height frame with the content scrolling inside it (bigger change, loses tapping the clock to go to the top) – still the fallback if A fails.
- Checks: "Every page is at least a status bar longer than the screen" (reads the style – these browsers have no status bar), shown failing on build 009 first; "Without a status bar, a short page doesn't scroll and the tab bar is at the bottom", which guards everywhere else. Build 009's two checks are removed with its code. The real test is Kerry's iPhone.
- To try on staging: make sure the stamp says Build 010 (tap Refresh if offered), swipe the app away, open it from the Home Screen.
- Status: **released to staging** (6 Dec 2026, Kerry confirmed on her iPhone: the tab bar sits at the bottom).

### Build 009 – fix: the tab bar sat too high when the app first opened (6 Dec 2026)

- Found by Kerry on her iPhone (Home Screen app, build 008): on opening, the tab bar sat about a status bar's height above the bottom, with a blank band under it; going to Plan and back put it right.
- Cause: an iOS bug, not the app's layout. Opened from the Home Screen with the see-through status bar, iOS sometimes measures the screen a status bar short at first, and the tab bar is pinned to the bottom of that short screen until something on the page changes.
- Kerry: "A" – as the app opens (and on the next frame, and once more a moment later), when it comes back to the front, and when the screen turns or changes size, the tab bar is taken out and put back, which makes iOS measure again. Nothing looks different. Rejected: B, a fixed-height frame with the content scrolling inside it (bigger change, alters scrolling such as tapping the clock to go to the top, and could still be caught by the same wrong first measurement); C, a plain status bar (avoids the bug but loses the red header running to the top). B is the fallback if A doesn't fix it on the phone.
- Checks: "The tab bar is re-measured straight after opening" and "… as the app opens and comes back to the front", both shown failing on build 008 first. The checking browsers don't have iOS's bug, so they watch for the re-measure and that the bar still ends at the very bottom; the real test is Kerry's iPhone.
- To try on staging: close the app fully (swipe it away), open it from the Home Screen, and look at the tab bar.
- Status: **didn't work** – Kerry, 6 Dec 2026: the bar still sat high on her iPhone. Taken out in build 010, with its two checks.

### Build 008 – drag exercises into a new order (6 Dec 2026)

- Kerry asked "Can I drag and drop to move exercises about", then chose "A": a **grip (six dots) on each exercise** in the Plan's session view – press, drag, let go, and the new order is saved in one go. Move up / Move down stay in the Edit screen for anyone who can't drag. Rejected: B, up and down arrows on every row (simpler, but a long way round to move something from bottom to top, and cluttered on a phone).
- Written with pointer events, not the browser's own drag and drop, which iPhones don't offer for a finger. The row follows the finger, the others step aside as it passes their middle, and the screen scrolls near the top or bottom edge. Let go where it started and nothing is saved. The grip also takes the up and down arrow keys, one place at a time (keyboard and switch users), and its spoken label says so.
- The order is for the round showing (as the round tabs already work); other rounds keep theirs. Today follows it straight away, with ticks kept.
- Migration 007: `api.plan_reorder` – the list must be exactly that round's exercises, once each, or nothing changes (errcode 22023). The Worker refuses empty, odd or over-long lists (more than 20) before the database.
- Checks: 2 database checks (new order saved, Today follows, ticks kept, other rounds untouched; missing, extra, repeated, another round's or empty lists refused with nothing changed); 1 Worker check; 4 app checks (mouse drag, finger drag, arrow keys with focus kept, a drag that goes nowhere saves nothing) – all 4 shown failing on build 007 first. Three build 005 checks clicked "the first button" in a row, which is now the grip; they now click the Edit button by name (nothing else in them changed). Run on staging by Claude; every check-file line ok; fingerprint 411 rows, matching.
- To try on staging: Plan → a session → hold the dots by an exercise and drag.
- Status: **released to staging** (6 Dec 2026, Kerry confirmed on her iPhone: drag to reorder works).

### Build 007 – alerts (6 Dec 2026)

- Kerry: "A A A" – the **signing key is made by the Worker itself**, once, and kept in the database's private area, so nobody sees or types it (rejected: Kerry making it on her laptop and pasting it into Cloudflare's secrets – her usual way, but a laptop job for each of staging and live); **starting times 7:30am and 7pm**, rest-day message on; **every phone that turns alerts on gets them**.
- Migration 006: `private.push_key`, `private.push_subscription` (each phone's alert address and keys), `app.alert_settings` (quarter hours only), `private.alert_sent` (one of each kind a day), `private.alert_test` (5 an hour); ten `api` functions. `api.alerts_due` decides and claims: the morning heads-up (ready day) or rest-day message (rest day) from its time for two hours, so a missed run catches up but a late one never sends a morning message at lunchtime; the evening nudge from its time until midnight, only if nothing's ticked and the day's session is still to do. A phone its push service says is gone is forgotten; five failures in a row too.
- The Worker: `worker/push.js` – Web Push written with Web Crypto (encryption RFC 8291 aes128gcm; signing RFC 8292 VAPID, 12 hours, the app's address as contact); `worker/alerts.js` – the Alerts routes, and the schedule every 15 minutes (one database call to find what's due, one for the key, one to report: well inside the 50-requests-a-run limit).
- The app: the Alerts tab – This phone (turn on / off; on an iPhone in Safari, how to add it to the Home Screen first; blocked in Settings says so), When (morning heads-up and time, evening nudge and time, rest-day message – saved as they change), Send a test alert. The offline worker shows arriving alerts, and a tap opens the app.
- Alerts say only the session's name and what to do – nothing personal.
- Fixed while building (check "an alert route is only ever one of its own", seen failing first): an alert route was looked up by name in a way that would also find names every object has (Semgrep).
- Checks: 11 database checks (settings, phones, morning window, not late, rest day on and off, evening only if nothing's ticked, Do it tomorrow, results, test limit, the key); 10 Worker checks, including decrypting what's sent as the phone would and with the reference library (http_ece), and verifying the signature; 5 app checks, including an alert arriving and showing (full Chromium – its lightweight headless shell refuses notifications). Run on staging by Claude; every check-file line ok; fingerprint 408 rows, matching.
- To try on staging: open the app from the Home Screen, Alerts → Turn on alerts → Send a test alert.
- Status: **released to staging** (6 Dec 2026, Kerry confirmed on her iPhone: the test alert arrived).

### Build 006 – fix: the top of each screen sat under the iPhone's status bar (6 Dec 2026)

- Found by Kerry on her iPhone (Home Screen app): Today's heading started under the clock and battery. Installed, the app runs full-screen under a see-through status bar (`viewport-fit=cover`, `black-translucent`). Builds 001–003 had a preview banner at the top that made room for it; build 004 removed the banner and nothing took its place. My miss.
- Fix: Today's red header and the Plan and Alerts tops now add the status bar's height (`env(safe-area-inset-top)`) to their top padding, as the sign-in screen already did.
- Check "Every screen's top leaves room for the iPhone status bar", shown failing on build 005 first. The browsers used for checks have no status bar, so it reads the styles.
- Status: **released to staging** (6 Dec 2026, Kerry confirmed on her iPhone).

### Build 005 – the Plan: Mark's own plan, which he can change (6 Dec 2026)

- Kerry: "Build it", on this approach (set out before building): Mark edits **his own copy** of the plan, so the starting plan is never touched and **Restore** always works – one session or the whole plan; **"Every round"** changes that exercise wherever it appears in the session's four rounds – and only what he changed, so round 4 stays lighter; adding to every round puts it in all four; he can **edit, add, remove and move** exercises, tagged **EDITED** or **YOURS**. *Left for later:* "swap for similar" (needs a library of alternatives) and adding or reordering whole sessions (the six-session cycle stays fixed).
- Migration 005: `app.plan_item` (Mark's plan, copied from the starting plan the first time; removed exercises are marked, not deleted, so history keeps them); Today now reads it; ticks and weights point at a plan exercise by its id (so moving or removing an exercise can't shift a tick onto another); existing ticks on staging moved across. Eight `api` functions (tick and set_weight by id; plan, plan_session, plan_save, plan_remove, plan_move, plan_restore).
- Rules held by the database: only his own plan; a name is required; sets 1–20; text lengths capped; up to 20 exercises a round; rest days have none; reps without sets means one set. Restoring today's session mid-workout starts its ticks afresh (the exercises are new copies).
- The app: the Plan tab – the cycle with where he is (Round 1 of 4, NOW, EDITED), each session's four rounds, Edit (name, sets, reps, time, note or demo link, "uses a kettlebell"; this round / every round; move up / down; remove), + Add exercise, Restore this session / the whole plan (each needs a second tap). Switching tabs reloads, so a Plan change shows on Today straight away.
- Checks: 13 new database checks (including the migration moving existing ticks), 3 new Worker checks, 7 new app checks (edit → Today, every-round add, move and remove, two-tap restore, a nameless exercise, the rest day). Run on staging by Claude; every check-file line ok; fingerprint matching.
- Status: **released to staging** (6 Dec 2026, Kerry confirmed on her iPhone).

### Build 004 – Today, for real (6 Dec 2026)

- Kerry: "A A A" – the **next session appears the next morning** (rejected: straight away – could tempt two in a day); a session is done when Mark taps **Finished and says how it felt** (easy / about right / hard), which opens by itself once everything is ticked, and he may finish early (rejected: done automatically with no feel question – loses the "go heavier" suggestions later); **a weight box on each kettlebell exercise**, filled in with last time's weight (rejected: asking for a weight on every tick – fiddly mid-workout).
- Migration 004: `weighted` on the starting plan's 19 kettlebell exercises; `app.progress` (round, position, lap, available from), `app.session_log` (each attempt: done / skipped / rested, how it felt), `app.item_log` (ticks, weight used, the exercise's name for history). Seven `api` functions: today, tick, set_weight, finish, skip, move_to_tomorrow, do_it_today – each checks the session, and returns the whole Today screen.
- Rules held by the database: nothing can be ticked on a rest day or after finishing; weights 0–300 kg on kettlebell exercises only; one attempt open at a time; the next session from tomorrow; a missed day changes nothing (same session, ticks kept); rest days tick themselves off once their day has passed (even several days later); after round 4, round 1 again one lap on. Dates are UK dates (summer time included).
- The app: the real Today screen – the session, warm-up, exercises with details ("3 × 10 · soft, quiet landings"), weight boxes ("kg used" / "kg last time"), Finished → How did it feel?, Do it tomorrow → Do it today after all, Skip; rest, done and moved days each with their own words; Tomorrow / Up next. Offline, the last saved workout shows, and says so. If the session has ended elsewhere, back to the sign-in screen. The sample workout (`parts/sample.js`) is gone.
- Added while building (not asked, small): Skip after ticking something asks for Finished instead, so the ticks count; ticking a kettlebell exercise without touching its box records last time's weight as the weight used; the feel question scrolls into view when it opens.
- Checks: 12 new database checks (start, ticks, weights, finishing, early finish, a missed day, Do it tomorrow and back, skip, rest days, laps, last time's weight, the Worker's login refused); 4 new Worker checks; 8 new and rewritten app checks against the real plan. Run on staging by Claude; every check-file line ok; fingerprint 248 rows, matching.
- Status: **released to staging** (6 Dec 2026, Kerry confirmed on her iPhone).

### Build 003 – signing in with Face ID (6 Dec 2026)

- Kerry: "Go with your recommendations" – a session lasts until it goes **90 days unused** (rejected: Face ID every 30 days – friction for little gain on his own phone); setup codes are made by Kerry with **one line in Neon's SQL Editor** (rejected: an admin screen in the app – much more to build and secure for something done once or twice a year).
- Migration 003: `app.person`; `private` setup codes (only their SHA-256 kept; 10 characters from 30 easy-to-read letters and digits, ~49 bits; once, within 24 hours; 10 wrong tries an hour then locked), challenges (once, within 5 minutes, 50 at most), passkeys (public keys only; a counter that may never go backwards; revocable) and sessions (token hash only; rolling 90 days). Eight `api` functions for the Worker; `private.new_setup_code()`, `private.revoke_passkeys()` for Kerry.
- A wrong code is an answer, not an error, so the record of the wrong try isn't undone with it.
- The Worker (`worker/auth.js`, SimpleWebAuthn 14.1.0): set-up and sign-in, Face ID required (user verification), discoverable passkeys; cookie `__Host-oym_session` (HttpOnly, Secure, SameSite=Strict), refreshed on each visit; changes only from the app's own page (Origin = `APP_ORIGIN`). `/api/me`, `/api/setup/start|finish`, `/api/signin/start|finish`, `/api/signout`.
- The app: a sign-in screen (Sign in with Face ID; First time on this phone? → setup code); plain-words messages for every refusal; "Signed in as Mark · Sign out" on the Alerts screen. The passkey browser code is written in the app (`parts/passkey.js`) rather than loading a library. Signing out sticks on the phone even with no signal (Life Laundry lesson). Offline, a phone that was signed in still opens the app from its offline copy.
- Fixed while building (check "An odd answer from the server still gets plain words", shown failing first): a message lookup could pick a key every object has ("constructor") and show code instead of words (Semgrep).
- Checks: 10 new database checks (codes, limits, challenges, counters, sessions, sign-out, revoking, the Worker's login refused); 6 new Worker checks; 7 new app checks including **Face ID end to end in a real browser** (Chromium's pretend authenticator → the real Worker → the real database rules in memory) and sign-out sticking with no signal. The app checks now run against the real migrations, as oym_worker. Also tried the passkey library inside Cloudflare's runtime (`wrangler dev`).
- Run on staging by Claude; every check-file line ok; fingerprint 161 rows, matching.
- Status: **released to staging** (6 Dec 2026, Kerry made a setup code and signed in with Face ID on her iPhone).

### Build 002 – the database (6 Dec 2026)

- Neon project `on-your-marks-staging` (London, Postgres 18) made through Kerry's Neon connection.
- Migration 001 (foundations): schemas `app` (data), `api` (the only way in) and `private` (nobody); functions closed to everyone by default; the record of migrations; the Worker's login `oym_worker`, made with SQL so it is not an administrator (Neon's dashboard-made roles get `neon_superuser`, which can bypass row level security), with a random first password nobody knows; `api.ping()` for the health check.
- Migration 002 (the starting programme): every session and all four rounds of exercises from "Mark's training programme (v1)" – six sessions, 69 items. Kept as the starting plan, never edited in place, so Mark's later changes can always be undone.
- Both run on staging by Claude through the Neon connection (Kerry: "A"); every check-file line said ok; staging's schema fingerprint (58 rows) matches the migrations exactly and is saved in `db/checks/staging-fingerprint.json`.
- The Worker: `worker/db.js` reaches the database with Neon's library over HTTPS (Kerry: "A"). *Rejected:* Cloudflare Hyperdrive – faster with many people, but another thing to set up, with nothing gained for one. `/api/health` now also says `database`: `ok`, `not-set` (no secret yet) or `unreachable` (never the reason).
- Checks: 10 database checks on real Postgres 18 in memory (PGlite 0.5.17 – the same Postgres version as Neon), including the Worker's login being refused every table and every create, new functions being closed by default, the whole programme, refusing nonsense, and the fingerprint (shown failing on a changed migration). 3 new Worker checks (health through `api.ping` only; nothing leaked on failure). Mark sees no change in this build.
- Kerry gave the staging Worker its database login (oym_worker password reset in Neon, `DATABASE_URL` added as a Cloudflare secret).
- Status: **released to staging** (6 Dec 2026, Kerry confirmed `/api/health` says `"database":"ok"`).

### Build 001 – the start (6 Dec 2026)

- The repository, `CLAUDE.md`, `README.md`, this spec.
- Tooling: Prettier, ESLint, exact package versions, Node 22.
- The Worker (`worker/index.js`): serves the app and answers `/api/health` (up, build, environment). API answers are JSON, never cached, carry the same protections as the app, and never show internal error text.
- Security headers (`public/_headers`): scripts, styles, fonts and connections from the app's own address only; no framing; HSTS for a year.
- The app shell in the track design: Today shows a sample Strength A, Round 1 session (clearly marked as a preview); exercises tick off and the progress bar follows; Plan and Alerts are placeholders; Do it tomorrow and Skip say they arrive later.
- Offline copy (`sw.js`): versioned per build, network first, only complete successful answers saved, the API never saved, an update bar Mark controls. Fixed while building: the very first install no longer reloads the page.
- Icons (drawn by `tools/make-icons.mjs`) and self-hosted fonts.
- Checks: 16 app checks in a real browser under the real headers (build numbers, no inline scripts, offline list, module rules, wording, headers, health, Today, ticking, tabs, phone widths, accessibility basics, 404, offline opening), 5 Worker checks, and the security scan (Semgrep and npm audit) on GitHub. Also tried on Cloudflare's own local runtime (`wrangler dev`): headers, health, 404 and the `/index.html` redirect behave the same.
- GitHub workflows: checks on every push (no secrets), and a Deploy workflow Kerry runs by hand.
- Status: **released to staging** (6 Dec 2026, Kerry confirmed): https://on-your-marks-staging.mccullough-kerry.workers.dev – Today, health and Add to Home Screen checked on her iPhone. Deployed by Cloudflare Workers Builds from `main` (connected in the dashboard), so the manual Deploy workflow is not used for staging.
