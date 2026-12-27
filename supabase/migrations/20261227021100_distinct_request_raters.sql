begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- A person may rate the same student on several assignments. Preserve the
-- per-assignment average and count, and separately count distinct publishers.
-- The aggregate exposes neither identities nor unpublished votes.
create or replace function request_private.profile_rating_summary(p_profile_id uuid, p_request_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_result jsonb;
begin
  if v_user is null or not mfa_private.session_allowed() then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'profile_id', p.id,
    'average_score', scores.average_score,
    'rating_count', scores.rating_count,
    'rater_count', scores.rater_count
  ) into v_result
  from public.profiles p
  cross join lateral (
    select round(avg(rr.score), 2) as average_score, count(*) as rating_count,
      count(distinct rr.rater_id) as rater_count
    from public.request_ratings rr
    where rr.ratee_id = p.id and rr.published_at is not null
  ) scores
  where p.id = p_profile_id
    and (not safety_private.pair_blocked(v_user,p.id)
      or safety_private.assignment_pair(p_request_id,v_user,p.id)) and (
    p.id = v_user
    or (courses_private.viewer_shares_profile() and p.is_discoverable and p.onboarding_completed_at is not null and p.display_name is not null)
    or exists (
      -- Students can check the poster while the listing still takes offers.
      select 1 from public.requests r
      where r.id = p_request_id and r.owner_id = p.id
        and (r.status = 'open' or (r.status = 'accepted' and r.team_revision is not null))
        and r.deadline_at > statement_timestamp() and r.moderation_removed_at is null
        and safety_private.active_student(v_user) and safety_private.active_student(p.id)
    )
    or exists (
      select 1 from public.requests r
      join public.request_offers o on o.request_id = r.id
      where r.id = p_request_id and (
        (r.owner_id = v_user and o.offering_user_id = p.id)
        or (o.offering_user_id = v_user and r.owner_id = p.id)
      )
    )
  );
  if v_result is null then
    raise exception 'Profile rating unavailable' using errcode = '42501';
  end if;
  return v_result;
end;
$$;

commit;
