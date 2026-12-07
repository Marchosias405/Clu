begin;

-- The service-only issuer returns a code or a named outcome. Returning a
-- conflict normally commits the request against the signed-in caller’s quota.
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
  if exists(select from account_private.sfu_memberships where mailbox=address_key) then return 'email_in_use'; end if;
  code:=upper(encode(extensions.gen_random_bytes(5),'hex'));
  insert into account_private.sfu_challenges values(p_user_id,address_key,
    points_private.email_fingerprint(p_user_id::text||':'||code),issued_at+interval '10 minutes',0)
    on conflict(profile_id) do update set mailbox=excluded.mailbox,code_hash=excluded.code_hash,
      expires_at=excluded.expires_at,attempts=0;
  return code;
end;
$$;

create or replace function account_private.confirm_my_sfu_email(p_code text) returns boolean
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

commit;
