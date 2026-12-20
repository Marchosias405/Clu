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

**Open enrollment last.** Supabase Auth records factors independently of the Data API. The app’s readiness check alone cannot prevent early enrollment through Auth.

1. In the target project's [Auth configuration](https://supabase.com/docs/reference/api/v1-update-auth-service-config), disable new TOTP enrollment and keep verification enabled. Read back `mfa_totp_enroll_enabled=false` and `mfa_totp_verify_enabled=true` before proceeding. The [local defaults](../supabase/config.toml) do not change a hosted project. Check for pending setups and existing factors. If any exist, ensure compatible sign-in and recovery are available throughout the rollout.
2. Review the [hosted database guard](backend-setup.md#installing-the-scope-guard-on-a-hosted-database), current hook, policies and exact pending versions. Rehearse the approved set on a disposable database. After approval, apply only missing versions in order, starting with the enforcement migration above, then [private activity routing](../supabase/migrations/20261220082349_mfa_activity.sql), [SFU reservation checks](../supabase/migrations/20261220082422_sfu_reservation_mfa.sql) and [delivery-time authorization](../supabase/migrations/20261220092554_authorize_activity_at_delivery.sql). Leave unrelated migrations out.
3. Check the hook and restrictive policies on the target. An eligible student must receive `true` from `is_mfa_enforcement_ready` through the authenticated Data API. A direct SQL call cannot prove the hook ran. Verify the three follow-up versions separately. Confirm `public.activity_signals` is in the `supabase_realtime` publication with row-level security enabled. In the rehearsal, confirm a first-factor session loses access to protected data, activity and SFU mail reservations after enrollment.
4. Verify the [password recovery site](password-recovery-rollout.md) and `email-verified` callback. Deploy the matching `sfu-verification` worker **after** the reservation migration. Check [SFU inbox delivery](preview-deployment.md#sfu-verification-before-promotion). The worker passes the validated token’s assurance level so the database can check it against current factors and the live session when it reserves mail.
5. Publish and test compatible Android and web clients, including the authenticator prompt, recovery and [live updates](task-10-messages.md#realtime-contract-and-lifecycle). Confirm both streams arrive through Postgres Changes before the 30-second foreground refresh. Older clients rely on that refresh once the migration stops sending broadcasts. Have testers update. Keep enrollment disabled if any preflight, service or client is still pending.
6. Only after those checks pass, enable TOTP enrollment in Auth and confirm both flags are on. For local testing, opt in on a disposable stack after the same checks. Run the tests below with a disposable student before inviting others. Never use the sole administrator for these checks.

If rollout fails, pause new enrollment while keeping verification and enforcement available. Restore the last compatible clients and investigate the hook, policies and Auth configuration. Do not remove the hook or factors to work around a login error. Follow the hosted guard for any corrective database change.

## Manual tests after rollout

- [ ] **MFA1 · Signup link.** Open a new confirmation once, then reopen it. The second visit explains that the email may already be confirmed. Try signing in. Use **Resend Verification Email** only if Clu asks for verification.
- [ ] **MFA2 · Setup.** Start setup, cancel, then sign out and back in. An unfinished setup should never require a code. Restart setup, save the key privately and finish with a valid code.
- [ ] **MFA3 · Linked sign-in.** Try Google, Discord and email on the same enrolled test account where linked. Before entering a valid code, try a wrong code, close and reopen the app, and try a profile link. No private screens should open. Sign out from the challenge, then retry with a correct code.
- [ ] **MFA4 · Recovery.** Use a fresh password reset email. Check the authenticator prompt appears before the new password form. Use a fresh code, complete recovery, sign in again and confirm two-step verification is still on.
- [ ] **MFA5 · Deletion.** On a disposable account, verify again with a linked provider or password. Confirm a missing or incorrect authenticator code cannot authorize deletion. Use **Keep my account** to cancel. Only confirm permanent deletion if you intend to remove the fixture.
- [ ] **MFA6 · Disable.** Enter a wrong code when turning protection off and confirm it stays on. Use the next valid code, then sign out and back in. An account without any other verified factors should no longer be prompted.

### Regression tests for the updated clients

- [ ] **Interrupted setup.** Interrupt the connection during a session refresh with setup in progress. Private screens stay locked until Retry succeeds. The same session can resume a still-pending setup with the key concealed and the code cleared. Another login must start fresh.
- [ ] **Activity on two devices.** Leave a chat open on a second device, enroll on the first and have another student send a message. The old first-factor subscription should receive no new activity. Complete the challenge on the second device and check that messages and bell updates resume.
- [ ] **Removal and deletion.** If the connection fails after removal, confirm the screen rechecks protection or offers Retry. Cancel must never restore a stale enabled status. Remove the last factor on a second device. With the first device still signed in, check that a fresh message and notification arrive before the 30-second refresh. On a disposable account, fresh provider verification should allow **Keep my account** without asking for the removed factor.
