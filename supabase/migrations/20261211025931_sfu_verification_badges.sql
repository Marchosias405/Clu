begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Publish only the badge on rows already visible under profile RLS. Membership
-- and its mailbox fingerprint stay private and remain the source for access checks.
lock table account_private.sfu_memberships in share row exclusive mode;
alter table public.profiles add column is_sfu_verified boolean not null default false;

create function account_private.sync_sfu_verification_badge()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op <> 'INSERT' then
    update public.profiles set is_sfu_verified = false
    where id = old.profile_id and is_sfu_verified;
  end if;
  if tg_op <> 'DELETE' then
    update public.profiles set is_sfu_verified = true
    where id = new.profile_id and not is_sfu_verified;
  end if;
  return null;
end;
$$;
revoke all on function account_private.sync_sfu_verification_badge() from public, anon, authenticated, service_role;
create trigger sync_sfu_verification_badge
after insert or delete or update of profile_id on account_private.sfu_memberships
for each row execute function account_private.sync_sfu_verification_badge();

update public.profiles p set is_sfu_verified = true
from account_private.sfu_memberships m where m.profile_id = p.id;

drop function public.get_course_classmates(uuid);
create function public.get_course_classmates(p_course_id uuid)
returns table (
  profile_id uuid, display_name text, major text, year_of_study smallint,
  campus_id uuid, campus_display_name text, avatar_path text, shared_interests text[],
  shared_interest_count integer, same_campus boolean, interests text[], can_view_profile boolean,
  is_sfu_verified boolean
)
language sql stable security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select classmates.*,
    case when classmates.can_view_profile then (
      select p.is_sfu_verified from public.profiles p where p.id = classmates.profile_id
    ) end
  from courses_private.get_course_classmates(p_course_id) classmates;
$$;
revoke all on function public.get_course_classmates(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_course_classmates(uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
