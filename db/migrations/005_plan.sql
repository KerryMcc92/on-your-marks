-- On Your Marks – migration 005: Mark's own plan, which he can change (build 005)
--
-- Run as the database owner, on STAGING first, after 004. Then run db/checks/005_plan.check.sql.
--
-- Kerry ("Build it", 6 Dec 2026, on the approach set out before building):
--   - Mark edits his own copy of the plan (app.plan_item), made from the starting plan the first time it's needed.
--     The starting plan (app.item_template) is never changed, so "Restore" always works – one session or the lot.
--   - "This round" changes one session's one round. "Every round" changes that exercise wherever it appears in
--     that session's four rounds (matched by its name) – only what was changed, so round 4 stays lighter; adding
--     to every round puts it in all four.
--   - He can edit, add, remove (kept, marked removed, so his history still knows it) and move exercises up or down.
--   - Left for later: "swap for similar", and adding or reordering whole sessions (the six-session cycle stays).
--
-- Today now reads Mark's plan instead of the starting plan, and ticks point at a plan exercise by its id, so moving
-- or removing an exercise mid-session can't shift ticks onto the wrong one.

create table app.plan_item (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references app.person (id) on delete cascade,
  session_position smallint not null references app.session_template (position),
  round smallint not null check (round between 1 and 4),
  sort smallint not null check (sort between 1 and 999),
  name text not null check (length(name) between 1 and 60),
  sets smallint check (sets between 1 and 20),
  reps text check (length(reps) between 1 and 30),
  duration text check (length(duration) between 1 and 40),
  note text check (length(note) between 1 and 120),
  weighted boolean not null default false,
  template_sort smallint, -- the starting-plan exercise this came from; null: one Mark added
  removed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (reps is null or sets is not null),
  foreign key (session_position, round, template_sort) references app.item_template (session_position, round, sort)
);
create index plan_item_live on app.plan_item (person_id, session_position, round, sort) where removed_at is null;
alter table app.plan_item enable row level security;
revoke all on app.plan_item from public;

-- ---------- helpers (private) ----------

-- Copies the starting plan for one session (or all six) into Mark's plan.
create function private.copy_starting_plan(who uuid, only_position smallint default null)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into app.plan_item (person_id, session_position, round, sort, name, sets, reps, duration, note, weighted,
    template_sort)
  select who, t.session_position, t.round, t.sort, t.name, t.sets, t.reps, t.duration, t.note, t.weighted, t.sort
  from app.item_template t
  where only_position is null or t.session_position = only_position;
$$;
revoke all on function private.copy_starting_plan(uuid, smallint) from public;

-- Mark's plan, made from the starting plan the first time it's needed.
create function private.ensure_plan(who uuid)
returns void
language plpgsql
volatile
set search_path = ''
as $$
begin
  if not exists (select 1 from app.plan_item where person_id = who) then
    perform private.copy_starting_plan(who);
  end if;
end
$$;
revoke all on function private.ensure_plan(uuid) from public;

-- Mark's plan for everyone signed up so far, and point existing ticks at plan exercises (staging has some).
do $$
declare
  who uuid;
begin
  for who in select id from app.person loop
    perform private.ensure_plan(who);
  end loop;
end
$$;

alter table app.item_log add column item_id uuid references app.plan_item (id);
update app.item_log l set item_id = pi.id
from app.session_log sl, app.plan_item pi
where sl.id = l.session_log_id and pi.person_id = sl.person_id and pi.session_position = sl.position
  and pi.round = sl.round and pi.template_sort = l.sort;
delete from app.item_log where item_id is null; -- none expected: every tick so far was on a starting-plan exercise
alter table app.item_log alter column item_id set not null;
alter table app.item_log drop constraint item_log_pkey;
alter table app.item_log add primary key (session_log_id, item_id);
alter table app.item_log drop column sort;

-- How one exercise compares with the starting plan: 'starting', 'edited' or 'added'.
create function private.item_status(pi app.plan_item)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when pi.template_sort is null then 'added'
    when exists (
      select 1 from app.item_template t
      where t.session_position = pi.session_position and t.round = pi.round and t.sort = pi.template_sort
        and (t.name, t.sets, t.reps, t.duration, t.note, t.weighted)
          is not distinct from (pi.name, pi.sets, pi.reps, pi.duration, pi.note, pi.weighted)
    ) then 'starting'
    else 'edited'
  end;
$$;
revoke all on function private.item_status(app.plan_item) from public;

-- Whether Mark has changed a session in any round: anything added, edited, removed or moved.
create function private.session_changed(who uuid, pos smallint)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from app.plan_item pi
    where pi.person_id = who and pi.session_position = pos and pi.removed_at is null
      and (private.item_status(pi) <> 'starting' or pi.sort <> pi.template_sort)
  ) or exists (
    select 1 from app.item_template t
    where t.session_position = pos and not exists (
      select 1 from app.plan_item pi
      where pi.person_id = who and pi.removed_at is null and pi.session_position = t.session_position
        and pi.round = t.round and pi.template_sort = t.sort
    )
  );
$$;
revoke all on function private.session_changed(uuid, smallint) from public;

-- One session's one round of Mark's plan, for the Plan screen.
create function private.plan_session_for(who uuid, pos smallint, rnd smallint)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  t app.session_template;
begin
  perform private.ensure_plan(who);
  select * into t from app.session_template where position = pos;
  if t.position is null or rnd is null or rnd not between 1 and 4 then
    raise exception 'no such session' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'position', t.position, 'round', rnd, 'name', t.name, 'title', t.title, 'kind', t.kind,
    'changed', private.session_changed(who, pos),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', pi.id, 'name', pi.name, 'sets', pi.sets, 'reps', pi.reps, 'duration', pi.duration, 'note', pi.note,
        'weighted', pi.weighted, 'status', private.item_status(pi)
      ) order by pi.sort)
      from app.plan_item pi
      where pi.person_id = who and pi.session_position = pos and pi.round = rnd and pi.removed_at is null
    ), '[]'::jsonb)
  );
end
$$;
revoke all on function private.plan_session_for(uuid, smallint, smallint) from public;

-- The whole cycle, for the Plan screen's list.
create function private.plan_for(who uuid)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  p app.progress := private.settle(who);
begin
  perform private.ensure_plan(who);
  return jsonb_build_object(
    'round', p.round, 'position', p.position, 'lap', p.lap,
    'sessions', (
      select jsonb_agg(jsonb_build_object(
        'position', t.position, 'name', t.name, 'title', t.title, 'kind', t.kind, 'minutes', t.minutes,
        'changed', private.session_changed(who, t.position)
      ) order by t.position)
      from app.session_template t
    )
  );
end
$$;
revoke all on function private.plan_for(uuid) from public;

-- A live exercise of Mark's plan, or a refusal.
create function private.my_item(who uuid, item uuid)
returns app.plan_item
language plpgsql
stable
set search_path = ''
as $$
declare
  found app.plan_item;
begin
  select * into found from app.plan_item where id = item and person_id = who and removed_at is null;
  if found.id is null then
    raise exception 'no such exercise' using errcode = '22023';
  end if;
  return found;
end
$$;
revoke all on function private.my_item(uuid, uuid) from public;

-- ---------- Today, now from Mark's plan ----------

create or replace function private.today_for(who uuid)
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
  perform private.ensure_plan(who);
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
      'id', i.id, 'name', i.name, 'sets', i.sets, 'reps', i.reps, 'duration', i.duration, 'note', i.note,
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
  from app.plan_item i
  left join app.item_log l on l.session_log_id = open_log.id and l.item_id = i.id
  where i.person_id = who and i.session_position = p.position and i.round = p.round and i.removed_at is null;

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

-- An exercise of today's session, or a refusal.
create function private.todays_item(who uuid, item uuid)
returns app.plan_item
language plpgsql
volatile
set search_path = ''
as $$
declare
  p app.progress := private.settle(who);
  found app.plan_item := private.my_item(who, item);
begin
  if found.session_position <> p.position or found.round <> p.round then
    raise exception 'not in today''s session' using errcode = '22023';
  end if;
  return found;
end
$$;
revoke all on function private.todays_item(uuid, uuid) from public;

drop function api.tick(text, smallint, boolean);
drop function api.set_weight(text, smallint, numeric);

create function api.tick(token text, item uuid, is_done boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
  log_id uuid := private.open_attempt(who);
  found app.plan_item := private.todays_item(who, item);
begin
  if is_done is null then
    raise exception 'done must be yes or no' using errcode = '22023';
  end if;
  insert into app.item_log (session_log_id, item_id, name, done) values (log_id, found.id, found.name, is_done)
  on conflict (session_log_id, item_id) do update set done = excluded.done, updated_at = now();
  return private.today_for(who);
end
$$;

create function api.set_weight(token text, item uuid, kg numeric)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
  log_id uuid := private.open_attempt(who);
  found app.plan_item := private.todays_item(who, item);
begin
  if not found.weighted then
    raise exception 'no weight for this exercise' using errcode = '22023';
  end if;
  if kg is not null and (kg <= 0 or kg > 300) then
    raise exception 'weight out of range' using errcode = '22023';
  end if;
  insert into app.item_log (session_log_id, item_id, name, weight_kg) values (log_id, found.id, found.name, round(kg, 2))
  on conflict (session_log_id, item_id) do update set weight_kg = excluded.weight_kg, updated_at = now();
  return private.today_for(who);
end
$$;

-- ---------- the Plan screen ----------

create function api.plan(token text)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select private.plan_for(private.person_for(token));
$$;

create function api.plan_session(token text, pos smallint, rnd smallint)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select private.plan_session_for(private.person_for(token), pos, rnd);
$$;

-- Saves an exercise: a change to one (item given) or a new one (item null), for this round or every round.
-- fields: name, sets, reps, duration, note, weighted. Empty text means "none".
create function api.plan_save(token text, item uuid, pos smallint, rnd smallint, fields jsonb, scope text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
  old app.plan_item;
  v_name text := nullif(btrim(fields ->> 'name'), '');
  v_sets smallint;
  v_reps text := nullif(btrim(fields ->> 'reps'), '');
  v_duration text := nullif(btrim(fields ->> 'duration'), '');
  v_note text := nullif(btrim(fields ->> 'note'), '');
  v_weighted boolean := coalesce((fields ->> 'weighted')::boolean, false);
  r smallint;
begin
  perform private.ensure_plan(who);
  if scope is null or scope not in ('round', 'all') then
    raise exception 'scope must be round or all' using errcode = '22023';
  end if;
  if (select kind from app.session_template where position = pos) is null then
    raise exception 'no such session' using errcode = '22023';
  end if;
  if (select kind from app.session_template where position = pos) = 'rest' then
    raise exception 'rest days have no exercises' using errcode = '22023';
  end if;
  if rnd is null or rnd not between 1 and 4 then
    raise exception 'no such round' using errcode = '22023';
  end if;
  begin
    v_sets := nullif(btrim(fields ->> 'sets'), '')::smallint;
  exception when others then
    raise exception 'sets must be a number' using errcode = '22023';
  end;
  if v_name is null then
    raise exception 'an exercise needs a name' using errcode = '22023';
  end if;
  if v_reps is not null and v_sets is null then
    v_sets := 1;
  end if;

  begin
    if item is null then
      for r in select g from generate_series(1, 4) g where scope = 'all' or g = rnd loop
        if (select count(*) from app.plan_item
            where person_id = who and session_position = pos and round = r and removed_at is null) >= 20 then
          raise exception 'twenty exercises is the most' using errcode = '22023';
        end if;
        insert into app.plan_item (person_id, session_position, round, sort, name, sets, reps, duration, note, weighted)
        values (who, pos, r, coalesce((select max(sort) from app.plan_item
            where person_id = who and session_position = pos and round = r), 0) + 1,
          v_name, v_sets, v_reps, v_duration, v_note, v_weighted);
      end loop;
    else
      old := private.my_item(who, item);
      if old.session_position <> pos or old.round <> rnd then
        raise exception 'not in this session' using errcode = '22023';
      end if;
      update app.plan_item set name = v_name, sets = v_sets, reps = v_reps, duration = v_duration, note = v_note,
        weighted = v_weighted, updated_at = now()
      where id = old.id;
      -- Every round: the same exercise in the session's other rounds gets only what Mark changed, so a change to,
      -- say, the note doesn't undo round 4's lighter sets.
      if scope = 'all' then
        update app.plan_item set
          name = case when v_name is distinct from old.name then v_name else name end,
          sets = case when v_sets is distinct from old.sets then v_sets else sets end,
          reps = case when v_reps is distinct from old.reps then v_reps else reps end,
          duration = case when v_duration is distinct from old.duration then v_duration else duration end,
          note = case when v_note is distinct from old.note then v_note else note end,
          weighted = case when v_weighted is distinct from old.weighted then v_weighted else weighted end,
          updated_at = now()
        where person_id = who and removed_at is null and session_position = pos and id <> old.id
          and lower(name) = lower(old.name);
      end if;
    end if;
  exception when check_violation or string_data_right_truncation or numeric_value_out_of_range then
    raise exception 'that won''t fit' using errcode = '22023';
  end;
  return private.plan_session_for(who, pos, rnd);
end
$$;

-- Removes an exercise from this round, or wherever it appears in the session (every round).
create function api.plan_remove(token text, item uuid, scope text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
  old app.plan_item := private.my_item(who, item);
begin
  if scope is null or scope not in ('round', 'all') then
    raise exception 'scope must be round or all' using errcode = '22023';
  end if;
  update app.plan_item set removed_at = now(), updated_at = now()
  where person_id = who and removed_at is null and session_position = old.session_position
    and (id = old.id or (scope = 'all' and lower(name) = lower(old.name)));
  return private.plan_session_for(who, old.session_position, old.round);
end
$$;

-- Moves an exercise one place up (-1) or down (1) in its round.
create function api.plan_move(token text, item uuid, step smallint)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
  it app.plan_item := private.my_item(who, item);
  other app.plan_item;
begin
  if step is null or step not in (-1, 1) then
    raise exception 'step must be -1 or 1' using errcode = '22023';
  end if;
  select * into other from app.plan_item
  where person_id = who and removed_at is null and session_position = it.session_position and round = it.round
    and case when step < 0 then sort < it.sort else sort > it.sort end
  order by case when step < 0 then -sort else sort end
  limit 1;
  if other.id is not null then
    update app.plan_item set sort = other.sort, updated_at = now() where id = it.id;
    update app.plan_item set sort = it.sort, updated_at = now() where id = other.id;
  end if;
  return private.plan_session_for(who, it.session_position, it.round);
end
$$;

-- Back to the starting plan: one session (pos given, showing round rnd) or the whole plan (pos null).
-- Mark's exercises are marked removed, not deleted, so his history still knows them. Restoring today's session
-- mid-workout starts its ticks afresh (the exercises are new copies).
create function api.plan_restore(token text, pos smallint, rnd smallint)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
begin
  perform private.ensure_plan(who);
  if pos is not null and not exists (select 1 from app.session_template where position = pos) then
    raise exception 'no such session' using errcode = '22023';
  end if;
  update app.plan_item set removed_at = now(), updated_at = now()
  where person_id = who and removed_at is null and (pos is null or session_position = pos);
  perform private.copy_starting_plan(who, pos);
  if pos is null then
    return private.plan_for(who);
  end if;
  return private.plan_session_for(who, pos, coalesce(rnd, 1::smallint));
end
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'api.tick(text, uuid, boolean)', 'api.set_weight(text, uuid, numeric)', 'api.plan(text)',
    'api.plan_session(text, smallint, smallint)', 'api.plan_save(text, uuid, smallint, smallint, jsonb, text)',
    'api.plan_remove(text, uuid, text)', 'api.plan_move(text, uuid, smallint)',
    'api.plan_restore(text, smallint, smallint)'
  ] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to oym_worker', f);
  end loop;
end
$$;

insert into private.migrations (name) values ('005_plan');
