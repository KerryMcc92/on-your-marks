/* The Today screen: today's session, exercises to tick off, and the progress bar.
   Build 001 shows the sample session and keeps ticks in memory only (nothing is saved yet). */

import { el, svg, shortDate } from './core.js';

const byId = (id) => document.getElementById(id);

export function showToday(session) {
  const done = new Set();

  byId('today-date').textContent = shortDate();
  byId('today-badge').textContent = String(session.position);
  byId('today-kicker').textContent = `${session.name} · Round ${session.round}`;
  byId('today-title').textContent = session.title;
  byId('today-warmup').textContent = session.warmup;
  byId('today-next').textContent = `Up next: ${session.next}`;

  const progress = byId('today-progress');
  progress.setAttribute('aria-valuemax', String(session.exercises.length));

  function updateProgress() {
    const total = session.exercises.length;
    progress.setAttribute('aria-valuenow', String(done.size));
    byId('today-progress-fill').style.width = `${Math.round((done.size / total) * 100)}%`;
    byId('today-progress-text').textContent =
      done.size === total ? `All ${total} done – well run` : `${done.size} of ${total} done · ${session.effort}`;
  }

  const list = byId('today-list');
  list.replaceChildren(
    ...session.exercises.map((exercise) => {
      const button = el(
        'button',
        {
          type: 'button',
          class: 'exercise-tick',
          'aria-pressed': 'false',
          'data-exercise': exercise.id,
          on: {
            click: () => {
              if (done.has(exercise.id)) done.delete(exercise.id);
              else done.add(exercise.id);
              button.setAttribute('aria-pressed', String(done.has(exercise.id)));
              updateProgress();
            },
          },
        },
        [
          el('span', { class: 'tick-circle' }, [svg('0 0 24 24', [['polyline', { points: '5 12 10 17 19 7' }]])]),
          el('span', {}, [
            el('span', { class: 'exercise-name', text: exercise.name }),
            el('span', { class: 'exercise-detail', text: exercise.detail }),
          ]),
        ],
      );
      return el('li', { class: 'exercise' }, [button]);
    }),
  );

  const status = byId('today-status');
  const notYet = () => {
    status.textContent = 'Not working yet – this arrives in a later build.';
  };
  byId('btn-tomorrow').addEventListener('click', notYet);
  byId('btn-skip').addEventListener('click', notYet);

  updateProgress();
}
