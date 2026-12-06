-- On Your Marks – migration 004: Today, for real (build 004)
--
-- Run as the database owner, on STAGING first, after 003. Then run db/checks/004_today.check.sql.
--
-- Kerry's choices (6 Dec 2026, "A A A"):
--   1. The next session appears the next morning (midnight, UK time), never straight after finishing.
--   2. A session is done when Mark taps Finished and says how it felt: easy, about right or hard (he may finish
--      early). Rest days tick themselves off once the day has passed.
--   3. Kettlebell exercises have a weight box, filled in with what he used last time; ticking stays one tap.
-- Earlier: the cycle moves on only when Mark finishes or skips – never just because a day passes. "Do it tomorrow"
-- keeps his place.
--
-- Where he is: app.progress (one row per person) – round 1–4, position 1–6 in the cycle, lap (how many times
-- round all four rounds), and the day the current session is available from. What he did: app.session_log (one row
-- per attempt) and app.item_log (each exercise ticked, and the weight used).

-- Which starting-plan exercises use a kettlebell (they get a weight box). A new column describing the starting
-- plan, not a change to it.
alter table app.item_template add column weighted boolean not null default false;
update app.item_template set weighted = true
where name ilike any (array['%kettlebell%', '%goblet%', '%farmer%', '%suitcase%', '%gorilla%', '%turkish%']);

create table app.progress (
  person_id uuid primary key references app.person (id) on delete cascade,
  round smallint not null default 1 check (round between 1 and 4),
  position smallint not null default 1 references app.session_template (position),
  lap smallint not null default 0 check (lap between 0 and 1000),
  available_from date not null,
  updated_at timestamptz not null default now()
);
alter table app.progress enable row level security;
revoke all on app.progress from public;

create table app.session_log (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references app.person (id) on delete cascade,
  round smallint not null check (round between 1 and 4),
  position smallint not null references app.session_template (position),
  lap smallint not null check (lap >= 0),
  local_date date not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  outcome text check (outcome in ('done', 'skipped', 'rested')),
  feel text check (feel in ('easy', 'right', 'hard')),
  check ((finished_at is null) = (outcome is null)),
  check (feel is null or outcome = 'done')
);
-- At most one attempt open at a time.
create unique index session_log_one_open on app.session_log (person_id) where finished_at is null;
create index session_log_person_date on app.session_log (person_id, local_date);
alter table app.session_log enable row level security;
revoke all on app.session_log from public;

create table app.item_log (
  session_log_id uuid not null references app.session_log (id) on delete cascade,
  sort smallint not null check (sort between 1 and 20),
  name text not null check (length(name) between 1 and 60),
  done boolean not null default false,
  weight_kg numeric(5, 2) check (weight_kg > 0 and weight_kg <= 300),
  updated_at timestamptz not null default now(),
  primary key (session_log_id, sort)
);
create index item_log_name on app.item_log (name);
alter table app.item_log enable row level security;
revoke all on app.item_log from public;

-- ---------- helpers (private) ----------

-- Who this session token belongs to, or a refusal (42501). Same rules as api.whoami.
create function private.person_for(token text)
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  who uuid;
begin
  perform private.check_token(token);
  select person_id into who from private.session
  where token_hash = private.sha256_text(token) and expires_at > now();
  if who is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  return who;
end
$$;
revoke all on function private.person_for(text) from public;

-- Today's date where Mark lives (UK time, with summer time).
create function private.local_today(who uuid)
returns date
language sql
stable
set search_path = ''
as $$
  select (now() at time zone p.time_zone)::date from app.person p where p.id = who;
$$;
revoke all on function private.local_today(uuid) from public;

-- The next place in the cycle: position 1–6, then the next round; after round 4, round 1 again, one lap on.
create function private.advance(who uuid, from_day date)
returns void
language sql
volatile
set search_path = ''
as $$
  update app.progress set
    lap = case when position = 6 and round = 4 then lap + 1 else lap end,
    round = case when position = 6 then case when round = 4 then 1 else round + 1 end else round end,
    position = case when position = 6 then 1 else position + 1 end,
    available_from = from_day + 1,
    updated_at = now()
  where person_id = who;
$$;
revoke all on function private.advance(uuid, date) from public;

-- Gets Mark's place ready for today: starts the plan the first time, and ticks off rest days whose day has
-- passed (each one moves him on to the next session, available the day after that rest day).
create function private.settle(who uuid)
returns app.progress
language plpgsql
volatile
set search_path = ''
as $$
declare
  today date := private.local_today(who);
  p app.progress;
  guard integer := 0;
begin
  insert into app.progress (person_id, available_from) values (who, today) on conflict (person_id) do nothing;
  loop
    select * into p from app.progress where person_id = who;
    exit when guard > 10;
    exit when (select kind from app.session_template where position = p.position) <> 'rest';
    exit when p.available_from >= today;
    insert into app.session_log (person_id, round, position, lap, local_date, finished_at, outcome)
    values (who, p.round, p.position, p.lap, p.available_from, now(), 'rested');
    perform private.advance(who, p.available_from);
    guard := guard + 1;
  end loop;
  return p;
end
$$;
revoke all on function private.settle(uuid) from public;

-- Everything the Today screen shows, as one answer.
--   state: 'ready'   – a session to do today
--          'rest'    – a rest day
--          'done'    – he's finished (or skipped) today's session; the next one appears tomorrow
--          'moved'   – he chose "Do it tomorrow"
create function private.today_for(who uuid)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  today date := private.local_today(who);
  p app.progress := private.settle(who);
  t app.session_template;
  open_log app.session_log;
  last_log app.session_log;
  nxt app.session_template;
  state text;
  items jsonb := '[]'::jsonb;
begin
  select * into t from app.session_template where position = p.position;
  select * into nxt from app.session_template where position = case when p.position = 6 then 1 else p.position + 1 end;
  select * into open_log from app.session_log where person_id = who and finished_at is null;
  select * into last_log from app.session_log
  where person_id = who and finished_at is not null and outcome in ('done', 'skipped') and local_date = today
  order by finished_at desc limit 1;

  if p.available_from > today then
    state := case when last_log.id is not null then 'done' else 'moved' end;
  elsif t.kind = 'rest' then
    state := 'rest';
  else
    state := 'ready';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'sort', i.sort, 'name', i.name, 'sets', i.sets, 'reps', i.reps, 'duration', i.duration, 'note', i.note,
      'weighted', i.weighted,
      'done', coalesce(l.done, false),
      'weightKg', l.weight_kg,
      'lastWeightKg', case when i.weighted then (
        select il.weight_kg from app.item_log il join app.session_log sl on sl.id = il.session_log_id
        where sl.person_id = who and il.name = i.name and il.weight_kg is not null
          and (open_log.id is null or sl.id <> open_log.id)
        order by il.updated_at desc limit 1) end
    ) order by i.sort), '[]'::jsonb)
  into items
  from app.item_template i
  left join app.item_log l on l.session_log_id = open_log.id and l.sort = i.sort
  where i.session_position = p.position and i.round = p.round;

  return jsonb_build_object(
    'state', state,
    'date', today,
    'round', p.round,
    'position', p.position,
    'lap', p.lap,
    'session', jsonb_build_object('name', t.name, 'title', t.title, 'kind', t.kind, 'minutes', t.minutes,
      'effort', t.effort, 'warmup', t.warmup),
    'items', items,
    'next', jsonb_build_object('name', nxt.name, 'title', nxt.title, 'kind', nxt.kind),
    'last', case when last_log.id is null then null else jsonb_build_object(
      'name', (select name from app.session_template where position = last_log.position),
      'outcome', last_log.outcome, 'feel', last_log.feel) end
  );
end
$$;
revoke all on function private.today_for(uuid) from public;

-- The open attempt at today's session, started if need be. Refuses unless there's a session to do today.
create function private.open_attempt(who uuid)
returns uuid
language plpgsql
volatile
set search_path = ''
as $$
declare
  p app.progress := private.settle(who);
  today date := private.local_today(who);
  log_id uuid;
begin
  if p.available_from > today or (select kind from app.session_template where position = p.position) = 'rest' then
    raise exception 'nothing to do today' using errcode = '55000';
  end if;
  select id into log_id from app.session_log where person_id = who and finished_at is null;
  if log_id is null then
    insert into app.session_log (person_id, round, position, lap, local_date)
    values (who, p.round, p.position, p.lap, today)
    returning id into log_id;
  end if;
  return log_id;
end
$$;
revoke all on function private.open_attempt(uuid) from public;

-- ---------- the api ----------

create function api.today(token text)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select private.today_for(private.person_for(token));
$$;

-- Ticks (or unticks) one exercise of today's session.
create function api.tick(token text, item_sort smallint, is_done boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
  log_id uuid := private.open_attempt(who);
  p app.progress := private.settle(who);
  item_name text;
begin
  select name into item_name from app.item_template
  where session_position = p.position and round = p.round and sort = item_sort;
  if item_name is null or is_done is null then
    raise exception 'no such exercise' using errcode = '22023';
  end if;
  insert into app.item_log (session_log_id, sort, name, done) values (log_id, item_sort, item_name, is_done)
  on conflict (session_log_id, sort) do update set done = excluded.done, updated_at = now();
  return private.today_for(who);
end
$$;

-- Records the weight used for one kettlebell exercise of today's session (null clears it).
create function api.set_weight(token text, item_sort smallint, kg numeric)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
  log_id uuid := private.open_attempt(who);
  p app.progress := private.settle(who);
  item app.item_template;
begin
  select * into item from app.item_template
  where session_position = p.position and round = p.round and sort = item_sort;
  if item.name is null or not item.weighted then
    raise exception 'no such exercise' using errcode = '22023';
  end if;
  if kg is not null and (kg <= 0 or kg > 300) then
    raise exception 'weight out of range' using errcode = '22023';
  end if;
  insert into app.item_log (session_log_id, sort, name, weight_kg)
  values (log_id, item_sort, item.name, round(kg, 2))
  on conflict (session_log_id, sort) do update set weight_kg = excluded.weight_kg, updated_at = now();
  return private.today_for(who);
end
$$;

-- Finished, and how it felt. Moves on; the next session appears tomorrow.
create function api.finish(token text, how text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
  log_id uuid;
begin
  if how is null or how not in ('easy', 'right', 'hard') then
    raise exception 'feel must be easy, right or hard' using errcode = '22023';
  end if;
  log_id := private.open_attempt(who);
  update app.session_log set finished_at = now(), outcome = 'done', feel = how where id = log_id;
  perform private.advance(who, private.local_today(who));
  return private.today_for(who);
end
$$;

-- Skip today's session: moves on to the next one, which appears tomorrow.
create function api.skip(token text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
  log_id uuid := private.open_attempt(who);
begin
  update app.session_log set finished_at = now(), outcome = 'skipped' where id = log_id;
  perform private.advance(who, private.local_today(who));
  return private.today_for(who);
end
$$;

-- "Do it tomorrow": the same session, from tomorrow. Anything ticked so far is kept.
create function api.move_to_tomorrow(token text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
  p app.progress := private.settle(who);
  today date := private.local_today(who);
begin
  if p.available_from > today or (select kind from app.session_template where position = p.position) = 'rest' then
    raise exception 'nothing to move' using errcode = '55000';
  end if;
  update app.progress set available_from = today + 1, updated_at = now() where person_id = who;
  return private.today_for(who);
end
$$;

-- Changed his mind: back to today. Only undoes "Do it tomorrow", never a finished or skipped session.
create function api.do_it_today(token text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
  p app.progress := private.settle(who);
  today date := private.local_today(who);
begin
  if p.available_from = today + 1 and not exists (
    select 1 from app.session_log
    where person_id = who and local_date = today and outcome in ('done', 'skipped')
  ) then
    update app.progress set available_from = today, updated_at = now() where person_id = who;
  end if;
  return private.today_for(who);
end
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'api.today(text)', 'api.tick(text, smallint, boolean)', 'api.set_weight(text, smallint, numeric)',
    'api.finish(text, text)', 'api.skip(text)', 'api.move_to_tomorrow(text)', 'api.do_it_today(text)'
  ] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to oym_worker', f);
  end loop;
end
$$;

insert into private.migrations (name) values ('004_today');
