-- Keep the two private notices consistent when correcting one warning
-- invalidates the suspension attached to a different (third) warning.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create or replace function notifications_private.correct_action_notice()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  removed_warning boolean := new.kind='warn' and new.revoked_at is not null;
  ended boolean := false;
begin
  if removed_warning then
    -- The AFTER trigger already sees the revoked warning. Check the other
    -- members of the original cycle to avoid relabeling an earlier correction.
    -- Preserve the third item's read state. Only the primary item becomes unread.
    with affected as (
      select a.id, a.reason from safety_private.enforcement_actions a
      where a.subject_id=new.subject_id and a.automatic_suspension
        and a.id<>new.id and a.revoked_at is null and a.suspension_lifted_at is null
        and a.created_at+interval '7 days'>new.revoked_at
        and cardinality(a.warning_basis)=3 and new.id=any(a.warning_basis)
        and not exists (
          select from unnest(a.warning_basis) b(id)
          left join safety_private.enforcement_actions w on w.id=b.id
          where b.id<>new.id and (w.id is null or w.revoked_at is not null)
        )
    ), updated as (
      update public.notifications n set title='Suspension removed',
        body=E'The suspension ended because another warning was removed. This warning still counts. Other suspensions still apply.\n\nOriginal note: '||a.reason
      from affected a where n.recipient_id=new.subject_id
        and n.source_event_key='moderation-warning:'||a.id::text
    )
    select exists(select from affected) or new.automatic_suspension into ended;
  end if;

  update public.notifications set
    title=case when removed_warning then 'Warning removed' else 'Suspension removed' end,
    body=case when removed_warning and ended then
        'This warning no longer counts. The seven-day suspension based on it has ended. Other suspensions still apply.'
      when removed_warning then 'This warning no longer counts.'
      when new.kind='warn' then 'The suspension ended. The warning still counts.'
      else 'This suspension has been removed. Other decisions still apply.' end
      ||E'\n\nOriginal note: '||new.reason,
    read_at=null
  where recipient_id=new.subject_id and source_event_key=
    (case when new.kind='warn' then 'moderation-warning:' else 'moderation-action:' end)||new.id::text;
  return new;
end $$;

-- A student's aggregate standing cannot identify which of several overlapping
-- suspensions ended. Expose only the status of this warning, never its basis.
create or replace function safety_private.my_moderation_actions(p_before_created_at timestamptz default null,p_before_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=safety_private.require_appeal_actor(); result jsonb;
begin
  if (p_before_created_at is null)<>(p_before_id is null) or (p_before_created_at is not null and not isfinite(p_before_created_at)) then
    raise exception using errcode='22023',message='Invalid page.'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'kind',a.kind,'reason',a.reason,'created_at',a.created_at,
    'revoked_at',a.revoked_at,'automatic_suspension',a.automatic_suspension,
    'suspension_ended',a.automatic_suspension and not exists (
      select from safety_private.valid_suspensions s where s.id=a.id and s.expires_at>statement_timestamp()
    ),
    'appeal',case when ap.id is not null then jsonb_build_object('id',ap.id,'explanation',ap.explanation,'status',ap.status,
      'created_at',ap.created_at,'decision_reason',d.reason,'effect',d.effect) end) order by a.created_at desc,a.id desc),'[]'::jsonb)
    into result from (
      select * from safety_private.enforcement_actions where subject_id=actor
      and (p_before_id is null or (created_at,id)<(p_before_created_at,p_before_id))
      order by created_at desc,id desc limit 20
    ) a left join safety_private.appeals ap on ap.action_id=a.id
      left join safety_private.appeal_decisions d on d.appeal_id=ap.id;
  return result;
end $$;

commit;
