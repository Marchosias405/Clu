-- Keep the original function signatures, owners and grants. Recheck time-sensitive
-- decisions once queue and course lock waits are over.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Scheduling can wait on the queue lock across midnight. Read wall time
-- when evaluating the term, rather than reusing the transaction start.
create or replace function catalog_private.term_status(starts date, ends date, tz text)
returns text language sql volatile security invoker set search_path = '' as $$
  select case when local_day < starts then 'upcoming'
              when local_day > ends then 'past'
              else 'current' end
    from (select (clock_timestamp() at time zone tz)::date as local_day) school;
$$;

-- Send both exclusive cutoffs and a server clock reference to the admin.
create or replace function catalog_private.dashboard() returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select jsonb_build_object(
    'server_now', clock_timestamp(),
    'last_worker_at', (select last_worker_at from catalog_private.worker_state),
    'universities', (select jsonb_agg(jsonb_build_object(
      'code', code, 'name', name, 'timezone', timezone) order by name) from catalog_private.universities),
    'terms', coalesce((select jsonb_agg(jsonb_build_object(
      'university', s.university, 'code', t.code, 'year', t.year, 'season', t.season,
      'display_name', t.display_name, 'starts_on', t.starts_on, 'ends_on', t.ends_on,
      'term_ends_at', (t.ends_on + 1)::timestamp at time zone u.timezone,
      'status', t.status, 'refresh_enabled', s.refresh_enabled, 'next_refresh_at', s.next_refresh_at,
      'offering_count', (select count(*) from public.courses c where c.term_id = t.id
                           and c.catalog_source = u.source and c.status = 'active'),
      'job', (select jsonb_build_object('id', j.id, 'status', j.status, 'origin', j.origin,
        'created_at', j.created_at, 'finished_at', j.finished_at, 'source_errors', j.source_errors,
        'review_expires_at', case when j.status = 'ready' then j.finished_at + interval '7 days' end,
        'quarantined', j.quarantined, 'counts', j.counts)
        from catalog_private.jobs j where j.term_id = t.id order by j.created_at desc limit 1)
    ) order by t.starts_on desc) from catalog_private.settings s
      join catalog_private.universities u on s.university = u.code
      join public.academic_terms t on t.id = s.term_id where not t.review_only), '[]'::jsonb));
$$;

create or replace function catalog_private.add_term(data jsonb, actor uuid) returns void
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
    and ends >= (clock_timestamp() at time zone school.timezone)::date
    and (not (data ? 'refresh_enabled') or jsonb_typeof(data->'refresh_enabled') = 'boolean')) is not true
  then raise exception using errcode = '22023', message = 'Invalid university or semester dates.'; end if;

  -- The pilot's public calendar is shared. Serialize checks even with the CLI.
  lock table public.academic_terms in share row exclusive mode;
  if exists (select 1 from public.academic_terms t where not t.review_only
    and (t.code = school_year || '-' || season_name or (starts <= t.ends_on and ends >= t.starts_on)))
  then raise exception using errcode = '22023', message = 'That semester exists or overlaps another term.'; end if;

  -- Promote in place so existing reviews retain their term ID. State this
  -- explicitly here as well as in the shared promote_review_only_term trigger.
  insert into public.academic_terms as t(code, display_name, year, season, starts_on, ends_on, status)
    values (school_year || '-' || season_name, initcap(season_name) || ' ' || school_year,
      school_year, season_name, starts, ends, catalog_private.term_status(starts, ends, school.timezone))
    on conflict (code) do update set starts_on = excluded.starts_on, ends_on = excluded.ends_on,
      display_name = excluded.display_name, status = excluded.status, review_only = false where t.review_only
    returning id into new_id;
  insert into catalog_private.settings(term_id, university, refresh_enabled, next_refresh_at, created_by)
    values (new_id, school.code, scheduled, case when scheduled then clock_timestamp() + interval '7 days' end, actor);
exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation or numeric_value_out_of_range
  then raise exception using errcode = '22023', message = 'Invalid semester details.';
end;
$$;

create or replace function catalog_private.stage(job catalog_private.jobs, data jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  term public.academic_terms;
  source_name text;
  school_tz text;
  current_baseline bytea;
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
  select u.source, u.timezone into strict source_name, school_tz from catalog_private.settings s
    join catalog_private.universities u on s.university = u.code where s.term_id = job.term_id;
  case source_name
    when 'sfu-course-outlines' then perform catalog_private.validate_sfu(rows_in, term);
    else raise exception using errcode = '22023', message = 'Unsupported source.';
  end case;
  -- Stabilize just the comparison and fingerprint, never the network fetch.
  lock table public.courses, public.campuses in share mode;
  with incoming as (
    select r || jsonb_build_object('reviewed_campus_id', live.id) as raw,
      r->>'code' as code, coalesce(r->>'campus_slug','') as campus,
      catalog_private.summary(r->>'title', (r->>'units')::numeric, r->>'delivery_mode',
        'active', r->'source_sections') as after_row
    from jsonb_array_elements(rows_in) r
    left join public.campuses live on live.slug = r->>'campus_slug'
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
  select bool_or(blocked or (raw->>'campus_slug' is not null and raw->>'reviewed_campus_id' is null)),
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
    message = 'A campus changed, or a course is unmanaged or has newer data.'; end if;
  -- The table locks and comparison can outlast the lease or the term.
  -- Finish the fingerprint before checking wall time at the final write.
  current_baseline := catalog_private.fingerprint(job.term_id);
  update catalog_private.jobs set status = 'ready', finished_at = clock_timestamp(),
    lease_id = null, lease_until = null, counts = stats, source_errors = errors, quarantined = excluded_count,
    changes = diff, incoming = publish, baseline = current_baseline
    where id = job.id and status = 'running' and lease_id = job.lease_id
      and lease_until > clock_timestamp() and not term.review_only
      and (clock_timestamp() at time zone school_tz)::date <= term.ends_on;
  if not found then
    raise exception using errcode = '40001', message = 'The worker lease or semester has ended.';
  end if;
end;
$$;

create or replace function catalog_private.approve(job catalog_private.jobs, allow_gaps boolean) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  source_name text;
  school_tz text;
  current_baseline bytea;
  term public.academic_terms;
begin
  if job.status <> 'ready' or job.finished_at <= clock_timestamp() - interval '7 days' then
    raise exception using errcode = '40001', message = 'Review a fresh snapshot.'; end if;
  if (job.source_errors > 0 or job.quarantined > 0) and allow_gaps is not true then
    raise exception using errcode = '22023', message = 'Acknowledge incomplete coverage before approval.'; end if;

  select u.source, u.timezone into strict source_name, school_tz from catalog_private.settings s
    join catalog_private.universities u on u.code = s.university where s.term_id = job.term_id;
  select * into strict term from public.academic_terms where id = job.term_id for share;
  lock table public.courses in share row exclusive mode;
  lock table public.campuses in share mode;
  -- New offerings can depend on campuses absent from the term fingerprint.
  -- Older previews without a reviewed mapping must be fetched again.
  if exists (
    select 1 from jsonb_to_recordset(job.incoming) r(campus_slug text, reviewed_campus_id uuid)
    left join public.campuses ca on ca.slug = r.campus_slug
    where (r.campus_slug is not null and ca.id is null) or ca.id is distinct from r.reviewed_campus_id
  ) then
    raise exception using errcode = '40001', message = 'The campus changed. Fetch a new preview.';
  end if;
  current_baseline := catalog_private.fingerprint(job.term_id);
  -- Recheck after all lock waits, immediately before applying the reviewed set.
  if job.finished_at is null or job.finished_at <= clock_timestamp() - interval '7 days' then
    raise exception using errcode = '40001', message = 'Review a fresh snapshot.'; end if;
  if term.review_only or term.status = 'past'
     or (clock_timestamp() at time zone school_tz)::date > term.ends_on
     or job.baseline is distinct from current_baseline then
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

create or replace function catalog_private.manage(action text, data jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := safety_private.require_profile_admin();
  target uuid;
  term_start date;
  term_end date;
  school_tz text;
  job catalog_private.jobs;
  category text;
  skip_rows integer;
  enabled boolean;
  disabling boolean := (action = 'set_refresh' and data->'enabled' = 'false'::jsonb) is true;
begin
  if jsonb_typeof(data) is distinct from 'object' or pg_column_size(data) > 4096 then
    raise exception using errcode = '22023', message = 'Invalid catalog request.'; end if;
  -- Serialize only these short catalog operations, never the external fetch.
  perform pg_advisory_xact_lock(hashtextextended('clu:catalog:queue', 0));
  if action = 'add_term' then
    -- Match the overlap check's lock before tick can take any term row
    -- locks. Otherwise a concurrent CLI upsert could deadlock on upgrade.
    lock table public.academic_terms in share row exclusive mode;
  elsif action = 'fetch' then
    -- Reserve this term's next due date before tick schedules work. Tick
    -- still expires existing jobs before the manual insert. Any conflict
    -- rolls this reservation back along with the rest of the request.
    update catalog_private.settings s set next_refresh_at = clock_timestamp() + interval '7 days'
      from public.academic_terms t where t.id = s.term_id and s.refresh_enabled
        and s.university = data->>'university' and t.code = data->>'term_code';
  end if;
  -- A due schedule must not enqueue a new job in the request that disables it.
  -- Existing jobs stay open until explicitly discarded or normally expired.
  if not disabling then perform catalog_private.tick(); end if;
  if action = 'dashboard' then
    return catalog_private.dashboard();
  elsif action = 'add_term' then
    perform catalog_private.add_term(data, actor);
  elsif action in ('fetch','set_refresh') then
    select s.term_id, t.starts_on, t.ends_on, u.timezone into target, term_start, term_end, school_tz
      from catalog_private.settings s
      join public.academic_terms t on t.id = s.term_id
      join catalog_private.universities u on u.code = s.university
      where s.university = data->>'university' and t.code = data->>'term_code'
        and not t.review_only and (disabling or t.status <> 'past')
      for update of s, t;
    if not found then raise exception using errcode = '22023', message = 'Select a current or upcoming term.'; end if;
    if action = 'set_refresh' then
      if jsonb_typeof(data->'enabled') is distinct from 'boolean' then
        raise exception using errcode = '22023', message = 'Choose whether to refresh.'; end if;
      enabled := (data->>'enabled')::boolean;
      -- A tick or row lock can cross midnight. Evaluate the school calendar
      -- at the write, while still allowing an expired schedule to be disabled.
      update catalog_private.settings set refresh_enabled = enabled,
        next_refresh_at = case when enabled then clock_timestamp() + interval '7 days' end,
        updated_by = actor, updated_at = clock_timestamp()
        where term_id = target and (disabling or catalog_private.term_status(term_start, term_end, school_tz) <> 'past');
      if not found then raise exception using errcode = '22023', message = 'Select a current or upcoming term.'; end if;
      if disabling then perform catalog_private.tick(); end if;
    else
      if catalog_private.term_status(term_start, term_end, school_tz) = 'past' then
        raise exception using errcode = '22023', message = 'Select a current or upcoming term.'; end if;
      insert into catalog_private.jobs(term_id, origin, requested_by) values (target, 'manual', actor)
        on conflict do nothing;
      if not found then raise exception using errcode = '40001', message = 'A fetch or review is already open.'; end if;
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

create or replace function catalog_private.work(action text, data jsonb) returns jsonb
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
    update catalog_private.jobs q set status = 'running', lease_id = gen_random_uuid(),
      lease_until = clock_timestamp() + interval '30 minutes'
      where q.id = (
        select candidate.id from catalog_private.jobs candidate
        join public.academic_terms t on t.id = candidate.term_id
        join catalog_private.settings s on s.term_id = t.id
        join catalog_private.universities u on u.code = s.university
        where candidate.status = 'queued' and not t.review_only
          and catalog_private.term_status(t.starts_on, t.ends_on, u.timezone) <> 'past'
        order by candidate.created_at, candidate.id limit 1)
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
  -- A rollover can have cleared the renewed lease. Returning false (rather
  -- than throwing) commits the calendar and queue cleanup from tick().
  if action = 'heartbeat' then
    return jsonb_build_object('ok', exists (
      select 1 from catalog_private.jobs j
        join public.academic_terms t on t.id = j.term_id
        join catalog_private.settings s on s.term_id = t.id
        join catalog_private.universities u on u.code = s.university
      where j.id = job.id and j.status = 'running'
        and j.lease_id = job.lease_id and j.lease_until > clock_timestamp()
        and not t.review_only and catalog_private.term_status(t.starts_on, t.ends_on, u.timezone) <> 'past'));
  end if;
  return jsonb_build_object('ok', true);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow
    or numeric_value_out_of_range then
  raise exception using errcode = '22023', message = 'Invalid worker payload.';
end;
$$;

commit;
