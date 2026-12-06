-- Read-only checks for migration 009. Run on staging after the migration.
select 'oym_worker can run both limited auth functions' as check_name,
  case when has_function_privilege('oym_worker', 'api.setup_start_limited(text,text)', 'execute')
    and has_function_privilege('oym_worker', 'api.signin_start_limited(text)', 'execute') then 'ok' else 'PROBLEM' end as result
union all
select 'public cannot run either limited auth function',
  case when not has_function_privilege('public', 'api.setup_start_limited(text,text)', 'execute')
    and not has_function_privilege('public', 'api.signin_start_limited(text)', 'execute') then 'ok' else 'PROBLEM' end
union all
select 'oym_worker can run exactly thirty-five api functions at 009',
  case when (
    select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'api' and has_function_privilege('oym_worker', p.oid, 'execute')
  ) = 35 then 'ok' else 'PROBLEM' end
union all
select 'migration 009 is recorded',
  case when exists (select 1 from private.migrations where name = '009_auth_limits') then 'ok' else 'PROBLEM' end;
