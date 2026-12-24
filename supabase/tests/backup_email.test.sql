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
  'mfa_private.backup_login_key(uuid)','mfa_private.recovery_send_limited(uuid,bytea,text,timestamptz)']) f;
select ok(not has_any_column_privilege(r,t,'select,insert,update')
  and not has_table_privilege(r,t,'delete,truncate')
  and (select relrowsecurity from pg_class where oid=t::regclass),
  r || ' cannot read or write ' || t)
from unnest(array['anon','authenticated','service_role']) r cross join unnest(array[
  'mfa_private.backup_emails','mfa_private.backup_email_attempts']) t;

insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
select pg_temp.uid(i),pg_temp.primary_address(i),now(),'{"provider":"google"}'::jsonb
from generate_series(1,9) i;
update public.profiles set display_name='Backup tester',onboarding_completed_at=now()
  where id in (select pg_temp.uid(i) from generate_series(1,9) i);
insert into auth.identities(id,user_id,provider,provider_id,identity_data,created_at,updated_at)
select pg_temp.uid(600+i),pg_temp.uid(i),'google','backup-test-'||i,
  jsonb_build_object('sub','backup-test-'||i,'email',pg_temp.primary_address(i)),now(),now()
from generate_series(1,9) i;
insert into auth.identities(id,user_id,provider,provider_id,identity_data,created_at,updated_at)
values(pg_temp.uid(610),pg_temp.uid(1),'discord','backup-test-linked',
  '{"sub":"backup-test-linked","email":"linked@example.test"}',now(),now());
insert into account_private.sfu_memberships(profile_id,mailbox,via_login)
values(pg_temp.uid(2),account_private.sfu_mailbox_key('tester2@sfu.ca'),false),
      (pg_temp.uid(9),account_private.sfu_mailbox_key('ninth@sfu.ca'),false);
insert into safety_private.staff_roles(profile_id,role,enabled) values(pg_temp.uid(3),'admin',true);
insert into auth.mfa_factors(id,user_id,friendly_name,factor_type,status,created_at,updated_at)
select pg_temp.uid(500+i),pg_temp.uid(i),'Main','totp','verified',now(),now()
from generate_series(1,9) i;
insert into auth.sessions(id,user_id,created_at,aal)
select pg_temp.uid(base+i),pg_temp.uid(i),now()-interval '1 minute','aal1'
from generate_series(1,9) i cross join unnest(array[100,300]) base;
insert into auth.sessions(id,user_id,created_at,aal,factor_id)
select pg_temp.uid(base+i),pg_temp.uid(i),now()-interval '1 minute','aal2',pg_temp.uid(500+i)
from generate_series(1,9) i cross join unnest(array[200,400]) base;
insert into auth.mfa_amr_claims(id,session_id,authentication_method,created_at,updated_at)
select pg_temp.uid(1000+base+i),pg_temp.uid(base+i),'oauth',now(),now()
from generate_series(1,9) i cross join unnest(array[100,200,300,400]) base;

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
  where id=pg_temp.uid(610);
select is(pg_temp.act(1,201,'backup-status')->>'status','empty',
  'A newly linked login matching the backup invalidates its earlier enrollment');
select is(pg_temp.act(1,301,'send-backup-email','changed@example.test','d')->>'status','ignored',
  'The former backup is no longer a recovery destination');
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
select is(pg_temp.act(7,207,'send-backup-setup','sixth+another@example.test','b','none')->>'status','limited',
  'Setup attempts share a recipient cooldown across aliases and accounts');
select is(pg_temp.act(6,106,'send-backup-email','sixth@example.test','c')->>'status','sent',
  'An unverified setup request cannot consume an established inbox’s sign-in capacity');
select is(pg_temp.act(8,208,'verify-backup-setup','sixth+shared@example.test','a')->>'status','configured',
  'The second student proves control of the alias');
select pg_temp.age_sends(8);
select is(pg_temp.act(8,108,'send-backup-email','sixth+shared@example.test','b')->>'status','limited',
  'Verified sign-ins still share a recipient cooldown across accounts and aliases');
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
select ok(exists(select from mfa_private.backup_emails where user_id=pg_temp.uid(1))
  and exists(select from mfa_private.backup_email_attempts where user_id=pg_temp.uid(5)),
  'Deletion leaves other accounts and mail reservations alone');

-- Account 9 has an independent SFU fallback. Account 8 enrolls a custom
-- address pointing to the same inbox. Only verified sign-ins share this limit.
select is(pg_temp.act(8,208,'send-backup-setup','ninth+shared@sfu.ca','c',
  pg_temp.act(8,208,'backup-status')->>'revision')->>'status','sent','Start a custom SFU backup');
select is(pg_temp.act(8,208,'verify-backup-setup','ninth+shared@sfu.ca','c')->>'status','configured',
  'Verify the SFU alias on the other account');
select is(pg_temp.act(9,109,'send-backup-email','ninth@sfu.ca','a')->>'status','sent',
  'Send 1 of 5 via the SFU fallback despite the unrelated setup attempt');
select is(pg_temp.act(9,209,'send-backup-setup','external@example.test','b','none')->>'status','limited',
  'An SFU fallback send blocks setup on the same account for one minute');
select pg_temp.age_sends(8);
select is(pg_temp.act(8,108,'send-backup-email','ninth+shared@sfu.ca','a')->>'status','limited',
  'SFU fallback delivery counts against custom sign-ins to the same SFU inbox');
select pg_temp.age_sends(9);
select is(pg_temp.act(8,108,'send-backup-email','ninth+shared@sfu.ca','a')->>'status','sent',
  'The custom recipient cooldown ends');
select is(pg_temp.legacy_send(9,'ninth@sfu.ca'),'limited','The legacy SFU route respects a custom sign-in send');
select pg_temp.age_sends(8);

select is(pg_temp.act(9,209,'send-backup-setup','external@example.test','b','none')->>'status','sent',
  'Send 2 of 5 via backup setup');
select is(pg_temp.act(9,109,'send-backup-email','ninth@sfu.ca','c')->>'status','limited',
  'Pending setup blocks SFU fallback for the same account');
select is(pg_temp.legacy_send(9,'ninth@sfu.ca'),'limited','Pending setup also blocks legacy SFU sends');
select is(pg_temp.act(9,209,'verify-backup-setup','external@example.test','b')->>'status','configured',
  'The student confirms a custom backup');
select pg_temp.age_sends(9);
select is(pg_temp.act(9,109,'send-backup-email','external@example.test','c')->>'status','sent',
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
select is(pg_temp.act(9,109,'send-backup-email','ninth@sfu.ca','f')->>'status','limited',
  'The same hourly limit covers SFU fallback');
select is(pg_temp.act(9,209,'verify-backup-setup','next@example.test','e')->>'status','configured',
  'The send limit does not stop a valid setup verification');
select is(pg_temp.act(9,109,'send-backup-email','next@example.test','f')->>'status','limited',
  'A newly confirmed custom address cannot reset the hourly limit');
select is(pg_temp.act(9,209,'remove-backup-email',null,null,pg_temp.act(9,209,'backup-status')->>'revision')->>'status',
  'removed','Restore the SFU fallback for the rolling window boundary');
update mfa_private.sfu_recovery_attempts set requested_at=now()-interval '61 minutes'
  where session_id=pg_temp.uid(109);
select is(pg_temp.act(9,109,'send-backup-email','ninth@sfu.ca','f')->>'status','sent',
  'A single expired SFU send restores capacity after five mixed sends');
select * from finish();
rollback;
