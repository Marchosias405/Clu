begin;
set local lock_timeout = '5s';
lock table auth.users, public.profiles, public.points_wallets in share row exclusive mode;

-- The admission policy used to be deployed separately on some projects.
drop trigger if exists enforce_signup_email on auth.users;
drop function if exists account_private.enforce_signup_email();

create table account_private.sfu_memberships (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  mailbox bytea not null unique check (octet_length(mailbox)=32),
  via_login boolean not null
);
create table account_private.sfu_challenges (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  mailbox bytea not null,
  code_hash bytea not null,
  expires_at timestamptz not null,
  attempts smallint not null default 0
);
create table account_private.sfu_code_requests (
  actor uuid not null,
  mailbox bytea not null,
  sent_at timestamptz not null default clock_timestamp()
);
create index on account_private.sfu_code_requests (sent_at);
create index on account_private.sfu_code_requests (actor, sent_at);
create index on account_private.sfu_code_requests (mailbox, sent_at);
alter table account_private.sfu_memberships enable row level security;
alter table account_private.sfu_challenges enable row level security;
alter table account_private.sfu_code_requests enable row level security;
revoke all on account_private.sfu_memberships, account_private.sfu_challenges, account_private.sfu_code_requests
  from public, anon, authenticated, service_role;

create function account_private.sfu_mailbox(p_email text) returns boolean
language sql immutable strict parallel safe set search_path='' as $$
  select length(btrim(p_email)) <= 254 and btrim(p_email) collate "C" ~* '^[^+@[:space:]][^@[:space:]]*@sfu[.]ca$';
$$;
-- Plus tags identify delivery to the same mailbox. Ordinary SFU name aliases
-- are separate addresses, since only the university can map them to a person.
create function account_private.sfu_mailbox_key(p_email text) returns bytea
language sql stable strict security invoker set search_path='' as $$
  select points_private.email_fingerprint(split_part(split_part(btrim(p_email),'@',1),'+',1) || '@sfu.ca');
$$;
create function account_private.is_sfu_verified(p_id uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists (select 1 from account_private.sfu_memberships where profile_id=p_id);
$$;
create function account_private.my_sfu_status() returns boolean
language sql stable security definer set search_path='' as $$
  select account_private.is_sfu_verified(auth.uid()) and safety_private.account_allowed_for(auth.uid());
$$;
create function public.is_my_sfu_verified() returns boolean
language plpgsql stable security invoker set search_path='' as $$
begin
  perform safety_private.check_account_access();
  return account_private.my_sfu_status();
end;
$$;
revoke all on function account_private.sfu_mailbox(text), account_private.sfu_mailbox_key(text), account_private.is_sfu_verified(uuid),
  account_private.my_sfu_status(), public.is_my_sfu_verified() from public, anon, authenticated, service_role;
grant execute on function account_private.my_sfu_status(), public.is_my_sfu_verified() to authenticated;

-- Login-email confirmation counts only for an email identity. Social provider
-- assertions and mutable user_metadata never establish campus affiliation.
create function account_private.verified_login_mailbox(u auth.users) returns bytea
language sql stable security invoker set search_path='' as $$
  select case when u.email_confirmed_at is not null and u.deleted_at is null and not coalesce(u.is_anonymous,false)
    and account_private.sfu_mailbox(u.email)
    and (u.raw_app_meta_data->>'provider'='email' or
      (u.raw_app_meta_data->>'provider' is null and exists
        (select 1 from auth.identities i where i.user_id=u.id and i.provider='email')))
    then account_private.sfu_mailbox_key(u.email) end;
$$;
revoke all on function account_private.verified_login_mailbox(auth.users) from public, anon, authenticated, service_role;

-- Preserve past grants and all existing wallet balances. Existing confirmed SFU
-- email/password accounts immediately get the same access as new verified users.
insert into account_private.sfu_memberships(profile_id,mailbox,via_login)
select u.id, account_private.verified_login_mailbox(u), true from auth.users u
join public.profiles p on p.id=u.id and p.deleted_at is null
where account_private.verified_login_mailbox(u) is not null order by u.created_at, u.id
on conflict do nothing;

insert into points_private.starter_grant_claims(email_fingerprint)
select m.mailbox from account_private.sfu_memberships m
join points_private.wallet_initializations i using (profile_id)
on conflict do nothing;

create or replace function points_private.grant_starter_points(p_profile_id uuid) returns void
language plpgsql security invoker set search_path='' as $$
declare
  u auth.users; login_key bytea; campus_login bytea; campus_key bytea; new_claim bytea;
  restored points_private.returning_balances; already_initialized boolean;
begin
  select * into u from auth.users where id=p_profile_id;
  perform 1 from public.points_wallets where profile_id=p_profile_id for update;
  if not found then return; end if;
  campus_login:=account_private.verified_login_mailbox(u);
  delete from account_private.sfu_memberships where profile_id=p_profile_id and via_login
    and mailbox is distinct from campus_login;
  if u.email_confirmed_at is null or coalesce(u.is_anonymous,false) or u.deleted_at is not null
    or nullif(btrim(u.email),'') is null
    or not exists(select from public.profiles where id=p_profile_id and deleted_at is null) then return; end if;
  if campus_login is not null then
    insert into account_private.sfu_memberships values (p_profile_id,campus_login,true) on conflict do nothing;
  end if;
  login_key:=points_private.email_fingerprint(u.email);
  select mailbox into campus_key from account_private.sfu_memberships where profile_id=p_profile_id;
  select exists(select from points_private.wallet_initializations where profile_id=p_profile_id) into already_initialized;
  -- Restore unspent funds even for a personal login; they are not a new grant.
  delete from points_private.returning_balances where email_fingerprint=login_key returning * into restored;
  if found then
    update public.points_wallets set balance=balance+restored.balance,updated_at=clock_timestamp() where profile_id=p_profile_id;
    insert into public.points_ledger(profile_id,kind,amount) values(p_profile_id,'balance_restored',restored.balance);
    if exists(select from points_private.starter_grant_claims where email_fingerprint=login_key) then
      already_initialized:=true;
      insert into points_private.wallet_initializations values(p_profile_id) on conflict do nothing;
    end if;
  end if;
  if campus_key is null then return; end if;
  insert into points_private.starter_grant_claims(email_fingerprint) values(campus_key)
    on conflict do nothing returning email_fingerprint into new_claim;
  if not already_initialized and new_claim is not null then
    update public.points_wallets set balance=balance+100,updated_at=clock_timestamp() where profile_id=p_profile_id;
    insert into public.points_ledger(profile_id,kind,amount) values(p_profile_id,'starter_grant',100);
  end if;
  insert into points_private.wallet_initializations values(p_profile_id) on conflict do nothing;
  delete from points_private.pending_referrals where newcomer_id=p_profile_id;
end;
$$;
-- The ledger trigger pays an eligible inviter only on an actual new SFU grant.
-- A personal login's email confirmation now leaves the invitation pending.
drop trigger zz_finish_signup_referral on auth.users;
drop function points_private.finish_signup_referral();
create or replace function points_private.eligible_inviter(p_id uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select account_private.is_sfu_verified(p_id) and exists(select from auth.users u
    join public.profiles p on p.id=u.id where u.id=p_id and u.email_confirmed_at is not null
    and not coalesce(u.is_anonymous,false) and u.deleted_at is null and p.deleted_at is null
    and (u.banned_until is null or u.banned_until<=now()) and safety_private.account_allowed_for(p.id));
$$;

-- Some early confirmed students predate wallet initialization. Reconcile only
-- those missing it, after every existing eligible inviter has been backfilled.
select points_private.grant_starter_points(m.profile_id)
from account_private.sfu_memberships m
where not exists (select from points_private.wallet_initializations i where i.profile_id=m.profile_id);

create or replace function points_private.retain_deleted_balance(p_profile_id uuid) returns void
language plpgsql security invoker set search_path='' as $$
declare login_key bytea; wallet public.points_wallets; initialized boolean;
begin
  select points_private.email_fingerprint(email) into login_key from auth.users where id=p_profile_id
    and email_confirmed_at is not null and not coalesce(is_anonymous,false) and deleted_at is null and nullif(btrim(email),'') is not null;
  if not found then raise exception 'Verify your email before deleting your account.' using errcode='42501'; end if;
  select * into strict wallet from public.points_wallets where profile_id=p_profile_id for update;
  if wallet.reserved<>0 then raise exception 'Resolve reserved points before deleting.' using errcode='23514'; end if;
  select exists(select from points_private.wallet_initializations where profile_id=p_profile_id) into initialized;
  if initialized then
    insert into points_private.starter_grant_claims(email_fingerprint) values(login_key) on conflict do nothing;
  end if;
  insert into points_private.returning_balances(email_fingerprint,balance) values(login_key,wallet.balance)
    on conflict(email_fingerprint) do update set balance=points_private.returning_balances.balance+excluded.balance;
  delete from account_private.sfu_challenges where profile_id=p_profile_id;
  delete from account_private.sfu_memberships where profile_id=p_profile_id;
  delete from points_private.pending_referrals where newcomer_id=p_profile_id;
end;
$$;

create function account_private.issue_sfu_verification(p_user_id uuid,p_session_id uuid,p_email text) returns text
language plpgsql security definer set search_path='' as $$
declare address_key bytea; code text; issued_at timestamptz:=clock_timestamp();
begin
  if account_private.sfu_mailbox(p_email) is not true then
    raise exception using errcode='22023',message='Enter an SFU email address ending in @sfu.ca.';
  end if;
  perform 1 from auth.users u join auth.sessions s on s.user_id=u.id join public.profiles p on p.id=u.id
    where u.id=p_user_id and s.id=p_session_id and (s.not_after is null or s.not_after>issued_at)
    and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false) and u.deleted_at is null
    and (u.banned_until is null or u.banned_until<=issued_at) and p.deleted_at is null
    and safety_private.account_allowed_for(u.id) for update of u for share of s;
  if not found then raise exception using errcode='42501',message='Sign in to verify an SFU email.'; end if;
  address_key:=account_private.sfu_mailbox_key(p_email);
  perform pg_advisory_xact_lock(hashtextextended(encode(address_key,'hex'),9128));
  delete from account_private.sfu_code_requests where sent_at<=issued_at-interval '1 hour';
  if exists(select from account_private.sfu_code_requests where actor=p_user_id and sent_at>issued_at-interval '60 seconds')
      or (select count(*) from account_private.sfu_code_requests where actor=p_user_id)>=5 then
    raise exception using errcode='P0001',message='Please wait before requesting another verification code.';
  end if;
  if (select count(*) from account_private.sfu_code_requests where mailbox=address_key)>=5 then return null; end if;
  insert into account_private.sfu_code_requests values(p_user_id,address_key,issued_at);
  if exists(select from account_private.sfu_memberships where profile_id=p_user_id or mailbox=address_key) then return null; end if;
  code:=upper(encode(extensions.gen_random_bytes(5),'hex'));
  insert into account_private.sfu_challenges values(p_user_id,address_key,
    points_private.email_fingerprint(p_user_id::text||':'||code),issued_at+interval '10 minutes',0)
    on conflict(profile_id) do update set mailbox=excluded.mailbox,code_hash=excluded.code_hash,
      expires_at=excluded.expires_at,attempts=0;
  return code;
end;
$$;
create function public.issue_sfu_verification(p_user_id uuid,p_session_id uuid,p_email text) returns text
language sql security invoker set search_path='' as $$select account_private.issue_sfu_verification(p_user_id,p_session_id,p_email)$$;
revoke all on function public.issue_sfu_verification(uuid,uuid,text), account_private.issue_sfu_verification(uuid,uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function public.issue_sfu_verification(uuid,uuid,text), account_private.issue_sfu_verification(uuid,uuid,text) to service_role;

create function account_private.confirm_my_sfu_email(p_code text) returns boolean
language plpgsql security definer set search_path='' as $$
declare actor uuid:=safety_private.require_appeal_actor(); challenge account_private.sfu_challenges; linked uuid;
begin
  perform safety_private.check_account_access();
  perform 1 from auth.users where id=actor for update;
  select * into challenge from account_private.sfu_challenges where profile_id=actor for update;
  if not found or challenge.expires_at<=clock_timestamp() or challenge.attempts>=5 then return false; end if;
  if length(btrim(p_code)) is distinct from 10 or challenge.code_hash is distinct from
     points_private.email_fingerprint(actor::text||':'||upper(btrim(p_code))) then
    update account_private.sfu_challenges set attempts=attempts+1 where profile_id=actor;
    return false;
  end if;
  delete from account_private.sfu_challenges where profile_id=actor;
  insert into account_private.sfu_memberships values(actor,challenge.mailbox,false)
    on conflict do nothing returning profile_id into linked;
  if linked is null then return false; end if;
  perform points_private.grant_starter_points(actor);
  return true;
end;
$$;
create function public.confirm_my_sfu_email(p_code text) returns boolean
language plpgsql security invoker set search_path='' as $$
begin
  perform safety_private.check_account_access();
  return account_private.confirm_my_sfu_email(p_code);
end;
$$;
revoke all on function public.confirm_my_sfu_email(text), account_private.confirm_my_sfu_email(text) from public, anon, authenticated, service_role;
grant execute on function public.confirm_my_sfu_email(text), account_private.confirm_my_sfu_email(text) to authenticated;

create function account_private.attach_my_oauth_referral(p_code text) returns void
language plpgsql security definer set search_path='' as $$
declare actor uuid:=safety_private.require_appeal_actor(); inviter uuid; existing uuid;
begin
  perform safety_private.check_account_access();
  perform 1 from auth.users u join public.profiles p on p.id=u.id where u.id=actor
    and u.raw_app_meta_data->>'provider' in ('google','facebook') and p.onboarding_completed_at is null for update of u,p;
  if not found or account_private.is_sfu_verified(actor) then
    raise exception using errcode='42501',message='Enter a referral code during signup, before verifying with SFU.';
  end if;
  select owner_id into inviter from points_private.referral_codes where code=upper(btrim(p_code));
  if inviter is null or inviter=actor or not points_private.eligible_inviter(inviter) then
    raise exception using errcode='22023',message='Invalid invitation code';
  end if;
  select inviter_id into existing from points_private.pending_referrals where newcomer_id=actor;
  if found then
    if existing=inviter then return; end if;
    raise exception using errcode='22023',message='This account already has a referral.';
  end if;
  insert into points_private.pending_referrals values(actor,inviter);
end;
$$;
create function public.attach_my_oauth_referral(p_code text) returns void
language plpgsql security invoker set search_path='' as $$
begin
  perform safety_private.check_account_access();
  perform account_private.attach_my_oauth_referral(p_code);
end;
$$;
revoke all on function public.attach_my_oauth_referral(text), account_private.attach_my_oauth_referral(text) from public, anon, authenticated, service_role;
grant execute on function public.attach_my_oauth_referral(text), account_private.attach_my_oauth_referral(text) to authenticated;
notify pgrst, 'reload schema';
commit;
