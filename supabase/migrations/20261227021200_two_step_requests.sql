-- The two-step form declares capacity and quotes a reward per helper. Existing
-- teams had no declared limit, so add the default after adding the column.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '45s';

alter table public.requests
  add column people_needed integer check (people_needed > 0),
  drop constraint requests_category_check,
  add constraint requests_category_check check (category in ('delivery','pickup','event_help','study_help','other')),
  -- Both acceptance paths lock the request, then write its final state in the
  -- reservation transaction. A failed check rolls back the whole decision.
  -- A legacy single acceptance would close the other offers on a multi-person job.
  add constraint requests_helper_capacity_check check (
    people_needed is null or (
      coalesce(selected_helper_count,0) <= people_needed and
      (status <> 'accepted' or people_needed = 1 or team_revision is not null)
    )
  );
alter table public.requests alter column people_needed set default 1;
comment on column public.requests.people_needed is
  'Maximum simultaneous helpers. NULL means a legacy post with no declared limit. Points are per helper.';

-- Each detail table already has a request_id primary key and a category-specific
-- composite FK. Keep requiring the matching row for routes and old posts.
create or replace function request_private.check_details() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_ids uuid[]; v_count integer;
begin
  if tg_table_name = 'requests' then v_ids := array[new.id];
  elsif tg_op = 'DELETE' then v_ids := array[old.request_id];
  elsif tg_op = 'UPDATE' then v_ids := array[old.request_id,new.request_id];
  else v_ids := array[new.request_id]; end if;
  foreach v_id in array v_ids loop
    if not exists (select 1 from public.requests where id = v_id
        and (category in ('delivery','pickup') or people_needed is null)) then continue; end if;
    select (select count(*) from public.delivery_request_details where request_id=v_id)
         + (select count(*) from public.pickup_request_details where request_id=v_id)
         + (select count(*) from public.event_help_request_details where request_id=v_id)
         + (select count(*) from public.study_help_request_details where request_id=v_id) into v_count;
    if v_count <> 1 then raise exception 'Request requires exactly one matching detail row' using errcode='23514'; end if;
  end loop;
  return null;
end $$;

create or replace function request_private.save_request(p_payload jsonb, p_request_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid(); v_id uuid; v_old public.requests;
  v_category text; v_details jsonb; v_keys text[]; v_deadline timestamptz;
  v_points numeric; v_key text; v_available bigint; v_people numeric;
  v_campus uuid; v_location text; v_size text;
begin
  if v_user is null then raise exception 'Authentication required' using errcode='42501'; end if;
  perform safety_private.check_account_access();
  select campus_id into v_campus from public.profiles where id=v_user and onboarding_completed_at is not null;
  if not found then raise exception 'Complete your profile first' using errcode='42501'; end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Request must be an object' using errcode='22023'; end if;
  if exists (select 1 from jsonb_object_keys(p_payload) k where k not in
    ('category','title','description','campus_id','room_location','deadline_at','points','people_needed','item_size','is_urgent','details')) then
    raise exception 'Unknown or server-controlled request field' using errcode='22023'; end if;
  foreach v_key in array array['category','title','description','deadline_at'] loop
    if jsonb_typeof(p_payload->v_key) is distinct from 'string' then
      raise exception 'Missing or invalid text field: %', v_key using errcode='22023'; end if;
  end loop;
  foreach v_key in array array['campus_id','room_location','item_size'] loop
    if p_payload ? v_key and jsonb_typeof(p_payload->v_key) is distinct from 'string' then
      raise exception 'Invalid text field: %', v_key using errcode='22023'; end if;
  end loop;
  if jsonb_typeof(p_payload->'points') is distinct from 'number' then
    raise exception 'Points must be a positive integer' using errcode='22023'; end if;
  v_points := (p_payload->>'points')::numeric;
  if v_points <= 0 or v_points <> trunc(v_points) or v_points > 2147483647 then
    raise exception 'Points must be a positive integer' using errcode='22023'; end if;
  if p_payload ? 'people_needed' then
    if jsonb_typeof(p_payload->'people_needed') is distinct from 'number' then
      raise exception 'People needed must be a positive integer' using errcode='22023'; end if;
    v_people := (p_payload->>'people_needed')::numeric;
    if v_people <= 0 or v_people <> trunc(v_people) or v_people > 2147483647 then
      raise exception 'People needed must be a positive integer' using errcode='22023'; end if;
  end if;
  if p_payload ? 'is_urgent' and jsonb_typeof(p_payload->'is_urgent') is distinct from 'boolean' then
    raise exception 'Urgency must be boolean' using errcode='22023'; end if;
  v_deadline := (p_payload->>'deadline_at')::timestamptz;
  if not isfinite(v_deadline) or v_deadline <= statement_timestamp() then
    raise exception 'Deadline must be in the future' using errcode='22023'; end if;
  v_category := p_payload->>'category';
  if p_request_id is not null then
    select * into v_old from public.requests where id=p_request_id and owner_id=v_user for update;
    if not found then raise exception 'Request unavailable' using errcode='42501'; end if;
    if v_old.status <> 'open' or v_old.deadline_at <= statement_timestamp() then
      raise exception 'Request is no longer editable' using errcode='22023'; end if;
    if v_old.category <> v_category then raise exception 'Category cannot change' using errcode='22023'; end if;
    v_id := v_old.id;
  end if;

  -- Clients predating the two-step form send item_size and no headcount.
  -- Their edits must never silently clear an existing limit. Keep a non-null
  -- size for readers of the original API and preserve old structured fields.
  v_people := coalesce(v_people,v_old.people_needed,
    case when not (p_payload ? 'item_size') or v_category='other' then 1 end);
  v_size := coalesce(p_payload->>'item_size',v_old.item_size,'small');
  v_campus := coalesce((p_payload->>'campus_id')::uuid,v_old.campus_id,v_campus);
  if v_campus is null then raise exception 'Campus is required' using errcode='22023'; end if;
  v_details := coalesce(p_payload->'details','{}'::jsonb);
  v_keys := case v_category
    when 'delivery' then array['pickup_location','dropoff_location']
    when 'pickup' then array['pickup_location','destination']
    when 'event_help' then array['event_name','help_needed']
    when 'study_help' then array['course_or_subject','topic']
    when 'other' then array[]::text[] end;
  if v_keys is null or jsonb_typeof(v_details) is distinct from 'object' then
    raise exception 'Invalid category or details' using errcode='22023'; end if;
  if exists (select 1 from jsonb_object_keys(v_details) k where not (k = any(v_keys))) then
    raise exception 'Details do not match category' using errcode='22023'; end if;
  if v_people is null or v_category in ('delivery','pickup') or v_details <> '{}'::jsonb then
    foreach v_key in array v_keys loop
      if jsonb_typeof(v_details->v_key) is distinct from 'string' then
        raise exception 'Missing detail: %', v_key using errcode='22023'; end if;
    end loop;
  end if;
  v_location := btrim(case when v_category='delivery' and v_people is not null then v_details->>'pickup_location'
                          else p_payload->>'room_location' end);
  if v_location is null then raise exception 'Location is required' using errcode='22023'; end if;

  -- Match the request -> wallet lock order used for acceptance and payment.
  -- Posting only checks the full cost. Selecting a helper reserves their share.
  select balance-reserved into v_available from public.points_wallets where profile_id=v_user for update;
  if not found then raise exception 'Points wallet is unavailable. Refresh and try again.' using errcode='P0003'; end if;
  if v_points * coalesce(v_people,1) > v_available then
    raise exception 'You have % available points. Offer no more than this amount.',v_available using errcode='P0002';
  end if;
  if p_request_id is not null then
    update public.requests set title=btrim(p_payload->>'title'), description=btrim(p_payload->>'description'),
      campus_id=v_campus, room_location=v_location, people_needed=v_people::integer,
      offer_round=offer_round+case when points<>v_points::integer then 1 else 0 end,
      deadline_at=v_deadline, points=v_points::integer, item_size=v_size,
      is_urgent=coalesce((p_payload->>'is_urgent')::boolean,v_old.is_urgent), updated_at=statement_timestamp()
    where id=v_id;
  else
    insert into public.requests(owner_id,category,title,description,campus_id,room_location,deadline_at,points,people_needed,item_size,is_urgent)
    values(v_user,v_category,btrim(p_payload->>'title'),btrim(p_payload->>'description'),
      v_campus,v_location,v_deadline,v_points::integer,v_people::integer,v_size,
      coalesce((p_payload->>'is_urgent')::boolean,false)) returning id into v_id;
  end if;
  if v_details <> '{}'::jsonb then
    case v_category
    when 'delivery' then
      insert into public.delivery_request_details(request_id,pickup_location,dropoff_location)
      values(v_id,btrim(v_details->>'pickup_location'),btrim(v_details->>'dropoff_location'))
      on conflict(request_id) do update set pickup_location=excluded.pickup_location, dropoff_location=excluded.dropoff_location, updated_at=statement_timestamp();
    when 'pickup' then
      insert into public.pickup_request_details(request_id,pickup_location,destination)
      values(v_id,btrim(v_details->>'pickup_location'),btrim(v_details->>'destination'))
      on conflict(request_id) do update set pickup_location=excluded.pickup_location, destination=excluded.destination, updated_at=statement_timestamp();
    when 'event_help' then
      insert into public.event_help_request_details(request_id,event_name,help_needed)
      values(v_id,btrim(v_details->>'event_name'),btrim(v_details->>'help_needed'))
      on conflict(request_id) do update set event_name=excluded.event_name, help_needed=excluded.help_needed, updated_at=statement_timestamp();
    when 'study_help' then
      insert into public.study_help_request_details(request_id,course_or_subject,topic)
      values(v_id,btrim(v_details->>'course_or_subject'),btrim(v_details->>'topic'))
      on conflict(request_id) do update set course_or_subject=excluded.course_or_subject, topic=excluded.topic, updated_at=statement_timestamp();
    end case;
  end if;
  if p_request_id is not null and v_old.points<>v_points::integer then
    -- The parent round was advanced above, preserving prior consent history.
    update public.request_offers set status='rejected',decided_at=clock_timestamp(),updated_at=clock_timestamp()
    where request_id=v_id and status='pending';
  end if;
  return v_id;
end $$;

create or replace function public.get_request_feed(p_category text default null, p_campus_id uuid default null,
  p_limit integer default 20, p_offset integer default 0)
returns setof public.requests language plpgsql security invoker set search_path='' as $$
begin
  perform safety_private.check_account_access();
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if p_limit is null or p_limit < 1 or p_limit > 50 or p_offset is null or p_offset < 0 then
    raise exception 'Invalid pagination' using errcode='22023'; end if;
  if p_category is not null and p_category not in ('delivery','pickup','event_help','study_help','other') then
    raise exception 'Invalid category' using errcode='22023'; end if;
  return query select r.* from public.requests r
    where (r.status='open' or (r.status='accepted' and r.team_revision is not null)) and r.deadline_at > statement_timestamp()
      and not safety_private.student_blocked(r.owner_id)
      and (p_category is null or r.category=p_category) and (p_campus_id is null or r.campus_id=p_campus_id)
    order by r.is_urgent desc,r.created_at desc,r.id desc limit p_limit offset p_offset;
end $$;

notify pgrst, 'reload schema';
commit;
