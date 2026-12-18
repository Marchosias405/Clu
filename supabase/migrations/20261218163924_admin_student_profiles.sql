-- The profile directory is a separate admin projection. Do not expand student
-- RLS or put private profile fields into the general moderator report snapshot.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Acquire the affected relations up front. Abort rather than holding a
-- partial set of DDL locks while an account edit or deletion is in flight.
lock table public.profiles, storage.objects in access exclusive mode nowait;
lock table public.profile_interests, public.profile_social_links,
  safety_private.enforcement_actions in share row exclusive mode nowait;

create function safety_private.require_profile_admin() returns uuid
language plpgsql security invoker set search_path = '' as $$
begin
  perform safety_private.check_account_access();
  perform safety_private.require_decision_actor();
  return safety_private.require_appeal_admin();
end;
$$;

-- Suspended students remain reviewable. Staff, deleted and unfinished
-- accounts are never entries, including on a direct lookup by UUID.
create view safety_private.reviewable_students with (security_invoker = true) as
select p.id, p.display_name, p.major, p.is_discoverable, p.year_of_study,
       p.campus_id, p.is_sfu_verified, p.avatar_path, p.updated_at
from public.profiles p join auth.users u on u.id = p.id
where p.deleted_at is null and u.deleted_at is null and not coalesce(u.is_anonymous, false)
  and p.onboarding_completed_at is not null and nullif(btrim(p.display_name), '') is not null
  and not exists (select 1 from account_private.deletions d where d.profile_id = p.id)
  and not exists (select 1 from safety_private.staff_roles s where s.profile_id = p.id and s.enabled);
revoke all on safety_private.reviewable_students from public, anon, authenticated, service_role;

-- The existing direct context and sanction RPCs use this resolver both before
-- and after locking the target. Apply the same eligibility to older clients.
create or replace function safety_private.direct_target(p_target_type text,p_target_id uuid)
returns table(subject_id uuid,label text,updated_at timestamptz,evidence jsonb)
language plpgsql security invoker set search_path='' as $$
begin
  if p_target_type='student' then
    perform safety_private.require_profile_admin();
    return query select p.id,p.display_name,p.updated_at,jsonb_build_object('display_name',p.display_name)
    from safety_private.reviewable_students p where p.id=p_target_id;
  elsif p_target_type='request' then
    return query select r.owner_id,r.title,r.updated_at,jsonb_build_object('title',r.title,'description',r.description,
      'category',r.category,'points',r.points,'status',r.status)
    from public.requests r where r.id=p_target_id and r.moderation_removed_at is null;
  elsif p_target_type='course_review' then
    return query select r.author_id,r.course_code||' · '||t.display_name,r.updated_at,
      jsonb_build_object('course_code',r.course_code,'term_name',t.display_name,'difficulty',r.difficulty,
        'workload',r.workload,'grade',r.grade,'comment',r.comment,'tips',r.tips,'instructor',r.instructor,'created_at',r.created_at)
    from course_reviews_private.reviews r join public.academic_terms t on t.id=r.term_id
    where r.id=p_target_id and r.removed_at is null and r.archived_at is null;
  else raise exception using errcode='22023',message='Invalid admin target.';
  end if;
end $$;

create function safety_private.list_admin_student_profiles(p_search text, p_after_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := safety_private.require_profile_admin();
  results jsonb;
begin
  if p_search is null or char_length(p_search) > 80 then
    raise exception using errcode = '22023', message = 'Search by up to 80 characters.';
  end if;
  select coalesce(jsonb_agg(to_jsonb(item) order by item.profile_id), '[]'::jsonb) into results
  from (
    select p.id as profile_id, p.display_name, p.major, p.is_discoverable,
           coalesce(s.warning_count, 0) as warning_count, s.suspended_until
    from safety_private.reviewable_students p
    left join safety_private.account_standing s on s.profile_id = p.id
    where p.id <> actor and (p_after_id is null or p.id > p_after_id)
      and strpos(lower(p.display_name), lower(btrim(p_search))) > 0
    order by p.id limit 20
  ) item;
  return results;
end;
$$;

create function safety_private.get_admin_student_profile(p_profile_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := safety_private.require_profile_admin();
  student safety_private.reviewable_students;
  context jsonb;
begin
  -- Serialize the snapshot with profile edits and direct_action's version check.
  perform 1 from public.profiles where id = p_profile_id and id <> actor for share;
  select * into student from safety_private.reviewable_students where id = p_profile_id and id <> actor;
  if not found then
    raise exception using errcode = '42501', message = 'Student profile unavailable.';
  end if;
  context := safety_private.direct_context('student', student.id);
  return context || jsonb_build_object(
    'is_discoverable', student.is_discoverable, 'is_sfu_verified', student.is_sfu_verified,
    'avatar_path', case when account_private.avatar_folder(student.avatar_path) = student.id
                        then student.avatar_path end,
    'evidence', (context->'evidence') || jsonb_build_object(
      'major', student.major, 'year_of_study', student.year_of_study,
      'campus', (select c.display_name from public.campuses c where c.id = student.campus_id),
      'interests', (select string_agg(i.display_name, ', ' order by i.display_name)
                    from public.profile_interests pi join public.interests i on i.id = pi.interest_id
                    where pi.profile_id = student.id and i.is_active),
      'instagram', (select l.value from public.profile_social_links l
                    where l.profile_id = student.id and l.platform = 'instagram' and l.is_visible),
      'linkedin', (select l.value from public.profile_social_links l
                   where l.profile_id = student.id and l.platform = 'linkedin' and l.is_visible)
    )
  );
end;
$$;

create function public.list_admin_student_profiles(p_search text default '', p_after_id uuid default null)
returns jsonb language sql security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select safety_private.list_admin_student_profiles(p_search, p_after_id);
$$;
create function public.get_admin_student_profile(p_profile_id uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select safety_private.get_admin_student_profile(p_profile_id);
$$;

-- A read-only Storage GET cannot take the RPC session locks. Check live role,
-- session, account standing and exact current path on each authenticated read.
create function safety_private.can_review_profile_photo(p_path text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from safety_private.staff_roles r
    join auth.sessions s on s.user_id = r.profile_id
    join auth.users u on u.id = r.profile_id
    where r.profile_id = auth.uid() and r.enabled and r.role = 'admin'
      and s.id::text = auth.jwt()->>'session_id'
      and (s.not_after is null or s.not_after > clock_timestamp())
      and u.email_confirmed_at is not null and safety_private.active_student(r.profile_id)
  ) and exists (
    select 1 from safety_private.reviewable_students p
    where p.id = account_private.avatar_folder(p_path) and p.id <> auth.uid() and p.avatar_path = p_path
  );
$$;
create policy admin_read_current_student_photo on storage.objects for select to authenticated
using (bucket_id = 'avatars' and storage.allow_only_operation('storage.object.get_authenticated')
       and safety_private.can_review_profile_photo(name));

-- Temporarily suppress peer reads (including photo and shared links via
-- profile RLS) without rewriting either visibility preference or cooldown.
create function safety_private.peer_profile_available(p_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select courses_private.viewer_shares_profile() and safety_private.account_allowed_for(p_id)
    and exists (select 1 from public.profiles p where p.id = p_id and p.is_discoverable
                and p.deleted_at is null and p.onboarding_completed_at is not null
                and not safety_private.pair_blocked(auth.uid(), p.id));
$$;
revoke all on function safety_private.peer_profile_available(uuid) from public, anon, authenticated, service_role;
grant execute on function safety_private.peer_profile_available(uuid) to authenticated;
create policy suspend_student_profile_discovery on public.profiles as restrictive for select to authenticated
using (id = (select auth.uid()) or safety_private.peer_profile_available(id));

-- The roster runs as its owner and includes a limited preview for private
-- viewers. Exclude suspended classmates from both projections.
create or replace function courses_private.get_course_classmates(p_course_id uuid)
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
    and safety_private.account_allowed_for(p.id)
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

-- Child edits must also invalidate a pending sanction on an older profile.
-- prepare_profile_write sets updated_at, without changing either privacy choice.
create function safety_private.touch_reviewed_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.profile_id <> new.profile_id) then
    update public.profiles set updated_at = now() where id = old.profile_id and deleted_at is null;
  end if;
  if tg_op <> 'DELETE' then
    update public.profiles set updated_at = now() where id = new.profile_id and deleted_at is null;
  end if;
  return null;
end;
$$;
create trigger touch_profile_interests_for_review after insert or update or delete on public.profile_interests
for each row execute function safety_private.touch_reviewed_profile();
create trigger touch_social_links_for_review after insert or update or delete on public.profile_social_links
for each row execute function safety_private.touch_reviewed_profile();

-- Enforce the student-facing explanation even for callers bypassing the form.
create function safety_private.validate_student_notice() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.reason is null or char_length(regexp_replace(new.reason, '^[[:space:]]+|[[:space:]]+$', '', 'g'))
      not between 10 and 2000 then
    raise exception using errcode = '22023', message = 'Explain this decision in 10 to 2000 characters.';
  end if;
  return new;
end;
$$;
create trigger validate_student_notice before insert on safety_private.enforcement_actions
for each row when (new.kind in ('warn', 'suspend_7_days')) execute function safety_private.validate_student_notice();

revoke all on function safety_private.require_profile_admin(), safety_private.touch_reviewed_profile(),
  safety_private.validate_student_notice(), safety_private.can_review_profile_photo(text),
  safety_private.list_admin_student_profiles(text, uuid), safety_private.get_admin_student_profile(uuid),
  public.list_admin_student_profiles(text, uuid), public.get_admin_student_profile(uuid)
from public, anon, authenticated, service_role;
grant execute on function safety_private.can_review_profile_photo(text),
  safety_private.list_admin_student_profiles(text, uuid), safety_private.get_admin_student_profile(uuid),
  public.list_admin_student_profiles(text, uuid), public.get_admin_student_profile(uuid)
to authenticated;
notify pgrst, 'reload schema';
commit;
