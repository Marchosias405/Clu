# Two-step verification for Clu

A confirmed signup email lets a student sign in. An SFU email verifies student status. Neither asks for a fresh code when a linked Google or Discord account signs in.

Clu supports optional [authenticator codes](https://supabase.com/docs/guides/auth/auth-mfa/totp). A verified authenticator protects the whole Clu account across Google, Discord and email. Protection starts after the first successful six-digit code. It cannot establish who owned an account before enrollment or secure a device that already has an active two-step session.

## Student setup

1. Open **Profile → Two-step verification → Set up authenticator**. The SFU verification success screen also links here.
2. Use an authenticator independent of your sign-in account. On the phone, choose **Show setup key**, add a time-based account named Clu to the authenticator and enter the key. On the web, you can scan the QR instead.
3. Save a private backup of the key somewhere accessible even if you lose your phone or your Google account. Anyone with the key can generate codes. Never put the key, QR or codes in support tickets or screenshots.
4. Enter the current code in Clu and choose **Verify and turn on**. Check for **Two-step verification is on**.
5. Sign in on another device and try a fresh code before retiring the original device. To switch phones, restore the key on the new phone. To disable the feature in Clu, use **Turn off two-step verification** and enter a fresh code.

If the device is lost, restore the saved key in an authenticator app. A password reset or access to a linked mailbox alone cannot remove an enrolled factor. Clu has no self-service bypass or separate recovery codes. Support should never request a key or code or disable protection solely because someone controls an email address.

## Server and client rollout

The [migration](../supabase/migrations/20261220074021_require_enrolled_mfa.sql) creates two private functions, a readiness RPC and restrictive policies for Clu tables, Storage and Realtime. It configures a PostgREST pre-request hook for the authenticator role. It refuses to replace an existing hook. The migration does not update student rows, set passwords, enroll devices or delete data.

For users with any verified factor, the server checks both the JWT assurance level and the matching live session and factor. This covers security-definer RPCs as well as row reads and writes. A pending factor alone does not block sign-in. Future authenticated tables outside the Data API need the same restrictive policies. Privileged workers acting on behalf of a student must check the caller before using service credentials.

1. Review the [hosted database guard](backend-setup.md#installing-the-scope-guard-on-a-hosted-database) and the exact pending migration set. Check for existing verified factors, a competing hook and policies with the same name. Test with a disposable database. Keep separate pending changes out of a targeted rollout.
2. Confirm authenticator verification and enrollment are available in Supabase Auth. Local settings live in [config.toml](../supabase/config.toml). SMS is unused. Keep verification enabled for enrolled accounts.
3. Publish the MFA-capable [password recovery site](password-recovery-rollout.md) and the updated `sfu-verification` and `email-verified` Edge Functions. The signup callback can be released independently. It never exchanges a code or infers account status from an expired link.
4. Release the MFA-aware app and web pilot. Before server enforcement is active, new setup must fail closed. An older client cannot prompt for a code and may fail to load a protected account. Have testers update before enrollment.
5. After approval for the correct project, apply the reviewed migration. Confirm that an authenticated, eligible account gets `true` from `is_mfa_enforcement_ready` through the Data API. The RPC also checks that the hook ran during that request. A direct SQL call alone does not prove this.
6. Test with a disposable student account. Check that only a successful challenge unlocks account data and that providers linked to one account share protection. Never use the sole administrator as the first test account.

If rollout fails, pause new enrollment while keeping verification and enforcement available. Restore the last compatible clients and investigate the hook, policies and Auth configuration. Do not remove the hook or factors to work around a login error. Follow the hosted guard for any corrective database change.

## Manual tests after rollout

- [ ] **MFA1 · Signup link.** Open a new confirmation once, then reopen it. The second visit explains that the email may already be confirmed. Try signing in. Use **Resend Verification Email** only if Clu asks for verification.
- [ ] **MFA2 · Setup.** Start setup, cancel, then sign out and back in. An unfinished setup should never require a code. Restart setup, save the key privately and finish with a valid code.
- [ ] **MFA3 · Linked sign-in.** Try Google, Discord and email on the same enrolled test account where linked. Before entering a valid code, try a wrong code, close and reopen the app, and try a profile link. No private screens should open. Sign out from the challenge, then retry with a correct code.
- [ ] **MFA4 · Recovery.** Use a fresh password reset email. Check the authenticator prompt appears before the new password form. Use a fresh code, complete recovery, sign in again and confirm two-step verification is still on.
- [ ] **MFA5 · Deletion.** On a disposable account, verify again with a linked provider or password. Confirm a missing or incorrect authenticator code cannot authorize deletion. Use **Keep my account** to cancel. Only confirm permanent deletion if you intend to remove the fixture.
- [ ] **MFA6 · Disable.** Enter a wrong code when turning protection off and confirm it stays on. Use the next valid code, then sign out and back in. An account without any other verified factors should no longer be prompted.
