begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Issue the challenge and charge the mailbox in one transaction before the
-- worker sends email. Losing a provider response cannot invalidate the email.
-- Each pending send may be followed by another. Keep the unexpired
-- alternatives on the challenge so consumption or deletion removes them
-- together. Only hashes are retained. The caller limit bounds the array.
create type account_private.sfu_code_snapshot as (
  delivery_id uuid, mailbox bytea, code_hash bytea, expires_at timestamptz, attempts smallint
);
revoke all on type account_private.sfu_code_snapshot from public,anon,authenticated,service_role;
alter table account_private.sfu_challenges
  add column delivery_id uuid,
  add column previous_codes account_private.sfu_code_snapshot[] not null default '{}';
alter table account_private.sfu_code_requests
  add column delivery_id uuid,
  -- Historical sends predate the worker receipt protocol. Never replay them.
  add column outcome text not null default 'accepted'
    check (outcome in ('pending','accepted','unknown','rejected','retry')),
  add column recipient_hash bytea,
  add column inbox_key_hash bytea,
  add column owner_retry boolean not null default false;
create unique index sfu_delivery_id on account_private.sfu_code_requests(delivery_id)
  where delivery_id is not null;

-- Commit a definite rejection separately from restoring the challenge.
-- This short write frees the mailbox even if the worker exits or the
-- follow-up RPC fails. The next reserve or confirmation drains the receipt.
create function account_private.note_sfu_rejection(p_user_id uuid,p_delivery_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  perform 1 from auth.users where id=p_user_id for update;
  if not found then return false; end if;
  update account_private.sfu_code_requests set outcome='rejected',inbox_key_hash=null
    where actor=p_user_id and delivery_id=p_delivery_id and outcome='pending';
  return found or exists (select from account_private.sfu_code_requests
    where actor=p_user_id and delivery_id=p_delivery_id and outcome='rejected');
end;
$$;

-- Caller holds the actor lock. Walk newest to oldest, skipping rejections
-- in any order. A settled replacement supersedes all its predecessors.
-- No receipt can recreate a consumed challenge or refresh its guess budget.
create function account_private.restore_rejected_sfu_code(p_user_id uuid)
returns account_private.sfu_code_snapshot[] language plpgsql security invoker set search_path='' as $$
declare
  current_code account_private.sfu_challenges;
  candidate account_private.sfu_code_snapshot;
  candidates account_private.sfu_code_snapshot[];
  usable account_private.sfu_code_snapshot[] := '{}';
  receipt text;
begin
  select * into current_code from account_private.sfu_challenges
    where profile_id=p_user_id for update;
  if not found then return usable; end if;
  candidates := array_prepend(row(current_code.delivery_id,current_code.mailbox,current_code.code_hash,
    current_code.expires_at,current_code.attempts)::account_private.sfu_code_snapshot,current_code.previous_codes);
  foreach candidate in array candidates loop
    select r.outcome into receipt from account_private.sfu_code_requests r
      where r.actor=p_user_id and r.delivery_id=candidate.delivery_id;
    continue when receipt='rejected';
    exit when candidate.expires_at<=clock_timestamp() or candidate.attempts>=5;
    usable := array_append(usable,candidate);
    -- Legacy codes have no delivery ID. They are already settled.
    exit when receipt is distinct from 'pending';
  end loop;
  if usable=candidates then return usable; end if;
  if cardinality(usable)=0 then
    delete from account_private.sfu_challenges where profile_id=p_user_id;
  else
    candidate := usable[1];
    update account_private.sfu_challenges set delivery_id=candidate.delivery_id,
      mailbox=candidate.mailbox,code_hash=candidate.code_hash,expires_at=candidate.expires_at,
      attempts=candidate.attempts,previous_codes=usable[2:cardinality(usable)]
    where profile_id=p_user_id;
  end if;
  return usable;
end;
$$;
revoke all on function account_private.restore_rejected_sfu_code(uuid)
  from public,anon,authenticated,service_role;

create function account_private.reserve_sfu_verification(
  p_user_id uuid, p_session_id uuid, p_email text, p_inbox_key text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  address_key bytea;
  issued_at timestamptz;
  delivery uuid;
  recipient bytea;
  usable account_private.sfu_code_snapshot[];
  replay boolean;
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
  usable := account_private.restore_rejected_sfu_code(p_user_id);
  address_key := account_private.sfu_mailbox_key(p_email);
  perform pg_advisory_xact_lock(hashtextextended(encode(address_key,'hex'),9128));
  issued_at := clock_timestamp();
  delete from account_private.sfu_code_requests where sent_at <= issued_at - interval '1 hour';
  if exists(select from account_private.sfu_code_requests where actor=p_user_id and sent_at>issued_at-interval '60 seconds')
      or (select count(*) from account_private.sfu_code_requests where actor=p_user_id)>=5 then
    raise exception using errcode='P0001',message='Please wait before requesting another verification code.';
  end if;

  -- The receipt is also a durable work item. Only the same login, exact
  -- address (including the plus tag) and live challenge can retry it.
  -- A retry counts against the caller but reuses the same mailbox slot.
  recipient := points_private.email_fingerprint('sfu-recipient:' || lower(btrim(p_email)));
  -- A newer pending send to another address must not hide this one.
  -- Search the same newest-first set used for confirmation without
  -- promoting an older retry over a newer replacement.
  select r.delivery_id into delivery
    from unnest(usable) with ordinality c join account_private.sfu_code_requests r
      on r.delivery_id=c.delivery_id and r.actor=p_user_id
    where r.outcome='pending' and r.mailbox=address_key and r.recipient_hash=recipient
      and c.expires_at>issued_at+interval '1 minute' and c.attempts<5
    order by c.ordinality limit 1;
  replay := found;
  -- Reconstruct only the original message. The random delivery UUID is a
  -- provider idempotency key, never the secret used for these two HMACs.
  delivery := coalesce(delivery,gen_random_uuid());
  code := upper(left(encode(points_private.email_fingerprint('sfu-code-v1:' || delivery), 'hex'),10));
  inbox_key := left(encode(points_private.email_fingerprint('sfu-key-v1:' || delivery), 'hex'),32);
  if replay then
    insert into account_private.sfu_code_requests(actor,mailbox,sent_at,outcome)
      values(p_user_id,address_key,issued_at,'retry');
    return jsonb_build_object('status','issued','delivery_id',delivery,'code',code,'inbox_key',inbox_key,'replay',true);
  end if;

  select count(*) filter (where not owner_retry),
         count(*) filter (where not owner_retry and actor=p_user_id),
         coalesce(bool_or(owner_retry), false)
    into normal_count, own_count, retry_used
    from account_private.sfu_code_requests
    where mailbox=address_key and outcome not in ('rejected','retry');

  -- A single account cannot spend the shared allowance. Even after five
  -- sends, the inbox owner has one protected retry. An inbox key authorizes
  -- only a fresh email to this mailbox, never a claim or another account's OTP.
  needs_proof := normal_count >= 5 or own_count >= 2;
  -- An ordinary slot may have opened while the student was entering a
  -- key. Validate proof only when it would authorize an extra delivery.
  if needs_proof then
    if p_inbox_key is not null and (p_inbox_key !~ '^[a-fA-F0-9]{32}$' or not exists(
      select from account_private.sfu_code_requests
      where mailbox=address_key and outcome not in ('rejected','retry')
        and inbox_key_hash=points_private.email_fingerprint('sfu-inbox:' || p_inbox_key)
    )) then
      return jsonb_build_object('status','mailbox_limited');
    end if;
    if retry_used then return jsonb_build_object('status','rate_limited'); end if;
    if p_inbox_key is null then return jsonb_build_object('status','mailbox_limited'); end if;
  end if;
  insert into account_private.sfu_code_requests
    (actor,mailbox,sent_at,delivery_id,inbox_key_hash,owner_retry,recipient_hash,outcome)
  values (p_user_id,address_key,issued_at,delivery,
    points_private.email_fingerprint('sfu-inbox:' || inbox_key),needs_proof,recipient,'pending');
  insert into account_private.sfu_challenges as current_code
    (profile_id,mailbox,code_hash,expires_at,attempts,delivery_id)
  values (p_user_id,address_key,points_private.email_fingerprint(p_user_id::text || ':' || code),
    issued_at+interval '10 minutes',0,delivery)
  on conflict(profile_id) do update set
    previous_codes=array_prepend(row(current_code.delivery_id,current_code.mailbox,current_code.code_hash,
      current_code.expires_at,current_code.attempts)::account_private.sfu_code_snapshot,current_code.previous_codes),
    delivery_id=excluded.delivery_id,
    mailbox=excluded.mailbox, code_hash=excluded.code_hash, expires_at=excluded.expires_at, attempts=0;
  return jsonb_build_object('status','issued','delivery_id',delivery,'code',code,'inbox_key',inbox_key);
end;
$$;

-- The worker can safely repeat this call after losing a commit acknowledgement.
-- A stale or contradictory receipt cannot change a previously settled outcome.
create function account_private.record_sfu_delivery(p_user_id uuid,p_delivery_id uuid,p_outcome text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  address_key bytea;
  recorded text;
begin
  if p_outcome is null or p_outcome not in ('accepted','unknown','rejected') then return false; end if;
  perform 1 from auth.users where id=p_user_id for update;
  if not found then return false; end if;
  select mailbox,outcome into address_key,recorded from account_private.sfu_code_requests
    where actor=p_user_id and delivery_id=p_delivery_id;
  if not found then return false; end if;
  if recorded<>'pending' then
    if recorded='rejected' then perform account_private.restore_rejected_sfu_code(p_user_id); end if;
    return recorded=p_outcome;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(encode(address_key,'hex'),9128));
  update account_private.sfu_code_requests set outcome=p_outcome,
    inbox_key_hash=case when p_outcome='rejected' then null else inbox_key_hash end
    where actor=p_user_id and delivery_id=p_delivery_id and outcome='pending';
  if not found then return false; end if;
  perform account_private.restore_rejected_sfu_code(p_user_id);
  return true;
end;
$$;

create or replace function account_private.confirm_my_sfu_email(p_code text) returns boolean
language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=safety_private.require_appeal_actor();
  challenge account_private.sfu_challenges;
  submitted bytea;
  matched bytea;
  linked uuid;
begin
  perform safety_private.check_account_access();
  perform 1 from auth.users where id=actor for update;
  perform account_private.restore_rejected_sfu_code(actor);
  select * into challenge from account_private.sfu_challenges where profile_id=actor for update;
  if not found or challenge.expires_at<=clock_timestamp() or challenge.attempts>=5 then return false; end if;
  if length(btrim(p_code))=10 then
    submitted := points_private.email_fingerprint(actor::text||':'||upper(btrim(p_code)));
  end if;
  if challenge.code_hash is distinct from submitted then
    select s.mailbox into matched from unnest(challenge.previous_codes) s
      where s.code_hash=submitted and s.expires_at>clock_timestamp() and s.attempts<5 limit 1;
    if not found then
      -- A guess tests every eligible alternative. Charge it to all of them.
      update account_private.sfu_challenges set attempts=attempts+1,
        previous_codes=array(
          select row(s.delivery_id,s.mailbox,s.code_hash,s.expires_at,(s.attempts+1)::smallint)
            ::account_private.sfu_code_snapshot
          from unnest(challenge.previous_codes) with ordinality s order by s.ordinality
        ) where profile_id=actor;
      return false;
    end if;
    challenge.mailbox := matched;
  end if;
  delete from account_private.sfu_challenges where profile_id=actor;
  insert into account_private.sfu_memberships values(actor,challenge.mailbox,false)
    on conflict do nothing returning profile_id into linked;
  if linked is null then
    -- Report a lost race only after this caller has proved possession of the code.
    if exists(select from account_private.sfu_memberships where mailbox=challenge.mailbox and profile_id<>actor) then
      raise sqlstate 'PT409' using message='This SFU email is already in use by another Clu account.';
    end if;
    return false;
  end if;
  perform points_private.grant_starter_points(actor);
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
  perform account_private.record_sfu_delivery(p_user_id,(reservation->>'delivery_id')::uuid,'accepted');
  return reservation->>'code';
end;
$$;

create function public.reserve_sfu_verification(p_user_id uuid,p_session_id uuid,p_email text,p_inbox_key text)
returns jsonb language sql security invoker set search_path='' as $$
  select account_private.reserve_sfu_verification(p_user_id,p_session_id,p_email,p_inbox_key)
$$;
create function public.note_sfu_rejection(p_user_id uuid,p_delivery_id uuid)
returns boolean language sql security invoker set search_path='' as $$
  select account_private.note_sfu_rejection(p_user_id,p_delivery_id)
$$;
create function public.record_sfu_delivery(p_user_id uuid,p_delivery_id uuid,p_outcome text)
returns boolean language sql security invoker set search_path='' as $$
  select account_private.record_sfu_delivery(p_user_id,p_delivery_id,p_outcome)
$$;
revoke all on function public.reserve_sfu_verification(uuid,uuid,text,text),
  account_private.reserve_sfu_verification(uuid,uuid,text,text),
  public.note_sfu_rejection(uuid,uuid),account_private.note_sfu_rejection(uuid,uuid),
  public.record_sfu_delivery(uuid,uuid,text),account_private.record_sfu_delivery(uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.reserve_sfu_verification(uuid,uuid,text,text),
  account_private.reserve_sfu_verification(uuid,uuid,text,text),
  public.note_sfu_rejection(uuid,uuid),account_private.note_sfu_rejection(uuid,uuid),
  public.record_sfu_delivery(uuid,uuid,text),account_private.record_sfu_delivery(uuid,uuid,text)
  to service_role;

notify pgrst, 'reload schema';
commit;
