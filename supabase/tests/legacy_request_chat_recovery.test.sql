begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function pg_temp.uid(n integer) returns uuid language sql immutable as $$
  select ('d161c100-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

-- Model a pre-offer introduction without an assignment, plus a separate
-- ordinary course DM. The poster now uses a personal email address.
insert into auth.users(id, email, email_confirmed_at, raw_app_meta_data)
select pg_temp.uid(n), 'legacy-request-' || n || '@example.org', now(), '{"provider":"email"}'::jsonb
from generate_series(1,3) n;
update public.profiles set display_name = 'Request fixture', onboarding_completed_at = now()
where id in (pg_temp.uid(1), pg_temp.uid(2), pg_temp.uid(3));
insert into auth.sessions(id, user_id, created_at) values (pg_temp.uid(101), pg_temp.uid(1), now());
insert into public.requests(id, owner_id, category, title, description, campus_id, room_location,
  deadline_at, points, item_size, status, created_at)
values (pg_temp.uid(20), pg_temp.uid(1), 'delivery', 'Library help', 'Please help with books.',
  (select id from public.campuses where slug = 'burnaby'), 'Library',
  now() - interval '4 days', 5, 'small', 'expired', now() - interval '8 days');
insert into public.delivery_request_details(request_id, pickup_location, dropoff_location)
values (pg_temp.uid(20), 'Cafe', 'Library');
insert into public.conversations(id, created_by, created_at)
select pg_temp.uid(n+10), pg_temp.uid(n), now() - interval '7 days' from generate_series(2,3) n;
insert into public.direct_conversation_pairs(conversation_id, user_low_id, user_high_id)
select pg_temp.uid(n+10), pg_temp.uid(1), pg_temp.uid(n) from generate_series(2,3) n;
insert into public.conversation_members(conversation_id, profile_id, joined_at)
select pg_temp.uid(n+10), pg_temp.uid(party), now() - interval '7 days' from generate_series(2,3) n
cross join lateral (values (1), (n)) parties(party);

create function pg_temp.restore(chat integer default 12, age_days integer default 6)
returns void language sql security invoker as $$
  select messaging_private.restore_legacy_request_chat(pg_temp.uid(chat), pg_temp.uid(20), pg_temp.uid(2),
    now() - make_interval(days => age_days), now() - interval '3 days');
$$;
select ok(not has_function_privilege(role_name,
  'messaging_private.restore_legacy_request_chat(uuid,uuid,uuid,timestamptz,timestamptz)', 'execute'),
  role_name || ' has no repair privilege')
from (values ('anon'), ('authenticated'), ('service_role')) roles(role_name);

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.uid(1)::text, true);
select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.uid(1), 'session_id', pg_temp.uid(101))::text, true);
select throws_ok($$select pg_temp.restore()$$, '42501', null, 'A participant cannot self-certify an introduction');
select throws_ok($$select public.start_request_contact_conversation(pg_temp.uid(20), pg_temp.uid(2))$$,
  '42501', null, 'The expired request cannot grant new contacts');
select throws_ok($$select public.send_conversation_message(pg_temp.uid(12), pg_temp.uid(40), 'Reply')$$,
  '42501', 'Verify your SFU email to message classmates.', 'No request exemption before review');
reset role;

select throws_ok($$select pg_temp.restore(13)$$, '22023', null, 'The historical pair must match');
select throws_ok($$select pg_temp.restore(12, 9)$$, '22023', null, 'Introduction must fall in the request window');
select throws_ok($$select pg_temp.restore(12, 4)$$, '22023', null, 'An expired request cannot authorize a new introduction');
select throws_ok($$select pg_temp.restore(12, 2)$$, '22023', null, 'Introduction must predate the rollout');
insert into safety_private.student_blocks(blocker_id, blocked_id, is_blocked, revision, blocked_at)
values (pg_temp.uid(2), pg_temp.uid(1), true, 1, now());
select throws_ok($$select pg_temp.restore()$$, '42501', null, 'A block prevents recovery');
update safety_private.student_blocks set is_blocked = false, revision = 2, blocked_at = null
where blocker_id = pg_temp.uid(2) and blocked_id = pg_temp.uid(1);
select lives_ok($$select pg_temp.restore()$$, 'A reviewed introduction can be restored after expiration');
select throws_ok($$select pg_temp.restore()$$, '22023', null, 'Already marked conversations cannot be reclassified');
select is((select count(*) from public.request_conversations where request_id = pg_temp.uid(20)), 0::bigint,
  'Repair creates no assignment');

set local role authenticated;
select is(public.get_conversation_summary(pg_temp.uid(12))->>'is_request_chat', 'true',
  'Messages sees the restored request permission');
select lives_ok($$select public.send_conversation_message(pg_temp.uid(12), pg_temp.uid(41), 'Reply')$$,
  'The poster can reply without SFU verification');
select throws_ok($$select public.send_conversation_message(pg_temp.uid(13), pg_temp.uid(42), 'Course')$$,
  '42501', 'Verify your SFU email to message classmates.', 'An unrelated DM stays restricted');
reset role;
select * from finish();
rollback;
