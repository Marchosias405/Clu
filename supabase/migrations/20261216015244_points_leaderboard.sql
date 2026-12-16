begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Take the index, foreign key and trigger locks in account-deletion order.
-- If a writer is already active, abort before DDL instead of waiting while
-- holding another lock that the writer might still need.
lock table public.points_wallets in share mode nowait;
lock table public.profiles, account_private.deletions in share row exclusive mode nowait;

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

-- Internal ranking and authorization for both the board and chat. This
-- contains private IDs, so only the owner may call it from the functions below.
create function points_private.leaderboard_access()
returns table (rank_position bigint, profile_id uuid, balance bigint, access_level text)
language plpgsql stable security invoker set search_path = '' as $$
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

  return query
  with leaders as materialized (
    select w.profile_id, w.balance
    from public.points_wallets w
    where safety_private.active_student(w.profile_id)
    order by w.balance desc, w.profile_id
    limit 50
  )
  -- Keep the same slots across viewers. Filtering out blocks before the
  -- limit would let block/unblock differences identify a private student.
  -- Name sharing is independent of profile visibility. Additional details
  -- require reciprocal profile access even on the viewer's own card.
  select row_number() over (order by l.balance desc, l.profile_id), l.profile_id, l.balance,
    case
      when pref.identity_private is distinct from false
        or safety_private.pair_blocked(viewer, p.id) then 'anonymous'
      when viewer_shares and p.is_discoverable then 'profile'
      else 'name'
    end
  from leaders l
  join public.profiles p on p.id = l.profile_id
  left join points_private.leaderboard_preferences pref on pref.profile_id = p.id;
end;
$$;
revoke all on function points_private.leaderboard_access() from public, anon, authenticated, service_role;

-- Only the bounded, redacted result crosses the owner-only wallet RLS boundary.
-- Never return a peer's opt-in flag or any stable identifier on a private row.
create function request_private.points_leaderboard()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  viewer uuid := auth.uid();
begin
  return (
    select jsonb_build_object(
      'identity_private', coalesce(mine.identity_private, true),
      'revision', coalesce(mine.revision, viewer),
      'entries', coalesce((
        select jsonb_agg(jsonb_build_object(
          'rank', c.rank_position, 'points', c.balance, 'major', p.major, 'is_self', p.id = viewer,
          'access_level', c.access_level,
          'display_name', case when c.access_level in ('name', 'profile') then p.display_name end,
          'profile_id', case when c.access_level = 'profile' then p.id end,
          'avatar_path', case when c.access_level = 'profile' then p.avatar_path end,
          'is_sfu_verified', case when c.access_level = 'profile' then p.is_sfu_verified end,
          'year_of_study', case when c.access_level = 'profile' then p.year_of_study end,
          'interests', case when c.access_level = 'profile' then array(
            select i.display_name from public.profile_interests pi
            join public.interests i on i.id = pi.interest_id and i.is_active
            where pi.profile_id = p.id order by i.display_name
          ) end
        ) order by c.rank_position)
        from points_private.leaderboard_access() c
        join public.profiles p on p.id = c.profile_id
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
    -- Retrying a stale revision cannot succeed. Return a conflict immediately.
    raise exception 'Leaderboard privacy changed. Refresh and review your choice.' using errcode = 'PT409';
  end if;
  return request_private.points_leaderboard();
end;
$$;

create function request_private.start_leaderboard_conversation(p_profile_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  viewer uuid := auth.uid();
begin
  perform safety_private.check_account_access();
  perform messaging_private.require_actor(true);
  if p_profile_id is null or p_profile_id = viewer then
    raise exception 'Choose another student.' using errcode = '22023';
  end if;

  -- Reject unauthorized requests before acquiring locks on another student.
  if not exists (
    select 1 from points_private.leaderboard_access() c
    where c.profile_id = p_profile_id and c.access_level = 'profile'
  ) then
    raise exception 'Leaderboard profile unavailable.' using errcode = '42501';
  end if;

  -- Account deletion takes SHARE ROW EXCLUSIVE on public tables in name
  -- order, then updates conversations before profiles. Reserve the first DM
  -- write table in that order before taking profile locks, even on reuse.
  -- ROW EXCLUSIVE permits other chats while excluding concurrent deletion.
  lock table public.conversation_members in row exclusive mode;

  -- Use the ordinary DM/block lock order. Hold both profile switches and the
  -- recipient's board opt-in through creation, including when a pair exists.
  perform safety_private.lock_pair(viewer, p_profile_id);
  perform 1 from points_private.leaderboard_preferences pref
    join public.profiles peer on peer.id = pref.profile_id
    join public.profiles sender on sender.id = viewer
    where pref.profile_id = p_profile_id and not pref.identity_private
      and peer.is_discoverable and sender.is_discoverable
    for share of pref, peer, sender;

  -- A fresh snapshot after waiting for locks rechecks the live session,
  -- ranking, moderation, blocks and SFU access, even for an existing chat.
  if not found or not exists (
    select 1 from points_private.leaderboard_access() c
    where c.profile_id = p_profile_id and c.access_level = 'profile'
  ) then
    raise exception 'Leaderboard profile unavailable.' using errcode = '42501';
  end if;
  return messaging_private.start_direct(p_profile_id);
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

create function public.start_leaderboard_conversation(p_profile_id uuid)
returns uuid language sql security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select request_private.start_leaderboard_conversation(p_profile_id);
$$;

revoke all on function request_private.start_leaderboard_conversation(uuid),
  public.start_leaderboard_conversation(uuid), request_private.points_leaderboard(),
  request_private.set_leaderboard_privacy(boolean,uuid), public.get_points_leaderboard(),
  public.set_leaderboard_privacy(boolean,uuid) from public, anon, authenticated, service_role;
grant execute on function request_private.start_leaderboard_conversation(uuid),
  public.start_leaderboard_conversation(uuid), request_private.points_leaderboard(),
  request_private.set_leaderboard_privacy(boolean,uuid), public.get_points_leaderboard(),
  public.set_leaderboard_privacy(boolean,uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
