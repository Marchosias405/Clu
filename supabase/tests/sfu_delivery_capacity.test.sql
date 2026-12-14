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
create function pg_temp.receipt(n integer, reservation jsonb, accepted boolean)
returns boolean language sql as $$
  select public.finish_sfu_delivery(pg_temp.uid(n),(reservation->>'delivery_id')::uuid,accepted);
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
    'public.finish_sfu_delivery(uuid,uuid,boolean)',
    'account_private.reserve_sfu_verification(uuid,uuid,text,text)',
    'account_private.finish_sfu_delivery(uuid,uuid,boolean)']) f;
select ok(not has_table_privilege('authenticated','account_private.sfu_code_requests','select,insert,update,delete'),
  'Delivery receipts are private');

set local role service_role;
select throws_ok($$select public.reserve_sfu_verification(pg_temp.uid(1),pg_temp.uid(102),'delivery@sfu.ca',null)$$,
  '42501',null,'A different login cannot authorize delivery');
insert into receipts select n,pg_temp.reserve(n,'delivery+tag'||n||'@sfu.ca') from generate_series(1,5) n;
select is((select count(*) from receipts where result->>'status'='reserved'),5::bigint,'Five pending messages reserve capacity');
select is(pg_temp.reserve(6,'delivery@sfu.ca')->>'status','mailbox_limited','Concurrent reservations count across plus tags');
select ok(not pg_temp.receipt(6,result,true),'A receipt cannot activate another account’s code') from receipts where n=5;
reset role;
select is((select count(*) from account_private.sfu_challenges where profile_id=pg_temp.uid(1)),0::bigint,
  'No usable code exists before provider acceptance');
set local role service_role;
select ok(pg_temp.receipt(n,result,n<5),'One receipt completes each delivery') from receipts;
select ok(not pg_temp.receipt(n,result,true),'A late acceptance cannot revive a rejected send') from receipts where n=5;
select throws_ok($$select pg_temp.reserve(5,'other@sfu.ca')$$,'P0001',null,'Provider failure retains the caller cooldown');
insert into receipts values(6,pg_temp.reserve(6,'delivery@sfu.ca'));
select ok(pg_temp.receipt(n,result,true),'Failed delivery refunded capacity for another caller') from receipts where n=6;
select is(pg_temp.reserve(7,'delivery@sfu.ca')->>'status','mailbox_limited','An unrelated caller cannot spend protected capacity');
select is(pg_temp.reserve(7,'delivery@sfu.ca',result->>'inbox_key')->>'status','mailbox_limited',
  'A failed send does not produce a retry credential') from receipts where n=5;
select is(pg_temp.reserve(7,'unrelated@sfu.ca',result->>'inbox_key')->>'status','mailbox_limited',
  'A key cannot request mail at another address') from receipts where n=1;
insert into receipts select 7,pg_temp.reserve(7,'Delivery@sfu.ca',upper(result->>'inbox_key')) from receipts where n=1;
select is(result->>'status','reserved','Only proof from the inbox opens the protected retry') from receipts where n=7;
select is(pg_temp.reserve(8,'delivery@sfu.ca',result->>'inbox_key')->>'status','rate_limited',
  'Other keys cannot race past the protected slot') from receipts where n=2;
select ok(pg_temp.receipt(n,result,false),'A failed owner delivery releases the protected slot') from receipts where n=7;
insert into receipts select 8,pg_temp.reserve(8,'delivery@sfu.ca',result->>'inbox_key') from receipts where n=2;
select ok(pg_temp.receipt(n,result,true),'The inbox owner receives a new code') from receipts where n=8;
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

-- Keep the last good code when a resend fails or its worker is interrupted.
insert into receipts values(10,pg_temp.reserve(10,'second@sfu.ca'));
select ok(pg_temp.receipt(n,result,true),'Initial code accepted') from receipts where n=10;
update account_private.sfu_code_requests set sent_at=now()-interval '2 minutes' where actor=pg_temp.uid(10);
insert into receipts values(11,pg_temp.reserve(10,'second@sfu.ca'));
select ok(pg_temp.receipt(10,result,false),'Rejected resend recorded') from receipts where n=11;
select is((select code_hash from account_private.sfu_challenges where profile_id=pg_temp.uid(10)),
  points_private.email_fingerprint(pg_temp.uid(10)::text||':'||(result->>'code')),
  'The previously delivered code survives a rejected resend') from receipts where n=10;
update account_private.sfu_code_requests set sent_at=now()-interval '2 minutes' where actor=pg_temp.uid(10);
insert into receipts values(12,pg_temp.reserve(10,'second@sfu.ca'));
update account_private.sfu_code_requests set sent_at=now()-interval '2 minutes' where actor=pg_temp.uid(10);
select ok(not pg_temp.receipt(10,result,true),'An abandoned reservation expires without installing a challenge') from receipts where n=12;
insert into receipts values(13,pg_temp.reserve(10,'second@sfu.ca'));
select ok(pg_temp.receipt(10,result,true),'Timeout released the held capacity') from receipts where n=13;
update account_private.sfu_code_requests set sent_at=now()-interval '2 minutes' where actor=pg_temp.uid(10);
select is(pg_temp.reserve(10,'second+tag@sfu.ca')->>'status','mailbox_limited','One account cannot exhaust a mailbox');
update account_private.sfu_code_requests set sent_at=now()-interval '61 minutes' where actor=pg_temp.uid(10);
select is(pg_temp.reserve(11,'second@sfu.ca',result->>'inbox_key')->>'status','mailbox_limited',
  'Inbox keys expire after one hour') from receipts where n=10;
select * from finish();
rollback;
