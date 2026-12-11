-- Authorize a maintenance object that already exists. Nothing is changed and
-- its cleanup expires this permit as soon as the transaction commits.
begin;
do $$begin
  perform migration_guard_private.authorize_change('truncate',array['migration_guard_private','approvals'],'Test expiration');
end;$$;
commit;

begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create schema guard_fixture;
create schema guard_fixture_private;
create type guard_fixture.tag as enum ('first','second');
create table guard_fixture.parent (id integer primary key);
create table guard_fixture_private.entries (
  id integer references guard_fixture.parent,
  old_value text,
  tag guard_fixture.tag
);
insert into guard_fixture.parent values (1),(2);
insert into guard_fixture_private.entries values (1,'1','first'),(2,'2','second');
create table public.guard_fixture_copy as select id from guard_fixture_private.entries;

create schema guard_fixture_incoming;
create table guard_fixture_incoming.students (id integer);
create table guard_fixture_incoming.events (id integer) partition by range (id);
create table guard_fixture_incoming.events_current partition of guard_fixture_incoming.events default;
alter schema guard_fixture_incoming rename to guard_fixture_incoming_private;

select is(
  (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.relnamespace = 'guard_fixture_incoming_private'::regnamespace
     and t.tgfoid = 'migration_guard_private.guard_truncate()'::regprocedure
     and t.tgenabled in ('O','A') and t.tgtype = 34),
  3::bigint, 'Renaming a schema into protected scope guards its existing table, partitioned table and partition');
select throws_ok($$truncate guard_fixture_incoming_private.students$$, '42501',
  'Clu database guard requires approval for truncate on {guard_fixture_incoming_private,students}',
  'Truncation in a renamed private schema requires approval for the new qualified name');

select throws_ok($$truncate migration_guard_private.approvals$$,'42501',null,
  'Approval from an earlier committed transaction cannot be reused on the same object');
select ok(to_regclass('migration_guard_private.installation_probe') is null,
  'The installation probe left no table');
select is_empty($$
  select c.oid from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where c.relkind in ('r','p') and c.relpersistence <> 't'
    and migration_guard_private.protected_truncate(n.nspname,c.relname)
    and not exists (select from pg_trigger t where t.tgrelid=c.oid and t.tgname='clu_guard_truncate'
      and t.tgenabled in ('A','O') and t.tgtype=34 and t.tgfoid='migration_guard_private.guard_truncate()'::regprocedure)
$$, 'Every existing protected table has its enabled BEFORE TRUNCATE trigger');
select ok(not has_function_privilege(r,'migration_guard_private.authorize_change(text,text[],text)','EXECUTE')
       and not has_schema_privilege(r,'migration_guard_private','USAGE')
       and not has_table_privilege(r,'migration_guard_private.approvals','INSERT'),
       r || ' cannot grant migration approvals')
from unnest(array['anon','authenticated','service_role']) r;

select throws_ok($$drop table guard_fixture_private.entries$$, '42501', null, 'Dropping an application table is blocked');
select throws_ok($$drop schema guard_fixture_private cascade$$, '42501', null, 'Cascading schema removal is blocked');
select throws_ok($$drop owned by current_user$$, '42501', null, 'A bulk owner drop is blocked before removing its own guard');
select throws_ok($$alter table guard_fixture_private.entries drop column old_value$$, '42501', null, 'Dropping a column is blocked');
select throws_ok($$drop type guard_fixture.tag cascade$$, '42501', null, 'A cascade from an external type cannot drop a protected column');
select throws_ok($$alter table guard_fixture_private.entries alter column old_value type integer using old_value::integer$$,
  '42501', null, 'A physical type rewrite needs table-specific approval');
select throws_ok($$truncate guard_fixture_private.entries$$, '42501', null, 'A new private application table is protected');
select throws_ok($$truncate public.guard_fixture_copy$$, '42501', null, 'A public CTAS table is immediately protected');
select throws_ok($$truncate guard_fixture.parent cascade$$, '42501', null, 'A truncate cascade checks each affected table');
select throws_ok($$drop trigger clu_guard_truncate on guard_fixture_private.entries$$,
  '42501', null, 'An individual guard trigger cannot be accidentally removed');
select throws_ok($$alter table guard_fixture_private.entries disable trigger clu_guard_truncate$$,
  '42501', null, 'An ALTER TABLE cannot accidentally disable the truncate guard');
select is((select count(*) from guard_fixture_private.entries), 2::bigint, 'Blocked operations preserve all fixture rows');
select lives_ok($$update guard_fixture_private.entries set old_value='3' where id=2$$, 'Normal scoped updates can proceed');
select lives_ok($$delete from guard_fixture_private.entries where id=2$$, 'Normal scoped deletes can proceed');
select lives_ok($$alter table guard_fixture_private.entries add column note text$$, 'Additive DDL can proceed');

select migration_guard_private.authorize_change('drop column',array['guard_fixture_private','entries','note'],'Remove the fixture note');
select throws_ok($$alter table guard_fixture_private.entries drop column old_value$$,
  '42501', null, 'Approval is limited to the exact column');
select lives_ok($$alter table guard_fixture_private.entries drop column note$$, 'The approved column can be removed');
select migration_guard_private.authorize_change('drop schema',array['guard_fixture_private'],'Retire the fixture');
-- A schema drop that removes the guard itself cannot reach its sql_drop callback.
-- The pending deferred approval cleanup also locks its table against such a drop.
select throws_ok($$drop schema migration_guard_private cascade$$, '55006', null,
  'Approving an unrelated schema cannot remove the guard or its pending approvals');
select throws_ok($$drop schema guard_fixture_private cascade$$, '42501', null, 'Schema approval cannot remove its tables without their own approval');
select throws_ok($$drop schema guard_fixture cascade$$, '42501', null, 'A schema approval cannot apply to a different schema');
select migration_guard_private.authorize_change('truncate',array['guard_fixture_private','entries'],'Clear the fixture');
select throws_ok($$truncate public.guard_fixture_copy$$, '42501', null, 'Truncate approval is limited to one table');
select lives_ok($$truncate guard_fixture_private.entries$$, 'The approved table can be truncated');
select migration_guard_private.authorize_change('drop table',array['guard_fixture_private','entries'],'Retire fixture table');
select lives_ok($$drop schema guard_fixture_private cascade$$, 'Approvals for the schema and its table allow the reviewed cascade');

-- Force the deferred commit cleanup while retaining the pgTAP transaction.
set constraints migration_guard_private.expire_approval immediate;
select is_empty($$select 1 from migration_guard_private.approvals$$, 'Commit cleanup removes all scoped approvals');
select throws_ok($$drop schema guard_fixture cascade$$, '42501', null, 'Expired approvals no longer allow a drop');
select * from finish();
rollback;
