begin;
set local lock_timeout = '5s';

-- Challenge every eligible address through the same delivery path. Only
-- confirm_my_sfu_email checks for a conflict, after verifying the code.
create or replace function account_private.issue_sfu_verification(p_user_id uuid,p_session_id uuid,p_email text) returns text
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
  if account_private.is_sfu_verified(p_user_id) then return 'already_verified'; end if;
  address_key:=account_private.sfu_mailbox_key(p_email);
  perform pg_advisory_xact_lock(hashtextextended(encode(address_key,'hex'),9128));
  delete from account_private.sfu_code_requests where sent_at<=issued_at-interval '1 hour';
  if exists(select from account_private.sfu_code_requests where actor=p_user_id and sent_at>issued_at-interval '60 seconds')
      or (select count(*) from account_private.sfu_code_requests where actor=p_user_id)>=5 then
    raise exception using errcode='P0001',message='Please wait before requesting another verification code.';
  end if;
  if (select count(*) from account_private.sfu_code_requests where mailbox=address_key)>=5 then return 'rate_limited'; end if;
  insert into account_private.sfu_code_requests values(p_user_id,address_key,issued_at);
  code:=upper(encode(extensions.gen_random_bytes(5),'hex'));
  insert into account_private.sfu_challenges values(p_user_id,address_key,
    points_private.email_fingerprint(p_user_id::text||':'||code),issued_at+interval '10 minutes',0)
    on conflict(profile_id) do update set mailbox=excluded.mailbox,code_hash=excluded.code_hash,
      expires_at=excluded.expires_at,attempts=0;
  return code;
end;
$$;

-- Owner-only repair for confirmed SFU login aliases that collided during
-- backfill. Support must first verify control of both accounts and obtain
-- consent to the chosen direction. Never call this from the application.
create function account_private.reconcile_sfu_login_claim(p_current_profile_id uuid, p_keep_profile_id uuid)
returns void language plpgsql security invoker set search_path='' as $$
declare address_key bytea;
begin
  -- Keep login emails, eligibility and membership stable with respect to
  -- signup, email changes, challenge confirmation and account removal.
  perform 1 from auth.users where id in (p_current_profile_id,p_keep_profile_id) order by id for update;
  perform 1 from public.profiles where id in (p_current_profile_id,p_keep_profile_id) order by id for update;
  select m.mailbox into address_key from account_private.sfu_memberships m
    where m.profile_id=p_current_profile_id and m.via_login for update;
  if address_key is null
    or exists(select from account_private.sfu_memberships where profile_id=p_keep_profile_id)
    or not exists(select from points_private.starter_grant_claims where email_fingerprint=address_key)
    or (select count(*) from auth.users u join public.profiles p on p.id=u.id
        where u.id in (p_current_profile_id,p_keep_profile_id) and p.deleted_at is null
          and (u.banned_until is null or u.banned_until<=clock_timestamp())
          and safety_private.account_allowed_for(u.id)
          and account_private.verified_login_mailbox(u)=address_key) <> 2 then
    raise exception using errcode='22023',message='Expected a current claim and two eligible SFU logins for the same mailbox.';
  end if;

  -- A single update keeps the mailbox unique and synchronizes both badges.
  -- Preserve the mailbox receipt, wallet balances and all ledger entries.
  update account_private.sfu_memberships set profile_id=p_keep_profile_id
    where profile_id=p_current_profile_id and mailbox=address_key;
  insert into points_private.wallet_initializations(profile_id) values(p_keep_profile_id) on conflict do nothing;
  delete from points_private.pending_referrals where newcomer_id=p_keep_profile_id;
  delete from account_private.sfu_challenges where profile_id in (p_current_profile_id,p_keep_profile_id);
end;
$$;
revoke all on function account_private.reconcile_sfu_login_claim(uuid,uuid) from public, anon, authenticated, service_role;

commit;
