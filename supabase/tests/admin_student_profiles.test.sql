begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function pg_temp.uid(n integer) returns uuid language sql immutable as $$
  select ('ad011000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.login(n integer, session_owner integer default null)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.uid(n)::text, true);
  -- Deliberately claim admin in user-editable metadata for every account.
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', pg_temp.uid(n), 'role', 'authenticated',
    'session_id', pg_temp.uid(1000 + coalesce(session_owner, n)),
    'user_metadata', jsonb_build_object('role', 'admin')
  )::text, true);
end;
$$;
create temp table results(name text primary key, value jsonb);
grant all on results to authenticated;
create function pg_temp.result(n text) returns jsonb language sql as $$
  select value from results where name = n;
$$;
create function pg_temp.act(n integer, op integer, kind text, reason text, stamp timestamptz)
returns jsonb language sql as $$
  select public.take_direct_moderation_action('student', pg_temp.uid(n), pg_temp.uid(op), kind, reason, stamp);
$$;
create function pg_temp.denied(who text, code text default '42501')
returns setof text language plpgsql as $test$
begin
  return next throws_ok($$select public.list_admin_student_profiles()$$, code, null, who || ' cannot list students');
  return next throws_ok($$select public.get_admin_student_profile(pg_temp.uid(3))$$, code, null, who || ' cannot read a hidden profile');
  return next throws_ok($$select public.get_direct_moderation_context('student', pg_temp.uid(3))$$, code, null,
    who || ' cannot bypass the profile gate through direct context');
  return next throws_ok($$select pg_temp.act(3, 490, 'warn', 'Please change your profile image.', now())$$,
    code, null, who || ' cannot issue a warning');
  return next throws_ok($$select pg_temp.act(3, 491, 'suspend_7_days', 'Please change your profile image.', now())$$,
    code, null, who || ' cannot suspend a student');
  perform set_config('storage.operation', 'storage.object.get_authenticated', true);
  return next is((select count(*) from storage.objects where bucket_id = 'avatars'
    and name = pg_temp.uid(3)::text || '/profile.jpg'), 0::bigint, who || ' cannot fetch a hidden avatar');
end;
$test$;

-- 1 admin, 2 moderator, 3 hidden unverified student, 4 ordinary student,
-- 5 incomplete, 6 deleted, 7 suspension target, 11..31 pagination fixtures.
insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
select pg_temp.uid(n), 'admin-profile-fixture-' || n || case when n = 3 then '@example.test' else '@sfu.ca' end,
  now(), '{"provider":"email"}'::jsonb from generate_series(1, 31) n;
insert into auth.sessions (id, user_id, created_at, updated_at)
select pg_temp.uid(1000 + n), pg_temp.uid(n), now(), now() from generate_series(1, 7) n;
insert into auth.sessions (id, user_id, created_at, not_after)
values (pg_temp.uid(1900), pg_temp.uid(1), now() - interval '1 day', now() - interval '1 hour');
update public.profiles p
set display_name = case when n = 5 then null when n = 3 then 'PrivateFixture%_Alice'
    when n = 4 then 'PrivateFixtureXXAlice' when n >= 11 then 'RosterFixture ' || n else 'ReviewFixture ' || n end,
  major = 'Sensitive design', year_of_study = 3, is_discoverable = n <> 3,
  campus_id = (select id from public.campuses where slug = 'burnaby'),
  onboarding_completed_at = case when n <> 5 then now() end
from generate_series(1, 31) n where p.id = pg_temp.uid(n);
update public.profiles set deleted_at = now() where id = pg_temp.uid(6);
select safety_private.assign_staff_role(pg_temp.uid(1), 'admin', true, 'Rollback only fixture');
select safety_private.assign_staff_role(pg_temp.uid(2), 'moderator', true, 'Rollback only fixture');
insert into storage.objects (bucket_id, name, owner_id)
select 'avatars', pg_temp.uid(3)::text || '/' || file, pg_temp.uid(3)::text
from unnest(array['profile.jpg', 'old.jpg']) file;
update public.profiles set avatar_path = id::text || '/profile.jpg' where id = pg_temp.uid(3);
insert into public.academic_terms(id, code, display_name, year, season, starts_on, ends_on, status)
values (pg_temp.uid(200), '2097-fall', 'Fall 2097', 2097, 'fall', '2097-09-01', '2097-12-31', 'current');
insert into public.courses(id, code, title, term_id, campus_id, status)
values (pg_temp.uid(201), 'PRIV 101', 'Profile review fixture', pg_temp.uid(200),
  (select id from public.campuses where slug = 'burnaby'), 'active');
insert into public.course_memberships(course_id, profile_id, status)
select pg_temp.uid(201), pg_temp.uid(n), 'enrolled' from unnest(array[3,4,7]) n;
insert into storage.objects (bucket_id, name, owner_id)
values ('avatars', pg_temp.uid(7)::text || '/shared.jpg', pg_temp.uid(7)::text);
update public.profiles set avatar_path = id::text || '/shared.jpg' where id = pg_temp.uid(7);
insert into public.profile_social_links (profile_id, platform, value, is_visible)
values (pg_temp.uid(7), 'instagram', 'student_fixture', true);
insert into public.profile_interests (profile_id, interest_id)
select pg_temp.uid(3), id from public.interests where slug = 'coding';
insert into public.profile_social_links (profile_id, platform, value, is_visible)
values (pg_temp.uid(3), 'instagram', 'visible_photo', true),
       (pg_temp.uid(3), 'linkedin', 'https://www.linkedin.com/in/dont_expose', false);

select ok(not has_function_privilege(role_name, signature, 'execute'), role_name || ' cannot execute ' || signature)
from unnest(array['anon', 'service_role']) role_name cross join unnest(array[
  'public.list_admin_student_profiles(text,uuid)', 'public.get_admin_student_profile(uuid)'
]) signature;
select ok(not has_table_privilege(role_name, 'safety_private.reviewable_students', 'select'),
  role_name || ' cannot read the private directory view directly')
from unnest(array['anon', 'authenticated', 'service_role']) role_name;
select ok(not has_table_privilege(role_name, 'safety_private.profile_review_edits', 'select,insert,update,delete'),
  role_name || ' cannot read or change review timestamps directly')
from unnest(array['anon', 'authenticated', 'service_role']) role_name;
select is(safety_private.trim_review_text(chr(160) || E'\t' || chr(65279)), null::text,
  'A legacy display name containing only Unicode whitespace needs the admin fallback');
select is(coalesce(safety_private.trim_review_text('   '), 'Unnamed student'), 'Unnamed student',
  'Legacy names of ordinary spaces also use the admin fallback');
select throws_ok($$update public.profiles set display_name = chr(160) where id = pg_temp.uid(3)$$,
  '22023', null, 'New blank display names are rejected');
select ok(exists (
  select from pg_trigger where tgrelid = 'public.profile_social_links'::regclass
    and tgname = 'serialize_social_link_edits' and tgenabled = 'O' and (tgtype & 31) = 30
), 'Social-link writes serialize before the statement locks either platform row');
set local role authenticated;
select pg_temp.login(4);
select * from pg_temp.denied('Student with spoofed admin metadata');
select pg_temp.login(2);
select * from pg_temp.denied('Moderator');
select pg_temp.login(1, 2);
select * from pg_temp.denied('Admin with a mismatched session');
select pg_temp.login(1, 900);
select * from pg_temp.denied('Admin with an expired session');
select pg_temp.login(1);
select throws_ok($$select public.list_admin_student_profiles(repeat('x', 81))$$, '22023', null,
  'Reject an oversized roster search');
select throws_ok(format('select public.get_admin_student_profile(pg_temp.uid(%s))', n), '42501', null,
  'Detail excludes ' || label) from (values (1, 'self'), (2, 'staff'), (5, 'incomplete'), (6, 'deleted')) t(n, label);
select throws_ok(format($$select pg_temp.act(%s, 495, 'warn', 'Replace your profile image.', now())$$, n), '42501', null,
  'Direct actions exclude ' || label) from (values (1, 'self'), (2, 'staff'), (5, 'incomplete'), (6, 'deleted')) t(n, label);
select ok(not exists (
  select 1 from jsonb_array_elements(public.list_admin_student_profiles('ReviewFixture')) row_data
  where (row_data->>'profile_id')::uuid in (pg_temp.uid(1), pg_temp.uid(2), pg_temp.uid(6))
), 'Search excludes the admin, other staff and deleted profiles');

insert into results values ('page', public.list_admin_student_profiles('RosterFixture'));
select is((select jsonb_agg(item->'profile_id' order by pos)
  from jsonb_array_elements(pg_temp.result('page')) with ordinality as r(item, pos)),
  (select jsonb_agg(pg_temp.uid(n) order by n) from generate_series(11, 30) n),
  'Results are limited to 20 in ascending profile order');
insert into results values ('last', public.list_admin_student_profiles('RosterFixture',
  (pg_temp.result('page') #>> '{19,profile_id}')::uuid));
select is(jsonb_array_length(pg_temp.result('last')), 1, 'Cursor does not repeat the last profile');
select is(pg_temp.result('last') #>> '{0,profile_id}', pg_temp.uid(31)::text, 'Cursor returns the remaining profile');
select is(public.list_admin_student_profiles('Fixture%_A'), jsonb_build_array(jsonb_build_object(
  'profile_id', pg_temp.uid(3), 'display_name', 'PrivateFixture%_Alice', 'major', 'Sensitive design',
  'is_discoverable', false, 'warning_count', 0, 'suspended_until', null
)), 'Search treats % and _ literally and returns only the summary fields');
select is(public.list_admin_student_profiles('admin-profile-fixture-3@example.test'), '[]'::jsonb,
  'Email addresses are not searchable');

insert into results values ('profile', public.get_admin_student_profile(pg_temp.uid(3)));
select ok(pg_temp.result('profile') @> jsonb_build_object(
  'avatar_path', pg_temp.uid(3)::text || '/profile.jpg', 'is_discoverable', false, 'is_sfu_verified', false,
  'warning_count', 0, 'evidence', jsonb_build_object(
    'display_name', 'PrivateFixture%_Alice', 'major', 'Sensitive design', 'year_of_study', 3,
    'campus', 'Burnaby Campus', 'interests', 'Coding', 'instagram', 'visible_photo'
  )), 'An active admin can review a hidden, unverified student and their visible profile content');
select ok(pg_temp.result('profile')::text !~* '(email|@example\.test|dont_expose)',
  'Private links and account email are excluded even for admins');
select is(public.get_admin_student_profile(pg_temp.uid(4))->>'is_sfu_verified', 'true',
  'Verified students can be reviewed too');

select set_config('storage.operation', 'storage.object.get_authenticated', true);
select is((select array_agg(name) from storage.objects where bucket_id = 'avatars'
  and name like pg_temp.uid(3)::text || '/%'), array[pg_temp.uid(3)::text || '/profile.jpg'],
  'Admin can fetch only the current hidden avatar');
select set_config('storage.operation', 'storage.object.list', true);
select is((select count(*) from storage.objects where bucket_id = 'avatars'
  and name like pg_temp.uid(3)::text || '/%'), 0::bigint, 'Profile review does not grant bucket listing');
select throws_ok($$select pg_temp.act(3, 496, 'warn', repeat(E'\t\n', 10),
  (pg_temp.result('profile')->>'updated_at')::timestamptz)$$, '22023', null,
  'Whitespace cannot substitute for the warning notice');
select throws_ok($$select pg_temp.act(3, 497, 'suspend_7_days', repeat(E'\n\t', 10),
  (pg_temp.result('profile')->>'updated_at')::timestamptz)$$, '22023', null,
  'Whitespace cannot substitute for the suspension notice');
select throws_ok($$select pg_temp.act(3, 482, 'warn', repeat(chr(160), 10),
  (pg_temp.result('profile')->>'updated_at')::timestamptz)$$, '22023', null,
  'Nonbreaking spaces cannot substitute for a warning notice');
select throws_ok($$select pg_temp.act(3, 483, 'suspend_7_days', repeat(chr(160), 10),
  (pg_temp.result('profile')->>'updated_at')::timestamptz)$$, '22023', null,
  'Nonbreaking spaces cannot substitute for a suspension notice');

reset role;
update public.profiles set major = 'Updated design' where id = pg_temp.uid(3);
set local role authenticated;
select throws_ok($$select pg_temp.act(3, 498, 'warn', 'Please replace your profile image.',
  (pg_temp.result('profile')->>'updated_at')::timestamptz)$$, 'PT409', null,
  'A stale profile cannot be warned');
insert into results values ('edited', public.get_admin_student_profile(pg_temp.uid(3)));
reset role;
insert into results values ('parent', (select to_jsonb(updated_at) from public.profiles where id = pg_temp.uid(3)));
set local role authenticated;
select pg_temp.login(3);
update public.profile_social_links set value = 'updated_photo' where profile_id = pg_temp.uid(3) and platform = 'instagram';
reset role;
select is((select to_jsonb(updated_at) from public.profiles where id = pg_temp.uid(3)), pg_temp.result('parent'),
  'A direct Instagram edit does not write to the parent profile');
set local role authenticated;
select pg_temp.login(1);
select throws_ok($$select pg_temp.act(3, 499, 'suspend_7_days', 'Please replace your profile image.',
  (pg_temp.result('edited')->>'updated_at')::timestamptz)$$, 'PT409', null,
  'A changed social link invalidates a pending suspension');
insert into results values ('before_delete', public.get_admin_student_profile(pg_temp.uid(3)));
select pg_temp.login(3);
select public.replace_my_profile_social_links(null, false, null, false);
select pg_temp.login(1);
select throws_ok($$select pg_temp.act(3, 480, 'warn', 'Please revise your social links.',
  (pg_temp.result('before_delete')->>'updated_at')::timestamptz)$$, 'PT409', null,
  'Deleting the final social link invalidates a pending sanction');
select pg_temp.login(3);
select public.replace_my_profile_social_links(null, false, 'updated_photo', true);
select pg_temp.login(1);
insert into results values ('before_interests', public.get_admin_student_profile(pg_temp.uid(3)));
select pg_temp.login(3);
delete from public.profile_interests where profile_id = pg_temp.uid(3);
select pg_temp.login(1);
select throws_ok($$select pg_temp.act(3, 481, 'warn', 'Please revise your interests.',
  (pg_temp.result('before_interests')->>'updated_at')::timestamptz)$$, 'PT409', null,
  'Deleting the final interest invalidates a pending sanction');
insert into results values ('fresh', public.get_admin_student_profile(pg_temp.uid(3)));
select is(pg_temp.result('fresh') #>> '{evidence,instagram}', 'updated_photo', 'Review refresh shows the current link');
insert into results values ('warning', pg_temp.act(3, 500, 'warn', 'Please replace your profile image.',
  (pg_temp.result('fresh')->>'updated_at')::timestamptz));
select is(pg_temp.act(3, 500, 'warn', 'Please replace your profile image.',
  (pg_temp.result('fresh')->>'updated_at')::timestamptz), pg_temp.result('warning'),
  'Retrying the same operation returns the original receipt');
select is(public.list_admin_student_profiles('Fixture%_A') #>> '{0,warning_count}', '1',
  'The roster reflects exactly one warning');
select pg_temp.login(3);
select is((select count(*) from public.get_my_notifications_v3()
  where title = 'Formal warning' and body like '%Please replace your profile image.%' and actor_id is null),
  1::bigint, 'Warned student receives exactly one private notice');
select ok(public.get_my_moderation_actions()::text like '%Please replace your profile image.%',
  'Warned student can review the decision and reason for appeal');
select pg_temp.login(4);
select ok(not exists (select 1 from public.get_my_notifications_v3()
  where body like '%Please replace your profile image.%'), 'Another student cannot read the warning');

reset role;
insert into results select 'report', to_jsonb(report_id) from safety_private.enforcement_actions
  where actor_id = pg_temp.uid(1) and operation_id = pg_temp.uid(500);
select ok(exists (select 1 from safety_private.reports where id = (pg_temp.result('report') #>> '{}')::uuid
  and origin = 'admin_direct' and reporter_id is null), 'The action has an audit record without a student reporter');
set local role authenticated;
select pg_temp.login(2);
select ok(public.get_moderation_report((pg_temp.result('report') #>> '{}')::uuid)::text
  !~* '(Sensitive design|Updated design|avatar_path|Coding|visible_photo|updated_photo|dont_expose|Burnaby Campus|year_of_study|@example\.test)',
  'Moderator report access does not expose the private profile evidence');

select pg_temp.login(4);
select ok(exists (select 1 from public.profiles where id = pg_temp.uid(7))
  and exists (select 1 from public.get_course_classmates(pg_temp.uid(201)) where profile_id = pg_temp.uid(7))
  and exists (select 1 from public.profile_social_links where profile_id = pg_temp.uid(7))
  and exists (select 1 from storage.objects where name = pg_temp.uid(7)::text || '/shared.jpg'),
  'Before suspension an eligible peer can see the shared profile, links, roster entry and photo');
select pg_temp.login(1);
insert into results values ('suspension', pg_temp.act(7, 501, 'suspend_7_days',
  'Remove the offensive profile content.', (public.get_admin_student_profile(pg_temp.uid(7))->>'updated_at')::timestamptz));
select is(public.list_admin_student_profiles('ReviewFixture 7') #>> '{0,suspended_until}',
  pg_temp.result('suspension')->>'suspended_until', 'Roster reflects the suspension');
select is(public.get_admin_student_profile(pg_temp.uid(7))->>'is_discoverable', 'true',
  'Admin still sees the suspended profile and the original visibility setting');
select pg_temp.login(4);
select ok(not exists (select 1 from public.profiles where id = pg_temp.uid(7)),
  'Suspended student cannot be opened via the profiles table');
select ok(not exists (select 1 from public.get_course_classmates(pg_temp.uid(201)) where profile_id = pg_temp.uid(7)),
  'Suspended student disappears from the full class roster');
select ok(not exists (select 1 from public.profile_social_links where profile_id = pg_temp.uid(7)),
  'Suspended student social links are hidden from peers');
select ok(not exists (select 1 from storage.objects where name = pg_temp.uid(7)::text || '/shared.jpg'),
  'Suspended student photo is hidden from peer reads');
select pg_temp.login(3);
select ok(not exists (select 1 from public.get_course_classmates(pg_temp.uid(201)) where profile_id = pg_temp.uid(7)),
  'Suspended student also disappears from limited class previews');
select pg_temp.login(7);
select is(public.get_my_account_standing()->>'suspended', 'true', 'Suspension takes immediate effect');
select ok(public.get_my_account_standing()::text like '%Remove the offensive profile content.%',
  'Suspended student can still see the notice');
reset role;
select ok(exists (select 1 from public.notifications where recipient_id = pg_temp.uid(7) and actor_id is null
  and title = 'Account suspended for 7 days' and body like '%Remove the offensive profile content.%'),
  'The suspension reason is stored as a private account notice');

update safety_private.account_standing set suspended_until = now() - interval '1 second' where profile_id = pg_temp.uid(7);
set local role authenticated;
select pg_temp.login(4);
select ok(exists (select 1 from public.profiles where id = pg_temp.uid(7))
  and exists (select 1 from public.get_course_classmates(pg_temp.uid(201)) where profile_id = pg_temp.uid(7))
  and not exists (select 1 from public.profiles where id = pg_temp.uid(3)),
  'Expiry restores only the originally shared profile without revealing private profiles');
reset role;
update safety_private.staff_roles set enabled = false where profile_id = pg_temp.uid(1);
set local role authenticated;
select pg_temp.login(1);
select * from pg_temp.denied('Disabled admin');
reset role;
update safety_private.staff_roles set enabled = true where profile_id = pg_temp.uid(1);
insert into safety_private.account_standing(profile_id, suspended_until)
values (pg_temp.uid(1), now() + interval '1 day')
on conflict (profile_id) do update set suspended_until = excluded.suspended_until;
set local role authenticated;
select * from pg_temp.denied('Suspended admin', 'PT403');
reset role;
update safety_private.account_standing set suspended_until = null where profile_id = pg_temp.uid(1);
delete from auth.sessions where id = pg_temp.uid(1001);
set local role authenticated;
select * from pg_temp.denied('Admin with revoked session');
reset role;
select * from finish();
rollback;
