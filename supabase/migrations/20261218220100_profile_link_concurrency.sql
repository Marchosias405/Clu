-- Keep child review revisions independent of public.profiles. A direct
-- Instagram UPDATE and a LinkedIn-first replacement must acquire the same
-- per-owner lock BEFORE either takes a link row, including on direct DML.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
lock table public.profiles, public.profile_social_links, public.profile_interests
  in share row exclusive mode nowait;

create table safety_private.profile_review_edits (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  changed_at timestamptz not null
);
alter table safety_private.profile_review_edits enable row level security;
revoke all on table safety_private.profile_review_edits from public, anon, authenticated, service_role;

create function safety_private.lock_profile_edits() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  -- RLS limits authenticated child writes to auth.uid(). All statements in
  -- the replacement RPC share this transaction lock with direct writes.
  if auth.uid() is not null then
    perform pg_advisory_xact_lock(hashtextextended('clu:profile-edits:' || auth.uid()::text, 0));
  end if;
  return null;
end;
$$;
revoke all on function safety_private.lock_profile_edits() from public, anon, authenticated, service_role;
create trigger serialize_social_link_edits before insert or update or delete on public.profile_social_links
  for each statement execute function safety_private.lock_profile_edits();
create trigger serialize_interest_edits before insert or update or delete on public.profile_interests
  for each statement execute function safety_private.lock_profile_edits();

-- begin_deletion clears the actor after authorization and locks every
-- public table against writes before removing children, clearing the SFU
-- badge and tombstoning the profile. A read may still hold a shared lock.
create function safety_private.in_profile_deletion_cleanup() returns boolean
language sql volatile security invoker set search_path = '' as $$
  select auth.uid() is null and current_setting('request.jwt.claims', true) is not distinct from '{}'
    and exists (select from pg_catalog.pg_locks where pid = pg_backend_pid()
      and locktype = 'relation' and relation = 'public.profiles'::regclass
      and mode = 'ShareRowExclusiveLock' and granted);
$$;
revoke all on function safety_private.in_profile_deletion_cleanup() from public, anon, authenticated, service_role;

-- A delete must also advance the revision, even for the last link. Keep only
-- one timestamp per profile. Do not retain deleted values or interest IDs.
create or replace function safety_private.touch_reviewed_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  subject uuid;
begin
  if tg_op = 'DELETE' and safety_private.in_profile_deletion_cleanup() then
    return null;
  end if;
  for subject in
    select distinct id from (values
      (case when tg_op <> 'INSERT' then old.profile_id end),
      (case when tg_op <> 'DELETE' then new.profile_id end)
    ) changed(id) where id is not null
  loop
    -- Privileged cleanup may have cleared auth.uid() or moved a child.
    -- Do not wait for a conflicting review after acquiring a child row.
    if not pg_try_advisory_xact_lock(hashtextextended('clu:profile-edits:' || subject::text, 0)) then
      raise exception using errcode='55P03', message='Profile update in progress. Please retry.';
    end if;
    insert into safety_private.profile_review_edits as e (profile_id, changed_at)
    select p.id, greatest(clock_timestamp(), p.updated_at + interval '1 microsecond')
    from public.profiles p where p.id = subject and p.deleted_at is null
    on conflict (profile_id) do update
      set changed_at = greatest(excluded.changed_at, e.changed_at + interval '1 microsecond');
  end loop;
  return null;
end;
$$;

-- Match JavaScript trim() for newly chosen names, including NBSP, while
-- allowing unrelated edits to legacy profiles. Existing blank names are
-- presented to admins under the same fallback as the client.
create function safety_private.trim_review_text(value text) returns text
language sql immutable strict security invoker set search_path = '' as $$
  select nullif(btrim(value,
    U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'), '');
$$;
-- Use the same explicit whitespace set for notices on every database locale.
create or replace function safety_private.validate_student_notice() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if coalesce(char_length(safety_private.trim_review_text(new.reason)), 0) not between 10 and 2000 then
    raise exception using errcode='22023', message='Explain this decision in 10 to 2000 characters.';
  end if;
  return new;
end;
$$;
create function safety_private.check_profile_revision() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.display_name is not null and (tg_op = 'INSERT' or old.display_name is distinct from new.display_name)
    and safety_private.trim_review_text(new.display_name) is null then
    raise exception using errcode='22023',message='Display name cannot be empty.';
  end if;
  -- Hold the same lock as a child edit until commit so a later child
  -- timestamp cannot mask an uncommitted profile change. This trigger
  -- already owns the profile row, so never wait for the lock here.
  if tg_op = 'UPDATE' then
    -- Removing the verified membership clears the badge before deleted_at
    -- is set. Ordinary verification changes must still acquire the lock.
    if new.deleted_at is null
       and not pg_try_advisory_xact_lock(hashtextextended('clu:profile-edits:' || new.id::text, 0))
       and not (old.is_sfu_verified and not new.is_sfu_verified
                and safety_private.in_profile_deletion_cleanup()) then
      raise exception using errcode='55P03', message='Profile update in progress. Please retry.';
    end if;
    new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 microsecond',
      (select changed_at + interval '1 microsecond' from safety_private.profile_review_edits where profile_id = new.id));
  end if;
  return new;
end;
$$;
revoke all on function safety_private.trim_review_text(text), safety_private.check_profile_revision()
  from public, anon, authenticated, service_role;
create trigger review_profile_revision before insert or update on public.profiles
  for each row execute function safety_private.check_profile_revision();

create or replace view safety_private.reviewable_students with (security_invoker = true) as
select p.id, coalesce(safety_private.trim_review_text(p.display_name), 'Unnamed student') as display_name,
       p.major, p.is_discoverable, p.year_of_study, p.campus_id, p.is_sfu_verified,
       p.avatar_path, greatest(p.updated_at, e.changed_at) as updated_at
from public.profiles p join auth.users u on u.id = p.id
left join safety_private.profile_review_edits e on e.profile_id = p.id
where p.deleted_at is null and u.deleted_at is null and not coalesce(u.is_anonymous, false)
  and p.onboarding_completed_at is not null and p.display_name is not null
  and not exists (select 1 from account_private.deletions d where d.profile_id = p.id)
  and not exists (select 1 from safety_private.staff_roles s where s.profile_id = p.id and s.enabled);

-- direct_action calls the resolver again after locking the profile. Child
-- revisions are stable from this point through evidence collection or the
-- decision. A conflicting edit is a retriable stale review, never a wait
-- for a student who may already hold a parent lock.
create or replace function safety_private.direct_target(p_target_type text,p_target_id uuid)
returns table(subject_id uuid,label text,updated_at timestamptz,evidence jsonb)
language plpgsql security invoker set search_path='' as $$
begin
  if p_target_type='student' then
    perform safety_private.require_profile_admin();
    if not pg_try_advisory_xact_lock_shared(hashtextextended('clu:profile-edits:' || p_target_id::text, 0)) then
      raise exception using errcode='PT409',message='This content changed. Reload before acting.';
    end if;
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

commit;
