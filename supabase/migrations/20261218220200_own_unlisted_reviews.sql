begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Only the validated page drives the feed. With an inner join PostgreSQL
-- could scan an empty reviews table first and skip the course check entirely.
create or replace function course_reviews_private.list_reviews_with_major(
  p_course_code text, p_before_created_at timestamptz, p_before_id uuid, p_limit integer
) returns table (
  id uuid, term_id uuid, term_name text, difficulty integer, workload integer,
  recommend boolean, grade text, comment text, tips text, instructor text, tags text[],
  created_at timestamptz, updated_at timestamptz, is_mine boolean, major text
)
language sql stable security definer set search_path = '' as $$
  select safety_private.check_account_access();
  select page.*, p.major
  from course_reviews_private.list_reviews(p_course_code, p_before_created_at, p_before_id, p_limit) page
  left join course_reviews_private.reviews r on r.id = page.id
  left join public.profiles p on p.id = r.author_id
  order by page.created_at desc, page.id desc;
$$;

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
