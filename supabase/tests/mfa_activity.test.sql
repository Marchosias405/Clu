begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create function pg_temp.uid(i integer) returns uuid language sql immutable as $$
  select ('662b6b47-af49-4a45-9b68-' || lpad(i::text, 12, '0'))::uuid;
$$;
create function pg_temp.login(i integer, sid integer, assurance text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.uid(i)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'role', 'authenticated', 'sub', pg_temp.uid(i), 'session_id', pg_temp.uid(sid), 'aal', assurance
  )::text, true);
end $$;

-- Exercise the actual transition-table trigger without creating real notifications.
create temp table notices(recipient_id uuid);
create trigger changed after insert on notices referencing new table as changed_notifications
for each statement execute function notifications_private.broadcast_changes();
create function pg_temp.send_hints() returns void language plpgsql as $$
begin
  perform messaging_private.send_activity(pg_temp.uid(1), pg_temp.uid(71));
  insert into notices values (pg_temp.uid(1)), (pg_temp.uid(1));
end $$;
create function pg_temp.visible_hints() returns bigint language sql stable as $$
  select count(*) from public.activity_signals where recipient_id=pg_temp.uid(1);
$$;
select ok(exists(select from pg_publication_tables where pubname='supabase_realtime'
  and schemaname='public' and tablename='activity_signals'), 'Realtime publishes the signal table');
select ok((select relrowsecurity and relreplident='d' from pg_class
  where oid='public.activity_signals'::regclass), 'Signals use RLS and default replica identity');
select ok(exists(select from pg_policy where polrelid='public.activity_signals'::regclass
  and not polpermissive and polcmd in ('*','r') and 'authenticated'::regrole=any(polroles)),
  'An additional permissive policy cannot bypass the MFA restriction');
select results_eq($$select attname::text collate "default" from pg_attribute
    where attrelid='public.activity_signals'::regclass and attnum>0 and not attisdropped order by attname$$,
  array['id','recipient_id','revision','stream']::text[], 'Signals contain no conversation, session or message details');
select ok(exists(select from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
  where i.indrelid='public.activity_signals'::regclass and i.indisprimary and i.indnkeyatts=1 and a.attname='id'),
  'The replica key omits recipient and stream even on cleanup');
select ok(not has_any_column_privilege('anon','public.activity_signals','select'), 'Anonymous reads denied');
select ok(not has_any_column_privilege(r,'public.activity_signals','insert,update')
  and not has_table_privilege(r,'public.activity_signals','delete,truncate'),
  r || ' cannot publish or erase signals') from unnest(array['anon','authenticated']) r;
select ok(not has_function_privilege(r,'mfa_private.signal_activity(uuid,text)','execute')
  and not has_function_privilege(r,'mfa_private.activity_routes(uuid)','execute'),
  r || ' cannot publish signals or enumerate private session routes')
from unnest(array['anon','authenticated','service_role']) r;

insert into auth.users(raw_app_meta_data,id,email,email_confirmed_at)
select '{"provider":"email"}'::jsonb, pg_temp.uid(i), 'activity-test-' || i || '@sfu.ca', now() from generate_series(1,2) i;
update public.profiles set display_name='Activity tester', onboarding_completed_at=now(), is_discoverable=true
where id in (pg_temp.uid(1), pg_temp.uid(2));
insert into auth.sessions(id,user_id,created_at,aal)
values (pg_temp.uid(11), pg_temp.uid(1), now(), 'aal1'), (pg_temp.uid(12), pg_temp.uid(1), now(), 'aal1');
insert into auth.mfa_factors(id,user_id,friendly_name,factor_type,status,created_at,updated_at)
values (pg_temp.uid(41), pg_temp.uid(1), 'Test', 'totp', 'unverified', now(), now());

select pg_temp.send_hints();
create temp table initial as select id, stream, revision from public.activity_signals
  where recipient_id=pg_temp.uid(1);
grant select on initial to authenticated;
select results_eq($$select stream::text from initial order by stream$$,
  array['messages','notifications']::text[], 'Both publishers signal once per stream');
set local role authenticated;
select pg_temp.login(1,11,'aal1');
select is(pg_temp.visible_hints(),2::bigint,'Pending enrollment allows both changes');
select pg_temp.login(2,12,'aal1');
select is(pg_temp.visible_hints(),0::bigint,'Another student cannot read either change');
select pg_temp.login(1,11,'aal1');
reset role;

-- Simulate the delivery boundary. The changes already exist when enrollment
-- finishes. Recheck those same rows with the very same first-factor claims.
update auth.mfa_factors set status='verified' where id=pg_temp.uid(41);
set local role authenticated;
select is(pg_temp.visible_hints(),0::bigint,'Enrollment hides even changes written before delivery');
reset role;
select is(pg_temp.visible_hints(),2::bigint,'Both pending signals still exist for authorized delivery');
update auth.sessions set aal='aal2',factor_id=pg_temp.uid(41) where id=pg_temp.uid(11);
insert into auth.sessions(id,user_id,created_at,aal,factor_id,not_after)
values (pg_temp.uid(13), pg_temp.uid(1), now(), 'aal2', pg_temp.uid(41), now() - interval '1 hour'),
       (pg_temp.uid(14), pg_temp.uid(1), now(), 'aal2', pg_temp.uid(41), null);
select pg_temp.send_hints();
set local role authenticated;
select is(pg_temp.visible_hints(),0::bigint,'An old token cannot follow a session upgrade');
select pg_temp.login(1,12,'aal2');
select is(pg_temp.visible_hints(),0::bigint,'A first-factor session cannot use stale AAL2 claims');
select pg_temp.login(1,13,'aal2');
select is(pg_temp.visible_hints(),0::bigint,'Expired sessions cannot receive changes');
select pg_temp.login(1,11,'aal2');
select is(pg_temp.visible_hints(),2::bigint,'The verified session can read both streams');
select is((select count(*) from public.activity_signals s join initial i using(id,stream)
  where s.revision<>i.revision),2::bigint,'Both publishers update the revision on a stable row');
reset role;

delete from auth.sessions where id=pg_temp.uid(11);
set local role authenticated;
select is(pg_temp.visible_hints(),0::bigint,'Revocation stops delivery to the old subscriber');
select pg_temp.login(1,14,'aal2');
select is(pg_temp.visible_hints(),2::bigint,'A second verified session still receives changes');
reset role;
update auth.mfa_factors set status='unverified' where id=pg_temp.uid(41);
insert into auth.mfa_factors(id,user_id,friendly_name,factor_type,status,created_at,updated_at)
values (pg_temp.uid(42), pg_temp.uid(1), 'Replacement', 'totp', 'verified', now(), now());
set local role authenticated;
select is(pg_temp.visible_hints(),0::bigint,'The old factor cannot authorize the replacement');
reset role;
update auth.sessions set factor_id=pg_temp.uid(42) where id=pg_temp.uid(14);
set local role authenticated;
select is(pg_temp.visible_hints(),2::bigint,'The replacement factor restores both streams');
reset role;

-- Simulate a removal committed on another device or a failed refresh after
-- removal. The subscriber retains its old AAL2 token and the same row IDs.
update auth.sessions set aal='aal1',factor_id=null where id=pg_temp.uid(14);
delete from auth.mfa_factors where id=pg_temp.uid(42);
update initial i set revision=s.revision from public.activity_signals s where s.id=i.id;
select pg_temp.send_hints();
set local role authenticated;
select is(auth.jwt()->>'aal','aal2','The subscriber has not refreshed its access token');
select is((select count(*) from public.activity_signals s join initial i using(id,stream)
  where s.revision<>i.revision),2::bigint,'Final removal delivers both new revisions to the retained AAL2 token');
select pg_temp.login(1,12,'aal1');
select is(pg_temp.visible_hints(),2::bigint,'First-factor access resumes on the other device');
reset role;
select is_empty($$select from realtime.messages where event in ('messages_changed','notifications_changed')
  and (topic like '%:' || pg_temp.uid(1)::text or exists(select from generate_series(11,14) i
    where topic like '%:aal2:' || pg_temp.uid(i)::text))$$, 'No activity reaches cached broadcast subscriptions');
select * from finish();
rollback;
