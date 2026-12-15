begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- A revision changes only with visibility, so photo and profile edits do
-- not invalidate the student's choice. Existing rows use their ID until
-- the first transition. Neither new column requires a table rewrite.
alter table public.profiles
  add column visibility_revision uuid,
  add column share_for_four_hours uuid;
grant update (share_for_four_hours) on public.profiles to authenticated;

create function account_private.acknowledge_profile_sharing()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if current_user = 'authenticated' then
    if new.share_for_four_hours is not null then
      if old.is_discoverable or not new.is_discoverable
          or new.share_for_four_hours <> coalesce(old.visibility_revision, old.id) then
        raise exception using errcode = 'P0001',
          message = 'Profile visibility changed. Review the setting and try again.';
      end if;
    elsif new.is_discoverable and not old.is_discoverable then
      -- Older clients echo their last switch value with unrelated edits.
      -- Accept those edits while keeping the profile private.
      new.is_discoverable := false;
    end if;
  end if;
  new.share_for_four_hours := null;
  if new.is_discoverable is distinct from old.is_discoverable then
    new.visibility_revision := gen_random_uuid();
  end if;
  return new;
end;
$$;
revoke all on function account_private.acknowledge_profile_sharing()
  from public, anon, authenticated, service_role;

-- BEFORE triggers fire by name. Consume consent before the existing
-- apply_profile_visibility_cooldown trigger checks for a transition.
create trigger acknowledge_profile_sharing
before update on public.profiles for each row
execute function account_private.acknowledge_profile_sharing();

notify pgrst, 'reload schema';
commit;
