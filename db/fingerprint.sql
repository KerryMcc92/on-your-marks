-- On Your Marks – the schema fingerprint. One row per thing that makes up the database's shape in the app, api and
-- private schemas: tables, columns, constraints, indexes, functions (with an md5 of their code), triggers,
-- policies and who may use what. Owners are written as "owner" so the same shape matches on any database.
-- NOT NULL constraints are left out of the constraint list (Postgres 18 lists them there too); columns carry them.
-- tests/db.test.mjs works it out from the migration files and compares it with db/checks/staging-fingerprint.json,
-- which is saved from staging after each migration is run there.
with ns as (
  select oid, nspname from pg_namespace where nspname in ('app', 'api', 'private')
),
acl(kind, name, owner, acl) as (
  select 'schema', nspname, (select nspowner from pg_namespace where oid = ns.oid), (select nspacl from pg_namespace where oid = ns.oid) from ns
  union all
  select 'table', ns.nspname || '.' || c.relname, c.relowner, c.relacl
  from pg_class c join ns on ns.oid = c.relnamespace where c.relkind in ('r', 'p', 'v')
  union all
  select 'function', ns.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', p.proowner, p.proacl
  from pg_proc p join ns on ns.oid = p.pronamespace
),
grants as (
  select 'grant' as kind,
    acl.kind || ' ' || acl.name || ' to ' ||
      case when a.grantee = 0 then 'public' when a.grantee = acl.owner then 'owner' else pg_get_userbyid(a.grantee) end
      as name,
    string_agg(a.privilege_type, ',' order by a.privilege_type) as detail
  from acl, aclexplode(acl.acl) a
  group by 1, 2
),
rows(kind, name, detail) as (
  select 'table', ns.nspname || '.' || c.relname,
    'kind=' || c.relkind::text || ' rls=' || c.relrowsecurity || ' force=' || c.relforcerowsecurity
  from pg_class c join ns on ns.oid = c.relnamespace where c.relkind in ('r', 'p', 'v')
  union all
  select 'column', ns.nspname || '.' || c.relname || '.' || a.attname,
    format_type(a.atttypid, a.atttypmod) || ' notnull=' || a.attnotnull ||
      coalesce(' default=' || pg_get_expr(d.adbin, d.adrelid), '') ||
      case when a.attidentity <> '' then ' identity=' || a.attidentity::text else '' end
  from pg_attribute a join pg_class c on c.oid = a.attrelid join ns on ns.oid = c.relnamespace
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where c.relkind in ('r', 'p', 'v') and a.attnum > 0 and not a.attisdropped
  union all
  select 'constraint', ns.nspname || '.' || c.relname || '.' || k.conname, pg_get_constraintdef(k.oid)
  from pg_constraint k join pg_class c on c.oid = k.conrelid join ns on ns.oid = c.relnamespace
  where k.contype <> 'n'
  union all
  select 'index', ns.nspname || '.' || i.relname, pg_get_indexdef(i.oid)
  from pg_index x join pg_class i on i.oid = x.indexrelid join ns on ns.oid = i.relnamespace
  union all
  select 'function', ns.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
    'returns ' || pg_get_function_result(p.oid) || ' definer=' || p.prosecdef || ' volatile=' || p.provolatile::text ||
      ' config=' || coalesce(array_to_string(p.proconfig, ';'), '') || ' code=' || md5(p.prosrc)
  from pg_proc p join ns on ns.oid = p.pronamespace
  union all
  select 'trigger', ns.nspname || '.' || c.relname || '.' || t.tgname, pg_get_triggerdef(t.oid)
  from pg_trigger t join pg_class c on c.oid = t.tgrelid join ns on ns.oid = c.relnamespace where not t.tgisinternal
  union all
  select 'policy', ns.nspname || '.' || c.relname || '.' || p.polname,
    p.polcmd::text || ' permissive=' || p.polpermissive || ' using=' || coalesce(pg_get_expr(p.polqual, p.polrelid), '') ||
      ' check=' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
  from pg_policy p join pg_class c on c.oid = p.polrelid join ns on ns.oid = c.relnamespace
  union all
  select kind, name, detail from grants
)
select kind, name, detail from rows order by kind, name;
