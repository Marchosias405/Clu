begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- The pre-offer RPC used to leave no introduction receipt. Timing and a
-- matching pair alone do not establish provenance. A database owner must
-- first verify the particular introduction (trusted history or independently
-- confirmed by both participants) and the actual project rollout time of
-- 20261207072715. Do not expose this repair as a client or service-role RPC.
create function messaging_private.restore_legacy_request_chat(
  p_conversation_id uuid,
  p_request_id uuid,
  p_helper_id uuid,
  p_introduced_at timestamptz,
  p_policy_started_at timestamptz
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_poster uuid;
begin
  if p_introduced_at is null or p_policy_started_at is null
    or not isfinite(p_introduced_at) or not isfinite(p_policy_started_at)
    or p_introduced_at >= p_policy_started_at or p_policy_started_at > statement_timestamp() then
    raise exception 'Expected an introduction before the verified rollout' using errcode = '22023';
  end if;

  -- Live requests already have an authenticated introduction path. Only
  -- recover a lapsed request whose original window covers this introduction.
  select r.owner_id into v_poster from public.requests r
  where r.id = p_request_id and r.owner_id <> p_helper_id and r.moderation_removed_at is null
    and (r.status <> 'open' or r.deadline_at <= statement_timestamp())
    and r.created_at <= p_introduced_at
    and p_introduced_at < least(r.deadline_at, r.cancelled_at, r.accepted_at, r.completed_at)
  for share;
  if not found then
    raise exception 'No matching historical request window' using errcode = '22023';
  end if;

  -- Keep the request -> pair -> conversation lock order used by new introductions.
  perform safety_private.lock_pair(v_poster, p_helper_id);
  if safety_private.pair_blocked(v_poster, p_helper_id)
    or not safety_private.active_student(v_poster) or not safety_private.active_student(p_helper_id) then
    raise exception 'Interaction unavailable' using errcode = '42501';
  end if;
  perform 1 from public.conversations c
  join public.direct_conversation_pairs pair on pair.conversation_id = c.id
  join public.conversation_members poster on poster.conversation_id = c.id and poster.profile_id = v_poster
  join public.conversation_members helper on helper.conversation_id = c.id and helper.profile_id = p_helper_id
  where c.id = p_conversation_id and c.type = 'direct' and c.status = 'active' and not c.is_request_chat
    and pair.user_low_id = least(v_poster, p_helper_id) and pair.user_high_id = greatest(v_poster, p_helper_id)
    and poster.membership_status = 'active' and helper.membership_status = 'active'
    and greatest(c.created_at, poster.joined_at, helper.joined_at) <= p_introduced_at
  for update of c for share of pair, poster, helper;
  if not found then
    raise exception 'No matching historical direct conversation' using errcode = '22023';
  end if;

  update public.conversations set is_request_chat = true where id = p_conversation_id;
end;
$$;
revoke all on function messaging_private.restore_legacy_request_chat(uuid,uuid,uuid,timestamptz,timestamptz)
  from public, anon, authenticated, service_role;

commit;
