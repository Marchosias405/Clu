-- Use the same suspension check as other authenticated Clu RPCs before
-- checking the live session and the remaining SFU recovery window.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function public.my_sfu_recovery_remaining() returns integer
language sql stable security invoker set search_path = '' as $$
  select safety_private.check_account_access();
  select mfa_private.my_sfu_recovery_remaining();
$$;

notify pgrst, 'reload schema';
commit;
