-- Realtime caches join permissions. Stop publishing on the account topic as
-- soon as a factor is verified, even if an AAL1 socket is still subscribed.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Use the recipient's current Auth state, independent of the JWT of whoever
-- sent a message. A missing or revoked AAL2 session must never fall back to
-- the account topic while a verified factor exists.
create function mfa_private.activity_routes(p_recipient uuid) returns setof text
language sql stable security invoker set search_path = '' as $$
  with verified as (
    select id from auth.mfa_factors
    where user_id = p_recipient and status = 'verified'
  )
  select route from (
    select p_recipient::text as route where not exists (select from verified)
    union all
    select 'aal2:' || s.id::text
    from auth.sessions s join verified v on v.id = s.factor_id
    where s.user_id = p_recipient and s.aal = 'aal2'
      and (s.not_after is null or s.not_after > statement_timestamp())
  ) routes
  where safety_private.active_student(p_recipient);
$$;
revoke all on function mfa_private.activity_routes(uuid) from public, anon, authenticated, service_role;

-- Never let an AAL1 client pre-join its future AAL2 route, including during
-- enrollment when Auth upgrades the same session in place.
create function mfa_private.my_activity_route() returns text
language sql stable security definer set search_path = '' as $$
  select route from mfa_private.activity_routes(auth.uid()) route
  where route = auth.uid()::text
     or (auth.jwt()->>'aal' = 'aal2' and route = 'aal2:' || (auth.jwt()->>'session_id'));
$$;
revoke all on function mfa_private.my_activity_route() from public, anon, authenticated, service_role;
grant execute on function mfa_private.my_activity_route() to authenticated;

alter policy direct_messages_receive_own_invalidations on realtime.messages using (
  extension = 'broadcast' and topic = (select realtime.topic())
  and topic = 'messages:' || (select mfa_private.my_activity_route())
);
alter policy notifications_receive_own_invalidations on realtime.messages using (
  extension = 'broadcast' and topic = (select realtime.topic())
  and topic = 'notifications:' || (select mfa_private.my_activity_route())
);

create or replace function messaging_private.send_activity(p_recipient uuid, p_conversation uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare v_route text;
begin
  for v_route in select * from mfa_private.activity_routes(p_recipient) loop
    perform realtime.send(jsonb_build_object('conversation_id', p_conversation),
      'messages_changed', 'messages:' || v_route, true);
  end loop;
end;
$$;

create or replace function notifications_private.broadcast_changes() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_route text;
begin
  for v_route in
    select route from (select distinct recipient_id from changed_notifications) notice
    cross join lateral mfa_private.activity_routes(notice.recipient_id) route
  loop
    perform realtime.send('{}'::jsonb, 'notifications_changed', 'notifications:' || v_route, true);
  end loop;
  return null;
end;
$$;

commit;
