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
insert into auth.users(id, email, email_confirmed_at, raw_app_meta_data)
select pg_temp.uid(n), 'class-visibility-' || n || case when n=3 then '@example.org' else '@sfu.ca' end,
  now(), '{"provider":"email"}'::jsonb from generate_series(1, 4) n;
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
create temp table classmate_dm(id uuid primary key);
grant select, insert on classmate_dm to authenticated;
create temp table classmate_request(id uuid primary key);
grant select, insert on classmate_request to authenticated;

select ok(not has_function_privilege('anon', 'public.get_course_classmates_v2(uuid)', 'execute')
      and not has_function_privilege('anon', 'courses_private.get_course_classmates_v2(uuid)', 'execute'),
  'Guests cannot request the roster or its private data source');
select ok(not has_function_privilege('anon', 'public.get_course_classmates(uuid)', 'execute'), 'Anonymous users cannot read a class roster');
select ok(not has_function_privilege('authenticated', 'safety_private.student_safety_allowed(uuid,uuid)', 'execute'),
  'The safety predicate cannot be used directly to look up arbitrary pairs');
select ok(not has_column_privilege('authenticated','public.profiles','is_sfu_verified','insert')
      and not has_column_privilege('authenticated','public.profiles','is_sfu_verified','update'),
  'Clients cannot set their own verification badge');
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
select is((select is_sfu_verified from public.get_course_classmates(pg_temp.uid(201))), null::boolean,
  'The masked roster withholds the verification status of a verified peer');
select is((select is_sfu_verified from public.profiles where id = auth.uid()), true,
  'A hidden student can see the verification earned by their confirmed SFU login');
select is((select count(*) from public.profile_social_links where profile_id = pg_temp.uid(2)), 0::bigint, 'Direct social links stay private');
select is((select count(*) from public.profile_interests where profile_id = pg_temp.uid(2)), 0::bigint, 'Direct peer interest rows stay private outside the roster');
select is((select count(*) from storage.objects where bucket_id = 'avatars' and name = pg_temp.uid(2)::text || '/roster.jpg'), 0::bigint,
  'A previously known avatar path cannot be read from Storage with the hidden account');
select is((select count(*) from public.profiles where id = auth.uid()), 1::bigint, 'Hidden viewer can open their own profile');
select is((select count(*) from public.profile_interests where profile_id = auth.uid()), 1::bigint, 'Hidden viewer can manage their own interests');
select throws_ok($$select public.set_student_block(pg_temp.uid(2), true, 0)$$, '42501', 'Student unavailable',
  'A hidden viewer cannot block a stranger by roster ID');

update public.profiles set is_discoverable = true, share_for_four_hours = coalesce(visibility_revision, id) where id = auth.uid();
select results_eq(
  $$select profile_id, display_name, avatar_path, same_campus, can_view_profile from public.get_course_classmates(pg_temp.uid(201))$$,
  $$select pg_temp.uid(2), 'Visibility Tester'::text, pg_temp.uid(2)::text || '/roster.jpg', true, true$$,
  'Sharing again restores names, photos and profile navigation only for discoverable classmates');
select is((select count(*) from public.profiles where id = pg_temp.uid(2)), 1::bigint, 'Visible peers can open the full profile');
select is((select is_sfu_verified from public.profiles where id = pg_temp.uid(2)), true,
  'A visible SFU classmate has a badge on their full profile');
select is((select is_sfu_verified from public.get_course_classmates(pg_temp.uid(201))), true,
  'A visible SFU classmate has a badge in the roster');
select is((select count(*) from public.profile_social_links where profile_id = pg_temp.uid(2)), 1::bigint, 'Visible peers can read shared social links');
select is((select count(*) from storage.objects where bucket_id = 'avatars' and name = pg_temp.uid(2)::text || '/roster.jpg'), 1::bigint,
  'Visible peers can request the approved profile photo');
select lives_ok($$select public.set_student_block(pg_temp.uid(2), true, 0)$$,
  'A viewer with full profile access can block a student');
reset role;
update public.profile_visibility_cooldowns set hide_available_at = clock_timestamp() where profile_id = pg_temp.uid(1);
set local role authenticated;
update public.profiles set is_discoverable = false where id = auth.uid();
select is((select count(*) from public.profiles where id = pg_temp.uid(2)), 0::bigint, 'Opting out immediately restricts the old profile URL again');
select results_eq($$select profile_id, display_name from public.get_my_blocked_students()$$,
  $$select pg_temp.uid(2), 'Student'::text$$, 'Managing a roster block does not reveal a masked student name');
select is((select count(*) from public.get_course_classmates(pg_temp.uid(201))), 0::bigint, 'An anonymous classmate is still excluded when blocked');
select is((select count(*) from public.get_course_classmates_v2(pg_temp.uid(201))), 1::bigint,
  'Only the unblocked anonymous student remains in the roster');
select pg_temp.login(2);
select is((select count(*) from public.get_course_classmates_v2(pg_temp.uid(201))), 1::bigint,
  'A hidden peer blocking the viewer is absent even as an anonymous card');
select pg_temp.login(1);
select public.set_student_block(pg_temp.uid(2), false, 1);
select is(public.set_student_block(pg_temp.uid(2), false, 1)->>'revision', '2',
  'An unblock can still be retried after losing profile visibility');
select throws_ok($$select public.set_student_block(pg_temp.uid(2), true, 2)$$, '42501', 'Student unavailable',
  'An old block revision does not grant another block');
select throws_ok($$select public.submit_safety_report(pg_temp.uid(401),'student',pg_temp.uid(2),'spam')$$,
  '42501', 'This report target is not available.', 'An old block revision does not grant a new report');
select is((select count(*) from public.get_course_classmates(pg_temp.uid(201))), 1::bigint, 'Unblocking restores the anonymous card');
select pg_temp.login(2);
select is((select count(*) from public.get_course_classmates(pg_temp.uid(201))), 0::bigint, 'Legacy rosters and group invitations still exclude hidden profiles');
select results_eq(
  $$select * from public.get_course_classmates_v2(pg_temp.uid(201))$$,
  $$select null::uuid, 'Classmate'::text, 'Physics'::text, 2::smallint,
           null::uuid, null::text, null::text, '{}'::text[], 0, false, '{}'::text[], false, null::boolean
    from generate_series(1, 2)$$,
  'A verified sharing classmate sees both hidden peers with only major and year, even with matching interests');
select pg_temp.login(4);
select throws_ok($$select * from public.get_course_classmates(pg_temp.uid(201))$$, 'P0001',
  'You must be enrolled in this course to view classmates.', 'A nonmember cannot browse even anonymous cards');
select throws_ok($$select * from public.get_course_classmates_v2(pg_temp.uid(201))$$, 'P0001',
  'You must be enrolled in this course to view classmates.', 'The new roster requires membership as well');
select pg_temp.login(2);
insert into classmate_request values (public.save_my_request(jsonb_build_object(
  'category','delivery','title','Classmate contact fixture','description','Please help with this request.',
  'campus_id',(select id from public.campuses where slug='burnaby'),'room_location','Library','points',10,
  'deadline_at','2099-01-01T00:00:00Z','item_size','small','details','{"pickup_location":"Cafe","dropoff_location":"Library"}'::jsonb)));
select pg_temp.login(3);
update public.profiles set is_discoverable = true, share_for_four_hours = coalesce(visibility_revision, id) where id = auth.uid();
select results_eq(
  $$select display_name, major, year_of_study, interests, avatar_path, can_view_profile from public.get_course_classmates(pg_temp.uid(201))$$,
  $$select 'Classmate'::text, 'Physics'::text, 2::smallint, array['Badminton','Coding'], null::text, false$$,
  'A discoverable personal-email account gets only the academic and interest preview');
select results_eq(
  $$select profile_id, display_name, major, year_of_study, interests, can_view_profile, is_sfu_verified
    from public.get_course_classmates_v2(pg_temp.uid(201)) order by profile_id nulls last$$,
  $$select pg_temp.uid(2), 'Classmate'::text, 'Physics'::text, 2::smallint, array['Badminton','Coding'], false, null::boolean
    union all select null::uuid, 'Classmate'::text, 'Physics'::text, 2::smallint, '{}'::text[], false, null::boolean$$,
  'Unverified viewers never receive a hidden identifier, interests or verification badge');
select is((select count(*) from public.profiles where id=pg_temp.uid(2)), 0::bigint, 'Full profile requires SFU verification');
select throws_ok($$select public.get_student_block_state(pg_temp.uid(2))$$, '42501', 'Student unavailable',
  'An unverified viewer cannot read a preview-only classmate’s block state');
select throws_ok($$select public.set_student_block(pg_temp.uid(2), true, 0)$$, '42501', 'Student unavailable',
  'Submitting a block directly with the roster UUID is rejected for an unverified viewer');
select throws_ok($$select public.submit_safety_report(pg_temp.uid(402),'student',pg_temp.uid(2),'spam')$$,
  '42501', 'This report target is not available.', 'An unverified viewer cannot report a preview-only classmate');
select is((select count(*) from public.profile_social_links where profile_id=pg_temp.uid(2)), 0::bigint, 'Social links require SFU verification');
select is((select count(*) from public.profile_interests where profile_id=pg_temp.uid(2)), 0::bigint, 'Raw peer interest rows require SFU verification');
select is((select count(*) from storage.objects where bucket_id='avatars' and name=pg_temp.uid(2)::text || '/roster.jpg'), 0::bigint,
  'The avatar path also requires verification');
select is(public.get_request_contact((select id from classmate_request),pg_temp.uid(2)),
  jsonb_build_object('profile_id',pg_temp.uid(2),'display_name','Visibility Tester','major','Physics','year_of_study',2,'campus_display_name',null),
  'A personal-email viewer sees the request contact name, major and year');
select is((public.get_profile_rating_summary(pg_temp.uid(2),(select id from classmate_request))->>'rating_count')::integer,0,
  'The request contact reliability summary remains available');
select throws_ok($$select public.start_direct_conversation(pg_temp.uid(2))$$, '42501',
  'Verify your SFU email to message classmates.', 'Sharing a course and enabling discovery do not unlock sending');
select throws_ok($$select public.start_request_contact_conversation((select id from classmate_request),pg_temp.uid(4))$$,
  '42501', null, 'An unrelated student cannot be introduced through someone else’s request');
select pg_temp.login(2);
insert into classmate_dm values (public.start_direct_conversation(pg_temp.uid(3)));
select is(public.get_my_conversation_summaries()->0->>'can_open_peer_profile', 'true',
  'A verified, sharing classmate can open the avatar from the inbox');
select pg_temp.login(3);
select is(public.get_my_conversation_summaries(), jsonb_build_array(public.get_conversation_summary((select id from classmate_dm))),
  'An empty course DM preserves the same server permissions as the thread');
select is(public.get_my_conversation_summaries()->0->>'can_open_peer_profile', 'false',
  'An unverified recipient has no course profile action');
select throws_ok($$select public.get_my_conversation_summaries(51)$$, '22023', 'Invalid conversation page',
  'The inbox page stays bounded');
select throws_ok($$select public.get_my_conversation_summaries(1, now())$$, '22023', 'Invalid conversation page',
  'The inbox requires both halves of a cursor');
select throws_ok($$select public.set_student_block(pg_temp.uid(2), true, 0)$$, '42501', 'Student unavailable',
  'An empty course DM does not grant safety actions to an unverified recipient');
select throws_ok($$select public.submit_safety_report(pg_temp.uid(404),'student',pg_temp.uid(2),'spam')$$,
  '42501', 'This report target is not available.', 'An empty course DM does not grant a report either');
select pg_temp.login(2);
select public.send_conversation_message((select id from classmate_dm), pg_temp.uid(301), 'Hello from class');
select pg_temp.login(3);
select lives_ok($$select public.get_student_block_state(pg_temp.uid(2))$$,
  'A recipient can protect themselves after an actual message even without SFU verification');
select is(public.get_conversation_summary((select id from classmate_dm))->>'is_request_chat', 'false',
  'A course introduction has no request messaging permission');
select throws_ok($$select public.start_direct_conversation(pg_temp.uid(2))$$, '42501',
  'Verify your SFU email to message classmates.', 'An existing pair does not unlock starting a DM');
select throws_ok($$select public.send_conversation_message((select id from classmate_dm), pg_temp.uid(302), 'Reply')$$,
  '42501', 'Verify your SFU email to message classmates.', 'An unverified recipient cannot reply from an existing thread');
select is((select count(*) from public.messages where conversation_id=(select id from classmate_dm)), 1::bigint,
  'The incoming message stays readable and the rejected reply was not written');
select is(public.get_conversation_summary((select id from classmate_dm))->>'other_display_name', 'Visibility Tester',
  'Sending a message reveals the classmate name');
select is(public.get_conversation_summary((select id from classmate_dm))->>'can_open_peer_profile', 'false',
  'A DM does not unlock the full profile');
select is(public.start_request_contact_conversation((select id from classmate_request),pg_temp.uid(2)),
  (select id from classmate_dm), 'Opening a legitimate request permits the unverified student to contact its poster');
select is(public.get_conversation_summary((select id from classmate_dm))->>'is_request_chat', 'true',
  'Request messaging permission persists when the pair opens Messages');
select is(public.get_my_conversation_summaries()->0->>'is_request_chat', 'true',
  'A request introduction makes the limited contact action available in the inbox');
select lives_ok($$select public.send_conversation_message((select id from classmate_dm), pg_temp.uid(303), 'About your request')$$,
  'An unverified account can send in a request conversation');
select lives_ok($$select public.set_student_block(pg_temp.uid(2), true, 0)$$,
  'An unverified account can still block a request conversation contact');
select is(public.get_my_conversation_summaries()->0->>'interaction_blocked', 'true',
  'The inbox reports the block even on a request chat');
select lives_ok($$select public.submit_safety_report(pg_temp.uid(403),'student',pg_temp.uid(2),'harassment')$$,
  'An unverified account can still report its conversation contact after blocking');
select public.set_student_block(pg_temp.uid(2), false, 1);
select throws_ok($$select public.start_direct_conversation(pg_temp.uid(2))$$,
  '42501', 'Verify your SFU email to message classmates.', 'The Courses entry still requires verification for the same pair');
select ok(not has_column_privilege('authenticated','public.conversations','is_request_chat','update'),
  'Clients cannot mark a classmate thread as request messaging');
select pg_temp.login(2);
select results_eq($$select profile_id, can_view_profile from public.get_course_classmates(pg_temp.uid(201))$$,
  $$select pg_temp.uid(3), true$$, 'The verified classmate sees the personal-email student who chose to share');
select is((select is_sfu_verified from public.get_course_classmates(pg_temp.uid(201))), false,
  'A visible student with only a personal email has no roster badge');
select is((select is_sfu_verified from public.profiles where id = pg_temp.uid(3)), false,
  'A visible student with only a personal email has no profile badge');
reset role;
insert into account_private.sfu_memberships(profile_id, mailbox, via_login)
values (pg_temp.uid(3), extensions.digest('secondary-verification-fixture','sha256'), false);
set local role authenticated;
select is((select is_sfu_verified from public.get_course_classmates(pg_temp.uid(201))), true,
  'Verifying a secondary SFU address gives the student the same roster badge');
select pg_temp.login(3);
select is((select is_sfu_verified from public.profiles where id = auth.uid()), true,
  'Verifying a secondary SFU address is reflected on the student’s own profile');
select is(public.start_direct_conversation(pg_temp.uid(2)), (select id from classmate_dm),
  'Secondary SFU verification unlocks the original direct conversation');
select lives_ok($$select public.send_conversation_message(public.start_direct_conversation(pg_temp.uid(4)), pg_temp.uid(302), 'Hello')$$,
  'A newly verified sender can message another discoverable student without a request');
reset role;
delete from account_private.sfu_memberships where profile_id = pg_temp.uid(3);
set local role authenticated;
select pg_temp.login(2);
select is((select is_sfu_verified from public.get_course_classmates(pg_temp.uid(201))), false,
  'Removing verification clears the badge in the roster');
select is((select is_sfu_verified from public.profiles where id = pg_temp.uid(3)), false,
  'Removing verification clears the badge on the visible profile');
select pg_temp.login(1);
select public.start_request_contact_conversation((select id from classmate_request),pg_temp.uid(2));
select lives_ok($$select public.set_student_block(pg_temp.uid(2), true, 2)$$,
  'A server-authorized request introduction permits safety actions even before a message is sent');
select * from finish();
rollback;
