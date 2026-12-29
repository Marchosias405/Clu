-- Allow a catalog admin to correct an unused semester. Never change a term
-- beneath an offering, review, pending import or approved publication.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create function catalog_private.can_edit_term(target uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (select 1 from public.academic_terms t where t.id = target
      and not t.review_only and t.status in ('current', 'upcoming'))
    and not exists (select 1 from public.courses where term_id = target)
    and not exists (select 1 from course_reviews_private.reviews where term_id = target)
    and not exists (select 1 from catalog_private.jobs where term_id = target
                    and status in ('queued','running','ready','approved'));
$$;
revoke all on function catalog_private.can_edit_term(uuid) from public, anon, authenticated, service_role;

create or replace function catalog_private.dashboard() returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select jsonb_build_object(
    'server_now', clock_timestamp(),
    'last_worker_at', (select last_worker_at from catalog_private.worker_state),
    'universities', (select jsonb_agg(jsonb_build_object(
      'code', code, 'name', name, 'timezone', timezone) order by name) from catalog_private.universities),
    'terms', coalesce((select jsonb_agg(jsonb_build_object(
      'university', s.university, 'code', t.code, 'year', t.year, 'season', t.season,
      'editable_id', case when catalog_private.can_edit_term(t.id) then t.id end,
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
  if action in ('add_term','edit_term') then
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
  elsif action = 'edit_term' then
    -- Lock the parent before checking dependencies, including FK inserts by
    -- a concurrent review or course import. Never relabel a published course.
    select t.id, u.timezone into target, school_tz
      from public.academic_terms t
      join catalog_private.settings s on s.term_id = t.id
      join catalog_private.universities u on u.code = s.university
      where t.id = (data->>'id')::uuid and t.code = data->>'term_code'
        and s.university = data->>'university' and not t.review_only
        and t.starts_on::text = data->>'expected_start' and t.ends_on::text = data->>'expected_end'
        and s.refresh_enabled = (data->>'expected_refresh')::boolean
      for update of t,s;
    if not found or not catalog_private.can_edit_term(target) then
      raise exception using errcode = '40001', message = 'This semester changed or is in use.';
    end if;
    declare
      school_year integer := (data->>'year')::integer;
      season_name text := data->>'season';
      month_no integer := case season_name when 'spring' then 1 when 'summer' then 5 when 'fall' then 9 end;
      new_code text := school_year || '-' || season_name;
    begin
      if (school_year between 2000 and 2200 and month_no is not null
          and jsonb_typeof(data->'refresh_enabled') = 'boolean') is not true then
        raise exception using errcode = '22023', message = 'Invalid semester.';
      end if;
      term_start := make_date(school_year, month_no, 1);
      term_end := (term_start + interval '4 months' - interval '1 day')::date;
      if data->>'university' = 'sfu' then
        case new_code
          when '2027-summer' then term_start := date '2027-05-10'; term_end := date '2027-08-22';
          when '2027-fall' then term_start := date '2027-09-08'; term_end := date '2027-12-20';
          when '2027-spring' then term_start := date '2027-01-05'; term_end := date '2027-04-26';
          else null;
        end case;
      end if;
      if term_start::text is distinct from data->>'starts_on' or term_end::text is distinct from data->>'ends_on'
         or catalog_private.term_status(term_start, term_end, school_tz) = 'past'
         or exists (select 1 from public.academic_terms t where t.id <> target and
             (t.code = new_code or (not t.review_only and term_start <= t.ends_on and term_end >= t.starts_on))) then
        raise exception using errcode = '22023', message = 'Invalid, duplicate or overlapping semester.';
      end if;
      update public.academic_terms set code = new_code, display_name = initcap(season_name) || ' ' || school_year,
        year = school_year, season = season_name, starts_on = term_start, ends_on = term_end,
        status = catalog_private.term_status(term_start, term_end, school_tz)
        where id = target;
      enabled := (data->>'refresh_enabled')::boolean;
      update catalog_private.settings set refresh_enabled = enabled,
        next_refresh_at = case when enabled then clock_timestamp() + interval '7 days' end,
        updated_by = actor, updated_at = clock_timestamp()
        where term_id = target;
    end;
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

commit;
