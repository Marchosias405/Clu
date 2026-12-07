begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function pg_temp.uid(n integer) returns uuid language sql immutable as $$
  select ('cb700000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.login(n integer) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.uid(n)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.uid(n), 'session_id', pg_temp.uid(n + 100))::text, true);
end;
$$;
insert into auth.users(id, email, email_confirmed_at)
select pg_temp.uid(n), 'class-visibility-' || n || '@test.local', now() from generate_series(1, 4) n;
update public.profiles set display_name = 'Visibility Tester', major = 'Physics', year_of_study = 2,
  campus_id = (select id from public.campuses where slug = 'burnaby'),
  is_discoverable = id in (pg_temp.uid(2), pg_temp.uid(4)), onboarding_completed_at = now()
where id in (select pg_temp.uid(n) from generate_series(1, 4) n);
insert into auth.sessions(id, user_id, created_at)
select pg_temp.uid(n + 100), pg_temp.uid(n), now() from generate_series(1, 4) n;
insert into public.academic_terms(id, code, display_name, year, season, starts_on, ends_on, status)
values (pg_temp.uid(200), '2097-fall', 'Fall 2097', 2097, 'fall', '2097-09-01', '2097-12-31', 'current');
insert into public.courses(id, code, title, term_id, campus_id, status)
values (pg_temp.uid(201), 'PRIV 101', 'Roster privacy fixture', pg_temp.uid(200), (select id from public.campuses where slug = 'burnaby'), 'active');
insert into public.course_memberships(course_id, profile_id, status)
select pg_temp.uid(201), pg_temp.uid(n), 'enrolled' from generate_series(1, 3) n;
insert into public.profile_interests(profile_id, interest_id)
select pg_temp.uid(2), i.id from public.interests i where i.slug in ('coding', 'badminton')
union all select pg_temp.uid(1), i.id from public.interests i where i.slug = 'coding';
insert into public.profile_social_links(profile_id, platform, value, is_visible)
values (pg_temp.uid(2), 'instagram', 'visibility_fixture', true);
insert into storage.objects(bucket_id, name, owner_id) values ('avatars', pg_temp.uid(2)::text || '/roster.jpg', pg_temp.uid(2)::text);
update public.profiles set avatar_path = pg_temp.uid(2)::text || '/roster.jpg' where id = pg_temp.uid(2);

select ok(not has_function_privilege('anon', 'public.get_course_classmates(uuid)', 'execute'), 'Anonymous users cannot read a class roster');
set local role authenticated;
select pg_temp.login(1);
select results_eq(
  $$select profile_id, display_name, major, year_of_study, campus_id, campus_display_name, avatar_path,
           same_campus, can_view_profile, interests, shared_interests, shared_interest_count
    from public.get_course_classmates(pg_temp.uid(201))$$,
  $$select pg_temp.uid(2), 'Classmate'::text, 'Physics'::text, 2::smallint, null::uuid, null::text, null::text,
           false, false, array['Badminton','Coding'], array['Coding'], 1$$,
  'Hidden viewer gets only the academic and interest preview of eligible classmates');
select is((select count(*) from public.profiles where id = pg_temp.uid(2)), 0::bigint, 'Peer profile is unavailable by ID');
select is((select count(*) from public.profile_social_links where profile_id = pg_temp.uid(2)), 0::bigint, 'Direct social links stay private');
select is((select count(*) from public.profile_interests where profile_id = pg_temp.uid(2)), 0::bigint, 'Direct peer interest rows stay private outside the roster');
select is((select count(*) from storage.objects where bucket_id = 'avatars' and name = pg_temp.uid(2)::text || '/roster.jpg'), 0::bigint,
  'A previously known avatar path cannot be read from Storage with the hidden account');
select is((select count(*) from public.profiles where id = auth.uid()), 1::bigint, 'Hidden viewer can open their own profile');
select is((select count(*) from public.profile_interests where profile_id = auth.uid()), 1::bigint, 'Hidden viewer can manage their own interests');

update public.profiles set is_discoverable = true where id = auth.uid();
select results_eq(
  $$select profile_id, display_name, avatar_path, same_campus, can_view_profile from public.get_course_classmates(pg_temp.uid(201))$$,
  $$select pg_temp.uid(2), 'Visibility Tester'::text, pg_temp.uid(2)::text || '/roster.jpg', true, true$$,
  'Sharing again restores names, photos and profile navigation only for discoverable classmates');
select is((select count(*) from public.profiles where id = pg_temp.uid(2)), 1::bigint, 'Visible peers can open the full profile');
select is((select count(*) from public.profile_social_links where profile_id = pg_temp.uid(2)), 1::bigint, 'Visible peers can read shared social links');
select is((select count(*) from storage.objects where bucket_id = 'avatars' and name = pg_temp.uid(2)::text || '/roster.jpg'), 1::bigint,
  'Visible peers can request the approved profile photo');
reset role;
update public.profile_visibility_cooldowns set hide_available_at = clock_timestamp() where profile_id = pg_temp.uid(1);
set local role authenticated;
update public.profiles set is_discoverable = false where id = auth.uid();
select is((select count(*) from public.profiles where id = pg_temp.uid(2)), 0::bigint, 'Opting out immediately restricts the old profile URL again');
select public.set_student_block(pg_temp.uid(2), true, 0);
select results_eq($$select profile_id, display_name from public.get_my_blocked_students()$$,
  $$select pg_temp.uid(2), 'Student'::text$$, 'Managing a roster block does not reveal a masked student name');
select is((select count(*) from public.get_course_classmates(pg_temp.uid(201))), 0::bigint, 'An anonymous classmate is still excluded when blocked');
select public.set_student_block(pg_temp.uid(2), false, 1);
select is((select count(*) from public.get_course_classmates(pg_temp.uid(201))), 1::bigint, 'Unblocking restores the anonymous card');
select pg_temp.login(2);
select is((select count(*) from public.get_course_classmates(pg_temp.uid(201))), 0::bigint, 'The opted-out viewer stays hidden from their classmates');
select pg_temp.login(4);
select throws_ok($$select * from public.get_course_classmates(pg_temp.uid(201))$$, 'P0001',
  'You must be enrolled in this course to view classmates.', 'A nonmember cannot browse even anonymous cards');
select * from finish();
rollback;
