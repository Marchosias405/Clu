begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;
select no_plan();

create function pg_temp.uid(i integer) returns uuid language sql immutable as $$
  select ('ca440000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid;
$$;
create function pg_temp.login(i integer) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', pg_temp.uid(i)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.uid(i),
    'role', 'authenticated', 'session_id', pg_temp.uid(i+100))::text, true);
end;
$$;
create temp table ids (label text primary key, id uuid not null);
grant select, insert on ids to authenticated;
create function pg_temp.ref(n text) returns uuid language sql as $$
  select id from ids where label = n;
$$;
create function pg_temp.issue(student integer, op integer, action text, expected integer default 0)
returns uuid language sql as $$
  select (public.take_direct_moderation_action('student', pg_temp.uid(student), pg_temp.uid(op),
    action, 'spam', (public.get_direct_moderation_context('student', pg_temp.uid(student))->>'updated_at')::timestamptz,
    expected)->>'action_id')::uuid;
$$;
create function pg_temp.correct(student integer, n text, correction text) returns boolean language sql as $$
  select public.correct_student_action(pg_temp.uid(student), pg_temp.ref(n), correction);
$$;
create function pg_temp.item(student integer, n text) returns jsonb language sql as $$
  select item from jsonb_array_elements(public.list_student_corrections(pg_temp.uid(student))) item
  where (item->>'id')::uuid = pg_temp.ref(n);
$$;
create function pg_temp.appeal(n text, op integer) returns uuid language sql as $$
  select public.submit_moderation_appeal(pg_temp.ref(n),pg_temp.uid(op),'Please review this action again.');
$$;
insert into auth.users(raw_app_meta_data,id,email,email_confirmed_at)
select '{"provider":"email"}'::jsonb, pg_temp.uid(n), 'corrections-'||n||'@sfu.ca', now()
from generate_series(1,7) n;
update public.profiles set display_name='Correction fixture',onboarding_completed_at=now(),is_discoverable=false
where id in (select pg_temp.uid(n) from generate_series(1,7) n);
insert into auth.sessions(id,user_id,created_at,updated_at)
select pg_temp.uid(n+100),pg_temp.uid(n),now(),now() from generate_series(1,7) n;
select safety_private.assign_staff_role(pg_temp.uid(3),'moderator',true,'Rollback only moderator');
select safety_private.assign_staff_role(pg_temp.uid(4),'admin',true,'Rollback only first admin');
select safety_private.assign_staff_role(pg_temp.uid(5),'admin',true,'Rollback only second admin');

select ok(not has_function_privilege(r, p.oid, 'execute'), r||' cannot call '||p.proname)
from pg_proc p cross join unnest(array['anon','service_role']) r
where p.pronamespace='public'::regnamespace and p.proname in ('list_student_corrections','correct_student_action','correct_report_action');
set local role authenticated;
select pg_temp.login(4);
insert into ids values ('warning',pg_temp.issue(1,501,'warn')), ('ban',pg_temp.issue(2,502,'suspend_7_days'));
reset role;
insert into ids select 'warning_case',report_id from safety_private.enforcement_actions where id=pg_temp.ref('warning');
set local role authenticated;
select throws_ok($$select public.correct_report_action(pg_temp.ref('warning_case'),pg_temp.ref('ban'),'remove_suspension')$$,
  '42501',null,'Cannot correct an action on a different report');
select is(pg_temp.item(1,'warning')->>'reason','spam','Admin sees the student notice for the selected action');
select is(pg_temp.item(2,'ban')->>'can_lift','true','A suspended student remains selectable for correction');
select throws_ok($$select public.list_student_corrections(pg_temp.uid(1),now(),null)$$,'22023',null,'Partial page cursors are rejected');
select throws_ok($$select public.list_student_corrections(pg_temp.uid(4))$$,'42501',null,'Cannot review self');
select throws_ok($$select public.list_student_corrections(pg_temp.uid(3))$$,'42501',null,'Cannot review staff');
select throws_ok($$select pg_temp.correct(4,'warning','remove_warning')$$,'42501',null,'Cannot correct self');
select throws_ok($$select pg_temp.correct(3,'warning','remove_warning')$$,'42501',null,'Cannot correct staff');
select throws_ok($$select pg_temp.correct(2,'warning','remove_warning')$$,'42501',null,'Action belongs to another student');
select throws_ok($$select pg_temp.correct(2,'ban','remove_warning')$$,'22023',null,'Cannot lower a warning count with a suspension ID');
select throws_ok($$select pg_temp.correct(1,'warning','remove_all')$$,'22023',null,'No bulk correction is available');
select pg_temp.login(3);
select throws_ok($$select public.correct_report_action(pg_temp.ref('warning_case'),pg_temp.ref('warning'),'remove_warning')$$,
  '42501',null,'Moderators cannot correct a decision on a report');
select throws_ok($$select public.list_student_corrections(pg_temp.uid(1))$$,'42501',null,'Moderators cannot browse actions');
select throws_ok($$select pg_temp.correct(1,'warning','remove_warning')$$,'42501',null,'Moderators cannot correct actions');
select pg_temp.login(1);
select throws_ok($$select public.list_student_corrections(pg_temp.uid(1))$$,'42501',null,'Students cannot browse actions');
select throws_ok($$select pg_temp.correct(1,'warning','remove_warning')$$,'42501',null,'Students cannot change their warning counts');
insert into ids values ('appeal-w',pg_temp.appeal('warning',601));
select pg_temp.login(2);
insert into ids values ('appeal-s',pg_temp.appeal('ban',602));

-- A correction races with another admin's open appeal form. Only one
-- decision can stand and replaying the exact action cannot send a second notice.
select pg_temp.login(5);
select is(public.correct_report_action(pg_temp.ref('warning_case'),pg_temp.ref('warning'),'remove_warning'),true,
  'A second admin can correct the exact action from its report');
select is(pg_temp.correct(1,'warning','remove_warning'),true,'A warning removal can be safely retried');
select is(public.list_student_corrections(pg_temp.uid(1)), '[]'::jsonb,'Corrected warning leaves the active list');
select is(pg_temp.correct(2,'ban','remove_suspension'),true,'Remove a direct suspension');
select is(pg_temp.correct(2,'ban','remove_suspension'),true,'Safe suspension retry');
select is(public.get_moderation_appeal(pg_temp.ref('appeal-w'))->>'status','overturned','The pending warning appeal is accepted');
select is(public.get_moderation_appeal(pg_temp.ref('appeal-s'))->>'status','overturned','The pending suspension appeal is accepted');
select pg_temp.login(4);
select throws_ok($$select public.resolve_moderation_appeal(pg_temp.ref('appeal-w'),pg_temp.uid(701),0,'upheld',
  'Previously opened appeal form.')$$,'PT409',null,'A stale appeal cannot change a correction');
select throws_ok($$select pg_temp.issue(1,503,'warn',1)$$,'PT409',null,'A stale warning count cannot confirm a new warning');
select is(pg_temp.issue(1,501,'warn'),pg_temp.ref('warning'),'Retrying the original warning reuses the original receipt');
select pg_temp.login(1);
select is(public.get_my_account_standing()->>'warning_count','0','A retry cannot restore the removed warning or subtract twice');
select throws_ok($$select pg_temp.appeal('warning',603)$$,'42501',null,'Students cannot open a new appeal for a removed warning');
select pg_temp.login(2);
select is(public.get_my_account_standing()->>'suspended','false','Lifting the only suspension restores app access');
select lives_ok($$select * from public.get_request_feed()$$,'The same session can read the feed again');
reset role;
select is((select count(*) from safety_private.enforcement_actions where id in (pg_temp.ref('ban'),pg_temp.ref('warning'))
  and actor_id=pg_temp.uid(4) and revoked_at is not null and reason='spam'),2::bigint,'The original actions and notes remain in the audit history');
select is((select count(*) from safety_private.appeal_decisions where appeal_id in (pg_temp.ref('appeal-w'),pg_temp.ref('appeal-s'))
  and admin_id=pg_temp.uid(5) and outcome='overturned'),2::bigint,'Each corrected appeal records the acting admin exactly once');
select is((select count(*) from public.notifications where recipient_id=pg_temp.uid(1) and title='Warning removed'),
  1::bigint,'One warning correction notice');
select is((select count(*) from public.notifications where recipient_id=pg_temp.uid(2) and title='Suspension removed'),
  1::bigint,'One suspension correction notice');

-- Overlapping restrictions must be evaluated individually. Removing the
-- first warning invalidates the automatic block but leaves a separate one.
set local role authenticated;
select pg_temp.login(4);
insert into ids values ('a1',pg_temp.issue(6,511,'warn',0)),('a2',pg_temp.issue(6,512,'warn',1)),
  ('a3',pg_temp.issue(6,513,'warn',2)),('separate',pg_temp.issue(6,514,'suspend_7_days'));
select is(pg_temp.item(6,'a3')->>'can_lift','true','A third warning can have its suspension lifted');
select pg_temp.login(6);
select is((select x->>'suspension_ended' from jsonb_array_elements(public.get_my_moderation_actions()) x
  where x->>'id'=pg_temp.ref('a3')::text),'false','A current automatic suspension is not presented as ended');
select pg_temp.login(4);
select is(jsonb_array_length(public.list_student_corrections(pg_temp.uid(6),
  (pg_temp.item(6,'a2')->>'created_at')::timestamptz,pg_temp.ref('a2'))),1,'Paging past the second warning returns only the first warning');
select is(pg_temp.correct(6,'a1','remove_warning'),true,'An earlier warning can be removed without an appeal');
select is(pg_temp.item(6,'a3')->>'can_lift','false','The third warning no longer has an active suspension');
select pg_temp.login(6);
select is(public.get_my_account_standing()->>'warning_count','2','Only the chosen warning is removed');
select is(public.get_my_account_standing()->>'suspended','true','The separate seven-day suspension remains');
select is((select x->>'suspension_ended' from jsonb_array_elements(public.get_my_moderation_actions()) x
  where x->>'id'=pg_temp.ref('a3')::text),'true','History identifies the ended automatic suspension despite an overlapping suspension');
reset role;
select is((select count(*) from public.notifications where recipient_id=pg_temp.uid(6)
  and source_event_key='moderation-warning:'||pg_temp.ref('a1')::text and title='Warning removed'
  and body like '%suspension%ended%Other suspensions%' and read_at is null),1::bigint,
  'The correction explicitly tells the student which suspension ended without promising access');
select is((select count(*) from public.notifications where recipient_id=pg_temp.uid(6)
  and source_event_key='moderation-warning:'||pg_temp.ref('a3')::text and title='Suspension removed'
  and body like '%warning still counts%spam'),1::bigint,
  'The original third warning notice keeps its note and explains the suspension ended');
select is((select title from public.notifications where recipient_id=pg_temp.uid(6)
  and source_event_key='moderation-warning:'||pg_temp.ref('a2')::text),'Formal warning',
  'The unaffected warning notice is unchanged');
set local role authenticated;
select pg_temp.login(4);
select is(pg_temp.correct(6,'separate','remove_suspension'),true,'Remove the last independent suspension');
select pg_temp.login(6);
select is(public.get_my_account_standing()->>'suspended','false','The invalidated automatic suspension does not return');

-- Lift only an automatic suspension and verify a later independent appeal
-- cannot cause standing to reinstate it.
select pg_temp.login(4);
insert into ids values ('b1',pg_temp.issue(7,521,'warn',0)),('b2',pg_temp.issue(7,522,'warn',1)),
  ('b3',pg_temp.issue(7,523,'warn',2)),('b4',pg_temp.issue(7,524,'warn',3));
select is(pg_temp.correct(7,'b3','remove_suspension'),true,'Lift only the automatic suspension');
select is(pg_temp.correct(7,'b3','remove_suspension'),true,'Automatic suspension retry is harmless');
select is(pg_temp.item(7,'b3')->>'can_lift','false','The warning remains but its suspension cannot be lifted twice');
select pg_temp.login(7);
select is(public.get_my_account_standing()->>'warning_count','4','Lifting a suspension does not remove a warning');
select is((select x->>'suspension_ended' from jsonb_array_elements(public.get_my_moderation_actions()) x
  where x->>'id'=pg_temp.ref('b3')::text),'true','History shows when the suspension alone has been lifted');
select is(public.get_my_account_standing()->>'suspended','false','The student can immediately use the app');
insert into ids values ('appeal-b4',pg_temp.appeal('b4',604));
select pg_temp.login(5);
select public.resolve_moderation_appeal(pg_temp.ref('appeal-b4'),pg_temp.uid(702),0,'overturned','The fourth warning was a mistake.');
select pg_temp.login(7);
select is(public.get_my_account_standing()->>'warning_count','3','A separate successful appeal still lowers the count');
select is(public.get_my_account_standing()->>'suspended','false','An unrelated appeal does not revive the lifted suspension');
insert into ids values ('appeal-b3',pg_temp.appeal('b3',605));
select pg_temp.login(4);
select is(pg_temp.correct(7,'b3','remove_warning'),true,'The warning itself remains independently correctable');
select is(public.get_moderation_appeal(pg_temp.ref('appeal-b3'))->>'status','overturned','The remaining warning could still be appealed');

reset role;
select is((select count(*) from safety_private.enforcement_actions
  where id in (pg_temp.ref('a1'),pg_temp.ref('separate')) and corrected_by=pg_temp.uid(4) and revoked_at is not null),
  2::bigint,'Direct corrections record who made each change and when');
select ok((select suspension_lifted_by=pg_temp.uid(4) and suspension_lifted_at is not null
  and revoked_at>=suspension_lifted_at from safety_private.enforcement_actions where id=pg_temp.ref('b3')),
  'The earlier suspension lift remains auditable after a later warning correction');
update safety_private.staff_roles set enabled=false where profile_id=pg_temp.uid(4);
set local role authenticated;
select pg_temp.login(4);
select throws_ok($$select public.list_student_corrections(pg_temp.uid(7))$$,'42501',null,'Role loss blocks new reads immediately');
select throws_ok($$select pg_temp.correct(7,'b3','remove_warning')$$,'42501',null,'Role loss blocks even a previously successful retry');
select throws_ok($$select pg_temp.correct(7,'b2','remove_warning')$$,'42501',null,'Role loss blocks further changes');
reset role;
select * from finish();
rollback;
