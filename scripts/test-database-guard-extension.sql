-- Run with psql as supabase_admin in the disposable local Supabase stack.
-- All fixture objects and ownership changes are rolled back.
\set ON_ERROR_STOP on
begin;
set local role postgres;
create schema extension_test_shared;
create schema extension_test_private;
create extension lo with schema extension_test_shared;

-- PostgreSQL assigns trusted extension members to its bootstrap administrator.
-- Give this transaction's fixture members to their extension owner, so the
-- same ordinary role used by the migration and pgTAP suite performs the move.
reset role;
alter domain extension_test_shared.lo owner to postgres;
alter function extension_test_shared.lo_oid(extension_test_shared.lo) owner to postgres;
alter function extension_test_shared.lo_manage() owner to postgres;
set local role postgres;

create table extension_test_shared.students (id integer);
insert into extension_test_shared.students values (45);
alter extension lo add table extension_test_shared.students;
alter extension lo set schema extension_test_private;
do $$
begin
  begin
    truncate extension_test_private.students;
    raise exception 'Expected the incoming extension table to acquire a truncate guard';
  exception when insufficient_privilege then
    if sqlerrm <> 'Clu database guard requires approval for truncate on {extension_test_private,students}' then raise; end if;
  end;
  begin
    alter extension lo set schema extension_test_shared;
    raise exception 'Expected the extension move to require scope-exit approval';
  exception when insufficient_privilege then
    if sqlerrm <> 'Clu database guard requires approval for leave scope on {extension_test_private,students}' then raise; end if;
  end;
  if (select id from extension_test_private.students) is distinct from 45 then
    raise exception 'The refused move must retain the fixture and its data in the protected schema';
  end if;
end;
$$;
select migration_guard_private.authorize_change('leave scope',array['extension_test_private','students'],
  'Review this fixture extension member');
alter extension lo set schema extension_test_shared;
do $$
begin
  if (select id from extension_test_shared.students) is distinct from 45 then
    raise exception 'The approved move must transfer the fixture and its data';
  end if;
end;
$$;
rollback;
