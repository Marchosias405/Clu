-- Broadcast authorization is cached when a client joins. A factor can change
-- after a writer chooses a topic, even before that write commits. Postgres
-- Changes evaluates the recipient's SELECT policies when dispatching the WAL.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Keep at most two signals per account. Never replicate a conversation,
-- message, session identifier or count. DELETE is not RLS-filtered by Realtime,
-- so the default replica identity must contain only the opaque primary key.
create table public.activity_signals (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references auth.users(id) on delete cascade,
  stream text not null check (stream in ('messages', 'notifications')),
  revision uuid not null default gen_random_uuid(),
  unique (recipient_id, stream)
);
alter table public.activity_signals enable row level security;
revoke all on public.activity_signals from public, anon, authenticated, service_role;
grant select on public.activity_signals to authenticated;
create policy own_active_signals on public.activity_signals for select to authenticated
  using (recipient_id = (select messaging_private.realtime_actor()));
create policy require_enrolled_mfa on public.activity_signals as restrictive for all to authenticated
  using ((select mfa_private.session_allowed()))
  with check ((select mfa_private.session_allowed()));
alter publication supabase_realtime add table public.activity_signals;

-- Signal writers can encounter the same recipients in opposite orders.
-- Never queue behind a concurrent writer or a departing account just for a
-- refresh hint. The foreground catch-up also covers missed or coalesced hints.
create function mfa_private.signal_activity(p_recipient uuid, p_stream text)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if not safety_private.active_student(p_recipient) then return; end if;
  if not pg_try_advisory_xact_lock(hashtextextended(
    'clu.activity:' || p_stream || ':' || p_recipient::text, 0
  )) then return; end if;
  perform 1 from auth.users where id = p_recipient for key share skip locked;
  if not found then return; end if;
  insert into public.activity_signals (recipient_id, stream)
  values (p_recipient, p_stream)
  on conflict (recipient_id, stream) do update set revision = excluded.revision;
end;
$$;
revoke all on function mfa_private.signal_activity(uuid, text) from public, anon, authenticated, service_role;

-- Retain the existing trigger interfaces. Neither publisher sends to the
-- legacy account/session topics, including sockets that are already joined.
create or replace function messaging_private.send_activity(p_recipient uuid, p_conversation uuid)
returns void language sql security invoker set search_path = '' as $$
  select mfa_private.signal_activity(p_recipient, 'messages');
$$;

create or replace function notifications_private.broadcast_changes() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform mfa_private.signal_activity(notice.recipient_id, 'notifications')
  from (select distinct recipient_id from changed_notifications) notice;
  return null;
end;
$$;

commit;
