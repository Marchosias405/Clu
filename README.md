# Clu for SFU students

<a href="https://joinclu.app/"><img align="right" src="web/landing/assets/reading-raccoon.webp" width="96" alt="See Clu’s reading raccoon on the live landing page"></a>

See what a course is like before enrolling. Clu brings student-written reviews, classmates and campus requests into one app. Android and the web pilot share accounts, messages and points through Supabase.

[Explore the project](https://joinclu.app/) · [Browse course reviews](https://clu--pilot.expo.app/courses/review-directory) · [Open the web pilot](https://clu--pilot.expo.app/) · [Android v30](#android-preview-v30) · [Manual phone tests](#manual-phone-tests)

## Inside Clu

| Course reviews | Find classmates | Campus requests |
| --- | --- | --- |
| <img src="web/landing/assets/reviews-small.webp" width="220" alt="Course review with workload, difficulty and a grade distribution chart"> | <img src="web/landing/assets/classmates-small.webp" width="220" alt="Class roster with fictional student profiles and interests"> | <img src="web/landing/assets/requests-small.webp" width="220" alt="Campus help requests with categories and point rewards"> |
| Compare student-reported grades and review counts. | Meet students in the same class and choose what to share. | Offer help, complete a request and earn points. |

Screens show sample reviews, profiles and postings.

## Changes under review after v42

- **Offer privacy.** After the [notice migration](supabase/migrations/20261227061405_offer_badge_notice.sql), offers submitted without the SFU status notice have no badge. A new offer with the notice can show the helper’s current status. A missing badge says nothing about verification.
- **Phone check.** Compare a v42 offer with one from the updated client. Check the offer list and contact, then withdraw and offer again from My offers. Confirm that a failed submission keeps the note on the same visit.
- **Team assignments.** Follow the [release and rollback checks](docs/preview-deployment.md#request-teams-and-rollbacks) to keep completion, cancellation and helper exit available while points are reserved.
- **Older clients.** The [compatibility migration](supabase/migrations/20261227064831_legacy_request_compatibility.sql) lets older offer lists act on a resubmission. Check that a stale withdrawal still fails. Older rating screens wait for both submissions. Updated screens show new individual ratings immediately and keep older private submissions hidden until both people rate.
- **Sign-in and dates.** Retry Google or Discord on web, reopen a saved session with the web clock unavailable, and check that a saved Android request still shows the day selected before the update. Older drafts use the phone’s time zone on first restore. Posted deadlines stay on Vancouver time.

## After the Preview v38 friend test

The three-person test passed on v38. The local v42 Android APK and [web pilot](https://clu--pilot.expo.app/) include the follow-up changes below. The migrations through [optional profile bios](supabase/migrations/20261227061400_optional_profile_bio.sql) are on Preview, excluding the [deferred migrations](scripts/release/preview.cjs). Physical checks are still open.

- [ ] Post a campus-free delivery with pickup and drop-off locations. Check Other, the Delivery filter and the expiry time. Confirm two helpers, replace one and verify each points reservation and transfer.
- [ ] Check a verified and an unverified poster, then pending and selected helpers. Verify the SFU badges without revealing an email or a hidden profile.
- [ ] Save a 150-character bio, reopen it on web and clear it. Check that limited previews and blocked accounts cannot see the bio.
- [ ] Open both documents from sign-in and Profile. Check the [privacy and terms review notes](docs/privacy-and-terms-review.md) before public release.

- [ ] Add a course and cancel a request action. Check that Clu shows its own dialog and that Cancel leaves the request unchanged.
- [ ] From Profile, open Delete account and use Android Back. Repeat with Keep my account. Both should return to Profile and clear the form.
- [ ] While signed in, move the phone clock ahead two hours, then one day. Reopen Clu each time and check account access, course dates and Vancouver request deadlines. Restore automatic time before testing authenticator codes.
- [ ] Offer help, withdraw and offer again with a new note. The poster should see one active offer. A stale acceptance of the withdrawn offer must fail.
- [ ] Complete the request and have only one student rate it. Refresh the other profile and check the score and count. The other student can rate independently. Older ratings submitted under the mutual-rating policy keep their original privacy terms.

## Backup email · next release

Students with two-step verification can add one independent inbox under **Profile → Two-step verification → Add backup email**. Confirm the address with the emailed code, then choose **Use my backup email** at sign-in if you can’t use the authenticator. The code gives access on one device for up to eight hours. Your usual authenticator stays on. A separate verified SFU address remains available to eligible students without a custom backup.

See [setup and recovery](docs/account-security.md#add-a-backup-email) and the [new Android and web checks](docs/account-security.md#recovery-phone-checks). These replace the older backup-authenticator tests for builds containing this change. The v30 checklist below describes that earlier build.

## Android Preview v30

[Open the web pilot](https://clu--pilot.expo.app/) · [Reset a password](https://clu--account.expo.app/udbijakeasbvoycjyghe/reset-password.html) · [Manual phone tests](#manual-phone-tests) · [Interactive checklist](docs/Clu-Pixel7-v30-checklist.html)

**Pixel 7 · Android 1.0.0 (30) · ARM64.** Install the separately distributed `Clu-Pixel7-v30.apk` over the existing app. Choose **Update** and keep the existing data. Stop if Android reports a signature conflict. The Windows tester below runs an older build.

```text
SHA-256  d407b0d33bb8c10df0053fc27b4656c61e4b07fe0235bb9cbb9df00e9fa617cc
```

The signing certificate matches v27 and v29. An Android 15 Pixel 7 emulator updated from v27 to v30, kept the app ID and original install time, and reopened the sign-in screen. Account continuity on the physical Pixel still needs **UP30**. The [Preview build workflow](docs/preview-deployment.md) uses Expo’s remote version counter and checks build history. Code 30 is reserved, so the next Android build needs 31 or higher.

### What changed in v30

- **Check your protection.** Open **Profile → Two-step verification** on Android or web to see whether your authenticator is set up, identify each entry and find the SFU backup option. Remove a specific backup with its own code. Removing the last authenticator requires a fresh code and explicit confirmation that two-step verification will turn off. [Setup and recovery](docs/account-security.md)
- **Sign in with one phone.** After normal sign-in, choose **Use my verified SFU email**. Eligible students can enter a code from their separate, previously verified SFU mailbox to use that session for up to eight hours. Staff accounts and accounts with an SFU sign-in identity are excluded. Temporary access keeps the authenticator enabled and protects password, authenticator and deletion settings.
- **Add a backup or request help.** A code sent to the Clu sign-in mailbox lets a fully authenticated device add a backup authenticator. A locked session can use it to request a support reference. Neither the reference nor that mailbox code alone unlocks Clu.
- **Correct an admin mistake.** In **Student profiles**, warn a student or suspend them for seven days with a short, nonblank note. Under **Correct a mistake**, choose **Lower warning count** or **Remove suspension**. Changing a report between **Unresolved** and **Resolved** carries no penalty. The server checks admin access and rejects stale decisions. [Admin walkthrough](docs/admin-profile-reviews.md)
- **Courses between terms.** Home and **Courses → Current Term** keep enrolled courses until the new term starts in Vancouver. A Home card opens **Classmates**. In Courses, the title opens reviews. During the break, both classmates must have joined by the final exam day and stayed enrolled. [Term and roster rules](docs/admin-course-catalog.md)

**Preview rollout.** The [break roster](supabase/migrations/20261223064000_break_classmates.sql), [backup and support](supabase/migrations/20261223074500_mfa_recovery.sql), [temporary SFU access](supabase/migrations/20261223081000_sfu_recovery.sql), [recovery timer and suspension check](supabase/migrations/20261223083000_sfu_recovery_standing.sql) and [three admin updates](docs/admin-profile-reviews.md#preview-rollout) are on Preview. The [ten deferred migrations](scripts/release/preview.cjs) remain separate. The regular SFU verification email check passed. Delivery of the **sign-in backup code** still needs independent Android and web results.

**After the v30 APK.** The PR adds screen-reader feedback for invalid SFU addresses and lets the server decide whether admins can correct a suspension when a phone clock runs ahead. The [student notice follow-up](docs/admin-profile-reviews.md#follow-up-for-suspension-notices) needs its own Preview migration approval. Check these changes on the next build. Before rolling back an admin client, [reconcile saved short-note actions](docs/admin-profile-reviews.md#before-rolling-back-an-admin-client).

## Recent improvements

- [Join Clu](https://joinclu.app/) shows the live count toward the iOS launch goal of 500 students with verified SFU email addresses.
- Join with email, Google or Discord. Confirming an SFU email used for email sign-up verifies student access. For a personal address or social sign-in, use **Profile → SFU email verification**. Each SFU address can verify one account.
- Enable **Profile → Two-step verification** to protect linked email, Google and Discord sign-ins with an authenticator. [Setup and recovery guide](docs/account-security.md)
- Reopened signup links now explain that the email may already be confirmed and when to request a new link. Password recovery supports an authenticator challenge for enrolled accounts.
- Instagram and LinkedIn are optional during setup and editing. Students who joined through Google or Discord can verify with their linked provider before confirming deletion. A saved receipt lets them check progress without submitting another deletion.
- SFU verification unlocks the one-time 100-point welcome grant and course reviews. An eligible inviter earns 50 points once the new student verifies. See **Profile → Your points** for the history.
- Students can message request posters before verifying. Classmate messaging requires SFU verification. Full classmate profiles also require both students to share their profiles. A verified badge appears on the student’s own profile and in eligible class lists.
- **Requests → Leaderboard** shows up to 50 students by total points. Names start hidden. Choose **Show my name** to share your name independently of your profile. Only SFU-verified students who share their own profile can open a shared profile and start a chat here.
- Tap a contact’s picture in a direct message to see the profile available to you. Anonymous course reviews show a major when the author has one. On wide screens, Clu’s raccoon visits the sign-in panel against the Burnaby campus skyline.

<img src="docs/images/clu-referral-banner.png" width="680" alt="Clu’s raccoon holding a 50 points banner beside the invitation to bring a friend">

## 🛠️ Project milestones

Clu began as a five-tab prototype with sample data. These milestones track its development into a shared Android and web Preview built with Expo, React Native, TypeScript and Postgres.

| Phase | What we built and verified |
| --- | --- |
| 1 · Build setup | Linked the Expo project to EAS and configured development, Preview and production build profiles. |
| 2 · Android Preview | Built and installed a signed APK so testers could run the app without a development server. |
| 3 · Backend design | Mapped the student workflows to a Postgres schema and defined who could read or change each record. [Architecture](docs/backend-plan.md) |
| 4 · Environments | Set up local Supabase and separate hosted Development and Preview projects, with typed configuration for each environment. |
| 5 · Authentication | Added email verification, session restoration and protected navigation. Verification and password reset work when the email opens on another device. |
| 6 · Student profiles | Added onboarding, editable profiles, interests, private avatars and controls for who can discover a student. |
| 7 · Courses and reviews | Imported Fall 2026 and Spring 2027 SFU offerings and connected classmates through enrolment. Students can read reviews before joining and review courses taken in earlier terms. |
| 8 · Campus requests | Students can post delivery, pickup, event and study requests with deadlines, filter the feed by category, and edit or cancel their own requests. |
| 9 · Offers and points | Accepting an offer reserves the points for one helper. Completion pays the helper, cancellation releases the reservation, and the updated app shows each new rating as soon as it is submitted. |
| 10 · Messaging | Built private realtime DMs, request-linked conversations, read receipts and unread counts. Students can open a classmate’s profile from a conversation. |
| 11 · Notifications | Connected the bell inbox and Android push to messages and offer decisions. Confirmed background DM delivery on a phone. Public requests stay in the feed by default. |
| 12 · Automated tests | Added component tests, pgTAP checks for row-level security and two-student browser tests to CI. A local run passed 59 concurrency cases, including competing offers and points transfers. [CI workflow](.github/workflows/ci.yml) |
| 13 · Accessibility and usability | Fixed large-text clipping and keyboard layouts, added loading placeholders and reduced-motion support, and separated admin actions from student controls. TalkBack testing is deferred. |
| 14 · Privacy and moderation | Students can block, report and appeal. Admins can remove content and issue warnings or suspensions with reasons. Added admin recovery, account deletion and offline privacy and terms drafts. |
| 15 · Release preparation (in progress) | Applied the Clu branding, hardened sessions, drafts and avatar storage, and built the Preview deployment workflow. Verified the signed APK against the previous release certificate. |

## 🚧 Remaining before launch

- Finish the [v30 phone tests](#manual-phone-tests). Keep conditional tests pending when the required test accounts, dates or isolated catalog are unavailable.
- Review the [Preview workflow](https://github.com/Marchosias405/Clu/actions/workflows/deploy-preview.yml), [release guide](docs/preview-deployment.md) and [database guard](docs/backend-setup.md#installing-the-scope-guard-on-a-hosted-database) before promoting changes. A future web release needs its own current [SFU delivery check](docs/preview-deployment.md#sfu-verification-before-promotion).
- Complete the separate retention and cleanup rollout, verify a hosted backup restore, configure production sign-in and mail delivery, and publish the operator name, privacy mailbox and final policies.
- Finish production credentials, internal testing, store listings, privacy disclosures, crash monitoring, support and rollback procedures. Group conversations and creator-made quests remain deferred.

## Manual phone tests

**37 checks remain for v30.** The v27 Pixel 7 run on Android 17 passed 21 checks after updating from v26, with zero failures and zero waiting. We carried forward 23 open checks and four results to match or retest, then added ten checks. That leaves **33 to test and 4 to match or retest**. No physical v30 results have been recorded.

[Open the interactive v30 checklist](docs/Clu-Pixel7-v30-checklist.html). On GitHub, select **Download raw file** and open the HTML locally. Keep it in the same browser and location to preserve progress. The optional file shortcuts use the separately supplied APK and its `.apk.sha256` file beside the HTML. Use **Show results** to copy the run summary.

Use disposable accounts you control. Record **Waiting** if you lack an account, device, fixture or term change. Keep codes, keys, QR images, addresses and support references out of the results. Count each checkbox once, even when it covers multiple IDs. For **MFA10** and **MFA10W**, record Inbox, Spam or missing separately.

### Install and set up two-step verification

- [ ] **UP30 · Update the Pixel.** Record the installed build, session, balance and history. Install v30 in place, reopen twice and check the same account, points, tabs and animations. A clean install leaves the upgrade check waiting.
- [ ] **INT · Interrupt setup.** Start setup on a disposable student. Disconnect during refresh, reconnect and retry. Private screens stay locked until refresh. A restored setup hides the QR and key and clears the code. Sign out and confirm the next login reveals no old setup.
- [ ] **LABEL26 · Enroll and paste.** Leave a chat open on device two. Enroll on device one and run TWO immediately. Sign in again, compare the masked email and authenticator label, try one wrong code and paste a fresh matching code above the keyboard.
- [ ] **TWO · Check the older session.** Send a DM and trigger an offer alert while device two awaits verification. No new private activity should appear. Verify there, repeat both events and expect each within 30 seconds without refreshing.
- [ ] **MFA13 · Check both settings screens.** On Android and web, reopen **Two-step verification**. Expect **Two-step verification is on**, the existing entry, backup and removal controls and **SFU email backup code** guidance. Cancel removal. Protection stays on and opening settings sends no email.
- [ ] **MFA4 · Reset a password.** Use Forgot Password on an enrolled test account. New password fields stay locked until the authenticator succeeds. Confirm the new password works and protection stays on.

### Sign in with an SFU email backup code

Use an enrolled student with a separate verified SFU mailbox. Retain a working authenticator. Run **MFA12** in each client before ending its temporary session.

- [ ] **MFA10 · Android.** Sign out everywhere. Sign in on the Pixel and choose **Use my verified SFU email** within 30 minutes. Enter the previously verified address. Use the newest 12-character sign-in code in that same session within ten minutes. Reopen Clu and check the correct profile and **Temporary SFU sign-in**.
- [ ] **MFA10W · Web.** Repeat in the [web pilot](https://clu--pilot.expo.app/) using a new code. Keep another login open and verify that only the requesting session unlocks.
- [ ] **MFA12 · Limits and sign-out.** In each temporary session, check ordinary use and confirm authenticator changes and account deletion stay protected. Stop before deleting anything. Sign out, reopen and verify that the original authenticator still works.
- [ ] **MFA12b · Eight-hour expiry.** Leave a separate temporary session signed in. After eight hours, reopen it. Private activity stays locked until you verify again.
- [ ] **MFA11 · Rejected attempts.** Test a mismatched mailbox and replaced, expired, reused and cross-session codes. Expect no access or ownership disclosure. Check staff and SFU sign-in accounts are excluded. Space sends over a minute apart, stay within five per hour and stop if limited.

### Backup authenticator and support

Use a separate account. These recovery codes go to its **Clu sign-in mailbox**.

- [ ] **MFA7 · Add a backup.** From a fully verified device, request a recovery code, add a second authenticator and test both labels separately. The mailbox code alone cannot sign you in.
- [ ] **MFA14 · Remove only the backup.** Cancel first and check both entries remain. Select the backup again, enter its own six-digit code and choose **Confirm removal**. Reopen settings and sign in with the original entry.
- [ ] **MFA8 · Protect enrollment.** Check wrong, expired, replaced, reused and other-account codes fail. A locked device cannot enroll. Cancel valid setup and confirm the original factor works.
- [ ] **MFA9 · Ask for support.** Sign out everywhere. After normal sign-in, use **Other recovery options → Email a recovery code** and **Get help from support → Get support reference**. Check the reference privately with an authorized reviewer. The account stays locked.

### Remove the last authenticator

Use disposable students only. Keep the authenticator entries until you have confirmed the outcome. Run **OFF** during **MFA6**.

- [ ] **MFA6 · Android.** Keep device one signed in. On the Pixel, choose **Remove authenticator**. Cancel, then try an incorrect code. Protection stays on. Use a fresh code and **Confirm and turn off**. After OFF, expect **Set up authenticator** and a new login without a second step.
- [ ] **OFF · Interrupt removal.** Disconnect just after submitting, reconnect and retry the status check. Submit again only if protection remains on. Once off, confirm a DM and offer alert arrive on device one within 30 seconds. Reverify a linked provider in Delete account and choose **Keep my account**.
- [ ] **MFA6W · Web.** On a different enrolled student, cancel removal, reload and try a wrong code. Remove the last entry with its own valid code. Reload and sign in again. An SFU code cannot authorize removal. Restore protection if keeping this account.

### Classmates and privacy

Use an unverified student U and an eligible classmate A. For break access, use students who joined by the last exam day.

- [ ] **B1 · Open Classmates as U.** Check for **Classmate** cards without profile, message, block or report actions. Reviews allow reading and prompt for verification before writing.
- [ ] **B2–3 · Try a restricted link and empty chat.** Open a saved profile link and an empty classmate-only conversation before any request contact. Expect verification and Back controls on the link. The avatar opens only the thread.

### Match or retest the v18 results

Match each of these four IDs to an original **Show results** entry or retest. The v18 run recorded 28 of 46 passes, including five in verification and rewards and four in additional checks without individual IDs. Those nine remain unidentified and may overlap later passes.

- [ ] **L9 · T2 · Return after four hours.** After A’s sharing deadline, hide A and save an unrelated edit from an older screen. With both board names visible, verify A stays hidden and both students see only name, major and points. Check Back sizing and the new hold when sharing again.
- [ ] **S2 · Check the Inbox key prompt.** On a spare login, space verification requests over a minute apart. If prompted, use the recent 32-character Inbox key. A fresh 10-character verification code is still required. Stop on a limit.
- [ ] **D1 · Navigate with TalkBack.** Check labels, badges, focus and Back through sign-in, classmates, messages and requests. Restore the original setting.
- [ ] **D2 · Tap background alerts.** Check each DM and offer alert opens the correct destination. Disable alerts, sign out and switch accounts. Expect no new alerts for the old account or leftover private data.

### Admin profile reviews

Use [Admin tools](docs/admin-profile-reviews.md) on disposable students and reports only. For A5, A6 and A10, use two existing authorized admins on separate devices. Leave them waiting if a second admin is unavailable.

- [ ] **A7 · Correct a warning.** Reject a blank note, issue one warning with a single letter and choose **Correct a mistake → Lower warning count**. Check one notice per action, the original count and unchanged points.
- [ ] **A8 · Remove a suspension.** Test direct and third-warning seven-day suspensions separately. **Remove suspension** leaves warning counts intact. Access returns only if no other suspension applies.
- [ ] **A9 · Resolve and reopen.** Move a report between **Unresolved** and **Resolved** without a note or penalty. Warn from the open report, resolve it and correct that warning there. Other actions remain intact and students have no admin controls.
- [ ] **A5 · Confirm the same second warning.** Have both admins confirm from one warning. Expect two in total, one new notice and a refresh for the stale admin. Preview the next suspension and cancel.
- [ ] **A6 · Compare simultaneous decisions.** Preview a report warning, then issue warning two from the profile. The older confirmation must require review. Repeat with two different reports. Check for no duplicate notice or suspension.
- [ ] **A10 · Correct during an appeal.** Preview an appeal decision. Have the other admin remove that warning. Try to finish the original decision and refresh. Check one correction, one notice and no second decision.

### Course catalog

- [ ] **C10 · Check unlisted reviews.** Use authorized test reviews absent from the catalog and its history. Search as author and peer, then clear the search. Only the author sees **Your unlisted reviews**. Delete one test entry on Android and verify on web, then reverse with another entry.
- [ ] **C10a · Check an older client.** On a spare device, search a retained code in an older build. Only the author sees their delete-only entries. Verify no editing, public scores or unrelated removals. Keep v30 on the Pixel.
- [ ] **FETCH · Check the Preview worker.** Confirm the deployed revision and advancing heartbeat. Use only a designated test term with weekly refresh off and no open job. Fetch, review and discard that test fetch alone.

For **C2–C4** use an [isolated disposable catalog and worker](docs/admin-course-catalog.md). Never publish these tests to shared Preview.

- [ ] **C2 · Validate settings.** Reject invalid dates, overlaps and duplicates. Save valid dates and a refresh preference and reopen to check them.
- [ ] **C3 · Review and discard.** Fetch from SFU, leave and return. Compare added, changed and missing counts with the lists. Discard and check existing offerings, enrollments and reviews stay unchanged.
- [ ] **C4 · Publish once.** Confirm unacknowledged gaps prevent approval. Approve in the disposable catalog and check each change appears once. Retain enrollments, reviews and courses missing from the fetch.

### Term change

- [ ] **ROLL26 · Observe the Spring changeover.** On January 5, 2027 in Vancouver, compare students with and without Spring courses. Keep automatic time on. Check within a minute, resume and reopen. Fall moves to Previous Terms, its roster closes and Spring becomes current. If missed, wait for the next real boundary.

### Already recorded

| Physical build | Passed IDs |
| --- | --- |
| v27 · 21 passed | UP26, L2a, L11, L5, TERM26, HOME26, ROSTER26, B5–6, L4, S3, S3b, S4, S5, L1–3, L8, L10, L6–7, T1, A4, 19, D3 |
| v21 · 5 passed | UP21, QR21, KEY21, MFA2, A3 |
| v20 · 14 passed | P1, MFA1, R2, LIVE, P4, S1, C8, A1–2, C1, MFA3, MFA5, P9, P6b, 33 |

The v18 report identified **P1, P6** (install and deletion receipt), **M6, P5, P5b, INV** (signup, social links and invite), **C7, C5–6, C9, POST** (catalog, retry and request), **P2, B4** (invited student and request contact), **PAY, R1** (10-point transfer and password reset) and **P7, P8, P10, P11** (social deletion). **33** passed again on v20. **19** passed on v27. Keep those results tied to their tested builds.

## Local web test

**C10 · Local fixture, outside the 37 manual checks.** Follow the [local Expo and Supabase setup for C10](docs/backend-setup.md#local-web-fixture-for-c10). Use the legacy review for `ZZQB 501`, a code that never appeared in the catalog or its history. The Preview APK connects to a different backend. See the [Preview release check](docs/preview-deployment.md#catalog-and-review-rollout) for that environment.
  1. In each local browser session, open **Courses → Browse course reviews**. Search for `ZZQB 501` and expect **Course not found** for both accounts.
  2. Clear both searches. Only the author should see this entry under **Your unlisted reviews**. If **Retry unlisted reviews** appears, resolve the load failure and retry before checking privacy.
  3. As the author, choose **Delete → Delete review**. Reload the directory and confirm the entry stays gone.

## 🧪 Run the tester emulator on Windows

Use an Intel or AMD 64-bit PC with Git installed and virtualization enabled. Paste both lines into **PowerShell or Command Prompt**. The tester branch launches its packaged Preview APK and needs no backend credentials. Its current APK predates the Clu branding.

```bat
git clone -c http.sslBackend=schannel --depth 1 --single-branch --branch codex/friend-preview https://github.com/Marchosias405/Clu.git Clu-test
.\Clu-test\Run-on-Windows.cmd
```

Already cloned? Run this in the tester folder.

```bat
git pull --ff-only
.\Run-on-Windows.cmd
```

## 🛠️ Develop and verify

Use Node 22.24.0 and npm. In the source checkout, run these checks.

```sh
npm ci
npm run check
node --test scripts/release/preview.test.cjs scripts/release/preview-migrations.test.cjs scripts/test-build-dependencies.cjs
```

The [CI workflow](.github/workflows/ci.yml) runs on pull requests regardless of the target branch. Before merging into `main`, update the branch, resolve review conversations and pass both required GitHub Actions checks.

- **Lint and typecheck** runs the client tests for student privacy, account isolation, sign-in, recovery and two-step verification. It checks tracked files for credentials. On PRs it also rejects newly introduced dependency vulnerabilities reported by GitHub at any severity, including development dependencies.
- **Database migrations and pgTAP** runs permission and browser tests against disposable local services. The cases include hidden profiles, private messages, blocked students, staff access and revoked sessions.

GitHub secret scanning and push protection are enabled. Dependabot opens security-fix PRs for supported alerts when a patch is available. They go through the same checks. CodeRabbit is optional. PR checks do not submit Expo builds. Preview deployment requires both jobs to pass on a push to `main` and skips CI-only and README-only changes.

For local app and database setup, follow the [backend setup guide](docs/backend-setup.md). For a hosted rollout, follow the [database guard installation and verification instructions](docs/backend-setup.md#installing-the-scope-guard-on-a-hosted-database).

Feature details are in the [course catalog](docs/spring-2027-course-catalog.md), [requests](docs/task-8-requests.md), [offers and points](docs/task-9-offers.md), and [messaging](docs/task-10-messages.md) guides. [Apache 2.0 license](LICENSE)
