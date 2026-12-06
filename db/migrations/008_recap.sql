-- On Your Marks – migration 008: what he did, on the finished Today screen (build 011)
--
-- Run as the database owner, on STAGING first, after 007. Then run db/checks/008_recap.check.sql.
--
-- Kerry: "A" (6 Dec 2026) – once a workout is finished, Today lists what he ticked, with the weight used for each,
-- and how many of the session's exercises that was. Only private.today_for changes: its 'last' part gains
-- minutes, total and items (the ticked exercises, in plan order, with sets, reps or time, and the weight logged).
-- Rejected for now: a week strip and streak (option B) – that comes with the history work.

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
      'outcome', last_log.outcome, 'feel', last_log.feel,
      -- build 011: what he did, for the finished screen
      'minutes', (select minutes from app.session_template where position = last_log.position),
      'total', (select count(*) from app.plan_item pi
        where pi.person_id = who and pi.session_position = last_log.position and pi.round = last_log.round
          and pi.removed_at is null),
      'items', coalesce((select jsonb_agg(jsonb_build_object(
          'name', il.name, 'sets', pi.sets, 'reps', pi.reps, 'duration', pi.duration, 'weightKg', il.weight_kg
        ) order by pi.sort)
        from app.item_log il join app.plan_item pi on pi.id = il.item_id
        where il.session_log_id = last_log.id and il.done and last_log.outcome = 'done'), '[]'::jsonb)) end
  );
end
$$;
revoke all on function private.today_for(uuid) from public;

insert into private.migrations (name) values ('008_recap');
