begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- A missing preference is private. Opting in never modifies a profile, its
-- discoverability revision, or the separate four-hour sharing cooldown.
create table points_private.leaderboard_preferences (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  identity_private boolean not null,
  revision uuid not null default gen_random_uuid()
);
alter table points_private.leaderboard_preferences enable row level security;
revoke all on points_private.leaderboard_preferences from public, anon, authenticated, service_role;

-- Ordinary account deletion keeps a profile tombstone, so a foreign key alone
-- would leave this choice behind. Only the new preference is removed here.
create function points_private.clear_leaderboard_preference()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  delete from points_private.leaderboard_preferences where profile_id = new.profile_id;
  return null;
end;
$$;
revoke all on function points_private.clear_leaderboard_preference()
  from public, anon, authenticated, service_role;
create trigger clear_leaderboard_preference after insert on account_private.deletions
  for each row execute function points_private.clear_leaderboard_preference();

-- Match the total in get_my_points(), including reservations. The server can
-- stop at 50 eligible wallets without sorting or disclosing the entire ledger.
create index points_wallets_leaderboard_idx on public.points_wallets (balance desc, profile_id);

-- Only the bounded, redacted result crosses the owner-only wallet RLS boundary.
-- Never return a peer's opt-in flag or any stable identifier on a private row.
create function request_private.points_leaderboard()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  viewer uuid := auth.uid();
  viewer_shares boolean;
begin
  perform safety_private.check_account_access();
  if viewer is null or not safety_private.active_student(viewer) or not exists (
    select 1 from auth.sessions s
    where s.user_id = viewer and s.id::text = (auth.jwt()->>'session_id')
      and (s.not_after is null or s.not_after > clock_timestamp())
  ) then
    raise exception 'Sign in with a completed student profile to view the leaderboard.' using errcode = '42501';
  end if;
  viewer_shares := courses_private.viewer_shares_profile();

  return (
    with leaders as materialized (
      select w.profile_id, w.balance
      from public.points_wallets w
      where safety_private.active_student(w.profile_id)
      order by w.balance desc, w.profile_id
      limit 50
    ), cards as materialized (
      -- Keep the same slots across viewers. Filtering out blocks before the
      -- limit would let block/unblock differences identify a private student.
      select row_number() over (order by l.balance desc, l.profile_id) as position,
        l.balance, p.id, p.major, p.display_name, p.avatar_path, p.is_sfu_verified,
        pref.identity_private is false and p.is_discoverable and
          (p.id = viewer or (viewer_shares and not safety_private.pair_blocked(viewer, p.id)))
          as show_identity
      from leaders l
      join public.profiles p on p.id = l.profile_id
      left join points_private.leaderboard_preferences pref on pref.profile_id = p.id
    )
    select jsonb_build_object(
      'identity_private', coalesce(mine.identity_private, true),
      'revision', coalesce(mine.revision, viewer),
      'entries', coalesce((
        select jsonb_agg(jsonb_build_object(
          'rank', c.position, 'points', c.balance, 'major', c.major, 'is_self', c.id = viewer,
          'profile_id', case when c.show_identity then c.id end,
          'display_name', case when c.show_identity then c.display_name end,
          'avatar_path', case when c.show_identity then c.avatar_path end,
          'is_sfu_verified', case when c.show_identity then c.is_sfu_verified end
        ) order by c.position)
        from cards c
      ), '[]'::jsonb)
    )
    from (values (viewer)) as actor(id)
    left join points_private.leaderboard_preferences mine on mine.profile_id = actor.id
  );
end;
$$;

create function request_private.set_leaderboard_privacy(p_identity_private boolean, p_revision uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := auth.uid();
begin
  perform safety_private.check_account_access();
  -- Serialize with account deletion and sign-out before saving consent.
  perform 1 from auth.users u join auth.sessions s on s.user_id = u.id
    where u.id = viewer and s.id::text = (auth.jwt()->>'session_id')
      and (s.not_after is null or s.not_after > clock_timestamp())
    for share of u, s;
  if not found or not safety_private.active_student(viewer) then
    raise exception 'Sign in with a completed student profile to change leaderboard privacy.' using errcode = '42501';
  end if;
  if p_identity_private is null or p_revision is null then
    raise exception 'Choose a leaderboard privacy setting and refresh before saving.' using errcode = '22023';
  end if;

  -- The caller's own ID is the initial revision. Duplicate first saves or
  -- stale updates from another device must not undo a newer privacy choice.
  if p_revision = viewer then
    insert into points_private.leaderboard_preferences(profile_id, identity_private)
      values (viewer, p_identity_private) on conflict (profile_id) do nothing;
  else
    update points_private.leaderboard_preferences
      set identity_private = p_identity_private, revision = gen_random_uuid()
      where profile_id = viewer and revision = p_revision;
  end if;
  if not found then
    raise exception 'Leaderboard privacy changed. Refresh and review your choice.' using errcode = '40001';
  end if;
  return request_private.points_leaderboard();
end;
$$;

create function public.get_points_leaderboard()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select request_private.points_leaderboard();
$$;

create function public.set_leaderboard_privacy(p_identity_private boolean, p_revision uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select request_private.set_leaderboard_privacy(p_identity_private, p_revision);
$$;

revoke all on function request_private.points_leaderboard(),
  request_private.set_leaderboard_privacy(boolean,uuid), public.get_points_leaderboard(),
  public.set_leaderboard_privacy(boolean,uuid) from public, anon, authenticated, service_role;
grant execute on function request_private.points_leaderboard(),
  request_private.set_leaderboard_privacy(boolean,uuid), public.get_points_leaderboard(),
  public.set_leaderboard_privacy(boolean,uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
