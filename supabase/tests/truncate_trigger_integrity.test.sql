begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select no_plan();

create role guard_trigger_fixture_owner;
grant guard_trigger_fixture_owner to postgres;
grant usage on schema extensions to guard_trigger_fixture_owner;
create schema trigger_test_private authorization guard_trigger_fixture_owner;
create schema trigger_test_shared authorization guard_trigger_fixture_owner;
set local role guard_trigger_fixture_owner;
create table trigger_test_private.entries (id integer);
create table trigger_test_shared.ordinary (id integer);
create function trigger_test_shared.record_change() returns trigger language plpgsql as $$
begin return null; end;
$$;
select throws_ok($$alter trigger clu_guard_truncate on trigger_test_private.entries rename to archived_guard$$,
  '42501','Clu database guard requires an enabled, unconditional BEFORE TRUNCATE trigger on trigger_test_private.entries',
  'Renaming the installed guard is rejected for the ordinary table owner');
select throws_ok($$create or replace trigger clu_guard_truncate before truncate on trigger_test_private.entries
  execute function trigger_test_shared.record_change()$$,'42501',
  'Clu database guard requires an enabled, unconditional BEFORE TRUNCATE trigger on trigger_test_private.entries',
  'Replacing the installed guard is rejected');
select lives_ok($$create trigger record_change after insert on trigger_test_private.entries
  execute function trigger_test_shared.record_change()$$,'An ordinary owner can install a separate trigger');
select lives_ok($$alter trigger record_change on trigger_test_private.entries rename to record_insert$$,
  'A separate application trigger can be renamed');
select lives_ok($$create trigger clu_guard_truncate after insert on trigger_test_shared.ordinary
  execute function trigger_test_shared.record_change()$$,'Unenrolled tables can use the same trigger name');

reset role;
select throws_ok($$create or replace trigger clu_guard_truncate before truncate on trigger_test_private.entries
  when (false) execute function migration_guard_private.guard_truncate()$$,'42501',null,
  'Even maintenance roles cannot silently make the guard conditional');
select lives_ok($$create or replace trigger clu_guard_truncate before truncate on trigger_test_private.entries
  execute function migration_guard_private.guard_truncate()$$,'Replacing the guard with its exact definition is allowed');
select migration_guard_private.authorize_change('leave scope',array['trigger_test_private','entries'],'Move guard fixture');
set local role guard_trigger_fixture_owner;
alter table trigger_test_private.entries set schema trigger_test_shared;
select throws_ok($$drop trigger clu_guard_truncate on trigger_test_shared.entries$$,
  '42501',null,'A moved guard cannot be removed while its table exists');
select throws_ok($$alter table trigger_test_shared.entries disable trigger clu_guard_truncate$$,
  '42501',null,'A moved guard still has to fire in normal sessions');
select throws_ok($$alter trigger clu_guard_truncate on trigger_test_shared.entries rename to archived_guard$$,
  '42501',null,'A moved guard retains its canonical name');
select throws_ok($$truncate trigger_test_shared.entries$$,'42501',
  'Clu database guard requires approval for truncate on {trigger_test_shared,entries}',
  'The moved guard still enforces the correct approval after the refused edits');
select lives_ok($$drop trigger record_insert on trigger_test_shared.entries$$,
  'Other triggers can still be removed after the move');
select lives_ok($$drop table trigger_test_shared.entries$$,'Dropping a released table retires its trigger registration');
reset role;
select * from finish();
rollback;
