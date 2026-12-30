-- A hidden classmate contributes only academic fields to a roster. Never
-- return a contact identifier, badge, interest match or ordering by private ID.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create function courses_private.get_course_classmates_v2(p_course_id uuid)
returns table (
  profile_id uuid, display_name text, major text, year_of_study smallint,
  campus_id uuid, campus_display_name text, avatar_path text, shared_interests text[],
  shared_interest_count integer, same_campus boolean, interests text[], can_view_profile boolean
)
language plpgsql stable security definer set search_path = '' as $$
declare
  viewer_id uuid := auth.uid();
  viewer_campus uuid;
  viewer_shares boolean := courses_private.viewer_shares_profile();
  course_status text;
  term_status text;
  course_code text;
  course_term uuid;
  campus_today date := (statement_timestamp() at time zone 'America/Vancouver')::date;
  term_start date;
  last_day date;
  next_start date;
  joined_before timestamptz;
  viewer_joined_at timestamptz;
begin
  perform safety_private.check_account_access();
  if viewer_id is null then raise exception 'Authentication is required.'; end if;
  select p.campus_id into viewer_campus from public.profiles p where p.id = viewer_id;
  if not found then raise exception 'Profile is unavailable.'; end if;

  select c.status, t.status, c.code, c.term_id, t.starts_on, t.ends_on
    into course_status, term_status, course_code, course_term, term_start, last_day
  from public.courses c join public.academic_terms t on t.id = c.term_id
  where c.id = p_course_id and not t.review_only;
  if not found then raise exception 'Course not found.'; end if;
  if course_status = 'archived' or term_status not in ('current', 'past') then
    raise exception 'Classmate discovery is unavailable for this course.';
  end if;

  -- Check campus dates even if the worker hasn't rolled statuses over yet.
  -- Without a scheduled end to a break, do not extend roster access.
  if campus_today > last_day then
    select min(t.starts_on) into next_start from public.academic_terms t
    where not t.review_only and t.starts_on > term_start;
    if next_start is null or next_start <= campus_today then
      raise exception 'Classmate discovery is unavailable for this course.';
    end if;
    joined_before := (last_day + 1)::timestamp at time zone 'America/Vancouver';
  elsif term_status <> 'current' then
    raise exception 'Classmate discovery is unavailable for this course.';
  end if;

  select cm.joined_at into viewer_joined_at from public.course_memberships cm
  where cm.course_id = p_course_id and cm.profile_id = viewer_id and cm.status = 'enrolled';
  if not found then
    raise exception 'You must be enrolled in this course to view classmates.';
  end if;
  if joined_before is not null and (viewer_joined_at is null or viewer_joined_at >= joined_before) then
    raise exception 'Classmate discovery is unavailable for this course.';
  end if;

  return query
  select case when p.is_discoverable then p.id end,
         case when viewer_shares and p.is_discoverable then p.display_name else 'Classmate' end,
         p.major, p.year_of_study,
         case when viewer_shares and p.is_discoverable then p.campus_id end,
         case when viewer_shares and p.is_discoverable then campus.display_name end,
         case when viewer_shares and p.is_discoverable then p.avatar_path end,
         details.shared_names, cardinality(details.shared_names),
         viewer_shares and p.is_discoverable and coalesce(p.campus_id = viewer_campus, false),
         details.interest_names, viewer_shares and p.is_discoverable
  from public.profiles p
  left join public.campuses campus on campus.id = p.campus_id
  cross join lateral (
    select coalesce(array_agg(i.display_name order by i.display_name), '{}'::text[]) as interest_names,
           coalesce(array_agg(i.display_name order by i.display_name)
             filter (where mine.interest_id is not null), '{}'::text[]) as shared_names
    from public.profile_interests peer
    join public.interests i on i.id = peer.interest_id and i.is_active
    left join public.profile_interests mine on mine.profile_id = viewer_id and mine.interest_id = peer.interest_id
    where peer.profile_id = p.id and p.is_discoverable
  ) details
  where p.id <> viewer_id and p.deleted_at is null
    and safety_private.account_allowed_for(p.id)
    and p.onboarding_completed_at is not null and p.display_name is not null
    and not safety_private.pair_blocked(viewer_id, p.id)
    and exists (
      select 1 from public.courses offering
      join public.course_memberships cm on cm.course_id = offering.id
      where offering.code = course_code and offering.term_id = course_term and offering.status <> 'archived'
        and cm.profile_id = p.id and cm.status = 'enrolled'
        and (joined_before is null or cm.joined_at < joined_before)
    )
  order by cardinality(details.shared_names) desc,
           case when viewer_shares and p.is_discoverable then lower(p.display_name) end,
           case when p.is_discoverable then p.id end, p.major, p.year_of_study;
end;
$$;

revoke all on function courses_private.get_course_classmates_v2(uuid) from public, anon, authenticated, service_role;
grant execute on function courses_private.get_course_classmates_v2(uuid) to authenticated;

-- Old clients and group invitation pickers require a real ID for every row.
-- Both versions use the same eligibility, break cutoff and blocking rules.
create or replace function courses_private.get_course_classmates(p_course_id uuid)
returns table (
  profile_id uuid, display_name text, major text, year_of_study smallint,
  campus_id uuid, campus_display_name text, avatar_path text, shared_interests text[],
  shared_interest_count integer, same_campus boolean, interests text[], can_view_profile boolean
)
language sql stable security invoker set search_path = '' as $$
  select c.* from courses_private.get_course_classmates_v2(p_course_id) c
  where c.profile_id is not null;
$$;

create function public.get_course_classmates_v2(p_course_id uuid)
returns table (
  profile_id uuid, display_name text, major text, year_of_study smallint,
  campus_id uuid, campus_display_name text, avatar_path text, shared_interests text[],
  shared_interest_count integer, same_campus boolean, interests text[], can_view_profile boolean,
  is_sfu_verified boolean
)
language sql stable security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select c.*, case when c.can_view_profile then (
    select p.is_sfu_verified from public.profiles p where p.id = c.profile_id
  ) end
  from courses_private.get_course_classmates_v2(p_course_id) c;
$$;
revoke all on function public.get_course_classmates_v2(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_course_classmates_v2(uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
