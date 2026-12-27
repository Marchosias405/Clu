begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Reuse the existing authorization decisions. Look up only the badge on an
-- already returned participant, even when the full profile is private.
create function messaging_private.request_contact_v2(p_request_id uuid, p_other_profile_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  contact jsonb := public.get_request_contact(p_request_id, p_other_profile_id);
begin
  return contact || jsonb_build_object('is_sfu_verified', (
    select p.is_sfu_verified from public.profiles p
    where p.id = (contact->>'profile_id')::uuid and p.deleted_at is null
  ));
end;
$$;

create function public.get_request_contact_v2(p_request_id uuid, p_other_profile_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select messaging_private.request_contact_v2(p_request_id, p_other_profile_id);
$$;

-- The existing paginated RPC handles team changes, blocks, expiry and
-- ownership. Preserve its order, including in a tie or after a renewed offer.
create function request_private.offer_page_v5(p_request_id uuid, p_limit integer, p_offset integer)
returns table (
  id uuid, request_id uuid, offering_user_id uuid, status text, message text, created_at timestamptz,
  request_title text, request_status text, request_deadline_at timestamptz,
  helper_display_name text, helper_major text, helper_year smallint, helper_campus text,
  offer_round integer, request_offer_round integer, request_points integer,
  has_assignment_history boolean, helper_is_sfu_verified boolean
)
language sql security definer set search_path = '' as $$
  select o.id, o.request_id, o.offering_user_id, o.status, o.message, o.created_at,
    o.request_title, o.request_status, o.request_deadline_at, o.helper_display_name,
    o.helper_major, o.helper_year, o.helper_campus, o.offer_round, o.request_offer_round,
    o.request_points, o.has_assignment_history, p.is_sfu_verified
  from public.get_request_offer_page_v4(p_request_id, p_limit, p_offset) with ordinality o
  left join public.profiles p on p.id = o.offering_user_id and p.deleted_at is null
  order by o.ordinality;
$$;

create function public.get_request_offer_page_v5(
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

revoke all on function messaging_private.request_contact_v2(uuid,uuid),
  public.get_request_contact_v2(uuid,uuid), request_private.offer_page_v5(uuid,integer,integer),
  public.get_request_offer_page_v5(uuid,integer,integer) from public, anon, authenticated, service_role;
grant execute on function messaging_private.request_contact_v2(uuid,uuid),
  public.get_request_contact_v2(uuid,uuid), request_private.offer_page_v5(uuid,integer,integer),
  public.get_request_offer_page_v5(uuid,integer,integer) to authenticated;

notify pgrst, 'reload schema';
commit;
