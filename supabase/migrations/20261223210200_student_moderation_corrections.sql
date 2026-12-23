-- Admin corrections reference one exact decision. Keep the original receipt,
-- reason and warning basis for appeals, exact retries and normal case retention.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table safety_private.enforcement_actions
  add column corrected_by uuid references public.profiles(id) on delete set null,
  add column suspension_lifted_by uuid references public.profiles(id) on delete set null,
  add column suspension_lifted_at timestamptz;
create index action_correction_actor_idx on safety_private.enforcement_actions(corrected_by) where corrected_by is not null;
create index action_lift_actor_idx on safety_private.enforcement_actions(suspension_lifted_by) where suspension_lifted_by is not null;

-- Never use the inherited suspended_until from an action receipt. A third
-- warning's suspension can be lifted separately while the warning still counts.
create view safety_private.valid_suspensions with (security_invoker=true) as
select a.id, a.subject_id, a.created_at + interval '7 days' as expires_at
from safety_private.enforcement_actions a
where a.revoked_at is null and a.suspension_lifted_at is null
  and (a.kind='suspend_7_days' or (a.automatic_suspension and cardinality(a.warning_basis)=3 and not exists(
    select 1 from unnest(a.warning_basis) b(id) left join safety_private.enforcement_actions w on w.id=b.id
    where w.id is null or w.revoked_at is not null)));
revoke all on safety_private.valid_suspensions from public, anon, authenticated, service_role;

-- All paths which recalculate standing must respect an earlier lift, including
-- an appeal decided much later. Replace only the existing expiry calculation.
do $patch$
declare
  routine regprocedure;
  def text;
  first_line constant text := $a$select max(a.created_at+interval '7 days') into expiry from safety_private.enforcement_actions a$a$;
  last_line constant text := 'where w.id is null or w.revoked_at is not null)));';
  from_pos integer;
  end_pos integer;
begin
  foreach routine in array array[
    'safety_private.resolve_appeal(uuid,uuid,integer,text,text)'::regprocedure,
    'safety_private.owner_review_staff_appeal(uuid,uuid,integer,timestamptz,text,text)'::regprocedure
  ] loop
    def := pg_get_functiondef(routine);
    from_pos := strpos(def,first_line);
    end_pos := strpos(def,last_line);
    if from_pos=0 or end_pos<=from_pos then raise exception 'Check the appeal calculation in %', routine; end if;
    def := overlay(def placing 'select max(expires_at) into expiry from safety_private.valid_suspensions where subject_id=action.subject_id;'
      from from_pos for end_pos+length(last_line)-from_pos);
    def := replace(def,'Warning overturned','Warning removed');
    def := replace(def,'This warning was overturned on appeal.','This warning was removed.');
    def := replace(def,'Request removal overturned.','The request is visible again.');
    execute replace(def,'The hide decision was overturned.','The decision to hide this review was reversed.');
  end loop;
end;
$patch$;

create or replace function notifications_private.copy_appeal_decision(p_decision safety_private.appeal_decisions)
returns void language plpgsql security definer set search_path='' as $$
declare recipient uuid;
begin
  select appellant_id into recipient from safety_private.appeals where id=p_decision.appeal_id;
  if recipient is null then return; end if;
  insert into public.notifications(recipient_id,event_type,title,body,navigation_key,source_event_key,created_at)
  values(recipient,'appeal_decided',
    case when p_decision.outcome='overturned' then 'Appeal accepted' else 'Appeal declined' end,
    'Open Account decisions & appeals to see the response and your current warning count.',
    'account_notice','moderation-appeal:'||p_decision.id::text,p_decision.created_at)
  on conflict(recipient_id,source_event_key) do nothing;
end $$;

-- Update the original private bell item instead of leaving a stale warning
-- or sending multiple notices on retry. Appeal decisions have their own item.
create function notifications_private.correct_action_notice()
returns trigger language plpgsql security definer set search_path='' as $$
declare removed_warning boolean := new.kind='warn' and new.revoked_at is not null;
begin
  update public.notifications set
    title=case when removed_warning then 'Warning removed' else 'Suspension removed' end,
    body=case when removed_warning then 'This warning no longer counts.'
      when new.kind='warn' then 'The suspension ended. The warning still counts.'
      else 'This suspension has been removed. Other decisions still apply.' end
      ||E'\n\nOriginal note: '||new.reason,
    read_at=null
  where recipient_id=new.subject_id and source_event_key=
    (case when new.kind='warn' then 'moderation-warning:' else 'moderation-action:' end)||new.id::text;
  return new;
end $$;
revoke all on function notifications_private.correct_action_notice() from public,anon,authenticated,service_role;
create trigger correct_action_notice after update of revoked_at,suspension_lifted_at on safety_private.enforcement_actions
  for each row when (new.kind in ('warn','suspend_7_days') and
    ((old.revoked_at is null and new.revoked_at is not null) or
     (old.suspension_lifted_at is null and new.suspension_lifted_at is not null)))
  execute function notifications_private.correct_action_notice();

create function safety_private.list_student_corrections(p_profile_id uuid,p_before_created_at timestamptz,p_before_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=safety_private.require_profile_admin(); result jsonb;
begin
  if p_profile_id=actor or not exists(select from safety_private.reviewable_students where id=p_profile_id) then
    raise exception using errcode='42501',message='Student unavailable.';
  end if;
  if (p_before_created_at is null)<>(p_before_id is null) or not isfinite(p_before_created_at) then
    raise exception using errcode='22023',message='Invalid page.';
  end if;
  select coalesce(jsonb_agg(to_jsonb(q) order by q.created_at desc,q.id desc),'[]'::jsonb)
    into result from (
      select a.id,a.kind,a.reason,a.created_at,s.id is not null as can_lift
      from safety_private.enforcement_actions a join safety_private.reports r on r.id=a.report_id
      left join safety_private.valid_suspensions s on s.id=a.id and s.expires_at>now()
      where a.subject_id=p_profile_id and a.revoked_at is null and r.reporter_id is distinct from actor
        and (a.kind='warn' or s.id is not null)
        and (p_before_id is null or (a.created_at,a.id)<(p_before_created_at,p_before_id))
      order by a.created_at desc,a.id desc limit 20
    ) q;
  return result;
end $$;

create function safety_private.correct_student_action(p_profile_id uuid,p_action_id uuid,p_correction text)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=safety_private.require_profile_admin();
  item safety_private.enforcement_actions;
  pending safety_private.appeals;
  case_id uuid;
  lift_only boolean;
begin
  if p_correction is null or p_correction not in ('remove_warning','remove_suspension') then
    raise exception using errcode='22023',message='Choose a correction.';
  end if;
  -- Same report -> student lock order as enforcement and appeal decisions.
  select r.id into case_id from safety_private.reports r
    join safety_private.enforcement_actions a on a.report_id=r.id
    where a.id=p_action_id and a.subject_id=p_profile_id and r.reporter_id is distinct from actor
      and r.reported_profile_id=p_profile_id and a.kind in ('warn','suspend_7_days')
      and p_profile_id<>actor for update of r;
  if not found then raise exception using errcode='42501',message='Action unavailable.'; end if;
  perform 1 from public.profiles where id=p_profile_id for no key update;
  if not exists(select from safety_private.reviewable_students where id=p_profile_id) then
    raise exception using errcode='42501',message='Student unavailable.';
  end if;
  -- An appeal submission locks this row before inserting. Check for that appeal
  -- only after obtaining the lock so a correction cannot strand a pending case.
  select * into strict item from safety_private.enforcement_actions where id=p_action_id for update;
  lift_only:=p_correction='remove_suspension' and item.kind='warn';
  if (lift_only and not item.automatic_suspension) or (p_correction='remove_warning' and item.kind<>'warn') then
    raise exception using errcode='22023',message='Choose the matching action.';
  end if;
  -- The exact action ID makes a repeat safe. Never pick another warning.
  if item.revoked_at is not null or (lift_only and item.suspension_lifted_at is not null) then return true; end if;
  if p_correction='remove_suspension' and not exists(
      select from safety_private.valid_suspensions where id=item.id and expires_at>clock_timestamp()) then
    raise exception using errcode='PT409',message='This suspension already ended.';
  end if;
  if lift_only then
    update safety_private.enforcement_actions set suspension_lifted_at=clock_timestamp(),suspension_lifted_by=actor
      where id=item.id;
  else
    select * into pending from safety_private.appeals where action_id=item.id and status='pending';
    if found then
      perform safety_private.resolve_appeal(pending.id,gen_random_uuid(),pending.version,'overturned',
        case when item.kind='warn' then 'An admin removed this warning.' else 'An admin removed this suspension.' end);
      return true;
    end if;
    update safety_private.enforcement_actions set revoked_at=clock_timestamp(),corrected_by=actor where id=item.id;
  end if;
  update safety_private.account_standing set
    warning_count=(select count(*) from safety_private.enforcement_actions
      where subject_id=p_profile_id and kind='warn' and revoked_at is null),
    suspended_until=(select max(expires_at) from safety_private.valid_suspensions where subject_id=p_profile_id)
    where profile_id=p_profile_id;
  update safety_private.reports set triage_version=triage_version+1 where id=case_id;
  return true;
end $$;

create function public.list_student_corrections(p_profile_id uuid,p_before_created_at timestamptz default null,p_before_id uuid default null)
returns jsonb language sql security invoker set search_path='' as $$
  select safety_private.check_account_access();
  select safety_private.list_student_corrections(p_profile_id,p_before_created_at,p_before_id);
$$;
create function public.correct_student_action(p_profile_id uuid,p_action_id uuid,p_correction text)
returns boolean language sql security invoker set search_path='' as $$
  select safety_private.check_account_access();
  select safety_private.correct_student_action(p_profile_id,p_action_id,p_correction);
$$;
revoke all on function safety_private.list_student_corrections(uuid,timestamptz,uuid),
  safety_private.correct_student_action(uuid,uuid,text),public.list_student_corrections(uuid,timestamptz,uuid),
  public.correct_student_action(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function safety_private.list_student_corrections(uuid,timestamptz,uuid),
  safety_private.correct_student_action(uuid,uuid,text),public.list_student_corrections(uuid,timestamptz,uuid),
  public.correct_student_action(uuid,uuid,text) to authenticated;
-- Allow correction from the original report without sending an anonymous
-- review author's identity to the browser. The shared helper checks the
-- student's eligibility again under lock before changing anything.
create function safety_private.correct_report_action(p_report_id uuid,p_action_id uuid,p_correction text)
returns boolean language plpgsql security definer set search_path='' as $$
declare actor uuid:=safety_private.require_profile_admin(); student uuid;
begin
  select a.subject_id into student from safety_private.enforcement_actions a
    join safety_private.reports r on a.report_id=r.id
    where r.id=p_report_id and a.id=p_action_id and r.reporter_id is distinct from actor
      and a.subject_id<>actor;
  if student is null then raise exception using errcode='42501',message='Action unavailable.'; end if;
  return safety_private.correct_student_action(student,p_action_id,p_correction);
end $$;
create function public.correct_report_action(p_report_id uuid,p_action_id uuid,p_correction text)
returns boolean language sql security invoker set search_path='' as $$
  select safety_private.check_account_access();
  select safety_private.correct_report_action(p_report_id,p_action_id,p_correction);
$$;
revoke all on function safety_private.correct_report_action(uuid,uuid,text), public.correct_report_action(uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function safety_private.correct_report_action(uuid,uuid,text), public.correct_report_action(uuid,uuid,text)
  to authenticated;

-- Reuse the existing admin projection. Never infer current suspension from
-- the historical maximum in the receipt or from the phone's clock.
do $patch$
declare
  def text:=pg_get_functiondef('safety_private.enforcement_context(uuid)'::regprocedure);
  anchor constant text:=$a$'revoked_at',revoked_at,'kind',kind$a$;
begin
  if cardinality(string_to_array(def,anchor))<>2 then raise exception 'Inspect report action projection'; end if;
  execute replace(def,anchor,anchor||$a$,
    'can_lift',admin and exists(select from safety_private.valid_suspensions vs
      where vs.id=enforcement_actions.id and vs.expires_at>now())$a$);
end;
$patch$;
notify pgrst,'reload schema';
commit;
