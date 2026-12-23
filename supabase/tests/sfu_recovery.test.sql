begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function pg_temp.uid(n integer) returns uuid language sql immutable as $$
  select ('6d55ba05-75ec-4a65-ae4a-' || lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.request_code(n integer, action text default 'send', proof text default 'a',
  recipient text default null, sid integer default null, assurance text default 'aal1')
returns text language sql as $$
  select public.process_sfu_recovery(pg_temp.uid(n), pg_temp.uid(coalesce(sid,100+n)), assurance,
    case when n = 8 then 'alias+login@sfu.ca' else 'test-' || n || '@example.test' end,
    coalesce(recipient,'test-' || n || '@sfu.ca'), action, repeat(proof,64))->>'status';
$$;
create function pg_temp.login(sid integer, issued bigint, assurance text default 'aal1')
returns void language plpgsql as $$
begin
  perform set_config('clu.mfa_checked_user', '', true);
  perform set_config('request.jwt.claim.sub',pg_temp.uid(1)::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object(
    'role','authenticated','sub',pg_temp.uid(1),'session_id',pg_temp.uid(sid),
    'aal',assurance,'iat',issued,'user_metadata',jsonb_build_object('aal','aal2'))::text,true);
end $$;
create function pg_temp.epoch() returns bigint language sql stable as $$
  select floor(extract(epoch from statement_timestamp()))::bigint;
$$;

select ok(not has_function_privilege(r,f,'execute'),r || ' cannot invoke ' || f)
from unnest(array['anon','authenticated']) r cross join unnest(array[
  'public.process_sfu_recovery(uuid,uuid,text,text,text,text,text)',
  'mfa_private.process_sfu_recovery(uuid,uuid,text,text,text,text,text)']) f;
select ok(not has_function_privilege(r,f,'execute'),r || ' cannot invoke ' || f)
from unnest(array['anon','service_role']) r cross join unnest(array[
  'public.my_sfu_recovery_remaining()','mfa_private.my_sfu_recovery_remaining()']) f;
select ok(not has_function_privilege(r,f,'execute'),r || ' cannot invoke ' || f)
from unnest(array['anon','authenticated','service_role']) r cross join unnest(array[
  'mfa_private.sfu_recovery_seconds()','mfa_private.sfu_recovery_state(uuid,uuid)']) f;
select ok(not has_any_column_privilege(r,t,'select,insert,update')
  and not has_table_privilege(r,t,'delete,truncate')
  and (select relrowsecurity from pg_class where oid=t::regclass),
  r || ' cannot directly access ' || t)
from unnest(array['anon','authenticated','service_role']) r cross join unnest(array[
  'mfa_private.sfu_recovery_sessions','mfa_private.sfu_recovery_attempts']) t;

insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
select pg_temp.uid(i), case when i = 8 then 'alias+login@sfu.ca' else 'test-' || i || '@example.test' end,
  case when i <> 10 then now() end,'{"provider":"google"}'::jsonb from generate_series(1,16) i;
update public.profiles set display_name='Recovery tester',onboarding_completed_at=now()
  where id in (select pg_temp.uid(i) from generate_series(1,16) i);
insert into auth.identities(id,user_id,provider,provider_id,identity_data,created_at,updated_at)
select pg_temp.uid(300+i),pg_temp.uid(i),'google','recovery-'||i,
  jsonb_build_object('sub','recovery-'||i,'email','test-'||i||'@example.test'),now(),now()
from generate_series(1,16) i;
insert into auth.identities(id,user_id,provider,provider_id,identity_data,created_at,updated_at)
values(pg_temp.uid(400),pg_temp.uid(9),'discord','extra-link',
  '{"sub":"extra-link","email":"other+tag@SFU.ca"}',now(),now());
insert into account_private.sfu_memberships(profile_id,mailbox,via_login)
select pg_temp.uid(i),account_private.sfu_mailbox_key('test-'||i||'@sfu.ca'),i=2
from generate_series(1,16) i where i <> 16;
insert into auth.mfa_factors(id,user_id,friendly_name,factor_type,status,created_at,updated_at)
select pg_temp.uid(200+i),pg_temp.uid(i),'First','totp','verified',now(),now()
from generate_series(1,16) i;
update auth.mfa_factors set status='unverified' where user_id = pg_temp.uid(3);
insert into auth.sessions(id,user_id,created_at,aal)
select pg_temp.uid(100+i),pg_temp.uid(i),now()-interval '1 minute','aal1' from generate_series(1,16) i;
insert into auth.sessions(id,user_id,created_at,aal,factor_id)
values(pg_temp.uid(51),pg_temp.uid(1),now(),'aal1',null),
      (pg_temp.uid(52),pg_temp.uid(1),now(),'aal2',pg_temp.uid(201));
insert into auth.mfa_amr_claims(id,session_id,authentication_method,created_at,updated_at)
select pg_temp.uid(500+i),pg_temp.uid(100+i),
  case when i=11 then 'recovery' when i=5 then 'otp' when i=6 then 'password' else 'oauth' end,
  now(),now() from generate_series(1,16) i;
insert into auth.mfa_amr_claims(id,session_id,authentication_method,created_at,updated_at)
values(pg_temp.uid(551),pg_temp.uid(51),'oauth',now(),now());
update auth.sessions set created_at=now()-interval '31 minutes' where id=pg_temp.uid(112);
update auth.sessions set not_after=now()-interval '1 second' where id=pg_temp.uid(113);
update auth.users set banned_until=now()+interval '1 hour' where id=pg_temp.uid(7);
update auth.users set email_change='later@example.test' where id=pg_temp.uid(14);
insert into safety_private.staff_roles(profile_id,role,enabled) values(pg_temp.uid(4),'admin',true);

set local role service_role;
select is(pg_temp.request_code(2),'denied','An automatically claimed login is not an independent campus mailbox');
select is(pg_temp.request_code(3),'denied','Pending factors are insufficient');
select is(pg_temp.request_code(4),'denied','Admins cannot use student recovery');
select is(pg_temp.request_code(7),'denied','A banned login cannot request a delivery');
select is(pg_temp.request_code(8),'denied','An SFU login is excluded even if it uses a different alias');
select is(pg_temp.request_code(9),'denied','A linked social identity uses an SFU alias');
select is(pg_temp.request_code(10),'denied','Unconfirmed login rejected');
select is(pg_temp.request_code(11),'denied','Password recovery session rejected');
select is(pg_temp.request_code(12),'denied','Token refresh cannot revive the 30-minute request window');
select is(pg_temp.request_code(13),'denied','Expired session rejected');
select is(pg_temp.request_code(14),'denied','Pending email change rejected');
select is(pg_temp.request_code(16),'denied','Missing campus membership rejected');
select is(pg_temp.request_code(1,'send','a','test-1+tag@sfu.ca'),'denied','A tag cannot redirect the mail');
select is(pg_temp.request_code(1,'send','a',null,102),'denied','Wrong account rejected');
select is(pg_temp.request_code(1,'send','a',null,101,'aal2'),'denied','Wrong assurance rejected');
select is(pg_temp.request_code(1,'send','X'),'denied','Malformed proof rejected');
select is(pg_temp.request_code(5,'send','a','other@sfu.ca'),'ignored','A guess does not authorize email');
select is(pg_temp.request_code(5),'limited','Guesses consume account delivery capacity');
select is(pg_temp.request_code(5,'verify'),'invalid','A guess does not create a usable proof');
select is(pg_temp.request_code(6),'sent','A password session can request a code');
select is(pg_temp.request_code(6,'verify','b'),'invalid','Failed attempt '||i) from generate_series(1,5) i;
select is(pg_temp.request_code(6,'verify'),'invalid','Five failures consume the proof');
select is(pg_temp.request_code(15),'sent','Send code for expiry check');
reset role;

update mfa_private.sfu_recovery_attempts set requested_at=now()-interval '11 minutes' where user_id=pg_temp.uid(15);
select is(pg_temp.request_code(15,'verify'),'invalid','Expired code cannot be used');
select is(pg_temp.request_code(15,'send','b'),'sent','Request replacement');
update account_private.sfu_memberships set mailbox=account_private.sfu_mailbox_key('new@sfu.ca')
  where profile_id=pg_temp.uid(15);
select is(pg_temp.request_code(15,'verify','b'),'invalid','Changing membership invalidates pending proof');
select is_empty('select from mfa_private.sfu_recovery_sessions
  where user_id in (select pg_temp.uid(i) from generate_series(1,16) i)',
  'None of the test accounts has unlocked yet');

select is(pg_temp.request_code(1),'sent','OAuth login with independent SFU membership can send');
select is(pg_temp.request_code(1,'send','b',null,51),'limited','Cooldown also covers another login');
update mfa_private.sfu_recovery_attempts set requested_at=now()-interval '2 minutes' where user_id=pg_temp.uid(1);
select is(pg_temp.request_code(1,'send','b'),'sent','Resend after cooldown');
select is(pg_temp.request_code(1,'verify','a'),'invalid','A resend invalidates the prior code');
select is(pg_temp.request_code(1,'verify','b',null,51),'invalid','A different live login cannot redeem it');
select is(pg_temp.request_code(1,'verify','b','other@sfu.ca'),'invalid','Wrong SFU submission cannot redeem it');
set local role service_role;
select is(pg_temp.request_code(1,'verify','b'),'granted','Only the issuing login can complete the challenge');
select is(pg_temp.request_code(1,'verify','b'),'denied','A redeemed code cannot extend the time limit');
reset role;
select is((select aal::text from auth.sessions where id=pg_temp.uid(101)),'aal1','Auth assurance unchanged');
select is((select status::text from auth.mfa_factors where id=pg_temp.uid(201)),'verified','Authenticator preserved');

-- Simulate second-boundary token rotation without sleeps.
update mfa_private.sfu_recovery_sessions set verified_at=to_timestamp(pg_temp.epoch()-5)
  where user_id=pg_temp.uid(1);

select set_config('test.sfu_granted_at',
  (select floor(extract(epoch from verified_at))::bigint::text from mfa_private.sfu_recovery_sessions
    where user_id=pg_temp.uid(1)),true);
set local role authenticated;
select pg_temp.login(101,current_setting('test.sfu_granted_at')::bigint-1);
select is(mfa_private.session_allowed(),false,'A token from before verification stays locked');
select pg_temp.login(101,current_setting('test.sfu_granted_at')::bigint);
select is(mfa_private.session_allowed(),false,'A token issued in the same whole second cannot inherit access');
select pg_temp.login(101,null);
select is(mfa_private.session_allowed(),false,'Missing issue time stays locked');
select pg_temp.login(51,pg_temp.epoch());
select is(mfa_private.session_allowed(),false,'Another session remains locked despite a newer token');
select pg_temp.login(101,pg_temp.epoch());
select throws_ok('select public.my_sfu_recovery_remaining()','42501',null,'The API hook must run first');
select lives_ok('select mfa_private.check_api_request()','Fresh JWT passes the same API hook');
select ok(public.my_sfu_recovery_remaining() between 28700 and 28800,'The eight-hour window is fixed');
select ok(exists(select from public.profiles where id=pg_temp.uid(1)),'The student can read their own profile');
select is(public.is_mfa_enforcement_ready(),false,'MFA setup is unavailable to an alternate session');
select throws_ok('select public.get_my_account_deletion_preflight()','42501',null,'Deletion preflight blocked');
select throws_ok('select account_private.deletion_preflight()','42501',null,'Direct preflight blocked');
select throws_ok($$select public.begin_my_account_deletion(pg_temp.uid(601),repeat('a',64),'DELETE')$$,
  '42501',null,'Deletion RPC blocked');
select throws_ok($$select account_private.begin_deletion(pg_temp.uid(602),repeat('b',64),'DELETE')$$,
  '42501',null,'Direct private deletion blocked');
select pg_temp.login(52,pg_temp.epoch(),'aal2');
select lives_ok('select mfa_private.check_api_request()','Native verified session unaffected');
select is(public.my_sfu_recovery_remaining(),0,'Ordinary sessions have no alternate deadline');
select is(public.is_mfa_enforcement_ready(),true,'Native session can still manage MFA');
select pg_temp.login(101,pg_temp.epoch());
reset role;

select is_empty('select from account_private.deletions where profile_id=pg_temp.uid(1)','No deletion started');
update mfa_private.sfu_recovery_sessions set verified_at=now()-interval '8 hours 1 minute'
  where user_id=pg_temp.uid(1);
select is(mfa_private.session_allowed(),false,'Access ends even if the client stays open');
update mfa_private.sfu_recovery_sessions set verified_at=now()-interval '1 minute'
  where user_id=pg_temp.uid(1);
select is(mfa_private.session_allowed(),true,'The fixture has a valid window again');
update account_private.sfu_memberships set via_login=true where profile_id=pg_temp.uid(1);
select is(mfa_private.session_allowed(),false,'A changed membership cancels access');
update account_private.sfu_memberships set via_login=false where profile_id=pg_temp.uid(1);
update auth.users set email='changed@example.test' where id=pg_temp.uid(1);
select is(mfa_private.session_allowed(),false,'A changed primary email cancels access');
update auth.users set email='test-1@example.test' where id=pg_temp.uid(1);
update auth.mfa_factors set status='unverified' where id=pg_temp.uid(201);
select is(mfa_private.session_allowed(),false,'Removing the final factor cannot free a restricted login');
update auth.mfa_factors set status='verified' where id=pg_temp.uid(201);
select is(mfa_private.session_allowed(),true,'Existing verified set restored in test fixture');
insert into safety_private.staff_roles(profile_id,role,enabled) values(pg_temp.uid(1),'moderator',true);
select is(mfa_private.session_allowed(),false,'A promotion cancels student access immediately');
select throws_ok('select safety_private.require_staff()','42501',null,'Even a late role assignment cannot confer staff access');
delete from safety_private.staff_roles where profile_id=pg_temp.uid(1);
delete from auth.sessions where id=pg_temp.uid(101);
select is(mfa_private.session_allowed(),false,'A revoked Auth session cannot be used again');
select is_empty('select from mfa_private.sfu_recovery_sessions where user_id=pg_temp.uid(1)',
  'Revocation removes the alternate session record');
select * from finish();
rollback;
