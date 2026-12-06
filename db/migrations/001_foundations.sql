-- On Your Marks – migration 001: foundations (build 002)
--
-- Run as the database owner (neondb_owner on Neon), on STAGING first. Never on production without Kerry asking.
-- Then run db/checks/001_foundations.check.sql: every line must say ok.
--
-- What it sets up:
--   schemas  app      the data (tables). Row level security on every table and no policies, so nobody but the owner
--                     – and the owner's security definer functions – can touch a row.
--            api      the only door: security definer functions the Worker may call, each checking what it needs.
--            private  things nothing outside the database should ever see (migration record; later sessions,
--                     passkeys, push keys, error log). All access revoked.
--   role     oym_worker  the Worker's login. It can connect and run the api functions it is granted – nothing else:
--                        no tables, no creating anything. Created with SQL (not in Neon's dashboard), so it is NOT
--                        an administrator: Neon's dashboard-made roles all get neon_superuser (which can bypass row
--                        level security). Its first password is random and unknown to anyone; Kerry resets it in
--                        Neon's dashboard and puts the connection string straight into Cloudflare's secrets.

-- Functions are not callable by everyone unless granted (Postgres's default is the opposite).
alter default privileges revoke execute on functions from public;

create schema app;
create schema api;
create schema private;
revoke all on schema app, api, private from public;

-- The record of migrations run, in order.
create table private.migrations (
  name text primary key check (name ~ '^[0-9]{3}_[a-z0-9_]+$'),
  applied_at timestamptz not null default now()
);
alter table private.migrations enable row level security;
revoke all on private.migrations from public;

-- The Worker's login. A random first password nobody sees; Kerry resets it in Neon's dashboard.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'oym_worker') then
    execute format(
      'create role oym_worker login nosuperuser nocreatedb nocreaterole noinherit nobypassrls connection limit 20 password %L',
      'Oym!' || md5(random()::text || clock_timestamp()::text) || upper(md5(random()::text))
    );
  end if;
  execute format('grant connect on database %I to oym_worker', current_database());
end
$$;
grant usage on schema api to oym_worker;

-- api.ping(): the Worker's health check reaches the database through this. Says nothing about Mark.
create function api.ping()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('ok', true, 'migrations', (select count(*) from private.migrations));
$$;
revoke all on function api.ping() from public;
grant execute on function api.ping() to oym_worker;

insert into private.migrations (name) values ('001_foundations');
