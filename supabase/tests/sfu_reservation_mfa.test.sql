begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function pg_temp.uid(n integer) returns uuid language sql immutable as $$
  select ('d1460001-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.reserve(session_number integer, token_aal text) returns text language sql as $$
  select public.reserve_sfu_verification(
    pg_temp.uid(1),pg_temp.uid(session_number),'mfa-reserve@sfu.ca',null,token_aal
  )->>'status';
$$;

select ok(not has_function_privilege(r, f, 'execute'), r || ' cannot call ' || f)
from unnest(array['anon','authenticated']) r cross join unnest(array[
  'public.reserve_sfu_verification(uuid,uuid,text,text,text)',
  'account_private.reserve_sfu_verification(uuid,uuid,text,text,text)',
  'account_private.reserve_sfu_verification(uuid,uuid,text,text)']) f;
select ok(not has_function_privilege(r, 'account_private.reserve_sfu_capacity(uuid,uuid,text,text)', 'execute'),
  r || ' cannot bypass the assurance check')
from unnest(array['anon','authenticated','service_role']) r;

insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
select pg_temp.uid(n),'mfa-reserve-' || n || '@example.test',now(),'{"provider":"email"}'::jsonb
from generate_series(1,3) n;
insert into auth.mfa_factors(id,user_id,friendly_name,factor_type,status,created_at,updated_at)
values (pg_temp.uid(41),pg_temp.uid(1),'First','totp','unverified',now(),now()),
       (pg_temp.uid(42),pg_temp.uid(1),'Second','totp','unverified',now(),now()),
       (pg_temp.uid(43),pg_temp.uid(2),'Pending','totp','unverified',now(),now());
insert into auth.sessions(id,user_id,created_at,aal,factor_id,not_after)
values (pg_temp.uid(11),pg_temp.uid(1),now(),'aal1',null,null),
       (pg_temp.uid(12),pg_temp.uid(1),now(),'aal1',null,null),
       (pg_temp.uid(13),pg_temp.uid(1),now(),'aal2',pg_temp.uid(41),now() - interval '1 hour'),
       (pg_temp.uid(14),pg_temp.uid(1),now(),'aal2',pg_temp.uid(42),null),
       (pg_temp.uid(15),pg_temp.uid(2),now(),'aal1',null,null),
       (pg_temp.uid(16),pg_temp.uid(3),now(),'aal1',null,null);

-- The worker authenticated an AAL1 token before enrollment. Even upgrading the
-- very same session before the reservation must not promote that token.
update auth.mfa_factors set status = 'verified' where id = pg_temp.uid(41);
update auth.sessions set aal = 'aal2', factor_id = pg_temp.uid(41) where id = pg_temp.uid(11);
set local role service_role;
select throws_ok($$select pg_temp.reserve(11,'aal1')$$,'42501',null,'Earlier AAL1 token stays first-factor');
select throws_ok($$select pg_temp.reserve(11,null)$$,'42501',null,'Missing token assurance fails closed');
select throws_ok($$select public.reserve_sfu_verification(pg_temp.uid(1),pg_temp.uid(11),'mfa-reserve@sfu.ca',null)$$,
  '42501',null,'Older workers cannot skip MFA');
select throws_ok($$select public.issue_sfu_verification(pg_temp.uid(1),pg_temp.uid(11),'mfa-reserve@sfu.ca')$$,
  '42501',null,'Legacy issuance cannot skip MFA');
select throws_ok($$select pg_temp.reserve(12,'aal2')$$,'42501',null,'AAL2 token requires a live upgraded session');
select throws_ok($$select pg_temp.reserve(13,'aal2')$$,'42501',null,'Expired sessions cannot request codes');
select throws_ok($$select pg_temp.reserve(14,'aal2')$$,'42501',null,'Another verified factor cannot authorize the session');
select throws_ok($$select pg_temp.reserve(15,'aal2')$$,'42501',null,'A session from another account is rejected');
reset role;
select is_empty($$select from account_private.sfu_code_requests where actor = pg_temp.uid(1)$$,
  'Denied reservations never consume capacity');
select is_empty($$select from account_private.sfu_challenges where profile_id = pg_temp.uid(1)$$,
  'Denied reservations never leave a challenge');

set local role service_role;
select is(pg_temp.reserve(11,'aal2'),'issued','A matching AAL2 token and session can reserve mail');
select is(public.reserve_sfu_verification(pg_temp.uid(2),pg_temp.uid(15),'pending@sfu.ca',null,'aal1')->>'status',
  'issued','Pending enrollment does not prevent delivery');
select is(public.reserve_sfu_verification(pg_temp.uid(3),pg_temp.uid(16),'legacy@sfu.ca',null)->>'status',
  'issued','Existing workers can still serve unenrolled accounts');
reset role;
select * from finish();
rollback;
