-- An email proves control of one mailbox. It never upgrades an Auth session,
-- grants access to Clu, removes a factor or authorizes an account change.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- One row per reserved send. Keep only domain-separated fingerprints, the
-- minimum state to bind a challenge, and a non-secret reference for support.
create table mfa_private.recovery_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  source_aal text not null check (source_aal in ('aal1','aal2')),
  recipient bytea not null check (octet_length(recipient) = 32),
  factors uuid[] not null check (cardinality(factors) > 0),
  sent_at timestamptz not null,
  valid_until timestamptz not null,
  attempts smallint not null default 0 check (attempts between 0 and 5),
  code_mac bytea check (octet_length(code_mac) = 32),
  reference uuid unique,
  check (code_mac is null or (reference is null and attempts < 5))
);
alter table mfa_private.recovery_requests enable row level security;
revoke all on mfa_private.recovery_requests from public, anon, authenticated, service_role;
create unique index recovery_current on mfa_private.recovery_requests (user_id)
  where code_mac is not null or reference is not null;
create index recovery_by_user on mfa_private.recovery_requests (user_id, sent_at);
create index recovery_by_recipient on mfa_private.recovery_requests (recipient, sent_at);
create index recovery_expiry on mfa_private.recovery_requests (sent_at);

-- Only the project owner can check a receipt against a separately identified
-- account. A match confirms the email step only, including for staff.
create function mfa_private.recovery_receipt_matches(p_reference uuid, p_user_id uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select from mfa_private.recovery_requests r
    join auth.users u on u.id = r.user_id
    join public.profiles p on p.id = u.id
    where r.reference = p_reference and r.user_id = p_user_id
      and r.valid_until > statement_timestamp()
      and u.email_confirmed_at is not null and u.deleted_at is null
      and not coalesce(u.is_anonymous,false) and p.deleted_at is null
      and (u.banned_until is null or u.banned_until <= statement_timestamp())
      and safety_private.account_allowed_for(u.id)
      and r.recipient = points_private.email_fingerprint('mfa-mail:' || u.email)
      and r.factors = array(select f.id from auth.mfa_factors f
        where f.user_id = u.id and f.status = 'verified' order by f.id)
  );
$$;
revoke all on function mfa_private.recovery_receipt_matches(uuid,uuid)
  from public, anon, authenticated, service_role;

-- The worker derives the user, session, assurance and recipient from the
-- authenticated caller. Never accept those fields from an app request body.
create function mfa_private.process_mfa_recovery(
  p_user_id uuid, p_session_id uuid, p_aal text, p_email text, p_action text, p_digest text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  denied constant jsonb := '{"status":"denied"}';
  invalid constant jsonb := '{"status":"invalid"}';
  checked_at timestamptz;
  session_end timestamptz;
  session_factor uuid;
  verified uuid[];
  totp uuid[];
  address_key bytea;
  proof bytea;
  request mfa_private.recovery_requests%rowtype;
  receipt uuid;
begin
  if p_action is null or p_action not in ('send','backup','support')
    or p_aal is null or p_aal not in ('aal1','aal2')
    or (p_action = 'support' and p_aal <> 'aal1')
    or (p_action = 'backup' and p_aal <> 'aal2')
    or nullif(btrim(p_email),'') is null
    or p_digest is null or p_digest collate "C" !~ '^[0-9a-f]{64}$'
  then return denied; end if;

  -- Serialize sends and redemptions per account. A live Auth row is required
  -- even when a signed token has not yet expired. Never update Auth here.
  select s.factor_id, s.not_after into session_factor, session_end
    from auth.users u join auth.sessions s on s.user_id = u.id
    where u.id = p_user_id and u.email = p_email and u.email_confirmed_at is not null
      and u.deleted_at is null and not coalesce(u.is_anonymous,false)
      and (u.banned_until is null or u.banned_until <= clock_timestamp())
      and s.id = p_session_id and s.aal::text = p_aal
    for update of u for share of s;
  if not found then return denied; end if;
  perform 1 from auth.mfa_factors f where f.user_id = p_user_id order by f.id for share;
  select array_agg(id order by id), array_agg(id) filter (where factor_type = 'totp')
    into verified, totp from auth.mfa_factors where user_id = p_user_id and status = 'verified';
  if totp is null or (p_aal = 'aal2' and (session_factor = any(totp)) is not true)
    or (p_aal = 'aal1' and session_factor is not null)
  then return denied; end if;

  address_key := points_private.email_fingerprint('mfa-mail:' || p_email);
  if p_action = 'send' then
    perform pg_advisory_xact_lock(hashtextextended(encode(address_key,'hex'), 37024));
  end if;
  checked_at := clock_timestamp();
  if session_end <= checked_at or not safety_private.account_allowed_for(p_user_id)
    or not exists (select from public.profiles where id = p_user_id and deleted_at is null)
  then return denied; end if;
  proof := points_private.email_fingerprint('mfa-proof:' || p_user_id::text || ':' || p_digest);

  if p_action = 'send' then
    -- Charge before provider delivery, including ambiguous responses. A
    -- rejected resend leaves the previous code and attempt budget untouched.
    if exists (select from mfa_private.recovery_requests
        where (user_id = p_user_id or recipient = address_key)
          and sent_at > checked_at - interval '60 seconds')
      or (select count(*) from mfa_private.recovery_requests
        where user_id = p_user_id and sent_at > checked_at - interval '1 hour') >= 5
      or (select count(*) from mfa_private.recovery_requests
        where recipient = address_key and sent_at > checked_at - interval '1 hour') >= 5
    then return '{"status":"limited"}'::jsonb; end if;

    -- Bounded cleanup of this feature's expired records only. Expiry itself
    -- does not depend on a cleanup run.
    delete from mfa_private.recovery_requests where id in (
      select id from mfa_private.recovery_requests
      where sent_at <= checked_at - interval '1 hour' and valid_until <= checked_at
      order by sent_at limit 100 for update skip locked
    );
    update mfa_private.recovery_requests
      set code_mac = null, reference = null, valid_until = checked_at
      where user_id = p_user_id and (code_mac is not null or reference is not null);
    insert into mfa_private.recovery_requests
      (user_id, session_id, source_aal, recipient, factors, sent_at, valid_until, code_mac)
    values (p_user_id, p_session_id, p_aal, address_key, verified, checked_at,
      checked_at + interval '10 minutes', proof);
    return '{"status":"sent"}'::jsonb;
  end if;

  -- A locked login can only open a support case for its own request. A
  -- different device must already hold a verified session of this same user.
  select * into request from mfa_private.recovery_requests
    where user_id = p_user_id and code_mac is not null for update;
  if not found or request.valid_until <= checked_at
    or request.recipient <> address_key or request.factors <> verified
    or (p_action = 'support' and
      (request.source_aal <> 'aal1' or request.session_id <> p_session_id))
  then return invalid; end if;

  if request.code_mac <> proof then
    update mfa_private.recovery_requests
      set attempts = attempts + 1, code_mac = case when attempts < 4 then code_mac end
      where id = request.id;
    return invalid;
  end if;
  if p_action = 'support' then receipt := gen_random_uuid(); end if;
  update mfa_private.recovery_requests
    set code_mac = null, reference = receipt,
        valid_until = case when receipt is null then checked_at else checked_at + interval '24 hours' end
    where id = request.id;
  if receipt is not null then
    return jsonb_build_object('status','support','reference',receipt);
  end if;
  return '{"status":"backup"}'::jsonb;
end;
$$;

create function public.process_mfa_recovery(
  p_user_id uuid, p_session_id uuid, p_aal text, p_email text, p_action text, p_digest text
) returns jsonb language sql security invoker set search_path = '' as $$
  select mfa_private.process_mfa_recovery(p_user_id,p_session_id,p_aal,p_email,p_action,p_digest);
$$;
revoke all on function mfa_private.process_mfa_recovery(uuid,uuid,text,text,text,text),
  public.process_mfa_recovery(uuid,uuid,text,text,text,text)
  from public, anon, authenticated, service_role;
grant execute on function mfa_private.process_mfa_recovery(uuid,uuid,text,text,text,text),
  public.process_mfa_recovery(uuid,uuid,text,text,text,text)
  to service_role;
notify pgrst, 'reload schema';
commit;
