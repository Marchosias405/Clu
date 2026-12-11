begin;
set local lock_timeout = '5s';
set local statement_timeout = '90s';

-- A name may be reused while an owner's transaction is open. Keep the
-- original name for review and the catalog address for enforcement. Older
-- approvals without an address fail closed until their transaction expires.
alter table migration_guard_private.approvals
  add column object_oid oid,
  add column object_subid integer;

create or replace function migration_guard_private.authorize_change(operation text, target text[], reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  parts integer := case operation when 'drop schema' then 1 when 'drop column' then 3
    when 'drop table' then 2 when 'truncate' then 2 when 'rewrite type' then 2 when 'leave scope' then 2 end;
  target_oid oid;
  target_subid integer := 0;
begin
  if parts is null or cardinality(target) is distinct from parts or array_ndims(target) <> 1
     or array_lower(target,1) <> 1 or exists(select from unnest(target) p where p is null or p='')
     or nullif(btrim(reason),'') is null then
    raise exception 'Specify a supported operation, exact identifiers and a maintenance reason' using errcode='22023';
  end if;

  if operation = 'drop schema' then
    select n.oid into target_oid from pg_namespace n where n.nspname::text = target[1];
  else
    select c.oid, coalesce(a.attnum, 0) into target_oid, target_subid
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      left join pg_attribute a on operation = 'drop column' and a.attrelid = c.oid
        and a.attname::text = target[3] and a.attnum > 0 and not a.attisdropped
      where n.nspname::text = target[1] and c.relname::text = target[2] and c.relkind in ('r','p','f')
        and (operation <> 'drop column' or a.attnum is not null);
  end if;
  if target_oid is null then
    raise exception 'Clu database guard cannot authorize missing target % for %', target, operation using errcode='22023';
  end if;

  insert into migration_guard_private.approvals (transaction_id, operation, target, reason, object_oid, object_subid)
    values (pg_current_xact_id(), operation, target, reason, target_oid, target_subid)
    on conflict on constraint approvals_pkey do update set reason = excluded.reason,
      object_oid = excluded.object_oid, object_subid = excluded.object_subid;
end;
$$;

create function migration_guard_private.require_approval(action text, object_names text[], object_id oid, sub_id integer)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select from migration_guard_private.approvals a
    where a.transaction_id = pg_current_xact_id_if_assigned() and a.operation = action and a.target = object_names
      and a.object_oid = object_id and a.object_subid = sub_id) then
    raise exception 'Clu database guard requires approval for % on %', action, object_names using errcode = '42501';
  end if;
end;
$$;
revoke all on function migration_guard_private.require_approval(text,text[],oid,integer)
  from public, anon, authenticated, service_role;

create or replace function migration_guard_private.guard_drops()
returns event_trigger language plpgsql security definer set search_path = '' as $$
declare
  obj record;
begin
  -- sql_drop runs after catalog removal. Use PostgreSQL's event address,
  -- including the attribute number for a dropped column.
  for obj in select * from pg_event_trigger_dropped_objects() where not is_temporary loop
    if obj.object_type = 'schema' then
      perform migration_guard_private.require_approval('drop schema',obj.address_names,obj.objid,obj.objsubid);
    elsif migration_guard_private.protected_schema(obj.address_names[1]) then
      case obj.object_type
        when 'table', 'foreign table' then
          perform migration_guard_private.require_approval('drop table',obj.address_names,obj.objid,obj.objsubid);
        when 'table column', 'foreign table column' then
          perform migration_guard_private.require_approval('drop column',obj.address_names,obj.objid,obj.objsubid);
        when 'trigger' then
          if obj.address_names[3] = 'clu_guard_truncate'
             and to_regclass(format('%I.%I',obj.address_names[1],obj.address_names[2])) is not null then
            raise exception 'Cannot remove the Clu truncate guard from a protected table' using errcode='42501';
          end if;
        else null;
      end case;
    end if;
  end loop;
end;
$$;

create or replace function migration_guard_private.guard_type_rewrite()
returns event_trigger language plpgsql security definer set search_path = '' as $$
declare
  target text[];
  relation_oid oid := pg_event_trigger_table_rewrite_oid();
begin
  if (pg_event_trigger_table_rewrite_reason() & 4) <> 0 then
    select array[n.nspname::text,c.relname::text] into target
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.oid = relation_oid and migration_guard_private.protected_schema(n.nspname);
    if target is not null then perform migration_guard_private.require_approval('rewrite type',target,relation_oid,0); end if;
  end if;
end;
$$;

create or replace function migration_guard_private.guard_truncate()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform migration_guard_private.require_approval('truncate',array[tg_table_schema::text,tg_table_name::text],tg_relid,0);
  return null;
end;
$$;

-- All guarded events now supply the identity observed by PostgreSQL.
drop function migration_guard_private.require_approval(text,text[]);
commit;
