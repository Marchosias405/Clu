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
    'profile_id', null, 'display_name', null, 'avatar_path', null, 'is_sfu_verified', null
  );
$$;

insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
select pg_temp.uid(n), 'rank-student-' || n || case when n = 3 then '@example.test' else '@sfu.ca' end,
  now(), '{"provider":"email"}'::jsonb from generate_series(1, 9) n;
insert into auth.sessions (id, user_id, created_at, not_after)
select pg_temp.uid(1000 + n), pg_temp.uid(n), now(), null::timestamptz
from generate_series(1, 9) n;
insert into auth.sessions (id, user_id, created_at, not_after)
values (pg_temp.uid(1100), pg_temp.uid(1), now() - interval '1 day', now() - interval '1 hour');
update public.profiles p
set display_name = case when n <> 5 then 'Student ' || n end, major = 'Major ' || n,
    is_discoverable = n <> 4, onboarding_completed_at = case when n <> 5 then now() end
from generate_series(1, 9) n where p.id = pg_temp.uid(n);
insert into storage.objects (bucket_id, name, owner_id)
values ('avatars', pg_temp.uid(1)::text || '/first.jpg', pg_temp.uid(1)::text);
update public.profiles set avatar_path = id::text || '/first.jpg' where id = pg_temp.uid(1);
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

select ok(not has_table_privilege('authenticated', 'points_private.leaderboard_preferences',
  'select,insert,update,delete,truncate') and not has_table_privilege('anon',
  'points_private.leaderboard_preferences', 'select,insert,update,delete,truncate'),
  'Account preferences are inaccessible to client roles');
select ok(exists (
  select 1 from pg_trigger where tgrelid = 'points_private.leaderboard_preferences'::regclass
    and tgfoid = 'migration_guard_private.guard_truncate()'::regprocedure and tgenabled in ('O','A')
), 'The database guard also protects the preference table');
set local role anon;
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
select pg_temp.login(6);
select throws_ok($$select public.get_points_leaderboard()$$, '42501', null, 'A banned account cannot read ranks');
select pg_temp.login(5);
select throws_ok($$select public.get_points_leaderboard()$$, '42501', null, 'An incomplete account cannot read ranks');

select pg_temp.login(2);
select is(public.get_points_leaderboard(), jsonb_build_object(
  'identity_private', true, 'revision', pg_temp.uid(2), 'entries', jsonb_build_array(
    pg_temp.private_entry(1, 9800, 'Major 1'), pg_temp.private_entry(2, 9600, 'Major 2', true),
    pg_temp.private_entry(3, 9500, 'Major 4'), pg_temp.private_entry(4, 0, 'Major 3')
  )
), 'Default board is strictly anonymous, even for discoverable profiles, and excludes ineligible accounts');
select pg_temp.login(1);
select is(pg_temp.entry(1)->'points', public.get_my_points()->'balance',
  'Rank uses the exact profile total, including reserved points');
select throws_ok($$select public.set_leaderboard_privacy(false, null)$$, '22023', null, 'A revision is required');
select throws_ok($$select public.set_leaderboard_privacy(null, pg_temp.uid(1))$$, '22023', null, 'An explicit choice is required');
select throws_ok($$select public.set_leaderboard_privacy(false, pg_temp.uid(2))$$, '40001', null,
  'A peer revision cannot change another account');
create temp table prior_visibility as
  select p.is_discoverable, p.visibility_revision, c.hide_available_at
  from public.profiles p join public.profile_visibility_cooldowns c on c.profile_id = p.id where p.id = auth.uid();
select is(public.set_leaderboard_privacy(false, pg_temp.revision())->'identity_private', 'false'::jsonb,
  'Explicit leaderboard opt-in returns the saved preference');
select isnt(pg_temp.revision(), pg_temp.uid(1), 'A successful write advances only the leaderboard revision');
select is(public.set_leaderboard_privacy(true, pg_temp.revision())->'entries'->0,
  pg_temp.private_entry(1, 9800, 'Major 1', true), 'Hiding an identity is immediate during the basic profile cooldown');
select throws_ok($$select public.set_leaderboard_privacy(false, pg_temp.uid(1))$$, '40001', null,
  'An old device cannot republish a private identity');
select is(public.get_points_leaderboard()->'identity_private', 'true'::jsonb, 'A stale save changes nothing');
select is(public.set_leaderboard_privacy(false, pg_temp.revision())->'identity_private', 'false'::jsonb,
  'A fresh choice may show the identity again');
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
  'avatar_path', pg_temp.uid(1)::text || '/first.jpg', 'is_sfu_verified', true
), 'A verified sharing peer sees the profile link and badge for an opted-in student');
select pg_temp.login(3);
select is(pg_temp.entry(1), pg_temp.private_entry(1, 9800, 'Major 1'),
  'An unverified viewer gets no identity or link even for a public leader');
select pg_temp.login(4);
select is(pg_temp.entry(1), pg_temp.private_entry(1, 9800, 'Major 1'),
  'A hidden viewer also gets no identity or link');
select is(public.set_leaderboard_privacy(false, pg_temp.revision())->'identity_private', 'false'::jsonb,
  'An independent choice can be stored while the profile is hidden');
select ok((select not is_discoverable from public.profiles where id = auth.uid())
  and not exists (select 1 from public.profile_visibility_cooldowns where profile_id = auth.uid()),
  'Leaderboard opt-in never shares the basic profile or starts a cooldown');
select pg_temp.login(2);
select is(pg_temp.entry(3), pg_temp.private_entry(3, 9500, 'Major 4'),
  'Opting into the leaderboard does not bypass a hidden profile');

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
select is(pg_temp.entry(1), pg_temp.private_entry(1, 9800, 'Major 1'), 'Hiding the basic profile revokes the visible card');
select pg_temp.login(1);
update public.profiles set is_discoverable = true, share_for_four_hours = coalesce(visibility_revision, id) where id = auth.uid();
select is(pg_temp.revision(), (select revision from board_revision), 'Ordinary sharing preserves the board choice');
select pg_temp.login(2);
select is(pg_temp.entry(1)->>'profile_id', pg_temp.uid(1)::text, 'The existing opt-in is honored when both may share');
select lives_ok($$select public.set_leaderboard_privacy(false, pg_temp.revision())$$, 'Second student opts in');
select lives_ok($$select public.set_student_block(pg_temp.uid(1), true, 0)$$, 'A visible peer can block');
select is(pg_temp.entry(1), pg_temp.private_entry(1, 9800, 'Major 1'), 'A block anonymizes the other student in place');
select pg_temp.login(1);
select is(pg_temp.entry(2), pg_temp.private_entry(2, 9600, 'Major 2'), 'A block works in both directions');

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
select results_eq(
  $$select (e->>'rank')::integer, (e->>'points')::integer, e->>'major', (e->>'is_self')::boolean
    from jsonb_array_elements(public.get_points_leaderboard()->'entries') with ordinality rows(e, i) order by i$$,
  $$select n, case n when 1 then 9800 when 2 then 9600 when 3 then 9500 else 9000 - (n + 6) end,
      'Major ' || case when n <= 2 then n when n = 3 then 4 else n + 6 end, false from generate_series(1, 50) n order by n$$,
  'Ranks are sequential by total, ties break deterministically by profile ID, no out-of-range self row');

select pg_temp.login(2);
select is(public.begin_my_account_deletion(pg_temp.uid(3000), repeat('d', 64), 'DELETE')->>'accepted', 'true',
  'An opted-in student can use the normal account deletion flow');
select throws_ok($$select public.get_points_leaderboard()$$, 'PT403', null, 'Deleted accounts cannot access the board');
reset role;
select ok(not exists(select 1 from points_private.leaderboard_preferences where profile_id = pg_temp.uid(2))
  and exists(select 1 from points_private.leaderboard_preferences where profile_id = pg_temp.uid(1)),
  'Tombstoning an account clears only its own leaderboard preference');
select * from finish();
rollback;
