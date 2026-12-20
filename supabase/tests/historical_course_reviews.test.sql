begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

create function pg_temp.uid(n integer) returns uuid language sql immutable as $$
  select ('ca1e0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.login(n integer) returns text language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.uid(n)::text, true);
$$;
create function pg_temp.save(code text, semester uuid, grade text default 'B',
  feedback text default 'Useful labs and clear feedback.') returns uuid language sql as $$
  select public.save_my_course_review(code, semester, 3, 4, true, grade, feedback, '', '', array['Useful']);
$$;
create temp table chosen (name text primary key, id uuid not null);
grant select, insert on chosen to authenticated;
create function pg_temp.item(key text) returns uuid language sql as $$
  select id from chosen where name = key;
$$;
insert into auth.users(id, email, email_confirmed_at, raw_app_meta_data)
select pg_temp.uid(i), 'historic-review-' || i || case when i=3 then '@example.org' else '@sfu.ca' end,
  now(), '{"provider":"email"}'::jsonb from generate_series(1, 3) i;
update public.profiles set display_name='Review fixture', onboarding_completed_at=now()
  where id in (pg_temp.uid(1),pg_temp.uid(2),pg_temp.uid(3));
insert into course_reviews_private.catalog_history(course_code,title)
  values ('TEST X91','Archived course fixture'), ('ZZQA 399B','Retired course fixture');

set local role authenticated;
select pg_temp.login(1);
select is(public.get_course_review_summary('TEST X91')->>'title','Archived course fixture',
  'An officially archived nonstandard code has its original title');
select is(public.get_course_review_summary('  zzqa399b  ')->>'course_code','ZZQA 399B',
  'An exact retired code and compact input share one canonical page');
select is(public.get_course_review_summary('ZZQA 399B')->>'title','Retired course fixture',
  'A historical course uses its catalog title');
select throws_ok($$select public.get_course_review_summary(' zzqa398b ')$$,'22023','Course not found.',
  'A well-formed but unlisted code cannot open a review page');
select throws_ok($$select * from public.list_course_reviews('ZZQA 398B')$$,'22023','Course not found.',
  'An older client cannot list reviews for an invented code');
select throws_ok($$select * from public.list_course_reviews_with_major('zzqa398b')$$,'22023','Course not found.',
  'A direct link cannot list reviews for an invented code');
set local enable_nestloop = off;
set local enable_mergejoin = off;
select throws_ok($$select * from public.list_course_reviews_with_major('zzqa398b')$$,'22023','Course not found.',
  'An empty review table cannot short-circuit course validation under a hash join');
reset enable_mergejoin;
reset enable_nestloop;
select throws_ok($$select public.get_course_review_summary('anything I want')$$,'22023',null,
  'A free-form course name cannot create a review page');
select is(public.get_course_review_summary('TEST X91')->'eligible_terms','[]'::jsonb,
  'Historical eligibility does not claim course membership in old clients');

insert into chosen(name,id)
select t->>'display_name', (t->>'id')::uuid
from jsonb_array_elements(public.get_course_review_summary('TEST X91')->'past_terms') t
where t->>'display_name' in ('Fall 1965','Spring 2002','Spring 2003');
select pg_temp.login(3);
select throws_ok($$select pg_temp.save('TEST X91',pg_temp.item('Spring 2002'))$$,'42501','Verify an SFU email to write a course review.',
  'An archived course and historical term still require a verified SFU mailbox to review');
select pg_temp.login(1);
select is((select count(*) from chosen),3::bigint,'A semester can predate the entire offering catalog');
select throws_ok($$select pg_temp.save('ZZQA 398B',pg_temp.item('Spring 2002'))$$,'22023','Course not found.',
  'Even a verified student with a valid past term cannot introduce a new course');
select is((select count(*) from public.search_review_courses('zzqa398b')),0::bigint,
  'A rejected review leaves no searchable course');
select is((select t->>'display_name' from jsonb_array_elements(
  public.get_course_review_summary('TEST X91')->'past_terms') with ordinality s(t,idx)
  order by idx desc limit 1),'Fall 1965','The first semester is Fall 1965');
select is((select count(*) from public.academic_terms where code='2002-spring'),0::bigint,
  'Browsing does not add a term to the course picker');
select throws_ok($$select pg_temp.save('ZZQA 399B',pg_temp.uid(99))$$,'22023',null,'Invalid term IDs cannot be posted');
select throws_ok(format('select pg_temp.save(%L,%L)', 'ZZQA 399B', md5('campusclutch:review-term:' ||
  (extract(year from now())::integer + 1)::text || '-fall')::uuid), '22023', null,
  'A forged future semester ID cannot be self-reported');
select throws_ok(format('select pg_temp.save(%L,%L)', 'ZZQA 399B', md5('campusclutch:review-term:1965-spring')::uuid),
  '22023', null,'SFU had no Spring 1965 semester');
insert into chosen values ('review',pg_temp.save('zzqa399b',pg_temp.item('Spring 2002')));
select is(pg_temp.save('ZZQA 399B',pg_temp.item('Spring 2002')),pg_temp.item('review'),
  'A retry preserves the original review and grade contribution');
select is(pg_temp.save('ZZQA 399B',pg_temp.item('Spring 2002'),'A'),pg_temp.item('review'),
  'The owner can edit a historical review through the same API');
insert into chosen values ('oldest',pg_temp.save('TEST X91',pg_temp.item('Fall 1965')));
select is((select count(*) from public.course_memberships where profile_id=pg_temp.uid(1)),0::bigint,'Writing never enrolls the student');
select is((select count(*) from public.courses where code='ZZQA 399B'),0::bigint,'Writing never invents a catalog offering');
select is((select count(*) from public.academic_terms where id=pg_temp.item('Spring 2002')),0::bigint,
  'A saved historical review does not add an empty chip to the normal course picker');
select is((public.get_course_review_summary('ZZQA 399B')->'my_reviews'->0->>'term_name'),'Spring 2002',
  'Authors see the semester for their own historical review');

select pg_temp.login(2);
select is((select count(*) from public.list_course_reviews('ZZQA 399B')),1::bigint,'Other students can read past feedback before joining');
select ok((select not is_mine and term_name='Spring 2002' and not (to_jsonb(r) ? 'author_id')
  from public.list_course_reviews('ZZQA 399B') r),'Historical feedback is anonymous to classmates');
select is((public.get_course_review_summary('ZZQA 399B')->>'review_count')::integer,1,'A review edit contributes once');
select is((select (g->>'count')::integer from jsonb_array_elements(public.get_course_review_summary('ZZQA 399B')->'grade_counts') g
  where g->>'grade'='A'),1,'The shared grade distribution uses the updated grade');
select is(public.get_safety_report_target('course_review',pg_temp.item('review'))->>'target_label','ZZQA 399B course review',
  'A code-only historical review can be reported');
select is(public.get_safety_report_target('course_review',pg_temp.item('oldest'))->>'target_label','TEST X91 course review',
  'Archived nonstandard codes remain reportable');
select is(public.delete_my_course_review(pg_temp.item('review')),false,'A classmate cannot remove another student’s historical review');

reset role;
update course_reviews_private.reviews set removed_at=now() where id=pg_temp.item('review');
set local role authenticated;
select is((public.get_course_review_summary('ZZQA 399B')->>'review_count')::integer,0,'Hiding a review removes its ratings');
select throws_ok($$select public.get_safety_report_target('course_review',pg_temp.item('review'))$$,'42501',null,'Hidden evidence is private');
select pg_temp.login(1);
select throws_ok($$select pg_temp.save('ZZQA 399B',pg_temp.item('Spring 2002'),'A')$$,'22023',null,'A stale retry cannot republish hidden content');
insert into chosen values ('revision', pg_temp.save('ZZQA 399B',pg_temp.item('Spring 2002'),'A','Updated experience and practical examples.'));
select isnt(pg_temp.item('revision'),pg_temp.item('review'),'The author can publish a distinct revision');
select is((public.get_course_review_summary('ZZQA 399B')->>'review_count')::integer,1,'Only the visible revision contributes');
reset role;
select ok((select archived_at is not null from course_reviews_private.reviews where id=pg_temp.item('review')),
  'Prior moderation evidence stays separate from the revision');

-- A real import of a semester already used for reviews preserves the term ID.
update public.academic_terms set starts_on='2002-01-07',ends_on='2002-04-25' where code='2002-spring';
-- A form opened before the first term import still resolves to the actual ID.
insert into public.academic_terms(id,code,display_name,year,season,starts_on,ends_on,status)
values (pg_temp.uid(400),'2003-spring','Spring 2003',2003,'spring','2003-01-07','2003-04-25','past');
set local role authenticated;
select is((select id from public.academic_terms where code='2002-spring'),pg_temp.item('Spring 2002'),
  'The offering catalog sees a term only after real dates arrive');
insert into chosen values ('stale form',pg_temp.save('TEST X91',pg_temp.item('Spring 2003')));
select is((select term_id from public.list_course_reviews('TEST X91') where id=pg_temp.item('stale form')),pg_temp.uid(400),
  'A previous synthetic semester ID resolves to the subsequently imported one');
select is(pg_temp.save('TEST X91',pg_temp.uid(400)),pg_temp.item('stale form'),'Imported and pre-import semester IDs update the same review');
reset role;
update public.academic_terms set status='upcoming' where code='2002-spring';
set local role authenticated;
select is(pg_temp.save('ZZQA 399B',pg_temp.item('Spring 2002'),'A+','Updated my previous historical feedback.'),
  pg_temp.item('revision'),'A catalog status change preserves editing of an existing review');
select pg_temp.login(2);
select throws_ok($$select pg_temp.save('ZZQA 399B',pg_temp.item('Spring 2002'))$$,
  '22023', null,'Other students cannot submit a new review of the reclassified term');
select pg_temp.login(1);
select is(public.delete_my_course_review(pg_temp.item('revision')),true,'The author can delete a historical review');
select is((public.get_course_review_summary('ZZQA 399B')->>'review_count')::integer,0,'Removing the revision updates its grade distribution');
reset role;

-- Simulate retained rows from before the directory required a catalog match.
insert into course_reviews_private.reviews(id, author_id, term_id, course_code, difficulty, workload, recommend, comment)
select pg_temp.uid(500+i), pg_temp.uid(1), pg_temp.uid(400), 'ZZQB ' || (500+i), 3, 4, true, 'Historical review.'
from generate_series(1,22) i;
insert into course_reviews_private.reviews(id, author_id, term_id, course_code, difficulty, workload, recommend, grade, comment, tags)
values (pg_temp.uid(600), pg_temp.uid(3), pg_temp.uid(400), 'ZZQB 503', 1, 2, false, 'A', 'Another author’s private review.', array['Useful']);
select ok(not has_function_privilege('anon', 'public.list_my_unlisted_course_reviews(uuid)', 'EXECUTE'),
  'Guest cannot read the author list');
set local role authenticated;
select pg_temp.login(2);
select is_empty($$select * from public.list_my_unlisted_course_reviews()$$, 'Other students see none of these reviews');
select throws_ok($$select public.get_course_review_summary('ZZQB 501')$$,'22023','Course not found.',
  'A stranger cannot distinguish a retained review from an unknown code');
select throws_ok($$select * from public.list_course_reviews('ZZQB 501')$$,'22023','Course not found.',
  'The legacy feed rejects a stranger who knows the code');
select throws_ok($$select * from public.list_course_reviews_with_major('ZZQB 501')$$,'22023','Course not found.',
  'The feed with majors also rejects a stranger who knows the code');
select is(public.delete_my_course_review(pg_temp.uid(501)),false,'Other students cannot delete a retained review');
select pg_temp.login(1);
select is((select count(*) from public.list_my_unlisted_course_reviews()),21::bigint,'The author receives a bounded page with lookahead');
select is((select array_agg(course_code order by id) from public.list_my_unlisted_course_reviews(pg_temp.uid(520))),
  array['ZZQB 521','ZZQB 522'],'Only unlisted reviews beyond the cursor remain');
select is_empty($$select * from public.search_catalog_review_courses('ZZQB 501')$$, 'The author list never adds a public course');
select throws_ok($$select pg_temp.save('ZZQB 501',pg_temp.uid(400))$$,'22023',null,
  'The author cannot post or edit a review of the missing course');
select is(public.delete_my_course_review((select id from public.list_my_unlisted_course_reviews()
  where course_code='ZZQB 501')),true,'The author can find and remove a retained review');
select is_empty($$select * from public.list_my_unlisted_course_reviews() where course_code='ZZQB 501'$$,
  'Deleted reviews disappear from the author list');

-- Older Android clients load the summary and feed together, then take the
-- deletion ID from my_reviews. Two authors share this unlisted code and term.
select is(public.get_course_review_summary(' zzqb503 ') - 'my_reviews', jsonb_build_object(
  'course_code','ZZQB 503', 'title','Your unlisted reviews · Delete only', 'is_unlisted',true, 'review_count',0,
  'average_difficulty',null, 'average_workload',null, 'recommend_percent',null,
  'grade_counts','[]'::jsonb, 'top_tags','[]'::jsonb, 'eligible_terms','[]'::jsonb, 'past_terms','[]'::jsonb),
  'The legacy summary has no public scores, grade distribution, tags or writable terms');
select is((select array_agg((r->>'id')::uuid) from jsonb_array_elements(
  public.get_course_review_summary('ZZQB 503')->'my_reviews') r), array[pg_temp.uid(503)],
  'The summary returns only the signed-in author’s review ID');
select is_empty($$select * from public.list_course_reviews('ZZQB 503')$$,
  'The old feed loads without exposing either author’s review');
select is_empty($$select * from public.list_course_reviews_with_major('zzqb503')$$,
  'The current feed exposes no reviews or majors for the unlisted code');
select throws_ok($$select pg_temp.save('ZZQB 503',pg_temp.uid(400))$$,'22023','Course not found.',
  'The legacy deletion path cannot edit the retained review');
select is(public.delete_my_course_review(pg_temp.uid(600)),false,
  'Sharing a legacy code does not allow deletion of another author’s review');
select is(public.delete_my_course_review((public.get_course_review_summary('ZZQB 503')->'my_reviews'->0->>'id')::uuid),
  true, 'An older client can delete its own review by the ID in the summary');
select is_empty($$select * from public.search_review_courses('ZZQB 503')$$,
  'The legacy search entry disappears even when another author has a review');
select throws_ok($$select public.get_course_review_summary('ZZQB 503')$$,'22023','Course not found.',
  'Deleting the last owned review closes access to its summary');
select pg_temp.login(3);
select is((public.get_course_review_summary('ZZQB 503')->'my_reviews'->0->>'id')::uuid,pg_temp.uid(600),
  'The second author retains access to their own review');
select pg_temp.login(1);
reset role;
update course_reviews_private.reviews set removed_at=clock_timestamp() where id=pg_temp.uid(502);
set local role authenticated;
select ok((select is_hidden from public.list_my_unlisted_course_reviews() where id=pg_temp.uid(502)),
  'The owner can identify a hidden unlisted review');
select ok((public.get_course_review_summary('ZZQB 502')->'my_reviews'->0) @>
  jsonb_build_object('id',pg_temp.uid(502),'is_hidden',true),
  'Older clients can identify their own hidden review before deletion');
select is(public.delete_my_course_review(pg_temp.uid(502)),true,'The owner can archive a hidden review');
select is_empty($$select * from public.list_my_unlisted_course_reviews() where id=pg_temp.uid(502)$$,
  'Archived reviews are no longer offered for deletion');
select is_empty($$select * from public.search_review_courses('ZZQB 502')$$,
  'Archived moderation evidence stays out of legacy search');
select throws_ok($$select public.get_course_review_summary('ZZQB 502')$$,'22023','Course not found.',
  'An archived review alone does not enable the legacy summary');
select throws_ok($$select * from public.list_course_reviews('ZZQB 502')$$,'22023','Course not found.',
  'An archived review alone does not enable the legacy feed');
select throws_ok($$select * from public.list_course_reviews_with_major('ZZQB 502')$$,'22023','Course not found.',
  'An archived review alone does not enable the feed with majors');
reset role;
select ok((select archived_at is not null from course_reviews_private.reviews where id=pg_temp.uid(502)),
  'The existing deletion path preserves hidden moderation evidence');
select * from finish();
rollback;
