begin;

-- Legacy clients use the returned id for decisions. Keep the durable id in
-- storage and history, but address only the latest expression of consent.
create or replace function request_private.list_offers(p_request_id uuid)
returns setof public.request_offers
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_request public.requests;
  v_offer public.request_offers;
begin
  if v_user is null or not mfa_private.session_allowed() then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  perform safety_private.check_account_access();
  select * into v_request from public.requests where id = p_request_id for update;
  if not found then return; end if;
  if v_request.owner_id <> v_user and not exists (
    select 1 from public.request_offers where request_id = p_request_id and offering_user_id = v_user
  ) then return; end if;
  if v_request.status = 'open' and v_request.deadline_at <= clock_timestamp() then
    update public.requests set status = 'expired', updated_at = clock_timestamp() where id = p_request_id;
  end if;
  for v_offer in
    select o.* from public.request_offers o
    where o.request_id = p_request_id and (v_request.owner_id = v_user or o.offering_user_id = v_user)
      and safety_private.offer_visible(o.request_id, o.offering_user_id)
    order by o.created_at, o.id
  loop
    v_offer.id := coalesce(v_offer.reoffer_id, v_offer.id);
    return next v_offer;
  end loop;
end $$;

-- Only clients explaining individual publication should display an incoming
-- score before a reply. Keep one source of truth for eligibility and paging.
CREATE FUNCTION request_private.my_rating_contexts_v2(p_request_id uuid, p_limit integer, p_offset integer)
 RETURNS SETOF jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_user uuid := auth.uid();
begin
  if v_user is null or not mfa_private.session_allowed() then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  perform safety_private.check_account_access();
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
  where r.id = p_request_id and not pr.returned_to_pool and v_user in (pr.poster_id, pr.helper_id)
    and (pr.status = 'released' or (pr.status = 'settled'
      and r.status = 'completed' and coalesce(pr.team_round,pr.offer_round) = r.offer_round))
  order by pr.offer_round desc limit p_limit offset p_offset;
end $function$;

create function public.get_my_request_rating_contexts_v2(
  p_request_id uuid, p_limit integer default 20, p_offset integer default 0
) returns setof jsonb
language sql stable security invoker set search_path = ''
as $$
  select safety_private.check_account_access();
  select * from request_private.my_rating_contexts_v2(p_request_id, p_limit, p_offset);
$$;

revoke all on function request_private.my_rating_contexts_v2(uuid, integer, integer),
  public.get_my_request_rating_contexts_v2(uuid, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function request_private.my_rating_contexts_v2(uuid, integer, integer),
  public.get_my_request_rating_contexts_v2(uuid, integer, integer) to authenticated;

-- Both the original paged reader and the singular current-round reader use
-- this function. Withhold the exact incoming score until both have published.
create or replace function request_private.my_rating_contexts(
  p_request_id uuid, p_limit integer, p_offset integer
) returns setof jsonb
language sql stable security definer set search_path = ''
as $$
  select case when (item.value ->> 'published')::boolean then item.value
    else item.value || '{"received_score":null}'::jsonb end
  from request_private.my_rating_contexts_v2(p_request_id, p_limit, p_offset)
    with ordinality as item(value, position)
  order by item.position;
$$;

notify pgrst, 'reload schema';
commit;
