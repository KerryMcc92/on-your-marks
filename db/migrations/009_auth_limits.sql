-- On Your Marks – migration 009: independent passkey challenge limits (build 012).
-- The Worker throttles callers before using these functions. Keep the old functions for Build 011 rollbacks.

create function api.setup_start_limited(code text, challenge text)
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
  select * into found from private.setup_code
  where code_hash = private.sha256_text(cleaned) and used_at is null and expires_at > now();
  if found.id is null then
    return jsonb_build_object('refused', 'code-not-recognised');
  end if;

  -- Only a valid setup code reaches the registration pool. Serialize each pool's count and insert.
  perform pg_catalog.pg_advisory_xact_lock(932301, 1);
  delete from private.challenge where kind = 'register' and expires_at <= now();
  if (select count(*) from private.challenge where kind = 'register') >= 20 then
    return jsonb_build_object('refused', 'too-many-tries');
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

create function api.signin_start_limited(challenge text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  chall_id uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(932301, 2);
  perform private.tidy();
  if (select count(*) from private.challenge where kind = 'sign-in') >= 250 then
    return jsonb_build_object('refused', 'too-many-tries');
  end if;

  insert into private.challenge (kind, challenge) values ('sign-in', challenge) returning id into chall_id;
  return jsonb_build_object('challengeId', chall_id);
end
$$;

revoke all on function api.setup_start_limited(text, text), api.signin_start_limited(text) from public;
grant execute on function api.setup_start_limited(text, text), api.signin_start_limited(text) to oym_worker;

insert into private.migrations (name) values ('009_auth_limits');
