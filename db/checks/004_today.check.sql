-- On Your Marks – read-only checks for migration 004 (build 004). Run after the migration; every line must say ok.
select 'the Today tables have row level security' as check_name,
  case when (select bool_and(relrowsecurity) from pg_class where oid in ('app.progress'::regclass,
    'app.session_log'::regclass, 'app.item_log'::regclass)) then 'ok' else 'PROBLEM' end as result
union all
select '19 kettlebell exercises have a weight box',
  case when (select count(*) from app.item_template where weighted) = 19 then 'ok' else 'PROBLEM' end
union all
select 'no bodyweight or bike exercise has a weight box',
  case when not exists (select 1 from app.item_template where weighted and session_position in (2, 3)) then 'ok' else 'PROBLEM' end
union all
select 'oym_worker could run the sixteen api functions (at 004)',
  case when (
    select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'api' and has_function_privilege('oym_worker', p.oid, 'execute')
  ) >= 16 then 'ok' else 'PROBLEM' end
union all
select 'oym_worker can run no private function',
  case when not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and has_function_privilege('oym_worker', p.oid, 'execute')
  ) then 'ok' else 'PROBLEM' end
union all
select 'every api function is security definer with an empty search path',
  case when not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'api' and not (p.prosecdef and 'search_path=""' = any (coalesce(p.proconfig, '{}')))
  ) then 'ok' else 'PROBLEM' end
union all
select 'migration 004 is recorded',
  case when exists (select 1 from private.migrations where name = '004_today') then 'ok' else 'PROBLEM' end;
