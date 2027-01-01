begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function pg_temp.uid(i integer) returns uuid language sql as $$
  select ('fc431011-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid;
$$;
create function pg_temp.login(i integer) returns text language sql as $$
  select set_config('request.jwt.claim.sub',pg_temp.uid(i)::text,true);
$$;
insert into auth.users(id, email, email_confirmed_at, raw_app_meta_data)
  select pg_temp.uid(i), 'request-badge-'||i||case when i in (1,2) then '@sfu.ca' else '@example.org' end,
    now(), '{"provider":"email"}'::jsonb from generate_series(1,4)i;
update public.profiles set display_name='Request fixture', major='Biology', is_discoverable=false
  where id in (select pg_temp.uid(i) from generate_series(1,4)i);

create temp table jobs(id uuid, poster integer);
grant all on jobs to authenticated;
create function pg_temp.job(i integer) returns uuid language sql as $$ select id from jobs where poster=i; $$;
create function pg_temp.post() returns uuid language sql as $$
  select public.save_my_request(jsonb_build_object(
    'category','delivery','title','Move club posters','description','Bring the posters to the club table.',
    'campus_id',(select id from public.campuses where slug='burnaby'),'room_location','Library',
    'deadline_at',clock_timestamp()+interval '1 day','points',10,'item_size','small',
    'details','{"pickup_location":"Cafe","dropoff_location":"Library"}'::jsonb));
$$;
select ok(has_function_privilege('authenticated', p.oid, 'execute')
    and not has_function_privilege('anon', p.oid, 'execute')
    and not has_function_privilege('service_role', p.oid, 'execute'),
    'Only authenticated clients can call '||p.proname)
  from pg_proc p where p.proname in ('request_contact_v2','get_request_contact_v2','get_request_contact_v3',
    'offer_page_v5','get_request_offer_page_v5','get_request_offer_page_v6',
    'submit_offer_with_notice','submit_my_request_offer_with_notice');
select ok(not has_table_privilege('authenticated','request_private.offer_badge_notices','select,insert,update,delete'),
  'Students cannot read or grant a disclosure on their own');
select ok(not has_table_privilege('authenticated','request_private.noticed_offer_badges','select'),
  'No direct lookup of badges');

set local role authenticated;
select pg_temp.login(1);
insert into jobs values(pg_temp.post(),1);
insert into jobs values(pg_temp.post(),10);
select throws_ok($$select public.get_request_contact_v2(pg_temp.job(1),pg_temp.uid(2))$$,
  '42501',null,'The poster cannot check random profiles');
select pg_temp.login(3);
select is_empty($$select id from public.profiles where id=pg_temp.uid(1)$$,'The full poster profile stays hidden');
select is(public.get_request_contact_v2(pg_temp.job(1),pg_temp.uid(1)),
  public.get_request_contact(pg_temp.job(1),pg_temp.uid(1)) || '{"is_sfu_verified":true}'::jsonb,
  'The only extra field is the verified poster badge');
select is(public.get_request_contact_v3(pg_temp.job(1),pg_temp.uid(1)),
  public.get_request_contact_v2(pg_temp.job(1),pg_temp.uid(1)),
  'The notice-aware contact endpoint keeps the poster badge');
select public.submit_my_request_offer_with_notice('create',pg_temp.job(1),1,10);
select pg_temp.login(2);
select public.submit_my_request_offer_with_notice('create',pg_temp.job(1),1,10);
select public.create_my_request_offer_for_terms(pg_temp.job(10),1,10);
select is_empty($$select id from public.get_request_offer_page_v5(pg_temp.job(1))
  where offering_user_id<>auth.uid()$$,'A helper cannot look up another helper');
select pg_temp.login(4);
select is_empty($$select id from public.get_request_offer_page_v5(pg_temp.job(1))$$,
  'A reader cannot list offers');
select pg_temp.login(1);
select is((select helper_is_sfu_verified from public.get_request_offer_page_v5(pg_temp.job(1)) where offering_user_id=pg_temp.uid(2)),
  true,'Poster sees verified helper');
select is((select helper_is_sfu_verified from public.get_request_offer_page_v5(pg_temp.job(10)) where offering_user_id=pg_temp.uid(2)),
  null::boolean,'One disclosure does not cover the same helper on another request by the same poster');
select is(public.get_request_contact_v2(pg_temp.job(10),pg_temp.uid(2))->'is_sfu_verified',
  'null'::jsonb,'Direct contacts also scope the notice to one request');
select is((select helper_is_sfu_verified from public.get_request_offer_page_v5(pg_temp.job(1)) where offering_user_id=pg_temp.uid(3)),
  false,'Poster sees unverified helper');
select is((select jsonb_agg(to_jsonb(o)-'helper_is_sfu_verified') from public.get_request_offer_page_v5(pg_temp.job(1)) o),
  (select jsonb_agg(to_jsonb(o)) from public.get_request_offer_page_v4(pg_temp.job(1)) o),
  'No extra private fields or change to the offer order');
select is((select id from public.get_request_offer_page_v5(pg_temp.job(1),1,1)),
  (select id from public.get_request_offer_page_v4(pg_temp.job(1),1,1)), 'Pagination is unchanged');

-- Legacy clients and new clients can both send offers on the same request.
select pg_temp.login(4);
create temp table actions(k text primary key, id uuid);
create function pg_temp.action(k text) returns uuid language sql as $$
  select id from actions a where a.k=$1;
$$;
insert into actions values ('old', public.create_my_request_offer_for_terms(pg_temp.job(1),1,10));
select is(public.submit_my_request_offer_with_notice('create',pg_temp.job(1),1,10), pg_temp.action('old'),
  'A duplicate create returns the existing action');
select is(public.submit_my_request_offer_with_notice('renew',pg_temp.action('old'),1,10), pg_temp.action('old'),
  'A same-round renewal is also a no-op');
select pg_temp.login(1);
select is((select helper_is_sfu_verified from public.get_request_offer_page_v5(pg_temp.job(1)) where offering_user_id=pg_temp.uid(4)),
  null::boolean,'Legacy offers and duplicate submissions do not opt in');
select is(public.get_request_contact_v2(pg_temp.job(1),pg_temp.uid(4))->'is_sfu_verified',
  'null'::jsonb,'The request contact cannot reveal a legacy helper badge either');
select is(public.get_request_contact_v2(pg_temp.job(1),pg_temp.uid(2))->'is_sfu_verified',
  'true'::jsonb,'A helper who submitted with notice can show their badge on the same request');
select is(public.get_request_contact_v3(pg_temp.job(1),pg_temp.uid(4))->'is_sfu_verified',
  'null'::jsonb,'The new contact reader withholds the badge for a legacy submission');
select is(public.get_request_contact_v3(pg_temp.job(1),pg_temp.uid(2))->'is_sfu_verified',
  'true'::jsonb,'The new contact reader shows a disclosed helper badge');
select is((select jsonb_agg(to_jsonb(o)) from public.get_request_offer_page_v6(pg_temp.job(1)) o),
  (select jsonb_agg(to_jsonb(o)) from public.get_request_offer_page_v5(pg_temp.job(1)) o),
  'The new endpoint matches the corrected list with both disclosed and legacy offers');
select throws_ok($$select public.submit_my_request_offer_with_notice('reoffer',pg_temp.action('old'),1,10)$$,
  '42501',null,'A poster cannot opt a helper in');
select pg_temp.login(4);
select public.decide_request_offer_for_round(pg_temp.action('old'),'withdrawn',1,10);
select throws_ok($$select public.submit_my_request_offer_with_notice('reoffer',pg_temp.action('old'),1,20)$$,
  '22023',null,'Stale terms still block an offer');
insert into actions values ('new',public.submit_my_request_offer_with_notice('reoffer',pg_temp.action('old'),1,10));
select pg_temp.login(1);
select is(public.get_request_contact_v2(pg_temp.job(1),pg_temp.uid(4))->'is_sfu_verified',
  'false'::jsonb,'A new re-offer with notice can show an explicit unverified status');
select pg_temp.login(4);
select public.decide_request_offer_for_round(pg_temp.action('new'),'withdrawn',1,10);
insert into actions values ('legacy',public.reoffer_my_withdrawn_offer_for_terms(pg_temp.action('new'),1,10));
select pg_temp.login(1);
select is((select helper_is_sfu_verified from public.get_request_offer_page_v5(pg_temp.job(1)) where offering_user_id=pg_temp.uid(4)),
  null::boolean,'An older client cannot reuse a prior disclosure in the same round');
select is(public.get_request_contact_v2(pg_temp.job(1),pg_temp.uid(4))->'is_sfu_verified',
  'null'::jsonb,'Direct contacts also match the current action ID');

insert into actions select 'initial-2',id from public.get_request_offer_page_v5(pg_temp.job(1))
  where offering_user_id=pg_temp.uid(2);
select public.reopen_my_request(pg_temp.job(1),1,clock_timestamp()+interval '2 days');
select pg_temp.login(2);
select public.renew_my_request_offer_for_terms(pg_temp.action('initial-2'),2,10);
select pg_temp.login(4);
select public.submit_my_request_offer_with_notice('renew',pg_temp.action('legacy'),2,10);
select pg_temp.login(1);
select is((select helper_is_sfu_verified from public.get_request_offer_page_v5(pg_temp.job(1)) where offering_user_id=pg_temp.uid(2)),
  null::boolean,'An earlier notice does not carry into a new round on a legacy client');
select is(public.get_request_contact_v2(pg_temp.job(1),pg_temp.uid(2))->'is_sfu_verified',
  'null'::jsonb,'Contacts require the current offer round as well');
select is((select helper_is_sfu_verified from public.get_request_offer_page_v5(pg_temp.job(1)) where offering_user_id=pg_temp.uid(4)),
  false,'A disclosed renewal binds the notice to the current round');

-- Simulate a later authoritative badge change in the disposable fixture.
reset role;
update public.profiles set is_sfu_verified=false where id=pg_temp.uid(1);
set local role authenticated;
select pg_temp.login(3);
select is(public.get_request_contact_v2(pg_temp.job(1),pg_temp.uid(1))->'is_sfu_verified',
  'false'::jsonb,'A poster without a badge is explicitly unverified');
select public.set_student_block(pg_temp.uid(1),true,0);
select throws_ok($$select public.submit_my_request_offer_with_notice('create',pg_temp.job(10),1,10)$$,
  '42501',null,'A disclosure cannot bypass a student block to make a new offer');
select throws_ok($$select public.get_request_contact_v2(pg_temp.job(1),pg_temp.uid(1))$$,
  '42501',null,'A blocked contact cannot be read to infer a badge');
select throws_ok($$select public.get_request_contact_v3(pg_temp.job(1),pg_temp.uid(1))$$,
  '42501',null,'The new contact endpoint also denies a blocked contact');
select pg_temp.login(1);
select is_empty($$select helper_is_sfu_verified from public.get_request_offer_page_v5(pg_temp.job(1))
  where offering_user_id=pg_temp.uid(3)$$,'A blocked offer does not leak a badge');
select is_empty($$select helper_is_sfu_verified from public.get_request_offer_page_v6(pg_temp.job(1))
  where offering_user_id=pg_temp.uid(3)$$,'The new endpoint excludes blocked offers');
select * from finish();
rollback;
