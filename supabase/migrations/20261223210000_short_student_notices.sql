-- Short student notices only. Keep the longer explanations for removing
-- content, handling student reports, and deciding appeals.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- A direct action also stores the notice on its private staff-origin case.
-- Student-submitted "other" reports still need ten characters.
alter table safety_private.reports
  drop constraint safety_reports_other_details_check,
  add constraint safety_reports_other_details_check check (
    reason <> 'other' or char_length(details) >= case when origin = 'admin_direct' then 1 else 10 end
  );
alter table safety_private.enforcement_actions
  drop constraint enforcement_actions_reason_check,
  add constraint enforcement_actions_reason_check check (
    reason = btrim(reason) and char_length(reason) <= 2000
    and char_length(reason) >= case when kind in ('warn', 'suspend_7_days') then 1 else 10 end
  );

-- Existing trigger fires only on new warnings and suspensions. Match JS trim()
-- so newlines and nonbreaking spaces cannot be sent as the entire note.
create or replace function safety_private.validate_student_notice() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.reason := safety_private.trim_review_text(new.reason);
  if new.reason is null or char_length(new.reason) > 2000 then
    raise exception using errcode = '22023', message = 'Enter a note of 1 to 2000 characters.';
  end if;
  return new;
end;
$$;

-- Both legacy wrappers call these count-aware routines. Keep the same admin
-- gates, locks, warning confirmations and fingerprints for old receipt retries.
do $patch$
declare
  routine regprocedure;
  definition text;
  validation constant text := 'char_length(btrim(p_reason)) not between 10 and 2000';
  new_validation constant text := $body$(case when p_kind in ('warn','suspend_7_days')
      then coalesce(char_length(safety_private.trim_review_text(p_reason)), 0) not between 1 and 2000
      else char_length(btrim(p_reason)) not between 10 and 2000 end)$body$;
  details constant text := $body$'other',btrim(p_reason),fingerprint,target.evidence$body$;
begin
  foreach routine in array array[
    'safety_private.direct_action(text,uuid,uuid,text,text,timestamptz,integer)'::regprocedure,
    'safety_private.enforce_report(uuid,uuid,integer,text,text,timestamptz,integer)'::regprocedure
  ] loop
    definition := pg_get_functiondef(routine);
    if cardinality(string_to_array(definition, validation)) <> 2 then
      raise exception 'Inspect notice validation in % before migrating', routine;
    end if;
    if routine = 'safety_private.direct_action(text,uuid,uuid,text,text,timestamptz,integer)'::regprocedure then
      if cardinality(string_to_array(definition, details)) <> 2 then
        raise exception 'Inspect direct action case details before migrating';
      end if;
      definition := replace(definition, details, $body$'other',case when p_kind in ('warn','suspend_7_days')
      then safety_private.trim_review_text(p_reason) else btrim(p_reason) end,fingerprint,target.evidence$body$);
    end if;
    execute replace(definition, validation, new_validation);
  end loop;
end;
$patch$;
commit;
