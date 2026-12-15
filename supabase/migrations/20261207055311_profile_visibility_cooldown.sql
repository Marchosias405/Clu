begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Existing visible profiles have no recorded opt-in time and can hide immediately.
create table public.profile_visibility_cooldowns (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  hide_available_at timestamptz not null
);
alter table public.profile_visibility_cooldowns enable row level security;
revoke all on table public.profile_visibility_cooldowns from public, anon, authenticated, service_role;
grant select on table public.profile_visibility_cooldowns to authenticated;
create policy read_own_visibility_cooldown on public.profile_visibility_cooldowns
  for select to authenticated using (
    profile_id = (select auth.uid()) and (select safety_private.account_allowed())
  );

-- The profile row lock serializes visibility changes across devices. Record the
-- deadline within the same transaction as the visibility setting.
create function account_private.apply_profile_visibility_cooldown()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  deadline timestamptz;
begin
  if new.is_discoverable then
    insert into public.profile_visibility_cooldowns (profile_id, hide_available_at)
    values (new.id, clock_timestamp() + interval '4 hours')
    on conflict (profile_id) do update set hide_available_at = excluded.hide_available_at;
  else
    -- Students only have UPDATE on their own row and cannot set deleted_at.
    -- Deletion tombstones and administrative removals must take effect immediately.
    if new.deleted_at is null and new.id = auth.uid() then
      select hide_available_at into deadline
      from public.profile_visibility_cooldowns where profile_id = new.id;
      if deadline > clock_timestamp() then
        raise exception using errcode = 'P0001',
          message = 'Profile must remain visible for four hours after sharing.',
          detail = to_char(deadline at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
      end if;
    end if;
    delete from public.profile_visibility_cooldowns where profile_id = new.id;
  end if;
  return new;
end;
$$;
revoke all on function account_private.apply_profile_visibility_cooldown()
  from public, anon, authenticated, service_role;

create trigger apply_profile_visibility_cooldown
before update on public.profiles for each row
when (old.is_discoverable is distinct from new.is_discoverable)
execute function account_private.apply_profile_visibility_cooldown();

notify pgrst, 'reload schema';
commit;
