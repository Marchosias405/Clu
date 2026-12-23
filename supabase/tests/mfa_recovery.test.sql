begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function pg_temp.uid(i integer) returns uuid language sql immutable as $$
  select ('f4a5bcee-1051-4be1-ae27-' || lpad(i::text, 12, '0'))::uuid;
$$;
create function pg_temp.recover(
  account_no integer, login_no integer, assurance text, action_name text,
  digest_char text default 'a'
) returns jsonb language sql as $$
  select public.process_mfa_recovery(pg_temp.uid(account_no), pg_temp.uid(login_no),
    assurance, 'recovery-' || account_no || '@example.test', action_name, repeat(digest_char,64));
$$;

select ok(not has_function_privilege(r,f,'execute'), r || ' cannot invoke ' || f)
from unnest(array['authenticated','anon']) r cross join unnest(array[
  'mfa_private.process_mfa_recovery(uuid,uuid,text,text,text,text)',
  'public.process_mfa_recovery(uuid,uuid,text,text,text,text)']) f;
select ok(not has_function_privilege(r, 'mfa_private.recovery_receipt_matches(uuid,uuid)', 'execute')
  and not has_any_column_privilege(r, 'mfa_private.recovery_requests','select,insert,update')
  and not has_table_privilege(r, 'mfa_private.recovery_requests', 'delete,truncate'),
  r || ' cannot look up support references or read/write private proofs')
from unnest(array['anon','authenticated','service_role']) r;
select ok((select relrowsecurity from pg_class where oid = 'mfa_private.recovery_requests'::regclass),
  'Recovery records have row-level security');

insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data)
select pg_temp.uid(i), 'recovery-' || i || '@example.test', case when i <> 8 then now() end,
  '{"provider":"google"}'::jsonb from generate_series(1,8) i;
insert into auth.sessions(id,user_id,created_at,aal)
select pg_temp.uid(10+i),pg_temp.uid(i),now(),'aal1' from generate_series(1,8) i;
insert into auth.mfa_factors(id,user_id,friendly_name,factor_type,status,created_at,updated_at)
select pg_temp.uid(40+i), pg_temp.uid(i), 'Test', 'totp','verified',now(),now()
from generate_series(1,8) i;
insert into auth.mfa_factors(id,user_id,friendly_name,factor_type,status,created_at,updated_at)
values (pg_temp.uid(50),pg_temp.uid(1),'Pending','totp','unverified',now(),now());
insert into auth.sessions(id,user_id,created_at,aal,factor_id,not_after)
values (pg_temp.uid(21),pg_temp.uid(1),now(),'aal2',pg_temp.uid(41),null),
       (pg_temp.uid(22),pg_temp.uid(1),now(),'aal1',null,null),
       (pg_temp.uid(23),pg_temp.uid(1),now(),'aal2',pg_temp.uid(41),now()-interval '1 hour'),
       (pg_temp.uid(24),pg_temp.uid(1),now(),'aal2',pg_temp.uid(50),null),
       (pg_temp.uid(25),pg_temp.uid(2),now(),'aal2',pg_temp.uid(42),null);
update auth.mfa_factors set status='unverified' where id=pg_temp.uid(47);

set local role service_role;
select is(pg_temp.recover(1,11,'aal2','send')->>'status','denied','AAL2 token needs a matching live session');
select is(pg_temp.recover(1,21,'aal1','send')->>'status','denied','An old AAL1 token cannot inherit an upgrade');
select is(pg_temp.recover(1,12,'aal1','send')->>'status','denied','Session must belong to the account');
select is(pg_temp.recover(1,23,'aal2','send')->>'status','denied','Expired sessions cannot send');
select is(pg_temp.recover(1,24,'aal2','send')->>'status','denied','The session factor must be verified');
select is(pg_temp.recover(7,17,'aal1','send')->>'status','denied','Pending factors do not count');
select is(pg_temp.recover(8,18,'aal1','send')->>'status','denied','Unconfirmed email cannot receive recovery mail');
select is(pg_temp.recover(1,11,'aal1','send','Z')->>'status','denied','Reject malformed digests');
select is(pg_temp.recover(1,11,'aal1',null)->>'status','denied','Reject missing action');
select is(public.process_mfa_recovery(pg_temp.uid(1),pg_temp.uid(11),'aal1',
  'elsewhere@example.test','send',repeat('a',64))->>'status','denied','No arbitrary recipient');

select is(pg_temp.recover(1,11,'aal1','send'),'{"status":"sent"}'::jsonb,
  'A locked login can reserve delivery without receiving the code back');
select is(pg_temp.recover(1,21,'aal2','send','b')->>'status','limited','Cooldown applies across devices');
select is(pg_temp.recover(1,22,'aal1','support')->>'status','invalid','Another locked login cannot use this proof');
select is(pg_temp.recover(1,11,'aal1','backup')->>'status','denied','A mailbox code alone is never a backup session');
select is(pg_temp.recover(1,21,'aal2','support')->>'status','denied','Support is only for the originating locked login');
select is(pg_temp.recover(2,25,'aal2','backup')->>'status','invalid','Another account cannot use this proof');
select is(pg_temp.recover(1,21,'aal2','backup'),'{"status":"backup"}'::jsonb,
  'A trusted session of the same user can redeem a code from the locked device');
select is(pg_temp.recover(1,11,'aal1','support')->>'status','invalid','Backup consumes the proof for all uses');
select is(pg_temp.recover(2,25,'aal2','send')->>'status','sent','A trusted session can start directly');
select is(pg_temp.recover(2,12,'aal1','support')->>'status','invalid','A trusted send cannot be converted to support');
select is(pg_temp.recover(2,25,'aal2','backup')->>'status','backup','Trusted send and redemption on one device work');
reset role;

-- A resend supersedes previous proofs and a reference never grants access.
update mfa_private.recovery_requests set sent_at = now() - interval '2 minutes' where user_id=pg_temp.uid(1);
select is(pg_temp.recover(1,11,'aal1','send','b')->>'status','sent','Cooldown ends');
update mfa_private.recovery_requests set sent_at = now() - interval '2 minutes' where user_id=pg_temp.uid(1);
select is(pg_temp.recover(1,11,'aal1','send','c')->>'status','sent','Resend accepted');
select is(pg_temp.recover(1,11,'aal1','support','b')->>'status','invalid','Older code no longer works');
create temporary table result as select pg_temp.recover(1,11,'aal1','support','c') as response;
select is((select response->>'status' from result),'support','A correct code returns only a support receipt');
select is((select response - 'reference' from result),'{"status":"support"}'::jsonb,'No account details returned');
select is(pg_temp.recover(1,11,'aal1','support','c')->>'status','invalid','Support proof cannot be replayed');
select is(pg_temp.recover(1,21,'aal2','backup','c')->>'status','invalid','No second use from a trusted device');
select ok(mfa_private.recovery_receipt_matches((response->>'reference')::uuid,pg_temp.uid(1)),
  'Owner can check a receipt for the independently identified account') from result;
select ok(not mfa_private.recovery_receipt_matches((response->>'reference')::uuid,pg_temp.uid(2)),
  'Receipt for another account never matches') from result;
select is((select aal::text from auth.sessions where id=pg_temp.uid(11)),'aal1','The session is not upgraded');
select is((select status::text from auth.mfa_factors where id=pg_temp.uid(41)),'verified','The factor is unchanged');
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.uid(1)::text, true);
select set_config('request.jwt.claims', jsonb_build_object('role','authenticated','sub',pg_temp.uid(1),
  'session_id',pg_temp.uid(11),'aal','aal1')::text, true);
select throws_ok('select mfa_private.check_api_request()','42501',null,'API still blocks the locked session');
reset role;
update mfa_private.recovery_requests set valid_until=now()-interval '1 second' where user_id=pg_temp.uid(1);
select ok(not mfa_private.recovery_receipt_matches((response->>'reference')::uuid,pg_temp.uid(1)),
  'Expired receipts never match') from result;

select is(pg_temp.recover(3,13,'aal1','send')->>'status','sent','Create attempt-limited proof');
select is(pg_temp.recover(3,13,'aal1','support','f')->>'status','invalid','Failed attempt ' || i)
  from generate_series(1,5) i;
select is(pg_temp.recover(3,13,'aal1','support')->>'status','invalid','Five failed attempts consume the code');
select is(pg_temp.recover(4,14,'aal1','send')->>'status','sent','Create expiring proof');
update mfa_private.recovery_requests set valid_until=now()-interval '1 second' where user_id=pg_temp.uid(4);
select is(pg_temp.recover(4,14,'aal1','support')->>'status','invalid','Expired code refused before cleanup');
select is(pg_temp.recover(5,15,'aal1','send')->>'status','sent','Create proof bound to the enrolled set');
insert into auth.mfa_factors(id,user_id,friendly_name,factor_type,status,created_at,updated_at)
values(pg_temp.uid(51),pg_temp.uid(5),'Next','totp','verified',now(),now());
select is(pg_temp.recover(5,15,'aal1','support')->>'status','invalid','An enrollment change invalidates the code');
select is(pg_temp.recover(6,16,'aal1','send')->>'status','sent','Create proof bound to the confirmed address');
update auth.users set email='new@example.test' where id=pg_temp.uid(6);
select is(public.process_mfa_recovery(pg_temp.uid(6),pg_temp.uid(16),'aal1','new@example.test',
  'support',repeat('a',64))->>'status','invalid','A changed recipient invalidates the prior code');

-- After the three reservations on account 1, two more fit in the hour.
update mfa_private.recovery_requests set sent_at=now()-interval '2 minutes' where user_id=pg_temp.uid(1);
select is(pg_temp.recover(1,11,'aal1','send','d')->>'status','sent','Fourth send');
update mfa_private.recovery_requests set sent_at=now()-interval '2 minutes' where user_id=pg_temp.uid(1);
select is(pg_temp.recover(1,11,'aal1','send','e')->>'status','sent','Fifth send');
update mfa_private.recovery_requests set sent_at=now()-interval '2 minutes' where user_id=pg_temp.uid(1);
select is(pg_temp.recover(1,11,'aal1','send','f')->>'status','limited','Sixth send hits the rolling limit');
select is(pg_temp.recover(1,11,'aal1','support','e')->>'status','support','Limited resend preserves active proof');
select * from finish();
rollback;
