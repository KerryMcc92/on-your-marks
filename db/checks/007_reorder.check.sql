-- On Your Marks – read-only checks for migration 007 (build 008). Run after the migration; every line must say ok.
select 'oym_worker can run at least thirty-three api functions (at 007)' as check_name,
  case when (
    select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'api' and has_function_privilege('oym_worker', p.oid, 'execute')
  ) >= 33 then 'ok' else 'PROBLEM' end as result
union all
select 'every api function is security definer with an empty search path',
  case when not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'api' and not (p.prosecdef and 'search_path=""' = any (coalesce(p.proconfig, '{}')))
  ) then 'ok' else 'PROBLEM' end
union all
select 'migration 007 is recorded',
  case when exists (select 1 from private.migrations where name = '007_reorder') then 'ok' else 'PROBLEM' end;
