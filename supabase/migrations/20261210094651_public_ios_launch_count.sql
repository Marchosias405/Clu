-- Expose one scalar to the landing page while keeping membership records private.
create schema landing_private;
revoke all on schema landing_private from public;
grant usage on schema landing_private to anon, authenticated, service_role;

create function landing_private.verified_student_count()
returns bigint
language sql stable security definer
set search_path = ''
as $$
  select count(*)
  from account_private.sfu_memberships as membership
  join public.profiles as profile on profile.id = membership.profile_id
  join auth.users as account on account.id = profile.id
  where profile.deleted_at is null and account.deleted_at is null
$$;

create function public.ios_launch_count()
returns bigint
language sql stable security invoker
set search_path = ''
as $$
  select landing_private.verified_student_count()
$$;

revoke all on function landing_private.verified_student_count() from public;
revoke all on function public.ios_launch_count() from public;
grant execute on function landing_private.verified_student_count() to anon, authenticated, service_role;
grant execute on function public.ios_launch_count() to anon, authenticated, service_role;
