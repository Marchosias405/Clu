begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
set local timezone = 'UTC';
select no_plan();

create function pg_temp.uid(n integer) returns uuid language sql immutable as $$
  select ('cb730000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.login(n integer) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.uid(n)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', pg_temp.uid(n), 'session_id', pg_temp.uid(n + 100))::text, true);
end;
$$;
create function pg_temp.local_today() returns date language sql stable as $$
  select (now() at time zone 'America/Vancouver')::date;
$$;

-- Keep the fixture independent of the exam calendar and future seed terms.
-- Only this transaction sees the shifted dates.
update public.academic_terms
set starts_on = pg_temp.local_today() - 240, ends_on = pg_temp.local_today() - 150, status = 'past'
where not review_only and ends_on >= pg_temp.local_today() - 120;
insert into public.academic_terms(id, code, display_name, year, season, starts_on, ends_on, status)
values (pg_temp.uid(200), '2097-fall', 'Fall 2097', 2097, 'fall',
        pg_temp.local_today() - 120, pg_temp.local_today() - 1, 'past');
insert into public.courses(id, code, title, term_id, campus_id, status)
values (pg_temp.uid(201), 'REST 101', 'Break roster fixture', pg_temp.uid(200),
        (select id from public.campuses where slug = 'burnaby'), 'active');

insert into auth.users(id, email, email_confirmed_at, raw_app_meta_data)
select pg_temp.uid(n), 'break-roster-' || n || '@sfu.ca', now(), '{"provider":"email"}'::jsonb
from generate_series(1, 4) n;
update public.profiles set display_name = 'Roster Student', major = 'Physics', year_of_study = 2,
  campus_id = (select id from public.campuses where slug = 'burnaby'),
  is_discoverable = id <> pg_temp.uid(3), onboarding_completed_at = now()
where id in (select pg_temp.uid(n) from generate_series(1, 4) n);
insert into auth.sessions(id, user_id, created_at)
select pg_temp.uid(n + 100), pg_temp.uid(n), now() from generate_series(1, 4) n;

-- Students 1–3 joined during the last instant of the final day. Student 4
-- joined exactly at local midnight, already too late for this roster.
insert into public.course_memberships(course_id, profile_id, status, joined_at)
select pg_temp.uid(201), pg_temp.uid(n), 'enrolled',
       (pg_temp.local_today()::timestamp at time zone 'America/Vancouver')
       - case when n = 4 then interval '0' else interval '1 microsecond' end
from generate_series(1, 4) n;

set local role authenticated;
select pg_temp.login(1);
select throws_ok($$select * from public.get_course_classmates(pg_temp.uid(201))$$, 'P0001',
  'Classmate discovery is unavailable for this course.',
  'A completed term without a scheduled successor does not expose the roster indefinitely');

reset role;
insert into public.academic_terms(id, code, display_name, year, season, starts_on, ends_on, status)
values (pg_temp.uid(202), '2098-spring', 'Spring 2098', 2098, 'spring',
        pg_temp.local_today() + 1, pg_temp.local_today() + 120, 'upcoming'),
       (pg_temp.uid(203), '2098-summer', 'Summer 2098', 2098, 'summer',
        pg_temp.local_today() + 130, pg_temp.local_today() + 240, 'upcoming');

set local role authenticated;
select pg_temp.login(1);
select results_eq(
  $$select profile_id, display_name, can_view_profile, is_sfu_verified
    from public.get_course_classmates(pg_temp.uid(201))$$,
  $$select pg_temp.uid(2), 'Roster Student'::text, true, true$$,
  'The legacy roster only shows eligible discoverable students');
select results_eq(
  $$select profile_id, display_name, can_view_profile, is_sfu_verified
    from public.get_course_classmates_v2(pg_temp.uid(201)) order by profile_id nulls last$$,
  $$select pg_temp.uid(2), 'Roster Student'::text, true, true
    union all select null::uuid, 'Classmate'::text, false, null::boolean$$,
  'On break, hidden peers are anonymous and midnight joiners are excluded');
select pg_temp.login(4);
select throws_ok($$select * from public.get_course_classmates(pg_temp.uid(201))$$, 'P0001',
  'Classmate discovery is unavailable for this course.', 'Joining at the cutoff cannot unlock the roster');
select throws_ok($$select * from public.get_course_classmates_v2(pg_temp.uid(201))$$, 'P0001',
  'Classmate discovery is unavailable for this course.', 'Late joiners cannot access anonymous cards');
select pg_temp.login(3);
select results_eq(
  $$select profile_id, display_name, can_view_profile, is_sfu_verified
    from public.get_course_classmates(pg_temp.uid(201)) order by profile_id$$,
  $$select pg_temp.uid(n), 'Classmate'::text, false, null::boolean from generate_series(1, 2) n order by n$$,
  'A hidden viewer still gets only the reciprocal privacy preview during a break');

select pg_temp.login(1);
select lives_ok($$select public.set_student_block(pg_temp.uid(2), true, 0)$$,
  'An eligible classmate can still block a visible peer');
select is((select count(*) from public.get_course_classmates(pg_temp.uid(201))), 0::bigint,
  'A blocked peer disappears from the break roster');
select pg_temp.login(2);
select is((select count(*) from public.get_course_classmates(pg_temp.uid(201))), 0::bigint,
  'Blocking also hides the other side of the pair');
select pg_temp.login(1);
select lives_ok($$select public.set_student_block(pg_temp.uid(2), false, 1)$$, 'Unblocking succeeds');
select pg_temp.login(2);
select results_eq($$select profile_id from public.get_course_classmates(pg_temp.uid(201))$$,
  $$select pg_temp.uid(1)$$, 'Unblocking restores the mutually eligible classmate');

select is(public.leave_my_course(pg_temp.uid(201)), 'left', 'A student can leave during the break');
select throws_ok($$select * from public.get_course_classmates(pg_temp.uid(201))$$, 'P0001',
  'You must be enrolled in this course to view classmates.', 'Leaving preserves the nonmember error');
select is(public.join_my_course(pg_temp.uid(201)), 'rejoined', 'The student rejoins after exams');
select throws_ok($$select * from public.get_course_classmates(pg_temp.uid(201))$$, 'P0001',
  'Classmate discovery is unavailable for this course.', 'A late rejoin cannot restore the old roster');
select pg_temp.login(1);
select is((select count(*) from public.get_course_classmates(pg_temp.uid(201))), 0::bigint,
  'The late rejoin also makes the student ineligible as a peer');

-- Deliberately stale flags and another future term must not prolong access.
reset role;
update public.academic_terms set status = 'current' where id = pg_temp.uid(200);
update public.academic_terms set starts_on = pg_temp.local_today() where id = pg_temp.uid(202);
set local role authenticated;
select pg_temp.login(1);
select throws_ok($$select * from public.get_course_classmates(pg_temp.uid(201))$$, 'P0001',
  'Classmate discovery is unavailable for this course.',
  'The first successor starts today. Stale current and upcoming flags cannot keep the old roster open');

select * from finish();
rollback;
