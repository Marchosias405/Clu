# Two-step verification for Clu

A confirmed signup email lets a student sign in. An SFU email verifies student status. Neither asks for a fresh code when a linked Google or Discord account signs in.

Clu supports optional [authenticator codes](https://supabase.com/docs/guides/auth/auth-mfa/totp). A verified authenticator protects the whole Clu account across Google, Discord and email. Protection starts after the first successful six-digit code. It cannot establish who owned an account before enrollment or secure a device that already has an active two-step session.

## Student setup

1. Open **Profile → Two-step verification → Set up authenticator**. The SFU verification success screen also links here.
2. Use an authenticator independent of your sign-in account. On the phone, choose **Show setup key**, add a time-based account with the displayed Clu label and enter the key. On the web, you can scan the QR instead.
3. Save a private backup of the key somewhere accessible even if you lose your phone or your Google account. Anyone with the key can generate codes. Never put the key, QR or codes in support tickets or screenshots.
4. Enter the current code in Clu and choose **Verify and turn on**. Check for **Two-step verification is on**.
5. Reopen **Profile → Two-step verification**. Check that the screen says the authenticator is already set up. **SFU email backup code** explains when you can request temporary access at sign-in.
6. Sign in on another device and try a fresh code before retiring the original device. To switch phones, restore the key on the new phone. To remove an authenticator, choose **Remove authenticator** (or the entry’s name if you have several) and enter a fresh code from that authenticator. Removing the last one turns off two-step verification.

If the device is lost, restore the saved key in an authenticator app if possible. A password reset or access to a linked mailbox alone cannot remove an enrolled factor. Support should never request a key or code or disable protection solely because someone controls an email address.

## Sign in when you only have one device

If you’re signed out everywhere, use the separate SFU mailbox you already verified in Clu. This works on Android and in the [web app](https://clu--pilot.expo.app/). Staff, students without a verified SFU address and accounts with an SFU sign-in identity need a backup authenticator or an independent support review.

1. Sign in with your usual password, Google or Discord. Within 30 minutes, choose **Use my verified SFU email** on the two-step screen. On older builds, open **Can’t use your authenticator?** first.
2. Enter the exact SFU address you verified, without a plus tag. Choose **Send SFU code**. Clu gives the same message for a matching or mistyped address. Check your SFU inbox and Spam for **Your one-time Clu sign-in code**.
3. Return to the same sign-in, enter the newest 12-character code within 10 minutes and choose **Verify SFU code and sign in**. The code works once. Never send it to support.
4. You can use Clu in that session for up to eight hours. Signing out ends that access. Your authenticator stays on. To change a password, manage factors or delete your account, use your authenticator. If it’s lost, restore your saved key or contact support@joinclu.app for an independent ownership review.

The [password reset page](https://clu--account.expo.app/udbijakeasbvoycjyghe/reset-password.html) links back to sign-in at the authenticator step. An SFU sign-in code cannot reset a password. Keep the two mailboxes independent. Forwarding your SFU mail to your sign-in mailbox can let someone with access to that mailbox receive both steps.

## Recover with a second device

Keep any signed-in device open. The sign-in prompt shows a masked Clu account email. Check that it matches the account on the other device. The SFU student address and the Google account used to sync an authenticator can differ from this login.

1. At the locked prompt choose **Other recovery options → Email a recovery code**. Check the confirmed login mailbox for **Your Clu account recovery code**. Use the newest 12-character code within 10 minutes. Keep it private.
2. On a device that already completed both sign-in steps, open **Profile → Two-step verification → Add a backup authenticator**. You can also request the email here. Enter the code on this device, then tap **Verify and add authenticator**. A cached profile or a session still awaiting the second step cannot do this.
3. Scan the new QR with an authenticator or add the new time-based key manually. Keep the old entry. Back up the new key securely and confirm the six-digit code from the new entry. Make sure protection stays on.
4. On the locked device, choose **Back to sign-in** to refresh the list. Sign in again if prompted, select the new Clu label and enter its current six-digit code.

If neither device access nor the SFU option is available, choose **Other recovery options → Email a recovery code** for your Clu sign-in mailbox. Choose **Get help from support**, enter the code in that same login and choose **Get support reference**. Contact support@joinclu.app with the reference within 24 hours. No ticket is emailed automatically. The reference records mailbox control for an independent ownership review. It cannot grant access, set a password, or remove protection.

### Recovery operations

Deploy [the backup and support migration](../supabase/migrations/20261223074500_mfa_recovery.sql), then [the SFU recovery migration](../supabase/migrations/20261223081000_sfu_recovery.sql) and [the recovery worker](../supabase/functions/mfa-recovery/worker.mjs) before distributing the client. The worker uses the existing Resend configuration. It validates the bearer with Auth. Backup and support mail goes to the confirmed login address. SFU codes go only to an address matching the student's verified mailbox fingerprint. Supabase email sign-in alone remains [first-factor authentication](https://supabase.com/docs/guides/auth/auth-mfa).

The SFU fallback authorizes a single Clu session without changing Supabase's assurance level. A refreshed token issued after redemption is required. Server checks enforce a fixed eight-hour deadline, live session, student status, matching membership, login identities and enrolled factors. An SFU grant cannot authorize factor management, password reset, staff operations or deletion. Disabling the worker prevents new codes but does not revoke existing grants.

The service-only RPC checks the live session, account status, address and verified factors. The worker accepts five guesses per code. Sends are limited to one per minute and five per rolling hour per account and mailbox. A new reservation invalidates the previous code or reference, even if delivery later fails. Expired records are cleaned in bounded batches on new sends. The recovery table stores fingerprints, identifiers, timestamps and counters. It contains no plaintext codes, email addresses, tokens or setup keys.

Support staff must independently establish identity before any account action. A project owner can check a reference against an independently identified Auth user with `select mfa_private.recovery_receipt_matches(<reference_uuid>, <account_uuid>);` using bound UUID parameters. A match alone never approves a reset. Staff accounts require independent operator review too. Keep references, emails and identifiers out of public reports. If delivery misbehaves, disable the recovery worker and keep the MFA hook, verified factors and existing sign-in flow intact.

### Recovery phone checks

- [ ] **MFA7** On two devices with the same disposable account, request a code from a locked login. Complete backup enrollment from an existing fully verified session and use the new authenticator on the locked phone. Confirm the original factor remains enrolled.
- [ ] **MFA8** Try a wrong, expired, replaced and already-used email code. Test another login and a signed-out device. Confirm none can see private information or start backup setup. Cancel pending backup setup and check the original authenticator still works.
- [ ] **MFA9** Test the support route. Verify the reference against the test account and another disposable login. The original login remains locked. No factor should be removed and no sign-in granted by the receipt.
- [ ] **MFA10** On a disposable enrolled account with a non-SFU login, sign out everywhere. Try the one-device path on Android and web separately. Check inbox delivery, code paste, profile access and reopening Clu. Confirm a different browser stays locked.
- [ ] **MFA11** Try an unrelated address, a replaced or expired code, and a code from another session. Check that a staff login and an SFU sign-in address cannot use this path. Keep private data locked in each case.
- [ ] **MFA12** Verify that temporary access cannot change security settings, reset a password or approve deletion. Check expiry after eight hours and after sign-out. Confirm the original authenticator still works. On the web reset page check the help link opens a clean sign-in tab without the reset credentials.

## Server and client rollout

The [migration](../supabase/migrations/20261220074021_require_enrolled_mfa.sql) creates two private functions, a readiness RPC and restrictive policies for Clu tables, Storage and Realtime. It configures a PostgREST pre-request hook for the authenticator role. It refuses to replace an existing hook. The migration does not update student rows, set passwords, enroll devices or delete data.

For users with any verified factor, the server requires the JWT assurance level and matching live session and factor, or the restricted SFU session described above. This covers security-definer RPCs as well as row reads and writes. A pending factor alone does not block sign-in. Future authenticated tables outside the Data API need the same restrictive policies. Privileged workers acting on behalf of a student must check the caller before using service credentials.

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
