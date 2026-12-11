begin;
set local lock_timeout = '5s';
set local statement_timeout = '90s';

-- ddl_command_end reports the new address. Remember the last protected address
-- so a move can be approved by the original name and the same relation OID.
create table migration_guard_private.protected_relations (
  relation_id oid primary key,
  object_names text[] not null,
  truncate_protected boolean not null
);
alter table migration_guard_private.protected_relations enable row level security;
revoke all on migration_guard_private.protected_relations from public, anon, authenticated, service_role;

-- Serialize a namespace alteration with DDL that can change its membership.
-- Table operations share this single row, so independent DDL can still run
-- concurrently. A fresh row version makes older fixed snapshots fail closed.
create table migration_guard_private.schema_ddl_fence (
  singleton boolean primary key check (singleton),
  last_schema_change xid8 not null
);
alter table migration_guard_private.schema_ddl_fence enable row level security;
revoke all on migration_guard_private.schema_ddl_fence from public, anon, authenticated, service_role;
insert into migration_guard_private.schema_ddl_fence values (true,pg_current_xact_id());

create function migration_guard_private.lock_schema_ddl()
returns event_trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_tag = 'ALTER SCHEMA' then
    -- Enrollment must see tables committed while waiting for the fence.
    if current_setting('transaction_isolation') in ('repeatable read','serializable') then
      raise exception 'Clu database guard requires READ COMMITTED for ALTER SCHEMA'
        using errcode='25001', hint='Retry the schema change in a new READ COMMITTED transaction.';
    end if;
    update migration_guard_private.schema_ddl_fence set last_schema_change=pg_current_xact_id() where singleton;
  else
    perform 1 from migration_guard_private.schema_ddl_fence where singleton for share;
  end if;
  if not found then
    raise exception 'Clu database guard cannot see the schema DDL fence' using errcode='40001';
  end if;
end;
$$;
revoke all on function migration_guard_private.lock_schema_ddl() from public, anon, authenticated, service_role;
create event trigger clu_lock_schema_ddl on ddl_command_start
  when tag in ('ALTER SCHEMA','CREATE SCHEMA','CREATE TABLE','CREATE TABLE AS','SELECT INTO','ALTER TABLE',
               'CREATE FOREIGN TABLE','ALTER FOREIGN TABLE','IMPORT FOREIGN SCHEMA','CREATE EXTENSION','ALTER EXTENSION')
  execute function migration_guard_private.lock_schema_ddl();

create function migration_guard_private.check_relation_scope(target_id oid)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  names text[];
  protects_truncate boolean;
  previous migration_guard_private.protected_relations;
begin
  select array[n.nspname::text,c.relname::text],
         c.relkind <> 'f' and migration_guard_private.protected_truncate(n.nspname,c.relname)
    into names, protects_truncate
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where c.oid=target_id and c.relkind in ('r','p','f') and c.relpersistence <> 't';
  if not found then return; end if;

  select * into previous from migration_guard_private.protected_relations where relation_id=target_id;
  if found and (not migration_guard_private.protected_schema(names[1])
                or (previous.truncate_protected and not protects_truncate)) then
    perform migration_guard_private.require_approval('leave scope', previous.object_names, target_id, 0);
  end if;
  if migration_guard_private.protected_schema(names[1]) then
    insert into migration_guard_private.protected_relations as r values (target_id,names,protects_truncate)
    on conflict (relation_id) do update set object_names=excluded.object_names, truncate_protected=excluded.truncate_protected
    where (r.object_names,r.truncate_protected) is distinct from (excluded.object_names,excluded.truncate_protected);
    if protects_truncate and (previous.relation_id is null or not previous.truncate_protected) then
      perform migration_guard_private.install_truncate_guard(target_id);
    end if;
  elsif previous.relation_id is not null then
    delete from migration_guard_private.protected_relations where relation_id=target_id;
  end if;
end;
$$;

create function migration_guard_private.guard_scope_changes()
returns event_trigger language plpgsql security definer set search_path = '' as $$
declare
  relation_id oid;
begin
  -- Installing a truncate trigger below can fire DDL again. CREATE TRIGGER
  -- cannot change which schema a relation belongs to.
  if tg_tag = 'CREATE TRIGGER' then return; end if;

  -- Compound commands, including extension relocations and foreign schema
  -- imports, can change tables without reporting their individual OIDs.
  -- Compare the catalog with the last reviewed addresses. Only changed or
  -- newly covered relations need per-table checks; ordinary DDL writes nothing.
  for relation_id in
    with namespaces as materialized (
      select oid, nspname, migration_guard_private.protected_schema(nspname) as protected
      from pg_namespace
    )
    select c.oid from pg_class c join namespaces n on n.oid=c.relnamespace
    left join migration_guard_private.protected_relations r on r.relation_id=c.oid
    where c.relkind in ('r','p','f') and c.relpersistence <> 't'
      and ((r.relation_id is null and n.protected)
        or (r.relation_id is not null and (not n.protected
            or r.object_names is distinct from array[n.nspname::text,c.relname::text])))
    order by c.oid
  loop
    perform migration_guard_private.check_relation_scope(relation_id);
  end loop;
end;
$$;

create function migration_guard_private.forget_dropped_relations()
returns event_trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from migration_guard_private.protected_relations r using pg_event_trigger_dropped_objects() d
    where d.classid='pg_class'::regclass and d.objsubid=0 and r.relation_id=d.objid;
end;
$$;
revoke all on function migration_guard_private.check_relation_scope(oid),
  migration_guard_private.guard_scope_changes(), migration_guard_private.forget_dropped_relations()
  from public, anon, authenticated, service_role;
create event trigger clu_guard_scope_changes on ddl_command_end
  execute function migration_guard_private.guard_scope_changes();
create event trigger clu_forget_dropped_relations on sql_drop
  execute function migration_guard_private.forget_dropped_relations();

select migration_guard_private.check_relation_scope(c.oid)
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where c.relkind in ('r','p','f') and c.relpersistence <> 't'
  and migration_guard_private.protected_schema(n.nspname)
order by c.oid;
commit;
