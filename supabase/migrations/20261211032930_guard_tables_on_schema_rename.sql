begin;
set local lock_timeout = '5s';
set local statement_timeout = '90s';

create function migration_guard_private.install_schema_truncate_guards(schema_id oid)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  relation_id oid;
begin
  for relation_id in
    select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.oid = schema_id and c.relkind in ('r','p') and c.relpersistence <> 't'
      and migration_guard_private.protected_truncate(n.nspname,c.relname)
    order by c.oid
  loop
    perform migration_guard_private.install_truncate_guard(relation_id);
  end loop;
end;
$$;

-- A schema rename reports the namespace OID, without a table event for each member.
create function migration_guard_private.guard_schema_tables()
returns event_trigger language plpgsql security definer set search_path = '' as $$
begin
  perform migration_guard_private.install_schema_truncate_guards(cmd.objid)
  from pg_event_trigger_ddl_commands() cmd
  where cmd.classid = 'pg_catalog.pg_namespace'::regclass;
end;
$$;
revoke all on function migration_guard_private.install_schema_truncate_guards(oid),
  migration_guard_private.guard_schema_tables() from public, anon, authenticated, service_role;

create event trigger clu_guard_schema_tables on ddl_command_end when tag in ('ALTER SCHEMA')
  execute function migration_guard_private.guard_schema_tables();

-- Reconcile tables in schemas that entered scope before this migration.
do $$
begin
  perform migration_guard_private.install_schema_truncate_guards(n.oid)
  from pg_namespace n where migration_guard_private.protected_schema(n.nspname)
  order by n.oid;
end;
$$;
commit;
