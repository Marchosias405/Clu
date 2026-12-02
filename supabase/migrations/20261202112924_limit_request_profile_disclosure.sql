begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

CREATE OR REPLACE FUNCTION messaging_private.request_contact(p_request_id uuid, p_other_profile_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := messaging_private.require_actor(true);
  v_request public.requests;
  v_result jsonb;
begin
  if p_request_id is null or p_other_profile_id is null or p_other_profile_id = v_actor then
    raise exception 'Choose another request participant' using errcode = '22023';
  end if;
  select r.* into v_request from public.requests r where r.id = p_request_id;
  if not found or (v_request.moderation_removed_at is not null and v_request.owner_id <> v_actor) then
    raise exception 'Request contact unavailable' using errcode = '42501';
  end if;
  if v_request.owner_id = v_actor then
    -- The poster can review every actual offer and original assignment counterpart.
    if not exists (select 1 from public.request_offers o where o.request_id = p_request_id
        and o.offering_user_id = p_other_profile_id)
      and not exists (select 1 from public.request_point_reservations pr
        where pr.request_id = p_request_id and pr.poster_id = v_actor and pr.helper_id = p_other_profile_id) then
      raise exception 'Request contact unavailable' using errcode = '42501';
    end if;
  elsif p_other_profile_id <> v_request.owner_id or not (
    -- Match requests_read: the live campus feed, accepted helper, or original assignment.
    (v_request.status = 'open' and v_request.deadline_at > statement_timestamp())
    or request_private.is_accepted_helper(p_request_id)
    or request_private.has_request_assignment(p_request_id)
  ) then
    raise exception 'Request contact unavailable' using errcode = '42501';
  end if;
  if safety_private.pair_blocked(v_actor,p_other_profile_id)
    and not safety_private.assignment_pair(p_request_id,v_actor,p_other_profile_id) then
    raise exception 'Request contact unavailable' using errcode='42501';
  end if;
  select jsonb_build_object('profile_id', p.id, 'display_name', p.display_name,
    'major', p.major, 'year_of_study', p.year_of_study, 'campus_display_name',
    case when p.is_discoverable and courses_private.viewer_shares_profile() then c.display_name end)
  into v_result from public.profiles p left join public.campuses c on c.id = p.campus_id
  where p.id = p_other_profile_id and p.onboarding_completed_at is not null and p.display_name is not null;
  if v_result is null then
    raise exception 'Request contact unavailable' using errcode = '42501';
  end if;
  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION request_private.profile_rating_summary(p_profile_id uuid, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_user uuid := auth.uid(); v_result jsonb;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  -- Outside a request, reliability follows reciprocal profile visibility.
  -- A live request lets an eligible student check its poster before offering.
  select jsonb_build_object(
    'profile_id', p.id,
    'average_score', scores.average_score,
    'rating_count', scores.rating_count
  ) into v_result
  from public.profiles p
  cross join lateral (
    select round(avg(rr.score), 2) as average_score, count(*) as rating_count
    from public.request_ratings rr
    where rr.ratee_id = p.id and rr.published_at is not null
  ) scores
  where p.id = p_profile_id
    and (not safety_private.pair_blocked(v_user,p.id)
      or safety_private.assignment_pair(p_request_id,v_user,p.id)) and (
    p.id = v_user
    or (courses_private.viewer_shares_profile() and p.is_discoverable and p.onboarding_completed_at is not null and p.display_name is not null)
    or exists (
      select 1 from public.requests r
      where r.id = p_request_id and r.owner_id = p.id and r.status = 'open'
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
end $function$;

CREATE OR REPLACE FUNCTION request_private.offer_page_v4(p_request_id uuid, p_limit integer, p_offset integer)
 RETURNS TABLE(id uuid, request_id uuid, offering_user_id uuid, status text, message text, created_at timestamp with time zone, request_title text, request_status text, request_deadline_at timestamp with time zone, helper_display_name text, helper_major text, helper_year smallint, helper_campus text, offer_round integer, request_offer_round integer, request_points integer, has_assignment_history boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_user uuid := auth.uid(); v_ids uuid[]; v_request public.requests;
begin
  if v_user is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_limit is null or p_limit < 1 or p_limit > 50 or p_offset is null or p_offset < 0 then
    raise exception 'Invalid offer page' using errcode = '22023';
  end if;
  select array_agg(page.id) into v_ids from (
    select o.id from public.request_offers o join public.requests r on r.id = o.request_id
    where ((p_request_id is null and o.offering_user_id = v_user)
      or (r.id = p_request_id and (r.owner_id = v_user or o.offering_user_id = v_user)))
      and safety_private.offer_visible(o.request_id,o.offering_user_id)
    order by o.created_at desc, o.id desc limit p_limit offset p_offset
  ) page;
  for v_request in select r.* from public.requests r
    where r.status = 'open' and r.deadline_at <= clock_timestamp()
      and ((r.id = p_request_id and r.owner_id = v_user) or exists (
        select 1 from public.request_offers o where o.id = any(v_ids) and o.request_id = r.id))
    order by r.id for update
  loop
    update public.requests set status = 'expired', updated_at = clock_timestamp()
    where public.requests.id = v_request.id;
  end loop;
  return query select o.id, o.request_id, o.offering_user_id, o.status, o.message, o.created_at,
    r.title, r.status, r.deadline_at, p.display_name, p.major, p.year_of_study,
    case when p.id = v_user or (p.is_discoverable and courses_private.viewer_shares_profile())
      then c.display_name end,
    o.offer_round, r.offer_round, r.points,
    exists (select 1 from public.request_point_reservations pr
      where pr.request_id = r.id and pr.helper_id = o.offering_user_id)
  from public.request_offers o join public.requests r on r.id = o.request_id
  join public.profiles p on p.id = o.offering_user_id left join public.campuses c on c.id = p.campus_id
  where o.id = any(v_ids) and safety_private.offer_visible(o.request_id,o.offering_user_id) order by o.created_at desc, o.id desc;
end $function$;

-- Older Android clients use the same authorized offer page with fewer columns.
CREATE OR REPLACE FUNCTION request_private.offer_page(p_request_id uuid, p_limit integer, p_offset integer)
 RETURNS TABLE(id uuid, request_id uuid, offering_user_id uuid, status text, message text, created_at timestamp with time zone, request_title text, request_status text, request_deadline_at timestamp with time zone, helper_display_name text, helper_major text, helper_year smallint, helper_campus text)
 LANGUAGE sql SECURITY INVOKER SET search_path TO '' AS $function$
  select o.id, o.request_id, o.offering_user_id, o.status, o.message, o.created_at,
         o.request_title, o.request_status, o.request_deadline_at, o.helper_display_name,
         o.helper_major, o.helper_year, o.helper_campus
  from request_private.offer_page_v4(p_request_id, p_limit, p_offset) o
  order by o.created_at desc, o.id desc;
$function$;

CREATE OR REPLACE FUNCTION request_private.offer_page_v2(p_request_id uuid, p_limit integer, p_offset integer)
 RETURNS TABLE(id uuid, request_id uuid, offering_user_id uuid, status text, message text, created_at timestamp with time zone, request_title text, request_status text, request_deadline_at timestamp with time zone, helper_display_name text, helper_major text, helper_year smallint, helper_campus text, offer_round integer, request_offer_round integer)
 LANGUAGE sql SECURITY INVOKER SET search_path TO '' AS $function$
  select o.id, o.request_id, o.offering_user_id, o.status, o.message, o.created_at,
         o.request_title, o.request_status, o.request_deadline_at, o.helper_display_name,
         o.helper_major, o.helper_year, o.helper_campus, o.offer_round, o.request_offer_round
  from request_private.offer_page_v4(p_request_id, p_limit, p_offset) o
  order by o.created_at desc, o.id desc;
$function$;

CREATE OR REPLACE FUNCTION request_private.offer_page_v3(p_request_id uuid, p_limit integer, p_offset integer)
 RETURNS TABLE(id uuid, request_id uuid, offering_user_id uuid, status text, message text, created_at timestamp with time zone, request_title text, request_status text, request_deadline_at timestamp with time zone, helper_display_name text, helper_major text, helper_year smallint, helper_campus text, offer_round integer, request_offer_round integer, request_points integer)
 LANGUAGE sql SECURITY INVOKER SET search_path TO '' AS $function$
  select o.id, o.request_id, o.offering_user_id, o.status, o.message, o.created_at,
         o.request_title, o.request_status, o.request_deadline_at, o.helper_display_name,
         o.helper_major, o.helper_year, o.helper_campus, o.offer_round, o.request_offer_round, o.request_points
  from request_private.offer_page_v4(p_request_id, p_limit, p_offset) o
  order by o.created_at desc, o.id desc;
$function$;

commit;
