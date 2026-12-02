begin;

-- The inbox and thread use the same membership-checked projection. Keep its
-- existing fields, tombstones, and history rules while narrowing DM identity.
do $migration$
declare
  definition text := pg_get_functiondef('messaging_private.summary(uuid)'::regprocedure);
  name_field constant text := '''other_display_name'', counterpart.display_name,';
  group_join constant text := 'left join public.group_conversations g on g.conversation_id = c.id';
begin
  if strpos(definition, name_field) = 0 or strpos(definition, group_join) = 0 then
    raise exception 'Unexpected messaging_private.summary definition';
  end if;
  definition := replace(definition, group_join, $sql$
    cross join lateral (
      select c.type = 'direct' and courses_private.viewer_shares_profile()
        and coalesce(counterpart.is_discoverable, false)
        and safety_private.active_student(counterpart.id)
        and not safety_private.pair_blocked(v_user, counterpart.id) as can_open
    ) peer_profile
    $sql$ || group_join);
  execute replace(definition, name_field, $sql$
    'other_display_name', case when peer_profile.can_open or latest.id is not null
      or counterpart.deleted_at is not null then counterpart.display_name end,
    'can_open_peer_profile', peer_profile.can_open,
    $sql$);
end;
$migration$;

-- Generic profile contact is permitted to sharing viewers. A private viewer
-- can introduce themselves to a discoverable classmate. Request-specific
-- entry points validate their own relationship before calling this function.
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
  insert into public.conversations(created_by) values (v_user) returning id into v_conversation_id;
  insert into public.conversation_members(conversation_id, profile_id)
    values (v_conversation_id, v_low), (v_conversation_id, v_high);
  insert into public.direct_conversation_pairs(conversation_id, user_low_id, user_high_id)
    values (v_conversation_id, v_low, v_high);
  return v_conversation_id;
end;
$$;

notify pgrst, 'reload schema';
commit;
