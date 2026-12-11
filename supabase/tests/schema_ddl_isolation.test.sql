begin isolation level repeatable read;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(5);

create schema guard_snapshot_fixture;
create table guard_snapshot_fixture.entries (id integer);
select throws_ok($$alter schema guard_snapshot_fixture rename to guard_snapshot_private$$,'25001',
  'Clu database guard requires READ COMMITTED for ALTER SCHEMA',
  'Fixed snapshots must retry schema alterations in a new READ COMMITTED transaction');
select ok(to_regclass('guard_snapshot_fixture.entries') is not null,
  'The rejected alteration keeps the fixture under its original name');
select throws_ok($$alter extension pgtap add table guard_snapshot_fixture.entries$$,'25001',
  'Clu database guard requires READ COMMITTED for ALTER EXTENSION',
  'Extension maintenance uses a current view of its member relations');
create function guard_snapshot_fixture.record_change() returns trigger language plpgsql as $$ begin return null; end; $$;
select lives_ok($$create trigger clu_guard_truncate after insert on guard_snapshot_fixture.entries
  execute function guard_snapshot_fixture.record_change()$$,
  'A fixed snapshot can maintain an unrelated trigger on an unenrolled relation');
select is_empty($$select from migration_guard_private.protected_relations
    where relation_id='guard_snapshot_fixture.entries'::regclass$$,
  'Checking the fixed snapshot leaves unenrolled relations unregistered');

select * from finish();
rollback;
