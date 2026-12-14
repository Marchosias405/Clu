begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- A pair has one shared thread. Preserve request access from the inbox after
-- a server-authorized request introduction, including historical assignments.
alter table public.conversations add column is_request_chat boolean not null default false;
update public.conversations c set is_request_chat = true
where exists (select 1 from public.request_conversations r where r.conversation_id = c.id);

create or replace function messaging_private.ensure_direct_pair(p_other_profile_id uuid, p_require_discoverable boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := messaging_private.require_actor(true);
  v_low uuid;
  v_high uuid;
  v_conversation_id uuid;
  v_status text;
begin
  if p_other_profile_id is null or p_other_profile_id = v_user then
    raise exception 'Choose another profile' using errcode = '22023';
  end if;
  -- Only the two request RPCs pass false, after checking the request and counterpart.
  if p_require_discoverable and not account_private.is_sfu_verified(v_user) then
    raise exception 'Verify your SFU email to message classmates.' using errcode = '42501';
  end if;
  perform safety_private.require_unblocked_peer(p_other_profile_id);
  v_low := least(v_user, p_other_profile_id);
  v_high := greatest(v_user, p_other_profile_id);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'campusclutch:direct:' || v_low::text || ':' || v_high::text, 0));

  select pair.conversation_id into v_conversation_id
  from public.direct_conversation_pairs pair
  where pair.user_low_id = v_low and pair.user_high_id = v_high;
  if found then
    select c.status into v_status from public.conversations c
    where c.id = v_conversation_id for update;
    if v_status = 'removed' or not messaging_private.can_read_conversation(v_conversation_id) then
      raise exception 'Conversation unavailable' using errcode = '42501';
    end if;
    if not p_require_discoverable then
      update public.conversations set is_request_chat = true
      where id = v_conversation_id and not is_request_chat;
    end if;
    return v_conversation_id;
  end if;

  -- Lock both preferences through creation. The roster spans campus offerings
  -- of the same course code in a current term.
  perform 1
  from public.profiles peer join public.profiles viewer on viewer.id = v_user
  where peer.id = p_other_profile_id and safety_private.active_student(peer.id)
    and (not p_require_discoverable or (peer.is_discoverable and (viewer.is_discoverable or exists (
      select 1
      from public.course_memberships mine
      join public.courses my_course on my_course.id = mine.course_id
      join public.academic_terms term on term.id = my_course.term_id
      join public.courses their_course on their_course.term_id = term.id and their_course.code = my_course.code
      join public.course_memberships theirs on theirs.course_id = their_course.id
      where mine.profile_id = v_user and theirs.profile_id = peer.id
        and mine.status = 'enrolled' and theirs.status = 'enrolled'
        and term.status = 'current' and my_course.status <> 'archived' and their_course.status <> 'archived'
    ))))
  for share of viewer, peer;
  if not found then
    raise exception 'Profile unavailable for a new conversation' using errcode = '42501';
  end if;
  insert into public.conversations(created_by, is_request_chat)
    values (v_user, not p_require_discoverable) returning id into v_conversation_id;
  insert into public.conversation_members(conversation_id, profile_id)
    values (v_conversation_id, v_low), (v_conversation_id, v_high);
  insert into public.direct_conversation_pairs(conversation_id, user_low_id, user_high_id)
    values (v_conversation_id, v_low, v_high);
  return v_conversation_id;
end;
$$;

do $migration$
declare
  original text;
  send_anchor constant text := 'perform safety_private.require_unblocked_peer(v_peer);';
  summary_anchor constant text := '''can_open_peer_profile'', peer_profile.can_open,';
begin
  original := pg_get_functiondef('messaging_private.send_message(uuid,uuid,text)'::regprocedure);
  if strpos(original, send_anchor) = 0 then raise exception 'Unexpected message send implementation'; end if;
  -- Exact replays have already returned. Preserve block, membership, status and
  -- moderation checks on new sends regardless of the contact's origin.
  execute replace(original, send_anchor, $sql$
    if v_conversation.type = 'direct' and not v_conversation.is_request_chat
      and not account_private.is_sfu_verified(v_user) then
      raise exception 'Verify your SFU email to message classmates.' using errcode = '42501';
    end if;
    $sql$ || send_anchor);

  original := pg_get_functiondef('messaging_private.summary(uuid)'::regprocedure);
  if strpos(original, summary_anchor) = 0 then raise exception 'Unexpected conversation summary'; end if;
  execute replace(original, summary_anchor, summary_anchor || $sql$
    'is_request_chat', c.is_request_chat,$sql$);
end;
$migration$;

notify pgrst, 'reload schema';
commit;
