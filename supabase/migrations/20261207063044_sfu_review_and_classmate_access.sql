begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Roster discovery, peer profile RLS (including interests, social links and
-- avatar storage), request contacts and DM summaries already use this predicate.
create or replace function courses_private.viewer_shares_profile()
returns boolean language sql stable security definer set search_path = '' as $$
  select account_private.is_sfu_verified((select auth.uid())) and exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.is_discoverable
      and p.onboarding_completed_at is not null and p.display_name is not null
      and p.deleted_at is null
  );
$$;

-- Keep the existing row locks, request contact path, historical-term handling
-- and moderation checks. Guard the private implementations used by all clients.
do $migration$
declare
  original text;
  dm_check constant text := 'viewer.is_discoverable or exists (';
  review_check constant text := 'if course_reviews_private.review_title(v_code) is null then';
begin
  original := pg_get_functiondef('messaging_private.ensure_direct_pair(uuid,boolean)'::regprocedure);
  if strpos(original, dm_check) = 0 then raise exception 'Unexpected direct-message access check'; end if;
  execute replace(original, dm_check,
    '(viewer.is_discoverable and account_private.is_sfu_verified(v_user)) or exists (');

  original := pg_get_functiondef(
    'course_reviews_private.save_review(text,uuid,integer,integer,boolean,text,text,text,text,text[])'::regprocedure);
  if strpos(original, review_check) = 0 then raise exception 'Unexpected course-review write check'; end if;
  execute replace(original, review_check, $sql$
    if not account_private.is_sfu_verified(v_user) then
      raise exception 'Verify an SFU email to write a course review.' using errcode = '42501';
    end if;
    $sql$ || review_check);
end;
$migration$;

commit;
