-- On Your Marks – read-only checks for migration 001 (build 002). Run after the migration; every line must say ok.
select 'the three schemas exist' as check_name,
  case when (select count(*) from pg_namespace where nspname in ('app', 'api', 'private')) = 3 then 'ok' else 'PROBLEM' end as result
union all
select 'the public has no way into app, api or private',
  case when not exists (
    select 1 from pg_namespace n, aclexplode(n.nspacl) a
    where n.nspname in ('app', 'api', 'private') and a.grantee = 0
  ) then 'ok' else 'PROBLEM' end
union all
select 'oym_worker exists, can log in, and is no administrator',
  case when exists (
    select 1 from pg_roles where rolname = 'oym_worker' and rolcanlogin and not rolsuper and not rolcreatedb
      and not rolcreaterole and not rolbypassrls and not rolreplication
  ) and not exists (
    select 1 from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname = 'oym_worker'
  ) then 'ok' else 'PROBLEM' end
union all
select 'oym_worker can use the api schema only',
  case when has_schema_privilege('oym_worker', 'api', 'usage')
    and not has_schema_privilege('oym_worker', 'app', 'usage')
    and not has_schema_privilege('oym_worker', 'private', 'usage')
    and not has_schema_privilege('oym_worker', 'api', 'create')
    and not has_schema_privilege('oym_worker', 'public', 'create')
  then 'ok' else 'PROBLEM' end
union all
select 'every table in app and private has row level security',
  case when not exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('app', 'private') and c.relkind in ('r', 'p') and not c.relrowsecurity
  ) then 'ok' else 'PROBLEM' end
union all
select 'every api function is security definer with an empty search path',
  case when not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'api' and not (p.prosecdef and 'search_path=""' = any (coalesce(p.proconfig, '{}')))
  ) then 'ok' else 'PROBLEM' end
union all
select 'nobody but the owner and oym_worker can run api functions',
  case when not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where n.nspname = 'api' and a.grantee <> p.proowner
      and a.grantee <> (select oid from pg_roles where rolname = 'oym_worker')
  ) then 'ok' else 'PROBLEM' end
union all
select 'migration 001 is recorded',
  case when exists (select 1 from private.migrations where name = '001_foundations') then 'ok' else 'PROBLEM' end
union all
select 'api.ping answers',
  case when (api.ping() ->> 'ok')::boolean then 'ok' else 'PROBLEM' end;
