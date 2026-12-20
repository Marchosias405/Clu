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
create function pg_temp.hints(route text) returns bigint language sql stable as $$
  select count(*) from realtime.messages where private and extension = 'broadcast'
    and topic in ('messages:' || route, 'notifications:' || route);
$$;
create function pg_temp.can_read(channel text, route text) returns boolean language plpgsql as $$
begin
  perform set_config('realtime.topic', channel || ':' || route, true);
  return exists(select from realtime.messages where topic = channel || ':' || route);
end $$;

select ok(not has_function_privilege(r, 'mfa_private.activity_routes(uuid)', 'execute'),
  r || ' cannot enumerate other students’ session routes') from unnest(array['anon','authenticated','service_role']) r;
insert into auth.users(raw_app_meta_data,id,email,email_confirmed_at)
select '{"provider":"email"}'::jsonb, pg_temp.uid(i), 'activity-test-' || i || '@sfu.ca', now() from generate_series(1,2) i;
update public.profiles set display_name='Activity tester', onboarding_completed_at=now(), is_discoverable=true
where id in (pg_temp.uid(1), pg_temp.uid(2));
insert into auth.sessions(id,user_id,created_at,aal)
values (pg_temp.uid(11), pg_temp.uid(1), now(), 'aal1'), (pg_temp.uid(12), pg_temp.uid(1), now(), 'aal1');
insert into auth.mfa_factors(id,user_id,friendly_name,factor_type,status,created_at,updated_at)
values (pg_temp.uid(41), pg_temp.uid(1), 'Test', 'totp', 'unverified', now(), now());

select pg_temp.send_hints();
select is(pg_temp.hints(pg_temp.uid(1)::text), 2::bigint, 'A pending factor leaves ordinary broadcasts intact');
set local role authenticated;
select pg_temp.login(1,11,'aal1');
select ok(pg_temp.can_read(channel, pg_temp.uid(1)::text), channel || ' can be joined before enrollment')
from unnest(array['messages','notifications']) channel;
reset role;

-- Count the actual rows sent, independently of join permissions that may be cached.
update auth.mfa_factors set status='verified' where id=pg_temp.uid(41);
select pg_temp.send_hints();
select is(pg_temp.hints(pg_temp.uid(1)::text), 2::bigint, 'No fallback to the cached topic without live AAL2 sessions');
update auth.sessions set aal='aal2',factor_id=pg_temp.uid(41) where id=pg_temp.uid(11);
insert into auth.sessions(id,user_id,created_at,aal,factor_id,not_after)
values (pg_temp.uid(13), pg_temp.uid(1), now(), 'aal2', pg_temp.uid(41), now() - interval '1 hour'),
       (pg_temp.uid(14), pg_temp.uid(1), now(), 'aal2', pg_temp.uid(41), null);
select pg_temp.send_hints();
select is(pg_temp.hints(pg_temp.uid(1)::text), 2::bigint, 'No new hints on a cached account topic after upgrade');
select is(pg_temp.hints('aal2:' || pg_temp.uid(i)), case when i in (11,14) then 2 else 0 end::bigint,
  'Only live AAL2 sessions receive both private hints, session ' || i) from generate_series(11,14) i;

set local role authenticated;
select pg_temp.login(1,11,'aal1');
select ok(not pg_temp.can_read('messages', 'aal2:' || pg_temp.uid(11)), 'An old token cannot follow a session upgrade');
select pg_temp.login(1,11,'aal2');
select ok(pg_temp.can_read(channel, 'aal2:' || pg_temp.uid(11)), channel || ' can be joined with matching assurance')
from unnest(array['messages','notifications']) channel;
select ok(not pg_temp.can_read('notifications', 'aal2:' || pg_temp.uid(14)), 'Another session of the same owner is isolated');
select pg_temp.login(2,11,'aal2');
select ok(not pg_temp.can_read('messages', 'aal2:' || pg_temp.uid(11)), 'Another account cannot join a protected topic');
reset role;

delete from auth.sessions where id=pg_temp.uid(11);
select pg_temp.send_hints();
select is(pg_temp.hints('aal2:' || pg_temp.uid(11)), 2::bigint, 'Revocation stops delivery on existing session sockets');
select is(pg_temp.hints('aal2:' || pg_temp.uid(14)), 4::bigint, 'A second verified session continues to receive both hints');
update auth.mfa_factors set status='unverified' where id=pg_temp.uid(41);
insert into auth.mfa_factors(id,user_id,friendly_name,factor_type,status,created_at,updated_at)
values (pg_temp.uid(42), pg_temp.uid(1), 'Replacement', 'totp', 'verified', now(), now());
select pg_temp.send_hints();
select is(pg_temp.hints('aal2:' || pg_temp.uid(14)), 4::bigint, 'A replaced factor cannot receive new hints');
select is(pg_temp.hints(pg_temp.uid(1)::text), 2::bigint, 'No leakage to old account sockets after factor replacement');
select * from finish();
rollback;
