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
select ok(not has_function_privilege('anon', p.oid, 'execute'), 'No anonymous access to '||p.proname)
  from pg_proc p where p.proname in ('request_contact_v2','get_request_contact_v2','offer_page_v5','get_request_offer_page_v5');

set local role authenticated;
select pg_temp.login(1);
insert into jobs values(pg_temp.post(),1);
select throws_ok($$select public.get_request_contact_v2(pg_temp.job(1),pg_temp.uid(2))$$,
  '42501',null,'The poster cannot check random profiles');
select pg_temp.login(3);
select is_empty($$select id from public.profiles where id=pg_temp.uid(1)$$,'The full poster profile stays hidden');
select is(public.get_request_contact_v2(pg_temp.job(1),pg_temp.uid(1)),
  public.get_request_contact(pg_temp.job(1),pg_temp.uid(1)) || '{"is_sfu_verified":true}'::jsonb,
  'The only extra field is the verified poster badge');
select public.create_my_request_offer_for_terms(pg_temp.job(1),1,10);
select pg_temp.login(2);
select public.create_my_request_offer_for_terms(pg_temp.job(1),1,10);
select is_empty($$select id from public.get_request_offer_page_v5(pg_temp.job(1))
  where offering_user_id<>auth.uid()$$,'A helper cannot look up another helper');
select pg_temp.login(4);
select is_empty($$select id from public.get_request_offer_page_v5(pg_temp.job(1))$$,
  'A reader cannot list offers');
select pg_temp.login(1);
select is((select helper_is_sfu_verified from public.get_request_offer_page_v5(pg_temp.job(1)) where offering_user_id=pg_temp.uid(2)),
  true,'Poster sees verified helper');
select is((select helper_is_sfu_verified from public.get_request_offer_page_v5(pg_temp.job(1)) where offering_user_id=pg_temp.uid(3)),
  false,'Poster sees unverified helper');
select is((select jsonb_agg(to_jsonb(o)-'helper_is_sfu_verified') from public.get_request_offer_page_v5(pg_temp.job(1)) o),
  (select jsonb_agg(to_jsonb(o)) from public.get_request_offer_page_v4(pg_temp.job(1)) o),
  'No extra private fields or change to the offer order');
select is((select id from public.get_request_offer_page_v5(pg_temp.job(1),1,1)),
  (select id from public.get_request_offer_page_v4(pg_temp.job(1),1,1)), 'Pagination is unchanged');

-- Simulate a later authoritative badge change in the disposable fixture.
reset role;
update public.profiles set is_sfu_verified=false where id=pg_temp.uid(1);
set local role authenticated;
select pg_temp.login(3);
select is(public.get_request_contact_v2(pg_temp.job(1),pg_temp.uid(1))->'is_sfu_verified',
  'false'::jsonb,'A poster without a badge is explicitly unverified');
select public.set_student_block(pg_temp.uid(1),true,0);
select throws_ok($$select public.get_request_contact_v2(pg_temp.job(1),pg_temp.uid(1))$$,
  '42501',null,'A blocked contact cannot be read to infer a badge');
select pg_temp.login(1);
select is_empty($$select helper_is_sfu_verified from public.get_request_offer_page_v5(pg_temp.job(1))
  where offering_user_id=pg_temp.uid(3)$$,'A blocked offer does not leak a badge');
select * from finish();
rollback;
