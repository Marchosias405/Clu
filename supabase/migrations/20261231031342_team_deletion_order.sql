-- Deletion locks the retention gate, then public tables alphabetically.
-- Join that order before taking any team locks, including on direct calls
-- to the private definer. Keep the installed action checks and grants.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $install$
declare
  body text := pg_get_functiondef(
    'request_private.change_team(uuid,text,integer,integer,integer,uuid,uuid)'::regprocedure);
  marker constant text := '  perform safety_private.check_account_access();';
  gate constant text := $guard$  if pg_catalog.to_regclass('account_private.retention_write_gate') is not null then
    -- Shared between teams, conflicting with deletion's version update.
    perform 1 from account_private.retention_write_gate where singleton for share;
    if not found then
      raise exception 'Missing deletion gate' using errcode = 'P0003';
    end if;
  else
    -- The pilot defers retention. Reserve the earliest table written by
    -- team actions (including notification triggers) in deletion order.
    -- Other team writers can still take ROW EXCLUSIVE concurrently.
    lock table public.notifications in row exclusive mode;
  end if;
$guard$;
begin
  if position('SECURITY DEFINER' in body) = 0
    or cardinality(string_to_array(body, marker)) <> 2
    or position(marker in body) > position('select * into r from public.requests' in body)
    or position('retention_write_gate' in body) <> 0 then
    raise exception 'Review unexpected request_private.change_team definition';
  end if;
  execute replace(body, marker, gate || marker);
end;
$install$;
commit;
