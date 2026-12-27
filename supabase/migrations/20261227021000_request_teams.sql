-- A team is opt-in at first selection. Existing accepted requests remain closed
-- with exactly their original reservation and single-helper completion contract.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '45s';

alter table public.requests
  add column team_revision integer check (team_revision > 0),
  add column selected_helper_count integer check (selected_helper_count >= 0);
alter table public.request_point_reservations
  add column team_round integer check (team_round > 0 and team_round <= offer_round),
  add column returned_to_pool boolean not null default false check (not returned_to_pool or status='released');

-- One offer per student already exists. Keep the same guarantee on active
-- reservations, while allowing separate students to help on a single job.
create unique index request_team_active_helper on public.request_point_reservations(request_id,helper_id)
  where status='reserved';
create index request_team_selected on public.request_offers(request_id,offering_user_id) where status='accepted';
drop index public.request_offers_one_accepted_idx;

-- Counts of pending offers are only for the poster. Preserve caller RLS,
-- including blocks and hidden offers. The public count never includes identities.
create function public.my_pending_offer_counts(p_ids uuid[])
returns table(request_id uuid,pending_count integer) language sql stable security invoker set search_path='' as $$
  select safety_private.check_account_access();
  select r.id, count(o.id)::integer from public.requests r
  left join public.request_offers o on o.request_id=r.id and o.status='pending' and o.offer_round=r.offer_round
  where r.owner_id=auth.uid() and r.id=any(p_ids) and cardinality(p_ids)<=20
  group by r.id;
$$;
revoke all on function public.my_pending_offer_counts(uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.my_pending_offer_counts(uuid[]) to authenticated;

-- After locking the parent, cancel or settle the entire versioned roster.
-- No direct client access. Shared by the owner and the moderation path.
create function request_private.finish_team(r public.requests, pay boolean)
returns void language plpgsql security invoker set search_path='' as $$
declare
  n integer;
  total bigint;
begin
  select count(*) into n from public.request_point_reservations pr
  join public.request_offers o on o.request_id=pr.request_id and o.offering_user_id=pr.helper_id
    and o.status='accepted' and o.offer_round=r.offer_round
  where pr.request_id=r.id and pr.team_round=r.offer_round and pr.poster_id=r.owner_id
    and pr.status='reserved' and pr.amount=r.points;
  if n<1 or n is distinct from r.selected_helper_count or n<>(
    select count(*) from public.request_point_reservations where request_id=r.id and status='reserved'
  ) or n<>(select count(*) from public.request_offers where request_id=r.id and status='accepted') then
    raise exception 'Refresh the selected helpers' using errcode='P0003';
  end if;
  total:=r.points::bigint*n;
  if pay then
    -- Use a global order even for overlapping teams and reciprocal requests.
    perform w.profile_id from public.points_wallets w where w.profile_id=r.owner_id or w.profile_id in (
      select helper_id from public.request_point_reservations where request_id=r.id and status='reserved'
    ) order by w.profile_id for update;
    update public.points_wallets w set balance=w.balance+pr.amount,updated_at=clock_timestamp()
      from public.request_point_reservations pr where pr.request_id=r.id and pr.status='reserved'
        and pr.helper_id=w.profile_id;
    get diagnostics n=row_count;
    if n<>r.selected_helper_count then raise exception 'Missing helper wallet' using errcode='P0003'; end if;
    insert into public.points_ledger(profile_id,kind,amount,request_id,offer_round)
      select x.id,x.kind,x.amount,r.id,pr.offer_round
      from public.request_point_reservations pr
      cross join lateral (values (pr.poster_id,'request_sent',-pr.amount),
        (pr.helper_id,'request_received',pr.amount)) x(id,kind,amount)
      where pr.request_id=r.id and pr.status='reserved';
  end if;
  update public.points_wallets set reserved=reserved-total,
    balance=balance-case when pay then total else 0 end,updated_at=clock_timestamp()
  where profile_id=r.owner_id and reserved>=total;
  if not found then raise exception 'Missing reservation' using errcode='P0003'; end if;
  update public.request_point_reservations set status=case when pay then 'settled' else 'released' end,
    settled_at=case when pay then clock_timestamp() end,released_at=case when not pay then clock_timestamp() end
  where request_id=r.id and status='reserved';
end $$;
revoke all on function request_private.finish_team(public.requests,boolean) from public,anon,authenticated,service_role;

create function request_private.change_team(
  p_request_id uuid,p_action text,p_expected_round integer,p_expected_points integer,p_expected_revision integer,
  p_offer_id uuid,p_replace_id uuid
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  r public.requests;
  incoming public.request_offers;
  outgoing public.request_offers;
  adding boolean:=p_action in ('add','replace');
  removing boolean:=p_action in ('remove','leave','replace');
  n integer;
  slot integer;
  next_status text;
begin
  if actor is null or not mfa_private.session_allowed() then
    raise exception 'Sign in to continue' using errcode='42501';
  end if;
  perform safety_private.check_account_access();
  if p_action is null or p_action not in ('add','replace','remove','leave','complete','cancel')
    or ((p_action='replace') <> (p_replace_id is not null))
    or ((adding or removing) <> (p_offer_id is not null)) then
    raise exception 'Invalid team action' using errcode='22023';
  end if;
  select * into r from public.requests where id=p_request_id and moderation_removed_at is null
    and (case when p_action='leave' then exists(
      select 1 from public.request_offers o where o.request_id=p_request_id
        and o.offering_user_id=actor and o.status='accepted' and coalesce(o.reoffer_id,o.id)=p_offer_id
    ) else owner_id=actor end) for update;
  if not found then raise exception 'Request unavailable' using errcode='42501'; end if;
  if r.offer_round is distinct from p_expected_round or r.points is distinct from p_expected_points
    or coalesce(r.team_revision,0) is distinct from p_expected_revision
    or not ((r.status='accepted' and r.team_revision is not null)
      or (r.status='open' and r.team_revision is null and p_action='add')) then
    raise exception 'Refresh the request and selected helpers' using errcode='22023';
  end if;

  if p_action in ('complete','cancel') then
    perform request_private.finish_team(r,p_action='complete');
    update public.requests set status=case when p_action='complete' then 'completed' else 'cancelled' end,
      completed_at=case when p_action='complete' then clock_timestamp() end,
      cancelled_at=case when p_action='cancel' then clock_timestamp() end,
      team_revision=r.team_revision+1,updated_at=clock_timestamp(),
      selected_helper_count=case when p_action='complete' then r.selected_helper_count else 0 end
    where id=r.id;
    update public.request_offers set status='rejected',decided_at=clock_timestamp(),updated_at=clock_timestamp()
    where request_id=r.id and (status='pending' or (p_action='cancel' and status='accepted'));
    return r.id;
  end if;
  n:=coalesce(r.selected_helper_count,0);
  -- Each reservation gets its own immutable assignment key for ledger, chats
  -- and ratings. Every pending offer continues to refer to the same terms.
  select greatest(r.offer_round,coalesce(max(offer_round),0)+1) into slot
    from public.request_point_reservations where request_id=r.id;

  if adding then
    select * into incoming from public.request_offers o where o.request_id=r.id and o.offer_round=r.offer_round
      and coalesce(o.reoffer_id,o.id)=p_offer_id and o.status='pending' and o.offering_user_id<>actor for update;
    if not found then raise exception 'Offer changed' using errcode='22023'; end if;
    perform safety_private.require_unblocked_peer(incoming.offering_user_id);
    perform 1 from public.profiles where id=incoming.offering_user_id for share;
    if not safety_private.active_student(incoming.offering_user_id) or not safety_private.active_student(actor)
      or r.deadline_at<=clock_timestamp() then
      raise exception 'Offer unavailable' using errcode='22023';
    end if;
  end if;

  if removing then
    select * into outgoing from public.request_offers o where o.request_id=r.id and o.offer_round=r.offer_round
      and coalesce(o.reoffer_id,o.id)=coalesce(p_replace_id,p_offer_id) and o.status='accepted'
      and (p_action<>'leave' or o.offering_user_id=actor) for update;
    if not found then raise exception 'Helper changed' using errcode='22023'; end if;
    update public.request_point_reservations set status='released',released_at=clock_timestamp(),
      returned_to_pool=p_action<>'leave',helper_cancelled_at=case when p_action='leave' then clock_timestamp() end
      where request_id=r.id and team_round=r.offer_round and helper_id=outgoing.offering_user_id
        and poster_id=r.owner_id and amount=r.points and status='reserved';
    if not found then raise exception 'Missing reservation' using errcode='P0003'; end if;
    -- Rotate the decision id so an earlier approval cannot reselect a replacement.
    update public.request_offers set status=case when p_action='leave' then 'withdrawn' else 'pending' end,
      decided_at=null,withdrawn_at=case when p_action='leave' then clock_timestamp() end,
      reoffer_id=gen_random_uuid(),updated_at=clock_timestamp() where id=outgoing.id;
    n:=n-1;
  end if;
  if adding and removing then
    perform 1 from public.points_wallets where profile_id=r.owner_id
      and reserved>=r.selected_helper_count::bigint*r.points for update;
    if not found then raise exception 'Missing reservation' using errcode='P0003'; end if;
  elsif adding then
    update public.points_wallets set reserved=reserved+r.points,updated_at=clock_timestamp()
      where profile_id=actor and balance-reserved>=r.points;
    if not found then raise exception 'Not enough available points' using errcode='P0002'; end if;
  elsif removing and not adding then
    update public.points_wallets set reserved=reserved-r.points,updated_at=clock_timestamp()
      where profile_id=r.owner_id and reserved>=r.points;
    if not found then raise exception 'Missing reservation' using errcode='P0003'; end if;
  end if;
  if adding then
    if r.deadline_at<=clock_timestamp() then raise exception 'Offer expired' using errcode='22023'; end if;
    insert into public.request_point_reservations(request_id,offer_round,poster_id,helper_id,amount,team_round)
      values(r.id,slot,r.owner_id,incoming.offering_user_id,r.points,r.offer_round);
    update public.request_offers set status='accepted',decided_at=clock_timestamp(),updated_at=clock_timestamp()
      where id=incoming.id;
    n:=n+1;
  end if;
  if n=0 then
    -- Invalidate older decisions without discarding pending offers on unchanged terms.
    next_status:=case when r.deadline_at>clock_timestamp() then 'open' else 'expired' end;
    update public.requests set status=next_status,accepted_at=null,team_revision=null,selected_helper_count=null,
      offer_round=slot,updated_at=clock_timestamp() where id=r.id;
    update public.request_offers set offer_round=slot,updated_at=clock_timestamp()
      where request_id=r.id and offer_round=r.offer_round and status='pending';
  else
    update public.requests set status='accepted',accepted_at=coalesce(r.accepted_at,clock_timestamp()),
      team_revision=coalesce(r.team_revision,0)+1,selected_helper_count=n,updated_at=clock_timestamp() where id=r.id;
  end if;
  return r.id;
end $$;

create function public.change_request_team(
  p_request_id uuid,p_action text,p_expected_round integer,p_expected_points integer,p_expected_revision integer,
  p_offer_id uuid default null,p_replace_id uuid default null
) returns uuid language sql security invoker set search_path='' as $$
  select safety_private.check_account_access();
  select request_private.change_team(p_request_id,p_action,p_expected_round,p_expected_points,
    p_expected_revision,p_offer_id,p_replace_id);
$$;
revoke all on function request_private.change_team(uuid,text,integer,integer,integer,uuid,uuid),
  public.change_request_team(uuid,text,integer,integer,integer,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function request_private.change_team(uuid,text,integer,integer,integer,uuid,uuid),
  public.change_request_team(uuid,text,integer,integer,integer,uuid,uuid) to authenticated;

-- Restrictive MFA, block, removal and suspension policies still apply.
alter policy requests_read on public.requests using (
  owner_id = (select auth.uid()) or (
    (status='open' or (status='accepted' and team_revision is not null))
    and deadline_at>statement_timestamp())
  or request_private.is_accepted_helper(id) or request_private.has_request_assignment(id)
);

-- Existing contracts retain their permissions, signatures and readiness checks.

-- Old clients can still settle the jobs they started. They cannot settle just
-- one reservation, release a replacement, or reopen a team behind its owner.

CREATE OR REPLACE FUNCTION request_private.complete_request(p_request_id uuid, p_expected_round integer)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_user uuid:=auth.uid(); v_request public.requests; v_reservation public.request_point_reservations;
 v_helper uuid; v_wallet_count integer;
begin
 if v_user is null then raise exception 'Authentication required' using errcode='42501'; end if;
 select * into v_request from public.requests where id=p_request_id and owner_id=v_user for update;
 if not found then raise exception 'Request unavailable' using errcode='42501'; end if;
  if v_request.team_revision is not null then
    raise exception 'Refresh to manage all selected helpers' using errcode='22023';
  end if;
 if p_expected_round is null or p_expected_round<>v_request.offer_round then
   raise exception 'Request has changed; refresh before confirming completion' using errcode='22023'; end if;
 if v_request.status='completed' then return p_request_id; end if;
 if v_request.status<>'accepted' then raise exception 'Only accepted requests can be completed' using errcode='22023'; end if;
 select offering_user_id into v_helper from public.request_offers
 where request_id=p_request_id and offer_round=v_request.offer_round and status='accepted';
 select * into v_reservation from public.request_point_reservations
 where request_id=p_request_id and offer_round=v_request.offer_round for update;
 if not found or v_helper is null or v_reservation.status<>'reserved'
   or v_reservation.poster_id<>v_user or v_reservation.helper_id<>v_helper or v_reservation.amount<>v_request.points then
   raise exception 'No reserved points for this acceptance; reopen and accept a fresh offer first' using errcode='P0003'; end if;
 -- Parent first, then wallet IDs in a global order. Reciprocal requests can
 -- complete simultaneously without each participant locking the other's wallet.
 perform profile_id from public.points_wallets where profile_id in (v_user,v_helper) order by profile_id for update;
 get diagnostics v_wallet_count=row_count;
 if v_wallet_count<>2 then raise exception 'Points wallets are unavailable' using errcode='P0003'; end if;
 update public.points_wallets set balance=balance-v_reservation.amount,reserved=reserved-v_reservation.amount,updated_at=clock_timestamp()
 where profile_id=v_user and reserved>=v_reservation.amount;
 if not found then raise exception 'Points reservation is unavailable' using errcode='P0003'; end if;
 update public.points_wallets set balance=balance+v_reservation.amount,updated_at=clock_timestamp() where profile_id=v_helper;
 insert into public.points_ledger(profile_id,kind,amount,request_id,offer_round)
 values(v_user,'request_sent',-v_reservation.amount,p_request_id,v_request.offer_round),
       (v_helper,'request_received',v_reservation.amount,p_request_id,v_request.offer_round);
 update public.request_point_reservations set status='settled',settled_at=clock_timestamp()
 where request_id=p_request_id and offer_round=v_request.offer_round;
 update public.requests set status='completed',completed_at=clock_timestamp(),updated_at=clock_timestamp() where id=p_request_id;
 return p_request_id;
end $function$;

CREATE OR REPLACE FUNCTION request_private.cancel_accepted_help(p_request_id uuid, p_expected_round integer)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := auth.uid();
  v_request public.requests;
  v_reservation public.request_point_reservations;
  v_offer_id uuid;
  v_now timestamptz;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_expected_round is null or p_expected_round < 1 then
    raise exception 'Invalid offer round' using errcode = '22023';
  end if;
  -- Parent first, then reservation, then the poster wallet. Completion,
  -- reopening, cancellation and the active-request guard use this same order.
  select r.* into v_request from public.requests r
  where r.id = p_request_id and exists (
    select 1 from public.request_point_reservations pr
    where pr.request_id = r.id and pr.offer_round = p_expected_round
      and pr.helper_id = v_user
  ) for update;
  if not found then
    raise exception 'Accepted help unavailable' using errcode = '42501';
  end if;
  if v_request.team_revision is not null then
    raise exception 'Refresh to manage all selected helpers' using errcode='22023';
  end if;
  select * into v_reservation from public.request_point_reservations
  where request_id = p_request_id and offer_round = p_expected_round for update;
  if not found or v_reservation.helper_id <> v_user
    or v_reservation.poster_id <> v_request.owner_id then
    raise exception 'Points reservation is unavailable' using errcode = 'P0003';
  end if;
  -- A lost-response retry identifies this exact cancelled assignment, not the
  -- mutable offer row or a later round which might already have a new helper.
  if v_reservation.helper_cancelled_at is not null then return p_request_id; end if;
  if v_request.offer_round <> p_expected_round or v_request.status <> 'accepted' then
    raise exception 'Request has changed; refresh before cancelling help' using errcode = '22023';
  end if;
  select id into v_offer_id from public.request_offers
  where request_id = p_request_id and offer_round = p_expected_round
    and offering_user_id = v_user and status = 'accepted';
  if v_offer_id is null or v_reservation.status <> 'reserved'
    or v_reservation.amount <> v_request.points then
    raise exception 'Points reservation is unavailable' using errcode = 'P0003';
  end if;
  update public.points_wallets
  set reserved = reserved - v_reservation.amount, updated_at = clock_timestamp()
  where profile_id = v_reservation.poster_id and reserved >= v_reservation.amount;
  if not found then
    raise exception 'Points reservation is unavailable' using errcode = 'P0003';
  end if;
  v_now := clock_timestamp();
  update public.request_point_reservations
  set status = 'released', released_at = v_now, helper_cancelled_at = v_now
  where request_id = p_request_id and offer_round = p_expected_round;
  -- Preserve the poster's deadline. An elapsed deadline closes the request
  -- instead of inventing a new commitment on the poster's behalf.
  update public.requests
  set status = case when deadline_at > v_now then 'open' else 'expired' end,
    offer_round = offer_round + 1, accepted_at = null, updated_at = v_now
  where id = p_request_id;
  update public.request_offers
  set status = 'withdrawn', decided_at = null, withdrawn_at = v_now, updated_at = v_now
  where id = v_offer_id;
  update public.request_offers
  set status = 'rejected', decided_at = v_now, updated_at = v_now
  where request_id = p_request_id and status = 'pending';
  -- No balance or ledger transfer occurs for cancelled work.
  return p_request_id;
end $function$;

CREATE OR REPLACE FUNCTION request_private.reopen_request(p_request_id uuid, p_expected_round integer, p_deadline timestamp with time zone)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_request public.requests; v_user uuid:=auth.uid(); v_reservation public.request_point_reservations;
begin
 if v_user is null then raise exception 'Authentication required' using errcode='42501'; end if;
 select * into v_request from public.requests where id=p_request_id and owner_id=v_user for update;
 if not found then raise exception 'Request unavailable' using errcode='42501'; end if;
  if v_request.team_revision is not null then
    raise exception 'Refresh to manage all selected helpers' using errcode='22023';
  end if;
 if p_expected_round is null or p_expected_round<1 then raise exception 'Invalid offer round' using errcode='22023'; end if;
 if v_request.status='open' and v_request.deadline_at<=clock_timestamp() then
   raise exception 'Expired requests cannot be reopened' using errcode='22023'; end if;
 if v_request.offer_round<>p_expected_round then
   if v_request.offer_round=p_expected_round+1 and v_request.status='open' and v_request.deadline_at=p_deadline then return p_request_id; end if;
   raise exception 'Request has changed; refresh before reopening' using errcode='22023';
 end if;
 if v_request.status not in ('open','accepted') then raise exception 'Only open or accepted requests can be reopened' using errcode='22023'; end if;
 if p_deadline is null or not isfinite(p_deadline) or p_deadline<=clock_timestamp() then
   raise exception 'Choose a future deadline' using errcode='22023'; end if;
 select * into v_reservation from public.request_point_reservations
 where request_id=p_request_id and offer_round=v_request.offer_round for update;
 if found then
   if v_request.status<>'accepted' or v_reservation.status<>'reserved' or v_reservation.poster_id<>v_user then
     raise exception 'Points reservation is unavailable' using errcode='P0003'; end if;
   update public.points_wallets set reserved=reserved-v_reservation.amount,updated_at=clock_timestamp()
   where profile_id=v_user and reserved>=v_reservation.amount;
   if not found then raise exception 'Points reservation is unavailable' using errcode='P0003'; end if;
   update public.request_point_reservations set status='released',released_at=clock_timestamp()
   where request_id=p_request_id and offer_round=v_request.offer_round;
 end if;
 -- Existing accepted work without a reservation may reopen safely. No retroactive
 -- charge is created; its next acceptance must reserve available points normally.
 update public.requests set status='open',offer_round=offer_round+1,accepted_at=null,deadline_at=p_deadline,updated_at=clock_timestamp()
 where id=p_request_id;
 update public.request_offers set status='rejected',decided_at=clock_timestamp(),updated_at=clock_timestamp()
 where request_id=p_request_id and status in ('pending','accepted');
 return p_request_id;
end $function$;

CREATE OR REPLACE FUNCTION request_private.cancel_request_for_round(p_request_id uuid, p_expected_round integer, p_expected_status text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid:=auth.uid(); v_request public.requests;
  v_reservation public.request_point_reservations; v_helper uuid;
begin
  if v_user is null then raise exception 'Authentication required' using errcode='42501'; end if;
  select * into v_request from public.requests
  where id=p_request_id and owner_id=v_user for update;
  if not found then raise exception 'Request unavailable' using errcode='42501'; end if;
  if v_request.team_revision is not null then
    raise exception 'Refresh to manage all selected helpers' using errcode='22023';
  end if;
  if p_expected_round is null or p_expected_round<>v_request.offer_round
    or p_expected_status is null or p_expected_status not in ('open','accepted') then
    raise exception 'Request has changed; refresh before cancelling' using errcode='22023';
  end if;
  -- A retry after successful cancellation must not release or notify twice.
  if v_request.status='cancelled' then return p_request_id; end if;
  if v_request.status<>p_expected_status then
    raise exception 'Request has changed; refresh before cancelling' using errcode='22023';
  end if;
  if v_request.status='open' and v_request.deadline_at<=clock_timestamp() then
    raise exception 'This request has expired; archive it instead' using errcode='22023';
  end if;

  -- All lifecycle mutations lock the parent before reservation and wallet rows.
  -- Cancelling accepted work releases the hold; neither balance nor ledger moves.
  select * into v_reservation from public.request_point_reservations
  where request_id=p_request_id and offer_round=v_request.offer_round for update;
  if found then
    select offering_user_id into v_helper from public.request_offers
    where request_id=p_request_id and offer_round=v_request.offer_round and status='accepted';
    if v_request.status<>'accepted' or v_reservation.status<>'reserved'
      or v_reservation.poster_id<>v_user or v_reservation.amount<>v_request.points
      or v_helper is null or v_reservation.helper_id<>v_helper then
      raise exception 'Points reservation is unavailable' using errcode='P0003';
    end if;
    update public.points_wallets
    set reserved=reserved-v_reservation.amount,updated_at=clock_timestamp()
    where profile_id=v_user and reserved>=v_reservation.amount;
    if not found then raise exception 'Points reservation is unavailable' using errcode='P0003'; end if;
    update public.request_point_reservations
    set status='released',released_at=clock_timestamp()
    where request_id=p_request_id and offer_round=v_request.offer_round;
  end if;
  -- Accepted requests from before reservations existed may close without a
  -- reservation, matching reopening. Never invent a historical charge/refund.
  update public.requests
  set status='cancelled',cancelled_at=clock_timestamp(),updated_at=clock_timestamp()
  where id=p_request_id;
  -- The existing parent trigger settles pending offers; this also closes the
  -- accepted helper, preserving state history and its cancellation notification.
  update public.request_offers
  set status='rejected',decided_at=clock_timestamp(),updated_at=clock_timestamp()
  where request_id=p_request_id and offer_round=v_request.offer_round
    and status in ('pending','accepted');
  return p_request_id;
end $function$;

CREATE OR REPLACE FUNCTION safety_private.remove_request(p_request_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare req public.requests; hold public.request_point_reservations; helper uuid;
begin
  select * into req from public.requests where id=p_request_id for update;
  if not found or req.moderation_removed_at is not null then
    raise exception using errcode='PT409',message='Request already removed.';
  end if;
  if req.status='accepted' and req.team_revision is not null then
    perform request_private.finish_team(req,false);
  elsif req.status='accepted' then
    select * into hold from public.request_point_reservations
      where request_id=req.id and offer_round=req.offer_round for update;
    if found then
      select offering_user_id into helper from public.request_offers
        where request_id=req.id and offer_round=req.offer_round and status='accepted';
      if hold.status<>'reserved' or hold.poster_id<>req.owner_id or hold.amount<>req.points
        or helper is null or hold.helper_id<>helper then
        raise exception using errcode='PT409',message='Request settlement changed. Reload before acting.';
      end if;
      update public.points_wallets set reserved=reserved-hold.amount,updated_at=clock_timestamp()
        where profile_id=req.owner_id and reserved>=hold.amount;
      if not found then raise exception using errcode='PT409',message='Points reservation unavailable.'; end if;
      update public.request_point_reservations set status='released',released_at=clock_timestamp()
        where request_id=req.id and offer_round=req.offer_round;
    end if;
  end if;
  update public.requests set moderation_removed_at=clock_timestamp(),
    selected_helper_count=case when status='completed' then selected_helper_count else 0 end,
    status=case when status='completed' then status else 'cancelled' end,
    cancelled_at=case when status='completed' then cancelled_at else clock_timestamp() end,updated_at=clock_timestamp()
    where id=req.id;
  update public.request_offers set status='rejected',decided_at=clock_timestamp(),updated_at=clock_timestamp()
    where request_id=req.id and req.status<>'completed' and status in ('pending','accepted');
end $function$;

-- One version of the listing remains open until the deadline, completion or cancellation.

CREATE OR REPLACE FUNCTION public.get_request_feed(p_category text DEFAULT NULL::text, p_campus_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS SETOF public.requests
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  perform safety_private.check_account_access();
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;

  if p_limit is null or p_limit < 1 or p_limit > 50 or p_offset is null or p_offset < 0 then

    raise exception 'Invalid pagination' using errcode='22023'; end if;

  if p_category is not null and p_category not in ('delivery','pickup','event_help','study_help') then

    raise exception 'Invalid category' using errcode='22023'; end if;

  return query select r.* from public.requests r where (r.status='open' or (r.status='accepted' and r.team_revision is not null)) and r.deadline_at > statement_timestamp()
    and not safety_private.student_blocked(r.owner_id)

    and (p_category is null or r.category=p_category) and (p_campus_id is null or r.campus_id=p_campus_id)

    order by r.is_urgent desc,r.created_at desc,r.id desc limit p_limit offset p_offset;

end;
$function$;

CREATE OR REPLACE FUNCTION request_private.create_offer(p_request_id uuid, p_message text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_user uuid:=auth.uid(); v_request public.requests; v_id uuid;
begin
 if v_user is null or not exists(select 1 from public.profiles where id=v_user and onboarding_completed_at is not null) then
   raise exception 'Complete your profile first' using errcode='42501'; end if;
 select * into v_request from public.requests where id=p_request_id for update;
 if not found or v_request.owner_id=v_user then raise exception 'Request unavailable for offering' using errcode='42501'; end if;
 perform safety_private.require_unblocked_peer(v_request.owner_id);
 select id into v_id from public.request_offers where request_id=p_request_id and offering_user_id=v_user;
 if found then return v_id; end if;
 if not (v_request.status='open' or (v_request.status='accepted' and v_request.team_revision is not null)) or v_request.deadline_at<=clock_timestamp() then
   raise exception 'Request is no longer open' using errcode='22023'; end if;
 insert into public.request_offers(request_id,offering_user_id,message,offer_round)
 values(p_request_id,v_user,nullif(btrim(p_message),''),v_request.offer_round) returning id into v_id;
 return v_id;
end $function$;

CREATE OR REPLACE FUNCTION request_private.renew_offer(p_offer_id uuid, p_expected_round integer, p_message text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_user uuid:=auth.uid(); v_id uuid; v_request public.requests; v_offer public.request_offers;
begin
 if v_user is null or not exists(select 1 from public.profiles where id=v_user and onboarding_completed_at is not null) then
   raise exception 'Complete your profile first' using errcode='42501'; end if;
 select request_id into v_id from public.request_offers where id=p_offer_id and offering_user_id=v_user;
 if not found then raise exception 'Offer unavailable' using errcode='42501'; end if;
 select * into v_request from public.requests where id=v_id for update;
 select * into v_offer from public.request_offers where id=p_offer_id for update;
 if p_expected_round is null or p_expected_round<>v_request.offer_round then
   raise exception 'Request has changed; refresh before offering again' using errcode='22023'; end if;
 perform safety_private.require_unblocked_peer(v_request.owner_id);
 if v_offer.offer_round=v_request.offer_round then return p_offer_id; end if;
 if not (v_request.status='open' or (v_request.status='accepted' and v_request.team_revision is not null)) or v_request.deadline_at<=clock_timestamp() or v_offer.status not in ('rejected','withdrawn') then
   raise exception 'Request is not accepting a new offer' using errcode='22023'; end if;
 update public.request_offers set offer_round=v_request.offer_round,status='pending',message=nullif(btrim(p_message),''),
 decided_at=null,withdrawn_at=null,updated_at=clock_timestamp() where id=p_offer_id;
 return p_offer_id;
end $function$;

CREATE OR REPLACE FUNCTION request_private.reoffer_withdrawn_for_terms(p_offer_id uuid, p_expected_round integer, p_expected_points integer, p_message text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if v_offer.status <> 'withdrawn' or not (v_request.status='open' or (v_request.status='accepted' and v_request.team_revision is not null))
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
end $function$;

CREATE OR REPLACE FUNCTION request_private.decide_offer_core(p_offer_id uuid, p_action text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_user uuid:=auth.uid(); v_request_id uuid; v_request public.requests; v_offer public.request_offers;
begin
 if v_user is null then raise exception 'Authentication required' using errcode='42501'; end if;
 if p_action is null or p_action not in ('accepted','rejected','withdrawn') then
   raise exception 'Invalid offer action' using errcode='22023'; end if;
 select request_id into v_request_id from public.request_offers where id=p_offer_id;
 -- Every mutation locks parent first, then reads offer state after waiting.
 select * into v_request from public.requests where id=v_request_id for update;
 select * into v_offer from public.request_offers where id=p_offer_id for update;
 if not found or (p_action='withdrawn' and v_offer.offering_user_id<>v_user)
   or (p_action<>'withdrawn' and v_request.owner_id<>v_user) then
   raise exception 'Offer unavailable' using errcode='42501'; end if;
 -- A repeated acceptance must not reserve twice or charge historical acceptance.
 if v_offer.status=p_action then return p_offer_id; end if;
 if v_offer.status<>'pending' or (v_request.status<>'open' and not (v_request.status='accepted'
     and v_request.team_revision is not null and p_action in ('withdrawn','rejected'))) or v_request.deadline_at<=clock_timestamp() then
   raise exception 'Offer is no longer pending on an open request' using errcode='22023'; end if;
 if p_action='accepted' then
   perform safety_private.require_unblocked_peer(v_offer.offering_user_id);
   -- Enforcement and appeals lock this same profile before changing standing.
   -- Recheck in a fresh statement after waiting, before taking the wallet lock.
   perform 1 from public.profiles where id = v_offer.offering_user_id for share;
   if not safety_private.active_student(v_offer.offering_user_id) then
     raise exception 'Helper is not eligible' using errcode='22023'; end if;
   -- UPDATE rechecks available balance after waiting on another request's wallet
   -- lock, preventing two simultaneous acceptances from spending the same points.
   update public.points_wallets set reserved=reserved+v_request.points,updated_at=clock_timestamp()
   where profile_id=v_request.owner_id and balance-reserved>=v_request.points;
   if not found then raise exception 'Not enough available points to accept this helper' using errcode='P0002'; end if;
   insert into public.request_point_reservations(request_id,offer_round,poster_id,helper_id,amount)
   values(v_request.id,v_request.offer_round,v_request.owner_id,v_offer.offering_user_id,v_request.points);
   update public.requests set status='accepted',accepted_at=clock_timestamp(),updated_at=clock_timestamp() where id=v_request.id;
 end if;
 update public.request_offers set status=p_action,updated_at=clock_timestamp(),
 decided_at=case when p_action<>'withdrawn' then clock_timestamp() end,
 withdrawn_at=case when p_action='withdrawn' then clock_timestamp() end where id=p_offer_id;
 if p_action='accepted' then
   update public.request_offers set status='rejected',updated_at=clock_timestamp(),decided_at=clock_timestamp()
   where request_id=v_request.id and status='pending';
 end if;
 return p_offer_id;
end $function$;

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
    ((v_request.status='open' or (v_request.status='accepted' and v_request.team_revision is not null)) and v_request.deadline_at > statement_timestamp())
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

CREATE OR REPLACE FUNCTION safety_private.submit_report(p_operation_id uuid, p_target_type text, p_target_id uuid, p_reason text, p_details text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := auth.uid();
  v_details text := btrim(coalesce(p_details, ''));
  v_hash bytea;
  v_existing safety_private.reports%rowtype;
  v_target_profile uuid;
  v_request_id uuid;
  v_message_id uuid;
  v_course_review_id uuid;
  v_evidence jsonb;
  v_report_id uuid;
  v_created_at timestamptz;
begin
  -- Never trust a JWT subject without a live, eligible account behind it.
  if not safety_private.active_student(v_actor) then
    raise exception using errcode = '42501', message = 'Sign in with a completed student profile to report a concern.';
  end if;

  if p_operation_id is null or p_target_id is null
     or p_target_type is null or p_target_type not in ('student', 'request', 'message', 'course_review')
     or p_reason is null or p_reason not in ('harassment', 'scam', 'unsafe', 'spam', 'other')
     or char_length(v_details) > 2000
     or (p_reason = 'other' and char_length(v_details) < 10) then
    raise exception using errcode = '22023', message = 'Invalid safety report. Choose a reason, keep details within 2,000 characters, and include at least 10 characters for Other.';
  end if;

  v_hash := extensions.digest(jsonb_build_object(
    'target_type', p_target_type, 'target_id', p_target_id,
    'reason', p_reason, 'details', v_details
  )::text, 'sha256');

  -- One lock serializes both retries and the rolling quota for this reporter.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety-report:' || v_actor::text, 0));
  select * into v_existing from safety_private.reports
    where reporter_id = v_actor and operation_id = p_operation_id;
  if found then
    if v_existing.payload_hash <> v_hash then
      raise exception using errcode = '22023', message = 'This report attempt was already used for different details. Start a new report.';
    end if;
    return jsonb_build_object('report_id', v_existing.id, 'created_at', v_existing.created_at);
  end if;

  -- SECURITY DEFINER bypasses source RLS. These explicit predicates mirror
  -- source visibility plus previously established safety/contact relationships.
  -- Blocking must not prevent reporting a previously reachable student.
  if p_target_type = 'student' then
    select p.id, jsonb_build_object('display_name', p.display_name)
      into v_target_profile, v_evidence
      from public.profiles p
      where p.id = p_target_id and p.id <> v_actor
        and safety_private.student_safety_allowed(v_actor, p.id)
        and p.onboarding_completed_at is not null
        and p.display_name is not null
      for share;
  elsif p_target_type = 'request' then
    -- Serialize with block changes, then read visibility and evidence together.
    -- Exact receipt retries returned above do not recapture hidden evidence.
    -- Match offer acceptance's lock order: request first, student pair second.
    select r.owner_id into v_target_profile from public.requests r
      where r.id = p_target_id and r.owner_id <> v_actor for share;
    if found then
      perform safety_private.lock_pair(v_actor, v_target_profile);
    end if;
    select r.owner_id, r.id, jsonb_build_object(
      'title', r.title, 'description', r.description, 'category', r.category,
      'points', r.points, 'status', r.status
    ) into v_target_profile, v_request_id, v_evidence
      from public.requests r
      where r.id = p_target_id and r.owner_id <> v_actor
        and r.moderation_removed_at is null
        and (((r.status='open' or (r.status='accepted' and r.team_revision is not null)) and r.deadline_at > statement_timestamp()
              and not safety_private.student_blocked(r.owner_id))
          or request_private.is_accepted_helper(r.id)
          or request_private.has_request_assignment(r.id))
      for share;
  else
    select target.reported_profile_id, target.evidence into v_target_profile, v_evidence
      from safety_private.content_report_target(p_target_type, p_target_id, v_actor) target;
    -- Assignments preserve FOUND from the source lookup above.
    v_message_id := case when p_target_type = 'message' then p_target_id end;
    v_course_review_id := case when p_target_type = 'course_review' then p_target_id end;
  end if;
  if not found then
    -- Identical response for a missing, hidden, or self-owned target.
    raise exception using errcode = '42501', message = 'This report target is not available.';
  end if;

  if (select count(*) from safety_private.reports
      where reporter_id = v_actor and created_at >= clock_timestamp() - interval '24 hours') >= 10 then
    raise exception using errcode = '54000', message = 'You can submit up to 10 reports in 24 hours. Please try again later.';
  end if;

  insert into safety_private.reports (
    reporter_id, operation_id, target_type, reported_profile_id, request_id, message_id, course_review_id,
    reason, details, payload_hash, evidence
  ) values (
    v_actor, p_operation_id, p_target_type, v_target_profile, v_request_id, v_message_id, v_course_review_id,
    p_reason, v_details, v_hash, v_evidence
  ) returning id, created_at into v_report_id, v_created_at;
  return jsonb_build_object('report_id', v_report_id, 'created_at', v_created_at);
end;
$function$;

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
    order by case when p_request_id is not null and o.status='accepted' then 0
    when p_request_id is not null and o.status='pending' then 1 else 2 end, o.created_at desc, o.id desc limit p_limit offset p_offset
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
  where o.id = any(v_ids) and safety_private.offer_visible(o.request_id,o.offering_user_id) order by case when p_request_id is not null and o.status='accepted' then 0
    when p_request_id is not null and o.status='pending' then 1 else 2 end, o.created_at desc, o.id desc;
end $function$;

create or replace function notifications_private.copy_offer_event(p_event public.offer_notifications)
returns void language plpgsql security definer set search_path = '' as $$
declare v_kind text; v_title text; v_body text; v_deadline timestamptz;
begin
  if p_event.recipient_id = p_event.actor_id then return; end if;
  v_kind := case p_event.event_type
    when 'created' then 'offer_created' when 'accepted' then 'offer_accepted'
    when 'rejected' then 'offer_rejected' when 'withdrawn' then 'offer_withdrawn'
    when 'another_accepted' then 'another_helper_selected' else p_event.event_type end;
  v_title := case p_event.event_type
    when 'created' then 'New offer to help'
    when 'accepted' then 'Your offer was accepted'
    when 'rejected' then 'Offer update'
    when 'withdrawn' then 'A helper withdrew'
    when 'another_accepted' then 'Another helper was selected'
    when 'request_cancelled' then 'Request cancelled'
    when 'request_expired' then 'Request expired'
    when 'request_reopened' then 'Request reopened' end;
  v_body := case p_event.event_type
    when 'created' then 'Someone offered to help with your request. Open it to review the offer.'
    when 'accepted' then 'The poster accepted your offer. Open the request to see the arrangement.'
    when 'rejected' then 'The poster did not select your offer. Open the request for its latest status.'
    when 'withdrawn' then 'A helper withdrew from your request. Open it to review the latest status.'
    when 'another_accepted' then 'The poster selected another helper for this request.'
    when 'request_cancelled' then 'A request you offered to help with was cancelled.'
    when 'request_expired' then 'A request you offered to help with has expired.'
    when 'request_reopened' then 'The poster reopened this request. Review its current details and points before offering again.' end;
  -- Keep the existing wire type, block rules and push preferences. During a
  -- team change the parent is still accepted. A legacy reopen is already open.
  if p_event.event_type = 'request_reopened' then
    select deadline_at into v_deadline from public.requests
      where id = p_event.request_id and status = 'accepted' and team_revision is not null;
    if found then
      v_title := 'Your selection changed';
      v_body := case when v_deadline > clock_timestamp()
        then 'You are no longer selected and your offer is back on the list'
        else 'You are no longer selected and the offer deadline has passed' end;
    end if;
  elsif p_event.event_type = 'rejected' and exists (
    select 1 from public.requests where id = p_event.request_id and status = 'completed' and team_revision is not null
  ) then
    -- Students who were only waiting cannot open the closed request.
    v_body := 'The poster completed this request with other helpers';
  end if;
  insert into public.notifications(recipient_id,actor_id,event_type,title,body,
    request_id,offer_id,navigation_key,source_event_key,created_at)
  values(p_event.recipient_id,p_event.actor_id,v_kind,v_title,v_body,
    p_event.request_id,p_event.offer_id,'request_details','offer:' || p_event.id::text,p_event.created_at)
  on conflict(recipient_id,source_event_key) do nothing;
end;
$$;
CREATE OR REPLACE FUNCTION request_private.offer_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_owner uuid; v_request_status text; v_round integer; v_kind text; v_recipient uuid;
 v_repeat public.offer_notifications;
 v_team boolean; v_selected integer; v_deadline timestamptz;
begin
 select owner_id,status,offer_round,team_revision is not null,selected_helper_count,deadline_at
   into v_owner,v_request_status,v_round,v_team,v_selected,v_deadline
   from public.requests where id=new.request_id;
 if tg_op='INSERT' then v_kind:='created'; v_recipient:=v_owner;
 elsif new.status is not distinct from old.status then return new;
 elsif new.status='pending' and old.status='accepted' then
   -- Removing the last helper after the deadline triggers a single expiry notice instead.
   if v_selected=1 and v_deadline<=clock_timestamp() then return new; end if;
   -- A poster returning an offer to the list is not an offer from the helper.
   v_kind:='request_reopened'; v_recipient:=new.offering_user_id;
 elsif new.status='pending' then v_kind:='created'; v_recipient:=v_owner;
 elsif new.status='withdrawn' then v_kind:='withdrawn'; v_recipient:=v_owner;
 else
   v_recipient:=new.offering_user_id;
   v_kind:=case when new.status='rejected' and v_request_status='cancelled' then 'request_cancelled'
     when new.status='rejected' and v_request_status='expired' then 'request_expired'
     when new.status='rejected' and v_request_status='open' and v_round>new.offer_round then 'request_reopened'
     when new.status='rejected' and v_request_status='accepted' and not v_team then 'another_accepted'
     else new.status end;
 end if;
 insert into public.offer_notifications(recipient_id,actor_id,request_id,offer_id,event_type,offer_round)
 values(v_recipient,case when v_request_status='expired' then null else auth.uid() end,new.request_id,new.id,v_kind,new.offer_round)
 on conflict(offer_id,offer_round,event_type,recipient_id) do nothing;
 -- The original event table intentionally stores one event per kind per round.
 -- A second legitimate transition has a new history entry. Notify once via
 -- the same private bridge without replacing the original event or its read state.
 -- Returning a helper to the pool rotates their action ID. Re-selection
 -- is a new decision even on the same terms. Unchanged states already
 -- returned above, so a retry cannot produce another notification.
 if not found and new.reoffer_id is not null
    and v_kind in ('created','withdrawn','accepted','request_reopened')
    and safety_private.notice_allowed(v_recipient,auth.uid(),
      case when v_kind='request_reopened' then v_kind else 'offer_'||v_kind end,new.request_id) then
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
end $function$;

CREATE OR REPLACE FUNCTION notifications_private.request_completed_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.status <> 'completed' or old.status = 'completed' then return new; end if;
  insert into public.notifications(recipient_id,actor_id,event_type,title,body,
    request_id,offer_id,navigation_key,source_event_key,created_at)
  select reservation.helper_id,new.owner_id,'request_completed','Request completed',
    'The poster confirmed completion and transferred your points. You can now rate this assignment.',
    new.id,offer.id,'request_details','completed:' || new.id::text || ':' || new.offer_round::text,
    coalesce(new.completed_at,clock_timestamp())
  from public.request_point_reservations reservation
  join public.request_offers offer on offer.request_id = reservation.request_id
    and offer.offer_round = coalesce(reservation.team_round,reservation.offer_round) and offer.offering_user_id = reservation.helper_id
    and offer.status = 'accepted'
  where reservation.request_id = new.id and coalesce(reservation.team_round,reservation.offer_round) = new.offer_round
    and reservation.status = 'settled' and reservation.poster_id = new.owner_id
  on conflict(recipient_id,source_event_key) do nothing;
  return new;
end;
$function$;

-- Returning someone to the list is not a completed or cancelled job. Do
-- not mint ratings from repeated selection changes. An actual cancellation
-- or completion keeps the original assignment-specific evidence.

CREATE OR REPLACE FUNCTION request_private.record_assignment_rating(p_request_id uuid, p_expected_round integer, p_score integer, p_individual boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    or (coalesce(v_reservation.team_round,p_expected_round) <> v_request.offer_round and (
      v_reservation.request_id is null or v_reservation.status <> 'released'
    )) then
    raise exception 'Request has changed; refresh before rating' using errcode = '22023';
  end if;
  if v_reservation.returned_to_pool then
    raise exception 'Offer returned to list' using errcode='22023';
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
      and coalesce(v_reservation.team_round,v_reservation.offer_round) = v_request.offer_round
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
end $function$;

CREATE OR REPLACE FUNCTION request_private.my_rating_contexts(p_request_id uuid, p_limit integer, p_offset integer)
 RETURNS SETOF jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  where r.id = p_request_id and not pr.returned_to_pool and v_user in (pr.poster_id, pr.helper_id)
    and (pr.status = 'released' or (pr.status = 'settled'
      and r.status = 'completed' and coalesce(pr.team_round,pr.offer_round) = r.offer_round))
  order by pr.offer_round desc limit p_limit offset p_offset;
end $function$;

notify pgrst, 'reload schema';
commit;
