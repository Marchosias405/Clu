begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

-- All users, sessions, catalog changes and worker leases roll back together.
create function pg_temp.uid(n integer) returns uuid language sql immutable as $$
  select ('ca7a1000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
create function pg_temp.login(n integer, session_owner integer default null)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.uid(n)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', pg_temp.uid(n), 'role', 'authenticated',
    'session_id', pg_temp.uid(100 + coalesce(session_owner, n)),
    'user_metadata', jsonb_build_object('role', 'admin')
  )::text, true);
end;
$$;

insert into auth.users(id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
select pg_temp.uid(n), 'catalog-fixture-' || n || '@sfu.ca', now(), '{"provider":"email"}', '{"role":"admin"}'
from generate_series(1, 4) n;
insert into auth.sessions(id, user_id, created_at, updated_at)
select pg_temp.uid(n + 100), pg_temp.uid(n), now(), now() from generate_series(1, 4) n;
insert into auth.sessions(id, user_id, created_at, not_after)
values (pg_temp.uid(105), pg_temp.uid(1), now() - interval '1 day', now() - interval '1 hour');
update public.profiles p set display_name = 'Catalog fixture ' || n, major = 'Computing', year_of_study = 2,
  campus_id = (select id from public.campuses where slug = 'burnaby'), onboarding_completed_at = now()
from generate_series(1, 4) n where p.id = pg_temp.uid(n);
select safety_private.assign_staff_role(pg_temp.uid(1), 'admin', true, 'Rollback only fixture');
select safety_private.assign_staff_role(pg_temp.uid(2), 'moderator', true, 'Rollback only fixture');
select safety_private.assign_staff_role(pg_temp.uid(4), 'admin', true, 'Rollback only fixture');
update safety_private.staff_roles set enabled = false where profile_id = pg_temp.uid(4);

select ok(not has_function_privilege(role_name, 'public.admin_course_catalog(text,jsonb)', 'execute'),
  role_name || ' has no admin endpoint grant') from unnest(array['anon','service_role']) role_name;
select ok(not has_function_privilege(role_name, 'public.catalog_worker(text,jsonb)', 'execute'),
  role_name || ' has no worker endpoint grant') from unnest(array['anon','authenticated']) role_name;
select ok(not has_function_privilege(role_name, 'catalog_private.tick()', 'execute'),
  role_name || ' cannot run the scheduler directly') from unnest(array['anon','authenticated','service_role']) role_name;
select ok(not has_table_privilege(role_name, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  role_name || ' cannot access private ' || c.relname)
from pg_class c cross join unnest(array['anon','authenticated','service_role']) role_name
where c.relnamespace = 'catalog_private'::regnamespace and c.relkind in ('r','p');
select ok(c.relrowsecurity and coalesce(r.truncate_guard_attached, false),
  c.relname || ' uses RLS and is enrolled in the database guard')
from pg_class c left join migration_guard_private.protected_relations r on r.relation_id = c.oid
where c.relnamespace = 'catalog_private'::regnamespace and c.relkind in ('r','p');
select ok(not has_table_privilege('authenticated', relation, 'INSERT,UPDATE,DELETE,TRUNCATE'),
  'Student clients cannot write ' || relation) from unnest(array['public.academic_terms','public.courses']) relation;

create function pg_temp.denied(who text) returns setof text language plpgsql as $test$
begin
  return next throws_ok($$select public.admin_course_catalog('dashboard', '{}')$$, '42501', null,
    who || ' cannot view the dashboard');
  return next throws_ok($$select public.admin_course_catalog('fetch', '{"university":"sfu","term_code":"2098-fall"}')$$,
    '42501', null, who || ' cannot enqueue work');
end;
$test$;

set local role anon;
select * from pg_temp.denied('Anonymous user');
select throws_ok($$select public.catalog_worker('claim', '{}')$$, '42501', null, 'Anonymous user cannot claim jobs');
reset role;
set local role authenticated;
select pg_temp.login(3);
select * from pg_temp.denied('Student with forged metadata');
select pg_temp.login(2);
select * from pg_temp.denied('Moderator');
select pg_temp.login(4);
select * from pg_temp.denied('Disabled administrator');
select pg_temp.login(1, 2);
select * from pg_temp.denied('Admin using another session');
select pg_temp.login(1, 5);
select * from pg_temp.denied('Admin with expired session');
select pg_temp.login(1);
select throws_ok($$select public.catalog_worker('claim', '{}')$$, '42501', null,
  'Even an administrator cannot impersonate a worker');
reset role;

-- Isolate the test from other terms' schedules. A review-only placeholder
-- must keep its identity when the official calendar is added.
update catalog_private.settings set refresh_enabled = false, next_refresh_at = null;
insert into public.academic_terms(id, code, display_name, year, season, status, review_only)
values (pg_temp.uid(10), '2098-fall', 'Fall 2098', 2098, 'fall', 'past', true);
insert into course_reviews_private.reviews(id, author_id, term_id, course_code, difficulty, workload, recommend, comment)
values (pg_temp.uid(13), pg_temp.uid(3), pg_temp.uid(10), 'CMPT 120', 3, 4, true, 'Review before calendar import.');

create function pg_temp.term(payload jsonb) returns jsonb language sql as $$
  select item from jsonb_array_elements(payload->'terms') item where item->>'code' = '2098-fall';
$$;
create function pg_temp.request(action text, params jsonb default '{}') returns jsonb language sql as $$
  select public.admin_course_catalog(action, '{"university":"sfu","term_code":"2098-fall"}'::jsonb || params);
$$;
create function pg_temp.add_term(params jsonb default '{}') returns jsonb language sql as $$
  select public.admin_course_catalog('add_term', '{
    "university":"sfu","year":2098,"season":"fall","starts_on":"2098-09-01","ends_on":"2098-12-20",
    "refresh_enabled":false
  }'::jsonb || params);
$$;

set local role authenticated;
-- Reproduce a Fall term saved in the Summer months on an empty test calendar.
savepoint empty_term;
select ok(public.admin_course_catalog('add_term', '{"university":"sfu","season":"fall","year":2097,
 "starts_on":"2097-05-07","ends_on":"2097-08-31"}') @> '{"terms":[{"code":"2097-fall"}]}', 'Add a semester with incorrect dates');
create function pg_temp.correct_term(patch jsonb default '{}') returns jsonb language sql as $f$
  select public.admin_course_catalog('edit_term', jsonb_build_object('id',
    (select id from public.academic_terms where code = '2097-fall')) ||
    '{"university":"sfu","term_code":"2097-fall","expected_start":"2097-05-07","expected_end":"2097-08-31",
      "expected_refresh":false,"year":2097,"season":"summer","starts_on":"2097-05-01","ends_on":"2097-08-31","refresh_enabled":false}'::jsonb || patch);
$f$;
select throws_ok($$select pg_temp.correct_term('{"expected_start":"2097-05-01"}')$$, '40001', null, 'Reject a stale edit');
select throws_ok($$select pg_temp.correct_term('{"season":"fall"}')$$, '22023', null, 'Month bounds must match the selected season');
select pg_temp.login(3);
select throws_ok($$select pg_temp.correct_term()$$, '42501', null, 'Student cannot edit semesters');
select pg_temp.login(1);
savepoint worker_active;
select ok(public.admin_course_catalog('fetch','{"university":"sfu","term_code":"2097-fall"}') is not null, 'Queue test work');
select throws_ok($$select pg_temp.correct_term()$$, '40001', null, 'Cannot move a semester underneath a fetch');
rollback to worker_active;
select ok(pg_temp.correct_term() @> '{"terms":[{"code":"2097-summer","display_name":"Summer 2097",
  "starts_on":"2097-05-01","ends_on":"2097-08-31"}]}', 'Correct a wrong semester in place');
select is((select count(*) from public.academic_terms where code = '2097-fall'), 0::bigint, 'No stray Fall term');
rollback to empty_term;
select ok(public.admin_course_catalog('dashboard', '{}') @> '{"universities":[
  {"code":"sfu","name":"Simon Fraser University","timezone":"America/Vancouver"}]}',
  'Administrator sees the university and calendar timezone');
select is(pg_temp.term(public.admin_course_catalog('dashboard', '{}')), null::jsonb,
  'Unscheduled review-only terms are excluded');
select throws_ok(format('select pg_temp.add_term(%L)', patch), '22023', null, description)
from (values
  ('{"university":"unknown"}', 'Reject an unknown university'),
  ('{"season":"winter"}', 'Reject an unsupported semester'),
  ('{"starts_on":"2098-12-20"}', 'Reject equal boundaries'),
  ('{"ends_on":"2098-08-31"}', 'Reject an end before the start'),
  ('{"ends_on":"2099-01-01"}', 'Reject a date outside the selected year'),
  ('{"year":2001,"starts_on":"2001-09-01","ends_on":"2001-12-20"}', 'Reject past dates')
) invalid(patch,description);
select ok(pg_temp.term(pg_temp.add_term()) @> '{
  "university":"sfu","code":"2098-fall","display_name":"Fall 2098","year":2098,"season":"fall",
  "starts_on":"2098-09-01","ends_on":"2098-12-20","status":"upcoming","offering_count":0,
  "refresh_enabled":false,"next_refresh_at":null,"job":null
}', 'Adding a term returns its complete initial state');
select is((select id from public.academic_terms where code = '2098-fall'), pg_temp.uid(10),
  'Calendar promotion retains the review term ID');
select is((select review_only from public.academic_terms where id = pg_temp.uid(10)), false,
  'Calendar promotion clears the review-only flag');
select throws_ok($$select pg_temp.add_term('{"season":"summer","starts_on":"2098-05-01","ends_on":"2098-09-01"}')$$,
  '22023', null, 'End and start dates are inclusive when checking overlaps');
select ok(pg_temp.term(pg_temp.request('fetch')) @> '{"job":{"status":"queued","origin":"manual"}}',
  'Manual fetch queues a job without a scheduled refresh');
select throws_ok($$select pg_temp.request('fetch')$$, '40001', null, 'Duplicate fetch cannot queue a second job');
reset role;
select ok(exists (select 1 from course_reviews_private.reviews r join public.academic_terms t on t.id = r.term_id
  where r.id = pg_temp.uid(13) and r.author_id = pg_temp.uid(3) and t.id = pg_temp.uid(10)
    and r.course_code = 'CMPT 120' and r.comment = 'Review before calendar import.' and r.archived_at is null),
  'The original author and review remain linked to the promoted semester');

-- A worker may stage source data and renew a lease. Only the admin RPC can
-- make the preview visible to students.
create temp table claims (name text primary key, payload jsonb not null);
grant insert, select on claims to service_role;
grant select on claims to authenticated;
create function pg_temp.job(key text) returns jsonb language sql as $$
  select jsonb_build_object('job_id', payload->'job_id') from claims where name = key;
$$;
create function pg_temp.lease(key text) returns jsonb language sql as $$
  select pg_temp.job(key) || jsonb_build_object('lease_id', payload->'lease_id') from claims where name = key;
$$;
create function pg_temp.preview(key text, kind text, pos integer default 0) returns jsonb language sql as $$
  select public.admin_course_catalog('preview', pg_temp.job(key) || jsonb_build_object('kind', kind, 'offset', pos));
$$;
create function pg_temp.approve(key text, gaps boolean default false) returns jsonb language sql as $$
  select public.admin_course_catalog('approve', pg_temp.job(key) || jsonb_build_object('allow_gaps', gaps));
$$;
create function pg_temp.offering(n integer, fetched timestamptz default now()) returns jsonb language sql as $$
  select jsonb_build_object('code', 'CMPT ' || n, 'title', 'Catalog course ' || n, 'campus_slug', 'burnaby',
    'units', 3, 'degree_level', 'undergraduate', 'delivery_mode', 'in_person', 'source_fetched_at', fetched,
    'source_sections', jsonb_build_array(jsonb_build_object('section', 'D100', 'section_code', 'LEC', 'units', 3,
      'source_url', 'https://www.sfu.ca/bin/wcm/course-outlines?2098/fall/cmpt/' || n || '/d100',
      'source_fetched_at', fetched)));
$$;
create function pg_temp.stage(key text, rows jsonb, errors integer default 0, quarantined integer default 0)
returns jsonb language sql as $$
  select public.catalog_worker('stage', pg_temp.lease(key) ||
    jsonb_build_object('rows', rows, 'source_errors', errors, 'quarantined', quarantined));
$$;
create function pg_temp.worker() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end;
$$;

set local role service_role;
select pg_temp.worker();
select throws_ok($$select public.admin_course_catalog('dashboard', '{}')$$, '42501', null,
  'Worker service cannot use the admin endpoint');
insert into claims values ('initial', public.catalog_worker('claim', '{}'));
select ok(payload @> '{"university":"sfu","term":{"code":"2098-fall","year":2098,"season":"fall",
    "display_name":"Fall 2098","starts":"2098-09-01","ends":"2098-12-20"}}'
  and (payload->>'job_id')::uuid is not null and (payload->>'lease_id')::uuid is not null,
  'The worker receives the selected term and a lease') from claims where name = 'initial';
select is(public.catalog_worker('claim', '{}'), null::jsonb, 'Two workers cannot claim the same job');
select throws_ok($$select public.catalog_worker('heartbeat',
  pg_temp.job('initial') || jsonb_build_object('lease_id', pg_temp.uid(901)))$$,
  '40001', null, 'A fabricated lease cannot renew the job');
reset role;
-- Another managed semester ends while the only worker is busy fetching.
insert into public.academic_terms(id, code, display_name, year, season, starts_on, ends_on, status)
values (pg_temp.uid(12), '2002-summer', 'Summer 2002', 2002, 'summer', '2002-05-01', '2002-08-31', 'current');
insert into catalog_private.settings(term_id, university) values (pg_temp.uid(12), 'sfu');
set local role service_role;
select ok(public.catalog_worker('heartbeat', pg_temp.lease('initial')) @> '{"ok":true}', 'A valid worker renews the job');
reset role;
select is((select status from public.academic_terms where id = pg_temp.uid(12)), 'past',
  'A worker heartbeat handles rollover during a long fetch');
set local role service_role;
select throws_ok($$select pg_temp.stage('initial', jsonb_build_array(pg_temp.offering(120) || '{"units":2}'))$$,
  '22023', null, 'Ineligible source rows cannot enter a preview');
select ok(pg_temp.stage('initial', (select jsonb_agg(pg_temp.offering(n)) from generate_series(120, 150) n))
  @> '{"ok":true}', 'Stage more than one page of additions');
select throws_ok($$select pg_temp.stage('initial', jsonb_build_array(pg_temp.offering(120)))$$, '40001', null,
  'A consumed lease cannot overwrite a completed preview');
reset role;

set local role authenticated;
select pg_temp.login(3);
select is((select count(*) from public.search_course_catalog(pg_temp.uid(10))), 0::bigint,
  'Staging has no impact on student search results');
select throws_ok($$select pg_temp.preview('initial', 'added')$$, '42501', null, 'Knowing a job ID grants no preview access');
select throws_ok($$select pg_temp.approve('initial')$$, '42501', null, 'Knowing a job ID cannot authorize approval');
select pg_temp.login(1);
select ok(pg_temp.term(public.admin_course_catalog('dashboard', '{}')) @> '{"offering_count":0,
  "job":{"status":"ready","counts":{"added":31,"changed":0,"missing":0,"unchanged":0}}}',
  'Ready job reports additions and leaves the live count unchanged');
select ok((d->>'server_now')::timestamptz between now() and clock_timestamp()
  and (pg_temp.term(d)->>'term_ends_at')::timestamptz = ('2098-12-21'::timestamp at time zone 'America/Vancouver')
  and (pg_temp.term(d)#>>'{job,review_expires_at}')::timestamptz =
    (pg_temp.term(d)#>>'{job,finished_at}')::timestamptz + interval '7 days',
  'Dashboard includes the server clock, exclusive local term cutoff and review deadline')
  from (select public.admin_course_catalog('dashboard', '{}') d) response;
select is(jsonb_array_length(pg_temp.preview('initial', 'added')->'rows'), 30, 'Preview is capped at 30 rows');
select ok(pg_temp.preview('initial', 'added', 30) @> (pg_temp.job('initial') || '{
  "kind":"added","offset":30,"total":31,"rows":[{"code":"CMPT 150","campus_slug":"burnaby","before":null,
  "after":{"title":"Catalog course 150","units":3,"delivery_mode":"in_person","status":"active"}}]}'),
  'The final page has the last addition and its proposed public fields');
select ok(pg_temp.term(pg_temp.approve('initial')) @> '{"offering_count":31,"job":{"status":"approved"}}',
  'Explicit approval publishes the staged additions');
select throws_ok($$select pg_temp.approve('initial')$$, '40001', null, 'An approved job cannot publish twice');
select pg_temp.login(3);
select is((select count(*) from public.search_course_catalog(pg_temp.uid(10), '', null, null, 100)), 31::bigint,
  'Approved additions are visible once in student search');
select pg_temp.login(1);
select ok(pg_temp.term(pg_temp.request('fetch')) @> '{"job":{"status":"queued"}}', 'An approved term can be refreshed');
reset role;
set local role service_role;
select pg_temp.worker();
insert into claims values ('repeat', public.catalog_worker('claim', '{}'));
select ok(pg_temp.stage('repeat', (select jsonb_agg(pg_temp.offering(n, now() + interval '1 second') order by n desc)
  from generate_series(120,150) n)) @> '{"ok":true}', 'Fetch identical offerings in a different order at a later time');
reset role;
set local role authenticated;
select pg_temp.login(1);
select ok(pg_temp.term(pg_temp.approve('repeat')) @> '{"offering_count":31,"job":{"status":"approved",
  "counts":{"added":0,"changed":0,"missing":0,"unchanged":31}}}', 'Repeat imports are idempotent');
reset role;
select is((select count(*) from public.courses where term_id = pg_temp.uid(10) and source_fetched_at = now()),
  31::bigint, 'Timestamp-only differences do not rewrite live offerings');

-- Preserve identifiers and memberships across a mixed update. Course 148
-- returns from archive, 149 stays archived and 150 disappears from the source.
update public.courses set status = 'archived' where term_id = pg_temp.uid(10) and code in ('CMPT 148','CMPT 149');
insert into public.courses(id, code, title, campus_id, term_id)
select pg_temp.uid(11), 'CMPT 199', 'Manual offering', id, pg_temp.uid(10) from public.campuses where slug = 'burnaby';
insert into public.course_memberships(course_id, profile_id, status)
select id, pg_temp.uid(3), 'enrolled' from public.courses where term_id = pg_temp.uid(10) and code in ('CMPT 120','CMPT 150');
create temp table original as select * from public.courses where term_id = pg_temp.uid(10);

set local role authenticated;
select pg_temp.login(1);
select ok(pg_temp.term(pg_temp.request('fetch')) @> '{"job":{"status":"queued"}}', 'Queue a mixed update');
reset role;
set local role service_role;
select pg_temp.worker();
insert into claims values ('mixed', public.catalog_worker('claim', '{}'));
select throws_ok($$select pg_temp.stage('mixed', jsonb_build_array(pg_temp.offering(199)))$$,
  '40001', null, 'A matching manual course cannot be replaced by an import');
select throws_ok($$select pg_temp.stage('mixed', jsonb_build_array(pg_temp.offering(120), pg_temp.offering(120)))$$,
  '22023', null, 'Duplicate campus offerings are rejected');
select throws_ok($$select pg_temp.stage('mixed', jsonb_build_array(
  jsonb_set(pg_temp.offering(120), '{source_sections,0,source_url}', '"https://example.test/untrusted"')))$$,
  '22023', null, 'Source URLs are checked against the expected SFU term and section');
select ok(pg_temp.stage('mixed', (select jsonb_agg(pg_temp.offering(n)) from generate_series(121,148) n)
    || jsonb_build_array(pg_temp.offering(120) || '{"title":"Revised title"}',
                         pg_temp.offering(151) || '{"campus_slug":null,"delivery_mode":"online"}'), 2, 1)
  @> '{"ok":true}', 'The worker can submit valid offerings with declared gaps');
reset role;
select results_eq($$select * from public.courses where term_id = pg_temp.uid(10) order by id$$,
  $$select * from original order by id$$, 'The entire live catalog remains intact before approval');

set local role authenticated;
select pg_temp.login(1);
select ok(pg_temp.term(public.admin_course_catalog('dashboard', '{}')) @> '{"job":{
  "status":"ready","source_errors":2,"quarantined":1,"counts":{"added":1,"changed":2,"missing":1,"unchanged":27}}}',
  'Only missing active SFU offerings count toward the review');
select ok(pg_temp.preview('mixed', 'changed') @> '{"total":2,"rows":[
  {"code":"CMPT 120","before":{"title":"Catalog course 120"},"after":{"title":"Revised title"}},
  {"code":"CMPT 148","before":{"status":"archived"},"after":{"status":"active"}}]}',
  'The admin sees title edits and proposed reactivation');
select ok(pg_temp.preview('mixed', 'missing') @> '{"total":1,"rows":[
  {"code":"CMPT 150","before":{"status":"active"},"after":null}]}',
  'Missing active offerings are clearly flagged');
select ok(pg_temp.preview('mixed', 'added') @> '{"total":1,"rows":[
  {"code":"CMPT 151","campus_slug":null,"before":null,"after":{"delivery_mode":"online"}}]}',
  'Online additions may have no campus');
select throws_ok($$select pg_temp.approve('mixed')$$, '22023', null, 'A partial scrape requires acknowledgement');
select throws_ok($$select public.admin_course_catalog('approve', pg_temp.job('mixed') || '{"allow_gaps":"true"}')$$,
  '22023', null, 'A string is not explicit acknowledgement');
select ok(pg_temp.term(pg_temp.approve('mixed', true)) @> '{"offering_count":31,"job":{"status":"approved"}}',
  'An acknowledged review applies only the requested changes');
reset role;
select is((select title from public.courses where id = (select id from original where code = 'CMPT 120')),
  'Revised title', 'An edit retains the original course ID');
select is((select status from public.courses where id = (select id from original where code = 'CMPT 148')),
  'active', 'Only the reviewed archived offering reopens');
select results_eq($$select * from public.courses where term_id = pg_temp.uid(10)
    and code not in ('CMPT 120','CMPT 148','CMPT 151') order by id$$,
  $$select * from original where code not in ('CMPT 120','CMPT 148') order by id$$,
  'Missing, unchanged, archived and unmanaged courses are preserved byte for byte');
select is((select count(*) from public.course_memberships m join original o on m.course_id = o.id
  where m.profile_id = pg_temp.uid(3) and m.status = 'enrolled'), 2::bigint, 'Edited and missing courses keep their members');
select ok((select decided_by = pg_temp.uid(1) and incoming is null and changes is null and baseline is null
  from catalog_private.jobs where id = (pg_temp.job('mixed')->>'job_id')::uuid),
  'Approval records the administrator and releases staged data');

-- Exercise scheduler ticks via real service claims. No waits or cron are
-- needed because the due time and lease are local transaction fixtures.
set local role authenticated;
select pg_temp.login(1);
select ok((pg_temp.term(pg_temp.request('set_refresh', '{"enabled":true}'))->>'next_refresh_at')::timestamptz
  between now() + interval '7 days' and clock_timestamp() + interval '7 days', 'Weekly refresh sets a future due date');
reset role;
update catalog_private.settings set next_refresh_at = now() - interval '1 minute' where term_id = pg_temp.uid(10);
set local role authenticated;
select pg_temp.login(1);
select ok(pg_temp.term(pg_temp.request('set_refresh', '{"enabled":false}')) @>
  '{"refresh_enabled":false,"next_refresh_at":null,"job":{"status":"approved"}}',
  'Turning off a due schedule does not enqueue a new job');
select ok(pg_temp.term(pg_temp.request('set_refresh', '{"enabled":true}')) @> '{"refresh_enabled":true}',
  'An administrator can re-enable weekly checks');
reset role;
update catalog_private.settings set next_refresh_at = now() - interval '1 minute' where term_id = pg_temp.uid(10);
set local role authenticated;
select pg_temp.login(1);
select ok(pg_temp.term(pg_temp.request('fetch')) @> '{"job":{"status":"queued","origin":"manual"}}',
  'A manual fetch takes priority when weekly refresh is due');
select throws_ok($$select pg_temp.request('fetch')$$, '40001', null, 'Preexisting work still blocks a second fetch');
reset role;
select ok((select next_refresh_at >= now() + interval '7 days' from catalog_private.settings where term_id = pg_temp.uid(10)),
  'A manual fetch postpones the weekly due time');
set local role service_role;
select pg_temp.worker();
insert into claims values ('new-campus', public.catalog_worker('claim', '{}'));
select ok(pg_temp.stage('new-campus', jsonb_build_array(pg_temp.offering(160) || '{"campus_slug":"surrey"}'))
  @> '{"ok":true}', 'Stage a new offering for a campus not previously used in this semester');
reset role;
update public.campuses set slug = 'surrey-renamed' where slug = 'surrey';
set local role authenticated;
select pg_temp.login(1);
select throws_ok($$select pg_temp.approve('new-campus')$$, '40001', 'The campus changed. Fetch a new preview.',
  'A missing campus never turns a reviewed in-person offering into a campusless one');
reset role;
update public.campuses set slug = 'surrey' where slug = 'vancouver';
set local role authenticated;
select pg_temp.login(1);
select throws_ok($$select pg_temp.approve('new-campus')$$, '40001', 'The campus changed. Fetch a new preview.',
  'A different campus under the reviewed slug also invalidates approval');
select ok(pg_temp.term(public.admin_course_catalog('discard', pg_temp.job('new-campus'))) @> '{"job":{"status":"discarded"}}',
  'Discard the invalidated preview');
reset role;
update public.campuses set slug = 'vancouver' where slug = 'surrey';
update public.campuses set slug = 'surrey' where slug = 'surrey-renamed';
select is((select count(*) from public.courses where term_id = pg_temp.uid(10) and code = 'CMPT 160'),
  0::bigint, 'Neither failed approval publishes a row');
update catalog_private.settings set next_refresh_at = now() - interval '1 minute' where term_id = pg_temp.uid(10);
set local role service_role;
select pg_temp.worker();
insert into claims values ('scheduled', public.catalog_worker('claim', '{}'));
select is(public.catalog_worker('claim', '{}'), null::jsonb, 'A due schedule queues only once');
reset role;
select ok((select j.origin = 'scheduled' and j.status = 'running' and s.next_refresh_at >= now() + interval '7 days'
  from catalog_private.jobs j join catalog_private.settings s using (term_id)
  where j.id = (pg_temp.job('scheduled')->>'job_id')::uuid), 'A due job is leased and advances the schedule');
set local role authenticated;
select pg_temp.login(1);
select ok(pg_temp.term(pg_temp.request('set_refresh', '{"enabled":false}')) @>
  '{"refresh_enabled":false,"next_refresh_at":null,"job":{"status":"running"}}',
  'Turning off refresh leaves an already running job alone');
reset role;
update catalog_private.jobs set lease_until = now() - interval '1 second'
  where id = (pg_temp.job('scheduled')->>'job_id')::uuid;
-- Exercise the inner write without the public RPC's earlier lease guard.
-- This models an expiry during the courses lock wait without a timed sleep.
select throws_ok($$select catalog_private.stage(j, jsonb_build_object(
    'rows', jsonb_build_array(pg_temp.offering(121)), 'source_errors', 0, 'quarantined', 0))
  from catalog_private.jobs j where j.id = (pg_temp.job('scheduled')->>'job_id')::uuid$$,
  '40001', 'The worker lease or semester has ended.', 'Staging rechecks expiry at the ready transition');
set local role service_role;
select pg_temp.worker();
select throws_ok($$select pg_temp.stage('scheduled', jsonb_build_array(pg_temp.offering(121)))$$,
  '40001', null, 'A stale worker cannot stage after lease expiry');
reset role;
set local role authenticated;
select pg_temp.login(1);
select ok(pg_temp.term(public.admin_course_catalog('dashboard', '{}')) @> '{"job":{"status":"failed"}}',
  'Expired worker leases stop blocking future fetches');
select ok(pg_temp.term(pg_temp.request('set_refresh', '{"enabled":false}')) @>
  '{"refresh_enabled":false,"next_refresh_at":null}', 'Disable clears the due date');
select ok(pg_temp.term(pg_temp.request('fetch')) @> '{"job":{"status":"queued"}}', 'Manual fetch remains available');
reset role;

-- An edit after staging must invalidate the entire preview. The changed
-- existing row here was counted as unchanged in the original comparison.
set local role service_role;
select pg_temp.worker();
insert into claims values ('stale', public.catalog_worker('claim', '{}'));
select ok(pg_temp.stage('stale', jsonb_build_array(pg_temp.offering(121), pg_temp.offering(152)), 0, 1)
  @> '{"ok":true}', 'Worker reports a quarantine without a source error');
reset role;
set local role authenticated;
select pg_temp.login(1);
select throws_ok($$select pg_temp.approve('stale')$$, '22023', null, 'A quarantine alone requires acknowledgement');
reset role;
update public.courses set title = 'Newer independent edit' where term_id = pg_temp.uid(10) and code = 'CMPT 121';
set local role authenticated;
select pg_temp.login(1);
select throws_ok($$select pg_temp.approve('stale', true)$$, '40001', null, 'An intervening edit invalidates the preview');
select ok(pg_temp.term(public.admin_course_catalog('discard', pg_temp.job('stale'))) @> '{"job":{"status":"discarded"}}',
  'Admin can discard a stale review');
select throws_ok($$select pg_temp.approve('stale', true)$$, '40001', null, 'Discarded review cannot be published');
select ok(pg_temp.term(pg_temp.request('fetch')) @> '{"job":{"status":"queued"}}', 'Discard unblocks a fresh fetch');
reset role;
set local role service_role;
select pg_temp.worker();
insert into claims values ('old', public.catalog_worker('claim', '{}'));
select ok(pg_temp.stage('old', jsonb_build_array(pg_temp.offering(152)), 1, 0) @> '{"ok":true}',
  'A source error is recorded independently');
reset role;
set local role authenticated;
select pg_temp.login(1);
select throws_ok($$select pg_temp.approve('old')$$, '22023', null, 'A source error alone requires acknowledgement');
reset role;
update catalog_private.jobs set finished_at = now() - interval '7 days' where id = (pg_temp.job('old')->>'job_id')::uuid;
set local role authenticated;
select pg_temp.login(1);
select throws_ok($$select pg_temp.approve('old', true)$$, '40001', null, 'A week-old snapshot cannot be approved');
select ok(pg_temp.term(public.admin_course_catalog('dashboard', '{}')) @> '{"job":{"status":"failed"}}',
  'Expired reviews release the queue');
reset role;
select is((select count(*) from public.courses where term_id = pg_temp.uid(10) and code = 'CMPT 152'), 0::bigint,
  'Stale, discarded and expired previews publish no additions');

set local role authenticated;
select pg_temp.login(1);
select ok(pg_temp.term(public.admin_course_catalog('discard', jsonb_build_object('job_id',
  pg_temp.term(pg_temp.request('fetch'))#>'{job,id}'))) @> '{"job":{"status":"discarded"}}',
  'An admin may cancel queued work');
select ok(pg_temp.term(pg_temp.request('fetch')) @> '{"job":{"status":"queued"}}', 'Replacement work is queued');
reset role;
set local role service_role;
select pg_temp.worker();
insert into claims values ('running', public.catalog_worker('claim', '{}'));
reset role;
set local role authenticated;
select pg_temp.login(1);
select ok(pg_temp.term(public.admin_course_catalog('discard', pg_temp.job('running'))) @> '{"job":{"status":"discarded"}}',
  'An admin may cancel in-flight work');
select ok(pg_temp.term(pg_temp.request('fetch')) @> '{"job":{"status":"queued"}}', 'A canceled lease frees the queue');
reset role;
set local role service_role;
select pg_temp.worker();
select throws_ok($$select public.catalog_worker('fail', pg_temp.lease('running'))$$,
  '40001', null, 'A canceled worker cannot report failure for the replacement job');
insert into claims values ('failed', public.catalog_worker('claim', '{}'));
select ok(public.catalog_worker('fail', pg_temp.lease('failed')) @> '{"ok":true}', 'A worker can report fetch failure');
reset role;
select ok((select status = 'failed' and lease_id is null and lease_until is null
  from catalog_private.jobs where id = (pg_temp.job('failed')->>'job_id')::uuid), 'Failure releases the lease');

-- Keep the date fixtures away from midnight even when this suite runs in
-- Vancouver's last hour. Only the rolled-back school clock changes. The
-- dashboard test above independently verifies the exact Vancouver boundary.
update catalog_private.universities set timezone = 'UTC'
  where code = 'sfu' and (clock_timestamp() at time zone timezone)::time >= time '23:00';
create function pg_temp.today() returns date language sql volatile as $$
  select (clock_timestamp() at time zone u.timezone)::date from catalog_private.universities u where code = 'sfu';
$$;
update public.academic_terms set starts_on = pg_temp.today(), ends_on = pg_temp.today() + 1 where id = pg_temp.uid(10);
select catalog_private.tick();
select is((select status from public.academic_terms where id = pg_temp.uid(10)), 'current',
  'An upcoming term rolls over on its local start date');
update public.academic_terms set starts_on = pg_temp.today() - 1, ends_on = pg_temp.today() where id = pg_temp.uid(10);
set local role authenticated;
select pg_temp.login(1);
select ok(pg_temp.term(pg_temp.request('set_refresh', '{"enabled":true}')) @> '{"status":"current","refresh_enabled":true}',
  'The last day is current and refreshable');
select ok(pg_temp.term(pg_temp.request('fetch')) @> '{"job":{"status":"queued"}}', 'Start a final-day review');
reset role;
set local role service_role;
select pg_temp.worker();
insert into claims values ('final-day', public.catalog_worker('claim', '{}'));
select ok(pg_temp.stage('final-day', jsonb_build_array(pg_temp.offering(121))) @> '{"ok":true}',
  'Staging includes the last local day of a semester');
reset role;
set local role authenticated;
select pg_temp.login(1);
select ok(pg_temp.term(public.admin_course_catalog('discard', pg_temp.job('final-day'))) @>
  '{"job":{"status":"discarded"}}', 'Release the final-day preview');
select ok(pg_temp.term(pg_temp.request('fetch')) @> '{"job":{"status":"queued"}}', 'Start a fetch across midnight');
reset role;
set local role service_role;
select pg_temp.worker();
insert into claims values ('midnight', public.catalog_worker('claim', '{}'));
reset role;
update public.academic_terms set starts_on = pg_temp.today() - 2, ends_on = pg_temp.today() - 1 where id = pg_temp.uid(10);
set local role service_role;
select pg_temp.worker();
select throws_ok($$select pg_temp.stage('midnight', jsonb_build_array(pg_temp.offering(121)))$$,
  '40001', 'The worker lease or semester has ended.', 'Staging rejects a past term before the next scheduler tick');
select is(public.catalog_worker('heartbeat', pg_temp.lease('midnight')), '{"ok":false}'::jsonb,
  'A heartbeat never acknowledges a lease cleared by rollover');
reset role;
select ok((select j.status = 'failed' and j.lease_id is null and j.lease_until is null
    and t.status = 'past' and not s.refresh_enabled and s.next_refresh_at is null
  from catalog_private.jobs j join catalog_private.settings s using (term_id)
  join public.academic_terms t on t.id = j.term_id where j.id = (pg_temp.job('midnight')->>'job_id')::uuid),
  'A rejected heartbeat keeps the rollover and lease cleanup');

-- Repeat rollover with queued work, before the worker has taken its lease.
update public.academic_terms set starts_on = pg_temp.today() - 1, ends_on = pg_temp.today() where id = pg_temp.uid(10);
set local role authenticated;
select pg_temp.login(1);
select ok(pg_temp.term(pg_temp.request('set_refresh', '{"enabled":true}')) @> '{"refresh_enabled":true}',
  'Restore the final-day schedule fixture');
select ok(pg_temp.term(pg_temp.request('fetch')) @> '{"job":{"status":"queued"}}', 'Work may be queued on the last day');
reset role;
update public.academic_terms set starts_on = pg_temp.today() - 2, ends_on = pg_temp.today() - 1 where id = pg_temp.uid(10);
set local role service_role;
select pg_temp.worker();
select is(public.catalog_worker('claim', '{}'), null::jsonb, 'A worker does not claim a job after term end');
reset role;
select is((select status from public.academic_terms where id = pg_temp.uid(10)), 'past',
  'A worker tick moves the public term to past without an administrator');
set local role authenticated;
select pg_temp.login(1);
select ok(pg_temp.term(public.admin_course_catalog('dashboard', '{}')) @>
  '{"status":"past","refresh_enabled":false,"next_refresh_at":null,"job":{"status":"failed"}}',
  'Rollover stops existing jobs and future refreshes');
select throws_ok($$select pg_temp.request('fetch')$$, '22023', null, 'Past terms cannot be fetched');
select throws_ok($$select pg_temp.request('set_refresh', '{"enabled":true}')$$, '22023', null,
  'Past schedules cannot be re-enabled');
select ok(pg_temp.term(pg_temp.request('set_refresh', '{"enabled":false}')) @>
  '{"refresh_enabled":false,"next_refresh_at":null}', 'An admin can still disable refresh on a past semester');
reset role;

set constraints all immediate;
-- Model midnight between tick and the write without sleeping or replacing the
-- scheduler. Suppress just this fixture's current-to-past update until rollback.
create function pg_temp.defer_test_rollover() returns trigger language plpgsql as $$
begin
  return null;
end;
$$;
create trigger defer_test_rollover before update of status on public.academic_terms
  for each row when (old.id = pg_temp.uid(10) and old.status = 'current' and new.status = 'past')
  execute function pg_temp.defer_test_rollover();
update public.academic_terms set status = 'current' where id = pg_temp.uid(10);
set local role authenticated;
select pg_temp.login(1);
select throws_ok($$select pg_temp.request('fetch')$$, '22023', null,
  'A stale current status cannot allow a manual fetch after the local end date');
select throws_ok($$select pg_temp.request('set_refresh', '{"enabled":true}')$$, '22023', null,
  'A stale current status cannot allow weekly refresh after the local end date');
reset role;
select ok(not exists (select 1 from catalog_private.jobs where term_id = pg_temp.uid(10) and status = 'queued'),
  'Rejected manual fetch leaves the queue unchanged');
update catalog_private.settings set refresh_enabled = true, next_refresh_at = clock_timestamp() + interval '1 day'
  where term_id = pg_temp.uid(10);
set local role authenticated;
select ok(pg_temp.term(pg_temp.request('set_refresh', '{"enabled":false}')) @>
  '{"status":"current","refresh_enabled":false,"next_refresh_at":null}',
  'A stale term can still have its schedule disabled');
reset role;

insert into public.academic_terms(id, code, display_name, year, season, starts_on, ends_on, status) values
  (pg_temp.uid(14), '2099-spring', 'Spring 2099', 2099, 'spring', '2099-01-01', '2099-04-30', 'upcoming'),
  (pg_temp.uid(15), '2099-summer', 'Summer 2099', 2099, 'summer', '2099-05-01', '2099-08-31', 'upcoming');
insert into catalog_private.settings(term_id, university) values (pg_temp.uid(14), 'sfu'), (pg_temp.uid(15), 'sfu');
insert into catalog_private.jobs(term_id, origin, created_at) values
  (pg_temp.uid(10), 'scheduled', now() - interval '3 minutes'),
  (pg_temp.uid(15), 'manual', now() - interval '1 minute'),
  (pg_temp.uid(14), 'manual', now() - interval '2 minutes');
set local role service_role;
select pg_temp.worker();
select is(public.catalog_worker('claim', '{}') #>> '{term,code}', '2099-spring',
  'A worker skips a just-ended semester and claims the oldest eligible job in the same poll');
select is(public.catalog_worker('claim', '{}') #>> '{term,code}', '2099-summer',
  'The next eligible job remains claimable despite the expired queue head');
select is(public.catalog_worker('claim', '{}'), null::jsonb, 'The expired job never receives a lease');
reset role;
select lives_ok($$select migration_guard_private.verify_scope_enrollment()$$,
  'Database protection remains intact after catalog operations');
select * from finish();
rollback;
