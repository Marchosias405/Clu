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
  from generate_series(1,24) n;
insert into auth.sessions(id,user_id,created_at)
  select pg_temp.uid(n+100),pg_temp.uid(n),now() from generate_series(1,24) n;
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
-- The key used by actor 7 expires during cooldown. Fill the released
-- ordinary slot again so that a new send would still need proof.
update account_private.sfu_code_requests set sent_at=now()-interval '61 minutes' where actor=pg_temp.uid(1);
update account_private.sfu_code_requests set sent_at=now()-interval '2 minutes' where actor=pg_temp.uid(7);
set local role service_role;
select is(pg_temp.reserve(5,'delivery@sfu.ca')->>'status','issued','Another caller fills the expired slot');
insert into receipts select 20,pg_temp.reserve(7,'delivery@sfu.ca',result->>'inbox_key') from receipts where n=1;
select ok((select result from receipts where n=20)=result||'{"replay":true}'::jsonb,
  'Expired proof does not block recovery of an authorized delivery') from receipts where n=7;
select is(pg_temp.reserve(9,'delivery@sfu.ca',result->>'inbox_key')->>'status','mailbox_limited',
  'Expired proof cannot authorize a new delivery') from receipts where n=1;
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
  'Pending retries are capped even with proof') from receipts where n=2;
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
-- Stale or unrelated proof is irrelevant to an ordinary send. Try the same
-- keys again after five ordinary sends, when the next send requires proof.
insert into receipts select 30,pg_temp.reserve(12,'expire@sfu.ca',result->>'inbox_key') from receipts where n=13;
insert into receipts select 31,pg_temp.reserve(19,'expire@sfu.ca',result->>'inbox_key') from receipts where n=2;
select is(result->>'status','issued','Expired proof does not block an ordinary send') from receipts where n=30;
select is(result->>'status','issued','Unrelated proof does not block an ordinary send') from receipts where n=31;
insert into receipts select n+12,pg_temp.reserve(n,'expire@sfu.ca') from generate_series(20,22) n;
select is(pg_temp.reserve(23,'expire@sfu.ca',result->>'inbox_key')->>'status','mailbox_limited',
  'An expired key cannot unlock protected capacity') from receipts where n=13;
select is(pg_temp.reserve(23,'expire@sfu.ca',result->>'inbox_key')->>'status','mailbox_limited',
  'A live key from a different mailbox cannot unlock protected capacity') from receipts where n=2;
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
  and attempts=1),'Failed guesses count against the current credential');
set local role authenticated;
select is(public.confirm_my_sfu_email(current_setting('test.before')),true,'Previous valid code works before any receipt');
select is(public.confirm_my_sfu_email(current_setting('test.after')),false,'Claiming either code consumes both');
reset role;
select ok(exists(select from account_private.sfu_memberships where profile_id=pg_temp.uid(14)
  and mailbox=account_private.sfu_mailbox_key('before@sfu.ca')),'Only the proven mailbox can be claimed');
-- A was delivered. B and C target different mailboxes and have no receipt
-- yet. Keep the same setup for both rejection orders and delayed receipts.
create temp table replacements (n int primary key, a jsonb, b jsonb, c jsonb);
grant select on replacements to authenticated;
insert into replacements(n,a) select n,pg_temp.reserve(n,'original-'||n||'@sfu.ca') from generate_series(15,18) n;
select ok(public.record_sfu_delivery(pg_temp.uid(n),(a->>'delivery_id')::uuid,'accepted'),
  'A was delivered for fixture '||n) from replacements;
update account_private.sfu_challenges set attempts=3,expires_at=now()+interval '3 minutes'
  where profile_id in (select pg_temp.uid(n) from replacements);
update account_private.sfu_code_requests set sent_at=sent_at-interval '61 seconds'
  where actor in (select pg_temp.uid(n) from replacements);
update replacements set b=pg_temp.reserve(n,'middle-'||n||'@sfu.ca');
update account_private.sfu_code_requests set sent_at=sent_at-interval '61 seconds'
  where actor in (select pg_temp.uid(n) from replacements);
update replacements set c=pg_temp.reserve(n,'newest-'||n||'@sfu.ca');
select ok(b->>'status'='issued' and c->>'status'='issued','Both replacements issued for fixture '||n) from replacements;

create function pg_temp.try_code(n integer, code text) returns boolean language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',pg_temp.uid(n)::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object(
    'sub',pg_temp.uid(n),'role','authenticated','session_id',pg_temp.uid(n+100))::text,true);
  return public.confirm_my_sfu_email(code);
end;
$$;
set local role authenticated;
select is(pg_temp.try_code(16,'wrong'),false,'A wrong guess while B and C are pending spends an attempt on A');
reset role;
select ok(pg_temp.reject(n,b),'B rejected first') from replacements where n=15;
select ok(pg_temp.reject(n,c),'C rejected second') from replacements where n=15;
select ok(pg_temp.reject(n,c),'C rejected first') from replacements where n=16;
select ok(pg_temp.reject(n,b),'B rejected second') from replacements where n=16;
select ok(exists(select from account_private.sfu_challenges ch where ch.profile_id=pg_temp.uid(n)
  and ch.delivery_id=(a->>'delivery_id')::uuid
  and ch.mailbox=account_private.sfu_mailbox_key('original-'||n||'@sfu.ca')
  and ch.code_hash=points_private.email_fingerprint(pg_temp.uid(n)::text||':'||(a->>'code'))
  and ch.expires_at=now()+interval '3 minutes' and ch.attempts=case when n=16 then 4 else 3 end),
  'A retains its exact credentials, deadline and spent guesses for fixture '||n) from replacements where n in (15,16);

select ok(public.note_sfu_rejection(pg_temp.uid(n),(c->>'delivery_id')::uuid),
  'Only the C rejection receipt committed while B is pending') from replacements where n=17;
select ok(public.record_sfu_delivery(pg_temp.uid(n),(b->>'delivery_id')::uuid,'accepted'),
  'B accepted while C is pending') from replacements where n=18;
select ok(pg_temp.reject(n,c),'C rejected after B was accepted') from replacements where n=18;
set local role authenticated;
select is(pg_temp.try_code(n,a->>'code'),true,'A still verifies for fixture '||n) from replacements where n in (15,16,17);
select is(pg_temp.try_code(n,a->>'code'),false,'A cannot supersede an accepted B') from replacements where n=18;
select is(pg_temp.try_code(n,b->>'code'),true,'B remains usable after C was rejected') from replacements where n=18;
reset role;
select ok(exists(select from account_private.sfu_memberships m where m.profile_id=pg_temp.uid(n)
  and m.mailbox=account_private.sfu_mailbox_key((case when n=18 then 'middle-' else 'original-' end)||n||'@sfu.ca')),
  'Only the proven mailbox was linked for fixture '||n) from replacements;

-- Protected A and ordinary B are both pending. Recover A without
-- reordering the challenges, then let B settle before the receipt for A.
insert into receipts select 35,pg_temp.reserve(23,'expire@sfu.ca',result->>'inbox_key') from receipts where n=30;
select is(result->>'status','issued','A valid key unlocks protected A') from receipts where n=35;
update account_private.sfu_code_requests set sent_at=sent_at-interval '61 seconds' where actor=pg_temp.uid(23);
insert into receipts values(36,pg_temp.reserve(23,'later@sfu.ca'));
update account_private.sfu_code_requests set sent_at=sent_at-interval '61 seconds' where actor=pg_temp.uid(23);
select is(pg_temp.reserve(23,'expire@sfu.ca'),result||'{"replay":true}'::jsonb,
  'Replay of pending A behind B keeps the original credentials and delivery ID') from receipts where n=35;
select is((select count(*) from account_private.sfu_code_requests where actor=pg_temp.uid(23)
  and owner_retry),1::bigint,'Replaying A uses its original protected charge');
select is((select delivery_id from account_private.sfu_challenges where profile_id=pg_temp.uid(23)),
  (result->>'delivery_id')::uuid,'B remains current after replaying A') from receipts where n=36;
select ok(public.record_sfu_delivery(pg_temp.uid(23),(result->>'delivery_id')::uuid,'accepted'),
  'B settles before A') from receipts where n=36;
update account_private.sfu_code_requests set sent_at=sent_at-interval '61 seconds' where actor=pg_temp.uid(23);
select is(pg_temp.reserve(23,'expire@sfu.ca',result->>'inbox_key')->>'status','rate_limited',
  'Once B settles, pending A cannot be replayed even with valid proof') from receipts where n=30;
select ok(public.record_sfu_delivery(pg_temp.uid(23),(result->>'delivery_id')::uuid,'accepted'),
  'The delayed acceptance of protected A is recorded') from receipts where n=35;
select is(pg_temp.reserve(24,'expire@sfu.ca',result->>'inbox_key')->>'status','mailbox_limited',
  'Invalid proof still fails when the protected slot has been spent') from receipts where n=13;
select is(pg_temp.reserve(24,'expire@sfu.ca',result->>'inbox_key')->>'status','rate_limited',
  'Another valid key cannot exceed the cap after an accepted protected send') from receipts where n=31;
select set_config('test.protected_a',result->>'code',true) from receipts where n=35;
select set_config('test.ordinary_b',result->>'code',true) from receipts where n=36;
set local role authenticated;
select is(pg_temp.try_code(23,current_setting('test.protected_a')),false,'Late acceptance cannot revive superseded A');
select is(pg_temp.try_code(23,current_setting('test.ordinary_b')),true,'B remains verifiable after the replay and late receipt');
reset role;

select * from finish();
rollback;
