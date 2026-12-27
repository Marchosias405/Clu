begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

create function pg_temp.student(i integer) returns uuid language sql as $$
  select ('fb2bfc74-418c-4a5d-b767-' || lpad(i::text,12,'0'))::uuid;
$$;
create function pg_temp.login(i integer) returns text language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.student(i)::text,true);
$$;
insert into auth.users(raw_app_meta_data,id,email,email_confirmed_at)
  select '{"provider":"email"}'::jsonb,pg_temp.student(i),'two-step-test-'||i||'@sfu.ca',now()
  from generate_series(1,4)i;
update public.profiles set display_name='Student Tester',major='Computing Science',year_of_study=2,
  campus_id=(select id from public.campuses where slug='burnaby')
  where id in (select pg_temp.student(i) from generate_series(1,4)i);

create temp table fixtures(name text primary key, id uuid not null);
grant all on fixtures to authenticated;
create function pg_temp.fixture(k text) returns uuid language sql as $$
  select id from fixtures where name=k;
$$;
create function pg_temp.payload(kind text default 'other') returns jsonb language sql as $$
  select jsonb_build_object('category',kind,'title','Take photos','description','Take photos of our event',
    'room_location','Convocation Mall','deadline_at',clock_timestamp()+interval '1 day',
    'points',30,'people_needed',2);
$$;
create function pg_temp.hold() returns bigint language sql as $$
  select reserved from public.points_wallets where profile_id=pg_temp.student(1);
$$;

set local role authenticated;
select pg_temp.login(1);
select throws_ok(format('select public.save_my_request(%L::jsonb)',pg_temp.payload() || jsonb_build_object('people_needed',bad)),
    '22023',null,'Reject invalid capacity '||bad::text)
  from jsonb_array_elements('[0,-1,1.5,2147483648,"2",null,true]'::jsonb) bad;
select throws_ok($$select public.save_my_request(pg_temp.payload() || '{"points":2147483647,"people_needed":2147483647}')$$,
    'P0002',null,'Check total reward without overflowing integer arithmetic');
select throws_ok($$select public.save_my_request(pg_temp.payload() || '{"points":51}')$$,
    'P0002',null,'The wallet must cover all requested helpers');
select throws_ok($$select public.save_my_request(pg_temp.payload() - 'room_location')$$,
    '22023',null,'Other requires a location');
select throws_ok($$select public.save_my_request(pg_temp.payload() || '{"details":{"topic":"Test"}}')$$,
    '22023',null,'Other rejects mismatched detail fields');
select throws_ok($$select public.save_my_request(pg_temp.payload('event_help') || '{"details":{"event_name":"Test"}}')$$,
    '22023',null,'Even optional detail records must be complete');
select throws_ok($$select public.save_my_request(pg_temp.payload('delivery') || '{"details":{"pickup_location":"Cafe"}}')$$,
    '22023',null,'Delivery requires both locations');
select throws_ok($$select public.save_my_request(pg_temp.payload() || '{"selected_helper_count":2}')$$,
    '22023',null,'The poster cannot supply a fake team');

insert into fixtures values ('job',public.save_my_request(pg_temp.payload())),
  ('event',public.save_my_request(pg_temp.payload('event_help') - 'people_needed')),
  ('study',public.save_my_request(pg_temp.payload('study_help') || '{"details":{}}'));
select is((select people_needed from public.requests where id=pg_temp.fixture('event')),1,
  'The two-step form defaults to one helper');
select ok((select room_location='Convocation Mall' and campus_id=(select id from public.campuses where slug='burnaby')
  from public.requests where id=pg_temp.fixture('study')),'Study help uses a plain location and profile campus');
select is(pg_temp.hold(),0::bigint,'Posting reserves nothing');
select throws_ok($$select public.save_my_request(pg_temp.payload() || '{"people_needed":4}',pg_temp.fixture('job'))$$,
  'P0002',null,'Increasing capacity rechecks the wallet');
select throws_ok($$update public.requests set people_needed=20 where id=pg_temp.fixture('job')$$,
  '42501',null,'Direct changes to the limit remain forbidden');

select pg_temp.login(2);
insert into fixtures values ('delivery',public.save_my_request((pg_temp.payload('delivery') - 'room_location') ||
    '{"details":{"pickup_location":"Cafe","dropoff_location":"Library"}}'));
select ok((select r.room_location='Cafe' and d.pickup_location='Cafe' and d.dropoff_location='Library'
  from public.requests r join public.delivery_request_details d on d.request_id=r.id
  where r.id=pg_temp.fixture('delivery')),'Delivery stores both stops and derives the starting location');
select is(public.save_my_request((pg_temp.payload('delivery') - 'people_needed') ||
  '{"item_size":"medium","details":{"pickup_location":"Cafe","dropoff_location":"Library"}}',pg_temp.fixture('delivery')),
  pg_temp.fixture('delivery'),'An older client can edit a declared request');
select is((select people_needed from public.requests where id=pg_temp.fixture('delivery')),2,
  'An older edit cannot silently remove a saved team limit');
insert into fixtures values ('legacy',public.save_my_request((pg_temp.payload('event_help') - 'people_needed') ||
    '{"item_size":"medium","is_urgent":true,"details":{"event_name":"Club Day","help_needed":"Photography"}}'));
select ok((select people_needed is null from public.requests where id=pg_temp.fixture('legacy')),
  'An earlier client posts under the original capacity rules');
select is(public.save_my_request(pg_temp.payload('event_help'),pg_temp.fixture('legacy')),pg_temp.fixture('legacy'),
  'A two-step edit can declare the limit on a legacy post');
select ok((select e.event_name='Club Day' and e.help_needed='Photography' and r.item_size='medium'
  and r.is_urgent and r.people_needed=2 from public.event_help_request_details e join public.requests r on e.request_id=r.id
  where r.id=pg_temp.fixture('legacy')),'A simplified edit preserves legacy event fields, size and urgency');
insert into fixtures values ('pickup',public.save_my_request((pg_temp.payload('pickup') - 'people_needed') ||
  '{"item_size":"large","details":{"pickup_location":"Shop","destination":"Library"}}'));
select is(public.save_my_request(pg_temp.payload('pickup') ||
  '{"details":{"pickup_location":"Shop","destination":"Gym"}}',pg_temp.fixture('pickup')),pg_temp.fixture('pickup'),
  'Older pickup posts remain editable using their original destination key');
reset role;
set constraints all immediate;
set constraints all deferred;

set local role authenticated;
select pg_temp.login(2);
select is((select people_needed from public.get_request_feed('other') where id=pg_temp.fixture('job')),2,
  'Other jobs and their team size appear in the category feed');
select throws_ok($$select public.save_my_request(pg_temp.payload(),pg_temp.fixture('job'))$$,
  '42501',null,'A viewer cannot edit another student''s team limit');
insert into fixtures values ('two',public.create_my_request_offer_for_terms(pg_temp.fixture('job'),1,30));
select pg_temp.login(3);
insert into fixtures values ('three',public.create_my_request_offer_for_terms(pg_temp.fixture('job'),1,30));
select pg_temp.login(1);
select throws_ok($$select public.decide_request_offer_for_round(pg_temp.fixture('two'),'accepted',1,30)$$,
  '23514',null,'An older single acceptance cannot close a multi-person team');
select is(pg_temp.hold(),0::bigint,'The legacy attempt left no reservation');
select is(public.change_request_team(pg_temp.fixture('job'),'add',1,30,0,pg_temp.fixture('two')),
  pg_temp.fixture('job'),'Confirm a first helper');
select is(public.change_request_team(pg_temp.fixture('job'),'add',1,30,1,pg_temp.fixture('three')),
  pg_temp.fixture('job'),'Confirm the second helper');
select is(pg_temp.hold(),60::bigint,'Reserve one share per confirmed student');
select throws_ok($$select public.save_my_request(pg_temp.payload('study_help'),pg_temp.fixture('study'))$$,
  'P0002',null,'The total is checked against available points after reservations');
select pg_temp.login(4);
select is((select selected_helper_count from public.get_request_feed('other') where id=pg_temp.fixture('job')),2,
  'Students can still discover a full team');
insert into fixtures values ('four',public.create_my_request_offer_for_terms(pg_temp.fixture('job'),1,30));
select pg_temp.login(1);
select throws_ok($$select public.change_request_team(pg_temp.fixture('job'),'add',1,30,2,pg_temp.fixture('four'))$$,
  '23514',null,'A third confirmation fails even when there is sufficient money');
select is(pg_temp.hold(),60::bigint,'An overbooking attempt cannot leak a reservation');
select is(public.change_request_team(pg_temp.fixture('job'),'replace',1,30,2,pg_temp.fixture('four'),pg_temp.fixture('two')),
  pg_temp.fixture('job'),'A new offer at capacity can replace an existing selection');
select is(pg_temp.hold(),60::bigint,'The replacement retains the current budget');
select is(public.change_request_team(pg_temp.fixture('job'),'complete',1,30,3),pg_temp.fixture('job'),
  'The poster can finish a full team');
select is((select balance-reserved from public.points_wallets where profile_id=pg_temp.student(1)),40::bigint,
  'After settlement the poster has spent exactly the displayed total');
reset role;
set constraints all immediate;
select * from finish();
rollback;
