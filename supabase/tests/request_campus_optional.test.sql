begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

create function pg_temp.student(i integer) returns uuid language sql as $$
  select ('c9a2ec35-b6d2-431e-9939-' || lpad(i::text,12,'0'))::uuid;
$$;
create function pg_temp.login(i integer) returns text language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.student(i)::text,true);
$$;
insert into auth.users(raw_app_meta_data,id,email,email_confirmed_at)
  select '{"provider":"email"}'::jsonb,pg_temp.student(i),'campus-optional-'||i||'@sfu.ca',now()
  from generate_series(1,3)i;
update public.profiles set display_name='Student Tester',major='Computing Science',year_of_study=2,
  campus_id=case when id=pg_temp.student(3) then (select id from public.campuses where slug='surrey') end
  where id in (select pg_temp.student(i) from generate_series(1,3)i);
select is((select count(*) from public.profiles where id in (pg_temp.student(1),pg_temp.student(2))
  and onboarding_completed_at is not null and campus_id is null),2::bigint,'Students can finish onboarding without campus');

create temp table fixtures(name text primary key,id uuid not null);
grant select,insert on fixtures to authenticated;
create function pg_temp.fixture(k text) returns uuid language sql as $$
  select id from fixtures where name=k;
$$;
create function pg_temp.payload(kind text) returns jsonb language sql as $$
  select jsonb_build_object('category',kind,'title','Club posters','description','Help with club posters',
    'room_location','Atrium','deadline_at',clock_timestamp()+interval '1 day','points',10,'people_needed',1,
    'details',case kind
      when 'delivery' then '{"pickup_location":"Copy shop","dropoff_location":"Atrium"}'::jsonb
      when 'pickup' then '{"pickup_location":"Cafe","destination":"Atrium"}'::jsonb
      else '{}'::jsonb end);
$$;

set local role authenticated;
select pg_temp.login(1);
select throws_ok($$select public.save_my_request(pg_temp.payload('delivery') ||
  '{"campus_id":"00000000-0000-0000-0000-000000000000"}')$$,'23503',null,'An unknown campus still fails the foreign key');
select throws_ok($$select public.save_my_request((pg_temp.payload('delivery') - 'people_needed') ||
  '{"item_size":"small"}')$$,'22023',null,'Legacy posts still require a campus');
select throws_ok($$select public.save_my_request(pg_temp.payload('delivery') ||
  '{"details":{"pickup_location":"Copy shop"}}')$$,'22023',null,'Delivery still requires a destination');
select throws_ok($$select public.save_my_request(pg_temp.payload('other') - 'room_location')$$,
  '22023',null,'A non-delivery task still requires a location');

insert into fixtures values
  ('delivery',public.save_my_request(pg_temp.payload('delivery') - 'room_location')),
  ('event_help',public.save_my_request(pg_temp.payload('event_help')));
select ok((select r.campus_id is null and r.room_location='Copy shop' and
  d.pickup_location='Copy shop' and d.dropoff_location='Atrium'
  from public.requests r join public.delivery_request_details d on d.request_id=r.id
  where r.id=pg_temp.fixture('delivery')),'A delivery with both stops needs no profile campus');
select is(public.save_my_request(pg_temp.payload('delivery') ||
  '{"details":{"pickup_location":"Copy shop","dropoff_location":"Library"}}',pg_temp.fixture('delivery')),
  pg_temp.fixture('delivery'),'The poster can edit the delivery without setting a campus');
select is((select dropoff_location from public.delivery_request_details where request_id=pg_temp.fixture('delivery')),
  'Library','The edited destination persists');

select pg_temp.login(2);
insert into fixtures values
  ('study_help',public.save_my_request(pg_temp.payload('study_help'))),
  ('other',public.save_my_request(pg_temp.payload('other')));
select is((select count(*) from public.requests where id in (select id from fixtures)
  and category in ('event_help','study_help','other') and campus_id is null and room_location='Atrium'),
  3::bigint,'Each single-location type keeps the entered location with no invented campus');

select pg_temp.login(3);
insert into fixtures values
  ('legacy',public.save_my_request((pg_temp.payload('pickup') - 'people_needed') ||
    '{"item_size":"small","is_urgent":true}'));
select ok((select campus_id=(select id from public.campuses where slug='surrey') and people_needed is null
  from public.requests where id=pg_temp.fixture('legacy')),'A supplied profile campus is retained on a legacy pickup');

reset role;
update public.profiles set campus_id=(select id from public.campuses where slug='burnaby')
  where id in (pg_temp.student(1),pg_temp.student(3));
set local role authenticated;
select pg_temp.login(1);
select is(public.save_my_request(pg_temp.payload('event_help'),pg_temp.fixture('event_help')),
  pg_temp.fixture('event_help'),'A change to the profile campus does not prevent editing');
select ok((select campus_id is null from public.requests where id=pg_temp.fixture('event_help')),
  'An edit keeps a previously unspecified campus');
select pg_temp.login(3);
select is(public.save_my_request(pg_temp.payload('pickup') || '{"is_urgent":true}',pg_temp.fixture('legacy')),
  pg_temp.fixture('legacy'),'A previous Pickup post stays editable');
select is((select campus_id from public.requests where id=pg_temp.fixture('legacy')),
  (select id from public.campuses where slug='surrey'),'An edit keeps the original campus instead of the new profile campus');

select pg_temp.login(2);
select results_eq($$select r.id from public.get_request_feed('delivery') r join fixtures f on f.id=r.id
    order by r.is_urgent desc,r.id$$,
  $$values (pg_temp.fixture('legacy')), (pg_temp.fixture('delivery'))$$,
  'Delivery includes both historical pickup and delivery with no unrelated categories');
select is((select id from public.get_request_feed('delivery',null,1,0)),pg_temp.fixture('legacy'),
  'An urgent historical pickup is in the first page');
select is((select id from public.get_request_feed('delivery',null,1,1)),pg_temp.fixture('delivery'),
  'The second page contains the delivery without repeating the pickup');
select is((select count(*) from public.get_request_feed('pickup') where id in (select id from fixtures)),
  1::bigint,'Older clients retain the exact pickup filter');
select is((select id from public.get_request_feed('delivery',(select id from public.campuses where slug='surrey'))
  where id in (select id from fixtures)),pg_temp.fixture('legacy'),'A campus filter excludes unspecified campuses');

reset role;
set constraints all immediate;
select * from finish();
rollback;
