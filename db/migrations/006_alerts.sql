-- On Your Marks – migration 006: alerts (build 007)
--
-- Run as the database owner, on STAGING first, after 005. Then run db/checks/006_alerts.check.sql.
--
-- Kerry's choices (6 Dec 2026, "A A A"):
--   1. The signing key for alerts (VAPID) is made by the Worker itself, once, and kept here in private – nobody
--      sees or types it. (Rejected: Kerry making it on her laptop and pasting it into Cloudflare's secrets.)
--   2. Starting times: morning heads-up 7:30, evening nudge 19:00 (only if nothing's ticked), rest-day message on.
--      Mark changes them on the Alerts tab, in quarter hours (the Worker checks every 15 minutes).
--   3. Every phone that turns alerts on gets them (Mark's, and Kerry's if she turns them on).
--
-- Alerts never say more than the session's name and what to do: nothing personal.

-- The key the Worker signs alerts with. One row. Private: only the Worker's alert functions read it.
create table private.push_key (
  id smallint primary key default 1 check (id = 1),
  public_key text not null check (public_key ~ '^[A-Za-z0-9_-]{87}$'),
  private_jwk jsonb not null check (private_jwk ? 'd' and private_jwk ->> 'crv' = 'P-256'),
  created_at timestamptz not null default now()
);
alter table private.push_key enable row level security;
revoke all on private.push_key from public;

-- Each phone that has turned alerts on. The address and keys are what the phone's push service gave it.
create table private.push_subscription (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references app.person (id) on delete cascade,
  endpoint text not null unique check (endpoint ~ '^https://' and length(endpoint) <= 1000),
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{22}$'),
  created_at timestamptz not null default now(),
  last_ok_at timestamptz,
  failures smallint not null default 0
);
alter table private.push_subscription enable row level security;
revoke all on private.push_subscription from public;

-- Mark's alert settings (made with the starting times the first time they're needed).
create table app.alert_settings (
  person_id uuid primary key references app.person (id) on delete cascade,
  morning_on boolean not null default true,
  morning time not null default '07:30' check (extract(minute from morning)::int % 15 = 0 and extract(second from morning) = 0),
  evening_on boolean not null default true,
  evening time not null default '19:00' check (extract(minute from evening)::int % 15 = 0 and extract(second from evening) = 0),
  rest_on boolean not null default true,
  updated_at timestamptz not null default now()
);
alter table app.alert_settings enable row level security;
revoke all on app.alert_settings from public;

-- What's been sent, so nothing is sent twice in a day. Test alerts are recorded for the limit (5 an hour).
create table private.alert_sent (
  person_id uuid not null references app.person (id) on delete cascade,
  local_date date not null,
  kind text not null check (kind in ('morning', 'evening', 'rest')),
  sent_at timestamptz not null default now(),
  primary key (person_id, local_date, kind)
);
alter table private.alert_sent enable row level security;
revoke all on private.alert_sent from public;

create table private.alert_test (
  person_id uuid not null references app.person (id) on delete cascade,
  at timestamptz not null default now()
);
create index alert_test_at on private.alert_test (person_id, at);
alter table private.alert_test enable row level security;
revoke all on private.alert_test from public;

-- ---------- helpers ----------

create function private.settings_for(who uuid)
returns app.alert_settings
language plpgsql
volatile
set search_path = ''
as $$
declare
  s app.alert_settings;
begin
  insert into app.alert_settings (person_id) values (who) on conflict (person_id) do nothing;
  select * into s from app.alert_settings where person_id = who;
  return s;
end
$$;
revoke all on function private.settings_for(uuid) from public;

create function private.alert_settings_json(who uuid)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  s app.alert_settings := private.settings_for(who);
begin
  return jsonb_build_object(
    'morningOn', s.morning_on, 'morning', to_char(s.morning, 'HH24:MI'),
    'eveningOn', s.evening_on, 'evening', to_char(s.evening, 'HH24:MI'),
    'restOn', s.rest_on,
    'phones', (select count(*) from private.push_subscription where person_id = who)
  );
end
$$;
revoke all on function private.alert_settings_json(uuid) from public;

-- Where each of a person's phones gets alerts, for sending.
create function private.phones_for(who uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'endpoint', endpoint, 'p256dh', p256dh, 'auth', auth)), '[]'::jsonb)
  from private.push_subscription where person_id = who;
$$;
revoke all on function private.phones_for(uuid) from public;

-- ---------- the api: the Alerts screen ----------

create function api.alert_settings(token text)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select private.alert_settings_json(private.person_for(token));
$$;

-- Saves the settings. Times as 'HH:MM', in quarter hours.
create function api.alert_settings_save(token text, settings jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
  s app.alert_settings := private.settings_for(who);
begin
  begin
    update app.alert_settings set
      morning_on = coalesce((settings ->> 'morningOn')::boolean, s.morning_on),
      morning = coalesce((settings ->> 'morning')::time, s.morning),
      evening_on = coalesce((settings ->> 'eveningOn')::boolean, s.evening_on),
      evening = coalesce((settings ->> 'evening')::time, s.evening),
      rest_on = coalesce((settings ->> 'restOn')::boolean, s.rest_on),
      updated_at = now()
    where person_id = who;
  exception when others then
    raise exception 'times must be quarter hours, like 07:30' using errcode = '22023';
  end;
  return private.alert_settings_json(who);
end
$$;

-- This phone wants alerts. The same phone again just updates its keys. Ten phones at most.
create function api.push_subscribe(token text, endpoint text, p256dh text, auth text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
begin
  if (select count(*) from private.push_subscription s where s.person_id = who and s.endpoint <> push_subscribe.endpoint) >= 10 then
    raise exception 'ten phones is the most' using errcode = '22023';
  end if;
  begin
    insert into private.push_subscription (person_id, endpoint, p256dh, auth)
    values (who, push_subscribe.endpoint, push_subscribe.p256dh, push_subscribe.auth)
    on conflict on constraint push_subscription_endpoint_key do update set person_id = excluded.person_id,
      p256dh = excluded.p256dh,
      auth = excluded.auth, failures = 0;
  exception when check_violation or not_null_violation then
    raise exception 'that isn''t a phone''s alert address' using errcode = '22023';
  end;
  return private.alert_settings_json(who);
end
$$;

create function api.push_unsubscribe(token text, endpoint text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
begin
  delete from private.push_subscription s where s.person_id = who and s.endpoint = push_unsubscribe.endpoint;
  return private.alert_settings_json(who);
end
$$;

-- A test alert to this person's phones: what to send, and where. Five an hour.
create function api.alert_test(token text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
begin
  delete from private.alert_test where at < now() - interval '1 day';
  if (select count(*) from private.alert_test where person_id = who and at > now() - interval '1 hour') >= 5 then
    raise exception 'five test alerts an hour' using errcode = '55000';
  end if;
  insert into private.alert_test (person_id) values (who);
  return jsonb_build_object(
    'title', 'On Your Marks',
    'body', 'Alerts are working. See you at the start line.',
    'tag', 'test',
    'phones', private.phones_for(who)
  );
end
$$;

-- ---------- the api: the Worker's schedule and its keys ----------

-- The public half of the signing key, or null if it hasn't been made yet.
create function api.push_public_key()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select public_key from private.push_key where id = 1;
$$;

-- Keeps the key the Worker made – only if there isn't one already (the first one made wins). Returns the public
-- half of the key that's kept.
create function api.push_key_save(public_key text, private_jwk jsonb)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  insert into private.push_key (id, public_key, private_jwk)
  values (1, push_key_save.public_key, push_key_save.private_jwk)
  on conflict (id) do nothing;
  return (select k.public_key from private.push_key k where k.id = 1);
end
$$;

-- The key to sign with (for sending). Only the Worker's login can call this.
create function api.push_signing_key()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('publicKey', public_key, 'privateJwk', private_jwk) from private.push_key where id = 1;
$$;

-- The alerts due now (or at `at`, for the checks), each claimed so it's never sent twice. Each comes with the
-- phones to send it to. Morning and rest-day messages go from their time until two hours after (so a missed run
-- catches up, but a late one never wakes anyone at lunchtime with a morning message); the evening nudge from its
-- time until midnight, and only if nothing's ticked yet. (A morning time after 22:00 would never send: the two
-- hours would run past midnight. The Alerts screen offers mornings up to 11:45.)
create function api.alerts_due(at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid;
  s app.alert_settings;
  local_now timestamp;
  today date;
  t jsonb;
  kind text;
  title text;
  body text;
  out jsonb := '[]'::jsonb;
  ticked boolean;
begin
  for who in select distinct person_id from private.push_subscription loop
    s := private.settings_for(who);
    local_now := alerts_due.at at time zone (select time_zone from app.person where id = who);
    today := local_now::date;
    t := private.today_for(who); -- also settles rest days and starts the plan, as opening the app would
    kind := null;

    if local_now::time >= s.morning and local_now::time < s.morning + interval '2 hours'
       and not exists (select 1 from private.alert_sent a where a.person_id = who and a.local_date = today
                       and a.kind in ('morning', 'rest')) then
      if t ->> 'state' = 'ready' and s.morning_on then
        kind := 'morning';
        title := 'On your marks…';
        body := format('%s – %s. %s exercises, about %s minutes.', t -> 'session' ->> 'name',
          t -> 'session' ->> 'title', jsonb_array_length(t -> 'items'), t -> 'session' ->> 'minutes');
      elsif t ->> 'state' = 'rest' and s.rest_on then
        kind := 'rest';
        title := 'Rest day';
        body := format('Nothing on today – recover well. %s tomorrow.', t -> 'next' ->> 'name');
      end if;
    end if;

    if kind is null and s.evening_on and t ->> 'state' = 'ready' and local_now::time >= s.evening
       and not exists (select 1 from private.alert_sent a where a.person_id = who and a.local_date = today
                       and a.kind = 'evening') then
      select exists (
        select 1 from app.item_log l join app.session_log sl on sl.id = l.session_log_id
        where sl.person_id = who and sl.finished_at is null and l.done
      ) into ticked;
      if not ticked then
        kind := 'evening';
        title := 'Still time today';
        body := format('%s is waiting. Tap to start, or move it to tomorrow.', t -> 'session' ->> 'name');
      end if;
    end if;

    if kind is not null then
      insert into private.alert_sent (person_id, local_date, kind) values (who, today, kind)
      on conflict do nothing;
      out := out || jsonb_build_array(jsonb_build_object(
        'kind', kind, 'title', title, 'body', body, 'phones', private.phones_for(who)));
    end if;
  end loop;
  return out;
end
$$;

-- How sending went, for each phone: [{id, ok, gone}]. A phone the push service says is gone is forgotten; one
-- that fails five times in a row is too.
create function api.push_results(results jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r jsonb;
begin
  for r in select value from jsonb_array_elements(coalesce(results, '[]'::jsonb)) loop
    if (r ->> 'gone')::boolean then
      delete from private.push_subscription where id = (r ->> 'id')::uuid;
    elsif (r ->> 'ok')::boolean then
      update private.push_subscription set last_ok_at = now(), failures = 0 where id = (r ->> 'id')::uuid;
    else
      update private.push_subscription set failures = failures + 1 where id = (r ->> 'id')::uuid;
      delete from private.push_subscription where id = (r ->> 'id')::uuid and failures >= 5;
    end if;
  end loop;
end
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'api.alert_settings(text)', 'api.alert_settings_save(text, jsonb)', 'api.push_subscribe(text, text, text, text)',
    'api.push_unsubscribe(text, text)', 'api.alert_test(text)', 'api.push_public_key()',
    'api.push_key_save(text, jsonb)', 'api.push_signing_key()', 'api.alerts_due(timestamptz)',
    'api.push_results(jsonb)'
  ] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to oym_worker', f);
  end loop;
end
$$;

insert into private.migrations (name) values ('006_alerts');
