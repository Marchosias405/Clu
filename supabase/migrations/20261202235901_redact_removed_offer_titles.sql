begin;
set local lock_timeout = '5s';

-- Preserve the student's own offer history after moderation removes its parent.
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
    case when r.moderation_removed_at is null or r.owner_id = v_user then r.title
         else 'Removed request' end, r.status, r.deadline_at, p.display_name, p.major, p.year_of_study,
    case when p.id = v_user or (p.is_discoverable and courses_private.viewer_shares_profile())
      then c.display_name end,
    o.offer_round, r.offer_round, r.points,
    exists (select 1 from public.request_point_reservations pr
      where pr.request_id = r.id and pr.helper_id = o.offering_user_id)
  from public.request_offers o join public.requests r on r.id = o.request_id
  join public.profiles p on p.id = o.offering_user_id left join public.campuses c on c.id = p.campus_id
  where o.id = any(v_ids) and safety_private.offer_visible(o.request_id,o.offering_user_id) order by o.created_at desc, o.id desc;
end $function$;

commit;
