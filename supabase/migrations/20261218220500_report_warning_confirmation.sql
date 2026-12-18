begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- Compare the confirmed count in the enforcement transaction shared by
-- report and direct actions. Check exact operation retries before standing.
create function safety_private.enforce_report(p_report_id uuid,p_operation_id uuid,p_expected_version integer,
  p_kind text,p_reason text,p_review_updated_at timestamptz,p_expected_warning_count integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=safety_private.require_staff(); report safety_private.reports; standing safety_private.account_standing;
  prior safety_private.enforcement_actions; review course_reviews_private.reviews; fingerprint bytea; payload jsonb; incident text;
  automatic boolean:=false; written timestamptz; result jsonb;
begin
  if not exists(select 1 from safety_private.staff_roles where profile_id=actor and enabled and role='admin') then
    raise exception using errcode='42501',message='An admin account is required for enforcement.';
  end if;
  if p_operation_id is null or p_report_id is null or p_expected_version is null or p_expected_version<0
    or p_expected_warning_count is null or p_expected_warning_count<0
    or (p_kind<>'warn' and p_expected_warning_count<>0)
    or p_kind is null or p_kind not in ('warn','suspend_7_days','remove_review')
    or p_reason is null or char_length(btrim(p_reason)) not between 10 and 2000
    or (p_review_updated_at is not null and not isfinite(p_review_updated_at)) then
    raise exception using errcode='22023',message='Invalid moderation action.';
  end if;
  -- Preserve the original hash for legacy receipts and first warnings. For
  -- subsequent warnings, a changed count is a different confirmation.
  payload:=jsonb_build_array(p_report_id,p_expected_version,p_kind,btrim(p_reason),p_review_updated_at);
  if p_expected_warning_count<>0 then
    payload:=payload||jsonb_build_array(p_expected_warning_count);
  end if;
  fingerprint:=extensions.digest(convert_to(payload::text,'UTF8'),'sha256');
  -- Serialize operation IDs even when a caller reuses one for another report.
  perform pg_advisory_xact_lock(hashtextextended(actor::text||p_operation_id::text,1451));
  select * into prior from safety_private.enforcement_actions where actor_id=actor and operation_id=p_operation_id;
  if found then
    if prior.payload_hash<>fingerprint then raise exception using errcode='22023',message='Action retry does not match.'; end if;
    return jsonb_build_object('action_id',prior.id,'kind',prior.kind,'automatic_suspension',prior.automatic_suspension,
      'suspended_until',prior.suspended_until,'warning_count',prior.warning_count);
  end if;
  select * into report from safety_private.reports where id=p_report_id
    and reporter_id is distinct from actor and reported_profile_id is distinct from actor for update;
  if not found then raise exception using errcode='42501',message='Report unavailable.'; end if;
  if report.triage_version<>p_expected_version or report.triage_status<>'escalated' then
    raise exception using errcode='PT409',message='Reload the escalated report before acting.';
  end if;
  if report.reported_profile_id is null then raise exception using errcode='PT409',message='Account no longer available.'; end if;
  -- Role assignment and enforcement serialize on the profile; do not allow
  -- one staff account to sanction another through this student-report flow.
  perform 1 from public.profiles where id=report.reported_profile_id for update;
  if exists(select 1 from safety_private.staff_roles where profile_id=report.reported_profile_id and enabled) then
    raise exception using errcode='42501',message='Staff accounts require owner review.';
  end if;
  incident:=report.target_type||':'||coalesce(report.message_id,report.course_review_id,report.request_id,report.id)::text;
  if exists(select 1 from safety_private.enforcement_actions where kind=p_kind and
    (report_id=p_report_id or (subject_id=report.reported_profile_id and incident_key=incident))) then
    raise exception using errcode='PT409',message='This action was already recorded for this incident.';
  end if;
  insert into safety_private.account_standing(profile_id) values(report.reported_profile_id) on conflict do nothing;
  select * into standing from safety_private.account_standing where profile_id=report.reported_profile_id for update;
  written:=clock_timestamp();
  if p_kind='warn' then
    -- Other reports, direct warnings and successful appeals can change
    -- standing without changing this report's version. Both locks are held.
    if standing.warning_count<>p_expected_warning_count then
      raise exception using errcode='PT409',message='The warning count changed. Reload before acting.';
    end if;
    standing.warning_count:=standing.warning_count+1;
    automatic:=standing.warning_count%3=0;
  elsif p_kind='remove_review' then
    select * into review from course_reviews_private.reviews where id=report.course_review_id for update;
    if not found or review.removed_at is not null or p_review_updated_at is null or review.updated_at<>p_review_updated_at then
      raise exception using errcode='PT409',message='The review changed or was removed. Reload before acting.';
    end if;
    update course_reviews_private.reviews set removed_at=written where id=review.id;
  end if;
  if p_kind='suspend_7_days' or automatic then
    standing.suspended_until:=greatest(coalesce(standing.suspended_until,written),written+interval '7 days');
  end if;
  update safety_private.account_standing set warning_count=standing.warning_count,suspended_until=standing.suspended_until
    where profile_id=standing.profile_id;
  insert into safety_private.enforcement_actions(report_id,actor_id,subject_id,operation_id,payload_hash,kind,incident_key,
    reason,warning_count,suspended_until,automatic_suspension,created_at)
    values(report.id,actor,standing.profile_id,p_operation_id,fingerprint,p_kind,incident,btrim(p_reason),standing.warning_count,
      standing.suspended_until,automatic,written) returning * into prior;
  update safety_private.reports set triage_version=triage_version+1 where id=report.id;
  return jsonb_build_object('action_id',prior.id,'kind',prior.kind,'automatic_suspension',prior.automatic_suspension,
    'suspended_until',prior.suspended_until,'warning_count',prior.warning_count);
end;
$$;

-- Pass through the count already checked by the direct action RPC. Stop
-- instead of installing the legacy fallback if that caller has changed.
do $patch$
declare
  def text:=pg_get_functiondef('safety_private.direct_action(text,uuid,uuid,text,text,timestamptz,integer)'::regprocedure);
  anchor constant text:=$call$case when p_kind='remove_review' then p_updated_at end);$call$;
begin
  if strpos(def,'safety_private.enforce_report(report_id,p_operation_id,0,p_kind,p_reason,')=0
     or cardinality(string_to_array(def,anchor))<>2 then
    raise exception 'Inspect the direct enforcement call before migrating';
  end if;
  execute replace(def,anchor,$call$case when p_kind='remove_review' then p_updated_at end,p_expected_warning_count);$call$);
end $patch$;

-- The existing public wrapper keeps its account-access check. An old client
-- can still replay an earlier receipt, but cannot confirm a subsequent warning.
create or replace function safety_private.enforce_report(p_report_id uuid,p_operation_id uuid,p_expected_version integer,
  p_kind text,p_reason text,p_review_updated_at timestamptz default null) returns jsonb
language sql security invoker set search_path='' as $$
  select safety_private.enforce_report(p_report_id,p_operation_id,p_expected_version,p_kind,p_reason,p_review_updated_at,0);
$$;

create function public.enforce_moderation_report(p_report_id uuid,p_operation_id uuid,p_expected_version integer,
  p_kind text,p_reason text,p_review_updated_at timestamptz,p_expected_warning_count integer) returns jsonb
language sql security invoker set search_path='' as $$
  select safety_private.check_account_access();
  select safety_private.enforce_report(p_report_id,p_operation_id,p_expected_version,p_kind,p_reason,
    p_review_updated_at,p_expected_warning_count);
$$;

revoke all on function safety_private.enforce_report(uuid,uuid,integer,text,text,timestamptz,integer),
  public.enforce_moderation_report(uuid,uuid,integer,text,text,timestamptz,integer) from public,anon,authenticated,service_role;
grant execute on function safety_private.enforce_report(uuid,uuid,integer,text,text,timestamptz,integer),
  public.enforce_moderation_report(uuid,uuid,integer,text,text,timestamptz,integer) to authenticated;
notify pgrst,'reload schema';
commit;
