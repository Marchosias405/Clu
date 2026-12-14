begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Keep the caller's attempt even when the mail provider rejects a delivery.
-- Pre-upgrade rows retain their existing one-hour charge. Only hashes are
-- stored for the pending code and the separate inbox retry credential.
alter table account_private.sfu_code_requests
  add column delivery_id uuid,
  add column delivery_state text not null default 'sent'
    check (delivery_state in ('pending','sent','failed')),
  add column challenge_hash bytea,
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

  -- Serialize by normalized mailbox. In-flight sends occupy capacity until
  -- their receipt arrives, with a short lease in case the worker disappears.
  select count(*) filter (where not owner_retry),
         count(*) filter (where not owner_retry and actor=p_user_id),
         coalesce(bool_or(owner_retry), false)
    into normal_count, own_count, retry_used
    from account_private.sfu_code_requests
    where mailbox=address_key and (delivery_state='sent' or
      (delivery_state='pending' and sent_at>issued_at-interval '60 seconds'));

  -- A single account cannot spend the shared allowance. Even after five
  -- sends, the inbox owner has one protected retry. An inbox key authorizes
  -- only a fresh email to this mailbox, never a claim or another account's OTP.
  needs_proof := normal_count >= 5 or own_count >= 2;
  if needs_proof and retry_used then return jsonb_build_object('status','rate_limited'); end if;
  if needs_proof and p_inbox_key is null then return jsonb_build_object('status','mailbox_limited'); end if;
  if p_inbox_key is not null and (p_inbox_key !~ '^[a-fA-F0-9]{32}$' or not exists(
    select from account_private.sfu_code_requests
    where mailbox=address_key and delivery_state='sent'
      and inbox_key_hash=points_private.email_fingerprint('sfu-inbox:' || p_inbox_key)
  )) then
    return jsonb_build_object('status','mailbox_limited');
  end if;
  code := upper(encode(extensions.gen_random_bytes(5),'hex'));
  inbox_key := encode(extensions.gen_random_bytes(16),'hex');
  insert into account_private.sfu_code_requests
    (actor,mailbox,sent_at,delivery_id,delivery_state,challenge_hash,inbox_key_hash,owner_retry)
  values (p_user_id,address_key,issued_at,delivery,'pending',
    points_private.email_fingerprint(p_user_id::text || ':' || code),
    points_private.email_fingerprint('sfu-inbox:' || inbox_key),needs_proof);
  return jsonb_build_object('status','reserved','delivery_id',delivery,'code',code,'inbox_key',inbox_key);
end;
$$;

create function account_private.finish_sfu_delivery(p_user_id uuid,p_delivery_id uuid,p_accepted boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  delivery account_private.sfu_code_requests;
begin
  -- Use the issuer's lock order. A failed or late receipt must never clear,
  -- install or supersede a different request's challenge.
  perform 1 from auth.users where id=p_user_id for update;
  if not found then return false; end if;
  select * into delivery from account_private.sfu_code_requests
    where actor=p_user_id and delivery_id=p_delivery_id and delivery_state='pending';
  if not found then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(encode(delivery.mailbox,'hex'),9128));
  if p_accepted is not true or delivery.sent_at <= clock_timestamp()-interval '60 seconds'
     or account_private.is_sfu_verified(p_user_id)
     or not exists(select from public.profiles where id=p_user_id and deleted_at is null) then
    update account_private.sfu_code_requests
      set delivery_state='failed', challenge_hash=null, inbox_key_hash=null
      where delivery_id=p_delivery_id;
    return p_accepted is false;
  end if;
  insert into account_private.sfu_challenges(profile_id,mailbox,code_hash,expires_at,attempts)
    values(p_user_id,delivery.mailbox,delivery.challenge_hash,clock_timestamp()+interval '10 minutes',0)
    on conflict(profile_id) do update set mailbox=excluded.mailbox,code_hash=excluded.code_hash,
      expires_at=excluded.expires_at,attempts=0;
  update account_private.sfu_code_requests set delivery_state='sent',challenge_hash=null
    where delivery_id=p_delivery_id;
  return true;
end;
$$;

-- Keep the existing service-only interface usable during the brief window
-- between the schema rollout and deploying the receipt-aware worker.
create or replace function account_private.issue_sfu_verification(p_user_id uuid,p_session_id uuid,p_email text)
returns text language plpgsql security definer set search_path = '' as $$
declare reservation jsonb;
begin
  reservation := account_private.reserve_sfu_verification(p_user_id,p_session_id,p_email,null);
  if reservation->>'status'='already_verified' then return 'already_verified'; end if;
  if reservation->>'status'<>'reserved' then return 'rate_limited'; end if;
  if not account_private.finish_sfu_delivery(p_user_id,(reservation->>'delivery_id')::uuid,true) then
    raise exception 'Could not issue verification code';
  end if;
  return reservation->>'code';
end;
$$;

create function public.reserve_sfu_verification(p_user_id uuid,p_session_id uuid,p_email text,p_inbox_key text)
returns jsonb language sql security invoker set search_path='' as $$
  select account_private.reserve_sfu_verification(p_user_id,p_session_id,p_email,p_inbox_key)
$$;
create function public.finish_sfu_delivery(p_user_id uuid,p_delivery_id uuid,p_accepted boolean)
returns boolean language sql security invoker set search_path='' as $$
  select account_private.finish_sfu_delivery(p_user_id,p_delivery_id,p_accepted)
$$;
revoke all on function public.reserve_sfu_verification(uuid,uuid,text,text),
  account_private.reserve_sfu_verification(uuid,uuid,text,text),
  public.finish_sfu_delivery(uuid,uuid,boolean),account_private.finish_sfu_delivery(uuid,uuid,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.reserve_sfu_verification(uuid,uuid,text,text),
  account_private.reserve_sfu_verification(uuid,uuid,text,text),
  public.finish_sfu_delivery(uuid,uuid,boolean),account_private.finish_sfu_delivery(uuid,uuid,boolean)
  to service_role;

notify pgrst, 'reload schema';
commit;
