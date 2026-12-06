-- On Your Marks – read-only checks for migration 002 (build 002). Run after the migration; every line must say ok.
select 'six sessions, in positions 1 to 6' as check_name,
  case when (select array_agg(position order by position) from app.session_template) = '{1,2,3,4,5,6}' then 'ok' else 'PROBLEM' end as result
union all
select 'every session but Rest has items in all four rounds',
  case when (
    select count(distinct (s.position, i.round)) from app.session_template s join app.item_template i on i.session_position = s.position
    where s.kind <> 'rest'
  ) = 20 then 'ok' else 'PROBLEM' end
union all
select 'Rest has no items',
  case when not exists (select 1 from app.item_template i join app.session_template s on s.position = i.session_position where s.kind = 'rest') then 'ok' else 'PROBLEM' end
union all
select 'the programme has 69 items',
  case when (select count(*) from app.item_template) = 69 then 'ok' else 'PROBLEM' end
union all
select 'Strength A, Round 1 starts with goblet squats, 3 × 10',
  case when exists (select 1 from app.item_template where session_position = 1 and round = 1 and sort = 1 and name = 'Goblet squat' and sets = 3 and reps = '10') then 'ok' else 'PROBLEM' end
union all
select 'no long dashes in anything Mark reads',
  case when not exists (
    select 1 from app.item_template where concat_ws(' ', name, reps, duration, note) like '%' || chr(8212) || '%'
    union all
    select 1 from app.session_template where concat_ws(' ', name, title, effort, warmup) like '%' || chr(8212) || '%'
  ) then 'ok' else 'PROBLEM' end
union all
select 'the new tables have row level security',
  case when (select bool_and(relrowsecurity) from pg_class where oid in ('app.session_template'::regclass, 'app.item_template'::regclass)) then 'ok' else 'PROBLEM' end
union all
select 'migration 002 is recorded',
  case when exists (select 1 from private.migrations where name = '002_programme') then 'ok' else 'PROBLEM' end;
