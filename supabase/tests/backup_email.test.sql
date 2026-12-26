begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

-- These fixtures exercise the same service-only boundary as the mail worker.
-- Use synthetic proof digests and transaction-local times, never real mail.
create function pg_temp.uid(n integer) returns uuid language sql immutable as $$
  select ('cf06ee01-f082-4f73-bc09-' || lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.primary_address(n integer) returns text language sql immutable as $$
  select case n when 1 then 'clu.test.login@gmail.com' when 4 then 'tester4@sfu.ca'
    else 'login-' || n || '@example.test' end;
$$;
-- Sessions 1xx and 3xx await MFA. Sessions 2xx and 4xx already completed it.
create function pg_temp.act(n integer, sid integer, action_name text, address text default null,
  proof text default null, revision text default null) returns jsonb language sql as $$
  select public.process_backup_email(pg_temp.uid(n),pg_temp.uid(sid),
    case when sid/100 in (2,4) then 'aal2' else 'aal1' end,
    pg_temp.primary_address(n),address,action_name,repeat(proof,64),revision);
$$;
create function pg_temp.legacy_send(n integer, address text) returns text language sql as $$
  select public.process_sfu_recovery(pg_temp.uid(n),pg_temp.uid(300+n),'aal1',pg_temp.primary_address(n),
    address,'send',repeat('d',64))->>'status';
$$;
-- Clear only the minute cooldown. Keep both sets of sends in the rolling hour.
create function pg_temp.age_sends(n integer) returns void language sql as $$
  update mfa_private.sfu_recovery_attempts set requested_at=requested_at-interval '2 minutes' where user_id=pg_temp.uid(n);
  update mfa_private.backup_email_attempts set requested_at=requested_at-interval '2 minutes' where user_id=pg_temp.uid(n);
$$;
create function pg_temp.login(n integer, sid integer, age_seconds integer default 0)
returns void language plpgsql as $$
begin
  perform set_config('clu.mfa_checked_user','',true);
  perform set_config('request.jwt.claim.sub',pg_temp.uid(n)::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object(
    'role','authenticated','sub',pg_temp.uid(n),'session_id',pg_temp.uid(sid),
    'aal','aal1','iat',floor(extract(epoch from statement_timestamp()))::bigint-age_seconds)::text,true);
end $$;

select ok(not has_function_privilege(r,f,'execute'),r || ' cannot bypass the worker with ' || f)
from unnest(array['anon','authenticated']) r cross join unnest(array[
  'public.process_backup_email(uuid,uuid,text,text,text,text,text,text)',
  'mfa_private.process_backup_email(uuid,uuid,text,text,text,text,text,text)']) f;
select ok(not has_function_privilege(r,f,'execute'),r || ' cannot invoke ' || f)
from unnest(array['anon','authenticated','service_role']) r cross join unnest(array[
  'mfa_private.current_backup(uuid)','mfa_private.invalidate_backup_access(uuid)',
  'mfa_private.backup_login_key(uuid)','mfa_private.recovery_send_limited(uuid,bytea,text,timestamptz)',
  'mfa_private.recovery_recipient_limited(uuid,bytea,text,text,timestamptz)']) f;
select ok(not has_any_column_privilege(r,t,'select,insert,update')
  and not has_table_privilege(r,t,'delete,truncate')
  and (select relrowsecurity from pg_class where oid=t::regclass),
  r || ' cannot read or write ' || t)
from unnest(array['anon','authenticated','service_role']) r cross join unnest(array[
  'mfa_private.backup_emails','mfa_private.backup_email_attempts','mfa_private.backup_setup_sends']) t;
select columns_are('mfa_private','backup_setup_sends',array['id','requested_at']::name[],
  'The aggregate budget stores only a random row ID and timestamp');

insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
select pg_temp.uid(i),pg_temp.primary_address(i),now(),'{"provider":"google"}'::jsonb
from generate_series(1,17) i;
update public.profiles set display_name='Backup tester',onboarding_completed_at=now()
  where id in (select pg_temp.uid(i) from generate_series(1,17) i);
insert into auth.identities(id,user_id,provider,provider_id,identity_data,created_at,updated_at)
select pg_temp.uid(600+i),pg_temp.uid(i),'google','backup-test-'||i,
  jsonb_build_object('sub','backup-test-'||i,'email',pg_temp.primary_address(i)),now(),now()
from generate_series(1,17) i;
insert into auth.identities(id,user_id,provider,provider_id,identity_data,created_at,updated_at)
values(pg_temp.uid(690),pg_temp.uid(1),'discord','backup-test-linked',
  '{"sub":"backup-test-linked","email":"linked@example.test"}',now(),now());
insert into account_private.sfu_memberships(profile_id,mailbox,via_login)
values(pg_temp.uid(2),account_private.sfu_mailbox_key('tester2@sfu.ca'),false),
      (pg_temp.uid(9),account_private.sfu_mailbox_key('ninth@sfu.ca'),false),
      (pg_temp.uid(10),account_private.sfu_mailbox_key('tenth@sfu.ca'),false);
insert into safety_private.staff_roles(profile_id,role,enabled) values(pg_temp.uid(3),'admin',true);
insert into auth.mfa_factors(id,user_id,friendly_name,factor_type,status,created_at,updated_at)
select pg_temp.uid(500+i),pg_temp.uid(i),'Main','totp','verified',now(),now()
from generate_series(1,17) i;
insert into auth.sessions(id,user_id,created_at,aal)
select pg_temp.uid(base+i),pg_temp.uid(i),now()-interval '1 minute','aal1'
from generate_series(1,17) i cross join unnest(array[100,300]) base;
insert into auth.sessions(id,user_id,created_at,aal,factor_id)
select pg_temp.uid(base+i),pg_temp.uid(i),now()-interval '1 minute','aal2',pg_temp.uid(500+i)
from generate_series(1,17) i cross join unnest(array[200,400]) base;
insert into auth.mfa_amr_claims(id,session_id,authentication_method,created_at,updated_at)
select pg_temp.uid(1000+base+i),pg_temp.uid(base+i),'oauth',now(),now()
from generate_series(1,17) i cross join unnest(array[100,200,300,400]) base;

set local role service_role;
select is(pg_temp.act(1,201,'backup-status'),'{"status":"empty","revision":"none"}'::jsonb,
  'No backup is implicitly configured from the primary login');
select is(pg_temp.act(3,203,'backup-status')->>'status','ineligible','Staff stay on strong authentication');
select is(pg_temp.act(3,203,'send-backup-setup','third@example.test','a','none')->>'status','denied',
  'Staff cannot start backup setup');
select is(pg_temp.act(1,101,'send-backup-setup','first@example.test','a','none')->>'status','denied',
  'A locked login cannot choose its own recovery destination');
select is(pg_temp.act(1,202,'send-backup-setup','first@example.test','a','none')->>'status','denied',
  'A fully authenticated session must belong to the same user');
select is(public.process_backup_email(pg_temp.uid(1),pg_temp.uid(101),'aal2',pg_temp.primary_address(1),
  'first@example.test','send-backup-setup',repeat('a',64),'none')->>'status','denied',
  'The live session must match the claimed assurance');
select is(pg_temp.act(1,201,'send-backup-setup',address,'a','none')->>'status','same_email',
  'Reject a login address or alias before sending to '||address)
from unnest(array['clu.test.login@gmail.com','clutestlogin@gmail.com','clutestlogin@googlemail.com',
  'clutestlogin+tag@gmail.com',' Clu.Test.Login@Gmail.com ','linked@example.test','linked+tag@example.test']) address;
select is(pg_temp.act(4,204,'send-backup-setup','another-alias@sfu.ca','a','none')->>'status',
  'same_email','An SFU login cannot use another SFU alias');
select is(pg_temp.act(4,204,'send-backup-setup','independent@example.test','a','none')->>'status',
  'sent','An SFU login can choose an independent mailbox');

select is(pg_temp.act(1,201,'send-backup-setup','first@example.test','a','none'),
  '{"status":"sent"}'::jsonb,'Send a setup proof to an external mailbox without returning the proof');
select is(pg_temp.act(1,201,'backup-status')->>'status','empty','An unconfirmed address is inactive');
select is(pg_temp.act(1,401,'send-backup-setup','second@example.test','b','none')->>'status','limited',
  'Cooldown applies across trusted sessions and destinations');
select is(pg_temp.act(1,401,'verify-backup-setup','first@example.test','a')->>'status','invalid',
  'The proof is private to the issuing trusted session');
select is(pg_temp.act(1,201,'verify-backup-setup','second@example.test','a')->>'status','invalid',
  'The candidate address cannot change after sending');
select is(pg_temp.act(1,201,'verify-backup-setup','first@example.test','b')->>'status','invalid',
  'Incorrect proof fails');
select is(pg_temp.act(1,201,'verify-backup-setup','first@example.test','a')->>'status','configured',
  'Proof of control activates the backup without an SFU membership');
select is(pg_temp.act(1,201,'verify-backup-setup','first@example.test','a')->>'status','invalid',
  'The setup proof works once');
reset role;
create temporary table saved as select pg_temp.act(1,201,'backup-status') as result;
select is(result - 'revision','{"status":"configured"}'::jsonb,'Status includes no address') from saved;
select ok((result->>'revision')::uuid is not null,'The client receives an opaque revision') from saved;
select is((select count(*) from auth.identities where user_id=pg_temp.uid(1)),2::bigint,
  'Adding the mailbox creates no sign-in identity');
select is((select email::text from auth.users where id=pg_temp.uid(1)),pg_temp.primary_address(1),
  'The primary login is unchanged');
select is_empty('select from account_private.sfu_memberships where profile_id=pg_temp.uid(1)',
  'Recovery does not grant student verification');
select is_empty('select from mfa_private.backup_email_attempts where user_id=pg_temp.uid(1) and proof is not null',
  'Only a consumed reservation remains');

-- Rotate timestamps without sleeping. A replacement must prove ownership before
-- invalidating the old address, and cannot race a newer settings screen.
update mfa_private.backup_email_attempts set requested_at=now()-interval '2 minutes' where user_id=pg_temp.uid(1);
select is(pg_temp.act(1,201,'send-backup-setup','changed@example.test','b','none')->>'status','conflict',
  'A stale registration cannot replace the verified mailbox');
select is(pg_temp.act(1,201,'remove-backup-email',null,null,'none')->>'status','conflict',
  'A stale screen cannot remove the verified mailbox');
-- Compare identical guesses for a configured account, an SFU-only account
-- and one without either destination. Keep the later quota fixtures intact.
savepoint compare_guesses;
select is(pg_temp.act(n,100+n,'send-backup-email','unknown@example.test','c'),
  '{"status":"ignored"}'::jsonb,'First wrong address is silent for student '||n)
  from unnest(array[1,2,5]) n;
select is(pg_temp.act(n,100+n,'send-backup-email','unknown@example.test','c'),
  '{"status":"limited"}'::jsonb,'Same retry cooldown for student '||n)
  from unnest(array[1,2,5]) n;
select is_empty('select from mfa_private.backup_email_attempts where purpose=''signin''
  and (recipient is not null or binding is not null or proof is not null)',
  'Wrong guesses reserve no recipient and cannot grant access');
rollback to compare_guesses;
select is(pg_temp.act(1,101,'send-backup-email','unknown@example.test','c')->>'status','ignored',
  'An arbitrary address is never mailed from a locked session');
select is(pg_temp.act(1,101,'send-backup-email','first@example.test','c')->>'status','limited',
  'Mailbox guesses count towards the cooldown');
update mfa_private.backup_email_attempts set requested_at=now()-interval '3 minutes' where user_id=pg_temp.uid(1);
select is(pg_temp.act(1,201,'send-backup-setup','changed@example.test','b',result->>'revision')->>'status',
  'sent','Begin replacement from the current settings') from saved;
select is(pg_temp.act(1,201,'backup-status'),result,'A pending replacement preserves the previous revision') from saved;
update mfa_private.backup_email_attempts set requested_at=now()-interval '2 minutes' where user_id=pg_temp.uid(1);
set local role service_role;
select is(pg_temp.act(1,101,'send-backup-email','first@example.test','c')->>'status','sent',
  'The original verified address works until replacement finishes');
select is(pg_temp.act(1,301,'verify-backup-email','first@example.test','c')->>'status','invalid',
  'Another locked session cannot use the code');
select is(pg_temp.act(1,101,'verify-backup-email','first@example.test','b')->>'status','invalid',
  'A setup proof is not a sign-in code');
select is(pg_temp.act(1,101,'verify-backup-email','first@example.test','c')->>'status','granted',
  'The requesting login receives temporary access');
select is(pg_temp.act(1,101,'verify-backup-email','first@example.test','c')->>'status','denied',
  'The code cannot be reused to renew access');
reset role;
select is((select aal::text from auth.sessions where id=pg_temp.uid(101)),'aal1','No Auth session upgrade');
select is((select count(*) from auth.mfa_factors where user_id=pg_temp.uid(1) and status='verified'),
  1::bigint,'The original authenticator is preserved');
update mfa_private.sfu_recovery_sessions set verified_at=now()-interval '5 seconds' where session_id=pg_temp.uid(101);
set local role authenticated;
select pg_temp.login(1,101,45);
select is(mfa_private.session_allowed(),false,'A token issued before redemption is still locked');
select pg_temp.login(1,301);
select is(mfa_private.session_allowed(),false,'The other login remains locked');
select pg_temp.login(1,101);
select lives_ok('select mfa_private.check_api_request()','Only the verified session may continue with a fresh token');
select ok(public.my_sfu_recovery_remaining() between 28700 and 28800,'Temporary access lasts at most eight hours');
select is(public.is_mfa_enforcement_ready(),false,'Temporary access cannot manage MFA');
select throws_ok('select public.get_my_account_deletion_preflight()','42501',null,'Deletion stays protected');
reset role;
select is(pg_temp.act(1,101,'remove-backup-email',null,null,result->>'revision')->>'status','denied',
  'Temporary access cannot remove the backup') from saved;
update mfa_private.sfu_recovery_sessions set verified_at=now()-interval '8 hours 1 minute'
  where session_id=pg_temp.uid(101);
select is(mfa_private.session_allowed(),false,'Expired access is denied without a client refresh');
update mfa_private.sfu_recovery_sessions set verified_at=now()-interval '1 minute' where session_id=pg_temp.uid(101);
select is(mfa_private.session_allowed(),true,'The fixture has a valid grant before replacement');
select is(pg_temp.act(1,201,'verify-backup-setup','changed@example.test','b')->>'status','configured',
  'The trusted device can complete the replacement');
select is(mfa_private.session_allowed(),false,'Replacing an address revokes its earlier temporary login');
select isnt(pg_temp.act(1,201,'backup-status')->>'revision',result->>'revision','Replacement rotates the revision') from saved;
select is(pg_temp.act(1,201,'remove-backup-email',null,null,result->>'revision')->>'status','conflict',
  'An earlier settings page cannot remove the replacement') from saved;
update auth.identities set identity_data=jsonb_set(identity_data,'{email}','"changed@example.test"')
  where id=pg_temp.uid(690);
create temporary table inactive as select pg_temp.act(1,201,'backup-status') as result;
select is(result - 'revision','{"status":"inactive"}'::jsonb,
  'An identity change leaves a removable record without exposing its address') from inactive;
select is(pg_temp.act(1,301,'backup-status')->>'status','denied','A locked session cannot inspect inactive settings');
update mfa_private.backup_email_attempts set requested_at=now()-interval '61 minutes' where user_id=pg_temp.uid(1);
select is(pg_temp.act(1,301,'send-backup-email','changed@example.test','d')->>'status','ignored',
  'The former backup is no longer a recovery destination');
select is(pg_temp.act(1,301,'remove-backup-email',null,null,result->>'revision')->>'status','denied',
  'A locked session cannot remove the inactive backup') from inactive;
select is(pg_temp.act(1,201,'remove-backup-email',null,null,result->>'revision')->>'status','conflict',
  'Removal still checks the exact revision after an identity change') from saved;
select is(pg_temp.act(1,201,'remove-backup-email',null,null,result->>'revision')->>'status','removed',
  'The verified owner can remove the inactive backup without enrolling a replacement') from inactive;
select is_empty('select from mfa_private.backup_emails where user_id=pg_temp.uid(1)',
  'No saved fingerprints or factors remain for the former enrollment');
select is(pg_temp.act(1,201,'backup-status'),'{"status":"empty","revision":"none"}'::jsonb,
  'The settings screen can now offer a fresh enrollment');
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
select set_config('clu.mfa_checked_user','',true);

-- The original SFU route must not act as a second, hidden backup after opt-in.
select is(pg_temp.act(2,102,'send-backup-email','tester2@sfu.ca','d')->>'status','sent',
  'An existing independent SFU address works by default');
select is(pg_temp.act(2,102,'verify-backup-email','tester2@sfu.ca','d')->>'status','granted',
  'The default SFU path grants a temporary session');
update mfa_private.sfu_recovery_attempts set requested_at=now()-interval '2 minutes' where user_id=pg_temp.uid(2);
update mfa_private.sfu_recovery_sessions set verified_at=now()-interval '1 minute' where session_id=pg_temp.uid(102);
select pg_temp.login(2,102);
select is(mfa_private.session_allowed(),true,'The original SFU grant is active before setup');
select is(pg_temp.act(2,202,'send-backup-setup','other@example.test','e','none')->>'status','sent',
  'A student with SFU verification may nominate another provider');
select is(pg_temp.act(2,202,'verify-backup-setup','other@example.test','e')->>'status','configured',
  'The new address takes precedence');
select is(mfa_private.session_allowed(),false,'Configuring a new destination ends the prior SFU grant');
select pg_temp.age_sends(2);
select isnt(pg_temp.legacy_send(2,'tester2@sfu.ca'),'sent','An older client cannot use the superseded SFU method');
-- A new linked identity invalidates the custom backup. Keep the student's
-- choice until they explicitly remove it from a verified session.
insert into auth.identities(id,user_id,provider,provider_id,identity_data,created_at,updated_at)
values(pg_temp.uid(691),pg_temp.uid(2),'discord','backup-test-second',
  '{"sub":"backup-test-second","email":"second-login@example.test"}',now(),now());
select is(pg_temp.act(2,202,'backup-status')->>'status','inactive',
  'A changed login leaves an inactive custom backup on this SFU account');
select is_empty('select from mfa_private.sfu_recovery_state(pg_temp.uid(2),pg_temp.uid(302))',
  'No temporary recovery destination is active while the saved choice is inactive');
select pg_temp.age_sends(2);
select isnt(pg_temp.legacy_send(2,'tester2@sfu.ca'),'sent',
  'An inactive custom backup keeps the previous SFU method off in older clients');
select pg_temp.age_sends(2);
select is(pg_temp.act(2,302,'send-backup-email','tester2@sfu.ca','f')->>'status','ignored',
  'An inactive custom backup keeps the previous SFU method off in current clients');
select is_empty('select from mfa_private.sfu_recovery_attempts where user_id=pg_temp.uid(2) and proof is not null',
  'No SFU code was authorized before removal');
select pg_temp.age_sends(2);
select is(pg_temp.act(2,202,'remove-backup-email',null,null,pg_temp.act(2,202,'backup-status')->>'revision')->>'status',
  'removed','The current revision authorizes removal');
select is(mfa_private.session_allowed(),false,'Removing a custom backup cannot resurrect an old SFU session');
select is(pg_temp.act(2,202,'backup-status')->>'status','empty','The custom backup is gone');
select pg_temp.age_sends(2);
select is(pg_temp.act(2,302,'send-backup-email','tester2@sfu.ca','f')->>'status','sent',
  'The verified SFU fallback is available to a new login after removal');
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);

select is(pg_temp.act(5,205,'send-backup-setup','fifth@example.test','a','none')->>'status','sent',
  'Reserve a setup proof for expiry testing');
update mfa_private.backup_email_attempts set requested_at=now()-interval '11 minutes' where user_id=pg_temp.uid(5);
select is(pg_temp.act(5,205,'verify-backup-setup','fifth@example.test','a')->>'status','invalid',
  'Expired proofs cannot establish a backup');
select is(pg_temp.act(5,205,'send-backup-setup','fifth@example.test','b','none')->>'status','sent',
  'A new setup code can be requested');
select is(pg_temp.act(5,205,'verify-backup-setup','fifth@example.test','c')->>'status','invalid',
  'Failed setup attempt '||i) from generate_series(1,5) i;
select is(pg_temp.act(5,205,'verify-backup-setup','fifth@example.test','b')->>'status','invalid',
  'Five failures consume the setup challenge');

select is(pg_temp.act(6,206,'send-backup-setup','sixth@example.test','a','none')->>'status','sent',
  'Reserve a backup to check factor removal');
select is(pg_temp.act(6,206,'verify-backup-setup','sixth@example.test','a')->>'status','configured',
  'Backup activated before factor removal');
-- Account 7 should get the same setup result after account 6's wrong and right
-- guesses. Account 8 controls a verified alias of the same recipient.
select pg_temp.age_sends(6);
select is(pg_temp.act(6,106,'send-backup-email','sixth+another@example.test','b')->>'status','ignored',
  'An alias is not the exact verified sign-in address');
select is(pg_temp.act(7,207,'send-backup-setup','sixth+another@example.test','b','none'),
  '{"status":"sent"}'::jsonb,'An independent setup request succeeds after a mismatched guess');
select pg_temp.age_sends(6);
select pg_temp.age_sends(7);
select is(pg_temp.act(8,208,'send-backup-setup','sixth+shared@example.test','a','none')->>'status','sent',
  'Another account can start enrollment at the same inbox after the setup cooldown');
select is(pg_temp.act(6,106,'send-backup-email','sixth@example.test','c')->>'status','sent',
  'An unverified setup request cannot consume an established inbox’s sign-in capacity');
select is(pg_temp.act(8,208,'verify-backup-setup','sixth+shared@example.test','a')->>'status','configured',
  'The second student proves control of the alias');
select pg_temp.age_sends(8);
select is(pg_temp.act(8,108,'send-backup-email','sixth+shared@example.test','b'),
  '{"status":"ignored"}'::jsonb,'Recipient cooldown looks like a mismatch across accounts and aliases');
select is(pg_temp.act(8,108,'send-backup-email','wrong@example.test','b')->>'status','limited',
  'A suppressed sign-in still consumes the account cooldown');
select is(pg_temp.act(7,207,'send-backup-setup','sixth+another@example.test','b','none'),
  '{"status":"sent"}'::jsonb,'An independent setup request succeeds after a matching guess too');
update auth.mfa_factors set status='unverified' where user_id=pg_temp.uid(6);
select is(pg_temp.act(6,106,'verify-backup-email','sixth@example.test','c')->>'status','denied',
  'The code cannot be used after removal of the last authenticator');
-- Ordinary Clu account deletion preserves an Auth tombstone.
select ok(exists(select from mfa_private.backup_emails where user_id=pg_temp.uid(6))
  and exists(select from mfa_private.backup_email_attempts where user_id=pg_temp.uid(6)),
  'The departing student has a backup and recovery attempts before deletion');
insert into account_private.deletions(id,profile_id,receipt_hash)
  values(pg_temp.uid(902),pg_temp.uid(6),decode(repeat('01',32),'hex'));
select ok(exists(select from auth.users where id=pg_temp.uid(6))
  and not exists(select from mfa_private.backup_emails where user_id=pg_temp.uid(6))
  and not exists(select from mfa_private.backup_email_attempts where user_id=pg_temp.uid(6)),
  'Account deletion clears backup data even when the Auth row remains');
select ok(exists(select from mfa_private.backup_emails where user_id=pg_temp.uid(8))
  and exists(select from mfa_private.backup_email_attempts where user_id=pg_temp.uid(5)),
  'Deletion leaves other accounts and mail reservations alone');

-- Account 9 has an independent SFU fallback. Account 8 enrolls a custom
-- address pointing to the same inbox. Only verified sign-ins share this limit.
select pg_temp.age_sends(8);
select is(pg_temp.act(8,208,'send-backup-setup','ninth+shared@sfu.ca','c',
  pg_temp.act(8,208,'backup-status')->>'revision')->>'status','sent','Start a custom SFU backup');
select is(pg_temp.act(8,208,'verify-backup-setup','ninth+shared@sfu.ca','c')->>'status','configured',
  'Verify the SFU alias on the other account');
select is(pg_temp.act(9,109,'send-backup-email','ninth@sfu.ca','a')->>'status','sent',
  'Send 1 of 5 via the SFU fallback despite the unrelated setup attempt');
select is(pg_temp.act(9,209,'send-backup-setup','external@example.test','b','none')->>'status','limited',
  'An SFU fallback send blocks setup on the same account for one minute');
select pg_temp.age_sends(8);
select is(pg_temp.act(8,108,'send-backup-email','ninth+shared@sfu.ca','a')->>'status','ignored',
  'SFU fallback silently suppresses custom sign-ins to the same SFU inbox');
select pg_temp.age_sends(8);
select pg_temp.age_sends(9);
select is(pg_temp.act(8,108,'send-backup-email','ninth+shared@sfu.ca','a')->>'status','sent',
  'The custom recipient cooldown ends');
select is(pg_temp.legacy_send(9,'ninth@sfu.ca'),'ignored','The legacy SFU route also hides recipient cooldowns');
select is(pg_temp.act(9,109,'send-backup-email','ninth@sfu.ca','a')->>'status','limited',
  'The suppressed legacy request consumes the account cooldown on both routes');
select is(pg_temp.act(9,109,'verify-backup-email','ninth@sfu.ca','a')->>'status','granted',
  'A suppressed send preserves the previous SFU proof');
-- Move just that extra suppressed attempt out of the five-send window.
update mfa_private.sfu_recovery_attempts set requested_at=now()-interval '61 minutes'
  where session_id=pg_temp.uid(309) and mailbox is null;
select pg_temp.age_sends(8);

select is(pg_temp.act(9,209,'send-backup-setup','external@example.test','b','none')->>'status','sent',
  'Send 2 of 5 via backup setup');
select is(pg_temp.act(9,309,'send-backup-email','ninth@sfu.ca','c')->>'status','limited',
  'Pending setup blocks SFU fallback for the same account');
select is(pg_temp.legacy_send(9,'ninth@sfu.ca'),'limited','Pending setup also blocks legacy SFU sends');
select is(pg_temp.act(9,209,'verify-backup-setup','external@example.test','b')->>'status','configured',
  'The student confirms a custom backup');
select pg_temp.age_sends(9);
select is(pg_temp.act(9,309,'send-backup-email','external@example.test','c')->>'status','sent',
  'Send 3 of 5 via custom sign-in');
select is(pg_temp.act(9,209,'remove-backup-email',null,null,pg_temp.act(9,209,'backup-status')->>'revision')->>'status',
  'removed','Remove the custom destination without clearing the account budget');
select is(pg_temp.legacy_send(9,'ninth@sfu.ca'),'limited','Switching back to SFU does not clear the cooldown');
select pg_temp.age_sends(9);
select is(pg_temp.legacy_send(9,'ninth@sfu.ca'),'sent','Send 4 of 5 via the legacy SFU route');
select is(pg_temp.act(9,209,'send-backup-setup','next@example.test','e','none')->>'status','limited',
  'The legacy SFU route also starts the setup cooldown');
select pg_temp.age_sends(9);
select is(pg_temp.act(9,209,'send-backup-setup','next@example.test','e','none')->>'status','sent',
  'Send 5 of 5 to a new setup address');
select pg_temp.age_sends(9);
select is(pg_temp.act(9,209,'send-backup-setup','another@example.test','f','none')->>'status','limited',
  'Five combined sends prevent setup even at an unused destination');
select is(pg_temp.legacy_send(9,'ninth@sfu.ca'),'limited','The same hourly limit covers the legacy route');
select is(pg_temp.act(9,309,'send-backup-email','ninth@sfu.ca','f')->>'status','limited',
  'The same hourly limit covers SFU fallback');
select is(pg_temp.act(9,209,'verify-backup-setup','next@example.test','e')->>'status','configured',
  'The send limit does not stop a valid setup verification');
select is(pg_temp.act(9,309,'send-backup-email','next@example.test','f')->>'status','limited',
  'A newly confirmed custom address cannot reset the hourly limit');
select is(pg_temp.act(9,209,'remove-backup-email',null,null,pg_temp.act(9,209,'backup-status')->>'revision')->>'status',
  'removed','Restore the SFU fallback for the rolling window boundary');
update mfa_private.sfu_recovery_attempts set requested_at=now()-interval '61 minutes'
  where session_id=pg_temp.uid(109);
select is(pg_temp.act(9,309,'send-backup-email','ninth@sfu.ca','f')->>'status','sent',
  'A single expired SFU send restores capacity after five mixed sends');

-- Simulate an enrollment and a still-valid sign-in proof from 070500, before
-- custom SFU addresses shared the canonical SFU recipient key.
select is(pg_temp.act(11,211,'send-backup-setup','tenth+old@sfu.ca','a','none')->>'status','sent',
  'Prepare an independent student with a custom SFU alias');
select is(pg_temp.act(11,211,'verify-backup-setup','tenth+old@sfu.ca','a')->>'status','configured',
  'The custom SFU mailbox is verified');
select pg_temp.age_sends(11);
select is(pg_temp.act(11,111,'send-backup-email','tenth+old@sfu.ca','b')->>'status','sent',
  'Reserve a custom sign-in proof before simulating cutover');
update mfa_private.backup_emails set recipient=points_private.email_fingerprint('clu-backup-quota:tenth@sfu.ca')
  where user_id=pg_temp.uid(11);
update mfa_private.backup_email_attempts set recipient=points_private.email_fingerprint('clu-backup-quota:tenth@sfu.ca')
  where user_id=pg_temp.uid(11);
select is(pg_temp.legacy_send(10,'tenth@sfu.ca'),'ignored',
  'A pending pre-upgrade custom send suppresses delivery via the SFU route');
select pg_temp.age_sends(10);
select pg_temp.age_sends(11);
select is(pg_temp.legacy_send(10,'tenth@sfu.ca'),'sent','SFU delivery resumes after the cooldown');
select is(pg_temp.act(11,311,'send-backup-email','tenth+old@sfu.ca','c'),
  '{"status":"ignored"}'::jsonb,'SFU delivery silently suppresses a custom send on an older enrollment');
select is(pg_temp.act(11,111,'verify-backup-email','tenth+old@sfu.ca','b')->>'status','granted',
  'A suppressed custom request does not replace the pending proof');
select pg_temp.age_sends(10);
select pg_temp.age_sends(11);
select is(pg_temp.act(11,311,'send-backup-email','tenth+old@sfu.ca','c')->>'status','sent',
  'An older enrollment can still sign in after the cooldown');
select is((select recipient from mfa_private.backup_email_attempts where session_id=pg_temp.uid(311)
    and proof is not null),account_private.sfu_mailbox_key('tenth@sfu.ca'),
  'New sign-in deliveries from old enrollments reserve the canonical key');
select is(pg_temp.legacy_send(10,'tenth@sfu.ca'),'ignored','The new reservation suppresses an SFU fallback send');
select pg_temp.age_sends(10);
select pg_temp.age_sends(11);
select is(pg_temp.legacy_send(10,'tenth@sfu.ca'),'sent','A suppressed attempt did not take a recipient slot');
select pg_temp.age_sends(10);
select is(pg_temp.act(11,311,'send-backup-email','tenth+old@sfu.ca','e')->>'status','sent',
  'The fifth delivery across both key formats succeeds');
select pg_temp.age_sends(11);
select is(pg_temp.legacy_send(10,'tenth@sfu.ca'),'ignored',
  'The legacy recipient still counts toward the five-delivery cap after the cooldown');

-- SFU subdomains share delivery capacity, never verification authority.
select is(pg_temp.act(17,217,'send-backup-setup','tenth+dept@dept.sfu.ca','a','none')->>'status','sent',
  'An independent setup is still possible after sign-in saturation');
select is(pg_temp.act(17,217,'verify-backup-setup','tenth+dept@dept.sfu.ca','a')->>'status','configured',
  'The exact subdomain address can be confirmed');
select pg_temp.age_sends(17);
select is(pg_temp.act(17,117,'send-backup-email','tenth+dept@dept.sfu.ca','c')->>'status','ignored',
  'The subdomain also counts earlier SFU sign-in sends under both keys');
select is((select count(*) from mfa_private.backup_email_attempts
  where user_id=pg_temp.uid(17) and purpose='signin' and recipient is not null),0::bigint,
  'A throttled request reserves no delivery to the subdomain');

-- One account cannot exhaust another student's setup budget in two tries.
select is(pg_temp.act(12,212,'send-backup-setup','One.Box+1@gmail.com','a','none')->>'status','sent',
  'First setup for a destination');
select pg_temp.age_sends(12);
select is(pg_temp.act(12,412,'send-backup-setup','onebox@googlemail.com','b','none')->>'status','sent',
  'A second setup to an alias is allowed from another trusted session');
select pg_temp.age_sends(12);
select is(pg_temp.act(12,212,'send-backup-setup','onebox+3@gmail.com','c','none')->>'status','limited',
  'Two setup sends exhaust the account and normalized destination pair for one hour');
select is(pg_temp.act(12,212,'send-backup-setup','unrelated@example.test','c','none')->>'status','sent',
  'The pair limit does not block a different destination');
select is(pg_temp.act(i,200+i,'send-backup-setup','onebox+'||i||'@gmail.com','a','none')->>'status','sent',
  'Another student can reserve setup send '||(i-10)||' without waiting for earlier students')
  from generate_series(13,15) i;
select is(pg_temp.act(16,216,'send-backup-setup','one.box@gmail.com','a','none')->>'status','limited',
  'The sixth request to the same recipient is blocked across students and aliases');
update mfa_private.backup_email_attempts set requested_at=now()-interval '61 minutes'
  where session_id=pg_temp.uid(412);
select is(pg_temp.act(16,216,'send-backup-setup','one.box@gmail.com','a','none')->>'status','sent',
  'An expired setup reservation restores one recipient slot');

-- Fill the remaining hourly slots with anonymous timestamps only.
insert into mfa_private.backup_setup_sends(requested_at)
  select now()-interval '5 minutes' from generate_series(1,
    29-(select count(*)::int from mfa_private.backup_setup_sends));
select pg_temp.age_sends(13);
select pg_temp.age_sends(14);
select is(pg_temp.act(13,213,'send-backup-setup','thirtieth@example.test','a','none')->>'status','sent',
  'The thirtieth setup in a rolling hour is allowed');
select is(pg_temp.act(14,214,'send-backup-setup','next@example.test','b','none')->>'status','limited',
  'The aggregate hourly limit blocks a different student and destination');
select is(pg_temp.act(13,213,'verify-backup-setup','thirtieth@example.test','a')->>'status','configured',
  'A full setup budget does not block verification');
select pg_temp.age_sends(13);
select is(pg_temp.act(13,113,'send-backup-email','thirtieth@example.test','c')->>'status','sent',
  'A full setup budget does not block sign-in to a verified address');
select is((select count(*) from mfa_private.backup_setup_sends),30::bigint,
  'Neither limited sends, verifications nor sign-in requests take aggregate slots');
update mfa_private.backup_setup_sends set requested_at=now()-interval '61 minutes'
  where id=(select id from mfa_private.backup_setup_sends order by requested_at limit 1);
select is(pg_temp.act(14,214,'send-backup-setup','next@example.test','b','none')->>'status','sent',
  'One expired hourly slot permits another setup');
update mfa_private.backup_setup_sends set requested_at=now()-interval '2 hours';
insert into mfa_private.backup_setup_sends(requested_at)
  select now()-interval '3 hours' from generate_series(1,28);
select pg_temp.age_sends(15);
select pg_temp.age_sends(16);
select is(pg_temp.act(15,215,'send-backup-setup','sixtieth@example.test','a','none')->>'status','sent',
  'The sixtieth setup in a rolling day is allowed');
select is(pg_temp.act(16,216,'send-backup-setup','last@example.test','a','none')->>'status','limited',
  'Setup is blocked after sixty reservations even with hourly capacity');
update mfa_private.backup_setup_sends set requested_at=now()-interval '24 hours 1 minute'
  where id=(select id from mfa_private.backup_setup_sends order by requested_at limit 1);
select is(pg_temp.act(16,216,'send-backup-setup','last@example.test','a','none')->>'status','sent',
  'An expired daily slot permits another setup');
select is((select count(*) from mfa_private.backup_setup_sends),60::bigint,
  'Expired slots are pruned from the private ledger');
select * from finish();
rollback;
