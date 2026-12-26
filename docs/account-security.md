# Two-step verification for Clu

A confirmed signup email lets a student sign in. An SFU email verifies student status. Neither asks for a fresh code when a linked Google or Discord account signs in.

Clu supports optional [authenticator codes](https://supabase.com/docs/guides/auth/auth-mfa/totp). A verified authenticator protects the whole Clu account across Google, Discord and email. Protection starts after the first successful six-digit code. It cannot establish who owned an account before enrollment or secure a device that already has an active two-step session.

## Student setup

1. Open **Profile → Two-step verification → Set up authenticator**. The SFU verification success screen also links here.
2. Use an authenticator independent of your sign-in account. On the phone, choose **Show setup key**, add a time-based account with the displayed Clu label and enter the key. On the web, you can scan the QR instead.
3. Save a private backup of the key somewhere accessible even if you lose your phone or your Google account. Anyone with the key can generate codes. Never put the key, QR or codes in support tickets or screenshots.
4. Enter the current code in Clu and choose **Verify and turn on**. Check for **Two-step verification is on**.
5. Follow **Add a backup email** below. Keep the authenticator you just verified. You only need one.
6. Before retiring your phone, restore the key on your new phone and check a fresh code. To turn off protection, choose **Remove authenticator** and enter a fresh code. Older accounts with several authenticators can still use or remove each one. Removing the last one turns off two-step verification. If you turn it back on, verify your backup email again.

## Add a backup email

On Android or web, use a student session that already passed the authenticator challenge.

1. Open **Profile → Two-step verification → Add backup email**. Choose a separate inbox you can still reach if you lose access to your sign-in account. Any email provider works. Avoid forwarding this inbox to your login mailbox.
2. Choose **Send verification code**. Open **Verify your Clu backup email** in the new inbox. Check Spam too.
3. Enter the latest 12-character code in the same setup session within 10 minutes. Choose **Verify backup email**. Reopen the screen and confirm that the backup email is verified. Keep the address somewhere private so you can type it again at sign-in.
4. **Change backup email** keeps the old address active until you verify its replacement. **Remove backup email** requires confirmation and keeps your authenticator enabled. Changing or removing the address invalidates prior temporary access and pending codes.
5. If you see **Your saved backup email is inactive** after changing a linked login or replacing your authenticator, sign in with your current authenticator. While that setting is inactive, neither the saved address nor an older SFU fallback can receive sign-in codes. Select **Remove backup email → Confirm email removal** to clear the setting. Eligible accounts can then use the separate SFU inbox again or add a new backup.

The address must be different from your Clu login and any linked Google or Discord login. Clu also excludes common aliases, including plus tags, Gmail dot variations and Googlemail equivalents. If you sign in with an SFU identity, use a non-SFU backup because multiple SFU addresses can lead to the same inbox. Adding an email does not create another login or grant student verification. If your login or linked identities change, check the setup screen and reverify if prompted.

## Sign in when you only have one device

1. Sign in with your usual password, Google or Discord. Within 30 minutes, choose **Use my backup email** on the two-step screen.
2. Type the exact backup address and choose **Send sign-in code**. If you have no custom backup, a separate SFU address already verified with Clu may qualify. Once you confirm a backup, only that address works. Removing it restores the SFU option for eligible accounts.
3. Look for **Your one-time Clu sign-in code** in that inbox or Spam. Clu gives the same send confirmation for a mistyped address. Enter the latest 12-character code on the same sign-in screen within 10 minutes and choose **Verify code and sign in**. Never send codes to support.
4. You can use Clu on that session for up to eight hours. Signing out ends access. Your authenticator stays on. Changing your backup email or authenticator, resetting a password and deleting an account still require the authenticator. Staff accounts always require their authenticator.

The [password reset page](https://clu--account.expo.app/udbijakeasbvoycjyghe/reset-password.html) links back to sign-in. For permanent recovery, restore your saved authenticator key or contact support for an independent ownership review.

## Get help from support

Keep any working device signed in. If a device has already passed the authenticator challenge, you can add a backup email there. Otherwise, choose **Other recovery options → Email a recovery code** at the locked sign-in. Use the code from your primary login inbox under **Get help from support → Get support reference**. Contact support@joinclu.app with the reference within 24 hours. Clu does not send a ticket automatically. The reference can’t sign you in, set a password or remove protection.

### Recovery operations

After the [original recovery](../supabase/migrations/20261223074500_mfa_recovery.sql), [SFU recovery](../supabase/migrations/20261223081000_sfu_recovery.sql) and [session checks](../supabase/migrations/20261223083000_sfu_recovery_standing.sql) migrations, rehearse and obtain approval for the [backup email migration](../supabase/migrations/20261224070500_verified_backup_email.sql). Apply the [shared send limits](../supabase/migrations/20261224075501_unify_recovery_mail_limits.sql) after that migration, then the [setup capacity controls](../supabase/migrations/20261224094539_protect_backup_mail_capacity.sql) and the [backup status and retry fix](../supabase/migrations/20261226071604_backup_email_state_and_retries.sql) before promoting clients. Each hosted change needs its own approval. Deploy the [recovery worker](../supabase/functions/mfa-recovery/worker.mjs) with the existing Resend configuration before publishing the clients and password recovery page. Test delivery with disposable accounts. Existing authenticators remain usable. Older clients cannot configure the new backup.

**Older versions.** The updated worker retires the old second-authenticator setup flow, including unredeemed approvals for adding one. Keep all working authenticators. Before configuring a custom email, update the app on each device or use the [web pilot](https://clu--pilot.expo.app/). Once a backup is configured, the old SFU-only button can still show a send confirmation but cannot use the custom address. Use the current app or web for recovery. Restoring an older worker alone cannot restore the SFU route. For accounts without a working authenticator or a usable backup, use the independent support review.

The worker validates the bearer with Auth. The service-only RPC checks live sessions, account status, identities and verified factors. Only a fully verified student session can configure a backup. The private tables keep keyed fingerprints, identifiers, timestamps and counters. They store no plaintext codes or addresses. Setup and sign-in codes are purpose-specific, single use and limited to five guesses. Clu preserves the code entry screen if the same sign-in refreshes during delivery. A sign-out or a different session invalidates the pending screen. Confirmation, removal and redemption still check the original token.

#### Mail limits and monitoring

- Each account must wait a minute between requests and can make five per rolling hour across setup, custom sign-in and the SFU fallback. Unmatched addresses count toward this limit even when there is no custom backup. They consume no recipient allowance.
- One student can request up to two setup emails to the same normalized inbox per rolling hour. The inbox allows five setup deliveries per hour across students. Another student's request does not start your one-minute timer. Several accounts together can still fill the inbox limit.
- New setup deliveries across the pilot stop at 30 per rolling hour or 60 per rolling day. The project counts reservations even if the provider later fails to deliver. Previously issued codes remain usable until they expire. Sign-in mail uses a separate recipient budget of one per minute and five per rolling hour. A sign-in request blocked only by that inbox budget gets the same reply as a mismatched address.
- For SFU aliases and subdomains, count both the original and current recipient keys. The exact verified address is still required for custom delivery.

To check capacity during the pilot, an authorized database operator can read anonymous counts. The ledger keeps only a random ID and the reservation time. It starts with setup reservations still available at cutover. Older reservations already expired from the original attempts table cannot be reconstructed.

```sql
select count(*) filter (where requested_at > now() - interval '1 hour') as last_hour,
       count(*) as last_day
from mfa_private.backup_setup_sends
where requested_at > now() - interval '24 hours';
```

At 25 in an hour or 50 in a day, compare the trend with provider delivery and complaint counts. If mail looks unsolicited, investigate before increasing capacity. Leave existing sign-in routes available. Never include addresses, proofs or codes in a report.

#### Recovery access and support

Email access uses the existing single-session timer. A refreshed token issued after redemption is required. Supabase assurance stays at the first level. Disabling the worker prevents new codes but leaves existing grants until expiry or revocation. Preserve the MFA hook and verified factors during rollback. Deploy a compatible worker fix before resuming email delivery. Review any corrective SQL through the hosted guard.

Support staff must independently establish identity before any account action. A project owner can check a reference against an independently identified Auth user with `select mfa_private.recovery_receipt_matches(<reference_uuid>, <account_uuid>);` using bound UUID parameters. A match alone never approves a reset. Staff accounts require independent operator review too. Keep references, emails and identifiers out of public reports. If delivery misbehaves, disable the recovery worker and keep the MFA hook, verified factors and existing sign-in flow intact.

### Split upgrades

Apply `20261224070500` and `20261224075501` together in that order before deploying a worker that accepts backup email setup. The earlier version grouped SFU recipients differently. A reversed plan or a plan with only the first migration stops the release.

If an upgrade stopped between these versions, keep the new worker offline and pause any other writers to these tables. Confirm the migration history and check for saved addresses or outstanding attempts without reading personal data.

```sql
select (select count(*) from mfa_private.backup_emails) as saved,
       (select count(*) from mfa_private.backup_email_attempts) as attempts;
```

When only the second migration remains from this pair, rerun the Preview guard. Both check and apply verify that the first migration is the latest recorded version, both tables are empty and row security cannot hide records from the check. A failed or ambiguous check stops the release. If either count is positive or the history is inconsistent, stop for a project-specific review. Preserve existing recovery access and pending requests.

For both a paired upgrade and a retry, review the SQL and the [transaction guard](../scripts/release/preview-migrations.cjs) under the [database guard](backend-setup.md#installing-the-scope-guard-on-a-hosted-database). The staged limits file includes an extra check under table locks inside its transaction. Its hash covers that check. The repository owner must approve the exact plan digest on the tested commit. A changed plan needs new approval. Use the release workflow so the guarded copy runs even if the first migration completed between planning and execution. A new record before the locks are taken stops the migration.

A person with the first sign-in step can delay new setup emails on that same account by using the shared send allowance. Waiting for the rolling window to clear restores capacity once requests stop. A verified device can still confirm a valid pending setup code or remove the backup. The authenticator remains available.

### Recovery phone checks

- [ ] **Inactive backup.** On a disposable account with a separate verified SFU inbox, change a linked identity after saving a custom backup. Confirm the app shows the inactive notice. Cancel removal once. Verify that neither the old SFU option nor the custom address receives a sign-in code. Confirm removal with the authenticator, wait for the cooldown and check the eligible SFU inbox again. The authenticator should still work.
- [ ] **Stalled response.** If the app loses a response after a send, check that code entry and Cancel or Back work again after 15 seconds. If a verification response times out, check the current state before requesting another code.

- [ ] **Interrupted delivery.** On a test account, interrupt the connection after requesting a setup or sign-in code. If Clu cannot confirm delivery and a code arrives, enter it after reconnecting. Check that you can verify without waiting for a second email.
- [ ] **Interrupted sign-in.** If the connection drops while refreshing a verified sign-in, reconnect and tap **Retry sign-in**. The app should check the same session without sending another email or submitting the code again. Signing out or switching accounts must prevent that retry from opening the previous account.

Use disposable accounts you control. Repeat setup and sign-in on Android and web. Keep codes, keys and addresses out of test reports.

- [ ] **MFA7 · Add and change.** Enroll one authenticator. Try the login address with different capitalization, a plus tag and a linked login. Confirm rejection. Verify an independent non-SFU inbox. Start changing it and cancel. Confirm the first backup works until the replacement is verified. Check that no second authenticator appears.
- [ ] **MFA8 · Protect settings.** Try wrong, expired, replaced and reused setup codes. Try another session. After changing the address on one device, try removing it from a stale screen on the other. Refresh to confirm the newest backup remains.
- [ ] **MFA9 · Support.** Request a reference using the primary inbox. Verify the reference against the test account and another disposable login. No sign-in or factor removal should result.
- [ ] **MFA10 · One phone.** Sign out everywhere. Try backup email at sign-in, paste the new code and reopen Clu. Confirm a different browser stays locked. Check the SFU fallback on a qualifying account before and after configuring a different backup.
- [ ] **MFA11 · Reject invalid requests.** Try a different address, expired or replaced code, setup code and code from another sign-in. Confirm that only the chosen inbox receives sign-in mail and no invalid attempt opens Clu. Check the staff restriction.
- [ ] **MFA12 · Temporary access.** Confirm temporary access cannot change security settings, reset a password or authorize deletion. Check expiry after eight hours and after sign-out. Open the help link on the reset page and check the new tab contains no reset credentials.
- [ ] **Remove and re-enroll.** Remove the backup on the verified device. Confirm the temporary session ends, the removed address no longer works and the primary authenticator still does. Check the separate SFU fallback where eligible. Re-add the backup, remove the last authenticator and enroll again. Confirm the custom email needs fresh verification.

## Server and client rollout

The [migration](../supabase/migrations/20261220074021_require_enrolled_mfa.sql) creates two private functions, a readiness RPC and restrictive policies for Clu tables, Storage and Realtime. It configures a PostgREST pre-request hook for the authenticator role. It refuses to replace an existing hook. The migration does not update student rows, set passwords, enroll devices or delete data.

For users with any verified factor, the server requires the JWT assurance level and matching live session and factor, or the restricted email session described above. This covers security-definer RPCs as well as row reads and writes. A pending factor alone does not block sign-in. Future authenticated tables outside the Data API need the same restrictive policies. Privileged workers acting on behalf of a student must check the caller before using service credentials.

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
