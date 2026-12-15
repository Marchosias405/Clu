begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Add only the current major to the existing checked, paginated review feed.
-- Resolve authors inside the private schema so clients never need a profile ID.
create function course_reviews_private.list_reviews_with_major(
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
  join course_reviews_private.reviews r on r.id = page.id
  left join public.profiles p on p.id = r.author_id
  order by page.created_at desc, page.id desc;
$$;

-- Keep the original function's return type intact for installed app versions.
create function public.list_course_reviews_with_major(
  p_course_code text, p_before_created_at timestamptz default null,
  p_before_id uuid default null, p_limit integer default 20
) returns table (
  id uuid, term_id uuid, term_name text, difficulty integer, workload integer,
  recommend boolean, grade text, comment text, tips text, instructor text, tags text[],
  created_at timestamptz, updated_at timestamptz, is_mine boolean, major text
)
language sql stable security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select * from course_reviews_private.list_reviews_with_major(p_course_code, p_before_created_at, p_before_id, p_limit);
$$;

revoke all on function course_reviews_private.list_reviews_with_major(text, timestamptz, uuid, integer),
  public.list_course_reviews_with_major(text, timestamptz, uuid, integer) from public, anon, authenticated, service_role;
grant execute on function course_reviews_private.list_reviews_with_major(text, timestamptz, uuid, integer),
  public.list_course_reviews_with_major(text, timestamptz, uuid, integer) to authenticated;
notify pgrst, 'reload schema';
commit;
