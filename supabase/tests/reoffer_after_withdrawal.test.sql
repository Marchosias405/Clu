begin;
create extension if not exists pgtap with schema extensions;
set search_path = public,extensions;
select no_plan();

create function pg_temp.student(i integer) returns uuid language sql as $$
  select ('3ceba6c4-297f-4af4-a1ca-'||lpad(i::text,12,'0'))::uuid;
$$;
create function pg_temp.login(i integer) returns text language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.student(i)::text,true);
$$;
insert into auth.users(raw_app_meta_data,id,email,email_confirmed_at)
  select '{"provider":"email"}'::jsonb,pg_temp.student(i),'reoffer-'||i||'@sfu.ca',now() from generate_series(1,3)i;
update public.profiles set display_name='Offer Tester',major='Computing Science',year_of_study=2,
 campus_id=(select id from public.campuses where slug='burnaby')
 where id in (select pg_temp.student(i) from generate_series(1,3)i);

create temp table fixtures(name text primary key, id uuid);
grant all on fixtures to authenticated;
create function pg_temp.fixture(k text) returns uuid language sql as $$
  select id from fixtures where name=k;
$$;
create function pg_temp.again(k text) returns uuid language sql as $$
  select public.reoffer_my_withdrawn_offer_for_terms(pg_temp.fixture(k),1,10,'  Fresh consent  ');
$$;
set local role authenticated;
select pg_temp.login(1);
insert into fixtures select k,public.save_my_request(jsonb_build_object(
 'category','delivery','title','Offer test','description','Please help with this request.',
 'campus_id',(select id from public.campuses where slug='burnaby'),'room_location','Library',
 'deadline_at',clock_timestamp()+interval '1 day','points',10,'item_size','small',
 'details','{"pickup_location":"Cafe","dropoff_location":"Library"}'::jsonb))
 from unnest(array['job','closed','rapid']) k;

select pg_temp.login(2);
insert into fixtures select 'initial',public.create_my_request_offer_for_terms(pg_temp.fixture('job'),1,10,'Original');
select throws_ok($$select pg_temp.again('initial')$$,'22023',null,'No second pending offer');
select public.decide_request_offer_for_round(pg_temp.fixture('initial'),'withdrawn',1,10);
select throws_ok($$select public.reoffer_my_withdrawn_offer_for_terms(pg_temp.fixture('initial'),1,20)$$,
 '22023',null,'Confirming a stale reward fails');
select throws_ok($$select public.reoffer_my_withdrawn_offer_for_terms(pg_temp.fixture('initial'),2,10)$$,
 '22023',null,'Confirming a stale round fails');
select pg_temp.login(3);
select throws_ok($$select pg_temp.again('initial')$$,'42501',null,'Another helper cannot submit the withdrawn offer');
select pg_temp.login(1);
select throws_ok($$select pg_temp.again('initial')$$,'42501',null,'Poster cannot renew an offer on behalf of a helper');
select pg_temp.login(2);
insert into fixtures select 'current',pg_temp.again('initial');
select isnt(pg_temp.fixture('current'),pg_temp.fixture('initial'),'New consent gets a different action ID');
select is((select count(*) from public.get_request_offer_page_v4(null)
 where request_id=pg_temp.fixture('job') and id=pg_temp.fixture('current') and status='pending' and message='Fresh consent'),
 1::bigint,'My offers shows the new submission');
select is(public.create_my_request_offer_for_terms(pg_temp.fixture('job'),1,10,'Old retry'),pg_temp.fixture('current'),
 'Create retry returns the current action ID');
select throws_ok($$select pg_temp.again('initial')$$,'42501',null,'A delayed resubmission cannot create additional offers');
select throws_ok($$select public.decide_request_offer(pg_temp.fixture('initial'),'withdrawn')$$,
 '42501',null,'Old withdrawal cannot touch the new offer');
select pg_temp.login(1);
select is((select count(*) from public.get_request_offer_page_v4(pg_temp.fixture('job'))),1::bigint,'Poster sees only one row');
select is((select id from public.get_request_offer_page_v4(pg_temp.fixture('job'))),pg_temp.fixture('current'),
 'Poster and helper review the same new offer');
select is((select count(*) from public.notifications where request_id=pg_temp.fixture('job') and event_type='offer_created'),
 2::bigint,'Poster received one notification for each distinct offer and none for duplicates');
select throws_ok($$select public.decide_request_offer_for_round(pg_temp.fixture('initial'),'accepted',1,10)$$,
 '42501',null,'Stale acceptance cannot select a replacement');
select throws_ok($$select public.decide_request_offer(pg_temp.fixture('initial'),'rejected')$$,
 '42501',null,'Stale decline cannot reject a replacement');
select is((select reserved::integer from public.points_wallets where profile_id=pg_temp.student(1)),0,
 'No points reserved on stale acceptance');
select public.decide_request_offer_for_round(pg_temp.fixture('current'),'rejected',1,10);
select pg_temp.login(2);
select throws_ok($$select pg_temp.again('current')$$,'22023',null,'A poster decline cannot be undone by the helper');
select pg_temp.login(1);
select public.reopen_my_request(pg_temp.fixture('job'),1,clock_timestamp()+interval '1 day');
select pg_temp.login(2);
select lives_ok($$select public.renew_my_request_offer_for_terms(pg_temp.fixture('current'),2,10,'After reopen')$$,
 'A new round still supports renewal');
select pg_temp.login(1);
select lives_ok($$select public.decide_request_offer_for_round(pg_temp.fixture('current'),'accepted',2,10)$$,
 'Fresh consent remains actionable after a reopen');
select is((select reserved::integer from public.points_wallets where profile_id=pg_temp.student(1)),10,
 'Current selection reserves points once');

select pg_temp.login(2);
insert into fixtures select 'stale',public.create_my_request_offer_for_terms(pg_temp.fixture('closed'),1,10);
select public.decide_request_offer(pg_temp.fixture('stale'),'withdrawn');
select pg_temp.login(1);
select public.cancel_my_request(pg_temp.fixture('closed'));
select pg_temp.login(2);
select throws_ok($$select pg_temp.again('stale')$$,'22023',null,'Cannot return to a closed request');
insert into fixtures select 'one',public.create_my_request_offer_for_terms(pg_temp.fixture('rapid'),1,10);
select public.decide_request_offer(pg_temp.fixture('one'),'withdrawn');
insert into fixtures select 'two',pg_temp.again('one');
select is((select id from public.get_request_offers(pg_temp.fixture('rapid'))),pg_temp.fixture('two'),
 'The original getter gives the helper the current action ID');
select pg_temp.login(1);
select is((select id from public.get_request_offers(pg_temp.fixture('rapid'))),pg_temp.fixture('two'),
 'The poster gets the same current action ID on an older client');
select pg_temp.login(3);
select is((select count(*) from public.get_request_offers(pg_temp.fixture('rapid'))),0::bigint,
 'An unrelated student cannot list the replacement');
select pg_temp.login(2);
select lives_ok($$select public.decide_request_offer(
 (select id from public.get_request_offers(pg_temp.fixture('rapid'))),'withdrawn')$$,
 'A helper can withdraw a resubmission with the original getter and decision RPCs');
select throws_ok($$select pg_temp.again('one')$$,'42501',null,'Stale resubmission cannot undo a subsequent withdrawal');
insert into fixtures select 'three',pg_temp.again('two');
select public.decide_request_offer(pg_temp.fixture('three'),'withdrawn');
insert into fixtures select 'four',pg_temp.again('three');
select public.decide_request_offer(pg_temp.fixture('four'),'withdrawn');
select throws_ok($$select pg_temp.again('four')$$,'P0005',null,'Repeated toggling is throttled per helper and request');
select is((select status from public.request_offers where id=pg_temp.fixture('one')),'withdrawn',
 'Throttle never prevents withdrawal or implicitly revives the offer');
reset role;
select is((select count(*) from public.request_offer_history where offer_id=pg_temp.fixture('one')),8::bigint,
 'One durable offer keeps all four submissions and four withdrawals');
-- The server deadline applies before a page refresh settles the request.
update public.requests set deadline_at=clock_timestamp()-interval '1 minute' where id=pg_temp.fixture('rapid');
set local role authenticated;
select pg_temp.login(2);
select throws_ok($$select pg_temp.again('four')$$,'22023',null,'Server deadline prevents another offer');
reset role;
update public.requests set deadline_at=clock_timestamp()+interval '1 day' where id=pg_temp.fixture('rapid');
set local role authenticated;
select pg_temp.login(1);
select public.set_student_block(pg_temp.student(2),true,0);
select pg_temp.login(2);
select throws_ok($$select pg_temp.again('four')$$,'42501',null,'A block prevents offering again');
reset role;
set local role anon;
select throws_ok($$select public.reoffer_my_withdrawn_offer_for_terms(null,1,10)$$,'42501',null,
 'Anonymous clients cannot reoffer');
reset role;
set constraints all immediate;
select * from finish();
rollback;
