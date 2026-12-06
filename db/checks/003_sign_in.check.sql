-- On Your Marks – read-only checks for migration 003 (build 003). Run after the migration; every line must say ok.
select 'the sign-in tables have row level security' as check_name,
  case when (select bool_and(relrowsecurity) from pg_class where oid in ('app.person'::regclass, 'private.setup_code'::regclass,
    'private.setup_attempt'::regclass, 'private.challenge'::regclass, 'private.passkey'::regclass, 'private.session'::regclass))
  then 'ok' else 'PROBLEM' end as result
union all
select 'oym_worker could run the nine sign-in api functions (at 003)',
  case when (
    select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'api' and has_function_privilege('oym_worker', p.oid, 'execute')
  ) >= 9 then 'ok' else 'PROBLEM' end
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
select 'no setup code or session token is kept in readable form',
  case when not exists (
    select 1 from information_schema.columns
    where table_schema = 'private' and table_name in ('setup_code', 'session', 'challenge', 'passkey')
      and column_name in ('code', 'token')
  ) and exists (select 1 from information_schema.columns where table_schema = 'private' and table_name = 'setup_code' and column_name = 'code_hash')
    and exists (select 1 from information_schema.columns where table_schema = 'private' and table_name = 'session' and column_name = 'token_hash')
  then 'ok' else 'PROBLEM' end
union all
select 'migration 003 is recorded',
  case when exists (select 1 from private.migrations where name = '003_sign_in') then 'ok' else 'PROBLEM' end;
