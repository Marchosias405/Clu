-- Count every send attempt against the same account window. Keep unverified
-- setup traffic independent of verified recipients on other accounts.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Both callers lock the live account, then the recipient in its purpose
-- namespace. Count after acquiring both locks so concurrent sends serialize.
create function mfa_private.recovery_send_limited(
  p_user_id uuid, p_recipient bytea, p_purpose text, checked_at timestamptz
) returns boolean language sql stable security invoker set search_path = '' as $$
  with account_sends as (
    select requested_at from mfa_private.sfu_recovery_attempts
      where user_id=p_user_id and requested_at>checked_at-interval '1 hour'
    union all
    select requested_at from mfa_private.backup_email_attempts
      where user_id=p_user_id and requested_at>checked_at-interval '1 hour'
  ), recipient_sends as (
    select requested_at from mfa_private.sfu_recovery_attempts
      where p_purpose='signin' and mailbox=p_recipient and requested_at>checked_at-interval '1 hour'
    union all
    select requested_at from mfa_private.backup_email_attempts
      where purpose=p_purpose and recipient=p_recipient and requested_at>checked_at-interval '1 hour'
  )
  select exists (select 1 from account_sends
      having count(*)>=5 or max(requested_at)>checked_at-interval '60 seconds')
    or exists (select 1 from recipient_sends
      having count(*)>=5 or max(requested_at)>checked_at-interval '60 seconds');
$$;
revoke all on function mfa_private.recovery_send_limited(uuid,bytea,text,timestamptz)
  from public, anon, authenticated, service_role;

-- Retain the existing RPC signatures, grants, proof binding and session checks.
create or replace function mfa_private.process_sfu_recovery(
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
    if mfa_private.recovery_send_limited(p_user_id, known_mailbox, 'signin', checked_at)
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

create or replace function mfa_private.process_backup_email(
  p_user_id uuid,p_session_id uuid,p_aal text,p_email text,p_backup_email text,
  p_action text,p_digest text,p_revision text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  denied constant jsonb := '{"status":"denied"}';
  invalid constant jsonb := '{"status":"invalid"}';
  signing_in boolean := p_action in ('send-backup-email','verify-backup-email');
  sending boolean := p_action in ('send-backup-setup','send-backup-email');
  operation text := case when signing_in then 'signin' else 'setup' end;
  saved mfa_private.backup_emails%rowtype;
  pending mfa_private.backup_email_attempts%rowtype;
  started_at timestamptz;
  session_end timestamptz;
  session_factor uuid;
  checked_at timestamptz;
  verified uuid[];
  login_key bytea;
  address_key bytea;
  quota_key bytea;
  binding_key bytea;
  submitted bytea;
  current_revision text;
  same_login boolean;
begin
  if p_action is null or p_action not in ('backup-status','send-backup-setup','verify-backup-setup',
       'remove-backup-email','send-backup-email','verify-backup-email')
    or p_aal is distinct from (case when signing_in then 'aal1' else 'aal2' end)
  then return denied; end if;

  -- Lock in the same order as the original SFU flow, including a live Auth
  -- session and its factor. A caller holding only an email grant stays AAL1.
  select s.created_at,s.not_after,s.factor_id into started_at,session_end,session_factor
    from auth.users u join auth.sessions s on s.user_id=u.id
    where u.id=p_user_id and u.email=p_email and s.id=p_session_id
      and s.aal::text=p_aal and s.oauth_client_id is null and nullif(u.email_change,'') is null
      and u.email_confirmed_at is not null
    for update of u for share of s;
  if not found or started_at is null or started_at > clock_timestamp() or session_end <= clock_timestamp()
    or not safety_private.active_student(p_user_id) then return denied; end if;
  perform 1 from auth.mfa_factors where user_id=p_user_id order by id for share;
  perform 1 from auth.identities where user_id=p_user_id order by id for share;
  select array_agg(f.id order by f.id) into verified from auth.mfa_factors f
    where f.user_id=p_user_id and f.status='verified' and f.factor_type='totp';
  if verified is null or (not signing_in and (session_factor=any(verified)) is not true)
    or (signing_in and (session_factor is not null or exists
      (select from mfa_private.sfu_recovery_sessions where session_id=p_session_id)))
  then return denied; end if;
  login_key := mfa_private.backup_login_key(p_user_id);
  if login_key is null or exists (select from safety_private.staff_roles where profile_id=p_user_id) then
    if p_action='backup-status' then return '{"status":"ineligible","revision":"none"}'; end if;
    return denied;
  end if;
  select * into saved from mfa_private.current_backup(p_user_id);
  current_revision := coalesce(saved.revision::text,'none');
  if p_action='backup-status' then
    return jsonb_build_object('status',case when saved.user_id is null then 'empty' else 'configured' end,
      'revision',current_revision);
  end if;
  if p_action in ('send-backup-setup','remove-backup-email')
     and p_revision is distinct from current_revision then return '{"status":"conflict"}'; end if;
  if p_action='remove-backup-email' then
    if saved.user_id is null then return '{"status":"conflict"}'; end if;
    delete from mfa_private.backup_emails where user_id=p_user_id and revision=saved.revision;
    perform mfa_private.invalidate_backup_access(p_user_id);
    return '{"status":"removed"}';
  end if;

  p_backup_email := lower(btrim(p_backup_email) collate "C");
  if p_digest is null or p_digest collate "C" !~ '^[0-9a-f]{64}$'
    or p_backup_email is null or length(p_backup_email)>254
    or length(split_part(p_backup_email,'@',1))>64
    or p_backup_email collate "C" !~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z]{2,63}$'
    or p_backup_email ~ '^[.]|[.][.]|[.]@'
  then return denied; end if;
  same_login := mfa_private.mailbox_group(p_backup_email)=mfa_private.mailbox_group(p_email)
    or exists (select from auth.identities i where i.user_id=p_user_id
      and mfa_private.mailbox_group(i.email)=mfa_private.mailbox_group(p_backup_email));
  if not signing_in and same_login then return '{"status":"same_email"}'; end if;
  address_key := points_private.email_fingerprint('clu-backup-mail:' || p_backup_email);
  if signing_in then
    if saved.user_id is null then
      -- The original method still requires an exact, separately verified SFU
      -- mailbox. Never pass a non-SFU domain to the legacy mailbox normalizer.
      if p_backup_email collate "C" !~ '^[a-z0-9][a-z0-9._-]{0,63}@sfu[.]ca$' then
        if sending then return '{"status":"ignored"}'; end if;
        return invalid;
      end if;
      return mfa_private.process_sfu_recovery(p_user_id,p_session_id,p_aal,p_email,p_backup_email,
        case when sending then 'send' else 'verify' end,p_digest);
    end if;
    select x.binding into binding_key from mfa_private.sfu_recovery_state(p_user_id,p_session_id) x
      where x.mailbox=saved.mailbox;
    if not found then return denied; end if;
  else
    binding_key := points_private.email_fingerprint('clu-setup:' || jsonb_build_array(
      p_user_id,p_session_id,encode(login_key,'hex'),verified,current_revision)::text);
  end if;
  -- Use the same quota key on a correct or incorrect login guess. This
  -- prevents disclosing which inbox matched through account rate limits.
  if signing_in then
    quota_key := saved.recipient;
  elsif split_part(p_backup_email,'@',2)='sfu.ca' then
    -- Share the verified destination key with the original SFU sign-in path.
    quota_key := account_private.sfu_mailbox_key(p_backup_email);
  else
    quota_key := points_private.email_fingerprint('clu-backup-quota:' ||
      case when mfa_private.mailbox_group(p_backup_email)='@sfu.ca'
        then split_part(split_part(p_backup_email,'@',1),'+',1) || '@sfu.ca'
        else mfa_private.mailbox_group(p_backup_email) end);
  end if;
  if sending then
    perform pg_advisory_xact_lock(hashtextextended(encode(quota_key,'hex'),
      case when signing_in then 37025 else 37026 end));
  end if;
  checked_at := clock_timestamp();
  if session_end <= checked_at or (signing_in and sending and started_at < checked_at-interval '30 minutes')
  then return denied; end if;
  submitted := points_private.email_fingerprint('clu-backup-proof:' || operation || ':' ||
    p_user_id::text || ':' || p_session_id::text || ':' || encode(address_key,'hex') || ':' || p_digest);
  if sending then
    if mfa_private.recovery_send_limited(p_user_id, quota_key, operation, checked_at)
    then return '{"status":"limited"}'; end if;
    delete from mfa_private.backup_email_attempts where id in (
      select id from mfa_private.backup_email_attempts where requested_at<=checked_at-interval '1 hour'
      order by requested_at limit 100 for update skip locked
    );
    if signing_in and (same_login or saved.mailbox is distinct from address_key) then
      insert into mfa_private.backup_email_attempts(user_id,session_id,requested_at,purpose)
        values(p_user_id,p_session_id,checked_at,operation);
      return '{"status":"ignored"}';
    end if;
    update mfa_private.backup_email_attempts set proof=null
      where user_id=p_user_id and purpose=operation and proof is not null;
    insert into mfa_private.backup_email_attempts(user_id,session_id,requested_at,purpose,recipient,binding,proof)
      values(p_user_id,p_session_id,checked_at,operation,quota_key,binding_key,submitted);
    return '{"status":"sent"}';
  end if;

  select * into pending from mfa_private.backup_email_attempts where user_id=p_user_id
    and session_id=p_session_id and purpose=operation and proof is not null for update;
  if not found or pending.requested_at <= checked_at-interval '10 minutes'
    or pending.binding is distinct from binding_key then return invalid; end if;
  if submitted is distinct from pending.proof or same_login
    or (signing_in and saved.mailbox is distinct from address_key) then
    update mfa_private.backup_email_attempts set failures=failures+1,
      proof=case when failures<4 then proof end where id=pending.id;
    return invalid;
  end if;
  if signing_in then
    update mfa_private.backup_email_attempts set proof=null where id=pending.id;
    insert into mfa_private.sfu_recovery_sessions(session_id,user_id,verified_at,binding)
      values(p_session_id,p_user_id,clock_timestamp(),binding_key);
    return '{"status":"granted"}';
  end if;
  insert into mfa_private.backup_emails(user_id,mailbox,recipient,login_binding,factors)
    values(p_user_id,address_key,pending.recipient,login_key,verified)
    on conflict(user_id) do update set mailbox=excluded.mailbox,recipient=excluded.recipient,revision=excluded.revision,
      login_binding=excluded.login_binding,factors=excluded.factors;
  perform mfa_private.invalidate_backup_access(p_user_id);
  return '{"status":"configured"}';
end $$;

commit;
