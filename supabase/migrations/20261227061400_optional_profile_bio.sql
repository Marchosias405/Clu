begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Full-profile SELECT and owner-only UPDATE already use profiles RLS.
-- Keep the roster, requests, leaderboard and contact projections unchanged.
alter table public.profiles add column bio text
  constraint profiles_bio_length check (char_length(bio) between 1 and 150 and bio ~ '[^[:space:]]');
grant update (bio) on public.profiles to authenticated;

-- Deletion retains a tombstone for shared history. Never retain the bio on it.
create or replace function account_private.tombstone_profile() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.deleted_at is not null then
    new.onboarding_completed_at := null;
    new.bio := null;
  end if;
  return new;
end;
$$;

-- Include the bio only when an authorized admin opens a student for review.
create or replace function safety_private.get_admin_student_profile(p_profile_id uuid)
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
      'bio', (select p.bio from public.profiles p where p.id = student.id),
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

commit;
