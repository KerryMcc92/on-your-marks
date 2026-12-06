/* The Plan screen (build 005): the six-session cycle, where Mark is in it, and his own copy of the plan, which he
   can change – edit, add, remove, move up or down – for this round or every round, and restore to the starting
   plan. The database decides everything; this screen shows its answers and sends what he taps.

   "Every round" changes that exercise wherever it appears in the session's four rounds, and only what he changed
   (so round 4 stays lighter). Left for later: swapping for a similar exercise, and changing the cycle itself. */

import { detailOf, el, svg } from './core.js';

const byId = (id) => document.getElementById(id);

let whenSignedOut = () => {};
let session = null; // the session and round on show
let editing = null; // the exercise being edited, or null when adding

/* ---------- talking to the Worker ---------- */

async function ask(path, body = {}) {
  let answer;
  try {
    answer = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    throw new Error('no-signal');
  }
  if (answer.status === 401) throw new Error('signed-out');
  if (!answer.ok) throw new Error(answer.status === 400 ? 'not-accepted' : 'unknown');
  return answer.json();
}

const PROBLEMS = {
  'no-signal': 'No signal – that wasn’t saved. Try again in a moment.',
  'not-accepted':
    'That couldn’t be saved – check the name is filled in and the numbers are sensible (up to 20 exercises).',
  unknown: 'Something went wrong – that wasn’t saved. Try again.',
};

function say(text) {
  byId('plan-status').textContent = text || '';
}

async function attempt(work) {
  say('');
  try {
    return await work();
  } catch (e) {
    if (e.message === 'signed-out') {
      whenSignedOut();
      return null;
    }
    say(PROBLEMS[e.message] || PROBLEMS.unknown);
    return null;
  }
}

/* ---------- the cycle ---------- */

function showCycle(plan) {
  byId('plan-detail').hidden = true;
  byId('plan-form').hidden = true;
  byId('plan-cycle').hidden = false;
  byId('plan-where').textContent =
    plan.lap > 0 ? `Round ${plan.round} of 4 · lap ${plan.lap + 1}` : `Round ${plan.round} of 4`;
  for (const pip of document.querySelectorAll('#plan-pips span')) {
    pip.classList.toggle('on', Number(pip.dataset.round) <= plan.round);
  }
  byId('plan-sessions').replaceChildren(
    ...plan.sessions.map((s) =>
      el('li', {}, [
        el(
          'button',
          {
            type: 'button',
            class: `session-row${s.position === plan.position ? ' current' : ''}${s.kind === 'rest' ? ' rest' : ''}`,
            'data-position': String(s.position),
            on: { click: () => openSession(s.position, plan.round) },
          },
          [
            el('span', { class: 'session-badge', text: String(s.position), 'aria-hidden': 'true' }),
            el('span', { class: 'session-text' }, [
              el('span', { class: 'session-name' }, [
                s.name,
                s.position === plan.position ? el('span', { class: 'tag tag-now', text: 'NOW' }) : null,
                s.changed ? el('span', { class: 'tag tag-edited', text: 'EDITED' }) : null,
              ]),
              el('span', { class: 'session-sub', text: s.kind === 'rest' ? 'Nothing planned' : s.title }),
            ]),
          ],
        ),
      ]),
    ),
  );
}

export async function loadPlan() {
  const plan = await attempt(() => ask('/api/plan'));
  if (plan) showCycle(plan);
}

/** Opens one session of the Plan, e.g. from Today's Tomorrow card (build 011). */
export async function loadPlanAt(position, round) {
  await loadPlan();
  await openSession(position, round);
}

/* ---------- one session, one round ---------- */

const STATUS_TAG = { edited: 'EDITED', added: 'YOURS' };

function showSession(s) {
  session = s;
  byId('plan-cycle').hidden = true;
  byId('plan-form').hidden = true;
  byId('plan-detail').hidden = false;
  byId('plan-session-title').textContent = `${s.name} – ${s.title}`;
  for (const tab of document.querySelectorAll('#plan-rounds button')) {
    tab.setAttribute('aria-pressed', String(Number(tab.dataset.round) === s.round));
  }
  const rest = s.kind === 'rest';
  byId('plan-rounds').hidden = rest;
  byId('plan-rest-note').hidden = !rest;
  byId('btn-plan-add').hidden = rest;
  byId('btn-restore-session').hidden = rest;
  byId('plan-reorder-hint').hidden = rest || s.items.length < 2;
  byId('plan-items').replaceChildren(
    ...s.items.map((item) =>
      el('li', { class: 'plan-item', 'data-id': item.id }, [
        el(
          'button',
          {
            type: 'button',
            class: 'drag-handle',
            'data-id': item.id,
            'aria-label': `Move ${item.name}: drag, or use the up and down arrow keys`,
          },
          [
            svg('0 0 24 24', [
              ['circle', { cx: 9, cy: 6, r: 1.6 }],
              ['circle', { cx: 15, cy: 6, r: 1.6 }],
              ['circle', { cx: 9, cy: 12, r: 1.6 }],
              ['circle', { cx: 15, cy: 12, r: 1.6 }],
              ['circle', { cx: 9, cy: 18, r: 1.6 }],
              ['circle', { cx: 15, cy: 18, r: 1.6 }],
            ]),
          ],
        ),
        el('span', { class: 'plan-item-text' }, [
          el('span', { class: 'exercise-name' }, [
            item.name,
            STATUS_TAG[item.status]
              ? el('span', { class: `tag tag-${item.status}`, text: STATUS_TAG[item.status] })
              : null,
          ]),
          el('span', { class: 'exercise-detail', text: detailOf(item) }),
        ]),
        el('button', {
          type: 'button',
          class: 'btn-small',
          text: 'Edit',
          'aria-label': `Edit ${item.name}`,
          on: { click: () => openForm(item) },
        }),
      ]),
    ),
  );
}

async function openSession(position, round) {
  const s = await attempt(() => ask('/api/plan/session', { position, round }));
  if (s) showSession(s);
}

/* ---------- the edit form ---------- */

function openForm(item) {
  editing = item;
  byId('plan-detail').hidden = true;
  byId('plan-form').hidden = false;
  byId('plan-form-title').textContent = item ? `Edit ${item.name}` : `Add to ${session.name}`;
  byId('pf-name').value = item ? item.name : '';
  byId('pf-sets').value = item && item.sets ? String(item.sets) : '';
  byId('pf-reps').value = item && item.reps ? item.reps : '';
  byId('pf-duration').value = item && item.duration ? item.duration : '';
  byId('pf-note').value = item && item.note ? item.note : '';
  byId('pf-weighted').checked = !!(item && item.weighted);
  byId('pf-scope-round').checked = true;
  byId('pf-round-words').textContent = `Round ${session.round} only`;
  byId('plan-form-moves').hidden = !item;
  byId('btn-pf-remove').hidden = !item;
  say('');
  byId('pf-name').focus();
}

const scopeChosen = () => (byId('pf-scope-all').checked ? 'all' : 'round');

function setUpForm() {
  byId('plan-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!byId('pf-name').value.trim()) {
      say('Give the exercise a name first.');
      return;
    }
    const s = await attempt(() =>
      ask('/api/plan/save', {
        item: editing ? editing.id : null,
        position: session.position,
        round: session.round,
        scope: scopeChosen(),
        fields: {
          name: byId('pf-name').value,
          sets: byId('pf-sets').value,
          reps: byId('pf-reps').value,
          duration: byId('pf-duration').value,
          note: byId('pf-note').value,
          weighted: byId('pf-weighted').checked,
        },
      }),
    );
    if (s) {
      showSession(s);
      say('Saved.');
    }
  });
  byId('btn-pf-cancel').addEventListener('click', () => showSession(session));
  byId('btn-pf-remove').addEventListener('click', async () => {
    const s = await attempt(() => ask('/api/plan/remove', { item: editing.id, scope: scopeChosen() }));
    if (s) {
      showSession(s);
      say('Removed.');
    }
  });
  for (const [id, step] of [
    ['btn-pf-up', -1],
    ['btn-pf-down', 1],
  ]) {
    byId(id).addEventListener('click', async () => {
      const s = await attempt(() => ask('/api/plan/move', { item: editing.id, step }));
      if (s) {
        showSession(s);
        say(step < 0 ? 'Moved up.' : 'Moved down.');
      }
    });
  }
}

/* A restore asks twice: the first tap says what will happen, a second within 6 seconds does it. */
function twoTaps(button, firstWords, action) {
  const words = button.textContent;
  let armed = null;
  button.addEventListener('click', async () => {
    if (!armed) {
      button.textContent = firstWords;
      armed = setTimeout(() => {
        button.textContent = words;
        armed = null;
      }, 6000);
      return;
    }
    clearTimeout(armed);
    armed = null;
    button.textContent = words;
    await action();
  });
}

/* ---------- dragging into a new order (build 008, Kerry: "A") ----------
   Written with pointer events rather than the browser's own drag and drop, which iPhones don't offer for touch.
   Press the grip, drag, let go: the rows move as you go, and the new order is saved in one go when you let go.
   The grip also answers the up and down arrow keys, one place at a time. */

let drag = null;
let saving = false;

const rowsNow = () => [...byId('plan-items').children];
const orderNow = () => rowsNow().map((li) => li.dataset.id);

async function saveOrder(ids, focusId) {
  saving = true;
  const s = await attempt(() =>
    ask('/api/plan/reorder', { position: session.position, round: session.round, items: ids }),
  );
  saving = false;
  showSession(s || session); // refused or no signal: back as it was
  if (s) say('Order saved.');
  if (focusId) {
    const handle = document.querySelector(`#plan-items .drag-handle[data-id="${focusId}"]`);
    if (handle) handle.focus();
  }
}

function startDrag(event) {
  const handle = event.target.closest('.drag-handle');
  if (!handle || saving || drag || (event.pointerType === 'mouse' && event.button !== 0)) return;
  event.preventDefault();
  const row = handle.closest('li');
  handle.setPointerCapture(event.pointerId);
  drag = { row, handle, id: event.pointerId, startY: event.clientY, startTop: row.offsetTop, before: orderNow() };
  row.classList.add('dragging');
}

function moveDrag(event) {
  if (!drag || event.pointerId !== drag.id) return;
  const { row } = drag;
  const list = byId('plan-items');
  const next = row.nextElementSibling;
  const prev = row.previousElementSibling;
  if (next) {
    const box = next.getBoundingClientRect();
    if (event.clientY > box.top + box.height / 2) list.insertBefore(next, row);
  }
  if (prev) {
    const box = prev.getBoundingClientRect();
    // the row above moves below, rather than the dragged row moving: moving the dragged row itself would make
    // the browser let go of the finger
    if (event.clientY < box.top + box.height / 2) list.insertBefore(prev, row.nextSibling);
  }
  // the row follows the finger; moving it in the list above already accounts for the rows it passed
  row.style.transform = `translateY(${event.clientY - drag.startY - (row.offsetTop - drag.startTop)}px)`;
  // near the top or bottom of the screen, scroll so a long list can be reached
  if (event.clientY < 90) window.scrollBy(0, -14);
  else if (event.clientY > window.innerHeight - 130) window.scrollBy(0, 14);
}

function endDrag(event) {
  if (!drag || event.pointerId !== drag.id) return;
  const { row, before } = drag;
  drag = null;
  row.classList.remove('dragging');
  row.style.transform = '';
  const after = orderNow();
  if (after.join() !== before.join()) saveOrder(after);
}

function keyMove(event) {
  const handle = event.target.closest('.drag-handle');
  if (!handle || saving || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
  event.preventDefault();
  const ids = orderNow();
  const at = ids.indexOf(handle.dataset.id);
  const to = event.key === 'ArrowUp' ? at - 1 : at + 1;
  if (to < 0 || to >= ids.length) return;
  [ids[at], ids[to]] = [ids[to], ids[at]];
  saveOrder(ids, handle.dataset.id);
}

/** Sets up the screen's buttons once. onSignedOut: the session has ended – show the sign-in screen. */
export function setUpPlan(onSignedOut) {
  whenSignedOut = onSignedOut;
  byId('btn-plan-back').addEventListener('click', loadPlan);
  for (const tab of document.querySelectorAll('#plan-rounds button')) {
    tab.addEventListener('click', () => openSession(session.position, Number(tab.dataset.round)));
  }
  byId('btn-plan-add').addEventListener('click', () => openForm(null));
  const list = byId('plan-items');
  list.addEventListener('pointerdown', startDrag);
  list.addEventListener('pointermove', moveDrag);
  list.addEventListener('pointerup', endDrag);
  list.addEventListener('pointercancel', endDrag);
  list.addEventListener('keydown', keyMove);
  setUpForm();
  twoTaps(byId('btn-restore-session'), 'Tap again to put this session back as it started', async () => {
    const s = await attempt(() => ask('/api/plan/restore', { position: session.position, round: session.round }));
    if (s) {
      showSession(s);
      say('Back to the starting plan for this session.');
    }
  });
  twoTaps(byId('btn-restore-all'), 'Tap again to put the whole plan back as it started', async () => {
    const plan = await attempt(() => ask('/api/plan/restore', { position: null }));
    if (plan) {
      showCycle(plan);
      say('Back to the starting plan.');
    }
  });
}
