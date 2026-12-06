-- On Your Marks – read-only checks for migration 008 (build 011). Run after the migration; every line must say ok.
select 'oym_worker can still run at least thirty-three api functions (at 008)' as check_name,
  case when (
    select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'api' and has_function_privilege('oym_worker', p.oid, 'execute')
  ) >= 33 then 'ok' else 'PROBLEM' end as result
union all
select 'nobody but the owner can run private.today_for',
  case when not has_function_privilege('oym_worker', 'private.today_for(uuid)', 'execute')
    and not has_function_privilege('public', 'private.today_for(uuid)', 'execute') then 'ok' else 'PROBLEM' end
union all
select 'private.today_for reports what he did',
  case when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname = 'today_for' and p.prosrc like '%''total''%') then 'ok' else 'PROBLEM' end
union all
select 'migration 008 is recorded',
  case when exists (select 1 from private.migrations where name = '008_recap') then 'ok' else 'PROBLEM' end;
