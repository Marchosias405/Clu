begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function pg_temp.uid(i integer) returns uuid language sql immutable as $$
  select ('b6025b58-3776-4f23-9ed8-' || lpad(i::text, 12, '0'))::uuid;
$$;
create function pg_temp.login(i integer, sid integer, assurance text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.uid(i)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'role', 'authenticated', 'sub', pg_temp.uid(i), 'session_id', pg_temp.uid(sid),
    'aal', assurance, 'user_metadata', jsonb_build_object('aal', 'aal2')
  )::text, true);
end $$;

select ok(exists (
  select from pg_db_role_setting
  where setrole = 'authenticator'::regrole
    and 'pgrst.db_pre_request=mfa_private.check_api_request' = any(setconfig)
), 'PostgREST checks all routes before executing the requested operation');
select is_empty($$
  select c.oid::regclass from pg_class c
  where ((c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p')
      and has_any_column_privilege('authenticated', c.oid, 'select,insert,update'))
      or c.oid in ('storage.objects'::regclass, 'realtime.messages'::regclass))
    and not (c.relrowsecurity and exists (
      select from pg_policy p where p.polrelid = c.oid and p.polname = 'require_enrolled_mfa'
      and not p.polpermissive and p.polcmd = '*' and 'authenticated'::regrole = any(p.polroles)
      and p.polqual is not null and p.polwithcheck is not null
    ))
$$, 'Every app table plus Storage and Realtime has restrictive read and write protection');
select ok(not has_function_privilege(r, 'mfa_private.session_allowed()', 'execute')
  and not has_function_privilege(r, 'public.is_mfa_enforcement_ready()', 'execute'),
  r || ' cannot inspect student assurance') from unnest(array['anon','service_role']) r;
set local role anon;
select lives_ok('select mfa_private.check_api_request()', 'Signed-out public API access is unchanged');
reset role;
set local role service_role;
select lives_ok('select mfa_private.check_api_request()', 'Server-only workers retain their existing access');
reset role;

insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
select pg_temp.uid(i), 'mfa-fixture-' || i || '@example.test', now(),
  jsonb_build_object('provider', case when i = 1 then 'google' when i = 2 then 'discord' else 'email' end)
from generate_series(1, 3) i;
-- Leave the first profile incomplete. MFA must apply before onboarding and
-- independent of provider or SFU verification.
insert into auth.mfa_factors(id, user_id, friendly_name, factor_type, status, created_at, updated_at)
values (pg_temp.uid(41), pg_temp.uid(1), 'Test', 'totp', 'verified', now(), now()),
       (pg_temp.uid(42), pg_temp.uid(2), 'Test', 'totp', 'unverified', now(), now());
insert into auth.sessions(id, user_id, created_at, aal, factor_id, not_after)
values (pg_temp.uid(11), pg_temp.uid(1), now(), 'aal1', null, null),
       (pg_temp.uid(12), pg_temp.uid(1), now(), 'aal2', pg_temp.uid(41), null),
       (pg_temp.uid(13), pg_temp.uid(1), now(), 'aal2', pg_temp.uid(41), now() - interval '1 hour'),
       (pg_temp.uid(14), pg_temp.uid(2), now(), 'aal1', null, null),
       (pg_temp.uid(15), pg_temp.uid(3), now(), 'aal1', null, null);
insert into storage.objects (bucket_id, name, owner_id)
values ('avatars', pg_temp.uid(1)::text || '/first.jpg', pg_temp.uid(1)::text);

set local role authenticated;
select pg_temp.login(3, 15, 'aal1');
select is(public.is_mfa_enforcement_ready(), false, 'No enrollment offer if the API hook has not run');
select lives_ok('select mfa_private.check_api_request()', 'Users without any factors can sign in');
select is(public.is_mfa_enforcement_ready(), true, 'Active hook permits new enrollments');
select pg_temp.login(2, 14, 'aal1');
select is(public.is_mfa_enforcement_ready(), false, 'API marker does not transfer to a different account');
select lives_ok('select mfa_private.check_api_request()', 'A pending Discord setup never locks the owner out');
select is(public.is_mfa_enforcement_ready(), true, 'Pending setup can be finished');

select pg_temp.login(1, 11, 'aal1');
select throws_ok('select mfa_private.check_api_request()', '42501',
  'Complete two-step verification in Clu to continue.',
  'Google sign-in alone cannot pass the API hook for an enrolled account');
select is(public.is_mfa_enforcement_ready(), false, 'An unchecked user cannot pass the setup check');
select is_empty('select from public.profiles where id = pg_temp.uid(1)', 'Incomplete own profile is hidden at AAL1');
select is_empty($$select from storage.objects where bucket_id = 'avatars' and owner_id = pg_temp.uid(1)::text$$,
  'Storage hides even the owner’s avatar at AAL1');
select is_empty($$update public.profiles set display_name = 'Denied' where id = pg_temp.uid(1) returning id$$,
  'AAL1 cannot edit a profile');
select pg_temp.login(1, 12, 'aal1');
select is(mfa_private.session_allowed(), false, 'Pre-upgrade JWT with an upgraded session is denied');
select pg_temp.login(1, 12, null);
select is(mfa_private.session_allowed(), false, 'Missing assurance fails closed despite editable user metadata');
select pg_temp.login(1, 11, 'aal2');
select is(mfa_private.session_allowed(), false, 'AAL2 token with a downgraded session is denied');
select pg_temp.login(1, 13, 'aal2');
select is(mfa_private.session_allowed(), false, 'Expired sessions are denied');
select pg_temp.login(1, 14, 'aal2');
select is(mfa_private.session_allowed(), false, 'Session from another account is denied');
select pg_temp.login(1, 12, 'aal2');
select lives_ok('select mfa_private.check_api_request()', 'A matching live AAL2 session can use the API');
select is(public.is_mfa_enforcement_ready(), true, 'Verified users may access setup');
select is((select count(*) from public.profiles where id = pg_temp.uid(1)), 1::bigint, 'AAL2 restores own profile access');
select is((select count(*) from storage.objects where bucket_id = 'avatars' and owner_id = pg_temp.uid(1)::text),
  1::bigint, 'AAL2 restores avatar access');
select lives_ok('select public.get_my_account_deletion_preflight()', 'Verified session can check deletion eligibility');

reset role;
update auth.mfa_factors set status = 'verified' where id = pg_temp.uid(42);
set local role authenticated;
select pg_temp.login(2, 14, 'aal1');
select throws_ok('select mfa_private.check_api_request()', '42501', null,
  'Completing Discord enrollment protects already-issued tokens immediately');

reset role;
insert into safety_private.account_standing (profile_id, suspended_until)
values (pg_temp.uid(3), now() + interval '1 day');
set local role authenticated;
select pg_temp.login(3, 15, 'aal1');
select lives_ok('select mfa_private.check_api_request()', 'Suspension does not block access to the appeal and deletion paths');
select throws_ok('select public.is_mfa_enforcement_ready()', 'PT403', null, 'Suspension guard applies to setup');
select lives_ok('select public.get_my_account_deletion_preflight()', 'Suspended account retains deletion guidance');

select * from finish();
rollback;
