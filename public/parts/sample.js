/* Sample workout for the preview (build 001): Strength A, Round 1, from Mark's starting programme.
   Replaced by the real plan from the database in build 004. The weights are examples only – Mark sets his own.
   Imports nothing. */

export const SAMPLE_SESSION = Object.freeze({
  position: 1,
  cycleLength: 6,
  round: 1,
  name: 'Strength A',
  title: 'Legs, hips & bone',
  warmup: 'Warm-up first – 7 min',
  effort: 'leave 2–3 reps in the tank',
  next: 'Engine – BikeErg intervals',
  exercises: Object.freeze([
    { id: 'goblet-squat', name: 'Goblet squat', detail: '3 × 10 · 16 kg' },
    { id: 'kb-deadlift', name: 'Kettlebell deadlift', detail: '3 × 10 · 20 kg' },
    { id: 'reverse-lunge', name: 'Reverse lunge', detail: '3 × 8 each leg' },
    { id: 'pogo-hops', name: 'Pogo hops', detail: '3 × 10 · soft landings' },
    { id: 'side-plank', name: 'Side plank', detail: '2 × 30 s each side' },
  ]),
});
