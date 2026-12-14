begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- The legacy table-returning inbox discards the request, profile and deletion
-- flags. Preserve its signature for installed builds. New clients use the same
-- membership-checked JSON as the thread, once per conversation on this page.
create function messaging_private.inbox_summaries(
  p_limit integer, p_before_activity_at timestamptz, p_before_id uuid
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid;
begin
  perform safety_private.check_account_access();
  v_user := messaging_private.require_actor();
  if p_limit is null or p_limit < 1 or p_limit > 50
    or ((p_before_activity_at is null) <> (p_before_id is null))
    or (p_before_activity_at is not null and not isfinite(p_before_activity_at)) then
    raise exception 'Invalid conversation page' using errcode = '22023';
  end if;
  return (
    select coalesce(jsonb_agg(messaging_private.summary(page.id)
      order by page.activity_at desc, page.id desc), '[]'::jsonb)
    from (
      select c.id, coalesce(c.last_message_at, c.created_at) as activity_at
      from public.conversation_members member
      join public.conversations c on c.id = member.conversation_id
      where member.profile_id = v_user and member.membership_status = 'active'
        and c.type = 'direct' and c.status <> 'removed'
        and (p_before_activity_at is null or
          (coalesce(c.last_message_at, c.created_at), c.id) < (p_before_activity_at, p_before_id))
      order by activity_at desc, c.id desc
      limit p_limit
    ) page
  );
end;
$$;

create function public.get_my_conversation_summaries(
  p_limit integer default 20,
  p_before_activity_at timestamptz default null,
  p_before_id uuid default null
) returns jsonb language sql stable security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select messaging_private.inbox_summaries(p_limit, p_before_activity_at, p_before_id);
$$;

revoke all on function messaging_private.inbox_summaries(integer,timestamptz,uuid),
  public.get_my_conversation_summaries(integer,timestamptz,uuid) from public,anon,authenticated,service_role;
grant execute on function messaging_private.inbox_summaries(integer,timestamptz,uuid),
  public.get_my_conversation_summaries(integer,timestamptz,uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
