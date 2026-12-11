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
