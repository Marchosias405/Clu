begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Opening a classmate DM creates an empty pair before either student sends.
-- Only a server-authorized request introduction or an actual message counts.
create or replace function safety_private.prior_contact(p_actor uuid, p_peer uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.direct_conversation_pairs p
    join public.conversations c on c.id = p.conversation_id
    where p.user_low_id = least(p_actor, p_peer) and p.user_high_id = greatest(p_actor, p_peer)
      and (c.is_request_chat or c.last_message_sequence > 0)
  ) or exists (
    select 1 from public.request_offers o join public.requests r on r.id = o.request_id
    where (r.owner_id = p_actor and o.offering_user_id = p_peer)
       or (r.owner_id = p_peer and o.offering_user_id = p_actor)
  ) or exists (
    select 1 from public.request_point_reservations r
    where (r.poster_id = p_actor and r.helper_id = p_peer)
       or (r.poster_id = p_peer and r.helper_id = p_actor)
  );
$$;

-- The roster exposes a profile ID even when the viewer only gets an anonymous
-- preview. Require reciprocal profile access, a real contact relationship, or
-- an active block the caller owns. Keep the predicate private to the RPCs.
create function safety_private.student_safety_allowed(p_actor uuid, p_peer uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select p_actor = auth.uid() and p_actor <> p_peer and (
    exists (
      select 1 from public.profiles p join auth.users u on u.id = p.id
      where p.id = p_peer and p.onboarding_completed_at is not null
        and nullif(btrim(p.display_name), '') is not null and p.deleted_at is null
        and u.deleted_at is null and not coalesce(u.is_anonymous, false)
        and ((p.is_discoverable and courses_private.viewer_shares_profile()
              and not safety_private.pair_blocked(p_actor, p_peer))
          or safety_private.prior_contact(p_actor, p_peer))
    ) or exists (
      select 1 from safety_private.student_blocks b
      where b.blocker_id = p_actor and b.blocked_id = p_peer and b.is_blocked
    )
  );
$$;
revoke all on function safety_private.student_safety_allowed(uuid, uuid)
  from public, anon, authenticated, service_role;

-- An old revision permits reading one's own state and retrying an unblock
-- after losing the response, but cannot authorize another block or report.
create or replace function safety_private.block_target_available(p_actor uuid, p_peer uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select safety_private.student_safety_allowed(p_actor, p_peer) or exists (
    select 1 from safety_private.student_blocks b
    where b.blocker_id = p_actor and b.blocked_id = p_peer
  );
$$;

-- Keep the pair lock, revision checks, report receipts, rolling quota and
-- independent request/message/content report policies exactly as installed.
do $migration$
declare
  original text;
  block_check constant text := 'if not safety_private.block_target_available(actor,p_profile_id) then';
  report_check constant text := $old$(p.is_discoverable = true or safety_private.prior_contact(v_actor,p.id)
          or exists(select 1 from safety_private.student_blocks b
            where b.blocker_id=v_actor and b.blocked_id=p.id))$old$;
begin
  original := pg_get_functiondef('safety_private.set_block(uuid,boolean,bigint)'::regprocedure);
  if strpos(original, block_check) = 0 then
    raise exception 'Unexpected student block function. Review its permissions before applying this change.';
  end if;
  execute replace(original, block_check, $new$if not (case when p_blocked
    then safety_private.student_safety_allowed(actor, p_profile_id)
    else safety_private.block_target_available(actor, p_profile_id) end) then$new$);

  original := pg_get_functiondef('safety_private.submit_report(uuid,text,uuid,text,text)'::regprocedure);
  if strpos(original, report_check) = 0 then
    raise exception 'Unexpected student report function. Review its permissions before applying this change.';
  end if;
  execute replace(original, report_check, 'safety_private.student_safety_allowed(v_actor, p.id)');
end;
$migration$;
commit;
