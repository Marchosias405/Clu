begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

create function pg_temp.fixture_id(n integer) returns uuid language sql immutable as $$
  select ('d711dddd-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
insert into auth.users(id, email, email_confirmed_at, raw_app_meta_data)
values (pg_temp.fixture_id(1), 'review-directory-fixture@example.org', now(), '{"provider":"email"}'::jsonb),
       (pg_temp.fixture_id(2), 'review-directory-reader@example.org', now(), '{"provider":"email"}'::jsonb);
update public.profiles set display_name = 'Directory tester', onboarding_completed_at = now()
where id in (pg_temp.fixture_id(1), pg_temp.fixture_id(2));
insert into public.academic_terms(id, code, display_name, year, season, starts_on, ends_on, status) values
  (pg_temp.fixture_id(10), '2079-spring', 'Directory earlier term', 2079, 'spring', current_date-300, current_date-190, 'past'),
  (pg_temp.fixture_id(11), '2079-fall', 'Directory later term', 2079, 'fall', current_date-180, current_date-90, 'past');
insert into public.courses(code,title,term_id,status) values
  ('ZZDIR 101', 'Earlier offering name', pg_temp.fixture_id(10), 'closed'),
  ('ZZDIR 101', 'Latest offering name', pg_temp.fixture_id(11), 'active');
insert into course_reviews_private.catalog_history(course_code, title) values
  ('ZZDIR 101','Archived semester name'), ('ZZDIR 102','Introduction to test data');
insert into course_reviews_private.reviews(course_code, term_id, author_id, difficulty, workload, recommend, comment, removed_at)
values ('ZZDIR 100', pg_temp.fixture_id(10), pg_temp.fixture_id(1), 3, 2, true, 'Legacy review before the first catalog code.', null),
       ('ZZDIR 103', pg_temp.fixture_id(10), pg_temp.fixture_id(1), 3, 2, true, 'Visible review for an unlisted course.', null),
       ('ZZDIR 103', pg_temp.fixture_id(11), pg_temp.fixture_id(1), 4, 3, true, 'Another term for the same unlisted course.', null),
       ('ZZDIR 104', pg_temp.fixture_id(10), pg_temp.fixture_id(1), 2, 2, true, 'Hidden review for an unlisted course.', now());

select ok(not has_function_privilege('anon','public.search_review_courses(text,text,integer)','EXECUTE'), 'Guest cannot browse');
select ok(not has_function_privilege('anon','public.search_catalog_review_courses(text,text,integer)','EXECUTE'),
          'Guest cannot browse the catalog-only directory');
select ok(not has_function_privilege('anon','course_reviews_private.search_courses(text,text,integer)','EXECUTE'), 'Guest cannot call private search');
select ok(not has_function_privilege('anon','course_reviews_private.search_legacy_courses(text,text,integer)','EXECUTE'),
          'Guest cannot call private legacy search');
select ok(not has_table_privilege('authenticated','public.courses','INSERT'), 'Students cannot create offerings');
select ok(not has_table_privilege('authenticated','course_reviews_private.catalog_history','INSERT'), 'Students cannot add historical codes');
select ok(not has_table_privilege('authenticated','course_reviews_private.reviews','INSERT'), 'Students cannot bypass review validation');
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.fixture_id(1)::text,true);
select is(public.is_my_sfu_verified(), false, 'A personal-email account can browse the review directory');
select is((select string_agg(course_code, ',' order by course_code) from public.search_catalog_review_courses('zzdir')),
          'ZZDIR 101,ZZDIR 102', 'Only catalog and archive codes appear, once per code');
select is((select count(*) from public.search_catalog_review_courses('zzdir103')), 0::bigint,
          'Even a visible legacy review cannot add an unlisted course to search');
select is((select course_code from public.search_catalog_review_courses('zzdir','ZZDIR 101',1)), 'ZZDIR 102',
          'Catalog search retains its exclusive cursor and page size');
select is((select string_agg(course_code, ',' order by course_code) from public.search_review_courses('zzdir')),
          'ZZDIR 100,ZZDIR 101,ZZDIR 102,ZZDIR 103,ZZDIR 104',
          'Older clients can discover their own visible and hidden reviews once per code');
select is((select title from public.search_review_courses(' ZzDiR103 ')), 'Your unlisted reviews · Delete only',
          'Compact input identifies the author’s private deletion entry');
select is(jsonb_array_length(public.get_course_review_summary('ZZDIR 103')->'my_reviews'), 2,
          'One legacy result provides the author’s reviews for both terms');
select is((select course_code from public.search_review_courses('zzdir10',null,1)), 'ZZDIR 100',
          'An owner-only match can precede the catalog on a bounded first page');
select is((select course_code from public.search_review_courses('zzdir10','ZZDIR 102',1)), 'ZZDIR 103',
          'A compact fragment finds an owner-only match after the last catalog code');
select is((select course_code from public.search_review_courses('zzdir10','ZZDIR 103',1)), 'ZZDIR 104',
          'The exclusive cursor skips all terms of the previous owner-only code');
select is((select title from public.search_review_courses(' ZzDiR101 ')), 'Latest offering name', 'Compact case-insensitive code uses latest title');
select is((select title from public.search_review_courses('Archived semester name')), 'Latest offering name', 'Earlier title finds canonical course');
select is((select course_code from public.search_review_courses('Introduction to test data')), 'ZZDIR 102', 'Find archived-only course by title');
select is((select course_code from public.search_review_courses('zzdir','ZZDIR 101',1)), 'ZZDIR 102', 'Stable exclusive cursor and bounded page');
select is((select count(*) from public.search_review_courses('ZZDIR%')), 0::bigint, 'Search punctuation is literal');
select throws_ok($$select * from public.search_review_courses(repeat('x',81))$$,'22023','Use a shorter course search.','Reject overlong searches');
-- Also run this exercise against the catalog gate without the newer owner-list RPC.
select is_empty($$select * from public.list_course_reviews_with_major('zzdir103')$$,
                'The old screen gets an empty feed alongside its private summary');
select throws_ok($$select * from public.list_course_reviews('zzdir103', null, null, 51)$$,
                 '22023','Page size must be between 1 and 50.','Owner lookup still checks the page size');
select throws_ok($$select * from public.list_course_reviews('zzdir103', now(), null, 2)$$,
                 '22023','A complete, valid review cursor is required.','Owner lookup still checks the cursor');
select is(public.delete_my_course_review((public.get_course_review_summary('ZZDIR 103')->'my_reviews'->0->>'id')::uuid),
          true,'Delete works without the new directory');
select is(jsonb_array_length(public.get_course_review_summary('ZZDIR 103')->'my_reviews'), 1,
          'One deletion leaves the other term available to the author');
select set_config('request.jwt.claim.sub',pg_temp.fixture_id(2)::text,true);
select is((select string_agg(course_code, ',' order by course_code) from public.search_review_courses('zzdir')),
          'ZZDIR 101,ZZDIR 102', 'Legacy search exposes only catalog codes to another student');
select is_empty($$select * from public.search_review_courses('ZZDIR103')$$,
                'Knowing the exact code cannot reveal someone else’s unlisted reviews');
reset role;
update auth.users set banned_until = now() + interval '1 day' where id = pg_temp.fixture_id(1);
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.fixture_id(1)::text,true);
select throws_ok($$select * from public.search_review_courses('ZZDIR')$$,'42501',null,'Banned accounts cannot browse');
select throws_ok($$select * from public.search_catalog_review_courses('ZZDIR')$$,'42501',null,
                 'Banned accounts cannot use catalog-only search');
select * from finish();
rollback;
