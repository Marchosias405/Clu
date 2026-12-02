begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- The profiles SELECT policy needs the caller's setting without re-entering
-- the same RLS policy. The predicate accepts no client-supplied identity.
create function courses_private.viewer_shares_profile()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.is_discoverable
      and p.onboarding_completed_at is not null and p.display_name is not null
      and p.deleted_at is null
  );
$$;
revoke all on function courses_private.viewer_shares_profile() from public, anon, authenticated, service_role;
grant execute on function courses_private.viewer_shares_profile() to authenticated;

-- Interest, social-link and peer-avatar SELECT policies also check the target
-- in public.profiles as the caller, so this boundary applies to their direct reads.
create policy reciprocal_profile_visibility on public.profiles as restrictive for select to authenticated
using (id = (select auth.uid()) or (select courses_private.viewer_shares_profile()));

-- Add the public preview fields together with the existing roster fields.
drop function public.get_course_classmates(uuid);
drop function courses_private.get_course_classmates(uuid);
create function courses_private.get_course_classmates(p_course_id uuid)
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
begin
  perform safety_private.check_account_access();
  if viewer_id is null then raise exception 'Authentication is required.'; end if;
  select p.campus_id into viewer_campus from public.profiles p where p.id = viewer_id;
  if not found then raise exception 'Profile is unavailable.'; end if;

  select c.status, t.status, c.code, c.term_id into course_status, term_status, course_code, course_term
  from public.courses c join public.academic_terms t on t.id = c.term_id where c.id = p_course_id;
  if not found then raise exception 'Course not found.'; end if;
  if course_status = 'archived' or term_status <> 'current' then
    raise exception 'Classmate discovery is unavailable for this course.';
  end if;
  if not exists (select 1 from public.course_memberships cm
                 where cm.course_id = p_course_id and cm.profile_id = viewer_id and cm.status = 'enrolled') then
    raise exception 'You must be enrolled in this course to view classmates.';
  end if;

  return query
  select p.id, case when viewer_shares then p.display_name else 'Classmate' end,
         p.major, p.year_of_study,
         case when viewer_shares then p.campus_id end,
         case when viewer_shares then campus.display_name end,
         case when viewer_shares then p.avatar_path end,
         details.shared_names, cardinality(details.shared_names),
         viewer_shares and coalesce(p.campus_id = viewer_campus, false),
         details.interest_names, viewer_shares
  from public.profiles p
  left join public.campuses campus on campus.id = p.campus_id
  cross join lateral (
    select coalesce(array_agg(i.display_name order by i.display_name), '{}'::text[]) as interest_names,
           coalesce(array_agg(i.display_name order by i.display_name)
             filter (where mine.interest_id is not null), '{}'::text[]) as shared_names
    from public.profile_interests peer
    join public.interests i on i.id = peer.interest_id and i.is_active
    left join public.profile_interests mine on mine.profile_id = viewer_id and mine.interest_id = peer.interest_id
    where peer.profile_id = p.id
  ) details
  where p.id <> viewer_id and p.is_discoverable and p.deleted_at is null
    and p.onboarding_completed_at is not null and p.display_name is not null
    and not safety_private.pair_blocked(viewer_id, p.id)
    and exists (
      select 1 from public.courses offering
      join public.course_memberships cm on cm.course_id = offering.id
      where offering.code = course_code and offering.term_id = course_term and offering.status <> 'archived'
        and cm.profile_id = p.id and cm.status = 'enrolled'
    )
  order by cardinality(details.shared_names) desc,
           case when viewer_shares then lower(p.display_name) end, p.id;
end;
$$;

create function public.get_course_classmates(p_course_id uuid)
returns table (
  profile_id uuid, display_name text, major text, year_of_study smallint,
  campus_id uuid, campus_display_name text, avatar_path text, shared_interests text[],
  shared_interest_count integer, same_campus boolean, interests text[], can_view_profile boolean
)
language sql stable security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select * from courses_private.get_course_classmates(p_course_id);
$$;
revoke all on function public.get_course_classmates(uuid), courses_private.get_course_classmates(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.get_course_classmates(uuid), courses_private.get_course_classmates(uuid)
  to authenticated;

-- Blocking a masked classmate must keep their name masked in the management list.
create or replace function safety_private.blocked_students(p_limit integer, p_offset integer)
returns table(profile_id uuid, display_name text, blocked_at timestamptz, revision text)
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := safety_private.require_actor();
  reveal_names boolean := courses_private.viewer_shares_profile();
begin
  if p_limit is null or p_limit < 1 or p_limit > 50 or p_offset is null or p_offset < 0 or p_offset > 10000 then
    raise exception 'Invalid blocked students page' using errcode = '22023';
  end if;
  return query
    select b.blocked_id, case when reveal_names and p.is_discoverable then coalesce(nullif(btrim(p.display_name), ''), 'Student') else 'Student' end,
           b.blocked_at, b.revision::text
    from safety_private.student_blocks b join public.profiles p on p.id = b.blocked_id
    where b.blocker_id = actor and b.is_blocked
    order by b.blocked_at desc, b.blocked_id limit p_limit offset p_offset;
end;
$$;
commit;
