begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function pg_temp.uid(n integer) returns uuid language sql immutable as $$
  select ('d1460000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;
create function pg_temp.reserve(n integer, recipient text, proof text default null)
returns jsonb language sql as $$
  select public.reserve_sfu_verification(pg_temp.uid(n), pg_temp.uid(n+100),recipient,proof);
$$;
create function pg_temp.reject(n integer, reservation jsonb)
returns boolean language sql as $$
  select public.record_sfu_delivery(pg_temp.uid(n),(reservation->>'delivery_id')::uuid,'rejected');
$$;
insert into auth.users(id,email,email_confirmed_at,raw_app_meta_data)
  select pg_temp.uid(n),'sfu-delivery-'||n||'@example.org',now(),'{"provider":"email"}'::jsonb
  from generate_series(1,14) n;
insert into auth.sessions(id,user_id,created_at)
  select pg_temp.uid(n+100),pg_temp.uid(n),now() from generate_series(1,14) n;
create temp table receipts (n int primary key, result jsonb);
grant select,insert on receipts to service_role;

select ok(not has_function_privilege(r, f, 'execute'),r || ' cannot call ' || f)
  from unnest(array['anon','authenticated']) r cross join unnest(array[
    'public.reserve_sfu_verification(uuid,uuid,text,text)',
    'public.note_sfu_rejection(uuid,uuid)',
    'account_private.note_sfu_rejection(uuid,uuid)',
    'account_private.restore_rejected_sfu_code(uuid)',
    'public.record_sfu_delivery(uuid,uuid,text)',
    'account_private.reserve_sfu_verification(uuid,uuid,text,text)',
    'account_private.record_sfu_delivery(uuid,uuid,text)']) f;
select ok(not has_table_privilege('authenticated','account_private.sfu_code_requests','select,insert,update,delete'),
  'Delivery receipts are private');

set local role service_role;
select throws_ok($$select public.reserve_sfu_verification(pg_temp.uid(1),pg_temp.uid(102),'delivery@sfu.ca',null)$$,
  '42501',null,'A different login cannot authorize delivery');
insert into receipts select n,pg_temp.reserve(n,'delivery+tag'||n||'@sfu.ca') from generate_series(1,5) n;
select is((select count(*) from receipts where result->>'status'='issued'),5::bigint,'Five issued messages reserve capacity');
select is(pg_temp.reserve(6,'delivery@sfu.ca')->>'status','mailbox_limited','Concurrent reservations count across plus tags');
select ok(not pg_temp.reject(6,result),'Cannot refund another account’s code') from receipts where n=5;
select ok(pg_temp.reject(n,result),'A definite rejection refunds its mailbox slot') from receipts where n=5;
select ok(pg_temp.reject(n,result),'A duplicate rejection confirms the same refund') from receipts where n=5;
select throws_ok($$select pg_temp.reserve(5,'other@sfu.ca')$$,'P0001',null,'Provider failure retains the caller cooldown');
insert into receipts values(6,pg_temp.reserve(6,'delivery@sfu.ca'));
select is(result->>'status','issued','Failed delivery refunded capacity for another caller') from receipts where n=6;
-- The worker can disappear after sending, with no completion RPC. Simulate
-- more than a minute passing for both ordinary deliveries and a protected retry.
reset role;
update account_private.sfu_code_requests set sent_at=now()-interval '2 minutes'
  where mailbox=account_private.sfu_mailbox_key('delivery@sfu.ca');
set local role service_role;
select is(pg_temp.reserve(7,'delivery@sfu.ca')->>'status','mailbox_limited','An unrelated caller cannot spend protected capacity');
select is(pg_temp.reserve(7,'delivery@sfu.ca',result->>'inbox_key')->>'status','mailbox_limited',
  'A failed send does not produce a retry credential') from receipts where n=5;
select is(pg_temp.reserve(7,'unrelated@sfu.ca',result->>'inbox_key')->>'status','mailbox_limited',
  'A key cannot request mail at another address') from receipts where n=1;
insert into receipts select 7,pg_temp.reserve(7,'Delivery@sfu.ca',upper(result->>'inbox_key')) from receipts where n=1;
select is(result->>'status','issued','Only proof from the inbox opens the protected retry') from receipts where n=7;
select is(pg_temp.reserve(8,'delivery@sfu.ca',result->>'inbox_key')->>'status','rate_limited',
  'Other keys cannot race past the protected slot') from receipts where n=2;
-- Stop the worker before the protected send's receipt, then resume.
reset role;
update account_private.sfu_code_requests set sent_at=now()-interval '2 minutes' where actor=pg_temp.uid(7);
update account_private.sfu_challenges set attempts=3,expires_at=now()+interval '5 minutes' where profile_id=pg_temp.uid(7);
set local role service_role;
select is(pg_temp.reserve(7,'delivery+other@sfu.ca')->>'status','rate_limited',
  'A different plus tag cannot recover a pending protected delivery');
insert into receipts values(17,pg_temp.reserve(7,'delivery@sfu.ca'));
select ok((select result from receipts where n=17)=result||'{"replay":true}'::jsonb,
  'The interrupted protected request reuses its exact credentials and delivery ID') from receipts where n=7;
select throws_ok($$select pg_temp.reserve(7,'delivery@sfu.ca')$$,'P0001',null,'Recovery keeps the caller cooldown');
reset role;
select ok(exists(select from account_private.sfu_challenges where profile_id=pg_temp.uid(7)
  and attempts=3 and expires_at=now()+interval '5 minutes'),'Recovery preserves guess count and expiration');
select is((select count(*) from account_private.sfu_code_requests where actor=pg_temp.uid(7)
  and owner_retry),1::bigint,'One owner charge across interrupted workers');
set local role service_role;
select ok(public.note_sfu_rejection(pg_temp.uid(7),(result->>'delivery_id')::uuid),
  'A rejection receipt alone releases the protected slot') from receipts where n=7;
select ok(public.note_sfu_rejection(pg_temp.uid(7),(result->>'delivery_id')::uuid),
  'Repeating the receipt is safe') from receipts where n=7;
insert into receipts select 8,pg_temp.reserve(8,'delivery@sfu.ca',result->>'inbox_key') from receipts where n=2;
select is(result->>'status','issued','The inbox owner receives a new code') from receipts where n=8;
reset role;
update account_private.sfu_code_requests set sent_at=now()-interval '2 minutes' where actor=pg_temp.uid(8);
set local role service_role;
select is(pg_temp.reserve(9,'delivery@sfu.ca',result->>'inbox_key')->>'status','rate_limited',
  'Delivered retries are capped even with proof') from receipts where n=1;
reset role;
select ok(not account_private.is_sfu_verified(pg_temp.uid(8)), 'A retry key by itself cannot verify a login');
select set_config('test.first',result->>'code',true) from receipts where n=1;
select set_config('test.retry',result->>'code',true) from receipts where n=8;
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.uid(8)::text,true);
select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.uid(8),'role','authenticated','session_id',pg_temp.uid(108))::text,true);
select is(public.confirm_my_sfu_email(current_setting('test.first')),false,'Original code is bound to its requester');
select is(public.confirm_my_sfu_email(current_setting('test.retry')),true,'Only the new account-bound code verifies the owner');
select is(public.confirm_my_sfu_email(current_setting('test.retry')),false,'The code cannot be replayed');
reset role;

select ok(pg_temp.reject(8,result),'A late rejection after consumption has no challenge to restore') from receipts where n=8;
select ok(not exists(select from account_private.sfu_challenges where profile_id=pg_temp.uid(8)),
  'Consumed challenges stay gone');

-- A rejected resend cannot reset the previous attempt count or extend its expiry.
insert into receipts values(10,pg_temp.reserve(10,'second@sfu.ca'));
update account_private.sfu_challenges set expires_at=now()+interval '3 minutes',attempts=4 where profile_id=pg_temp.uid(10);
update account_private.sfu_code_requests set sent_at=now()-interval '2 minutes' where actor=pg_temp.uid(10);
insert into receipts values(11,pg_temp.reserve(10,'different@sfu.ca'));
select ok(pg_temp.reject(10,result),'Rejected resend recorded') from receipts where n=11;
select ok(exists(select from account_private.sfu_challenges where profile_id=pg_temp.uid(10)
  and mailbox=account_private.sfu_mailbox_key('second@sfu.ca') and attempts=4 and expires_at=now()+interval '3 minutes'
  and code_hash=points_private.email_fingerprint(pg_temp.uid(10)::text||':'||(result->>'code'))),
  'Restored the original code, mailbox, deadline and attempts') from receipts where n=10;
update account_private.sfu_code_requests set sent_at=now()-interval '2 minutes' where actor=pg_temp.uid(10);
insert into receipts values(12,pg_temp.reserve(10,'second+new@sfu.ca'));
update account_private.sfu_code_requests set sent_at=now()-interval '2 minutes' where actor=pg_temp.uid(10);
select is(pg_temp.reserve(10,'second+tag@sfu.ca')->>'status','mailbox_limited','One account cannot exhaust a mailbox');
select ok(pg_temp.reject(10,result),'Late rejection of a superseded send') from receipts where n=10;
select is((select delivery_id from account_private.sfu_challenges where profile_id=pg_temp.uid(10)),
  (result->>'delivery_id')::uuid,'Late failure did not change the newer code') from receipts where n=12;
select ok(pg_temp.reject(10,result),'Latest delivery also rejected') from receipts where n=12;
select ok(not exists(select from account_private.sfu_challenges where profile_id=pg_temp.uid(10)),
  'A previously rejected challenge cannot be resurrected');

insert into receipts values(13,pg_temp.reserve(11,'expire@sfu.ca'));
update account_private.sfu_challenges set expires_at=now()-interval '1 minute' where profile_id=pg_temp.uid(11);
update account_private.sfu_code_requests set sent_at=now()-interval '2 minutes' where actor=pg_temp.uid(11);
insert into receipts values(14,pg_temp.reserve(11,'expire@sfu.ca'));
select ok(pg_temp.reject(11,result),'Failed replacement for an expired code') from receipts where n=14;
select ok(not exists(select from account_private.sfu_challenges where profile_id=pg_temp.uid(11)),
  'An expired challenge cannot be restored');
update account_private.sfu_code_requests set sent_at=now()-interval '61 minutes' where actor=pg_temp.uid(11);
select is(pg_temp.reserve(12,'expire@sfu.ca',result->>'inbox_key')->>'status','mailbox_limited',
  'Inbox keys expire after one hour') from receipts where n=13;
-- Successful and uncertain deliveries are terminal. A conflicting late
-- negative receipt must not free a charge or change the current challenge.
insert into receipts values(15,pg_temp.reserve(13,'settled@sfu.ca'));
select ok(public.record_sfu_delivery(pg_temp.uid(13),(result->>'delivery_id')::uuid,'accepted'),
  'Receipt committed') from receipts where n=15;
select ok(public.record_sfu_delivery(pg_temp.uid(13),(result->>'delivery_id')::uuid,'accepted'),
  'A lost acknowledgement can be retried') from receipts where n=15;
select ok(not public.note_sfu_rejection(pg_temp.uid(13),(result->>'delivery_id')::uuid),
  'An out-of-order rejection cannot revoke an accepted message') from receipts where n=15;
select ok(not pg_temp.reject(13,result),'Cannot reverse an accepted delivery') from receipts where n=15;
update account_private.sfu_code_requests set sent_at=now()-interval '2 minutes' where actor=pg_temp.uid(13);
insert into receipts values(16,pg_temp.reserve(13,'settled@sfu.ca'));
select isnt(result->>'delivery_id',(select result->>'delivery_id' from receipts where n=15),
  'An acknowledged send is not recovered by the next request') from receipts where n=16;
select ok(public.record_sfu_delivery(pg_temp.uid(13),(result->>'delivery_id')::uuid,'unknown'),
  'Uncertain delivery remains charged') from receipts where n=16;
select ok(not pg_temp.reject(13,result),'Cannot reverse an uncertain receipt') from receipts where n=16;
select set_config('test.old',result->>'code',true) from receipts where n=15;
select set_config('test.latest',result->>'code',true) from receipts where n=16;
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.uid(13)::text,true);
select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.uid(13),'role','authenticated','session_id',pg_temp.uid(113))::text,true);
select is(public.confirm_my_sfu_email(current_setting('test.old')),false,'After settlement the previous code stays invalid');
select is(public.confirm_my_sfu_email(current_setting('test.latest')),true,'A lost provider reply leaves the new code usable');
reset role;
-- Simulate a worker that stopped entirely before the first result write.
insert into receipts values(18,pg_temp.reserve(14,'before@sfu.ca'));
select ok(public.record_sfu_delivery(pg_temp.uid(14),(result->>'delivery_id')::uuid,'accepted'),
  'The first code was delivered') from receipts where n=18;
update account_private.sfu_code_requests set sent_at=now()-interval '2 minutes' where actor=pg_temp.uid(14);
insert into receipts values(19,pg_temp.reserve(14,'after@sfu.ca'));
select set_config('test.before',result->>'code',true) from receipts where n=18;
select set_config('test.after',result->>'code',true) from receipts where n=19;
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.uid(14)::text,true);
select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.uid(14),'role','authenticated','session_id',pg_temp.uid(114))::text,true);
select is(public.confirm_my_sfu_email('wrong'),false,'Both pending codes share a guess limit');
reset role;
select ok(exists(select from account_private.sfu_challenges where profile_id=pg_temp.uid(14)
  and attempts=1 and previous_attempts=1),'Failed guesses count against both credentials');
set local role authenticated;
select is(public.confirm_my_sfu_email(current_setting('test.before')),true,'Previous valid code works before any receipt');
select is(public.confirm_my_sfu_email(current_setting('test.after')),false,'Claiming either code consumes both');
reset role;
select ok(exists(select from account_private.sfu_memberships where profile_id=pg_temp.uid(14)
  and mailbox=account_private.sfu_mailbox_key('before@sfu.ca')),'Only the proven mailbox can be claimed');
select * from finish();
rollback;
