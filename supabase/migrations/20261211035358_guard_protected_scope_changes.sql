begin;
set local lock_timeout = '5s';
set local statement_timeout = '90s';

-- The owner pauses schema changes before installation. Catch an unfinished or
-- queued table DDL transaction before taking the initial catalog inventory.
do $$
begin
  if exists (
    select from pg_locks where database=(select oid from pg_database where datname=current_database())
      and locktype='relation' and mode='AccessExclusiveLock' and pid is distinct from pg_backend_pid()
  ) or exists (select from pg_prepared_xacts where database=current_database()) then
    raise exception 'Clu guard installation requires a drained DDL maintenance window' using errcode='55000';
  end if;
end;
$$;

-- ddl_command_end reports the new address. Remember the last protected address
-- so a move can be approved by the original name and the same relation OID.
create table migration_guard_private.protected_relations (
  relation_id oid primary key,
  object_names text[] not null,
  truncate_guard_attached boolean not null
);
alter table migration_guard_private.protected_relations enable row level security;
revoke all on migration_guard_private.protected_relations from public, anon, authenticated, service_role;

-- The scope scan runs at every ddl_command_end, and a cascade can drop a
-- registered table indirectly. Share the fence from ddl_command_start so all
-- registry changes finish before a schema rename scans its members, or start
-- after it commits. Independent DDL can still run concurrently. Updating the
-- row on a schema change makes older fixed snapshots fail closed.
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
  -- Schema and extension relocations can move tables without reporting each
  -- member OID; the scope scan needs a current view of their membership.
  if tg_tag in ('ALTER SCHEMA','ALTER EXTENSION')
      and current_setting('transaction_isolation') in ('repeatable read','serializable') then
    raise exception 'Clu database guard requires READ COMMITTED for %', tg_tag
      using errcode='25001', hint='Retry the change in a new READ COMMITTED transaction.';
  end if;
  if tg_tag = 'ALTER SCHEMA' then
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
  execute function migration_guard_private.lock_schema_ddl();

create function migration_guard_private.verify_truncate_guards(target_id oid default null)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  invalid_id oid;
begin
  select r.relation_id into invalid_id from migration_guard_private.protected_relations r
  where r.truncate_guard_attached and (target_id is null or r.relation_id=target_id)
    and not exists (
      select from pg_trigger t where t.tgrelid=r.relation_id and t.tgname='clu_guard_truncate'
      and t.tgfoid='migration_guard_private.guard_truncate()'::regprocedure
      and t.tgtype=34 and t.tgenabled in ('O','A') and t.tgqual is null and t.tgnargs=0
    )
  limit 1;
  if found then
    raise exception 'Clu database guard requires an enabled, unconditional BEFORE TRUNCATE trigger on %', invalid_id::regclass
      using errcode='42501';
  end if;
end;
$$;

-- PostgreSQL resolves DDL targets using its current catalog. For a fixed SQL
-- snapshot, use the unique relation key to detect enrollment committed since
-- that snapshot. ON CONFLICT locks and checks the competing row even when its
-- update predicate is false. A never-enrolled table has no lasting registry row.
create function migration_guard_private.check_registration_snapshot(target_id oid)
returns void language plpgsql strict security invoker set search_path = '' as $$
begin
  insert into migration_guard_private.protected_relations (relation_id,object_names,truncate_guard_attached)
    values (target_id,'{}',false)
    on conflict (relation_id) do update set relation_id=excluded.relation_id where false;
  if found then
    delete from migration_guard_private.protected_relations where relation_id=target_id;
  end if;
end;
$$;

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
  if found and migration_guard_private.protected_schema(previous.object_names[1])
      and (not migration_guard_private.protected_schema(names[1])
        or (previous.truncate_guard_attached and not protects_truncate
          and migration_guard_private.protected_truncate(previous.object_names[1],previous.object_names[2]))) then
    perform migration_guard_private.require_approval('leave scope', previous.object_names, target_id, 0);
  end if;
  -- The physical truncate trigger travels with its table. Retain its OID
  -- registration after a scope release until the table itself is dropped.
  if migration_guard_private.protected_schema(names[1]) or previous.truncate_guard_attached then
    insert into migration_guard_private.protected_relations as r
      values (target_id,names,protects_truncate or coalesce(previous.truncate_guard_attached,false))
    on conflict (relation_id) do update set object_names=excluded.object_names, truncate_guard_attached=excluded.truncate_guard_attached
    where (r.object_names,r.truncate_guard_attached) is distinct from (excluded.object_names,excluded.truncate_guard_attached);
    if protects_truncate and not coalesce(previous.truncate_guard_attached,false) then
      perform migration_guard_private.install_truncate_guard(target_id);
      perform migration_guard_private.verify_truncate_guards(target_id);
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

  -- PostgreSQL reports the directly altered relation even when a fixed
  -- snapshot cannot see its latest registration. Foreign tables have no
  -- truncate trigger, but their scope changes need the same conflict check.
  if tg_tag in ('ALTER TABLE','ALTER FOREIGN TABLE')
      and current_setting('transaction_isolation') in ('repeatable read','serializable') then
    perform migration_guard_private.check_registration_snapshot(changed.objid) from (
      select distinct cmd.objid from pg_event_trigger_ddl_commands() cmd where cmd.classid='pg_class'::regclass
    ) changed order by changed.objid;
  end if;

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
        or (r.relation_id is not null and r.object_names is distinct from array[n.nspname::text,c.relname::text]))
    order by c.oid
  loop
    perform migration_guard_private.check_relation_scope(relation_id);
  end loop;
end;
$$;

create function migration_guard_private.forget_dropped_relations()
returns event_trigger language plpgsql security definer set search_path = '' as $$
begin
  -- sql_drop gives us the original relation OIDs even after their catalog rows
  -- disappear. Detect a newer registration before trying to delete it using
  -- the transaction's snapshot. A standalone trigger drop still has a live table.
  if current_setting('transaction_isolation') in ('repeatable read','serializable') then
    perform migration_guard_private.check_registration_snapshot(affected.table_id) from (
      select d.objid as table_id from pg_event_trigger_dropped_objects() d
      where d.classid='pg_class'::regclass and d.objsubid=0 and not d.is_temporary
        and d.object_type in ('table','foreign table')
      union
      select to_regclass(format('%I.%I',d.address_names[1],d.address_names[2]))::oid
      from pg_event_trigger_dropped_objects() d
      where d.classid='pg_trigger'::regclass and d.address_names[3]='clu_guard_truncate'
    ) affected where affected.table_id is not null order by affected.table_id;
  end if;
  delete from migration_guard_private.protected_relations r using pg_event_trigger_dropped_objects() d
    where d.classid='pg_class'::regclass and d.objsubid=0 and r.relation_id=d.objid;
  if exists (select from pg_event_trigger_dropped_objects() where classid='pg_trigger'::regclass) then
    perform migration_guard_private.verify_truncate_guards();
  end if;
end;
$$;

create function migration_guard_private.guard_trigger_changes()
returns event_trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_tag in ('CREATE TRIGGER','ALTER TRIGGER')
      and current_setting('transaction_isolation') in ('repeatable read','serializable') then
    perform migration_guard_private.check_registration_snapshot(changed.tgrelid) from (
      select distinct t.tgrelid from pg_event_trigger_ddl_commands() cmd join pg_trigger t
        on cmd.classid='pg_trigger'::regclass and cmd.objid=t.oid
      where t.tgname='clu_guard_truncate' or t.tgfoid='migration_guard_private.guard_truncate()'::regprocedure
    ) changed order by changed.tgrelid;
  end if;
  perform migration_guard_private.verify_truncate_guards();
end;
$$;
revoke all on function migration_guard_private.check_relation_scope(oid),
  migration_guard_private.guard_scope_changes(), migration_guard_private.forget_dropped_relations(),
  migration_guard_private.verify_truncate_guards(oid), migration_guard_private.check_registration_snapshot(oid),
  migration_guard_private.guard_trigger_changes()
  from public, anon, authenticated, service_role;
create event trigger clu_guard_scope_changes on ddl_command_end
  execute function migration_guard_private.guard_scope_changes();
create event trigger clu_forget_dropped_relations on sql_drop
  execute function migration_guard_private.forget_dropped_relations();
create event trigger clu_validate_truncate_triggers on ddl_command_end when tag in ('CREATE TRIGGER','ALTER TRIGGER','ALTER TABLE')
  execute function migration_guard_private.guard_trigger_changes();

select migration_guard_private.check_relation_scope(c.oid)
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where c.relkind in ('r','p','f') and c.relpersistence <> 't'
  and migration_guard_private.protected_schema(n.nspname)
order by c.oid;
-- Pick up guards which already travelled with their tables before installation.
insert into migration_guard_private.protected_relations as r
select c.oid,array[n.nspname::text,c.relname::text],true from pg_trigger t
join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
where t.tgname='clu_guard_truncate' and t.tgfoid='migration_guard_private.guard_truncate()'::regprocedure
  and c.relkind in ('r','p') and c.relpersistence <> 't'
on conflict (relation_id) do update set truncate_guard_attached=true where not r.truncate_guard_attached;
-- Recheck from a fresh connection before reopening hosted DDL. Foreign tables
-- have scope registrations; Clu installs truncate guards on local tables.
create function migration_guard_private.verify_scope_enrollment()
returns void language plpgsql security invoker set search_path = '' as $$
declare
  missing oid;
begin
  select c.oid into missing from pg_class c join pg_namespace n on n.oid=c.relnamespace
    left join pg_trigger t on t.tgrelid=c.oid and t.tgname='clu_guard_truncate'
      and t.tgfoid='migration_guard_private.guard_truncate()'::regprocedure
    left join migration_guard_private.protected_relations r on r.relation_id=c.oid
  where c.relkind in ('r','p','f') and c.relpersistence <> 't'
    and (migration_guard_private.protected_schema(n.nspname) or t.oid is not null)
    and (r.object_names is distinct from array[n.nspname::text,c.relname::text]
      or ((t.oid is not null or (c.relkind <> 'f' and migration_guard_private.protected_truncate(n.nspname,c.relname)))
        and not r.truncate_guard_attached))
  order by c.oid limit 1;
  if found then
    raise exception 'Incomplete Clu guard enrollment for %', missing::regclass using errcode='55000';
  end if;
  perform migration_guard_private.verify_truncate_guards();
end;
$$;
revoke all on function migration_guard_private.verify_scope_enrollment() from public, anon, authenticated, service_role;
select migration_guard_private.verify_scope_enrollment();
commit;
