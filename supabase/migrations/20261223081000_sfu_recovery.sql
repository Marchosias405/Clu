-- Alternate Clu access for one student session, never a Supabase AAL upgrade.
-- There is no enrollment, factor replacement, password reset or Auth DML here.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Keep unsuccessful mailbox guesses in the same account budget as real
-- deliveries. Never retain a student's submitted email or plaintext code.
create table mfa_private.sfu_recovery_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  requested_at timestamptz not null,
  mailbox bytea,
  binding bytea,
  proof bytea,
  failures smallint not null default 0 check (failures between 0 and 5),
  check (proof is null or (binding is not null and mailbox is not null and failures < 5))
);
create unique index sfu_recovery_pending on mfa_private.sfu_recovery_attempts (user_id)
  where proof is not null;
create index sfu_recovery_account on mfa_private.sfu_recovery_attempts (user_id, requested_at);
create index sfu_recovery_mailbox on mfa_private.sfu_recovery_attempts (mailbox, requested_at);
create index sfu_recovery_cleanup on mfa_private.sfu_recovery_attempts (requested_at);

-- Keep the session marker for its lifetime, even after the fixed deadline.
-- A new code can never extend that deadline. Revoking the Auth session also
-- clears its marker. Each access independently requires the live session.
create table mfa_private.sfu_recovery_sessions (
  session_id uuid primary key references auth.sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  verified_at timestamptz not null,
  binding bytea not null check (octet_length(binding) = 32)
);
create index sfu_recovery_holder on mfa_private.sfu_recovery_sessions (user_id);
alter table mfa_private.sfu_recovery_attempts enable row level security;
alter table mfa_private.sfu_recovery_sessions enable row level security;
revoke all on mfa_private.sfu_recovery_attempts, mfa_private.sfu_recovery_sessions
  from public, anon, authenticated, service_role;

-- Used at issue, redemption and every subsequent access. Bind to the exact
-- confirmed login, linked identities, verified campus membership and enrolled
-- factors. SFU name aliases cannot be mapped locally. Reject the entire SFU
-- domain (including subdomains) on the sign-in side, not just exact matches.
create function mfa_private.sfu_recovery_state(p_user_id uuid, p_session_id uuid)
returns table(binding bytea, mailbox bytea) language sql stable security invoker set search_path = '' as $$
  select points_private.email_fingerprint('clu-sfu-session:' || jsonb_build_array(
      u.id, s.id, u.email, extract(epoch from u.email_confirmed_at), encode(m.mailbox, 'hex'),
      (select jsonb_agg(jsonb_build_array(i.id,i.provider,i.email) order by i.id)
        from auth.identities i where i.user_id = u.id),
      (select jsonb_agg(jsonb_build_array(f.id,f.factor_type) order by f.id)
        from auth.mfa_factors f where f.user_id = u.id and f.status = 'verified')
    )::text), m.mailbox
  from auth.users u join auth.sessions s on s.user_id = u.id
    join account_private.sfu_memberships m on m.profile_id = u.id
  where u.id = p_user_id and s.id = p_session_id and not m.via_login
    and u.email_confirmed_at is not null and nullif(u.email_change,'') is null
    and u.email collate "C" ~* '^[^@[:space:]]+@([a-z0-9-]+[.])+[a-z]{2,63}$'
    and u.email collate "C" !~* '[@.]sfu[.]ca$'
    and safety_private.active_student(u.id)
    and not exists (select from safety_private.staff_roles r where r.profile_id = u.id)
    and exists (select from auth.identities i where i.user_id = u.id)
    and not exists (select from auth.identities i where i.user_id = u.id and
      (i.provider not in ('email','google','discord') or i.email is null
       or i.email collate "C" !~* '^[^@[:space:]]+@([a-z0-9-]+[.])+[a-z]{2,63}$'
       or i.email collate "C" ~* '[@.]sfu[.]ca$'))
    and s.aal = 'aal1' and s.factor_id is null and s.oauth_client_id is null
    and (s.not_after is null or s.not_after > statement_timestamp())
    and exists (select from auth.mfa_amr_claims a where a.session_id = s.id
      and a.authentication_method in ('password','oauth','otp'))
    and not exists (select from auth.mfa_amr_claims a where a.session_id = s.id
      and a.authentication_method not in ('password','oauth','otp'))
    and exists (select from auth.mfa_factors f where f.user_id = u.id
      and f.factor_type = 'totp' and f.status = 'verified');
$$;
revoke all on function mfa_private.sfu_recovery_state(uuid,uuid)
  from public, anon, authenticated, service_role;

-- The trusted worker checks the bearer with Auth. Only the SFU candidate
-- and code come from the UI. "ignored" must look like "sent" to the app.
create function mfa_private.process_sfu_recovery(
  p_user_id uuid, p_session_id uuid, p_aal text, p_email text, p_sfu_email text,
  p_action text, p_digest text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  denied constant jsonb := '{"status":"denied"}';
  ignored constant jsonb := '{"status":"ignored"}';
  invalid constant jsonb := '{"status":"invalid"}';
  checked_at timestamptz;
  started_at timestamptz;
  session_end timestamptz;
  requested_mailbox bytea;
  known_mailbox bytea;
  fingerprint bytea;
  submitted bytea;
  pending mfa_private.sfu_recovery_attempts%rowtype;
begin
  if p_aal is distinct from 'aal1' or p_action is null or p_action not in ('send','verify')
    or p_digest is null or p_digest collate "C" !~ '^[0-9a-f]{64}$'
    or p_sfu_email is null or length(p_sfu_email) > 254
    or p_sfu_email collate "C" !~ '^[a-z0-9][a-z0-9._-]*@sfu[.]ca$'
  then return denied; end if;

  -- Use the existing account lock order. A pending factor or identity must
  -- not be promoted or relinked while we compare the binding and consume it.
  select s.created_at, s.not_after into started_at, session_end
    from auth.users u join auth.sessions s on s.user_id = u.id
    where u.id = p_user_id and u.email = p_email and s.id = p_session_id
    for update of u for share of s;
  if not found or started_at is null then return denied; end if;
  perform 1 from auth.mfa_factors where user_id = p_user_id order by id for share;
  perform 1 from auth.identities where user_id = p_user_id order by id for share;
  perform 1 from account_private.sfu_memberships where profile_id = p_user_id for share;
  if exists (select from mfa_private.sfu_recovery_sessions where session_id = p_session_id)
    then return denied; end if;
  select x.binding,x.mailbox into fingerprint,known_mailbox
    from mfa_private.sfu_recovery_state(p_user_id,p_session_id) x;
  if not found then return denied; end if;
  requested_mailbox := account_private.sfu_mailbox_key(p_sfu_email);
  if p_action = 'send' then
    perform pg_advisory_xact_lock(hashtextextended(encode(known_mailbox,'hex'), 37025));
  end if;
  checked_at := clock_timestamp();
  if session_end <= checked_at or started_at > checked_at
    or (p_action = 'send' and started_at < checked_at - interval '30 minutes')
  then return denied; end if;
  submitted := points_private.email_fingerprint('clu-sfu-proof:' || p_user_id::text ||
    ':' || p_session_id::text || ':' || p_digest);

  if p_action = 'send' then
    if exists (select from mfa_private.sfu_recovery_attempts
        where (user_id = p_user_id or mailbox = known_mailbox)
          and requested_at > checked_at - interval '60 seconds')
      or (select count(*) from mfa_private.sfu_recovery_attempts
        where user_id = p_user_id and requested_at > checked_at - interval '1 hour') >= 5
      or (select count(*) from mfa_private.sfu_recovery_attempts
        where mailbox = known_mailbox and requested_at > checked_at - interval '1 hour') >= 5
    then return '{"status":"limited"}'::jsonb; end if;
    delete from mfa_private.sfu_recovery_attempts where id in (
      select id from mfa_private.sfu_recovery_attempts
        where requested_at <= checked_at - interval '1 hour'
        order by requested_at limit 100 for update skip locked
    );
    if known_mailbox is distinct from requested_mailbox then
      insert into mfa_private.sfu_recovery_attempts(user_id,session_id,requested_at)
        values(p_user_id,p_session_id,checked_at);
      return ignored;
    end if;
    update mfa_private.sfu_recovery_attempts set proof = null
      where user_id = p_user_id and proof is not null;
    insert into mfa_private.sfu_recovery_attempts
      (user_id, session_id, requested_at, mailbox, binding, proof)
      values (p_user_id, p_session_id, checked_at, known_mailbox, fingerprint, submitted);
    return '{"status":"sent"}'::jsonb;
  end if;

  select * into pending from mfa_private.sfu_recovery_attempts
    where user_id = p_user_id and session_id = p_session_id and proof is not null for update;
  if not found or pending.requested_at <= checked_at - interval '10 minutes'
    or pending.binding is distinct from fingerprint
  then return invalid; end if;
  if pending.proof <> submitted or pending.mailbox is distinct from requested_mailbox then
    update mfa_private.sfu_recovery_attempts
      set failures = failures + 1, proof = case when failures < 4 then proof end
      where id = pending.id;
    return invalid;
  end if;
  update mfa_private.sfu_recovery_attempts set proof = null where id = pending.id;
  insert into mfa_private.sfu_recovery_sessions(session_id,user_id,verified_at,binding)
    values (p_session_id,p_user_id,clock_timestamp(),fingerprint);
  return '{"status":"granted"}'::jsonb;
end;
$$;

create function public.process_sfu_recovery(
  p_user_id uuid, p_session_id uuid, p_aal text, p_email text, p_sfu_email text,
  p_action text, p_digest text
) returns jsonb language sql security invoker set search_path = '' as $$
  select mfa_private.process_sfu_recovery(p_user_id,p_session_id,p_aal,p_email,p_sfu_email,p_action,p_digest);
$$;
revoke all on function mfa_private.process_sfu_recovery(uuid,uuid,text,text,text,text,text),
  public.process_sfu_recovery(uuid,uuid,text,text,text,text,text)
  from public, anon, authenticated, service_role;
grant execute on function mfa_private.process_sfu_recovery(uuid,uuid,text,text,text,text,text),
  public.process_sfu_recovery(uuid,uuid,text,text,text,text,text)
  to service_role;

-- NULL means this is not an alternate Clu session. Zero means it is one
-- but is expired, stale or not yet usable. Existing JWTs are never upgraded.
create function mfa_private.sfu_recovery_seconds() returns integer
language plpgsql stable security invoker set search_path = '' as $$
declare
  record_in mfa_private.sfu_recovery_sessions%rowtype;
  issued text := auth.jwt()->>'iat';
  seconds integer;
begin
  if auth.jwt()->>'aal' is distinct from 'aal1' then return null; end if;
  select * into record_in from mfa_private.sfu_recovery_sessions
    where user_id = auth.uid() and session_id::text = auth.jwt()->>'session_id';
  if not found then return null; end if;
  if issued is null or issued collate "C" !~ '^[0-9]{1,12}$' then return 0; end if;
  if issued::bigint <= floor(extract(epoch from record_in.verified_at))
     or issued::bigint > floor(extract(epoch from statement_timestamp()))
  then return 0; end if;
  seconds := floor(extract(epoch from
    (record_in.verified_at + interval '8 hours' - statement_timestamp())))::integer;
  if seconds <= 0 or seconds > 28800 then return 0; end if;
  if not exists (select from mfa_private.sfu_recovery_state(record_in.user_id,record_in.session_id) x
      where x.binding = record_in.binding) then return 0; end if;
  return seconds;
end;
$$;
revoke all on function mfa_private.sfu_recovery_seconds()
  from public, anon, authenticated, service_role;

-- All existing RPC, table, Storage and Realtime gates keep their original
-- predicate. A recorded alternative session must pass the scoped check,
-- including if the final enrolled factor was removed on a different device.
create or replace function mfa_private.session_allowed() returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when auth.uid() is null then false
    else coalesce(mfa_private.sfu_recovery_seconds() > 0, case
      when not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = auth.uid() and f.status = 'verified'
      ) then true
      when auth.jwt()->>'aal' is distinct from 'aal2' then false
      else exists (
        select 1 from auth.sessions s
        join auth.mfa_factors f on f.id = s.factor_id and f.user_id = s.user_id
        where s.user_id = auth.uid() and s.id::text = auth.jwt()->>'session_id'
          and s.aal = 'aal2' and f.status = 'verified'
          and (s.not_after is null or s.not_after > statement_timestamp())
      )
    end)
  end;
$$;

create function mfa_private.my_sfu_recovery_remaining() returns integer
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or current_setting('clu.mfa_checked_user', true) is distinct from auth.uid()::text
     or not mfa_private.session_allowed() then
    raise exception using errcode='42501',message='Complete sign-in in Clu.';
  end if;
  return coalesce(mfa_private.sfu_recovery_seconds(),0);
end;
$$;
create function public.my_sfu_recovery_remaining() returns integer
language sql stable security invoker set search_path = '' as $$
  select mfa_private.my_sfu_recovery_remaining();
$$;
revoke all on function mfa_private.my_sfu_recovery_remaining(), public.my_sfu_recovery_remaining()
  from public, anon, authenticated, service_role;
grant execute on function mfa_private.my_sfu_recovery_remaining(), public.my_sfu_recovery_remaining()
  to authenticated;

create or replace function public.is_mfa_enforcement_ready() returns boolean
language sql stable security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select case when current_setting('clu.mfa_checked_user', true) = auth.uid()::text
    and mfa_private.session_allowed() then public.my_sfu_recovery_remaining() = 0
    else false end;
$$;

-- Preview and local builds carry different retention logic. Insert only
-- this check at each restricted entry point, preserving both bodies and
-- grants. The definer also guards direct calls outside the API hook.
do $install$
declare
  target regprocedure;
  body text;
  guard constant text := $guard$
  if mfa_private.sfu_recovery_seconds() is not null then
    raise exception using errcode='42501',message='Sign in with your authenticator for this action.';
  end if;
$guard$;
begin
  foreach target in array array[
    'account_private.deletion_preflight()'::regprocedure,
    'account_private.begin_deletion(uuid,text,text)'::regprocedure,
    'safety_private.require_staff()'::regprocedure
  ] loop
    body := pg_get_functiondef(target);
    if body !~ E'\nbegin\r?\n' or position('SECURITY DEFINER' in body) = 0
      or position(guard in body) <> 0 then
      raise exception 'Review unexpected definition for %', target;
    end if;
    execute regexp_replace(body,E'\nbegin\r?\n',E'\nbegin' || guard);
  end loop;
end;
$install$;
notify pgrst, 'reload schema';
commit;
