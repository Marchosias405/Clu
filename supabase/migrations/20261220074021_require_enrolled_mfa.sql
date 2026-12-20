-- Protect all sign-in methods for the same Clu identity. A pending setup must
-- never lock somebody out. Only Auth can mark the additional factor verified.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- PostgREST has just one pre-request hook. Refuse a conflicting installation
-- instead of silently replacing another environment's checks.
do $$
begin
  if exists (
    select 1
    from pg_catalog.pg_db_role_setting s, unnest(s.setconfig) setting
    where s.setrole in (0, 'authenticator'::regrole)
      and s.setdatabase in (0, (select oid from pg_catalog.pg_database where datname = current_database()))
      and split_part(setting, '=', 1) = 'pgrst.db_pre_request'
      and split_part(setting, '=', 2) <> ''
  ) or nullif(current_setting('pgrst.db_pre_request', true), '') is not null then
    raise exception 'Review the existing PostgREST pre-request hook before installing Clu MFA';
  end if;
end $$;

create schema mfa_private;
revoke all on schema mfa_private from public, anon, authenticated, service_role;
grant usage on schema mfa_private to anon, authenticated, service_role;

-- For enrolled users, check only the caller's Auth records. Match a live
-- session to the token. An older AAL1 token cannot inherit an upgrade, and an
-- AAL2 token alone cannot override a revoked session or a removed factor.
create function mfa_private.session_allowed() returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when auth.uid() is null then false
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
  end;
$$;
revoke all on function mfa_private.session_allowed() from public, anon, authenticated, service_role;
grant execute on function mfa_private.session_allowed() to authenticated;

-- A table policy alone does not gate RPCs backed by SECURITY DEFINER code.
-- PostgREST runs this function in the request role before any route, including
-- incomplete-profile, moderation and account-deletion RPCs. The transaction-
-- local marker proves the hook actually ran, even across a config reload.
create function mfa_private.check_api_request() returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user = 'authenticated' then
    if not mfa_private.session_allowed() then
      raise exception using errcode = '42501', message = 'Complete two-step verification in Clu to continue.';
    end if;
    perform set_config('clu.mfa_checked_user', auth.uid()::text, true);
  end if;
end $$;
revoke all on function mfa_private.check_api_request() from public, anon, authenticated, service_role;
grant execute on function mfa_private.check_api_request() to anon, authenticated, service_role;

-- Offer authenticator setup only if the API enforced the check on this very
-- request. Normal app suspension rules apply to authenticator setup.
create function public.is_mfa_enforcement_ready() returns boolean
language sql stable security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select coalesce(
    current_setting('clu.mfa_checked_user', true) = auth.uid()::text
    and mfa_private.session_allowed(), false
  );
$$;
revoke all on function public.is_mfa_enforcement_ready() from public, anon, authenticated, service_role;
grant execute on function public.is_mfa_enforcement_ready() to authenticated;

-- Storage and Realtime do not use PostgREST. Apply the same restriction to
-- their policies and Clu's RLS tables without granting any new row access.
do $$
declare
  target regclass;
begin
  foreach target in array array[
    'storage.objects', 'realtime.messages',
    'public.profiles', 'public.profile_interests', 'public.profile_social_links',
    'public.profile_visibility_cooldowns', 'public.campuses', 'public.interests',
    'public.academic_terms', 'public.courses', 'public.course_memberships',
    'public.requests', 'public.delivery_request_details', 'public.pickup_request_details',
    'public.event_help_request_details', 'public.study_help_request_details',
    'public.request_offers', 'public.offer_notifications', 'public.request_offer_history',
    'public.points_wallets', 'public.points_ledger', 'public.request_point_reservations',
    'public.request_ratings', 'public.conversations', 'public.direct_conversation_pairs',
    'public.messages', 'public.request_conversations', 'public.conversation_members',
    'public.group_conversations', 'public.group_membership_periods',
    'public.group_conversation_invitations', 'public.notifications'
  ]::regclass[] loop
    execute format(
      'create policy require_enrolled_mfa on %s as restrictive for all to authenticated
         using ((select mfa_private.session_allowed()))
         with check ((select mfa_private.session_allowed()))',
      target
    );
  end loop;
end $$;

alter role authenticator set pgrst.db_pre_request = 'mfa_private.check_api_request';
notify pgrst, 'reload config';
notify pgrst, 'reload schema';
commit;
