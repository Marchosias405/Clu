begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Current clients have a separate "Your unlisted reviews" section. Keep their
-- directory catalog-only even when the signed-in student owns a retained review.
create function public.search_catalog_review_courses(
  p_query text default '', p_after_code text default null, p_limit integer default 26
) returns table(course_code text, title text)
language sql stable security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select * from course_reviews_private.search_courses(p_query, p_after_code, p_limit);
$$;

-- Installed clients only know search_review_courses. Include a deletion link
-- for each of the caller's unlisted codes, without adding one to the catalog.
create function course_reviews_private.search_legacy_courses(
  p_query text, p_after_code text, p_limit integer
) returns table(course_code text, title text)
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid;
  query_text text := lower(btrim(coalesce(p_query, '')));
  fragment text;
  page_size integer := greatest(1, least(coalesce(p_limit, 26), 51));
begin
  perform safety_private.check_account_access();
  actor := course_reviews_private.require_actor();
  if length(query_text) > 80 then
    raise exception 'Use a shorter course search.' using errcode = '22023';
  end if;
  fragment := regexp_replace(query_text, '\s+', '', 'g');

  -- The two sources are disjoint. Bound each before merging by the old cursor.
  return query
    with unlisted as (
      select distinct r.course_code
      from course_reviews_private.reviews r
      where r.author_id = actor and r.archived_at is null
        and (p_after_code is null or r.course_code > p_after_code)
        and strpos(lower(replace(r.course_code, ' ', '')), fragment) > 0
        and course_reviews_private.review_title(r.course_code) is null
      order by r.course_code limit page_size
    )
    select c.course_code, c.title
    from course_reviews_private.search_courses(p_query, p_after_code, page_size) c
    union all
    select u.course_code, 'Your unlisted reviews · Delete only'::text from unlisted u
    order by 1 limit page_size;
end;
$$;

create or replace function public.search_review_courses(
  p_query text default '', p_after_code text default null, p_limit integer default 26
) returns table(course_code text, title text)
language sql stable security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select * from course_reviews_private.search_legacy_courses(p_query, p_after_code, p_limit);
$$;

revoke all on function public.search_catalog_review_courses(text,text,integer),
  course_reviews_private.search_legacy_courses(text,text,integer) from public, anon, authenticated, service_role;
grant execute on function public.search_catalog_review_courses(text,text,integer),
  course_reviews_private.search_legacy_courses(text,text,integer) to authenticated;

-- Keep review_title and save_review strict. Only the read path for the caller's
-- existing reviews gets an exception, and delete_review still enforces ownership.
create or replace function course_reviews_private.summary(p_course_code text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := course_reviews_private.require_actor();
  v_code text := course_reviews_private.normalize_code(p_course_code);
  v_title text;
  v_result jsonb;
  v_own jsonb;
begin
  perform safety_private.check_account_access();
  v_title := course_reviews_private.review_title(v_code);

  -- The old app gets its Delete IDs from my_reviews, including hidden reviews.
  -- Project the same author-only fields for listed and unlisted codes.
  select coalesce(jsonb_agg(to_jsonb(mine) order by mine.created_at desc, mine.id desc), '[]'::jsonb)
  into v_own from (
    select r.id, r.term_id, t.display_name as term_name, r.difficulty, r.workload,
      r.recommend, r.grade, r.comment, r.tips, r.instructor, r.tags,
      r.created_at, r.updated_at, true as is_mine, r.removed_at is not null as is_hidden
    from course_reviews_private.reviews r join public.academic_terms t on t.id = r.term_id
    where r.author_id = v_user and r.course_code = v_code and r.archived_at is null
  ) mine;

  if v_title is null then
    if v_own = '[]'::jsonb then
      raise exception 'Course not found.' using errcode = '22023';
    end if;
    -- No aggregate, term picker or other author's information for an unlisted code.
    return jsonb_build_object(
      'course_code', v_code, 'title', 'Your unlisted reviews · Delete only', 'is_unlisted', true,
      'review_count', 0, 'average_difficulty', null, 'average_workload', null,
      'recommend_percent', null, 'grade_counts', '[]'::jsonb, 'top_tags', '[]'::jsonb,
      'eligible_terms', '[]'::jsonb, 'past_terms', '[]'::jsonb, 'my_reviews', v_own
    );
  end if;

  with course_reviews as materialized (
    -- Aggregate only the compact scoring fields, not every review's free text.
    select r.id, r.grade, r.difficulty, r.workload, r.recommend, r.tags
    from course_reviews_private.reviews r where r.course_code = v_code and r.removed_at is null
  ), totals as (
    select count(*) as review_count, round(avg(difficulty), 1) as average_difficulty,
      round(avg(workload), 1) as average_workload,
      round(100.0 * count(*) filter (where recommend) / nullif(count(*), 0), 0) as recommend_percent
    from course_reviews
  ), grade_bins as (
    select g.grade, g.ordinality, count(r.id) as count
    from unnest(array['F','D','C-','C','C+','B-','B','B+','A-','A','A+']::text[])
      with ordinality as g(grade, ordinality)
    left join course_reviews r on r.grade = g.grade
    group by g.grade, g.ordinality
  ), tag_counts as (
    select tag, count(*) as count from course_reviews r
    cross join lateral unnest(r.tags) as tags(tag) group by tag
  ), eligible as (
    select distinct t.id, t.display_name, t.starts_on from public.course_memberships m
    join public.courses c on c.id = m.course_id
    join public.academic_terms t on t.id = c.term_id
    where m.profile_id = v_user and m.status in ('enrolled','completed')
      and c.code = v_code and t.status in ('current','past')
  )
  select jsonb_build_object(
    'course_code', v_code, 'title', v_title, 'review_count', totals.review_count,
    'average_difficulty', totals.average_difficulty, 'average_workload', totals.average_workload,
    'recommend_percent', totals.recommend_percent,
    'grade_counts', (select jsonb_agg(jsonb_build_object('grade', grade, 'count', count) order by ordinality) from grade_bins),
    'top_tags', coalesce((select jsonb_agg(jsonb_build_object('tag', tag, 'count', count) order by count desc, tag) from tag_counts), '[]'::jsonb),
    'eligible_terms', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'display_name', display_name) order by starts_on desc, id) from eligible), '[]'::jsonb),
    'past_terms', (select jsonb_agg(jsonb_build_object('id', h.id, 'display_name', h.display_name,
      'year', h.year, 'season', h.season) order by h.semester_start desc)
      from course_reviews_private.past_terms() h),
    'my_reviews', v_own
  ) into v_result from totals;
  return v_result;
end;
$$;

create or replace function course_reviews_private.list_reviews(
  p_course_code text, p_before_created_at timestamptz default null,
  p_before_id uuid default null, p_limit integer default 20
) returns table (
  id uuid, term_id uuid, term_name text, difficulty integer, workload integer,
  recommend boolean, grade text, comment text, tips text, instructor text, tags text[],
  created_at timestamptz, updated_at timestamptz, is_mine boolean
)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := course_reviews_private.require_actor();
  v_code text := course_reviews_private.normalize_code(p_course_code);
  v_unlisted boolean;
begin
  perform safety_private.check_account_access();
  v_unlisted := course_reviews_private.review_title(v_code) is null;
  if v_unlisted and not exists (
    select 1 from course_reviews_private.reviews r
    where r.author_id = v_user and r.course_code = v_code and r.archived_at is null
  ) then
    raise exception 'Course not found.' using errcode = '22023';
  end if;
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception 'Page size must be between 1 and 50.' using errcode = '22023';
  end if;
  if (p_before_created_at is null) <> (p_before_id is null)
    or (p_before_created_at is not null and not isfinite(p_before_created_at)) then
    raise exception 'A complete, valid review cursor is required.' using errcode = '22023';
  end if;
  -- Older builds wait for both summary and feed before displaying the author's rows.
  -- An empty page also keeps list_reviews_with_major from returning any profiles.
  if v_unlisted then return; end if;
  return query
    select r.id, r.term_id, t.display_name, r.difficulty, r.workload, r.recommend,
      r.grade, r.comment, r.tips, r.instructor, r.tags, r.created_at, r.updated_at, r.author_id = v_user
    from course_reviews_private.reviews r
    join public.academic_terms t on t.id = r.term_id
    where r.course_code = v_code and r.removed_at is null
      and (p_before_created_at is null or (r.created_at, r.id) < (p_before_created_at, p_before_id))
    order by r.created_at desc, r.id desc limit p_limit;
end;
$$;

notify pgrst, 'reload schema';
commit;
