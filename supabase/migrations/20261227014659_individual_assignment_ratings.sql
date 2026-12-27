-- Upgraded clients disclose immediate publication before confirming. Keep the
-- previous RPC for clients that still promise blind ratings. Existing pending
-- rows stay private until the other participant rates the same assignment.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

-- One implementation for both contracts. The parent row lock, immutable scores,
-- reservation checks and exact-retry semantics apply in either direction.

create function request_private.record_assignment_rating(
  p_request_id uuid, p_expected_round integer, p_score integer, p_individual boolean
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_request public.requests;
  v_reservation public.request_point_reservations;
  v_ratee uuid;
  v_existing_score smallint;
  v_published_at timestamptz;
begin
  if v_user is null or not mfa_private.session_allowed() then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  perform safety_private.check_account_access();
  -- Serialize lifecycle changes and both votes through the parent. The helper
  -- must belong to the requested round; a later offer does not grant that role.
  select r.* into v_request from public.requests r
  where r.id = p_request_id and (
    r.owner_id = v_user or exists (
      select 1 from public.request_point_reservations pr
      where pr.request_id = r.id and pr.offer_round = p_expected_round
        and pr.helper_id = v_user
    )
  ) for update;
  if not found then
    raise exception 'Request unavailable for rating' using errcode = '42501';
  end if;
  select * into v_reservation from public.request_point_reservations
  where request_id = p_request_id and offer_round = p_expected_round;
  -- Historical rounds are eligible only through their released reservation.
  -- Current completed/settled assignments preserve the original eligibility.
  if p_expected_round is null or p_expected_round < 1
    or (p_expected_round <> v_request.offer_round and (
      v_reservation.request_id is null or v_reservation.status <> 'released'
    )) then
    raise exception 'Request has changed; refresh before rating' using errcode = '22023';
  end if;
  if p_score is null or p_score not between 1 and 5 then
    raise exception 'Choose a rating from 1 to 5 stars' using errcode = '22023';
  end if;
  if v_reservation.status is distinct from 'released' and v_request.status <> 'completed' then
    raise exception 'Only completed or cancelled accepted assignments can be rated' using errcode = '22023';
  end if;
  if v_reservation.request_id is null
    or v_reservation.poster_id <> v_request.owner_id
    or v_user not in (v_reservation.poster_id, v_reservation.helper_id)
    or not (v_reservation.status = 'released' or (
      v_reservation.status = 'settled' and v_request.status = 'completed'
      and v_reservation.offer_round = v_request.offer_round
    )) then
    raise exception 'A settled or released points reservation is required before rating' using errcode = '22023';
  end if;
  v_ratee := case when v_user = v_reservation.poster_id
    then v_reservation.helper_id else v_reservation.poster_id end;
  select score into v_existing_score from public.request_ratings
  where request_id = p_request_id and offer_round = p_expected_round and rater_id = v_user;
  if found then
    if v_existing_score = p_score then return p_request_id; end if;
    raise exception 'Your rating has already been submitted and cannot be changed' using errcode = '23505';
  end if;
  insert into public.request_ratings(request_id, offer_round, rater_id, ratee_id, score)
  values (p_request_id, p_expected_round, v_user, v_ratee, p_score);
  if p_individual or exists (
    select 1 from public.request_ratings
    where request_id = p_request_id and offer_round = p_expected_round
      and rater_id = v_ratee and ratee_id = v_user
  ) then
    v_published_at := clock_timestamp();
    update public.request_ratings set published_at = v_published_at
    where request_id = p_request_id and offer_round = p_expected_round
      and published_at is null;
  end if;
  return p_request_id;
end $$;

revoke all on function request_private.record_assignment_rating(uuid, integer, integer, boolean)
  from public, anon, authenticated, service_role;
grant execute on function request_private.record_assignment_rating(uuid, integer, integer, boolean)
  to authenticated;

create or replace function request_private.submit_rating(
  p_request_id uuid, p_expected_round integer, p_score integer
) returns uuid language sql security invoker set search_path = '' as $$
  select request_private.record_assignment_rating(p_request_id, p_expected_round, p_score, false);
$$;

create function public.submit_individual_request_rating(
  p_request_id uuid, p_expected_round integer, p_score integer
) returns uuid language sql security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select request_private.record_assignment_rating(p_request_id, p_expected_round, p_score, true);
$$;
revoke all on function public.submit_individual_request_rating(uuid, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.submit_individual_request_rating(uuid, integer, integer)
  to authenticated;

create or replace function request_private.my_rating_contexts(
  p_request_id uuid, p_limit integer, p_offset integer
) returns setof jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 50 or p_offset is null or p_offset < 0 then
    raise exception 'Invalid rating page' using errcode = '22023';
  end if;
  -- 'published' describes my outgoing rating. Only the incoming row controls its visibility.
  -- The reservation, not a mutable offer, identifies each counterparty.
  return query select jsonb_build_object(
    'eligible', true,
    'request_id', r.id,
    'offer_round', pr.offer_round,
    'outcome', case when pr.status = 'released' then 'cancelled' else 'completed' end,
    'counterparty_id', p.id,
    'counterparty_display_name', p.display_name,
    'counterparty_role', case when v_user = pr.poster_id then 'helper' else 'poster' end,
    'my_score', mine.score,
    'published', mine.published_at is not null,
    'received_score', case when theirs.published_at is not null
      then theirs.score else null end
  )
  from public.requests r
  join public.request_point_reservations pr on pr.request_id = r.id and pr.poster_id = r.owner_id
  join public.profiles p on p.id = case when v_user = pr.poster_id
    then pr.helper_id else pr.poster_id end
  left join public.request_ratings mine
    on mine.request_id = r.id and mine.offer_round = pr.offer_round and mine.rater_id = v_user
  left join public.request_ratings theirs
    on theirs.request_id = r.id and theirs.offer_round = pr.offer_round
      and theirs.rater_id = p.id and theirs.ratee_id = v_user
  where r.id = p_request_id and v_user in (pr.poster_id, pr.helper_id)
    and (pr.status = 'released' or (pr.status = 'settled'
      and r.status = 'completed' and pr.offer_round = r.offer_round))
  order by pr.offer_round desc limit p_limit offset p_offset;
end $$;

comment on table public.request_ratings is
  'Immutable assignment scores. Individual ratings publish immediately. Legacy blind submissions wait for a reciprocal rating.';

notify pgrst, 'reload schema';
commit;
