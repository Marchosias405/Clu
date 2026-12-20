-- Service-role requests do not have the student's JWT in auth.jwt(). The
-- worker passes its validated assurance alongside the student/session pair.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Preserve the existing account checks, limits, retries and receipts. Only the
-- guarded definer below may delegate to the original reservation implementation.
alter function account_private.reserve_sfu_verification(uuid,uuid,text,text)
  rename to reserve_sfu_capacity;
revoke all on function account_private.reserve_sfu_capacity(uuid,uuid,text,text)
  from public, anon, authenticated, service_role;

create function account_private.reserve_sfu_verification(
  p_user_id uuid, p_session_id uuid, p_email text, p_inbox_key text, p_token_aal text
) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  -- Use the same locks as the capacity check. The user lock also serializes
  -- new factors referencing this user. Lock pending factors too so a promotion
  -- cannot commit between the assurance check and the reservation.
  perform 1 from auth.users u join auth.sessions s on s.user_id = u.id
    where u.id = p_user_id and s.id = p_session_id
    for update of u for share of s;
  if not found then
    raise exception using errcode = '42501', message = 'Sign in to verify an SFU email.';
  end if;
  perform 1 from auth.mfa_factors f where f.user_id = p_user_id order by f.id for share;

  -- Read again after taking the locks. A session upgrade never raises the
  -- assurance of an older first-factor token sent by the worker.
  if exists (
    select from auth.mfa_factors f where f.user_id = p_user_id and f.status = 'verified'
  ) and (p_token_aal is distinct from 'aal2' or not exists (
    select from auth.sessions s
    join auth.mfa_factors f on f.id = s.factor_id and f.user_id = s.user_id
    where s.id = p_session_id and s.user_id = p_user_id
      and s.aal = 'aal2' and f.status = 'verified'
      and (s.not_after is null or s.not_after > clock_timestamp())
  )) then
    raise exception using errcode = '42501', message = 'Complete two-step verification in Clu to continue.';
  end if;
  return account_private.reserve_sfu_capacity(p_user_id,p_session_id,p_email,p_inbox_key);
end;
$$;

-- The original public RPC and legacy issue_sfu_verification both use this
-- four-argument path. Without token evidence only unenrolled users qualify.
create function account_private.reserve_sfu_verification(
  p_user_id uuid, p_session_id uuid, p_email text, p_inbox_key text
) returns jsonb language sql security invoker set search_path = '' as $$
  select account_private.reserve_sfu_verification(p_user_id,p_session_id,p_email,p_inbox_key,null::text)
$$;

create function public.reserve_sfu_verification(
  p_user_id uuid, p_session_id uuid, p_email text, p_inbox_key text, p_token_aal text
) returns jsonb language sql security invoker set search_path = '' as $$
  select account_private.reserve_sfu_verification(p_user_id,p_session_id,p_email,p_inbox_key,p_token_aal)
$$;
revoke all on function account_private.reserve_sfu_verification(uuid,uuid,text,text),
  account_private.reserve_sfu_verification(uuid,uuid,text,text,text),
  public.reserve_sfu_verification(uuid,uuid,text,text,text)
  from public, anon, authenticated, service_role;
grant execute on function account_private.reserve_sfu_verification(uuid,uuid,text,text),
  account_private.reserve_sfu_verification(uuid,uuid,text,text,text),
  public.reserve_sfu_verification(uuid,uuid,text,text,text)
  to service_role;

notify pgrst, 'reload schema';
commit;
