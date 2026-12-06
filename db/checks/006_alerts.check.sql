-- On Your Marks – read-only checks for migration 006 (build 007). Run after the migration; every line must say ok.
select 'the alert tables have row level security' as check_name,
  case when (select bool_and(relrowsecurity) from pg_class where oid in ('private.push_key'::regclass,
    'private.push_subscription'::regclass, 'app.alert_settings'::regclass, 'private.alert_sent'::regclass,
    'private.alert_test'::regclass)) then 'ok' else 'PROBLEM' end as result
union all
select 'oym_worker could run the thirty-two api functions (at 006)',
  case when (
    select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'api' and has_function_privilege('oym_worker', p.oid, 'execute')
  ) >= 32 then 'ok' else 'PROBLEM' end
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
select 'oym_worker can''t read the signing key or phones directly',
  case when not has_table_privilege('oym_worker', 'private.push_key', 'select')
    and not has_table_privilege('oym_worker', 'private.push_subscription', 'select') then 'ok' else 'PROBLEM' end
union all
select 'migration 006 is recorded',
  case when exists (select 1 from private.migrations where name = '006_alerts') then 'ok' else 'PROBLEM' end;
