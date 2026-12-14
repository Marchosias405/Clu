begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

create function pg_temp.uid(n integer) returns uuid language sql immutable as $$
  select ('6cfd9531-48cc-4d8c-a29b-'||lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.login(n integer) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',pg_temp.uid(n)::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.uid(n),'role','authenticated','session_id',pg_temp.uid(n+100))::text,true);
end $$;
create function pg_temp.balance(n integer) returns bigint language sql as $$
  select balance from public.points_wallets where profile_id=pg_temp.uid(n);
$$;
create function pg_temp.send_code(n integer,email text) returns text language sql as $$
  select public.issue_sfu_verification(pg_temp.uid(n),pg_temp.uid(n+100),email);
$$;

insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at) values
  (pg_temp.uid(1),'verification-inviter@sfu.ca','{"provider":"email"}',now()),
  (pg_temp.uid(2),'verification-personal@example.test','{"provider":"email"}',now()),
  (pg_temp.uid(3),'verification-provider@sfu.ca','{"provider":"discord"}',now()),
  (pg_temp.uid(4),'verification-foreign@example.test','{"provider":"facebook"}',now()),
  (pg_temp.uid(5),'verification-pending@sfu.ca','{"provider":"email"}',null),
  (pg_temp.uid(6),'verification-limit@example.test','{"provider":"email"}',now());
insert into auth.sessions(id,user_id,created_at,updated_at)
  select pg_temp.uid(n+100),pg_temp.uid(n),now(),now() from generate_series(1,6) n;
select is(pg_temp.balance(1),100::bigint,'Confirmed SFU password signup receives 100');
select is(pg_temp.balance(2),0::bigint,'Personal email signup succeeds with zero points');
update auth.users set raw_user_meta_data='{"email_verified":true,"sfu_verified":true,"provider":"email"}' where id=pg_temp.uid(3);
select is(pg_temp.balance(3),0::bigint,'Social provider email and editable metadata do not establish SFU membership');
select is(pg_temp.balance(5),0::bigint,'An unconfirmed SFU email receives no points');
select ok(not account_private.is_sfu_verified(pg_temp.uid(3)) and not account_private.is_sfu_verified(pg_temp.uid(5)), 'Campus access requires mailbox proof');
select ok(not has_function_privilege('authenticated','public.issue_sfu_verification(uuid,uuid,text)','execute')
  and not has_table_privilege('authenticated','account_private.sfu_challenges','select,update')
  and not has_function_privilege('anon','public.confirm_my_sfu_email(text)','execute'), 'Only the delivery worker can obtain a code');
select throws_ok($$select pg_temp.send_code(5,'verification-pending@sfu.ca')$$,'42501',null,'Issuance requires a verified and live login');
select throws_ok($$select public.issue_sfu_verification(pg_temp.uid(4),pg_temp.uid(102),'verification-other@sfu.ca')$$,'42501',null,'A session cannot be borrowed from another user');
select throws_ok(format('select pg_temp.send_code(2,%L)',address),'22023',null,'Reject ineligible address: '||coalesce(address,'NULL'))
from (values ('a@notsfu.ca'),('a@cs.sfu.ca'),('a@sfu.ca.example.test'),('a@@sfu.ca'),('a b@sfu.ca'),(null)) c(address);
set local role authenticated;
select pg_temp.login(1);
select set_config('test.invite_code',public.get_my_referral_code(),true);
select pg_temp.login(3);
select lives_ok($$select public.attach_my_oauth_referral(current_setting('test.invite_code'))$$,'Discord onboarding captures a verified inviter');
select lives_ok($$select public.attach_my_oauth_referral(current_setting('test.invite_code'))$$,'The same invitation can be retried');
select throws_ok($$select public.get_my_referral_code()$$,'42501',null,'An unverified student cannot invite others');
reset role;
select is(pg_temp.balance(1),100::bigint,'Adding a referral during onboarding does not yet pay');
set local role service_role;
select set_config('test.competing_code',pg_temp.send_code(2,'verification-secondary@sfu.ca'),true);
select set_config('test.valid_code',pg_temp.send_code(3,' Verification-Secondary@SFU.CA '),true);
select ok(current_setting('test.valid_code') ~ '^[0-9A-F]{10}$','A ten-character code is issued to the delivery worker');
select throws_ok($$select pg_temp.send_code(3,'verification-alt@sfu.ca')$$,'P0001',null,'A new request cannot bypass the per-user cooldown by switching addresses');
reset role;
set local role authenticated;
select pg_temp.login(4);
select is(public.confirm_my_sfu_email(current_setting('test.valid_code')),false,'A code from another user cannot link the mailbox');
select pg_temp.login(3);
select is(public.confirm_my_sfu_email('invalid'),false,'An incorrect code is rejected');
select is(public.confirm_my_sfu_email(lower(current_setting('test.valid_code'))),true,'A matched challenge verifies only the signed-in student');
select is(public.is_my_sfu_verified(),true,'The caller can read their own verified status');
select is(public.confirm_my_sfu_email(current_setting('test.valid_code')),false,'A successful code is single use');
reset role;
select is(pg_temp.balance(3),100::bigint,'Verifying a secondary SFU mailbox credits the newcomer once');
select is(pg_temp.balance(1),150::bigint,'The verified inviter is credited once');
select set_config('test.claimed_code',pg_temp.send_code(4,'verification-secondary+student@sfu.ca'),true);
select ok(current_setting('test.claimed_code') ~ '^[0-9A-F]{10}$','A claimed mailbox with a plus tag receives a normal challenge');
select throws_ok($$select pg_temp.send_code(4,'verification-alt@sfu.ca')$$,'P0001',null,'A claimed mailbox request counts against the caller cooldown');
select is((select count(*) from account_private.sfu_code_requests where mailbox=account_private.sfu_mailbox_key('verification-secondary@sfu.ca')),3::bigint,
  'The plus tag request counts toward the same mailbox limit');
set local role authenticated;
select pg_temp.login(4);
select is(public.confirm_my_sfu_email('invalid'),false,'An incorrect code does not disclose a prior claim');
select throws_ok($$select public.confirm_my_sfu_email(current_setting('test.claimed_code'))$$,
  'PT409','This SFU email is already in use by another Clu account.','Only a valid code reveals the prior claim');
select is(public.is_my_sfu_verified(),false,'The second account remains unverified');
reset role;
select is(pg_temp.balance(4),0::bigint,'The second account receives no welcome points');
select ok(account_private.is_sfu_verified(pg_temp.uid(3)),'Proving the mailbox cannot take over the existing claim');
select is(pg_temp.send_code(3,'verification-secondary@sfu.ca'),'already_verified','An already verified caller receives their current status');
select pg_temp.login(2);
select throws_ok($$select public.confirm_my_sfu_email(current_setting('test.competing_code'))$$,
  'PT409','This SFU email is already in use by another Clu account.','The second valid code cannot claim an address taken since it was sent');
select is(pg_temp.balance(2),0::bigint,'A competing account receives no welcome points');
update account_private.sfu_code_requests set sent_at=now()-interval '2 hours' where actor=pg_temp.uid(2);
update auth.users set email='verification-provider-change@example.test' where id=pg_temp.uid(3);
select ok(account_private.is_sfu_verified(pg_temp.uid(3)), 'Secondary proof remains valid after the login email changes');
update auth.users set email='verification-inviter-change@example.test' where id=pg_temp.uid(1);
select ok(not account_private.is_sfu_verified(pg_temp.uid(1)), 'Losing verified SFU login email revokes primary-email membership');
select is(pg_temp.balance(1),150::bigint,'Changing the login email preserves the existing balance');

select set_config('test.expiring',pg_temp.send_code(2,'verification-expiring@sfu.ca'),true);
update account_private.sfu_challenges set expires_at=now()-interval '1 second' where profile_id=pg_temp.uid(2);
set local role authenticated;
select pg_temp.login(2);
select is(public.confirm_my_sfu_email(current_setting('test.expiring')),false,'An expired code is rejected');
reset role;
select set_config('test.attempts',pg_temp.send_code(6,'verification-attempts@sfu.ca'),true);
set local role authenticated;
select pg_temp.login(6);
select ok(not public.confirm_my_sfu_email('wrong-'||n),'A failed guess consumes attempt '||n) from generate_series(1,5) n;
select is(public.confirm_my_sfu_email(current_setting('test.attempts')),false,'A code is locked after five incorrect entries');
reset role;
update account_private.sfu_code_requests set sent_at=now()-interval '15 minutes' where actor=pg_temp.uid(2);
insert into account_private.sfu_code_requests(actor,mailbox,sent_at)
  select pg_temp.uid(2),points_private.email_fingerprint('separate@sfu.ca'),now()-interval '20 minutes' from generate_series(1,4);
select throws_ok($$select pg_temp.send_code(2,'verification-limit@sfu.ca')$$,'P0001',null,'Hourly requests per user are capped across mailboxes');
update account_private.sfu_code_requests set sent_at=now()-interval '2 hours' where actor=pg_temp.uid(4);
insert into account_private.sfu_code_requests(actor,mailbox,sent_at)
  select pg_temp.uid(200+n),points_private.email_fingerprint('verification-mailbox-limit@sfu.ca'),now() from generate_series(1,5) n;
select is(pg_temp.send_code(4,'verification-mailbox-limit@sfu.ca'),'rate_limited','Hourly mailbox limits have a separate result');
delete from auth.sessions where id=pg_temp.uid(106);
select pg_temp.login(6);
select throws_ok($$select public.confirm_my_sfu_email(current_setting('test.attempts'))$$,'42501',null,'A revoked session cannot confirm even an existing challenge');

delete from auth.users where id=pg_temp.uid(3);
update account_private.sfu_code_requests set sent_at=now()-interval '2 hours' where actor=pg_temp.uid(4);
select set_config('test.reclaimed',pg_temp.send_code(4,'verification-secondary+another@sfu.ca'),true);
select pg_temp.login(4);
select ok(public.confirm_my_sfu_email(current_setting('test.reclaimed')),'The mailbox owner can verify a new account after deleting the old one');
select is(pg_temp.balance(4),0::bigint,'The previously used mailbox cannot mint another welcome grant');
-- Reproduce a legacy pair of confirmed login aliases sharing one mailbox.
select ok(not has_function_privilege(role_name,'account_private.reconcile_sfu_login_claim(uuid,uuid)','execute'),
  role_name||' cannot move an SFU claim') from unnest(array['anon','authenticated','service_role']) role_name;
insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at) values
  (pg_temp.uid(7),'verification-alias@sfu.ca','{"provider":"email"}',now());
insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at) values
  (pg_temp.uid(8),'verification-alias+keep@sfu.ca','{"provider":"email"}',now()),
  (pg_temp.uid(9),'verification-alias+oauth@sfu.ca','{"provider":"discord"}',now()),
  (pg_temp.uid(10),'verification-alias+pending@sfu.ca','{"provider":"email"}',null);
insert into auth.sessions(id,user_id,created_at,updated_at) values(pg_temp.uid(108),pg_temp.uid(8),now(),now());
insert into points_private.pending_referrals values(pg_temp.uid(8),pg_temp.uid(4));
select set_config('test.before_repair',pg_temp.send_code(8,'verification-alias@sfu.ca'),true);
select ok(account_private.is_sfu_verified(pg_temp.uid(7)) and not account_private.is_sfu_verified(pg_temp.uid(8)),
  'Only one alias initially owns the claim');
select throws_ok(format('select account_private.reconcile_sfu_login_claim(pg_temp.uid(7),pg_temp.uid(%s))',n),
  '22023',null,'Reject an unrelated, social or unconfirmed login '||n) from unnest(array[2,9,10]) n;
update auth.users set banned_until=now()+interval '1 day' where id=pg_temp.uid(8);
select throws_ok($$select account_private.reconcile_sfu_login_claim(pg_temp.uid(7),pg_temp.uid(8))$$,
  '22023',null,'Do not move a claim to an account under suspension');
update auth.users set banned_until=null where id=pg_temp.uid(8);
select lives_ok($$select account_private.reconcile_sfu_login_claim(pg_temp.uid(7),pg_temp.uid(8))$$,
  'The owner can reconcile two confirmed SFU login aliases without a second mailbox');
select ok(not account_private.is_sfu_verified(pg_temp.uid(7)) and account_private.is_sfu_verified(pg_temp.uid(8))
  and (select not is_sfu_verified from public.profiles where id=pg_temp.uid(7))
  and (select is_sfu_verified from public.profiles where id=pg_temp.uid(8)),
  'Only the chosen profile keeps access and a badge');
select ok(not exists(select from account_private.sfu_challenges where profile_id=pg_temp.uid(8))
  and not exists(select from points_private.pending_referrals where newcomer_id=pg_temp.uid(8)),
  'A stale challenge and unpaid referral cannot survive the repair');
select throws_ok($$select account_private.reconcile_sfu_login_claim(pg_temp.uid(7),pg_temp.uid(8))$$,
  '22023',null,'A stale request cannot move the claim again');
select points_private.grant_starter_points(pg_temp.uid(7));
select points_private.grant_starter_points(pg_temp.uid(8));
select ok(not account_private.is_sfu_verified(pg_temp.uid(7)) and account_private.is_sfu_verified(pg_temp.uid(8)),
  'Wallet reconciliation cannot reverse the repair');
select ok(pg_temp.balance(7)=100 and pg_temp.balance(8)=0 and pg_temp.balance(4)=0,
  'No points transfer, second grant or referral payment occurs');

select * from finish();
rollback;
