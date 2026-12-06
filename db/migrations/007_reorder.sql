-- On Your Marks – migration 007: dragging exercises into a new order (build 008)
--
-- Run as the database owner, on STAGING first, after 006. Then run db/checks/007_reorder.check.sql.
--
-- Kerry: "A" (6 Dec 2026) – drag and drop on the Plan screen; the new order is saved in one go. Move up / Move down
-- stay in the Edit screen for anyone who can't drag.

-- Puts one session's round in the order given. The list must be exactly the exercises in that round – no more, no
-- fewer, no repeats, nothing from anywhere else – or nothing changes.
create function api.plan_reorder(token text, pos smallint, rnd smallint, items uuid[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  who uuid := private.person_for(token);
  live uuid[];
begin
  perform private.ensure_plan(who);
  select coalesce(array_agg(id order by id), '{}') into live from app.plan_item
  where person_id = who and session_position = pos and round = rnd and removed_at is null;
  if items is null or cardinality(items) <> cardinality(live)
     or (select array_agg(x order by x) from unnest(items) x) is distinct from live
     or (select count(distinct x) from unnest(items) x) <> cardinality(items) then
    raise exception 'the order must list each exercise of the round once' using errcode = '22023';
  end if;
  update app.plan_item pi set sort = o.n, updated_at = now()
  from unnest(items) with ordinality as o(id, n)
  where pi.id = o.id and pi.sort is distinct from o.n;
  return private.plan_session_for(who, pos, rnd);
end
$$;
revoke all on function api.plan_reorder(text, smallint, smallint, uuid[]) from public;
grant execute on function api.plan_reorder(text, smallint, smallint, uuid[]) to oym_worker;

insert into private.migrations (name) values ('007_reorder');
