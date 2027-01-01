begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- No backfill. An offer created before the notice, or by a legacy client,
-- must not disclose the helper's verification status. A withdrawn offer can
-- reuse its row and round but gets a new action ID. Renewals change round.
create table request_private.offer_badge_notices (
  offer_id uuid primary key references public.request_offers(id) on delete cascade,
  action_id uuid not null,
  offer_round integer not null
);
alter table request_private.offer_badge_notices enable row level security;
create policy no_client_badge_notices on request_private.offer_badge_notices
  as restrictive for all to anon, authenticated using (false) with check (false);
revoke all on request_private.offer_badge_notices from public, anon, authenticated, service_role;

-- Use the same rule for the list and direct request contacts. This view is
-- only read by the guarded functions below, never exposed as a profile lookup.
create view request_private.noticed_offer_badges with (security_invoker = true) as
  select o.request_id, o.offering_user_id, n.action_id, n.offer_round, p.is_sfu_verified
  from public.request_offers o
  join request_private.offer_badge_notices n on n.offer_id = o.id
    and n.action_id = coalesce(o.reoffer_id, o.id) and n.offer_round = o.offer_round
  join public.profiles p on p.id = o.offering_user_id and p.deleted_at is null;
revoke all on request_private.noticed_offer_badges from public, anon, authenticated, service_role;

-- Only a successful new submission through the disclosed path records the
-- notice. The original endpoints retain their idempotence and never opt in
-- old offers, even when a new client retries a previously committed write.
create function request_private.submit_offer_with_notice(
  p_action text, p_target_id uuid, p_expected_round integer, p_expected_points integer, p_message text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  previous public.request_offers;
  action_id uuid;
  changed boolean;
begin
  if actor is null then raise exception 'Authentication required' using errcode='42501'; end if;
  perform safety_private.check_account_access();
  case p_action
    when 'create' then
      -- Serialize with the original create path before testing for a retry.
      perform 1 from public.requests where id=p_target_id for update;
      changed := not exists (select 1 from public.request_offers
        where request_id=p_target_id and offering_user_id=actor);
      action_id := request_private.create_offer_for_terms(p_target_id,p_expected_round,p_expected_points,p_message);
    when 'renew' then
      previous := request_private.lock_offer_action(p_target_id,true);
      changed := previous.offer_round <> p_expected_round;
      action_id := request_private.renew_offer_for_terms(p_target_id,p_expected_round,p_expected_points,p_message);
    when 'reoffer' then
      action_id := request_private.reoffer_withdrawn_for_terms(p_target_id,p_expected_round,p_expected_points,p_message);
      changed := true;
    else
      raise exception 'Invalid offer action' using errcode='22023';
  end case;
  if changed then
    insert into request_private.offer_badge_notices (offer_id,action_id,offer_round)
    select o.id, coalesce(o.reoffer_id,o.id), o.offer_round from public.request_offers o
    where coalesce(o.reoffer_id,o.id)=action_id and o.offering_user_id=actor
      and o.offer_round=p_expected_round and o.status='pending'
    on conflict (offer_id) do update
      set action_id=excluded.action_id, offer_round=excluded.offer_round;
    if not found then raise exception 'Offer changed during submission' using errcode='22023'; end if;
  end if;
  return action_id;
end;
$$;

create function public.submit_my_request_offer_with_notice(
  p_action text, p_target_id uuid, p_expected_round integer, p_expected_points integer, p_message text default null
) returns uuid language sql security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select request_private.submit_offer_with_notice(p_action,p_target_id,p_expected_round,p_expected_points,p_message);
$$;
revoke all on function request_private.submit_offer_with_notice(text,uuid,integer,integer,text),
  public.submit_my_request_offer_with_notice(text,uuid,integer,integer,text)
  from public, anon, authenticated, service_role;
grant execute on function request_private.submit_offer_with_notice(text,uuid,integer,integer,text),
  public.submit_my_request_offer_with_notice(text,uuid,integer,integer,text) to authenticated;

create or replace function request_private.offer_page_v5(p_request_id uuid, p_limit integer, p_offset integer)
returns table (
  id uuid, request_id uuid, offering_user_id uuid, status text, message text, created_at timestamptz,
  request_title text, request_status text, request_deadline_at timestamptz,
  helper_display_name text, helper_major text, helper_year smallint, helper_campus text,
  offer_round integer, request_offer_round integer, request_points integer,
  has_assignment_history boolean, helper_is_sfu_verified boolean
)
language sql security definer set search_path = '' as $$
  select o.id, o.request_id, o.offering_user_id, o.status, o.message, o.created_at,
    o.request_title, o.request_status, o.request_deadline_at, o.helper_display_name,
    o.helper_major, o.helper_year, o.helper_campus, o.offer_round, o.request_offer_round,
    o.request_points, o.has_assignment_history, b.is_sfu_verified
  from public.get_request_offer_page_v4(p_request_id, p_limit, p_offset) with ordinality o
  left join request_private.noticed_offer_badges b
    on b.request_id = o.request_id and b.offering_user_id = o.offering_user_id
    and b.action_id = o.id and b.offer_round = o.offer_round
  order by o.ordinality;
$$;

create or replace function messaging_private.request_contact_v2(p_request_id uuid, p_other_profile_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  contact jsonb := public.get_request_contact(p_request_id, p_other_profile_id);
  participant uuid := (contact->>'profile_id')::uuid;
  badge boolean;
begin
  if exists (select 1 from public.requests where id=p_request_id and owner_id=participant) then
    select p.is_sfu_verified into badge from public.profiles p where p.id=participant and p.deleted_at is null;
  else
    select b.is_sfu_verified into badge from request_private.noticed_offer_badges b
      where b.request_id=p_request_id and b.offering_user_id=participant;
  end if;
  return contact || jsonb_build_object('is_sfu_verified',badge);
end;
$$;

-- Install the current readers before committing the notice check. The pilot
-- requires them even if the next migration never starts. Keep this block in
-- sync with 20261227085244, which repairs previously recorded installations.
create or replace function public.get_request_contact_v3(p_request_id uuid, p_other_profile_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select messaging_private.request_contact_v2(p_request_id, p_other_profile_id);
$$;

create or replace function public.get_request_offer_page_v6(
  p_request_id uuid default null, p_limit integer default 20, p_offset integer default 0
)
returns table (
  id uuid, request_id uuid, offering_user_id uuid, status text, message text, created_at timestamptz,
  request_title text, request_status text, request_deadline_at timestamptz,
  helper_display_name text, helper_major text, helper_year smallint, helper_campus text,
  offer_round integer, request_offer_round integer, request_points integer,
  has_assignment_history boolean, helper_is_sfu_verified boolean
)
language sql security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select * from request_private.offer_page_v5(p_request_id, p_limit, p_offset);
$$;

-- Restore the legacy grants too if a previous staging run withheld them.
revoke all on function messaging_private.request_contact_v2(uuid,uuid),
  public.get_request_contact_v2(uuid,uuid), public.get_request_contact_v3(uuid,uuid),
  request_private.offer_page_v5(uuid,integer,integer),
  public.get_request_offer_page_v5(uuid,integer,integer), public.get_request_offer_page_v6(uuid,integer,integer)
  from public, anon, authenticated, service_role;
grant execute on function messaging_private.request_contact_v2(uuid,uuid),
  public.get_request_contact_v2(uuid,uuid), public.get_request_contact_v3(uuid,uuid),
  request_private.offer_page_v5(uuid,integer,integer),
  public.get_request_offer_page_v5(uuid,integer,integer), public.get_request_offer_page_v6(uuid,integer,integer)
  to authenticated;

notify pgrst, 'reload schema';
commit;
