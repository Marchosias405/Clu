begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

-- The request round describes the terms everyone sees. Each assignment has its
-- own immutable reservation round for payments, conversations and ratings.
create function pg_temp.student(i integer) returns uuid language sql as $$
  select ('bc9af263-0c2d-4502-9e33-' || lpad(i::text,12,'0'))::uuid;
$$;
create function pg_temp.login(i integer) returns text language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.student(i)::text,true);
$$;
insert into auth.users(raw_app_meta_data,id,email,email_confirmed_at)
  select '{"provider":"email"}'::jsonb,pg_temp.student(i),'team-test-'||i||'@sfu.ca',now()
  from generate_series(1,6)i;
update public.profiles set display_name='Team Tester',major='Computing Science',year_of_study=2,
  campus_id=(select id from public.campuses where slug='burnaby')
  where id in (select pg_temp.student(i) from generate_series(1,6)i);

create temp table fixtures(name text primary key, id uuid not null);
grant all on fixtures to authenticated;
create function pg_temp.fixture(k text) returns uuid language sql as $$
  select id from fixtures where name=k;
$$;
create function pg_temp.team(action text, revision integer, helper text default null,
  replaced text default null, job text default 'job', reward integer default 40, terms integer default 1)
returns uuid language sql as $$
  select public.change_request_team(pg_temp.fixture(job),action,terms,reward,revision,
    pg_temp.fixture(helper),pg_temp.fixture(replaced));
$$;
create function pg_temp.hold() returns bigint language sql as $$
  select reserved from public.points_wallets where profile_id=pg_temp.student(1);
$$;
create function pg_temp.current_offer(i integer) returns uuid language sql as $$
  select id from public.get_request_offer_page_v4(pg_temp.fixture('job'))
  where offering_user_id=pg_temp.student(i) and status='pending';
$$;
create function pg_temp.settled_round(i integer) returns integer language sql as $$
  select offer_round from public.request_point_reservations
  where request_id=pg_temp.fixture('job') and helper_id=pg_temp.student(i) and status='settled';
$$;

set local role anon;
select throws_ok($$select public.change_request_team(null,'complete',1,40,1)$$,
  '42501',null,'Anonymous clients cannot make team decisions');
reset role;
set local role authenticated;
select pg_temp.login(1);
insert into fixtures select k,public.save_my_request(jsonb_build_object(
  'category','delivery','title','Deliver club posters','description','Take two poster tubes to the club table.',
  'campus_id',(select id from public.campuses where slug='burnaby'),'room_location','Library',
  'deadline_at',clock_timestamp()+interval '1 day','points',cost,'item_size','small',
  'details','{"pickup_location":"Cafe","dropoff_location":"Library"}'::jsonb))
  from (values ('job',40),('cancel',10),('last',10)) t(k,cost);
select pg_temp.login(2);
insert into fixtures select k,public.create_my_request_offer_for_terms(pg_temp.fixture(job),1,reward)
  from (values ('two','job',40),('cancel2','cancel',10),('last2','last',10)) t(k,job,reward);
select pg_temp.login(3);
insert into fixtures select 'three',public.create_my_request_offer_for_terms(pg_temp.fixture('job'),1,40);
insert into fixtures select 'cancel3',public.create_my_request_offer_for_terms(pg_temp.fixture('cancel'),1,10);
select throws_ok($$select pg_temp.team('add',0,'three')$$,'42501',null,'A helper cannot select themselves');

select pg_temp.login(1);
select throws_ok($$select pg_temp.team('add',0,'two',reward=>30)$$,'22023',null,'Reject stale points');
select throws_ok($$select pg_temp.team('add',0,'two',terms=>2)$$,'22023',null,'Reject a stale round');
select is(pg_temp.hold(),0::bigint,'Invalid selections reserve nothing');
select is(pg_temp.team('add',0,'two'),pg_temp.fixture('job'),'Choose the first helper');
select is(pg_temp.hold(),40::bigint,'The first helper reserves one reward');
select ok((select status='accepted' and offer_round=1 and team_revision=1
  from public.requests where id=pg_temp.fixture('job')),'First selection starts a team without changing its terms');
select is(pg_temp.current_offer(3),pg_temp.fixture('three'),'Earlier offers remain pending');
select is((select pending_count from public.my_pending_offer_counts(array[pg_temp.fixture('job')])),1,
  'My requests shows only active, unselected offers');
select throws_ok($$select pg_temp.team('add',0,'three')$$,'22023',null,'Stale decisions cannot add another helper');
select throws_ok($$select public.complete_my_request(pg_temp.fixture('job'),1)$$,'22023',null,
  'Legacy completion cannot pay a single team member');
select throws_ok($$select public.cancel_my_request_for_round(pg_temp.fixture('job'),1,'accepted')$$,
  '22023',null,'Legacy cancellation cannot strand a team reservation');

-- Student four has no offer or prior assignment, and neither profile opted
-- into discovery. Their only access here is the still-live request.
select pg_temp.login(4);
select is((select count(*) from public.requests where id=pg_temp.fixture('job')),1::bigint,
  'A live team stays visible to an eligible student');
select is((select count(*) from public.get_request_feed('delivery') where id=pg_temp.fixture('job')),1::bigint,
  'The public request feed keeps a team open for new offers');
select is((public.get_request_contact(pg_temp.fixture('job'),pg_temp.student(1))->>'profile_id')::uuid,
  pg_temp.student(1),'A new student can contact the poster before offering');
select throws_ok($$select public.get_request_contact(pg_temp.fixture('job'),pg_temp.student(2))$$,
  '42501',null,'A public request does not provide a contact path to other helpers');
select is((select count(*) from public.my_pending_offer_counts(array[pg_temp.fixture('job')])),0::bigint,
  'The public request does not reveal the private offer count');
select is((public.get_profile_rating_summary(pg_temp.student(1),pg_temp.fixture('job'))->>'rating_count')::int,
  0,'A new student can see the poster rating before making an offer');
select throws_ok($$select public.get_profile_rating_summary(pg_temp.student(2),pg_temp.fixture('job'))$$,
  '42501',null,'An open team does not expose another helper to a new student');
insert into fixtures select 'four',public.create_my_request_offer_for_terms(pg_temp.fixture('job'),1,40);
select is(public.create_my_request_offer_for_terms(pg_temp.fixture('job'),1,40),pg_temp.fixture('four'),
  'Retry after the first selection creates no duplicate offers');
select is((select count(*) from public.get_request_offer_page_v4(pg_temp.fixture('job'))),1::bigint,
  'Helpers see only their own offer');
select pg_temp.login(6);
insert into fixtures select 'decline',public.create_my_request_offer_for_terms(pg_temp.fixture('job'),1,40);
select pg_temp.login(1);
select public.decide_request_offer_for_round(pg_temp.fixture('decline'),'rejected',1,40);
select pg_temp.login(6);
select is((select event_type from public.notifications where request_id=pg_temp.fixture('job')
  and recipient_id=pg_temp.student(6)),'offer_rejected','An explicit team decline is not another selection');
select pg_temp.login(5);
insert into fixtures select 'five',public.create_my_request_offer_for_terms(pg_temp.fixture('job'),1,40);
select public.decide_request_offer_for_round(pg_temp.fixture('five'),'withdrawn',1,40);
insert into fixtures select 'again',public.reoffer_my_withdrawn_offer_for_terms(pg_temp.fixture('five'),1,40);
select isnt(pg_temp.fixture('again'),pg_temp.fixture('five'),'A helper can withdraw and reoffer while a team is active');

select pg_temp.login(1);
select is(pg_temp.team('add',1,'three'),pg_temp.fixture('job'),'Add a second helper on the same terms');
select is(pg_temp.hold(),80::bigint,'Two helpers reserve two rewards');
select is((select selected_helper_count from public.requests where id=pg_temp.fixture('job')),2,
  'A public count reports the number selected');
select is((select count(*) from public.get_request_offer_page_v4(pg_temp.fixture('job'))
  where status='accepted' and offer_round=1),2::bigint,'Both selected students appear on the same public round');
select throws_ok($$select pg_temp.team('add',2,'four')$$,'P0002',null,'A third reward would exceed available funds');
select is(pg_temp.hold(),80::bigint,'A failed addition leaves both holds intact');
select is(pg_temp.team('replace',2,'four','two'),pg_temp.fixture('job'),
  'A replacement reuses the budget even when a third reward is unaffordable');
select is(pg_temp.hold(),80::bigint,'Replacing one helper does not increase the hold');
insert into fixtures select 'returned',pg_temp.current_offer(2);
select isnt(pg_temp.fixture('returned'),pg_temp.fixture('two'),'Replaced helper returns to offers with a new action ID');
select throws_ok($$select pg_temp.team('add',3,'two')$$,'22023',null,
  'A new revision cannot revive the obsolete action ID');
select is(pg_temp.team('remove',3,'three'),pg_temp.fixture('job'),'Move a selected student back to offers');
select is(pg_temp.hold(),40::bigint,'Removing one selected helper releases only their reward');
insert into fixtures select 'removed',pg_temp.current_offer(3);
select isnt(pg_temp.fixture('removed'),pg_temp.fixture('three'),'A removed helper must be selected through the current offer');
select is(pg_temp.team('add',4,'returned'),pg_temp.fixture('job'),'A former helper can be chosen again');
select throws_ok($$select pg_temp.team('add',4,'returned')$$,'22023',null,
  'A retried selection cannot repeat the transition');
select pg_temp.login(2);
select is((select count(*) from public.notifications where request_id=pg_temp.fixture('job')
  and recipient_id=pg_temp.student(2) and event_type='offer_accepted'),2::bigint,
  'A helper receives one notice for each selection and none for the retry');
select pg_temp.login(3);
select throws_ok($$select pg_temp.team('leave',5,'returned')$$,'42501',null,'A student cannot withdraw another helper');
select pg_temp.login(2);
select is(pg_temp.team('leave',5,'returned'),pg_temp.fixture('job'),'A helper may leave without cancelling the job');
select is((select status from public.request_offers where request_id=pg_temp.fixture('job')
  and offering_user_id=pg_temp.student(2)),'withdrawn','Leaving is a withdrawal, not a pending offer');
select pg_temp.login(1);
select is(pg_temp.hold(),40::bigint,'Only the remaining helper is funded');
select is(pg_temp.team('add',6,'removed'),pg_temp.fixture('job'),'A removed helper can be selected again');
select throws_ok($$select pg_temp.team('complete',6)$$,'22023',null,'A stale confirmation cannot settle a changed team');
select is(pg_temp.team('complete',7),pg_temp.fixture('job'),'Confirm completion for the current team');
select throws_ok($$select pg_temp.team('complete',7)$$,'22023',null,
  'A duplicate confirmation cannot debit the poster again');
select is(pg_temp.hold(),0::bigint,'Completion clears all reservations');
select is((select balance from public.points_wallets where profile_id=pg_temp.student(1)),20::bigint,
  'The poster pays exactly two rewards');
select is((select count(distinct offer_round) from public.request_point_reservations
  where request_id=pg_temp.fixture('job') and status='settled' and helper_id in (pg_temp.student(3),pg_temp.student(4))),
  2::bigint,'Each final helper gets a separate settlement round');
select is((select count(*) from public.get_my_request_rating_contexts(pg_temp.fixture('job'),50,0) c
  where c->>'outcome'='completed'),2::bigint,'Both settled assignments can be rated independently');
select is((select count(*) from public.get_my_request_rating_contexts(pg_temp.fixture('job'),50,0) c
  join public.request_point_reservations r on r.request_id=pg_temp.fixture('job')
    and r.offer_round=(c->>'offer_round')::integer where r.returned_to_pool),0::bigint,
  'Moving helpers back to offers does not mint extra ratings');
select is(public.submit_individual_request_rating(pg_temp.fixture('job'),pg_temp.settled_round(3),5),
  pg_temp.fixture('job'),'Poster rates the first settled assignment');
select is(public.submit_individual_request_rating(pg_temp.fixture('job'),pg_temp.settled_round(4),4),
  pg_temp.fixture('job'),'Poster rates the second settled assignment');
select pg_temp.login(3);
select is(public.submit_individual_request_rating(pg_temp.fixture('job'),pg_temp.settled_round(3),5),
  pg_temp.fixture('job'),'First helper rates the poster');
select pg_temp.login(4);
select is(public.submit_individual_request_rating(pg_temp.fixture('job'),pg_temp.settled_round(4),3),
  pg_temp.fixture('job'),'Second helper rates the poster');
select pg_temp.login(1);
select is((public.get_profile_rating_summary(pg_temp.student(1))->>'rater_count')::int,2,
  'The poster has two distinct raters');
reset role;
select is((select count(*) from public.notifications where request_id=pg_temp.fixture('job')
  and recipient_id in (pg_temp.student(2),pg_temp.student(3)) and event_type='request_reopened'
  and title='Your selection changed' and body like '%back on the list'),2::bigint,
  'Replace and remove tell helpers their offers are already pending without asking them to reoffer');
select is((select body from public.notifications where request_id=pg_temp.fixture('job')
  and recipient_id=pg_temp.student(5) and event_type='offer_rejected'),
  'The poster completed this request with other helpers','A pending helper is not sent back to closed details');
select is((select count(*) from public.points_ledger where request_id=pg_temp.fixture('job')),4::bigint,
  'Exactly one debit and credit pair per final helper');
select is((select count(*) from public.notifications where request_id=pg_temp.fixture('job')
  and event_type='request_completed' and recipient_id in (pg_temp.student(3),pg_temp.student(4))),2::bigint,
  'Only the two final helpers get completion notices');
select is((select count(*) from public.notifications where request_id=pg_temp.fixture('job')
  and event_type='request_completed' and recipient_id not in (pg_temp.student(3),pg_temp.student(4))),0::bigint,
  'Former and pending helpers do not receive a completion notice');
select is((select sum(amount) from public.points_ledger where request_id=pg_temp.fixture('job')),0::numeric,
  'Ledger entries balance');
select is((select count(*) from public.points_wallets where profile_id in (pg_temp.student(3),pg_temp.student(4))
  and balance=140),2::bigint,'Both selected helpers receive the full reward');
select is((select balance from public.points_wallets where profile_id=pg_temp.student(2)),100::bigint,
  'A helper who left receives no payment');

set local role authenticated;
select pg_temp.login(1);
select pg_temp.team('add',0,'cancel2',null,'cancel',10);
select pg_temp.team('add',1,'cancel3',null,'cancel',10);
select is(pg_temp.hold(),20::bigint,'All remaining available points can be reserved');
select is(pg_temp.team('cancel',2,null,null,'cancel',10),pg_temp.fixture('cancel'),'Cancel the whole team');
select is(pg_temp.hold(),0::bigint,'Cancellation releases all rewards');
select is((select balance from public.points_wallets where profile_id=pg_temp.student(1)),20::bigint,
  'Cancellation transfers nothing');
select pg_temp.team('add',0,'last2',null,'last',10);
select pg_temp.team('remove',1,'last2',null,'last',10);
select ok((select status='open' and offer_round=2 and team_revision is null
  from public.requests where id=pg_temp.fixture('last')),'Removing the last helper opens a fresh round');
select is(pg_temp.hold(),0::bigint,'No outstanding hold on an empty team');
select throws_ok($$select pg_temp.team('add',0,'last2',null,'last',10)$$,'22023',null,
  'A stale decision cannot reclaim work on fresh terms');
insert into fixtures select 'latest',id from public.get_request_offer_page_v4(pg_temp.fixture('last'))
  where status='pending' and offer_round=2 and offering_user_id=pg_temp.student(2);
select pg_temp.team('add',0,'latest',null,'last',10,2);
reset role;
update public.requests set deadline_at=clock_timestamp()-interval '1 minute' where id=pg_temp.fixture('last');
set local role authenticated;
select pg_temp.login(6);
select is((select count(*) from public.requests where id=pg_temp.fixture('last')),0::bigint,
  'The public team disappears once the server deadline expires');
select throws_ok($$select public.create_my_request_offer_for_terms(pg_temp.fixture('last'),2,10)$$,
  '22023',null,'A server deadline blocks new offers even when the team has an active helper');
select pg_temp.login(2);
select pg_temp.team('leave',1,'latest',null,'last',10,2);
select pg_temp.login(1);
select ok((select status='expired' and team_revision is null from public.requests where id=pg_temp.fixture('last')),
  'A last helper leaving after expiry does not reopen the job');
select is(pg_temp.hold(),0::bigint,'Last helper departure after expiry releases the hold');
insert into fixtures select 'moderate',public.save_my_request(jsonb_build_object(
  'category','delivery','title','Deliver extra posters','description','Take two tubes to the club table.',
  'campus_id',(select id from public.campuses where slug='burnaby'),'room_location','Library',
  'deadline_at',clock_timestamp()+interval '1 day','points',10,'item_size','small',
  'details','{"pickup_location":"Cafe","dropoff_location":"Library"}'::jsonb));
select pg_temp.login(2);
insert into fixtures select 'mod2',public.create_my_request_offer_for_terms(pg_temp.fixture('moderate'),1,10);
select pg_temp.login(3);
insert into fixtures select 'mod3',public.create_my_request_offer_for_terms(pg_temp.fixture('moderate'),1,10);
select pg_temp.login(1);
select pg_temp.team('add',0,'mod2',null,'moderate',10);
select pg_temp.team('add',1,'mod3',null,'moderate',10);
select is(pg_temp.hold(),20::bigint,'Both team reservations are held before moderation');
select throws_ok($$select safety_private.remove_request(pg_temp.fixture('moderate'))$$,
  '42501',null,'The poster has no access to the internal moderation action');
reset role;
select safety_private.remove_request(pg_temp.fixture('moderate'));
select is(pg_temp.hold(),0::bigint,'Moderation removal releases the entire team balance');
select is((select count(*) from public.request_point_reservations where request_id=pg_temp.fixture('moderate')
  and status='released'),2::bigint,'Moderation leaves both assignments released');
select is((select count(*) from public.points_ledger where request_id=pg_temp.fixture('moderate')),0::bigint,
  'Moderation removal does not transfer points');
-- Removing the last selected helper after expiry should emit just the
-- eventual expiry event, not a misleading interim selection change.
set local role authenticated;
select pg_temp.login(1);
insert into fixtures select 'deadline',public.save_my_request(jsonb_build_object(
  'category','delivery','title','Deliver club fliers','description','Take the fliers to the club table.',
  'campus_id',(select id from public.campuses where slug='burnaby'),'room_location','Library',
  'deadline_at',clock_timestamp()+interval '1 day','points',10,'item_size','small',
  'details','{"pickup_location":"Cafe","dropoff_location":"Library"}'::jsonb));
select pg_temp.login(2);
insert into fixtures select 'deadline2',public.create_my_request_offer_for_terms(pg_temp.fixture('deadline'),1,10);
select pg_temp.login(1);
select pg_temp.team('add',0,'deadline2',null,'deadline',10);
reset role;
update public.requests set deadline_at=clock_timestamp()-interval '1 minute' where id=pg_temp.fixture('deadline');
set local role authenticated;
select pg_temp.login(1);
select pg_temp.team('remove',1,'deadline2',null,'deadline',10);
select pg_temp.login(2);
select is((select event_type from public.notifications where request_id=pg_temp.fixture('deadline')
  and recipient_id=pg_temp.student(2) and event_type<>'offer_accepted'),'request_expired',
  'Removing the last helper after expiry produces exactly one expiry notice');
reset role;
set constraints all immediate;
select * from finish();
rollback;
