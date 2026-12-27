begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- A database with the first offer-notice migration is already filtering
-- legacy submissions. Give it the same API as a fresh install without
-- depending on a second execution of that migration.
do $$
begin
  if to_regclass('request_private.noticed_offer_badges') is null then
    raise exception 'Install the offer notice migration before enabling badge endpoints';
  end if;
end;
$$;

-- These RPC names become visible only with the notice-aware readers. Clients
-- can safely skip the original badge endpoints during a partial rollout.
create or replace function public.get_request_contact_v3(p_request_id uuid, p_other_profile_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select messaging_private.request_contact_v2(p_request_id, p_other_profile_id);
$$;

create or replace function public.get_request_offer_page_v6(
  p_request_id uuid default null, p_limit integer default 20, p_offset integer default 0
)
returns table (
  id uuid, request_id uuid, offering_user_id uuid, status text, message text, created_at timestamptz,
  request_title text, request_status text, request_deadline_at timestamptz,
  helper_display_name text, helper_major text, helper_year smallint, helper_campus text,
  offer_round integer, request_offer_round integer, request_points integer,
  has_assignment_history boolean, helper_is_sfu_verified boolean
)
language sql security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select * from request_private.offer_page_v5(p_request_id, p_limit, p_offset);
$$;

-- Restore the legacy grants too if a previous staging run withheld them.
revoke all on function messaging_private.request_contact_v2(uuid,uuid),
  public.get_request_contact_v2(uuid,uuid), public.get_request_contact_v3(uuid,uuid),
  request_private.offer_page_v5(uuid,integer,integer),
  public.get_request_offer_page_v5(uuid,integer,integer), public.get_request_offer_page_v6(uuid,integer,integer)
  from public, anon, authenticated, service_role;
grant execute on function messaging_private.request_contact_v2(uuid,uuid),
  public.get_request_contact_v2(uuid,uuid), public.get_request_contact_v3(uuid,uuid),
  request_private.offer_page_v5(uuid,integer,integer),
  public.get_request_offer_page_v5(uuid,integer,integer), public.get_request_offer_page_v6(uuid,integer,integer)
  to authenticated;

notify pgrst, 'reload schema';
commit;
