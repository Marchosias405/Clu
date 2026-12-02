begin;
set local lock_timeout = '5s';

alter table public.points_ledger drop constraint points_ledger_kind_check,
  drop constraint points_ledger_check, drop constraint points_ledger_check1;
alter table public.points_ledger add constraint points_ledger_kind_check
  check (kind in ('starter_grant','balance_restored','request_sent','request_received','referral_reward')),
  add constraint points_ledger_check check (
    (kind='starter_grant' and amount=100 and request_id is null and offer_round is null)
    or (kind='balance_restored' and amount>=0 and request_id is null and offer_round is null)
    or (kind='referral_reward' and amount=50 and request_id is null and offer_round is null)
    or (kind='request_sent' and amount<0 and offer_round>0)
    or (kind='request_received' and amount>0 and offer_round>0)),
  add constraint points_ledger_check1 check (kind not in ('request_sent','request_received') or offer_round is not null);

create table points_private.referral_codes (
  owner_id uuid primary key references public.profiles(id) on delete cascade,
  code text not null unique default upper(encode(extensions.gen_random_bytes(8),'hex'))
);
create table points_private.pending_referrals (
  newcomer_id uuid primary key references auth.users(id) on delete cascade,
  inviter_id uuid not null references public.profiles(id) on delete cascade,
  check (inviter_id <> newcomer_id)
);
create index pending_referrals_inviter_idx on points_private.pending_referrals(inviter_id);
alter table points_private.referral_codes enable row level security;
alter table points_private.pending_referrals enable row level security;
revoke all on points_private.referral_codes, points_private.pending_referrals from public, anon, authenticated, service_role;

create function points_private.eligible_inviter(p_id uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists (select 1 from public.profiles p join auth.users u on u.id=p.id
    where p.id=p_id and u.email_confirmed_at is not null and u.deleted_at is null
      and not coalesce(u.is_anonymous,false) and p.deleted_at is null
      and (u.banned_until is null or u.banned_until<=now()) and safety_private.account_allowed_for(p.id));
$$;
revoke all on function points_private.eligible_inviter(uuid) from public,anon,authenticated,service_role;

create function request_private.my_referral_code() returns text
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); result text;
begin
  if not points_private.eligible_inviter(actor) then
    raise exception 'A verified account is required to invite friends' using errcode='42501';
  end if;
  insert into points_private.referral_codes(owner_id) values(actor) on conflict(owner_id) do nothing;
  select code into strict result from points_private.referral_codes where owner_id=actor;
  return result;
end $$;
create function public.get_my_referral_code() returns text
language plpgsql security invoker set search_path='' as $$
begin
  perform safety_private.check_account_access();
  return request_private.my_referral_code();
end $$;
revoke all on function request_private.my_referral_code(), public.get_my_referral_code() from public,anon,authenticated,service_role;
grant execute on function request_private.my_referral_code(), public.get_my_referral_code() to authenticated;

-- Snapshot the invitation only on account creation. Later edits to user metadata
-- never change attribution. This trigger runs before on_auth_user_created, which
-- can create the verified student's wallet immediately for confirmed signups.
create function points_private.capture_signup_referral() returns trigger
language plpgsql security definer set search_path='' as $$
declare invite text:=upper(btrim(new.raw_user_meta_data->>'clu_referral_code')); inviter uuid;
begin
  if nullif(invite,'') is null then return new; end if;
  select owner_id into inviter from points_private.referral_codes where code=invite;
  if inviter is null or inviter=new.id or not points_private.eligible_inviter(inviter) then
    raise exception 'Invalid invitation code' using errcode='22023';
  end if;
  insert into points_private.pending_referrals values(new.id,inviter);
  return new;
end $$;
create trigger capture_signup_referral after insert on auth.users
for each row execute function points_private.capture_signup_referral();

-- A starter grant is emitted once per newly verified email by the existing
-- wallet initializer. Restored balances and repeat confirmations do not qualify.
create function points_private.credit_verified_referral() returns trigger
language plpgsql security definer set search_path='' as $$
declare inviter uuid;
begin
  delete from points_private.pending_referrals where newcomer_id=new.profile_id returning inviter_id into inviter;
  if inviter is not null and points_private.eligible_inviter(inviter) then
    update public.points_wallets set balance=balance+50, updated_at=clock_timestamp() where profile_id=inviter;
    if found then
      insert into public.points_ledger(profile_id,kind,amount) values(inviter,'referral_reward',50);
    end if;
  end if;
  return new;
end $$;
create trigger credit_verified_referral after insert on public.points_ledger
for each row when (new.kind='starter_grant') execute function points_private.credit_verified_referral();

-- Returning accounts can verify without a starter grant. Discard any pending
-- attribution after the existing wallet triggers have handled that verification.
create function points_private.finish_signup_referral() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from points_private.pending_referrals where newcomer_id=new.id;
  return new;
end $$;
create trigger zz_finish_signup_referral after insert or update of email_confirmed_at,deleted_at on auth.users
for each row when (new.email_confirmed_at is not null or new.deleted_at is not null)
execute function points_private.finish_signup_referral();
revoke all on function points_private.capture_signup_referral(),points_private.credit_verified_referral(),
  points_private.finish_signup_referral() from public,anon,authenticated,service_role;

-- Caller-bound keyset paging uses the existing (profile_id, created_at, id) index.
create function public.get_my_points_history(p_before_time timestamptz default null,p_before_id uuid default null)
returns table(id uuid, kind text, amount bigint, created_at timestamptz, request_id uuid)
language plpgsql stable security invoker set search_path='' as $$
begin
  perform safety_private.check_account_access();
  return query
  select l.id,l.kind,l.amount,l.created_at,l.request_id from public.points_ledger l
  where l.profile_id=(select auth.uid()) and l.created_at>=now()-interval '6 months'
    and l.created_at<=now()
    and ((p_before_time is null and p_before_id is null) or (l.created_at,l.id)<(p_before_time,p_before_id))
  order by l.created_at desc,l.id desc limit 26;
end $$;
revoke all on function public.get_my_points_history(timestamptz,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_my_points_history(timestamptz,uuid) to authenticated;
commit;
