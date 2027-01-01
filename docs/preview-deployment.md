# Deploying main to Preview

Before changing recovery emails or the Expo Hosting `account` alias, follow the [password recovery rollout and rollback guide](password-recovery-rollout.md). Publish and verify the code-entry page first.

Preview already supports optional authenticator enrollment. For the first rollout in a new environment, follow the [Auth release order](account-security.md#server-and-client-rollout). Start with new TOTP enrollment disabled and verification enabled for existing factors. Keep enrollment closed until enforcement, the three follow-up migrations, SFU worker, recovery and both clients have passed their checks. A successful workflow alone does not open enrollment.

For a commit that passed CI on `main`, GitHub Actions checks the selected Android source, applies approved database migrations to **Clu Preview** and deploys five Edge Functions. It checks the hosted backend and the live web pilot before starting or resuming an APK build. It repeats both checks before publishing the install link under **Actions → Deploy Preview → Summary**.

Before rolling back the web pilot or an Android release, [reconcile saved admin actions](admin-profile-reviews.md#before-rolling-back-an-admin-client). Older clients cannot retry a saved warning or suspension with a 1–9 character note. Keep the original admin session and a compatible client available for recovery.

## Request teams and rollbacks

**Keep team support on both clients after `20261227021000_request_teams.sql`.** Even one selected helper can be on a team. The original single-helper controls cannot complete, cancel or leave that assignment. Expiring the post closes offers but leaves the points reserved.

1. Pause competing releases. Keep the current compatible web pilot and signed APK available. From a current, reviewed checkout with dependencies installed, run `node scripts/release/request-team-client.cjs FULL_COMMIT_SHA` for the proposed revision. Use the actual 40-character commit from the build record. Run the command without an argument for local source. Missing history, unknown provenance or a failed check stops the rollback.
2. In the SQL Editor for **Clu Preview** (`udbijakeasbvoycjyghe`), use the owner account to check the totals in one read-only snapshot. A restricted client may see only its own rows.

   ```sql
   begin read only;
   select
     (select count(*) from public.requests
       where status = 'accepted' and team_revision is not null) as active_teams,
     (select count(*) from public.request_point_reservations
       where status = 'reserved' and team_round is not null) as team_holds,
     (select count(*) from public.request_point_reservations
       where status = 'reserved') as all_holds,
     (select coalesce(sum(reserved), 0) from public.points_wallets) as held_points;
   rollback;
   ```

3. If the query fails or any total is positive, stop the rollback. Preserve the working client and investigate discrepancies. For a real job, the poster can open **Requests → My requests** and use **Confirm completion → Confirm and transfer** only for completed work, or **Details → Cancel Request** to release the holds without payment. A helper can use **My offers → View request → Leave request** to release only their hold. Do not force a decision to clear a deployment check. Never edit wallets, offers or reservations manually.
4. Recheck the totals. Even four zeros cannot prevent another installed app from selecting a helper immediately afterwards. Keep the team RPC and migrations in place. Restore a compatible web build first if access was lost, then distribute a higher-version signed Android build. Revert only the unrelated change on a team-capable revision. If issues remain, keep releases paused and obtain approval for any database repair under the [database guard](../AGENTS.md).

### Verify the fallback before relying on it

Keep a signed, team-capable APK and its checksum available independently of the pilot alias. Record its source revision and version code. Before switching the alias, confirm the APK can update the affected Android devices without a downgrade or uninstall. If the pilot goes down, use that verified build for outstanding jobs. For web users, restore the compatible pilot before resuming testing. A single selected helper can be replaced in the same round, so an older client that cannot confirm the team revision cannot safely transfer points.

- Run `npm run web:verify-pilot` before and after a rollback, including a direct alias change. The command checks the live sign-in, requests, offers and individual request routes and downloads their shared script. It checks for the Preview backend and [team controls](../scripts/release/request-team-client.cjs) without running remote code. The local export and each selected Android revision have separate compatibility checks.
- Before approving a normal migration or switching the web alias, confirm both participants can reach a working client. Open [the pilot](https://clu--pilot.expo.app/sign-in) directly in Chrome on Android and in a desktop browser. If the Android app is outdated, use the same link in Chrome. Keep the signed APK and previous working web build available until the replacement passes the checks below.
- CI checks the pilot and the [independent standby](#keep-a-second-way-to-reach-accepted-requests) before normal backend changes, before APK submission and after the build wait. Each site must serve the same team-capable Preview bundle to Android and desktop browsers. Public checks cannot confirm account access, so the standby also needs a recent signed-in test.
- Use two ordinary test accounts. Sign in on both platforms, open an accepted request as each participant and refresh. Use separate disposable requests to confirm completion, cancel as poster and leave as helper. Verify both wallets after each action. Switch roles and repeat. Test the actual signed APK too if it will serve as a fallback. For a first install, rehearse against the matching disposable database before approval and repeat on Preview before opening testing.
- If the pilot is unavailable, CI allows only an owner-approved plan containing a subset of the offer notice, legacy request compatibility and versioned badge endpoint repairs. Any other pending migration blocks the whole plan. The outage path stops before Edge deployment or an APK build, even after a successful repair. Check the actual history before retrying. Restore the previous compatible web build or, once hosted checks pass, run `npm run web:publish-pilot` from the tested revision. Repeat the signed-in checks before restarting normal delivery.
- If a check fails, pause distribution and restore a compatible pilot. Keep the working client accessible until its replacement passes. Never roll back the team RPC to work around a failed client.

### Keep a second way to reach accepted requests

Use an approved, team-capable [immutable Expo deployment](https://docs.expo.dev/eas/hosting/deployments-and-aliases/) as a spare. Its URL keeps working independently of the `pilot` alias. It still depends on Expo Hosting and Preview Auth.

1. In the Clu Hosting dashboard, match the deployment ID and URL to the approved release. Choose a client that skips contact v2 and offer page v5. If you need a first standby, obtain release approval and run `npm run web:stage-pilot` from a tested revision with the normal Preview settings and [SFU delivery check](#sfu-verification-before-promotion). This uploads a separate web deployment after normal smoke checks, leaving all aliases alone. Save the printed entry hash and deployment ID. For missing v3 and v6 readers, use the [interrupted install procedure](#stage-a-web-client-for-an-interrupted-install) instead.
2. Open `https://clu--DEPLOYMENT_ID.expo.app/sign-in` in fresh Android and desktop browsers. Use the same Preview accounts. Never transfer sessions between origins. Before promising social sign-in, have the owner approve the exact `/auth/social-callback` URL on this origin in Preview Auth and test both providers. Never add a wildcard. Check MFA and the exact deletion-status CORS origin too.
3. Run the two-account checks above from this URL, switching roles. Record date, source revision, login methods, completion, cancellation, departure and both balances. Save no passwords, codes or tokens. CI rehearses the three actions on a separate local origin with both new badge readers unavailable. These local tests cannot verify hosted logins.
4. Run `node scripts/release/preview.cjs record-standby DEPLOYMENT_ID SHA256` with the approved ID and 64-character entry hash. The command checks the published bundle on both platforms and asks you to confirm each signed-in test. Answer `yes` only for tests you just completed.
5. Copy the value after `CLU_PREVIEW_TEAM_STANDBY=` into the GitHub `preview` environment variable of that name and your local release shell. Restrict edits to release maintainers. The value records the deployment ID, hash and test time. Run `node scripts/release/preview.cjs require-standby` to check it. Normal releases stop if the record is missing, future-dated, 24 hours old or no longer matches the deployment. Repeat the tests before renewing it and after any change affecting access.
6. During an outage, `node scripts/release/preview.cjs verify-standby` can locate and check an older candidate, including one with only an ID and hash. This does not clear the release check. Recheck both sign-ins and all three actions before sharing the returned URL. Keep the deployment and callback available until every affected user has another tested route. Never use the old single-helper controls to settle a team.

### Restore an approved web pilot

Use this only to recover a previously approved client. New releases still require the normal backend checks, SFU receipt and owner approvals.

1. At a successful rollout, save the immutable Expo deployment ID, source commit and **Pilot entry SHA-256** printed by `npm run web:pilot` with the signed-in test results. Record the previous working deployment too. Keep this evidence outside the affected site.
2. During an outage, confirm the saved ID belongs to the Clu project in Expo Hosting. Recheck that the team RPC is still installed. Use the saved hash from the approved release. Never learn the expected hash from a candidate during an outage.
3. Run `node scripts/release/preview.cjs verify-restore DEPLOYMENT_ID SHA256`. It checks auth-page permissions, the same approved entry on desktop and Android, team controls and badge-free reads. A client that uses contact v2 or offer page v5 needs one more argument, the absolute path to a separate Supabase workdir linked to Clu Preview. The pinned CLI compares the installed readers, offer notice checks, grants and team functions to the reviewed source using a read-only catalog query. A version number alone cannot establish compatibility. Unverified or older unprotected readers stop the restore.
4. Stop if the ID, prior approval, digest, test record or check is missing or inconsistent. Keep any working client accessible. If no deployment qualifies, complete the approved repair or use the interrupted-install procedure below.
5. With release-owner approval, use [Expo’s existing deployment alias procedure](https://docs.expo.dev/eas/hosting/deployments-and-aliases/) from the Clu project. Run `eas deploy:alias --id=DEPLOYMENT_ID --alias=pilot` for that exact deployment only. Keep the production and recovery aliases unchanged.
6. Run `node scripts/release/preview.cjs verify-restore pilot SHA256` with the same digest and, for v2/v5, the same workdir so the database is checked again. Repeat the signed-in checks above on disposable requests before sending users back to the pilot. Stop distribution if either device fails. Restoring the client does not repair previously installed database readers.

### Stage a web client for an interrupted install

Use this only if the earlier offer notice migration is already installed and **both** contact v3 and offer page v6 are missing. Normal web and APK releases still require both endpoints.

1. Use a reviewed checkout and the normal Preview settings, including a fresh `CLU_PREVIEW_SFU_CHECK`. Set `CLU_PREVIEW_WORKDIR` locally to a separate CLI workdir linked only to `udbijakeasbvoycjyghe`. Keep administrative credentials out of app settings and the export.
2. With release approval, run `npm run web:stage-recovery`. The command exports the current client separately, checks the installed privacy rules, older readers, Auth, team operations, workers and email receipt, then uploads an independent web deployment. It changes no alias, schema or Android build. A partial reader pair, unexpected API response or failed check stops the upload.
3. Match the new deployment to the local entry hash. Verify it on both platforms using the steps above. Check that the older offer and contact reads work without badges. Obtain approval for this exact candidate before switching `pilot`, then repeat the checks on the alias.
4. Complete the approved endpoint repair separately. Return to `npm run web:publish-pilot` after normal smoke passes and you have recorded the signed-in standby tests. Never change migration history to work around a failed check.

### Restore the MFA worker

If the pilot is down and an interrupted release left `mfa-recovery` on version 1, fixing the request readers alone will still leave web uploads blocked. The outage workflow stops before deploying any workers. Restore an approved working client first if one is available.

1. Pause competing releases. Use a clean, tested `main` checkout at the approved commit. Keep the last compatible worker revision available. Check the [recovery migration order](account-security.md#split-upgrades), the Preview Resend settings and the existing Auth configuration. Leave unrelated migrations and workers alone.
2. Use the Preview public settings, a fresh [SFU delivery result](#sfu-verification-before-promotion) and an absolute `CLU_PREVIEW_WORKDIR` linked only to `udbijakeasbvoycjyghe`. Run `node scripts/release/preview.cjs check-mfa-repair`. This read-only check requires all seven recovery migrations, the expected notice protections, both new readers present or both absent, and a healthy SFU worker. It succeeds only for HTTP 204 with `X-Clu-Backup-Email: 1`. Stop on any other error. A current worker needs no repair.
3. Obtain separate release-owner approval for this commit, worker and Preview project. From the repository root with the pinned CLI and default Supabase profile, run only `npx --no-install supabase functions deploy mfa-recovery --use-api --project-ref udbijakeasbvoycjyghe`. Leave aliases, database history and Android builds alone.
4. With both readers installed, run `node scripts/release/preview.cjs smoke`. With both missing, run `node scripts/release/preview.cjs recovery-smoke`. Both require HTTP 204 with `X-Clu-Backup-Email: 2`. Stop on failure and seek separate approval before restoring a compatible earlier worker.
5. Stage the independent client using `npm run web:stage-pilot` for a complete install or `npm run web:stage-recovery` for the interrupted install. Verify [backup email and MFA](account-security.md#recovery-phone-checks) on disposable accounts and repeat the [signed-in team checks](#keep-a-second-way-to-reach-accepted-requests) before switching the pilot.

### Offer badges during a partial deployment

The first badge readers (contact v2 and offer page v5) can show a helper’s SFU status without an offer notice. Before sharing the release, verify `20261227061405_offer_badge_notice.sql` is applied on Preview. With only `20261227051922_request_verification_badges.sql` applied, existing v42 clients can still show those badges. Obtain [database approval](../AGENTS.md) for the correction. Keep the original migration history intact.

On a fresh install, `preview.cjs prepare` stages the first badge migration with **null** badges so older clients can still read authorized rows. Review the staged SQL and its digest.

- The notice migration restores signed-in access to the four legacy functions and installs contact v3 and offer page v6 in the same transaction as both notice checks. An interruption after this commit leaves all six functions ready for the normal release checks.
- If the project already recorded an earlier notice migration, leave its history intact. `20261227085244_request_badge_endpoints.sql` restores the same grants and installs contact v3 and offer page v6. The gate checks migration order when both files are pending.

The updated app skips v2 and v5 and omits badges on older servers. Before distributing a build, verify the new endpoints reject anonymous calls and confirm an authenticated client can read both offers and contacts. Compare an offer made before the notice with one made after it. Only the latter should show the helper’s status.

## Android updates

Clu uses [Expo's remote Android version counter](https://docs.expo.dev/build-reference/app-versions/). The release check requires a counter of at least **50** to cover the local Pixel 7 v50 APK. Android Preview increments the counter for every new build. The next APK must use **51 or higher** and exceed every finished build for this package. Production uses its own Android package and counter. The displayed version can stay at 1.0.0.

- Check the counter with `eas build:version:get --platform android --profile preview`. A new submission requires the counter to be at least the highest recorded Android code for this package and to have room for one increment. For example, if the highest finished code is 53, the counter must be at least 53 and the new APK must use 54 or higher.
- The [APK checks](../scripts/release/preview-apk.cjs) use the local minimum and the full EAS history of finished builds for this package. Every valid code counts, including expired downloads and builds outside Preview. A different build must beat that maximum. A retry can reuse the exact same build ID at the highest code. The workflow checks eligibility when selecting the finished APK and again after smoke tests, immediately before publishing the link.
- Keep EAS history intact. Retain at least one finished build with a valid version code and the record for the highest distributed code. For another local APK, wait for cloud builds to finish, reserve a higher code using `eas build:version:set --platform android --profile preview` and raise `lastLocalVersionCode` and its tests before distribution.
- Keep the package and signing key unchanged. Test by installing over the previous APK and confirming that Android offers **Update** and retains app data. If Android rejects the update, compare the version codes and signing certificates before retrying.

### Before starting a release

1. Coordinate all Android builds for `com.marchosias405.campusclutch`. Let earlier builds finish. Pause other submissions, including Production, local builds and manual EAS jobs, until the Preview run finishes and the install link is checked. GitHub serializes only this workflow. The Expo counter check cannot reserve a code against another writer.
2. From the repository root in Bash with EAS CLI signed in, run `node scripts/release/preview-apk.cjs check-versions`. This reads all pages of finished Android builds and checks the counter without submitting a build. Compare the reported floor with the highest code distributed to testers. If the floor is lower or the command fails, pause the release.

### Recover missing Android version history

- **Empty history.** Check the Expo account, project, package filter and service availability. Restore access to the finished builds.
- **Finished builds but no valid version code.** Set `BUILD_ID` to the UUID of the last distributed build and run `eas build:view "$BUILD_ID" --json`. Check that `appBuildVersion` is a positive integer no greater than 2,100,000,000. Restore the record for the highest distributed code in the finished build list. Retrying with unchanged, unusable records will block both new submissions and receipt verification.
- **The original records cannot be restored.** Reconcile the highest distributed code using the signed APKs and release records. The local minimum and Expo counter alone cannot establish what testers installed. If the highest code is unknown, keep releases paused. Otherwise, check the build allowance and establish a separately reviewed, correctly signed EAS build above that code before enabling automation.

Rerun `check-versions` after recovery. Confirm the reported floor covers the highest distributed version and the counter meets that floor. A replacement must still exceed the previous code even if its download expired during the history check.

### If the backend deployed but the install link was withheld

The final check runs after the database, Edge Functions and smoke tests. A competing build at the same or a higher code can invalidate the selected APK. Keep the previous link, check that existing clients still work and inspect the failed step. Completed migrations remain applied. Do not undo migrations or lower the Android counter to recover a link.

- For a transient smoke or Expo read error, fix the cause and retry while the tested revision is still current.
- For a superseded APK in a normal run, confirm the counter and build allowance before retrying on current `main`. The workflow can submit a replacement.
- For a superseded APK in a [receipt-only run](#reuse-an-already-signed-apk), rerunning selects the same build. Start a new eligible release with the tracked receipt unchanged, or use a qualifying build for the new parent commit. If `main` has moved, use the new tested revision.

## Browser deletion status

Keep `https://clu--pilot.expo.app` in the Preview Edge Function variable `DELETION_ALLOWED_WEB_ORIGINS`. For an approved independent deployment, append its exact HTTPS origin separated by a comma. Never use a wildcard or include other environments. A browser can only check a receipt saved on its own origin. Test each origin separately.

The Preview smoke test sends an OPTIONS request with the pilot origin, POST method and the two headers used by the browser. To repeat just that check, run `node -e "require('./scripts/release/preview.cjs').checkDeletionPreflight()"` from the project root. It sends no receipt and starts no deletion.

If a status check failed, keep the saved receipt and select **Check deletion status** in the original browser after correcting the configuration. Never ask for the receipt secret or submit a second deletion to test the fix.

## Catalog and review rollout

Before promoting the catalog and [warning confirmation changes](admin-profile-reviews.md#preview-rollout), test the matching client and migrations together on disposable fixtures.

### Update the catalog worker

**Deploy Preview** does not deploy the Node worker. A heartbeat alone cannot identify which revision is running.

1. After the [guarded Preview migrations](#approving-a-hosted-migration) succeed, deploy the reviewed checkout for the tested release commit to the trusted worker host. Follow the [catalog worker setup](admin-course-catalog.md#run-the-backend) and supply Preview credentials from the host's secret store.
2. Let any active fetch finish. Point the supervisor at the new checkout and restart the existing worker. For a first installation, start one supervised `npm run catalog:worker -- --loop` process. Verify that exactly one worker is running from the tested commit.
3. Open **Admin tools → Course catalog** and choose **Refresh status**. Confirm **Last worker check** advances after the restart. Allow for the display's minute precision.
4. Test **Fetch from SFU** on a designated current or upcoming SFU test semester with weekly refresh off and no open job. Wait for **Ready for review**, then use **Discard → Confirm discard** on that test fetch only. Leave existing jobs and reviews intact. If Preview has no suitable semester, run [C3](../README.md#course-catalog) in a disposable environment at the same revision and record the Preview fetch check as pending.

### Verify private review deletion

Check the [owner list](../supabase/migrations/20261218220200_own_unlisted_reviews.sql) and [older Android support](../supabase/migrations/20261220153705_legacy_review_access.sql) before promoting either client. Use disposable accounts and a separate retained review for each deletion. Each code must be absent from both the catalog and its history. Keep the [local C10 fixture](backend-setup.md#local-web-fixture-for-c10) off Preview. If no suitable Preview fixture exists, leave the device check pending.

1. **Older Android.** With an installed build that lacks **Your unlisted reviews**, search for part of the code under **Browse course reviews**. Only the author should see **Your unlisted reviews · Delete only**. Open the result. Check that only the author's own entries appear and there are no public scores or comments. Some older builds still show **Edit**, but saving must fail. Delete one entry and refresh. Any other term should remain available. After the last deletion, a refresh can show **Course not found**.
2. **Current Android and [web](https://clu--pilot.expo.app/courses/review-directory).** Search for the exact code as the author and as a second student. Neither search should find a course. Clear the search. Only the author should see it under **Your unlisted reviews**. Delete from Android and verify the result on web. Repeat in reverse with another test review.
3. **Interrupted rollout.** Pause promotion if a check fails. The compatibility migration updates legacy search, summary and feed together and works independently of `list_my_unlisted_course_reviews`. Check both directory RPCs (`search_review_courses` and `search_catalog_review_courses`) and the owner list with an authenticated fixture. **Retry unlisted reviews** means the list failed to load. Restore the missing service through the reviewed migration process and repeat both client checks. Keep the catalog restriction on writes in place.

## SFU verification before promotion

1. Open [Resend domains](https://resend.com/domains). Confirm that `auth.joinclu.app` is verified for sending. In [API keys](https://resend.com/api-keys), use a sending key authorized for `verification@auth.joinclu.app`. Restrict a new key to the sending domain. A working key needs no rotation.
2. In [Clu Preview → Edge Functions → Secrets](https://supabase.com/dashboard/project/udbijakeasbvoycjyghe/functions/secrets), set `RESEND_API_KEY` if absent. Keep it server-side. Auth SMTP, Expo variables and the Android app do not configure this worker.
3. Use the reviewed database procedure below. Apply the reviewed migrations through `20261214091006_protect_sfu_delivery_capacity.sql` before deploying the matching `sfu-verification` worker. The worker requires the service-only RPCs `reserve_sfu_verification`, `note_sfu_rejection` and `record_sfu_delivery`. Keep these changes together during rollout. The new profile sharing control also requires the explicit-sharing migration. Coordinate the client update with that rollout. Older clients can save other edits and hide an eligible profile, but only an updated client can turn sharing on.
4. With the tested checkout and the three Preview public variables in a private local terminal, run `node scripts/release/preview-sfu.cjs enroll` after the functions deploy. Use a dedicated, confirmed personal-email Preview login with no SFU membership, and an unclaimed SFU mailbox you control. This sends one real email. Enter the latest code from the SFU inbox within ten minutes. The command checks the status RPC before and after the claim. This first run grants normal eligibility and points, so use test accounts without referrals. Confirm the badge and single welcome credit in Clu.
5. For later checks run `node scripts/release/preview-sfu.cjs repeat` with a **second**, unverified test login and the **same** SFU mailbox. It verifies delivery and requires a conflict only after proof. The second login must stay unverified. Never ask a student for a password or code.
6. Copy only the resulting `CLU_PREVIEW_SFU_CHECK` value into **Settings → Environments → preview → Environment variables** on GitHub. For a browser release set the same shell variable locally. This operator attestation expires in 24 hours and changes with the verification worker or SQL sources. Keep write access restricted to release maintainers. Invalidate it when changing provider credentials or settings and repeat the check.
7. Before promotion, both release paths check the SFU endpoints, confirm the backup email RPC rejects anonymous access and require the deployed `mfa-recovery` worker to return HTTP 204 with `X-Clu-Backup-Email: 2` on HEAD. The pre-deployment inbox check still works with the previous worker. A missing or stale check stops publication. If the release stops after the backend update, complete the check on the deployed revision and rerun the failed job. A failure before submission leaves no new APK receipt. Check the build allowance first. Confirm the release SHA still matches main. If mail fails, inspect delivery in Resend and the SFU inbox before retrying. Check the [live fallback](#verify-the-fallback-before-relying-on-it) before sharing any earlier release.

The release checks do not send a backup email. Run the [backup email checks](account-security.md#recovery-phone-checks) with disposable accounts on Android and web. Publish the [password recovery page](password-recovery-rollout.md) separately to keep its help text in sync.

### SFU delivery limits

Clu allows one attempt per minute and five per hour per login across addresses. Each login can use two of a mailbox’s five ordinary deliveries per hour. Plus tags count toward the same mailbox. A rejected send or an interrupted delivery retry counts toward the login’s attempt limit.

Clu saves the challenge and charges the mailbox before contacting Resend. Once a definite rejection is recorded, the slot is free. If cleanup stops, the next verification or send restores the last usable code with its original expiry and remaining guesses, even across multiple pending replacements. A timeout from the email provider leaves the charge in place because the email may have arrived. If it arrives, choose **I already have a code**.

**If both receipt writes fail.** If Resend rejects a send and neither `note_sfu_rejection` nor any `record_sfu_delivery` retry commits, the request stays pending. Cleanup has no recorded rejection to act on. The mailbox slot can remain charged for up to an hour, and the previous unexpired code can still work while the replacement is pending.

After the one-minute cooldown, retry from the same account using the exact address, including any plus tag. While more than a minute remains on the pending code, the worker reuses the same Resend idempotency key and message without spending another mailbox slot or extending the deadline. This works even if the Inbox key has since expired or another address has a newer pending request. A rejection of the retry alone cannot establish what happened to the original send.

Once an ordinary limit for that mailbox is reached, Clu can ask for the **Inbox key** in the footer of a verification email received in the last hour. It permits one extra delivery per mailbox per hour. If an ordinary slot opens while the student is entering the key, Clu uses that slot even if the key has expired. The owner still has to enter the new 10-character code on the requesting account. Never collect keys or codes in support tickets or logs. If the only messages predate the update, wait for the old one-hour window to clear. For the release check, wait for normal capacity if the fixture is throttled.

See [private support procedures for existing accounts and conversations](preview-recovery-cases.md).

## Browser pilot

The [public Clu landing page](https://joinclu.app/) is served from the separate `gh-pages` branch. Check that branch before publishing. It carries its own artwork, course guides and site verification files. Do not replace it with the app repository’s generated export.

Both public landing exports use the Production iOS count and direct students to [Clu on the web](https://app.joinclu.app/). Keep the signup, sign-in, course search and review links on that origin. Verify the course search form and its Content Security Policy together before publishing. When rotating the public counter key, update the published site, `web/landing/landing.js` and the public key fingerprint in `scripts/test-public-client-security.cjs` together.

The [Expo landing page](https://clu.expo.app/) and SFU course guides live at the root of Expo Hosting. These commands publish the Expo copy.

```sh
node scripts/release/landing.cjs
eas deploy --export-dir .expo/clu-landing --environment preview --prod
```

Use only the landing export for the root domain. Once the Android listing is public on Google Play, add `--play-store` to the build command to enable its install link.

For private testing, open the [Clu web pilot](https://clu--pilot.expo.app) in Safari or another browser. Keep this address out of public signup links. Sign in with an Android Preview account to see the same profile, courses and conversations. To check a shared link, open [Courses](https://clu--pilot.expo.app/courses) while signed out, sign in and refresh. Both steps should land on Courses.

Use the same three public Preview environment variables as Android. Run
`npm run web:pilot` to export the site and check the compiled backend and route
manifest. Use `npm run web:publish-pilot` to export, run the hosted checks and publish to the pilot alias after the [SFU delivery check](#sfu-verification-before-promotion) and [standby tests](#keep-a-second-way-to-reach-accepted-requests).
The export must disable camera, microphone, geolocation, payment and USB in
`Permissions-Policy`. After deployment, the command also checks that the sign-in,
sign-up, callback and password reset pages serve that policy. It also verifies
the deployed [team controls](#verify-the-fallback-before-relying-on-it). If this check
fails, the alias may already be live. Run `npm run web:verify-pilot` to recheck
the public responses without deploying again. Investigate persistent failures
before sharing the release.
The `pilot` alias is independent of both the Android workflow and the `account`
alias used in password-recovery emails.

## Enable the first release

- Integrate the tested app, all its migration files and its database CI job into `main`. CI must pass both **Lint and typecheck** and **Database migrations and pgTAP** on the push. Pull requests run regression tests. A run superseded on `main` skips deployment.
- In GitHub **Settings → Environments**, create `preview` and restrict deployments to `main`. Set the environment secrets `EXPO_TOKEN` and `SUPABASE_ACCESS_TOKEN` using deployment credentials scoped as narrowly as available. Supabase can issue a temporary database login. Set `SUPABASE_DB_PASSWORD` only if the deployment identity needs a database password to connect.
- In Expo, use the existing `preview` environment, its public Supabase settings, the `GOOGLE_SERVICES_JSON` Android client file variable and the existing Android signing credentials. The APK consumes an EAS Android build when the workflow run has no usable build receipt. Check the account’s build allowance before enabling deployments.

## Approving a hosted migration

For the [leaderboard migration](../supabase/migrations/20261216015244_points_leaderboard.sql), schedule a quiet window for point transfers, profile changes and account deletion. Check for active writers on `public.points_wallets`, `public.profiles` and `account_private.deletions`. The migration takes those locks in that order with `NOWAIT` before changing the schema. If a lock is busy, let the migration roll back, verify the history and review a fresh dry run during a quiet window. Leave student transactions running.

While the index builds, new writes can wait until commit. The five-second lock timeout for subsequent statements does not cap how long other writers wait. If the wallet table has grown substantially, stop and review a separate concurrent index rollout before proceeding.

When Preview has pending migrations, the deployment checks the exact plan before spending an Android build and again immediately before applying it. The run reports the pending filenames and a SHA-256 digest covering the project, Supabase configuration, migration order and SQL contents. An empty plan can proceed without a database approval.

On the first Preview rollout of the scope guard, check its recorded version and installed objects even if the plan is empty. When the installation is pending, open the maintenance window before posting the approval comment. Keep other schema writers paused until the post-commit enrollment check succeeds on Preview. [Hosted scope guard procedure](backend-setup.md#installing-the-scope-guard-on-a-hosted-database)

1. Open the failed **Deploy Preview** run. Check that the target is `udbijakeasbvoycjyghe`. Review each listed file at the tested commit, including backfills and dependencies.
2. For an operation that can destroy data, establish which rows or objects it will affect and how you would recover them. A database backup covers database records. Files in Supabase Storage need their own recovery plan.
3. If a pending file needs a database unlock, keep the release stopped and follow the owner procedure below. Once the plan is ready for CI, the GitHub repository owner opens the tested commit on `main` (the commit SHA in the run). In the comment box below the commit diff, post a new, single-line comment containing `approve-preview-migration DIGEST`. Replace `DIGEST` with the exact 64-character SHA-256 from the reviewed run.
4. Rerun the failed job. The workflow checks the owner's GitHub account ID, tested commit and exact Preview plan again immediately before the database push. Only an unedited, visible approval comment counts. To withdraw approval, delete every matching comment before the job's final GitHub check. A job that already passed that check can still apply the reviewed SQL. A changed commit or plan needs a new approval.

The owner's comment authorizes CI to run that exact plan. `db push` records each successfully applied migration version in the remote history, so later runs skip it. Automation must never post its own approval or execute a migration that grants itself an unlock. For dashboard, CLI and connected-tool changes, follow the [hosted database instructions](../AGENTS.md).

## When PostgreSQL refuses a change

An error beginning `Clu database guard requires approval` identifies the operation and object PostgreSQL protected. An ordinary migration, dashboard edit or API call can encounter the same guard. Read the error, inspect dependencies and review the effect before retrying. Account erasure, referral awards and other normal app operations still use their existing permissions and workflows.

Dropping a schema requires approval for that schema. `DROP OWNED` is blocked. In `public`, Clu’s `*_private` schemas, `auth` and `storage`, the guard also checks table and column drops, dependencies removed through `CASCADE`, and physical column-type rewrites. Truncation is protected on Clu tables and on `auth.users`, `auth.identities`, `storage.buckets` and `storage.objects`.

Moving or renaming a table so that its new name falls outside its current drop or truncate protection requires a separate `leave scope` approval. Use the schema and table name from **before** the move. If a schema rename would move several tables out of scope, review and authorize each affected table, partition and foreign table before the rename. An existing truncate trigger stays attached after an approved move. To truncate that table later, authorize its new name.

Run `ALTER SCHEMA` and `ALTER EXTENSION` at PostgreSQL's default isolation level, `READ COMMITTED`. These operations can affect several tables at once. The guard needs a current view of their membership. If PostgreSQL returns `40001` during concurrent maintenance, start a new transaction and check the plan against the current objects before retrying.

Before manual maintenance, delete any matching approval comments and cancel all queued or active **Deploy Preview** runs for the release. Wait until each run has finished or shows **Cancelled**. If a run reached the database push, confirm its database session has finished and check Preview's migration history and the actual schema and data effects before running SQL yourself. Cancellation can leave earlier migration files committed. Investigate any uncertain outcome before continuing.

If the approved SQL already committed outside the CLI, prepare the workdir in step 1 and then proceed directly to step 5 to verify its history.

If the plan includes `20261224075501_unify_recovery_mail_limits.sql`, use the [guarded release workflow](account-security.md#split-upgrades) for that plan. The staged file includes a transaction check. The raw migration does not match the approved hash.

1. From the tested commit, set `$previewDir` to a new directory used only by the owner and run `node scripts/release/preview.cjs prepare "$previewDir"`. Link that workdir to Preview. Record the maintainer’s approval for the exact plan digest and keep the run’s project reference, configuration hash, ordered filenames and SQL hashes. Obtain separate approval for each protected operation, its exact target, effect and recovery procedure. Withhold CI approval for any pending plan that includes the protected file.
2. An owner-run migration file may call `migration_guard_private.authorize_change(operation, target, reason)` immediately before the approved statement in the same transaction. For example, a `drop column` unlock takes the existing schema, table and column names. Approval applies to that specific object and expires at commit or rollback. If another object takes its name, review the replacement separately.
3. Immediately before applying, verify that `$previewDir/supabase/.temp/project-ref` contains `udbijakeasbvoycjyghe` and rerun `npx supabase db push --linked --include-all --dry-run --workdir "$previewDir"`. Match the pending filenames **in order** to the approved run. Recompute the SHA-256 of `$previewDir/supabase/config.toml` and **each pending SQL file in that workdir**. In PowerShell, use `Get-FileHash -Algorithm SHA256 -LiteralPath "$previewDir/supabase/migrations/$filename"` for each filename. Compare every hash to the approved run. If anything differs, stop for a fresh review.
4. With those verified files still in place, run `npx supabase db push --linked --include-all --workdir "$previewDir"`. Confirm the interactive prompt only if it lists the same pending files in the approved order. The CLI records each successful migration automatically.
5. If the owner **already committed** the reviewed file through the SQL Editor or `psql`, skip the push. Verify the Preview project, the file’s SHA-256 and its committed schema and data effects. Run `npx supabase migration list --linked --workdir "$previewDir"` and check every earlier local timestamp against the remote history. If one is missing, stop before recording the later version or approving CI. If the earlier file ran first, verify its SQL and effects and reconcile it first. If the later file ran first, establish the actual order and test recovery on a disposable database. Before applying any earlier file late, obtain separate owner approval covering the project, file hashes, execution order, expected effects and recovery steps. Keep CI paused while resolving uncertain outcomes or gaps.
6. Once the execution order and effects are verified, record a missing, already executed version with `npx supabase migration repair VERSION --status applied --linked --workdir "$previewDir"`. Replace `VERSION` with the file’s timestamp. Skip repair for versions already recorded. [Supabase migration history](https://supabase.com/docs/reference/cli/supabase-migration-repair)
7. Check the linked migration list again and run `npx supabase db push --linked --include-all --dry-run --workdir "$previewDir"`. Confirm each reconciled file appears in remote history and has left the pending list. If any pending version precedes one already applied, return to step 5 before authorizing CI. Once the remaining files follow the verified history in order, rerun the workflow and approve its fresh digest.

Row-level `UPDATE` and `DELETE`, object storage API file deletion and project deletion need their own review. A sufficiently privileged administrator can deliberately alter the safeguards. Supabase also exempts certain platform maintenance roles from user event triggers. [PostgreSQL event triggers on Supabase](https://supabase.com/blog/event-triggers-wo-superuser)

## Reuse an already signed APK

1. Fetch the latest `origin/main`. Prepare `.github/preview-apk.json` with the following fields. Replace `sha` with the full 40-character SHA of `origin/main`, which must be the immediate parent of the release on `main`. Replace `id` with the EAS build UUID for that commit.

   ```json
   {"sha": "<40-character parent SHA>", "id": "<EAS build UUID>"}
   ```

2. **Before committing**, run the following in Bash with EAS CLI signed in. This only reads build metadata.

   ```bash
   TESTED_SHA="$(git rev-parse origin/main)" node scripts/release/preview-apk.cjs verify .github/preview-apk.json
   ```

3. Continue only if verification succeeds. The unexpired internal Preview APK must match the project, package, source and CI message. Its source must pass the [team compatibility check](#request-teams-and-rollbacks). Its `appBuildVersion` must exceed the local minimum and every other finished build's valid code for this package.
4. The pull request may change only the receipt, the Preview workflow and this guide. GitHub checks the build again and skips submission. If the receipt fails, choose an eligible APK of the required commit or leave the tracked receipt unchanged and use a normal release. Re-running a receipt-only release never creates a replacement.

## What gets released

- Preview is pinned to `udbijakeasbvoycjyghe`. A dry run checks the migration history in an isolated work directory before requesting an APK. The deployment skips seed data and role imports. Ten historical retention and signup-policy migrations have separate rollout checkpoints. Their exact filenames are listed in [preview.cjs](../scripts/release/preview.cjs). Review the rollout and dry run before changing that list.
- Functions are `account-deletion`, `android-push`, `email-verified`, `sfu-verification` and `mfa-recovery`, using the JWT settings in `supabase/config.toml`. Existing schedules, dashboard Auth configuration, worker secrets and the separately hosted password-reset page have their own rollout procedures.
- If a normal release fails partway through, fix the cause and rerun the failed jobs while that commit is still current. Migration history preserves completed migrations. The APK step resumes a pending or eligible build. A missing receipt or an expired, failed, canceled or version-rejected build requires a new submission and uses another build allowance. Check the remote counter and build allowance first. A mismatched identity stops the run. Functions can be deployed again. The install link is published in the run summary after the checks pass.

For a paired or interrupted backup email upgrade, follow the [guarded rollout steps](account-security.md#split-upgrades). Use the approved workflow plan with its transaction check.

Run the offline release checks with `node --test scripts/release/preview.test.cjs scripts/release/preview-migrations.test.cjs`. For the provider setup, see [Expo builds on CI](https://docs.expo.dev/build/building-on-ci/) and [Supabase deployment environments](https://supabase.com/docs/guides/deployment/managing-environments).
