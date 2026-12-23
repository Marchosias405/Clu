begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- Old clients and saved retries still use the four original values. Filter
-- before applying the shared cursor so a page can span all three open states.
create or replace function safety_private.moderation_queue(p_status text, p_before_created_at timestamptz, p_before_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid:=safety_private.require_staff();
  v_result jsonb;
  v_statuses text[];
begin
  if p_status is null or p_status not in ('new','reviewing','dismissed','escalated','unresolved','resolved')
    or ((p_before_created_at is null) <> (p_before_id is null)) then
    raise exception using errcode='22023',message='Invalid report queue filter.';
  end if;
  v_statuses:=case p_status
    when 'unresolved' then array['new','reviewing','escalated']
    when 'resolved' then array['dismissed']
    else array[p_status] end;
  select coalesce(jsonb_agg(to_jsonb(q) order by created_at desc,report_id desc),'[]'::jsonb) into v_result from (
    select id as report_id,target_type,reason,created_at,triage_status,triage_version
    from safety_private.reports
    where triage_status=any(v_statuses) and reporter_id is distinct from v_actor and reported_profile_id is distinct from v_actor
      -- Direct actions create their own audit cases, not student complaints.
      and (p_status not in ('unresolved','resolved') or origin='student_report')
      and (p_before_id is null or (created_at,id)<(p_before_created_at,p_before_id))
    order by created_at desc,id desc limit 20
  ) q;
  return v_result;
end;
$$;

-- Admins can act without a separate status change. Keep role and identity
-- checks, exact retries, revision checks and warning locks in the same RPCs.
do $patch$
declare
  context_def text:=pg_get_functiondef('safety_private.enforcement_context(uuid)'::regprocedure);
  action_def text:=pg_get_functiondef('safety_private.enforce_report(uuid,uuid,integer,text,text,timestamptz,integer)'::regprocedure);
  old_context constant text:=$sql$report.triage_status='escalated'$sql$;
  old_action constant text:=$sql$report.triage_status<>'escalated'$sql$;
begin
  if position(old_context in context_def)=0 or position(old_action in action_def)=0 then
    raise exception 'Report eligibility changed. Review the new status checks before applying.';
  end if;
  execute replace(context_def,old_context,$sql$report.triage_status in ('new','reviewing','escalated')$sql$);
  execute replace(replace(action_def,old_action,$sql$report.triage_status not in ('new','reviewing','escalated')$sql$),
    'Reload the escalated report before acting.', 'Reload the report and check that it is unresolved.');
end;
$patch$;
commit;
