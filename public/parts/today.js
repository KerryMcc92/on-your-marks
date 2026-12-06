/* The Today screen (build 004): today's real session from Mark's plan – ticks, weights, Finished and how it felt,
   Do it tomorrow and Skip. The Worker and the database decide where he is; this screen shows their answer and sends
   what he taps. Every answer is the whole screen, so it simply redraws.

   Kerry's choices (6 Dec 2026, "A A A"): the next session appears the next morning; Finished asks how it felt
   (easy / about right / hard) and opens by itself once everything is ticked; kettlebell exercises have a weight box
   filled in with last time's weight. */

import { detailOf, el, svg } from './core.js';

const byId = (id) => document.getElementById(id);
const SAVED = 'oym-today';

let current = null;
let whenSignedOut = () => {};

/* ---------- words ---------- */

const FEEL_WORDS = { easy: 'felt easy', right: 'felt about right', hard: 'felt hard' };

function dateWords(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

function roundWords(t) {
  return t.lap > 0 ? `Round ${t.round} · lap ${t.lap + 1}` : `Round ${t.round}`;
}

/* ---------- talking to the Worker ---------- */

function remember(t) {
  try {
    localStorage.setItem(SAVED, JSON.stringify(t));
  } catch {
    /* fine without */
  }
}
function recall() {
  try {
    return JSON.parse(localStorage.getItem(SAVED) || 'null');
  } catch {
    return null;
  }
}

async function ask(path, body) {
  let answer;
  try {
    answer = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
  } catch {
    throw new Error('no-signal');
  }
  if (answer.status === 401) throw new Error('signed-out');
  if (!answer.ok) throw new Error(answer.status === 409 ? 'not-now' : 'unknown');
  return answer.json();
}

const PROBLEMS = {
  'no-signal': 'No signal – that wasn’t saved. Try again in a moment.',
  'not-now': 'That can’t be changed now – here’s the latest.',
  unknown: 'Something went wrong – that wasn’t saved. Try again.',
};

function say(text) {
  byId('today-status').textContent = text || '';
}

/** Sends one change, then redraws from the answer. Signed out → back to the sign-in screen. */
async function change(path, body) {
  say('');
  try {
    show(await ask(path, body));
  } catch (e) {
    if (e.message === 'signed-out') return whenSignedOut();
    if (e.message === 'not-now') await loadToday();
    say(PROBLEMS[e.message] || PROBLEMS.unknown);
  }
}

/* ---------- drawing ---------- */

function exerciseRow(item, index, next) {
  const tick = el(
    'button',
    {
      type: 'button',
      class: 'exercise-tick',
      'aria-pressed': String(item.done),
      'data-item': item.id,
      on: { click: () => tickItem(item) },
    },
    [
      el('span', { class: 'tick-circle' }, [svg('0 0 24 24', [['polyline', { points: '5 12 10 17 19 7' }]])]),
      el('span', {}, [
        next ? el('span', { class: 'next-exercise-label', text: 'Next exercise' }) : null,
        el('span', { class: 'exercise-name', text: item.name }),
        el('span', { class: 'exercise-detail', text: detailOf(item) }),
      ]),
    ],
  );
  const parts = [tick];
  if (item.weighted) {
    const id = `weight-${index + 1}`;
    const shown = item.weightKg ?? item.lastWeightKg;
    const input = el('input', {
      id,
      class: 'weight-input',
      type: 'number',
      inputmode: 'decimal',
      min: '0.5',
      max: '300',
      step: '0.5',
      placeholder: '–',
      value: shown === null || shown === undefined ? '' : String(Number(shown)),
      'data-item': item.id,
      on: { change: (e) => saveWeight(item, e.target.value) },
    });
    parts.push(
      el('div', { class: 'weight' }, [
        el('label', { for: id, text: item.weightKg ? 'kg used' : item.lastWeightKg ? 'kg last time' : 'kg used' }),
        input,
      ]),
    );
  }
  return el('li', { class: next ? 'exercise exercise-next' : 'exercise', 'aria-current': next ? 'step' : null }, parts);
}

function show(t) {
  current = t;
  remember(t);
  const ready = t.state === 'ready';
  const items = t.items || [];
  const done = items.filter((i) => i.done).length;

  const complete = t.state === 'done' && t.last.outcome === 'done';
  const screen = byId('screen-today');
  screen.classList.toggle('session-complete', complete);
  const completion = byId('today-completion');
  completion.hidden = !complete;
  if (complete) {
    const recap = t.last.items;
    const count =
      Array.isArray(recap) && Number.isInteger(t.last.total) ? ` · ${recap.length} of ${t.last.total} done` : '';
    completion.textContent = t.last.name + count;
  }

  byId('today-date').textContent = dateWords(t.date);
  byId('today-badge').textContent = t.state === 'done' ? '✓' : String(t.position);

  if (t.state === 'done') {
    byId('today-kicker').textContent = 'Done for today';
    byId('today-title').textContent = complete ? 'Session complete' : `${t.last.name} skipped`;
  } else if (t.state === 'moved') {
    byId('today-kicker').textContent = 'Moved to tomorrow';
    byId('today-title').textContent = t.session.title;
  } else {
    byId('today-kicker').textContent =
      t.state === 'rest' ? `Rest · ${roundWords(t)}` : `${t.session.name} · ${roundWords(t)}`;
    byId('today-title').textContent = t.session.title;
  }

  // progress: only while there's a session to do
  byId('today-progress-row').hidden = !ready || items.length === 0;
  if (ready && items.length) {
    const progress = byId('today-progress');
    progress.setAttribute('aria-valuemax', String(items.length));
    progress.setAttribute('aria-valuenow', String(done));
    progress.replaceChildren(
      ...items.map((item) =>
        el('span', { class: item.done ? 'progress-segment is-done' : 'progress-segment', 'aria-hidden': 'true' }),
      ),
    );
    byId('today-progress-text').textContent =
      done === items.length
        ? `All ${items.length} done – well done`
        : `${done} of ${items.length} done${t.session.effort ? ' · ' + t.session.effort : ''}`;
  }

  byId('today-warmup').textContent = ready && t.session.warmup ? t.session.warmup : '';
  byId('today-warmup').hidden = !(ready && t.session.warmup);
  const nextExercise = items.findIndex((item) => !item.done);
  byId('today-list').replaceChildren(
    ...(ready ? items.map((item, index) => exerciseRow(item, index, index === nextExercise)) : []),
  );
  byId('today-list').hidden = !ready;

  // the message for rest, done and moved days
  const message = byId('today-message');
  message.hidden = ready;
  if (t.state === 'rest') message.textContent = 'Nothing planned today. A gentle walk is fine.';
  if (t.state === 'moved') message.textContent = `See you tomorrow for ${t.session.name}. Anything ticked is kept.`;
  if (t.state === 'done') {
    message.textContent =
      t.last.outcome === 'skipped'
        ? 'No problem – rest up and go again tomorrow.'
        : `That ${FEEL_WORDS[t.last.feel] || 'is done'}. Nice work.`;
    if (t.last.outcome === 'done' && FEEL_WORDS[t.last.feel]) {
      message.append(' ', el('span', { class: 'feel-pill', text: FEEL_WORDS[t.last.feel] }));
    }
  }
  showRecap(t);
  byId('btn-do-today').hidden = t.state !== 'moved';

  if (!ready) feelAsked = false;
  const feelShown = ready && (feelAsked || (items.length > 0 && done === items.length));
  const feelCard = byId('feel-card');
  const appearing = feelShown && feelCard.hidden;
  feelCard.hidden = !feelShown;
  byId('btn-finish').hidden = !ready || feelShown;
  // When it opens (by itself after the last tick, or from Finished), bring it into view: it sits below the list.
  if (appearing && typeof feelCard.scrollIntoView === 'function') {
    feelCard.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  byId('today-actions').hidden = !ready;

  const upNext = t.state === 'done' || t.state === 'moved' ? t.session : t.next;
  const when = t.state === 'done' || t.state === 'moved' || t.state === 'rest' ? 'Tomorrow' : 'Up next';
  byId('today-next').textContent = `${when}: ${upNext.name} – ${upNext.title}`;

  // once finished (build 011), Tomorrow is a card that opens that session in the Plan
  const finished = t.state === 'done';
  byId('today-next').hidden = finished;
  byId('today-next-card').hidden = !finished;
  if (finished) {
    byId('next-card-name').textContent = `${upNext.name} – ${upNext.title}`;
    byId('next-card-minutes').textContent = upNext.minutes ? `· ${upNext.minutes} min` : '';
    byId('today-next-card').setAttribute(
      'aria-label',
      `Tomorrow: ${upNext.name} – ${upNext.title}. Open it in the Plan`,
    );
  }
}

/* What he did, once a workout is finished (build 011, Kerry: "A"): each exercise he ticked, with the weight he
   used, and how many of the session's exercises that was. Nothing for a skipped day. */
function showRecap(t) {
  const items = (t.state === 'done' && t.last.outcome === 'done' && t.last.items) || [];
  byId('today-recap').hidden = items.length === 0;
  if (!items.length) return;
  byId('recap-count').textContent =
    `${items.length} of ${t.last.total}` + (t.last.minutes ? ` · ${t.last.minutes} min` : '');
  byId('recap-list').replaceChildren(
    ...items.map((item) =>
      el('li', { class: 'recap-item' }, [
        el('span', { class: 'recap-tick' }, [svg('0 0 24 24', [['path', { d: 'M5 12.5l4.5 4.5L19 7' }]])]),
        el('span', { class: 'recap-text' }, [
          el('span', { class: 'recap-name', text: item.name }),
          el('span', { class: 'recap-detail', text: detailOf(item) }),
        ]),
        item.weightKg ? el('span', { class: 'recap-weight', text: `${Number(item.weightKg)} kg` }) : null,
      ]),
    ),
  );
}

/* ---------- what Mark taps ---------- */

let feelAsked = false;

async function tickItem(item) {
  const doneNow = !item.done;
  await change('/api/today/tick', { item: item.id, done: doneNow });
  // Ticked a kettlebell exercise without touching its box: the weight shown (last time's) is the one he used.
  if (doneNow && item.weighted && item.weightKg == null && item.lastWeightKg != null) {
    await change('/api/today/weight', { item: item.id, weightKg: Number(item.lastWeightKg) });
  }
}

async function saveWeight(item, value) {
  const text = String(value).trim();
  const kg = text === '' ? null : Number(text);
  if (kg !== null && (!Number.isFinite(kg) || kg <= 0 || kg > 300)) {
    say('That weight doesn’t look right – use kilos, like 16.');
    return;
  }
  await change('/api/today/weight', { item: item.id, weightKg: kg });
}

/** Loads today's session. Offline: shows the last one saved on this phone, and says so. */
export async function loadToday() {
  try {
    show(await ask('/api/today'));
    say('');
  } catch (e) {
    if (e.message === 'signed-out') return whenSignedOut();
    const saved = recall();
    if (saved) show(saved);
    say(e.message === 'no-signal' ? 'No signal – showing your last saved workout.' : PROBLEMS.unknown);
  }
}

/** Sets up the screen's buttons once. onSignedOut: the session has ended – show the sign-in screen. */
export function setUpToday(onSignedOut, onOpenPlan) {
  whenSignedOut = onSignedOut;
  byId('today-next-card').addEventListener('click', () => {
    if (current && current.state === 'done') onOpenPlan(current.position, current.round);
  });
  byId('btn-finish').addEventListener('click', () => {
    feelAsked = true;
    if (current) show(current);
    byId('feel-card').querySelector('button').focus();
  });
  for (const button of document.querySelectorAll('#feel-card [data-feel]')) {
    button.addEventListener('click', () => change('/api/today/finish', { feel: button.dataset.feel }));
  }
  byId('btn-tomorrow').addEventListener('click', () => change('/api/today/tomorrow', {}));
  byId('btn-skip').addEventListener('click', () => {
    if (current && current.items.some((i) => i.done)) {
      say('You’ve ticked some off – tap Finished instead, so they count.');
      return;
    }
    change('/api/today/skip', {});
  });
  byId('btn-do-today').addEventListener('click', () => change('/api/today/today', {}));
}

/** Forgets the saved workout (signing out). */
export function forgetToday() {
  current = null;
  try {
    localStorage.removeItem(SAVED);
  } catch {
    /* fine */
  }
}
