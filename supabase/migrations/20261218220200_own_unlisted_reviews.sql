begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Older clients allowed reviews of syntactically valid, uncatalogued codes.
-- Give only the author a deletion path, independent of public course lookup.
create function course_reviews_private.my_unlisted_reviews(p_after_id uuid)
returns table(id uuid, course_code text, term_name text, is_hidden boolean)
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid;
begin
  perform safety_private.check_account_access();
  actor := course_reviews_private.require_actor();
  return query
    select r.id, r.course_code, t.display_name, r.removed_at is not null
    from course_reviews_private.reviews r
    join public.academic_terms t on t.id = r.term_id
    where r.author_id = actor and r.archived_at is null
      and (p_after_id is null or r.id > p_after_id)
      and course_reviews_private.review_title(r.course_code) is null
    order by r.id limit 21;
end;
$$;

create function public.list_my_unlisted_course_reviews(p_after_id uuid default null)
returns table(id uuid, course_code text, term_name text, is_hidden boolean)
language sql stable security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select * from course_reviews_private.my_unlisted_reviews(p_after_id);
$$;

revoke all on function course_reviews_private.my_unlisted_reviews(uuid),
  public.list_my_unlisted_course_reviews(uuid) from public, anon, authenticated, service_role;
grant execute on function course_reviews_private.my_unlisted_reviews(uuid),
  public.list_my_unlisted_course_reviews(uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
