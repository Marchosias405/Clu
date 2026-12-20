-- Only a live admin may manage terms or publish offerings. The fetch worker
-- can put a snapshot up for review, never publish it through the worker API.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create schema catalog_private;
revoke all on schema catalog_private from public, anon, authenticated, service_role;

create table catalog_private.universities (
  code text primary key,
  name text not null,
  timezone text not null,
  source text not null unique
);
insert into catalog_private.universities values
  ('sfu', 'Simon Fraser University', 'America/Vancouver', 'sfu-course-outlines');

create table catalog_private.settings (
  term_id uuid primary key references public.academic_terms(id) on delete restrict,
  university text not null references catalog_private.universities(code),
  refresh_enabled boolean not null default false,
  next_refresh_at timestamptz,
  created_by uuid,
  updated_by uuid,
  updated_at timestamptz not null default clock_timestamp(),
  check (refresh_enabled = (next_refresh_at is not null))
);
create index catalog_settings_school on catalog_private.settings(university);
create table catalog_private.jobs (
  id uuid primary key default gen_random_uuid(),
  term_id uuid not null references catalog_private.settings(term_id) on delete restrict,
  origin text not null check (origin in ('manual','scheduled')),
  status text not null default 'queued'
    check (status in ('queued','running','ready','approved','failed','discarded')),
  created_at timestamptz not null default clock_timestamp(),
  requested_by uuid,
  lease_id uuid,
  lease_until timestamptz,
  finished_at timestamptz,
  decided_by uuid,
  decided_at timestamptz,
  source_errors integer not null default 0,
  quarantined integer not null default 0,
  counts jsonb not null default '{"added":0,"changed":0,"missing":0,"unchanged":0}',
  baseline bytea,
  changes jsonb,
  incoming jsonb,
  check ((status = 'running') = (lease_id is not null and lease_until is not null)),
  check ((status = 'ready') = (changes is not null and incoming is not null and baseline is not null))
);
create index catalog_latest_job on catalog_private.jobs(term_id,created_at desc);
create unique index catalog_active_job on catalog_private.jobs(term_id)
  where status in ('queued','running','ready');
create table catalog_private.worker_state (
  singleton boolean primary key default true check (singleton),
  last_worker_at timestamptz not null
);
alter table catalog_private.universities enable row level security;
alter table catalog_private.settings enable row level security;
alter table catalog_private.jobs enable row level security;
alter table catalog_private.worker_state enable row level security;
revoke all on all tables in schema catalog_private from public, anon, authenticated, service_role;

-- The calendar includes the last exam day. Each school's local date determines
-- rollover, including gaps between terms. Never change historical placeholders.
create function catalog_private.term_status(starts date, ends date, tz text)
returns text language sql stable security invoker set search_path = '' as $$
  select case when (now() at time zone tz)::date < starts then 'upcoming'
              when (now() at time zone tz)::date > ends then 'past'
              else 'current' end;
$$;

create function catalog_private.tick() returns void
language plpgsql security invoker set search_path = '' as $$
begin
  -- Also recognize existing and subsequently imported official CLI terms.
  insert into catalog_private.settings(term_id, university)
    select distinct t.id, u.code from public.academic_terms t
    join public.courses c on c.term_id = t.id
    join catalog_private.universities u on u.source = c.catalog_source
    where not t.review_only and not exists (
      select 1 from catalog_private.settings s where s.term_id = t.id)
    on conflict (term_id) do nothing;

  update public.academic_terms t
     set status = catalog_private.term_status(t.starts_on, t.ends_on, u.timezone)
    from catalog_private.settings s join catalog_private.universities u on u.code = s.university
    where t.id = s.term_id and not t.review_only
      and t.status <> catalog_private.term_status(t.starts_on, t.ends_on, u.timezone);
  update catalog_private.settings s set refresh_enabled = false, next_refresh_at = null
    from public.academic_terms t where s.term_id = t.id and s.refresh_enabled and t.status = 'past';

  -- A stopped worker or an abandoned review must not block later checks.
  update catalog_private.jobs j set status = 'failed', lease_id = null, lease_until = null,
    finished_at = coalesce(j.finished_at, clock_timestamp()), baseline = null, changes = null, incoming = null
    from public.academic_terms t where t.id = j.term_id and j.status in ('queued','running','ready')
      and (t.status = 'past' or j.lease_until <= clock_timestamp()
        or (j.status = 'ready' and j.finished_at <= clock_timestamp() - interval '7 days'));

  with enqueued as (
    insert into catalog_private.jobs(term_id, origin)
      select s.term_id, 'scheduled' from catalog_private.settings s
      where s.refresh_enabled and s.next_refresh_at <= clock_timestamp()
      on conflict do nothing returning term_id
  )
  update catalog_private.settings s set next_refresh_at = clock_timestamp() + interval '7 days'
    from enqueued e where e.term_id = s.term_id;
end;
$$;

create function catalog_private.dashboard() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'last_worker_at', (select last_worker_at from catalog_private.worker_state),
    'universities', (select jsonb_agg(jsonb_build_object(
      'code', code, 'name', name, 'timezone', timezone) order by name) from catalog_private.universities),
    'terms', coalesce((select jsonb_agg(jsonb_build_object(
      'university', s.university, 'code', t.code, 'year', t.year, 'season', t.season,
      'display_name', t.display_name, 'starts_on', t.starts_on, 'ends_on', t.ends_on,
      'status', t.status, 'refresh_enabled', s.refresh_enabled, 'next_refresh_at', s.next_refresh_at,
      'offering_count', (select count(*) from public.courses c where c.term_id = t.id
                           and c.catalog_source = u.source and c.status = 'active'),
      'job', (select jsonb_build_object('id', j.id, 'status', j.status, 'origin', j.origin,
        'created_at', j.created_at, 'finished_at', j.finished_at, 'source_errors', j.source_errors,
        'quarantined', j.quarantined, 'counts', j.counts)
        from catalog_private.jobs j where j.term_id = t.id order by j.created_at desc limit 1)
    ) order by t.starts_on desc) from catalog_private.settings s
      join catalog_private.universities u on s.university = u.code
      join public.academic_terms t on t.id = s.term_id where not t.review_only), '[]'::jsonb));
$$;

create function catalog_private.add_term(data jsonb, actor uuid) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  school catalog_private.universities;
  school_year integer := (data->>'year')::integer;
  season_name text := data->>'season';
  starts date := (data->>'starts_on')::date;
  ends date := (data->>'ends_on')::date;
  scheduled boolean := coalesce((data->>'refresh_enabled')::boolean, false);
  new_id uuid;
begin
  select * into school from catalog_private.universities where code = data->>'university';
  if school.code is null or (school_year between 2000 and 2200 and
    season_name in ('spring','summer','fall') and
    data->>'starts_on' = to_char(starts, 'YYYY-MM-DD') and data->>'ends_on' = to_char(ends, 'YYYY-MM-DD')
    and starts < ends and extract(year from starts) = school_year and extract(year from ends) = school_year
    and ends >= (now() at time zone school.timezone)::date
    and (not (data ? 'refresh_enabled') or jsonb_typeof(data->'refresh_enabled') = 'boolean')) is not true
  then raise exception using errcode = '22023', message = 'Invalid university or semester dates.'; end if;

  -- The pilot's public calendar is shared. Serialize checks even with the CLI.
  lock table public.academic_terms in share row exclusive mode;
  if exists (select 1 from public.academic_terms t where not t.review_only
    and (t.code = school_year || '-' || season_name or (starts <= t.ends_on and ends >= t.starts_on)))
  then raise exception using errcode = '22023', message = 'That semester exists or overlaps another term.'; end if;

  insert into public.academic_terms as t(code, display_name, year, season, starts_on, ends_on, status)
    values (school_year || '-' || season_name, initcap(season_name) || ' ' || school_year,
      school_year, season_name, starts, ends, catalog_private.term_status(starts, ends, school.timezone))
    on conflict (code) do update set starts_on = excluded.starts_on, ends_on = excluded.ends_on,
      display_name = excluded.display_name, status = excluded.status where t.review_only
    returning id into new_id;
  insert into catalog_private.settings(term_id, university, refresh_enabled, next_refresh_at, created_by)
    values (new_id, school.code, scheduled, case when scheduled then clock_timestamp() + interval '7 days' end, actor);
exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation or numeric_value_out_of_range
  then raise exception using errcode = '22023', message = 'Invalid semester details.';
end;
$$;

-- Validate each campus offering against the same source contract as the
-- collector. A different university supplies its own validator and adapter.
create function catalog_private.validate_sfu(data jsonb, term public.academic_terms) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  item jsonb;
  section_data jsonb;
  fetched timestamptz;
  published_units numeric;
  prefix text := 'https://www.sfu.ca/bin/wcm/course-outlines?' || term.year || '/' || term.season || '/';
begin
  if exists (select 1 from jsonb_array_elements(data) r group by r->>'code', r->>'campus_slug' having count(*) > 1)
    then raise exception using errcode = '22023', message = 'Duplicate campus offering.'; end if;

  for item in select * from jsonb_array_elements(data) loop
    if (item->>'code' ~ '^[A-Z]+ [A-Z0-9]+$' and length(item->>'code') <= 32
      and jsonb_typeof(item->'title') = 'string' and length(item->>'title') between 1 and 160
      and item->>'title' = btrim(item->>'title') and item->>'title' !~ '[[:cntrl:]]'
      and item->>'degree_level' = 'undergraduate'
      and jsonb_typeof(item->'units') = 'number'
      and (item->>'units')::numeric = round((item->>'units')::numeric, 2)
      and item->>'delivery_mode' in ('in_person','online','mixed')
      and (item->>'campus_slug' in ('burnaby','surrey','vancouver')
        or (item->'campus_slug' = 'null'::jsonb and item->>'delivery_mode' = 'online'))
      and jsonb_array_length(item->'source_sections') between 1 and 100
      and (item - array['code','title','campus_slug','units','degree_level','delivery_mode',
                        'source_fetched_at','source_sections']) = '{}'::jsonb) is not true
    then raise exception using errcode = '22023', message = 'Invalid SFU offering.'; end if;
    if item->>'campus_slug' is not null and not exists (
      select 1 from public.campuses where slug = item->>'campus_slug')
    then raise exception using errcode = '22023', message = 'Unknown campus.'; end if;

    for section_data in select * from jsonb_array_elements(item->'source_sections') loop
      if (section_data->>'section' ~ '^[A-Z0-9]{1,12}$'
        and coalesce(section_data->>'section_code', '') ~ '^[A-Za-z0-9 -]{0,24}$'
        and section_data->>'source_url' = prefix || lower(replace(item->>'code',' ','/'))
          || '/' || lower(section_data->>'section')
        and jsonb_typeof(section_data->'units') = 'number'
        and (section_data->>'units')::numeric between 3 and 100
        and (section_data->>'source_fetched_at')::timestamptz
          between now() - interval '1 day' and now() + interval '5 minutes'
        and (section_data - array['section','section_code','units','source_url','source_fetched_at']) = '{}'::jsonb
      ) is not true then raise exception using errcode = '22023', message = 'Invalid SFU source section.'; end if;
    end loop;
    select min((r->>'units')::numeric), min((r->>'source_fetched_at')::timestamptz)
      into published_units, fetched from jsonb_array_elements(item->'source_sections') r
      having count(*) = count(distinct r->>'section');
    if not found or published_units is distinct from (item->>'units')::numeric
      or fetched is distinct from (item->>'source_fetched_at')::timestamptz
    then raise exception using errcode = '22023', message = 'Inconsistent SFU section data.'; end if;
  end loop;
end;
$$;

-- Include the calendar, provenance and unmanaged rows in the approval check.
-- An intervening CLI import must invalidate the entire preview, even if it
-- changed a course that was originally in the "unchanged" count.
create function catalog_private.fingerprint(term uuid) returns bytea
language sql stable security invoker set search_path = '' set timezone = 'UTC' as $$
  select sha256(convert_to(jsonb_build_array(t.code, t.starts_on, t.ends_on, t.review_only,
    (select jsonb_agg(jsonb_build_array(to_jsonb(c), ca.slug) order by c.id)
     from public.courses c left join public.campuses ca on ca.id = c.campus_id where c.term_id = t.id)
  )::text, 'UTF8')) from public.academic_terms t where t.id = term;
$$;

-- Ignore fetch timestamps and section ordering when deciding what changed.
create function catalog_private.summary(title text, units numeric, mode text, status text, sections jsonb)
returns jsonb language sql immutable security invoker set search_path = '' as $$
  select jsonb_build_object('title', title, 'units', units, 'delivery_mode', mode, 'status', status,
    'section_codes', coalesce((select jsonb_agg(concat_ws(' ', s->>'section',
      nullif(s->>'section_code',''), case when (s->>'units')::numeric <> units
        then '(' || (s->>'units') || ' units)' end) order by s->>'section')
      from jsonb_array_elements(sections) s), '[]'::jsonb));
$$;

create function catalog_private.stage(job catalog_private.jobs, data jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  term public.academic_terms;
  source_name text;
  rows_in jsonb := data->'rows';
  errors integer := (data->>'source_errors')::integer;
  excluded_count integer := (data->>'quarantined')::integer;
  diff jsonb;
  publish jsonb;
  stats jsonb;
  conflict_found boolean;
begin
  if (jsonb_typeof(rows_in) = 'array' and jsonb_array_length(rows_in) between 1 and 10000
     and errors between 0 and 100000 and excluded_count between 0 and 100000) is not true
  then raise exception using errcode = '22023', message = 'Invalid snapshot.'; end if;
  select * into strict term from public.academic_terms where id = job.term_id for share;
  select u.source into strict source_name from catalog_private.settings s
    join catalog_private.universities u on s.university = u.code where s.term_id = job.term_id;
  case source_name
    when 'sfu-course-outlines' then perform catalog_private.validate_sfu(rows_in, term);
    else raise exception using errcode = '22023', message = 'Unsupported source.';
  end case;
  -- Stabilize just the comparison and fingerprint, never the network fetch.
  lock table public.courses, public.campuses in share mode;
  with incoming as (
    select r as raw, r->>'code' as code, coalesce(r->>'campus_slug','') as campus,
      catalog_private.summary(r->>'title', (r->>'units')::numeric, r->>'delivery_mode',
        'active', r->'source_sections') as after_row
    from jsonb_array_elements(rows_in) r
  ), existing as (
    select c.code, coalesce(ca.slug,'') as campus, c.catalog_source, c.source_fetched_at, c.status,
      catalog_private.summary(c.title, c.units, c.delivery_mode, c.status, c.source_sections) as before_row
    from public.courses c left join public.campuses ca on ca.id = c.campus_id where c.term_id = term.id
  ), compared as (
    select code, campus, before_row, after_row, raw,
      (raw is not null and before_row is not null and
        (catalog_source is distinct from source_name or source_fetched_at > (raw->>'source_fetched_at')::timestamptz))
        as blocked,
      case when before_row is null then 'added' when after_row is null then 'missing'
           when before_row <> after_row then 'changed' else 'unchanged' end as kind
    from incoming full join existing using (code, campus)
    where raw is not null or (catalog_source = source_name and status = 'active')
  )
  select bool_or(blocked),
    coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'code', code, 'campus_slug', nullif(campus,''),
      'before', before_row, 'after', after_row) order by code, campus)
      filter (where kind <> 'unchanged'), '[]'::jsonb),
    coalesce(jsonb_agg(raw) filter (where kind in ('added','changed')), '[]'::jsonb),
    jsonb_build_object('added', count(*) filter (where kind = 'added'),
      'changed', count(*) filter (where kind = 'changed'),
      'missing', count(*) filter (where kind = 'missing'),
      'unchanged', count(*) filter (where kind = 'unchanged'))
    into conflict_found, diff, publish, stats from compared;
  if conflict_found then raise exception using errcode = '40001',
    message = 'A course is unmanaged or has newer data.'; end if;
  update catalog_private.jobs set status = 'ready', finished_at = clock_timestamp(),
    lease_id = null, lease_until = null, counts = stats, source_errors = errors, quarantined = excluded_count,
    changes = diff, incoming = publish, baseline = catalog_private.fingerprint(job.term_id)
    where id = job.id;
end;
$$;

create function catalog_private.approve(job catalog_private.jobs, allow_gaps boolean) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  source_name text;
  term public.academic_terms;
begin
  if job.status <> 'ready' or job.finished_at <= clock_timestamp() - interval '7 days' then
    raise exception using errcode = '40001', message = 'Review a fresh snapshot.'; end if;
  if (job.source_errors > 0 or job.quarantined > 0) and allow_gaps is not true then
    raise exception using errcode = '22023', message = 'Acknowledge incomplete coverage before approval.'; end if;

  select u.source into strict source_name from catalog_private.settings s
    join catalog_private.universities u on u.code = s.university where s.term_id = job.term_id;
  select * into strict term from public.academic_terms where id = job.term_id for share;
  lock table public.courses in share row exclusive mode;
  lock table public.campuses in share mode;
  if term.review_only or term.status = 'past' or
     job.baseline is distinct from catalog_private.fingerprint(job.term_id) then
    raise exception using errcode = '40001', message = 'The catalog changed. Fetch a new preview.'; end if;

  -- No missing-row branch. Preserve IDs, memberships, reviews, manual rows
  -- and the provenance of every offering not included in the reviewed diff.
  merge into public.courses dest using (
    select r.*, ca.id as campus_id from jsonb_to_recordset(job.incoming) r(
      code text, title text, campus_slug text, units numeric, degree_level text,
      delivery_mode text, source_fetched_at timestamptz, source_sections jsonb)
    left join public.campuses ca on ca.slug = r.campus_slug
  ) src on dest.term_id = job.term_id and dest.code = src.code and dest.campus_id is not distinct from src.campus_id
  when matched and dest.catalog_source = source_name then update set
    title = src.title, units = src.units, degree_level = src.degree_level, status = 'active',
    delivery_mode = src.delivery_mode, source_fetched_at = src.source_fetched_at, source_sections = src.source_sections
  when not matched then insert (term_id, code, title, campus_id, units, degree_level, status,
    delivery_mode, catalog_source, source_fetched_at, source_sections)
    values (job.term_id, src.code, src.title, src.campus_id, src.units, src.degree_level, 'active',
            src.delivery_mode, source_name, src.source_fetched_at, src.source_sections);
end;
$$;

create function catalog_private.manage(action text, data jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := safety_private.require_profile_admin();
  target uuid;
  job catalog_private.jobs;
  category text;
  skip_rows integer;
  enabled boolean;
begin
  if jsonb_typeof(data) is distinct from 'object' or pg_column_size(data) > 4096 then
    raise exception using errcode = '22023', message = 'Invalid catalog request.'; end if;
  -- Serialize only these short catalog operations, never the external fetch.
  perform pg_advisory_xact_lock(hashtextextended('clu:catalog:queue', 0));
  perform catalog_private.tick();
  if action = 'dashboard' then
    return catalog_private.dashboard();
  elsif action = 'add_term' then
    perform catalog_private.add_term(data, actor);
  elsif action in ('fetch','set_refresh') then
    select s.term_id into target from catalog_private.settings s
      join public.academic_terms t on t.id = s.term_id
      where s.university = data->>'university' and t.code = data->>'term_code'
        and not t.review_only and t.status <> 'past';
    if not found then raise exception using errcode = '22023', message = 'Select a current or upcoming term.'; end if;
    if action = 'set_refresh' then
      if jsonb_typeof(data->'enabled') is distinct from 'boolean' then
        raise exception using errcode = '22023', message = 'Choose whether to refresh.'; end if;
      enabled := (data->>'enabled')::boolean;
      update catalog_private.settings set refresh_enabled = enabled,
        next_refresh_at = case when enabled then clock_timestamp() + interval '7 days' end,
        updated_by = actor, updated_at = clock_timestamp() where term_id = target;
    else
      insert into catalog_private.jobs(term_id, origin, requested_by) values (target, 'manual', actor)
        on conflict do nothing;
      if not found then raise exception using errcode = '40001', message = 'A fetch or review is already open.'; end if;
      update catalog_private.settings set next_refresh_at = clock_timestamp() + interval '7 days'
        where term_id = target and refresh_enabled;
    end if;
  elsif action in ('approve','discard','preview') then
    select * into job from catalog_private.jobs where id = (data->>'job_id')::uuid
      and status in ('queued','running','ready') for update;
    if not found or (action <> 'discard' and job.status <> 'ready') then
      raise exception using errcode = '40001', message = 'That review is no longer available.'; end if;

    if action = 'preview' then
      category := data->>'kind';
      skip_rows := coalesce((data->>'offset')::integer, 0);
      if category is null or category not in ('added','changed','missing') or skip_rows < 0 then
        raise exception using errcode = '22023', message = 'Invalid preview page.'; end if;
      return jsonb_build_object('job_id', job.id, 'kind', category, 'offset', skip_rows,
        'total', job.counts->category, 'rows', coalesce((
          select jsonb_agg(v.row_data - 'kind' order by v.n) from (
            select r.row_data, r.n from jsonb_array_elements(job.changes) with ordinality as r(row_data,n)
              where r.row_data->>'kind' = category order by r.n limit 30 offset skip_rows
          ) v), '[]'::jsonb));
    end if;
    if action = 'approve' then
      perform catalog_private.approve(job, data->'allow_gaps' = 'true'::jsonb);
    end if;
    update catalog_private.jobs set status = case when action = 'approve' then 'approved' else 'discarded' end,
      decided_by = actor, decided_at = clock_timestamp(), finished_at = coalesce(finished_at, clock_timestamp()),
      baseline = null, incoming = null, changes = null, lease_id = null, lease_until = null
      where id = job.id;
  else
    raise exception using errcode = '22023', message = 'Unknown catalog action.';
  end if;
  return catalog_private.dashboard();
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception using errcode = '22023', message = 'Invalid catalog request.';
end;
$$;

create function catalog_private.work(action text, data jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  job catalog_private.jobs;
begin
  if jsonb_typeof(data) is distinct from 'object' or pg_column_size(data) > 16777216 then
    raise exception using errcode = '22023', message = 'Invalid worker payload.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('clu:catalog:queue', 0));
  if action = 'claim' then
    perform catalog_private.tick();
    insert into catalog_private.worker_state(singleton, last_worker_at) values (true, clock_timestamp())
      on conflict (singleton) do update set last_worker_at = excluded.last_worker_at;
    update catalog_private.jobs set status = 'running', lease_id = gen_random_uuid(),
      lease_until = clock_timestamp() + interval '30 minutes'
      where id = (select id from catalog_private.jobs where status = 'queued' order by created_at limit 1)
      returning * into job;
    if not found then return null; end if;
    return (select jsonb_build_object('job_id', job.id, 'lease_id', job.lease_id, 'university', s.university,
      'term', jsonb_build_object('code', t.code, 'year', t.year, 'season', t.season,
        'display_name', t.display_name, 'starts', t.starts_on, 'ends', t.ends_on))
      from public.academic_terms t join catalog_private.settings s on s.term_id = t.id where t.id = job.term_id);
  end if;
  select * into job from catalog_private.jobs where id = (data->>'job_id')::uuid
    and status = 'running' and lease_id = (data->>'lease_id')::uuid and lease_until > clock_timestamp() for update;
  if not found then raise exception using errcode = '40001', message = 'Invalid or expired worker lease.'; end if;

  if action = 'heartbeat' then
    update catalog_private.jobs set lease_until = clock_timestamp() + interval '30 minutes' where id = job.id;
    -- Keep midnight rollover running even during a long source crawl.
    perform catalog_private.tick();
  elsif action = 'fail' then
    update catalog_private.jobs set status = 'failed', lease_id = null, lease_until = null,
      finished_at = clock_timestamp() where id = job.id;
  elsif action = 'stage' then
    perform catalog_private.stage(job, data);
  else raise exception using errcode = '22023', message = 'Unknown worker action.';
  end if;
  update catalog_private.worker_state set last_worker_at = clock_timestamp() where singleton;
  return jsonb_build_object('ok', true);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow
    or numeric_value_out_of_range then
  raise exception using errcode = '22023', message = 'Invalid worker payload.';
end;
$$;

create function public.admin_course_catalog(p_action text, p_payload jsonb default '{}'::jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select catalog_private.manage(p_action, p_payload);
$$;

create function public.catalog_worker(p_action text, p_payload jsonb default '{}'::jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
  select catalog_private.work(p_action, p_payload);
$$;

revoke all on all functions in schema catalog_private from public, anon, authenticated, service_role;
revoke all on function public.admin_course_catalog(text,jsonb), public.catalog_worker(text,jsonb)
  from public, anon, authenticated, service_role;
grant usage on schema catalog_private to authenticated, service_role;
grant execute on function public.admin_course_catalog(text,jsonb), catalog_private.manage(text,jsonb) to authenticated;
grant execute on function public.catalog_worker(text,jsonb), catalog_private.work(text,jsonb) to service_role;
commit;
