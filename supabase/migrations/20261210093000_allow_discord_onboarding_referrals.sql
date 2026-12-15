create or replace function account_private.attach_my_oauth_referral(p_code text) returns void
language plpgsql security definer set search_path='' as $$
declare actor uuid:=safety_private.require_appeal_actor(); inviter uuid; existing uuid;
begin
  perform safety_private.check_account_access();
  perform 1 from auth.users u join public.profiles p on p.id=u.id where u.id=actor
    and u.raw_app_meta_data->>'provider' in ('google','discord','facebook') and p.onboarding_completed_at is null for update of u,p;
  if not found or account_private.is_sfu_verified(actor) then
    raise exception using errcode='42501',message='Enter a referral code during signup, before verifying with SFU.';
  end if;
  select owner_id into inviter from points_private.referral_codes where code=upper(btrim(p_code));
  if inviter is null or inviter=actor or not points_private.eligible_inviter(inviter) then
    raise exception using errcode='22023',message='Invalid invitation code';
  end if;
  select inviter_id into existing from points_private.pending_referrals where newcomer_id=actor;
  if found then
    if existing=inviter then return; end if;
    raise exception using errcode='22023',message='This account already has a referral.';
  end if;
  insert into points_private.pending_referrals values(actor,inviter);
end;
$$;
