-- On Your Marks – migration 002: the starting programme (build 002)
--
-- Run as the database owner, on STAGING first, after 001. Then run db/checks/002_programme.check.sql.
--
-- Mark's ready-made programme ("On Your Marks – Mark's training programme (v1)" in the Exercise app Project):
-- a six-session cycle, each session with four rounds of different exercises. These rows are the STARTING plan and
-- are never edited in place: Mark's own changes (build 005) are kept separately, so "Restore starting plan" always
-- works. A new version of the programme is a new migration.

create table app.session_template (
  position smallint primary key check (position between 1 and 6),
  code text not null unique check (code ~ '^[a-z][a-z0-9-]{1,30}$'),
  name text not null check (length(name) between 1 and 40),
  title text not null check (length(title) between 1 and 60),
  kind text not null check (kind in ('strength', 'engine', 'walk', 'steady', 'rest')),
  minutes smallint check (minutes between 5 and 120),
  effort text check (length(effort) <= 80),
  warmup text check (length(warmup) <= 200),
  check ((kind = 'rest') = (minutes is null))
);
alter table app.session_template enable row level security;
revoke all on app.session_template from public;

create table app.item_template (
  session_position smallint not null references app.session_template (position),
  round smallint not null check (round between 1 and 4),
  sort smallint not null check (sort between 1 and 20),
  name text not null check (length(name) between 1 and 60),
  sets smallint check (sets between 1 and 20),
  reps text check (length(reps) between 1 and 30),
  duration text check (length(duration) between 1 and 40),
  note text check (length(note) between 1 and 120),
  primary key (session_position, round, sort),
  check (reps is null or sets is not null)
);
alter table app.item_template enable row level security;
revoke all on app.item_template from public;

insert into app.session_template (position, code, name, title, kind, minutes, effort, warmup) values
  (1, 'strength-a', 'Strength A', 'Legs, hips & bone', 'strength', 40, 'leave 2–3 reps in the tank',
   'Warm-up first – 3 min easy bike, band pull-aparts ×15, halos ×5 each way, squats ×10, hip hinges ×10'),
  (2, 'engine', 'Engine', 'BikeErg intervals', 'engine', 35, 'hard means only a few words', null),
  (3, 'walk', 'Walk', 'Brisk walk', 'walk', 40, 'brisk – hills if you can', null),
  (4, 'strength-b', 'Strength B', 'Upper body, carries & balance', 'strength', 40, 'leave 2–3 reps in the tank',
   'Warm-up first – 3 min easy bike, band pull-aparts ×15, halos ×5 each way, squats ×10, hip hinges ×10'),
  (5, 'steady', 'Steady + Balance', 'Easy miles, steady feet', 'steady', 50, 'easy – you could chat', null),
  (6, 'rest', 'Rest', 'Rest day', 'rest', null, null, null);

-- Strength A – legs, hips & bone. Rest 60–90 s between sets.
insert into app.item_template (session_position, round, sort, name, sets, reps, duration, note) values
  (1, 1, 1, 'Goblet squat', 3, '10', null, null),
  (1, 1, 2, 'Kettlebell deadlift', 3, '10', null, null),
  (1, 1, 3, 'Reverse lunge', 3, '8 each leg', null, null),
  (1, 1, 4, 'Pogo hops', 3, '10', null, 'soft, quiet landings'),
  (1, 1, 5, 'Side plank', 2, null, '30 s each side', null),
  (1, 2, 1, 'Kettlebell front squat', 3, '8', null, null),
  (1, 2, 2, 'Single-leg kettlebell deadlift', 3, '8 each leg', null, null),
  (1, 2, 3, 'Step-ups', 3, '10 each leg', null, null),
  (1, 2, 4, 'Drop to landing', 3, '6', null, 'land soft and hold for a second'),
  (1, 2, 5, 'Band glute bridge', 3, '15', null, null),
  (1, 3, 1, 'Pause goblet squat', 4, '8', null, '2 s pause at the bottom'),
  (1, 3, 2, 'Kettlebell swing', 5, '15', null, null),
  (1, 3, 3, 'Split squat', 3, '8 each leg', null, null),
  (1, 3, 4, 'Skater hops', 3, '8 each side', null, 'soft, quiet landings'),
  (1, 3, 5, 'Dead bug', 3, '10', null, null),
  (1, 4, 1, 'Goblet squat', 2, '10', null, null),
  (1, 4, 2, 'Kettlebell deadlift', 2, '10', null, null),
  (1, 4, 3, 'Lateral band walk', 2, '12 each way', null, null),
  (1, 4, 4, 'Pogo hops', 2, '10', null, 'soft, quiet landings'),
  (1, 4, 5, 'Farmer hold', 2, null, '30 s', null);

-- Engine – VO2 max on the BikeErg. Warm up building, cool down easy.
insert into app.item_template (session_position, round, sort, name, sets, reps, duration, note) values
  (2, 1, 1, 'Warm-up ride', null, null, '8–10 min', 'easy, building'),
  (2, 1, 2, 'Hard efforts', 4, null, '4 min hard', '3 min easy between'),
  (2, 1, 3, 'Cool-down ride', null, null, '5 min', 'easy'),
  (2, 2, 1, 'Warm-up ride', null, null, '8–10 min', 'easy, building'),
  (2, 2, 2, '30/30s', 2, null, '10 × 30 s hard / 30 s easy', '4 min easy between sets'),
  (2, 2, 3, 'Cool-down ride', null, null, '5 min', 'easy'),
  (2, 3, 1, 'Warm-up ride', null, null, '8–10 min', 'easy, building'),
  (2, 3, 2, 'Hard efforts', 5, null, '3 min hard', '2 min easy between'),
  (2, 3, 3, 'Cool-down ride', null, null, '5 min', 'easy'),
  (2, 4, 1, 'Warm-up ride', null, null, '8–10 min', 'easy, building'),
  (2, 4, 2, 'Short efforts', 6, null, '1 min hard', '2 min easy between'),
  (2, 4, 3, 'Cool-down ride', null, null, '5 min', 'easy');

-- Walk – active recovery. Rounds 2 and 3 add faster bursts.
insert into app.item_template (session_position, round, sort, name, sets, reps, duration, note) values
  (3, 1, 1, 'Brisk walk', null, null, '30–45 min', 'hills if you can'),
  (3, 2, 1, 'Brisk walk', null, null, '30–45 min', 'hills if you can'),
  (3, 2, 2, 'Faster bursts', 5, null, '1 min', 'during the walk'),
  (3, 3, 1, 'Brisk walk', null, null, '30–45 min', 'hills if you can'),
  (3, 3, 2, 'Faster bursts', 5, null, '1 min', 'during the walk'),
  (3, 4, 1, 'Brisk walk', null, null, '30–45 min', 'easy pace this week');

-- Strength B – upper body, carries & balance. Rest 60–90 s between sets.
insert into app.item_template (session_position, round, sort, name, sets, reps, duration, note) values
  (4, 1, 1, 'Kettlebell floor press', 3, '10 each arm', null, null),
  (4, 1, 2, 'Kettlebell bent-over row', 3, '10 each arm', null, null),
  (4, 1, 3, 'Band overhead press', 3, '12', null, null),
  (4, 1, 4, 'Suitcase carry', 3, null, '30 m each side', null),
  (4, 1, 5, 'Single-leg stand', 3, null, '30 s each leg', null),
  (4, 2, 1, 'Push-ups', 3, '8–12', null, 'hands on a bench if needed'),
  (4, 2, 2, 'Band row', 3, '15', null, null),
  (4, 2, 3, 'Half-kneeling kettlebell press', 3, '8 each arm', null, null),
  (4, 2, 4, 'Farmer carry', 3, null, '40 m', null),
  (4, 2, 5, 'Heel-to-toe walk', 3, '10 steps', null, 'forwards and back'),
  (4, 3, 1, 'Kettlebell clean & press', 4, '5 each arm', null, null),
  (4, 3, 2, 'Gorilla row', 3, '8 each arm', null, null),
  (4, 3, 3, 'Band face pull', 3, '15', null, null),
  (4, 3, 4, 'Turkish get-up', 2, '2 each side', null, 'light bell, slow and smooth'),
  (4, 3, 5, 'Single-leg stand, eyes closed', 3, null, '20 s each leg', 'near a wall'),
  (4, 4, 1, 'Push-ups', 2, '8', null, null),
  (4, 4, 2, 'Band row', 2, '15', null, null),
  (4, 4, 3, 'Suitcase carry', 2, null, '30 m each side', null),
  (4, 4, 4, 'Single-leg stand', 2, null, '30 s each leg', null);

-- Steady + Balance – Zone 2, then a balance finisher.
insert into app.item_template (session_position, round, sort, name, sets, reps, duration, note) values
  (5, 1, 1, 'Easy ride or brisk walk', null, null, '35–40 min', 'BikeErg or outdoors'),
  (5, 1, 2, 'Single-leg stand', 3, null, '30 s each leg', null),
  (5, 1, 3, 'Heel-to-toe walk', 3, '10 steps', null, null),
  (5, 2, 1, 'Easy ride or brisk walk', null, null, '35–40 min', 'BikeErg or outdoors'),
  (5, 2, 2, 'Single-leg clock reach', 3, '6 each leg', null, null),
  (5, 2, 3, 'Lateral step-overs', 3, '10', null, null),
  (5, 3, 1, 'Easy ride or brisk walk', null, null, '35–40 min', 'BikeErg or outdoors'),
  (5, 3, 2, 'Single-leg stand on a cushion', 3, null, '30 s each leg', null),
  (5, 3, 3, 'Single-leg kettlebell pass-around', 3, '5 each leg', null, null),
  (5, 4, 1, 'Easy ride or brisk walk', null, null, '35–40 min', 'BikeErg or outdoors'),
  (5, 4, 2, 'Single-leg stand', 2, null, '30 s each leg', null),
  (5, 4, 3, 'Easy stretch', null, null, '5 min', null);

-- Rest: no items.

insert into private.migrations (name) values ('002_programme');
