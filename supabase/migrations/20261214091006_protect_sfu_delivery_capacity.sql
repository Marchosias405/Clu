begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Issue the challenge and charge the mailbox in one transaction before the
-- worker sends email. Losing a provider response cannot invalidate the email.
-- Keep one rollback snapshot on the active challenge so deleting or consuming
-- it also invalidates the snapshot. No plaintext codes or keys are stored.
alter table account_private.sfu_challenges
  add column delivery_id uuid,
  add column previous_id uuid,
  add column previous_mailbox bytea,
  add column previous_hash bytea,
  add column previous_expiry timestamptz,
  add column previous_attempts smallint;
alter table account_private.sfu_code_requests
  add column delivery_id uuid,
  add column rejected boolean not null default false,
  add column inbox_key_hash bytea,
  add column owner_retry boolean not null default false;
create unique index sfu_delivery_id on account_private.sfu_code_requests(delivery_id)
  where delivery_id is not null;

create function account_private.reserve_sfu_verification(
  p_user_id uuid, p_session_id uuid, p_email text, p_inbox_key text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  address_key bytea;
  issued_at timestamptz;
  delivery uuid := gen_random_uuid();
  code text;
  inbox_key text;
  normal_count integer;
  own_count integer;
  retry_used boolean;
  needs_proof boolean;
begin
  if account_private.sfu_mailbox(p_email) is not true then
    raise exception using errcode='22023',message='Enter an SFU email address ending in @sfu.ca.';
  end if;
  perform 1 from auth.users u join auth.sessions s on s.user_id=u.id join public.profiles p on p.id=u.id
    where u.id=p_user_id and s.id=p_session_id and (s.not_after is null or s.not_after>clock_timestamp())
    and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false) and u.deleted_at is null
    and (u.banned_until is null or u.banned_until<=clock_timestamp()) and p.deleted_at is null
    and safety_private.account_allowed_for(u.id) for update of u for share of s;
  if not found then raise exception using errcode='42501',message='Sign in to verify an SFU email.'; end if;
  if account_private.is_sfu_verified(p_user_id) then return jsonb_build_object('status','already_verified'); end if;
  address_key := account_private.sfu_mailbox_key(p_email);
  perform pg_advisory_xact_lock(hashtextextended(encode(address_key,'hex'),9128));
  issued_at := clock_timestamp();
  delete from account_private.sfu_code_requests where sent_at <= issued_at - interval '1 hour';
  if exists(select from account_private.sfu_code_requests where actor=p_user_id and sent_at>issued_at-interval '60 seconds')
      or (select count(*) from account_private.sfu_code_requests where actor=p_user_id)>=5 then
    raise exception using errcode='P0001',message='Please wait before requesting another verification code.';
  end if;

  -- Timeouts are ambiguous. Only a definite rejection refunds a mailbox
  -- slot. The login's attempt stays charged in either case.
  select count(*) filter (where not owner_retry),
         count(*) filter (where not owner_retry and actor=p_user_id),
         coalesce(bool_or(owner_retry), false)
    into normal_count, own_count, retry_used
    from account_private.sfu_code_requests
    where mailbox=address_key and not rejected;

  -- A single account cannot spend the shared allowance. Even after five
  -- sends, the inbox owner has one protected retry. An inbox key authorizes
  -- only a fresh email to this mailbox, never a claim or another account's OTP.
  needs_proof := normal_count >= 5 or own_count >= 2;
  if needs_proof and retry_used then return jsonb_build_object('status','rate_limited'); end if;
  if needs_proof and p_inbox_key is null then return jsonb_build_object('status','mailbox_limited'); end if;
  if p_inbox_key is not null and (p_inbox_key !~ '^[a-fA-F0-9]{32}$' or not exists(
    select from account_private.sfu_code_requests
    where mailbox=address_key and not rejected
      and inbox_key_hash=points_private.email_fingerprint('sfu-inbox:' || p_inbox_key)
  )) then
    return jsonb_build_object('status','mailbox_limited');
  end if;
  code := upper(encode(extensions.gen_random_bytes(5),'hex'));
  inbox_key := encode(extensions.gen_random_bytes(16),'hex');
  insert into account_private.sfu_code_requests
    (actor,mailbox,sent_at,delivery_id,inbox_key_hash,owner_retry)
  values (p_user_id,address_key,issued_at,delivery,
    points_private.email_fingerprint('sfu-inbox:' || inbox_key),needs_proof);
  insert into account_private.sfu_challenges as current_code
    (profile_id,mailbox,code_hash,expires_at,attempts,delivery_id)
  values (p_user_id,address_key,points_private.email_fingerprint(p_user_id::text || ':' || code),
    issued_at+interval '10 minutes',0,delivery)
  on conflict(profile_id) do update set
    previous_id=current_code.delivery_id, previous_mailbox=current_code.mailbox,
    previous_hash=current_code.code_hash, previous_expiry=current_code.expires_at,
    previous_attempts=current_code.attempts, delivery_id=excluded.delivery_id,
    mailbox=excluded.mailbox, code_hash=excluded.code_hash, expires_at=excluded.expires_at, attempts=0;
  return jsonb_build_object('status','issued','delivery_id',delivery,'code',code,'inbox_key',inbox_key);
end;
$$;

create function account_private.reject_sfu_delivery(p_user_id uuid,p_delivery_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  address_key bytea;
begin
  -- Same lock order as issuance and confirmation. Release exactly the
  -- rejected request, even if a newer challenge has since been issued.
  perform 1 from auth.users where id=p_user_id for update;
  if not found then return false; end if;
  select mailbox into address_key from account_private.sfu_code_requests
    where actor=p_user_id and delivery_id=p_delivery_id and not rejected;
  if not found then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(encode(address_key,'hex'),9128));
  update account_private.sfu_code_requests set rejected=true,inbox_key_hash=null
    where actor=p_user_id and delivery_id=p_delivery_id and not rejected;
  if not found then return false; end if;

  -- Never recreate a consumed challenge, overwrite a newer code, or
  -- restore a previous send that was itself rejected out of order.
  update account_private.sfu_challenges c
    set delivery_id=previous_id, mailbox=previous_mailbox, code_hash=previous_hash,
        expires_at=previous_expiry, attempts=previous_attempts,
        previous_id=null,previous_mailbox=null,previous_hash=null,previous_expiry=null,previous_attempts=null
    where profile_id=p_user_id and delivery_id=p_delivery_id
      and previous_expiry>clock_timestamp() and previous_attempts<5
      and not exists (select from account_private.sfu_code_requests r
        where r.delivery_id=c.previous_id and r.rejected);
  if not found then
    delete from account_private.sfu_challenges where profile_id=p_user_id and delivery_id=p_delivery_id;
  end if;
  return true;
end;
$$;

-- Keep the existing service-only interface usable during the brief window
-- between the schema rollout and deploying the new worker.
create or replace function account_private.issue_sfu_verification(p_user_id uuid,p_session_id uuid,p_email text)
returns text language plpgsql security definer set search_path = '' as $$
declare reservation jsonb;
begin
  reservation := account_private.reserve_sfu_verification(p_user_id,p_session_id,p_email,null);
  if reservation->>'status'='already_verified' then return 'already_verified'; end if;
  if reservation->>'status'<>'issued' then return 'rate_limited'; end if;
  return reservation->>'code';
end;
$$;

create function public.reserve_sfu_verification(p_user_id uuid,p_session_id uuid,p_email text,p_inbox_key text)
returns jsonb language sql security invoker set search_path='' as $$
  select account_private.reserve_sfu_verification(p_user_id,p_session_id,p_email,p_inbox_key)
$$;
create function public.reject_sfu_delivery(p_user_id uuid,p_delivery_id uuid)
returns boolean language sql security invoker set search_path='' as $$
  select account_private.reject_sfu_delivery(p_user_id,p_delivery_id)
$$;
revoke all on function public.reserve_sfu_verification(uuid,uuid,text,text),
  account_private.reserve_sfu_verification(uuid,uuid,text,text),
  public.reject_sfu_delivery(uuid,uuid),account_private.reject_sfu_delivery(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.reserve_sfu_verification(uuid,uuid,text,text),
  account_private.reserve_sfu_verification(uuid,uuid,text,text),
  public.reject_sfu_delivery(uuid,uuid),account_private.reject_sfu_delivery(uuid,uuid)
  to service_role;

notify pgrst, 'reload schema';
commit;
