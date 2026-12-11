begin;
set local lock_timeout = '5s';
set local statement_timeout = '90s';

create schema migration_guard_private;
revoke all on schema migration_guard_private from public, anon, authenticated, service_role;
create table migration_guard_private.approvals (
  transaction_id xid8 not null,
  operation text not null,
  target text[] not null,
  reason text not null,
  primary key (transaction_id, operation, target)
);
alter table migration_guard_private.approvals enable row level security;
revoke all on migration_guard_private.approvals from public, anon, authenticated, service_role;

-- The owner may delegate EXECUTE on this one function, plus schema USAGE,
-- to a human maintenance role. No application or service role receives either.
create function migration_guard_private.authorize_change(operation text, target text[], reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  parts integer := case operation when 'drop schema' then 1 when 'drop column' then 3
    when 'drop table' then 2 when 'truncate' then 2 when 'rewrite type' then 2 end;
begin
  if parts is null or cardinality(target) is distinct from parts or array_ndims(target) <> 1
     or array_lower(target,1) <> 1 or exists(select from unnest(target) p where p is null or p='')
     or nullif(btrim(reason),'') is null then
    raise exception 'Specify a supported operation, exact identifiers and a maintenance reason' using errcode='22023';
  end if;
  insert into migration_guard_private.approvals values(pg_current_xact_id(), operation, target, reason)
    on conflict do nothing;
end;
$$;
-- Even an approval issued without a surrounding BEGIN expires at its commit.
create function migration_guard_private.expire_approval()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from migration_guard_private.approvals a where a.transaction_id = new.transaction_id;
  return null;
end;
$$;
create constraint trigger expire_approval after insert on migration_guard_private.approvals
  deferrable initially deferred for each row execute function migration_guard_private.expire_approval();

create function migration_guard_private.require_approval(action text, object_names text[])
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select from migration_guard_private.approvals a
    where a.transaction_id = pg_current_xact_id_if_assigned() and a.operation = action and a.target = object_names) then
    raise exception 'Clu database guard requires approval for % on %', action, object_names
      using errcode = '42501';
  end if;
end;
$$;

create function migration_guard_private.protected_schema(schema_name text)
returns boolean language sql immutable strict set search_path = '' as $$
  select schema_name in ('public','auth','storage') or right(schema_name,8) = '_private';
$$;
create function migration_guard_private.protected_truncate(schema_name text, relation_name text)
returns boolean language sql immutable strict set search_path = '' as $$
  select case schema_name when 'auth' then relation_name in ('users','identities')
    when 'storage' then relation_name in ('buckets','objects')
    else migration_guard_private.protected_schema(schema_name) end;
$$;

create function migration_guard_private.guard_drops()
returns event_trigger language plpgsql security definer set search_path = '' as $$
declare
  obj record;
begin
  -- Include dependencies: an unprotected type or schema may own a dependency
  -- that drops a column of a protected table through CASCADE.
  for obj in select * from pg_event_trigger_dropped_objects() where not is_temporary loop
    if obj.object_type='schema' then
      perform migration_guard_private.require_approval('drop schema',obj.address_names);
    elsif migration_guard_private.protected_schema(obj.address_names[1]) then
      case obj.object_type
        when 'table', 'foreign table' then perform migration_guard_private.require_approval('drop table',obj.address_names);
        when 'table column', 'foreign table column' then perform migration_guard_private.require_approval('drop column',obj.address_names);
        when 'trigger' then
          if obj.address_names[3] = 'clu_guard_truncate'
             and to_regclass(format('%I.%I',obj.address_names[1], obj.address_names[2])) is not null then
            raise exception 'Cannot remove the Clu truncate guard from a protected table' using errcode='42501';
          end if;
        else null;
      end case;
    end if;
  end loop;
end;
$$;
create event trigger clu_guard_drops on sql_drop execute function migration_guard_private.guard_drops();

-- An owner-wide or schema-wide cascade could remove the event trigger itself
-- before sql_drop. Require a scoped schema approval before beginning any schema
-- drop, then let sql_drop validate the actual schema and each affected table.
create function migration_guard_private.guard_wide_drops()
returns event_trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_tag = 'DROP OWNED' then
    raise exception 'Clu database guard requires individually scoped drops instead of DROP OWNED' using errcode='42501';
  end if;
  if not exists(select from migration_guard_private.approvals a
    where a.transaction_id = pg_current_xact_id_if_assigned() and a.operation = 'drop schema') then
    raise exception 'Clu database guard requires an exact schema approval before DROP SCHEMA' using errcode='42501';
  end if;
end;
$$;
create event trigger clu_guard_wide_drops on ddl_command_start when tag in ('DROP SCHEMA','DROP OWNED')
  execute function migration_guard_private.guard_wide_drops();

create function migration_guard_private.guard_type_rewrite()
returns event_trigger language plpgsql security definer set search_path = '' as $$
declare
  target text[];
begin
  if (pg_event_trigger_table_rewrite_reason() & 4) <> 0 then
    select array[n.nspname::text,c.relname::text] into target
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.oid = pg_event_trigger_table_rewrite_oid() and migration_guard_private.protected_schema(n.nspname);
    if target is not null then perform migration_guard_private.require_approval('rewrite type',target); end if;
  end if;
end;
$$;
create event trigger clu_guard_type_rewrite on table_rewrite execute function migration_guard_private.guard_type_rewrite();

create function migration_guard_private.guard_truncate()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform migration_guard_private.require_approval('truncate',array[tg_table_schema::text,tg_table_name::text]);
  return null;
end;
$$;

create function migration_guard_private.install_truncate_guard(relation_id oid)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  relation_name text;
  schema_name text;
  installed pg_trigger;
begin
  select n.nspname,c.relname into schema_name,relation_name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.oid = relation_id and c.relkind in ('r','p') and c.relpersistence <> 't'
      and migration_guard_private.protected_truncate(n.nspname,c.relname);
  if not found then return; end if;

  select * into installed from pg_trigger where tgrelid = relation_id and tgname = 'clu_guard_truncate';
  if found then
    if installed.tgfoid <> 'migration_guard_private.guard_truncate()'::regprocedure
       or installed.tgtype <> 34 or installed.tgenabled not in ('O','A') then
      raise exception 'Clu truncate guard is missing or disabled on %.%', schema_name, relation_name using errcode='42501';
    end if;
  else
    execute format('create trigger clu_guard_truncate before truncate on %I.%I for each statement execute function migration_guard_private.guard_truncate()', schema_name, relation_name);
  end if;
end;
$$;
create function migration_guard_private.guard_new_tables()
returns event_trigger language plpgsql security definer set search_path = '' as $$
declare
  cmd record;
begin
  for cmd in select distinct objid from pg_event_trigger_ddl_commands()
    where classid = 'pg_class'::regclass loop
    perform migration_guard_private.install_truncate_guard(cmd.objid);
  end loop;
end;
$$;
-- Attach immediately to future durable tables, CTAS, partitions and tables
-- moved into the application schemas. CREATE TRIGGER itself is outside this list.
create event trigger clu_guard_new_tables on ddl_command_end
  when tag in ('CREATE TABLE','CREATE TABLE AS','SELECT INTO','ALTER TABLE')
  execute function migration_guard_private.guard_new_tables();
do $$
declare
  r record;
begin
  for r in select c.oid from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where c.relkind in ('r','p') and c.relpersistence <> 't'
      and migration_guard_private.protected_truncate(n.nspname,c.relname) order by c.oid loop
    perform migration_guard_private.install_truncate_guard(r.oid);
  end loop;
end;
$$;
revoke all on all functions in schema migration_guard_private from public, anon, authenticated, service_role;

-- Prove event and table triggers actually fire for this installer on this
-- server (some managed roles are exempt). Roll back only our new empty table.
do $$
begin
  begin
    create table migration_guard_private.installation_probe (id integer);
    begin
      drop table migration_guard_private.installation_probe;
      raise exception 'Clu table drop guard did not fire';
    exception when insufficient_privilege then
      if sqlerrm not like 'Clu database guard requires approval for drop table on %' then raise; end if;
    end;
    begin
      truncate migration_guard_private.installation_probe;
      raise exception 'Clu truncate guard did not fire';
    exception when insufficient_privilege then
      if sqlerrm not like 'Clu database guard requires approval for truncate on %' then raise; end if;
    end;
    raise exception using errcode='ZX001', message='Discard successful guard probe';
  exception when sqlstate 'ZX001' then null;
  end;
end;
$$;
commit;
