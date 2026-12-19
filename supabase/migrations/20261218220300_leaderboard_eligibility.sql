begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Internal ranking and authorization for both the board and chat. This
-- contains private IDs, so only the owner may call it from the functions below.
create or replace function points_private.leaderboard_access()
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
    -- Set form of active_student and account_allowed_for. Let the planner
    -- discard retained wallets together instead of doing a function call
    -- per inactive account when there aren't 50 eligible students.
    join public.profiles candidate on candidate.id = w.profile_id
    join auth.users u on u.id = candidate.id
    where candidate.onboarding_completed_at is not null
      and nullif(btrim(candidate.display_name), '') is not null
      and candidate.deleted_at is null and u.deleted_at is null
      and not coalesce(u.is_anonymous, false)
      and (u.banned_until is null or u.banned_until <= now())
      and not exists (select 1 from account_private.deletions d where d.profile_id = candidate.id)
      and not exists (select 1 from safety_private.account_standing s
                      where s.profile_id = candidate.id and s.suspended_until > now())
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
create or replace function request_private.points_leaderboard()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  viewer uuid := auth.uid();
begin
  return (
    select jsonb_build_object(
      'identity_private', coalesce(mine.identity_private, true),
      'revision', coalesce(mine.revision, viewer),
      -- Self only, from the same snapshot as the board even when unranked.
      'viewer', jsonb_build_object('display_name', self.display_name,
        'major', self.major, 'is_discoverable', self.is_discoverable),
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
    left join public.profiles self on self.id = actor.id
    left join points_private.leaderboard_preferences mine on mine.profile_id = actor.id
  );
end;
$$;

commit;
