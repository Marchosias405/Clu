begin;
set local lock_timeout = '5s';

-- Keep the durable row and its original id for history, ledger links and notifications.
-- A renewed offer in the SAME round needs a different decision id, or an old
-- approval dialog could accept a new message without the poster reviewing it.
alter table public.request_offers add column reoffer_id uuid;
create unique index request_offers_current_action_idx on public.request_offers
  ((coalesce(reoffer_id, id)));

-- Lock requests first, just like acceptance and withdrawal. Recheck the action
-- after waiting. Neither a stale withdrawal nor a delayed approval can cross
-- the boundary between offers. Only guarded private functions use this helper.
create function request_private.lock_offer_action(p_action_id uuid, p_helper_only boolean)
returns public.request_offers language plpgsql security invoker set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_offer public.request_offers;
begin
  if v_user is null then raise exception 'Authentication required' using errcode='42501'; end if;
  select o.* into v_offer
    from public.request_offers o join public.requests r on r.id = o.request_id
    where coalesce(o.reoffer_id,o.id) = p_action_id
      and (o.offering_user_id = v_user or (not p_helper_only and r.owner_id = v_user))
    for update of r;
  if not found then raise exception 'Offer unavailable' using errcode='42501'; end if;
  select o.* into v_offer from public.request_offers o
    where o.id = v_offer.id and coalesce(o.reoffer_id,o.id) = p_action_id for update;
  if not found then raise exception 'Refresh to see the latest offer' using errcode='22023'; end if;
  return v_offer;
end $$;
revoke all on function request_private.lock_offer_action(uuid, boolean) from public, anon, authenticated, service_role;

-- Keep a separate, explicit action. A delayed retry of create or a previous
-- round's renewal must never cancel a later withdrawal.
create function request_private.reoffer_withdrawn_for_terms(
  p_offer_id uuid, p_expected_round integer, p_expected_points integer, p_message text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_offer public.request_offers;
  v_request public.requests;
  v_new_id uuid;
begin
  perform safety_private.check_account_access();
  v_offer := request_private.lock_offer_action(p_offer_id, true);
  select * into strict v_request from public.requests where id = v_offer.request_id;
  if v_request.owner_id = auth.uid() or v_request.moderation_removed_at is not null
    or not safety_private.active_student(v_offer.offering_user_id)
    or not safety_private.active_student(v_request.owner_id) then
    raise exception 'Offer unavailable' using errcode='42501';
  end if;
  perform safety_private.require_unblocked_peer(v_request.owner_id);
  if v_offer.status <> 'withdrawn' or v_request.status <> 'open'
    or v_offer.offer_round <> v_request.offer_round
    or v_request.offer_round is distinct from p_expected_round
    or v_request.points is distinct from p_expected_points
    or v_request.deadline_at <= clock_timestamp() then
    raise exception 'Refresh to see the latest offer and reward' using errcode='22023';
  end if;
  -- Allow immediate corrections while limiting repeated alerts to this poster.
  -- The same row lock serializes the check and history insert on all devices.
  if exists (
    select 1 from public.request_offer_history h
    where h.offer_id = v_offer.id and h.status = 'pending' and h.offer_round = v_offer.offer_round
      and h.recorded_at > clock_timestamp() - interval '5 minutes'
    limit 1 offset 3
  ) then
    raise exception 'Wait before offering again' using errcode='P0005';
  end if;
  update public.request_offers
    set status = 'pending', message = nullif(btrim(p_message),''),
        reoffer_id = gen_random_uuid(), withdrawn_at = null, updated_at = clock_timestamp()
    where id = v_offer.id returning reoffer_id into v_new_id;
  return v_new_id;
end $$;

create function public.reoffer_my_withdrawn_offer_for_terms(
  p_offer_id uuid, p_expected_round integer, p_expected_points integer, p_message text default null
) returns uuid language sql security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select request_private.reoffer_withdrawn_for_terms(p_offer_id,p_expected_round,p_expected_points,p_message);
$$;
revoke all on function request_private.reoffer_withdrawn_for_terms(uuid,integer,integer,text),
  public.reoffer_my_withdrawn_offer_for_terms(uuid,integer,integer,text)
  from public,anon,authenticated,service_role;
grant execute on function request_private.reoffer_withdrawn_for_terms(uuid,integer,integer,text),
  public.reoffer_my_withdrawn_offer_for_terms(uuid,integer,integer,text) to authenticated;

-- All decision entry points, including the old three-argument overload, use this
-- path. Keep the existing acceptance, reservation and eligibility checks.
create or replace function request_private.decide_offer_for_round(
  p_offer_id uuid, p_action text, p_expected_round integer, p_expected_points integer
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_offer public.request_offers; v_request public.requests;
begin
  v_offer := request_private.lock_offer_action(p_offer_id, false);
  select * into strict v_request from public.requests where id = v_offer.request_id;
  if p_action='accepted' and v_request.owner_id<>auth.uid() then
    raise exception 'Offer unavailable' using errcode='42501'; end if;
  if p_expected_round is distinct from v_request.offer_round or v_offer.offer_round<>v_request.offer_round then
    raise exception 'Offer has changed; refresh before deciding' using errcode='22023'; end if;
  if p_action='accepted' and p_expected_points is distinct from v_request.points then
    raise exception 'Refresh and confirm the points amount before accepting' using errcode='22023'; end if;
  perform request_private.decide_offer_core(v_offer.id,p_action);
  return p_offer_id;
end $$;

-- New reward or reopening: a different round already requires explicit consent.
create or replace function request_private.renew_offer_for_terms(
  p_offer_id uuid, p_expected_round integer, p_expected_points integer, p_message text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_offer public.request_offers; v_request public.requests;
begin
  v_offer := request_private.lock_offer_action(p_offer_id, true);
  select * into strict v_request from public.requests where id = v_offer.request_id;
  if p_expected_round is distinct from v_request.offer_round
    or p_expected_points is distinct from v_request.points then
    raise exception 'Request reward has changed; refresh and confirm the current points' using errcode='22023'; end if;
  perform request_private.renew_offer(v_offer.id,p_expected_round,p_message);
  return p_offer_id;
end $$;

-- Return the current action id on duplicate create, without mutating the row.
create or replace function request_private.create_offer_for_terms(
  p_request_id uuid, p_expected_round integer, p_expected_points integer, p_message text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_request public.requests; v_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  select * into v_request from public.requests where id=p_request_id for update;
  if not found or v_request.owner_id=auth.uid() then
    raise exception 'Request unavailable for offering' using errcode='42501'; end if;
  if p_expected_round is distinct from v_request.offer_round
    or p_expected_points is distinct from v_request.points then
    raise exception 'Request reward has changed; refresh and confirm the current points' using errcode='22023'; end if;
  v_id := request_private.create_offer(p_request_id,p_message);
  return (select coalesce(reoffer_id,id) from public.request_offers where id=v_id);
end $$;

-- Only the externally actionable id changes. Visibility, paging and title redaction are unchanged.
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
  return query select coalesce(o.reoffer_id,o.id), o.request_id, o.offering_user_id, o.status, o.message, o.created_at,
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

create or replace function request_private.offer_event() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_owner uuid; v_request_status text; v_round integer; v_kind text; v_recipient uuid;
 v_repeat public.offer_notifications;
begin
 select owner_id,status,offer_round into v_owner,v_request_status,v_round from public.requests where id=new.request_id;
 if tg_op='INSERT' then v_kind:='created'; v_recipient:=v_owner;
 elsif new.status is not distinct from old.status then return new;
 elsif new.status='pending' then v_kind:='created'; v_recipient:=v_owner;
 elsif new.status='withdrawn' then v_kind:='withdrawn'; v_recipient:=v_owner;
 else
   v_recipient:=new.offering_user_id;
   v_kind:=case when new.status='rejected' and v_request_status='cancelled' then 'request_cancelled'
     when new.status='rejected' and v_request_status='expired' then 'request_expired'
     when new.status='rejected' and v_request_status='open' and v_round>new.offer_round then 'request_reopened'
     when new.status='rejected' and v_request_status='accepted' then 'another_accepted'
     else new.status end;
 end if;
 insert into public.offer_notifications(recipient_id,actor_id,request_id,offer_id,event_type,offer_round)
 values(v_recipient,case when v_request_status='expired' then null else auth.uid() end,new.request_id,new.id,v_kind,new.offer_round)
 on conflict(offer_id,offer_round,event_type,recipient_id) do nothing;
 -- The original event table intentionally stores one event per kind per round.
 -- A second legitimate transition has a new history entry. Notify once via
 -- the same private bridge without replacing the original event or its read state.
 if not found and new.reoffer_id is not null and v_kind in ('created','withdrawn')
    and safety_private.notice_allowed(v_recipient,auth.uid(),
      case when v_kind='created' then 'offer_created' else 'offer_withdrawn' end,new.request_id) then
   v_repeat.id := gen_random_uuid();
   v_repeat.recipient_id := v_recipient;
   v_repeat.actor_id := auth.uid();
   v_repeat.request_id := new.request_id;
   v_repeat.offer_id := new.id;
   v_repeat.offer_round := new.offer_round;
   v_repeat.event_type := v_kind;
   v_repeat.created_at := clock_timestamp();
   perform notifications_private.copy_offer_event(v_repeat);
 end if;
 return new;
end $$;

notify pgrst, 'reload schema';
commit;
