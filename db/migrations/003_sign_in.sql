-- On Your Marks – migration 003: signing in with a passkey (build 003)
--
-- Run as the database owner, on STAGING first, after 002. Then run db/checks/003_sign_in.check.sql.
--
-- How it works:
--   1. Kerry runs   select private.new_setup_code();   in Neon's SQL Editor. It shows a code once (e.g. K7QM-3XPD-T2),
--      good for one use within 24 hours. Only a hash of it is kept. (Kerry: "A" – the AI never sees a code.)
--   2. Mark types the code into the app; Face ID makes a passkey; the Worker checks it and the database keeps the
--      passkey's PUBLIC key – nothing secret – and starts a session.
--   3. After that, Face ID signs him in. A session lasts until it goes 90 days unused (Kerry: "A").
--   Lost passkey: a new setup code; old passkeys can be revoked with  select private.revoke_passkeys();
--
-- Every function the Worker calls is in api, runs as the owner (security definer, empty search path), and checks
-- what it needs. Codes, challenges, passkeys and sessions live in private, which nothing outside can reach.
-- Session tokens and setup codes are only ever stored as SHA-256 hashes.

create table app.person (
  id uuid primary key default gen_random_uuid(),
  display_name text not null check (length(display_name) between 1 and 40),
  time_zone text not null default 'Europe/London' check (length(time_zone) between 1 and 60),
  created_at timestamptz not null default now()
);
alter table app.person enable row level security;
revoke all on app.person from public;

create table private.setup_code (
  id uuid primary key default gen_random_uuid(),
  code_hash bytea not null unique,
  person_id uuid not null references app.person (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
alter table private.setup_code enable row level security;
revoke all on private.setup_code from public;

-- Wrong setup codes, for the limit (10 an hour).
create table private.setup_attempt (
  at timestamptz not null default now()
);
create index setup_attempt_at on private.setup_attempt (at);
alter table private.setup_attempt enable row level security;
revoke all on private.setup_attempt from public;

-- Challenges: one per sign-in or set-up attempt, used once, gone after 5 minutes.
create table private.challenge (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('register', 'sign-in')),
  challenge text not null check (challenge ~ '^[A-Za-z0-9_-]{43}$'),
  person_id uuid references app.person (id) on delete cascade,
  setup_code_id uuid references private.setup_code (id) on delete cascade,
  expires_at timestamptz not null default now() + interval '5 minutes',
  check ((kind = 'register') = (setup_code_id is not null and person_id is not null))
);
alter table private.challenge enable row level security;
revoke all on private.challenge from public;

create table private.passkey (
  credential_id text primary key check (credential_id ~ '^[A-Za-z0-9_-]+$' and length(credential_id) between 16 and 1400),
  person_id uuid not null references app.person (id) on delete cascade,
  public_key text not null check (public_key ~ '^[A-Za-z0-9_-]+$' and length(public_key) between 20 and 1400),
  counter bigint not null default 0 check (counter >= 0),
  transports text[] not null default '{}' check (cardinality(transports) <= 8),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
alter table private.passkey enable row level security;
revoke all on private.passkey from public;

create table private.session (
  token_hash bytea primary key,
  person_id uuid not null references app.person (id) on delete cascade,
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '90 days'
);
alter table private.session enable row level security;
revoke all on private.session from public;

-- ---------- helpers (private: nothing outside can call them) ----------

create function private.sha256_text(value text)
returns bytea
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.sha256(pg_catalog.convert_to(value, 'UTF8'));
$$;
revoke all on function private.sha256_text(text) from public;

-- A session token is 43 base64url characters (32 random bytes, made by the Worker).
create function private.check_token(token text)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if token is null or token !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'not signed in' using errcode = '42501';
  end if;
end
$$;
revoke all on function private.check_token(text) from public;

-- Kerry runs this in Neon's SQL Editor. Makes the person on first use; later codes are for the same person
-- (a new phone, a lost passkey). Shows the code once; keeps only its hash.
create function private.new_setup_code(display_name text default 'Mark')
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTVWXYZ23456789'; -- no 0/O, 1/I/L or U: easy to read out
  raw bytea;
  b integer;
  code text := '';
  who uuid;
begin
  -- 10 characters from 30 letters and digits: about 49 bits, for one use within 24 hours, 10 wrong tries an hour.
  -- Random bytes from gen_random_uuid (built in); bytes of 240 or more are skipped so every character is as likely.
  while length(code) < 10 loop
    raw := pg_catalog.uuid_send(pg_catalog.gen_random_uuid());
    for i in 0..15 loop
      b := get_byte(raw, i);
      if b < 240 and length(code) < 10 and i <> 6 and i <> 8 then -- bytes 6 and 8 hold the uuid's version bits
        code := code || substr(alphabet, (b % 30) + 1, 1);
      end if;
    end loop;
  end loop;
  select id into who from app.person order by created_at limit 1;
  if who is null then
    insert into app.person (display_name) values (new_setup_code.display_name) returning id into who;
  end if;
  insert into private.setup_code (code_hash, person_id, expires_at)
  values (private.sha256_text(code), who, now() + interval '24 hours');
  return substr(code, 1, 4) || '-' || substr(code, 5, 4) || '-' || substr(code, 9, 2);
end
$$;
revoke all on function private.new_setup_code(text) from public;

-- Kerry runs this if a phone is lost: every passkey stops working and every session ends.
create function private.revoke_passkeys()
returns integer
language plpgsql
volatile
set search_path = ''
as $$
declare
  n integer;
begin
  update private.passkey set revoked_at = now() where revoked_at is null;
  get diagnostics n = row_count;
  delete from private.session;
  return n;
end
$$;
revoke all on function private.revoke_passkeys() from public;

-- Clears out old challenges, attempts, codes and sessions. Called by the api functions as they go.
create function private.tidy()
returns void
language sql
volatile
set search_path = ''
as $$
  delete from private.challenge where expires_at < now();
  delete from private.setup_attempt where at < now() - interval '1 day';
  delete from private.setup_code where expires_at < now() - interval '7 days';
  delete from private.session where expires_at < now();
$$;
revoke all on function private.tidy() from public;

-- ---------- the api: what the Worker may call ----------

-- Set-up, step 1: Mark's code. Refuses a wrong, used or expired code (and counts wrong ones: 10 an hour, then
-- nothing is accepted for the rest of the hour); otherwise records the challenge the Worker made and says who the
-- passkey is for and which passkeys he already has.
create function api.setup_start(code text, challenge text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  cleaned text := upper(regexp_replace(coalesce(code, ''), '[^A-Za-z0-9]', '', 'g'));
  found private.setup_code;
  chall_id uuid;
begin
  perform private.tidy();
  -- Refusals are answers, not errors: an error would undo the record of a wrong try, and the limit needs it.
  if (select count(*) from private.setup_attempt where at > now() - interval '1 hour') >= 10
     or (select count(*) from private.challenge) >= 50 then
    return jsonb_build_object('refused', 'too-many-tries');
  end if;
  select * into found from private.setup_code
  where code_hash = private.sha256_text(cleaned) and used_at is null and expires_at > now();
  if found.id is null then
    insert into private.setup_attempt default values;
    return jsonb_build_object('refused', 'code-not-recognised');
  end if;
  insert into private.challenge (kind, challenge, person_id, setup_code_id)
  values ('register', challenge, found.person_id, found.id)
  returning id into chall_id;
  return jsonb_build_object(
    'challengeId', chall_id,
    'personId', found.person_id,
    'name', (select display_name from app.person where id = found.person_id),
    'existing', coalesce((
      select jsonb_agg(credential_id) from private.passkey where person_id = found.person_id and revoked_at is null
    ), '[]'::jsonb)
  );
end
$$;

-- Sign-in, step 1: records the challenge the Worker made. Any passkey may answer it (Face ID offers Mark's).
create function api.signin_start(challenge text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  chall_id uuid;
begin
  perform private.tidy();
  if (select count(*) from private.challenge) >= 50 then
    raise exception 'too many tries' using errcode = '54000';
  end if;
  insert into private.challenge (kind, challenge) values ('sign-in', challenge) returning id into chall_id;
  return jsonb_build_object('challengeId', chall_id);
end
$$;

-- Step 2 (both): hands back the challenge to check the answer against, and removes it – it can be used once only.
create function api.challenge_take(challenge_id uuid, wanted_kind text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  taken private.challenge;
begin
  delete from private.challenge
  where id = challenge_id and kind = wanted_kind and expires_at > now()
  returning * into taken;
  if taken.id is null then
    raise exception 'challenge not found' using errcode = '42501';
  end if;
  return jsonb_build_object('challenge', taken.challenge, 'personId', taken.person_id, 'setupCodeId', taken.setup_code_id);
end
$$;

-- Set-up, step 3: after the Worker has checked the new passkey. Uses up the code, keeps the passkey's public key,
-- and starts a session (the Worker made the token; only its hash is kept).
create function api.setup_finish(setup_code_id uuid, credential_id text, public_key text, counter bigint,
  transports text[], token text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  code private.setup_code;
begin
  perform private.check_token(token);
  update private.setup_code set used_at = now()
  where id = setup_code_id and used_at is null and expires_at > now()
  returning * into code;
  if code.id is null then
    raise exception 'code already used' using errcode = '42501';
  end if;
  insert into private.passkey (credential_id, person_id, public_key, counter, transports)
  values (credential_id, code.person_id, public_key, counter, coalesce(transports, '{}'));
  insert into private.session (token_hash, person_id) values (private.sha256_text(token), code.person_id);
  return jsonb_build_object('name', (select display_name from app.person where id = code.person_id));
end
$$;

-- Sign-in, step 2b: the passkey's public key, to check the answer with. Refuses a revoked or unknown passkey.
create function api.passkey_for_signin(credential_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('publicKey', p.public_key, 'counter', p.counter, 'transports', to_jsonb(p.transports))
  from private.passkey p
  where p.credential_id = passkey_for_signin.credential_id and p.revoked_at is null;
$$;

-- Sign-in, step 3: after the Worker has checked the answer. Updates the passkey's counter (it may never go
-- backwards, which would mean a copied passkey) and starts a session.
create function api.signin_finish(credential_id text, new_counter bigint, token text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  key private.passkey;
begin
  perform private.check_token(token);
  select * into key from private.passkey p where p.credential_id = signin_finish.credential_id and p.revoked_at is null;
  if key.credential_id is null then
    raise exception 'passkey not recognised' using errcode = '42501';
  end if;
  if new_counter is null or new_counter < 0 or (key.counter > 0 and new_counter <= key.counter) then
    raise exception 'passkey counter went backwards' using errcode = '42501';
  end if;
  update private.passkey p set counter = new_counter, last_used_at = now()
  where p.credential_id = key.credential_id;
  insert into private.session (token_hash, person_id) values (private.sha256_text(token), key.person_id);
  return jsonb_build_object('name', (select display_name from app.person where id = key.person_id));
end
$$;

-- Who is signed in with this token. Keeps a session going for 90 days after it was last used.
create function api.whoami(token text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  s private.session;
begin
  perform private.check_token(token);
  update private.session
  set last_used_at = now(), expires_at = now() + interval '90 days'
  where token_hash = private.sha256_text(token) and expires_at > now()
  returning * into s;
  if s.token_hash is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  return jsonb_build_object('name', (select display_name from app.person where id = s.person_id));
end
$$;

-- Ends this session (signing out). Says nothing about whether it existed.
create function api.signout(token text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if token ~ '^[A-Za-z0-9_-]{43}$' then
    delete from private.session where token_hash = private.sha256_text(token);
  end if;
end
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'api.setup_start(text, text)', 'api.signin_start(text)', 'api.challenge_take(uuid, text)',
    'api.setup_finish(uuid, text, text, bigint, text[], text)', 'api.passkey_for_signin(text)',
    'api.signin_finish(text, bigint, text)', 'api.whoami(text)', 'api.signout(text)'
  ] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to oym_worker', f);
  end loop;
end
$$;

insert into private.migrations (name) values ('003_sign_in');
