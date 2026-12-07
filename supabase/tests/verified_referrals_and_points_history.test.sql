begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

insert into auth.users(raw_app_meta_data,id,email,email_confirmed_at) values
  ('{"provider":"email"}'::jsonb, '4d3a0000-0000-4000-8000-000000000001','clu-inviter@sfu.ca',now());
set local role authenticated;
select set_config('request.jwt.claim.sub','4d3a0000-0000-4000-8000-000000000001',true);
select set_config('test.invite',public.get_my_referral_code(),true);
select is(public.get_my_referral_code(),current_setting('test.invite'),'the invite code is stable');
reset role;
select ok(not has_table_privilege('authenticated','points_private.pending_referrals','insert'),'clients cannot attribute a referral directly');

insert into auth.users(raw_app_meta_data,id,email,raw_user_meta_data) values
  ('{"provider":"email"}'::jsonb, '4d3a0000-0000-4000-8000-000000000002','clu-newcomer@sfu.ca',jsonb_build_object('clu_referral_code',current_setting('test.invite')));
set local role authenticated;
select set_config('request.jwt.claim.sub','4d3a0000-0000-4000-8000-000000000002',true);
select throws_ok($$select public.get_my_referral_code()$$, '42501', null, 'an unverified account cannot invite students');
reset role;
select throws_ok($$insert into auth.users(raw_app_meta_data,id,email,raw_user_meta_data) values
  ('{"provider":"email"}'::jsonb, '4d3a0000-0000-4000-8000-000000000099','clu-invalid@sfu.ca','{"clu_referral_code":"INVALID"}')$$,
  '22023', null, 'an invalid code cannot create a misleading attribution');
select is((select balance from public.points_wallets where profile_id='4d3a0000-0000-4000-8000-000000000001'),100::bigint,'signup alone earns no reward');
update auth.users set email_confirmed_at=now() where id='4d3a0000-0000-4000-8000-000000000002';
update auth.users set email_confirmed_at=clock_timestamp() where id='4d3a0000-0000-4000-8000-000000000002';
select is((select balance from public.points_wallets where profile_id='4d3a0000-0000-4000-8000-000000000001'),150::bigint,'verification and retries credit the inviter exactly once');
select is((select balance from public.points_wallets where profile_id='4d3a0000-0000-4000-8000-000000000002'),100::bigint,'the newcomer receives only the usual welcome grant');
select is((select count(*) from points_private.pending_referrals where newcomer_id='4d3a0000-0000-4000-8000-000000000002'),0::bigint,'settlement removes the pending identity link');

insert into auth.users(raw_app_meta_data,id,email,email_confirmed_at,raw_user_meta_data) values
  ('{"provider":"email"}'::jsonb, '4d3a0000-0000-4000-8000-000000000003','clu-immediate@sfu.ca',now(),jsonb_build_object('clu_referral_code',current_setting('test.invite')));
select is((select balance from public.points_wallets where profile_id='4d3a0000-0000-4000-8000-000000000001'),200::bigint,'already-confirmed signup captures attribution before wallet creation');
insert into auth.users(raw_app_meta_data,id,email) values
  ('{"provider":"email"}'::jsonb, '4d3a0000-0000-4000-8000-000000000004','clu-late@sfu.ca');
update auth.users set raw_user_meta_data=jsonb_build_object('clu_referral_code',current_setting('test.invite')),email_confirmed_at=now()
  where id='4d3a0000-0000-4000-8000-000000000004';
select is((select balance from public.points_wallets where profile_id='4d3a0000-0000-4000-8000-000000000001'),200::bigint,'later user metadata edits cannot add an inviter');
insert into points_private.starter_grant_claims(email_fingerprint) values(points_private.email_fingerprint('clu-returning@sfu.ca'));
insert into auth.users(raw_app_meta_data,id,email,email_confirmed_at,raw_user_meta_data) values
  ('{"provider":"email"}'::jsonb, '4d3a0000-0000-4000-8000-000000000005','clu-returning@sfu.ca',now(),jsonb_build_object('clu_referral_code',current_setting('test.invite')));
select is((select balance from public.points_wallets where profile_id='4d3a0000-0000-4000-8000-000000000001'),200::bigint,'a previously verified email earns no referral on re-registration');
select is((select count(*) from points_private.pending_referrals where newcomer_id='4d3a0000-0000-4000-8000-000000000005'),0::bigint,'returning account attribution is discarded');

-- Auth-generated ledger timestamps use the wall clock. Place the setup events
-- before this test transaction's fixed history cutoff.
update public.points_ledger set created_at=now()-interval '1 minute'
where profile_id in ('4d3a0000-0000-4000-8000-000000000001','4d3a0000-0000-4000-8000-000000000002');

-- Equal timestamps exercise the UUID tiebreaker at the page boundary.
insert into public.points_ledger(profile_id,kind,amount,created_at)
select '4d3a0000-0000-4000-8000-000000000001','referral_reward',50,now()-interval '1 month' from generate_series(1,30);
insert into public.points_ledger(profile_id,kind,amount,created_at) values
  ('4d3a0000-0000-4000-8000-000000000001','referral_reward',50,now()-interval '6 months'),
  ('4d3a0000-0000-4000-8000-000000000001','referral_reward',50,now()-interval '6 months 1 second');
set local role authenticated;
select set_config('request.jwt.claim.sub','4d3a0000-0000-4000-8000-000000000001',true);
select is((select count(*) from public.get_my_points_history()),26::bigint,'a page includes one lookahead row');
with first_page as (select * from public.get_my_points_history() order by created_at desc,id desc limit 25),
cursor_row as (select * from first_page order by created_at,id limit 1),
combined as (select id,created_at from first_page union all
  select next.id,next.created_at from cursor_row c,public.get_my_points_history(c.created_at,c.id) next)
select ok(count(*)=34 and count(distinct id)=34 and min(created_at)=now()-interval '6 months',
  'pages include every in-window entry once and exclude older entries') from combined;
select set_config('request.jwt.claim.sub','4d3a0000-0000-4000-8000-000000000002',true);
select is((select count(*) from public.get_my_points_history()),1::bigint,'another account only sees its own ledger');
select ok(not has_function_privilege('anon','public.get_my_points_history(timestamptz,uuid)','execute'),'history is private');
reset role;
select * from finish();
rollback;
