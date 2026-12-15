begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function pg_temp.uid(n integer) returns uuid language sql immutable as $$
  select ('fa720000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.login(n integer) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.uid(n)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', pg_temp.uid(n), 'role', 'authenticated', 'session_id', pg_temp.uid(n + 100)
  )::text, true);
end;
$$;
insert into auth.users(raw_app_meta_data,id, email, email_confirmed_at)
select '{"provider":"email"}'::jsonb, pg_temp.uid(n), 'visibility-cooldown-' || n || '@sfu.ca', now() from generate_series(1, 2) n;
insert into auth.sessions(id, user_id, created_at)
select pg_temp.uid(n + 100), pg_temp.uid(n), now() from generate_series(1, 2) n;
-- Model an already-visible account at migration time, with no recorded opt-in.
update public.profiles set display_name = 'Existing Student', is_discoverable = true where id = pg_temp.uid(2);
delete from public.profile_visibility_cooldowns where profile_id = pg_temp.uid(2);

select ok(not has_table_privilege('anon', 'public.profile_visibility_cooldowns', 'select'),
  'Anonymous clients cannot read visibility deadlines');
select ok(not has_table_privilege('authenticated', 'public.profile_visibility_cooldowns', 'insert,update,delete,truncate'),
  'Students cannot create, shorten, or clear a deadline');
select ok(not has_column_privilege('authenticated', 'public.profiles', 'deleted_at', 'update')
  and not has_table_privilege('authenticated', 'public.profiles', 'delete,insert'),
  'Students cannot tombstone or replace their profile row');

set local role authenticated;
select pg_temp.login(1);
select is((select count(*) from public.profile_visibility_cooldowns), 0::bigint, 'New hidden profile starts unlocked');
select set_config('test.visibility_started', clock_timestamp()::text, true);
select ok(not has_column_privilege('authenticated', 'public.profiles', 'visibility_revision', 'update'),
  'Only the server can advance the visibility revision');
update public.profiles set display_name = 'New Student', is_discoverable = true where id = auth.uid();
select ok((select not is_discoverable and display_name = 'New Student' from public.profiles where id = auth.uid())
    and not exists(select from public.profile_visibility_cooldowns),
  'A legacy save can edit the name without silently starting a public period');
update public.profiles set is_discoverable = true, share_for_four_hours = id where id = auth.uid();
select ok((select share_for_four_hours is null and visibility_revision is not null from public.profiles where id = auth.uid()),
  'The acknowledgement is consumed and cannot be replayed');
create temp table first_opt_in as select hide_available_at from public.profile_visibility_cooldowns;
select ok((select hide_available_at between current_setting('test.visibility_started')::timestamptz + interval '4 hours'
    and clock_timestamp() + interval '4 hours' from first_opt_in),
  'Sharing at onboarding starts a four-hour server deadline');
select throws_ok($$update public.profiles set is_discoverable = false, major = 'Rejected' where id = auth.uid()$$,
  'P0001', 'Profile must remain visible for four hours after sharing.', 'An early direct hide is rejected');
select ok((select is_discoverable and major is null from public.profiles where id = auth.uid()),
  'The rejected save leaves the profile intact');
update public.profiles set major = 'Computing', is_discoverable = true where id = auth.uid();
update public.profiles set major = 'Physics' where id = auth.uid();
select is((select hide_available_at from public.profile_visibility_cooldowns), (select hide_available_at from first_opt_in),
  'Unrelated saves and repeated opt-in keep the original deadline');
select is((select major from public.profiles where id = auth.uid()), 'Physics', 'Other edits save during the cooldown');

select pg_temp.login(2);
select is((select count(*) from public.profiles where id = pg_temp.uid(1)), 1::bigint, 'A sharing peer can read the profile');
select is((select count(*) from public.profile_visibility_cooldowns where profile_id = pg_temp.uid(1)), 0::bigint,
  'Even a sharing peer cannot read its cooldown');
update public.profiles set is_discoverable = false where id = auth.uid();
select is((select is_discoverable from public.profiles where id = auth.uid()), false, 'A legacy visible profile can hide immediately');
update public.profiles set is_discoverable = true, share_for_four_hours = coalesce(visibility_revision, id) where id = auth.uid();
select ok(exists(select from public.profile_visibility_cooldowns where profile_id = auth.uid()),
  'A hidden student can opt back in immediately');

-- Advance this fixture to the deadline without depending on the device clock.
reset role;
update public.profile_visibility_cooldowns set hide_available_at = clock_timestamp() where profile_id = pg_temp.uid(1);
set local role authenticated;
select pg_temp.login(1);
update public.profiles set is_discoverable = false where id = auth.uid();
select is((select count(*) from public.profile_visibility_cooldowns), 0::bigint, 'Hiding at expiry clears the deadline');
update public.profiles set major = 'Math', is_discoverable = true where id = auth.uid();
select ok((select not is_discoverable and major = 'Math' from public.profiles where id = auth.uid()),
  'A stale form cannot undo a hide on another device');
select throws_ok($$update public.profiles set is_discoverable = true, share_for_four_hours = id where id = auth.uid()$$,
  'P0001', 'Profile visibility changed. Review the setting and try again.', 'A stale opt-in cannot start another cooldown');
update public.profiles set is_discoverable = true, share_for_four_hours = coalesce(visibility_revision, id) where id = auth.uid();
select ok((select hide_available_at > (select hide_available_at from first_opt_in)
  from public.profile_visibility_cooldowns), 'The next opt-in starts a fresh four-hour window');

select is(public.begin_my_account_deletion(pg_temp.uid(201), repeat('a',64), 'DELETE')->>'accepted', 'true',
  'An account with an active cooldown can delete immediately');
reset role;
select ok((select deleted_at is not null and not is_discoverable from public.profiles where id = pg_temp.uid(1))
  and not exists(select from public.profile_visibility_cooldowns where profile_id = pg_temp.uid(1)),
  'Deletion hides the profile and erases its deadline');
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '{}', true);
update public.profiles set is_discoverable = false where id = pg_temp.uid(2);
select ok(not exists(select from public.profile_visibility_cooldowns where profile_id = pg_temp.uid(2)),
  'A privileged system removal can hide a locked profile immediately');
select * from finish();
rollback;
