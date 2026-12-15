begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Either direction of an active block justifies protection, even without
-- prior contact. This predicate grants no access to profiles or messages.
create or replace function safety_private.student_safety_allowed(p_actor uuid, p_peer uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select p_actor = auth.uid() and p_actor <> p_peer and (
    exists (
      select 1 from public.profiles p join auth.users u on u.id = p.id
      where p.id = p_peer and p.onboarding_completed_at is not null
        and nullif(btrim(p.display_name), '') is not null and p.deleted_at is null
        and u.deleted_at is null and not coalesce(u.is_anonymous, false)
        and ((p.is_discoverable and courses_private.viewer_shares_profile())
          or safety_private.prior_contact(p_actor, p_peer))
    ) or safety_private.pair_blocked(p_actor, p_peer)
  );
$$;
revoke all on function safety_private.student_safety_allowed(uuid, uuid)
  from public, anon, authenticated, service_role;

commit;
