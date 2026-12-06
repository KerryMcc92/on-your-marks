-- On Your Marks – read-only checks for migration 005 (build 005). Run after the migration; every line must say ok.
select 'Mark''s plan has row level security' as check_name,
  case when (select relrowsecurity from pg_class where oid = 'app.plan_item'::regclass) then 'ok' else 'PROBLEM' end as result
union all
select 'everyone signed up has a plan, copied from the starting plan',
  case when not exists (
    select 1 from app.person p where not exists (select 1 from app.plan_item pi where pi.person_id = p.id)
  ) then 'ok' else 'PROBLEM' end
union all
select 'the starting plan is still all there (69 exercises)',
  case when (select count(*) from app.item_template) = 69 then 'ok' else 'PROBLEM' end
union all
select 'every tick points at a plan exercise',
  case when not exists (select 1 from app.item_log where item_id is null) then 'ok' else 'PROBLEM' end
union all
select 'oym_worker could run the twenty-two api functions (at 005)',
  case when (
    select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'api' and has_function_privilege('oym_worker', p.oid, 'execute')
  ) >= 22 then 'ok' else 'PROBLEM' end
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
select 'migration 005 is recorded',
  case when exists (select 1 from private.migrations where name = '005_plan') then 'ok' else 'PROBLEM' end;
