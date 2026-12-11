begin isolation level repeatable read;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(2);

create schema guard_snapshot_fixture;
create table guard_snapshot_fixture.entries (id integer);
select throws_ok($$alter schema guard_snapshot_fixture rename to guard_snapshot_private$$,'25001',
  'Clu database guard requires READ COMMITTED for ALTER SCHEMA',
  'Fixed snapshots must retry schema alterations in a new READ COMMITTED transaction');
select ok(to_regclass('guard_snapshot_fixture.entries') is not null,
  'The rejected alteration keeps the fixture under its original name');

select * from finish();
rollback;
