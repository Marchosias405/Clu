begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- Direct warnings can trigger a seven-day suspension. Confirm the count the
-- admin saw as well as the revision of the student, request or course review.
create function safety_private.direct_action(p_target_type text,p_target_id uuid,p_operation_id uuid,
  p_kind text,p_reason text,p_updated_at timestamptz,p_expected_warning_count integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=safety_private.require_appeal_admin(); target record; fingerprint bytea; payload jsonb;
  prior safety_private.direct_action_receipts; action safety_private.enforcement_actions;
  report_id uuid; result jsonb; standing safety_private.account_standing;
begin
  if p_target_type is null or p_target_type not in ('student','request','course_review') or p_target_id is null
    or p_operation_id is null or p_kind is null or p_kind not in ('warn','suspend_7_days','remove_review','remove_request')
    or (p_kind='remove_review' and p_target_type<>'course_review') or (p_kind='remove_request' and p_target_type<>'request')
    or p_reason is null or char_length(btrim(p_reason)) not between 10 and 2000
    or p_expected_warning_count is null or p_expected_warning_count<0
    or (p_kind<>'warn' and p_expected_warning_count<>0)
    or p_updated_at is null or not isfinite(p_updated_at) then
    raise exception using errcode='22023',message='Invalid direct admin action.';
  end if;
  -- Preserve receipts from clients that saved zero in the existing version field.
  payload:=jsonb_build_array(p_target_type,p_target_id,p_kind,btrim(p_reason),p_updated_at);
  if p_expected_warning_count<>0 then
    payload:=payload||jsonb_build_array(p_expected_warning_count);
  end if;
  fingerprint:=extensions.digest(convert_to(payload::text,'UTF8'),'sha256');
  perform pg_advisory_xact_lock(hashtextextended(actor::text||p_operation_id::text,1458));
  select * into prior from safety_private.direct_action_receipts where actor_id=actor and operation_id=p_operation_id;
  if found then
    if prior.action_id is null then raise exception using errcode='PT410',message='This decision has expired.'; end if;
    if prior.payload_hash<>fingerprint then raise exception using errcode='22023',message='Action retry does not match.'; end if;
    select * into action from safety_private.enforcement_actions where id=prior.action_id;
    return jsonb_build_object('action_id',action.id,'kind',action.kind,'warning_count',action.warning_count,
      'suspended_until',action.suspended_until,'automatic_suspension',action.automatic_suspension);
  end if;
  -- Parent lock prevents acceptance/completion/editing racing request removal.
  if p_target_type='request' then perform 1 from public.requests where id=p_target_id for update; end if;
  select * into target from safety_private.direct_target(p_target_type,p_target_id);
  if not found or target.subject_id=actor then raise exception using errcode='42501',message='Admin target unavailable.'; end if;
  perform 1 from public.profiles where id=target.subject_id and deleted_at is null for update;
  if not found or exists(select 1 from safety_private.staff_roles where profile_id=target.subject_id and enabled) then
    raise exception using errcode='42501',message='Admin target unavailable. Staff accounts require owner review.';
  end if;
  if p_target_type='course_review' then perform 1 from course_reviews_private.reviews where id=p_target_id for update; end if;
  select * into target from safety_private.direct_target(p_target_type,p_target_id);
  if not found or target.updated_at<>p_updated_at then
    raise exception using errcode='PT409',message='This content changed. Reload before acting.';
  end if;
  -- Warning and appeal writers serialize on the subject profile above. Check
  -- after waiting for it, but never reject an exact replay of an existing receipt.
  if p_kind='warn' then
    select * into standing from safety_private.account_standing where profile_id=target.subject_id for update;
    if coalesce(standing.warning_count,0)<>p_expected_warning_count then
      raise exception using errcode='PT409',message='The warning count changed. Reload before acting.';
    end if;
  end if;
  -- Staff-origin evidence is not represented as a student complaint. Each
  -- action has its own case so it can use existing audit, standing and appeals.
  insert into safety_private.reports(reporter_id,operation_id,target_type,reported_profile_id,request_id,course_review_id,
    reason,details,payload_hash,evidence,triage_status,origin)
  values(null,p_operation_id,p_target_type,target.subject_id,
    case when p_target_type='request' then p_target_id end,case when p_target_type='course_review' then p_target_id end,
    'other',btrim(p_reason),fingerprint,target.evidence,'escalated','admin_direct') returning id into report_id;
  if p_kind='remove_request' then
    perform safety_private.remove_request(p_target_id);
    insert into safety_private.account_standing(profile_id) values(target.subject_id) on conflict do nothing;
    select * into standing from safety_private.account_standing where profile_id=target.subject_id for update;
    insert into safety_private.enforcement_actions(report_id,actor_id,subject_id,operation_id,payload_hash,kind,incident_key,
      reason,warning_count,suspended_until)
    values(report_id,actor,target.subject_id,p_operation_id,fingerprint,p_kind,'request:'||p_target_id::text,
      btrim(p_reason),standing.warning_count,standing.suspended_until) returning * into action;
    update safety_private.reports set triage_version=1 where id=report_id;
    result:=jsonb_build_object('action_id',action.id,'kind',action.kind,'warning_count',action.warning_count,
      'suspended_until',action.suspended_until,'automatic_suspension',false);
  else
    result:=safety_private.enforce_report(report_id,p_operation_id,0,p_kind,p_reason,
      case when p_kind='remove_review' then p_updated_at end);
  end if;
  insert into safety_private.direct_action_receipts(actor_id,operation_id,payload_hash,action_id)
    values(actor,p_operation_id,fingerprint,(result->>'action_id')::uuid);
  return result;
end $$;

-- Earlier clients have no way to prove they confirmed a subsequent warning.
-- Preserve first warnings, other actions and exact receipt retries.
create or replace function safety_private.direct_action(p_target_type text,p_target_id uuid,p_operation_id uuid,
  p_kind text,p_reason text,p_updated_at timestamptz) returns jsonb
language sql security invoker set search_path='' as $$
  select safety_private.direct_action(p_target_type,p_target_id,p_operation_id,p_kind,p_reason,p_updated_at,0);
$$;

create function public.take_direct_moderation_action(p_target_type text,p_target_id uuid,p_operation_id uuid,
  p_kind text,p_reason text,p_updated_at timestamptz,p_expected_warning_count integer) returns jsonb
language sql security invoker set search_path='' as $$
  select safety_private.check_account_access();
  select safety_private.direct_action(p_target_type,p_target_id,p_operation_id,p_kind,p_reason,p_updated_at,p_expected_warning_count);
$$;

revoke all on function safety_private.direct_action(text,uuid,uuid,text,text,timestamptz,integer),
  public.take_direct_moderation_action(text,uuid,uuid,text,text,timestamptz,integer)
  from public,anon,authenticated,service_role;
grant execute on function safety_private.direct_action(text,uuid,uuid,text,text,timestamptz,integer),
  public.take_direct_moderation_action(text,uuid,uuid,text,text,timestamptz,integer) to authenticated;
notify pgrst,'reload schema';
commit;
