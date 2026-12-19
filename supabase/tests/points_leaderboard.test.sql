begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function pg_temp.uid(n integer) returns uuid language sql immutable as $$
  select ('ce510000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.login(n integer, session_owner integer default null)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.uid(n)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', pg_temp.uid(n), 'role', 'authenticated',
    'session_id', pg_temp.uid(1000 + coalesce(session_owner, n))
  )::text, true);
end;
$$;
create function pg_temp.entry(place integer) returns jsonb language sql as $$
  select public.get_points_leaderboard()->'entries'->(place - 1);
$$;
create function pg_temp.revision() returns uuid language sql as $$
  select (public.get_points_leaderboard()->>'revision')::uuid;
$$;
create function pg_temp.private_entry(place integer, points integer, major text, mine boolean default false)
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'rank', place, 'points', points, 'major', major, 'is_self', mine,
    'profile_id', null, 'display_name', null, 'avatar_path', null, 'is_sfu_verified', null,
    'year_of_study', null, 'interests', null, 'access_level', 'anonymous'
  );
$$;
create function pg_temp.named_entry(place integer, points integer, n integer, mine boolean default false)
returns jsonb language sql immutable as $$
  select pg_temp.private_entry(place, points, 'Major ' || n, mine)
    || jsonb_build_object('display_name', 'Student ' || n, 'access_level', 'name');
$$;
create function pg_temp.message(n integer) returns uuid language sql as $$
  select public.start_leaderboard_conversation(pg_temp.uid(n));
$$;

insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
select pg_temp.uid(n), 'rank-student-' || n || case when n = 3 then '@example.test' else '@sfu.ca' end,
  now(), '{"provider":"email"}'::jsonb from generate_series(1, 9) n;
insert into auth.sessions (id, user_id, created_at)
select pg_temp.uid(1000 + n), pg_temp.uid(n), now()
from generate_series(1, 9) n
union all select pg_temp.uid(1102), pg_temp.uid(1), now();
insert into auth.sessions (id, user_id, created_at, not_after)
values (pg_temp.uid(1100), pg_temp.uid(1), now() - interval '1 day', now() - interval '1 hour'),
       (pg_temp.uid(1101), pg_temp.uid(2), now() - interval '1 day', now() - interval '1 hour');
update public.profiles p
set display_name = case when n <> 5 then 'Student ' || n end, major = 'Major ' || n,
    year_of_study = 2, is_discoverable = n <> 4, onboarding_completed_at = case when n <> 5 then now() end
from generate_series(1, 9) n where p.id = pg_temp.uid(n);
insert into storage.objects (bucket_id, name, owner_id)
values ('avatars', pg_temp.uid(1)::text || '/first.jpg', pg_temp.uid(1)::text);
update public.profiles set avatar_path = id::text || '/first.jpg' where id = pg_temp.uid(1);
insert into public.profile_interests (profile_id, interest_id)
select pg_temp.uid(1), id from public.interests where slug in ('coding', 'badminton');
update public.interests set is_active = false where slug = 'badminton';
-- Only 1–4 are eligible. Disabled accounts would otherwise displace them at the top.
update auth.users set banned_until = now() + interval '1 day' where id = pg_temp.uid(6);
update auth.users set is_anonymous = true where id = pg_temp.uid(7);
update auth.users set deleted_at = now() where id = pg_temp.uid(8);
insert into safety_private.account_standing (profile_id, suspended_until)
values (pg_temp.uid(9), now() + interval '1 day');
update public.points_wallets w set
  balance = case n when 1 then 9800 when 2 then 9600 when 3 then 0 when 4 then 9500 else 20000 end,
  reserved = case n when 1 then 500 else 0 end
from generate_series(1, 9) n where w.profile_id = pg_temp.uid(n);

select ok(not has_function_privilege(role_name, 'points_private.leaderboard_access()', 'execute'),
  role_name || ' cannot call the internal ranking function that sees private IDs')
from unnest(array['anon', 'authenticated', 'service_role']) role_name;
select ok(not has_table_privilege('authenticated', 'points_private.leaderboard_preferences',
  'select,insert,update,delete,truncate') and not has_table_privilege('anon',
  'points_private.leaderboard_preferences', 'select,insert,update,delete,truncate'),
  'Account preferences are inaccessible to client roles');
select ok(exists (
  select 1 from pg_trigger where tgrelid = 'points_private.leaderboard_preferences'::regclass
    and tgfoid = 'migration_guard_private.guard_truncate()'::regprocedure and tgenabled in ('O','A')
), 'The database guard also protects the preference table');
set local role anon;
select throws_ok($$select pg_temp.message(1)$$, '42501', null, 'Guests cannot request a leaderboard chat');
select throws_ok($$select public.get_points_leaderboard()$$, '42501', null, 'Guests cannot read the board');
select throws_ok($$select public.set_leaderboard_privacy(false, pg_temp.uid(1))$$, '42501', null,
  'Guests cannot publish a student');
set local role authenticated;
select throws_ok($$select public.get_points_leaderboard()$$, '42501', null, 'A caller ID is required');
select pg_temp.login(1, 2);
select throws_ok($$select public.get_points_leaderboard()$$, '42501', null, 'A peer session cannot be borrowed');
select throws_ok($$select public.set_leaderboard_privacy(false, pg_temp.uid(1))$$, '42501', null,
  'Publishing also requires a matching session');
select pg_temp.login(1, 100);
select throws_ok($$select public.get_points_leaderboard()$$, '42501', null, 'An expired session cannot read the board');
select throws_ok($$select public.set_leaderboard_privacy(false, pg_temp.uid(1))$$, '42501', null,
  'An expired session cannot change consent');
select pg_temp.login(9);
select throws_ok($$select public.get_points_leaderboard()$$, 'PT403', null, 'A suspended viewer cannot read ranks');
select throws_ok($$select pg_temp.message(1)$$, 'PT403', null, 'A suspended viewer cannot start a chat');
select pg_temp.login(6);
select throws_ok($$select public.get_points_leaderboard()$$, '42501', null, 'A banned account cannot read ranks');
select pg_temp.login(5);
select throws_ok($$select public.get_points_leaderboard()$$, '42501', null, 'An incomplete account cannot read ranks');

select pg_temp.login(2);
select is(public.get_points_leaderboard(), jsonb_build_object(
  'viewer', jsonb_build_object('display_name', 'Student 2', 'major', 'Major 2', 'is_discoverable', true),
  'identity_private', true, 'revision', pg_temp.uid(2), 'entries', jsonb_build_array(
    pg_temp.private_entry(1, 9800, 'Major 1'), pg_temp.private_entry(2, 9600, 'Major 2', true),
    pg_temp.private_entry(3, 9500, 'Major 4'), pg_temp.private_entry(4, 0, 'Major 3')
  )
), 'Default board is strictly anonymous, even for discoverable profiles, and excludes ineligible accounts');
select throws_ok($$select pg_temp.message(1)$$, '42501', null, 'A guessed ID cannot start a chat from a private card');
select throws_ok($$select pg_temp.message(2)$$, '22023', null, 'A student cannot start a chat with themselves');
select throws_ok($$select pg_temp.message(null)$$, '22023', null, 'A chat requires a target');
select throws_ok($$select pg_temp.message(999)$$, '42501', null, 'A missing student cannot be messaged');
select pg_temp.login(1);
select is(pg_temp.entry(1)->'points', public.get_my_points()->'balance',
  'Rank uses the exact profile total, including reserved points');
select throws_ok($$select public.set_leaderboard_privacy(false, null)$$, '22023', null, 'A revision is required');
select throws_ok($$select public.set_leaderboard_privacy(null, pg_temp.uid(1))$$, '22023', null, 'An explicit choice is required');
select throws_ok($$select public.set_leaderboard_privacy(false, pg_temp.uid(2))$$, 'PT409', null,
  'A peer revision cannot change another account');
create temp table prior_visibility as
  select p.is_discoverable, p.visibility_revision, c.hide_available_at
  from public.profiles p join public.profile_visibility_cooldowns c on c.profile_id = p.id where p.id = auth.uid();
select is(public.set_leaderboard_privacy(false, pg_temp.revision())->'identity_private', 'false'::jsonb,
  'Explicit leaderboard opt-in returns the saved preference');
select isnt(pg_temp.revision(), pg_temp.uid(1), 'A successful write advances only the leaderboard revision');
select is(public.set_leaderboard_privacy(true, pg_temp.revision())->'entries'->0,
  pg_temp.private_entry(1, 9800, 'Major 1', true), 'Hiding an identity is immediate during the basic profile cooldown');
select throws_ok($$select public.set_leaderboard_privacy(false, pg_temp.uid(1))$$, 'PT409', null,
  'An old device cannot republish a private identity');
select is(public.get_points_leaderboard()->'identity_private', 'true'::jsonb, 'A stale save changes nothing');
create temp table unchanged_save as
  with current_choice as materialized (select pg_temp.revision() as revision)
  select revision, public.set_leaderboard_privacy(true, revision) as saved from current_choice;
select is(saved->'identity_private', 'true'::jsonb, 'Saving an unchanged private choice succeeds with a fresh revision')
from unchanged_save;
select ok((saved->>'revision')::uuid <> revision and (saved->>'revision')::uuid = pg_temp.revision(),
  'An unchanged save returns the new stored revision') from unchanged_save;
select pg_temp.login(1, 102);
select is(public.set_leaderboard_privacy(false, pg_temp.revision())->'identity_private', 'false'::jsonb,
  'A second device can opt in with the current revision');
select pg_temp.login(1);
select throws_ok($$select public.set_leaderboard_privacy(true, (saved->>'revision')::uuid) from unchanged_save$$,
  'PT409', null, 'Saving an unchanged local choice still checks for a newer choice on another device');
select is(public.get_points_leaderboard()->'identity_private', 'false'::jsonb,
  'The stale private choice leaves the opt-in from the second device intact');
select results_eq(
  $$select p.is_discoverable, p.visibility_revision, c.hide_available_at
    from public.profiles p join public.profile_visibility_cooldowns c on c.profile_id = p.id where p.id = auth.uid()$$,
  $$select * from prior_visibility$$, 'Leaderboard changes leave profile visibility, revision and cooldown untouched');
select throws_ok($$update public.profiles set is_discoverable = false where id = auth.uid()$$, 'P0001', null,
  'The four-hour rule is still enforced');

select pg_temp.login(2);
select is(public.get_points_leaderboard()->'identity_private', 'true'::jsonb, 'Opt-in changes the caller only');
select is(pg_temp.entry(1), jsonb_build_object(
  'rank', 1, 'points', 9800, 'major', 'Major 1', 'is_self', false,
  'profile_id', pg_temp.uid(1), 'display_name', 'Student 1',
  'avatar_path', pg_temp.uid(1)::text || '/first.jpg', 'is_sfu_verified', true,
  'year_of_study', 2, 'interests', jsonb_build_array('Coding'), 'access_level', 'profile'
), 'A verified sharing peer sees the link, badge, year and active interest labels for an opted-in student');
create temp table chat as select pg_temp.message(1) as id;
select is((select id from chat), public.start_direct_conversation(pg_temp.uid(1)),
  'A full card opens the existing direct-message thread even if the viewer ranks anonymously');
select pg_temp.login(2, 101);
select throws_ok($$select pg_temp.message(1)$$, '42501', null, 'An expired session cannot reopen a thread');
select pg_temp.login(3);
select is(pg_temp.entry(1), pg_temp.named_entry(1, 9800, 1),
  'An unverified viewer sees the opted-in name without any profile details or link');
select throws_ok($$select pg_temp.message(1)$$, '42501', null, 'Unverified viewers cannot start a leaderboard chat');
select is(public.set_leaderboard_privacy(false, pg_temp.revision())->'entries'->3,
  pg_temp.named_entry(4, 0, 3, true), 'Unverified viewers cannot get full cards even for themselves');
select pg_temp.login(4);
select is(pg_temp.entry(1), pg_temp.named_entry(1, 9800, 1),
  'A hidden verified viewer sees the name but no link');
select throws_ok($$select pg_temp.message(1)$$, '42501', null, 'A hidden viewer cannot message the leader');
select is(public.set_leaderboard_privacy(false, pg_temp.revision())->'entries'->2,
  pg_temp.named_entry(3, 9500, 4, true), 'An independent name-only choice can be stored while the profile is hidden');
select ok((select not is_discoverable from public.profiles where id = auth.uid())
  and not exists (select 1 from public.profile_visibility_cooldowns where profile_id = auth.uid()),
  'Leaderboard opt-in never shares the basic profile or starts a cooldown');
select pg_temp.login(2);
select is(pg_temp.entry(3), pg_temp.named_entry(3, 9500, 4),
  'A public leaderboard name on a hidden profile cannot reveal a photo or profile ID');
select throws_ok($$select pg_temp.message(4)$$, '42501', null, 'A name-only card cannot be contacted');
select is(pg_temp.entry(4), pg_temp.named_entry(4, 0, 3) || jsonb_build_object(
  'profile_id', pg_temp.uid(3), 'is_sfu_verified', false, 'year_of_study', 2, 'interests', '[]'::jsonb,
  'access_level', 'profile'
), 'A visible unverified student has a full card for eligible peers without a verification badge');
create temp table leaderboard_dm as select pg_temp.message(3) as id;
select ok((select id is not null from leaderboard_dm), 'A verified viewer can contact an opted-in unverified student');
select lives_ok($$select public.send_conversation_message(
  (select id from leaderboard_dm), pg_temp.uid(2001), 'Hello from the leaderboard')$$,
  'The verified sender can send a message in the leaderboard conversation');
select lives_ok($$select public.set_leaderboard_privacy(false, pg_temp.revision())$$, 'Second student opts in');
select pg_temp.login(3);
select throws_ok($$select pg_temp.message(2)$$, '42501', null, 'Existing conversations do not lift viewer restrictions');
select throws_ok($$select public.send_conversation_message(
  (select id from leaderboard_dm), pg_temp.uid(2002), 'Reply')$$,
  '42501', 'Verify your SFU email to message classmates.',
  'An unverified recipient cannot reply in a leaderboard thread as though it were a request chat');
select pg_temp.login(1);
select lives_ok($$select public.set_leaderboard_privacy(true, pg_temp.revision())$$, 'Leader opts back into anonymity');
select pg_temp.login(2);
select is(pg_temp.entry(1), pg_temp.private_entry(1, 9800, 'Major 1'), 'Opt-out removes all identity details immediately');
select throws_ok($$select pg_temp.message(1)$$, '42501', null, 'The server rejects stale chat links after leaderboard opt-out');
select pg_temp.login(1);
select lives_ok($$select public.set_leaderboard_privacy(false, pg_temp.revision())$$, 'The leader renews consent');

-- Advance just this fixture to the end of the ordinary sharing deadline.
reset role;
update public.profile_visibility_cooldowns set hide_available_at = clock_timestamp() where profile_id = pg_temp.uid(1);
set local role authenticated;
select pg_temp.login(1);
create temp table board_revision as select pg_temp.revision() as revision;
update public.profiles set is_discoverable = false where id = auth.uid();
select is(pg_temp.revision(), (select revision from board_revision), 'Hiding the basic profile does not change the board revision');
select is(public.get_points_leaderboard()->'identity_private', 'false'::jsonb, 'Hiding does not silently change the board switch');
select pg_temp.login(2);
select is(pg_temp.entry(1), pg_temp.named_entry(1, 9800, 1), 'Hiding the basic profile downgrades a visible card to name-only');
select throws_ok($$select pg_temp.message(1)$$, '42501', null, 'The server rejects stale chat links after a profile hides');
select pg_temp.login(1);
update public.profiles set is_discoverable = true, share_for_four_hours = coalesce(visibility_revision, id) where id = auth.uid();
select is(pg_temp.revision(), (select revision from board_revision), 'Ordinary sharing preserves the board choice');
select pg_temp.login(2);
select is(pg_temp.entry(1)->>'profile_id', pg_temp.uid(1)::text, 'The existing opt-in is honored when both may share');
select is(pg_temp.message(1), (select id from chat), 'Reopening the full card reuses the same thread');
select lives_ok($$select public.set_student_block(pg_temp.uid(1), true, 0)$$, 'A visible peer can block');
select is(pg_temp.entry(1), pg_temp.private_entry(1, 9800, 'Major 1'), 'A block anonymizes the other student in place');
select throws_ok($$select pg_temp.message(1)$$, '42501', null, 'The blocker cannot open a leaderboard DM');
select pg_temp.login(1);
select is(pg_temp.entry(2), pg_temp.private_entry(2, 9600, 'Major 2'), 'A block works in both directions');
select throws_ok($$select pg_temp.message(2)$$, '42501', null, 'The blocked student cannot open a leaderboard DM');

reset role;
-- The final tied balances straddle the 50-seat boundary.
insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
select pg_temp.uid(n), 'rank-student-' || n || '@sfu.ca', now(), '{"provider":"email"}'::jsonb
from generate_series(10, 59) n;
update public.profiles p set display_name = 'Student ' || n, major = 'Major ' || n,
  onboarding_completed_at = now() from generate_series(10, 59) n where p.id = pg_temp.uid(n);
update public.points_wallets w set balance = 9000 - least(56, n)
from generate_series(10, 59) n where w.profile_id = pg_temp.uid(n);
set local role authenticated;
select pg_temp.login(3);
select is(jsonb_array_length(public.get_points_leaderboard()->'entries'), 50, 'Only the top 50 places are returned');
select is(public.get_points_leaderboard()->'viewer',
  jsonb_build_object('display_name', 'Student 3', 'major', 'Major 3', 'is_discoverable', true),
  'Only the viewer gets their own preview, even outside the top 50');
reset role;
update public.profile_visibility_cooldowns set hide_available_at = clock_timestamp() where profile_id = pg_temp.uid(3);
update public.profiles set display_name = 'Updated Student', is_discoverable = false where id = pg_temp.uid(3);
set local role authenticated;
select pg_temp.login(3);
select is(public.get_points_leaderboard()->'viewer',
  jsonb_build_object('display_name', 'Updated Student', 'major', 'Major 3', 'is_discoverable', false),
  'Refresh reflects a name and visibility change from another device');
select results_eq(
  $$select (e->>'rank')::integer, (e->>'points')::integer, e->>'major', (e->>'is_self')::boolean
    from jsonb_array_elements(public.get_points_leaderboard()->'entries') with ordinality rows(e, i) order by i$$,
  $$select n, case n when 1 then 9800 when 2 then 9600 when 3 then 9500 else 9000 - (n + 6) end,
      'Major ' || case when n <= 2 then n when n = 3 then 4 else n + 6 end, false from generate_series(1, 50) n order by n$$,
  'Ranks are sequential by total, ties break deterministically by profile ID, no out-of-range self row');

select pg_temp.login(2);
select throws_ok($$select pg_temp.message(3)$$, '42501', null, 'Falling out of the top 50 invalidates an earlier card link');
select is(public.begin_my_account_deletion(pg_temp.uid(3000), repeat('d', 64), 'DELETE')->>'accepted', 'true',
  'An opted-in student can use the normal account deletion flow');
select throws_ok($$select public.get_points_leaderboard()$$, 'PT403', null, 'Deleted accounts cannot access the board');
reset role;
select ok(not exists(select 1 from points_private.leaderboard_preferences where profile_id = pg_temp.uid(2))
  and exists(select 1 from points_private.leaderboard_preferences where profile_id = pg_temp.uid(1)),
  'Tombstoning an account clears only its own leaderboard preference');
select * from finish();
rollback;
