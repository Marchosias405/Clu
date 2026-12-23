-- Clu local development seed data.
--
-- Schema changes belong in version-controlled migration files.
-- These records are development fixtures only.
-- Never add production credentials, real student accounts, or private data.

-- =========================================================
-- Academic terms
-- =========================================================
--
-- Keep the fixture identities stable for tests and make their dates agree
-- with their status whenever a developer or CI creates a local database.
-- The hosted catalog uses the school's published dates.

insert into public.academic_terms (
  id,
  code,
  display_name,
  year,
  season,
  starts_on,
  ends_on,
  status
)
values
  (
    '10000000-0000-4000-8000-000000000001',
    '2026-spring',
    'Spring 2026',
    2026,
    'spring',
    (statement_timestamp() at time zone 'America/Vancouver')::date - 180,
    (statement_timestamp() at time zone 'America/Vancouver')::date - 70,
    'past'
  ),
  (
    '10000000-0000-4000-8000-000000000002',
    '2026-summer',
    'Summer 2026',
    2026,
    'summer',
    (statement_timestamp() at time zone 'America/Vancouver')::date - 55,
    (statement_timestamp() at time zone 'America/Vancouver')::date + 55,
    'current'
  ),
  (
    '10000000-0000-4000-8000-000000000003',
    '2026-fall',
    'Fall 2026',
    2026,
    'fall',
    (statement_timestamp() at time zone 'America/Vancouver')::date + 70,
    (statement_timestamp() at time zone 'America/Vancouver')::date + 180,
    'upcoming'
  )
on conflict (code) do update
set
  display_name = excluded.display_name,
  year = excluded.year,
  season = excluded.season,
  starts_on = excluded.starts_on,
  ends_on = excluded.ends_on,
  status = excluded.status;


-- =========================================================
-- Development course catalog
-- =========================================================
--
-- These are safe development fixtures based on the course records already
-- represented in the Clu mock UI. They are not production enrolment
-- or official university-registration records.

insert into public.courses (
  id,
  code,
  title,
  term_id,
  campus_id,
  status
)
values
  (
    '20000000-0000-4000-8000-000000000001',
    'CMPT 361',
    'Computer Graphics',
    '10000000-0000-4000-8000-000000000002',
    (
      select id
      from public.campuses
      where slug = 'burnaby'
    ),
    'active'
  ),
  (
    '20000000-0000-4000-8000-000000000002',
    'CMPT 276',
    'Intro to Software Engineering',
    '10000000-0000-4000-8000-000000000002',
    (
      select id
      from public.campuses
      where slug = 'burnaby'
    ),
    'active'
  ),
  (
    '20000000-0000-4000-8000-000000000003',
    'CMPT 371',
    'Data Communications',
    '10000000-0000-4000-8000-000000000002',
    (
      select id
      from public.campuses
      where slug = 'burnaby'
    ),
    'active'
  ),
  (
    '20000000-0000-4000-8000-000000000004',
    'BUS 237',
    'Information Systems',
    '10000000-0000-4000-8000-000000000002',
    (
      select id
      from public.campuses
      where slug = 'burnaby'
    ),
    'active'
  ),

  -- Past-term fixtures let Task 7 exercise Previous Courses without allowing
  -- the client to forge a completed membership status.

  (
    '20000000-0000-4000-8000-000000000005',
    'CMPT 225',
    'Data Structures',
    '10000000-0000-4000-8000-000000000001',
    (
      select id
      from public.campuses
      where slug = 'burnaby'
    ),
    'active'
  ),
  (
    '20000000-0000-4000-8000-000000000006',
    'MACM 101',
    'Discrete Math',
    '10000000-0000-4000-8000-000000000001',
    (
      select id
      from public.campuses
      where slug = 'burnaby'
    ),
    'active'
  )
on conflict do nothing;
