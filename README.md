# Clu for SFU students

<a href="https://joinclu.app/"><img align="right" src="web/landing/assets/reading-raccoon.webp" width="96" alt="See Clu’s reading raccoon on the live landing page"></a>

See what a course is like before enrolling. Clu brings student-written reviews, classmates and campus requests into one app. Android and the web pilot share accounts, messages and points through Supabase.

[Explore the project](https://joinclu.app/) · [Browse course reviews](https://clu--pilot.expo.app/courses/review-directory) · [Open the web pilot](https://clu--pilot.expo.app/) · [Android v27](#android-preview-v27) · [Manual phone tests](#manual-phone-tests)

## Inside Clu

| Course reviews | Find classmates | Campus requests |
| --- | --- | --- |
| <img src="web/landing/assets/reviews-small.webp" width="220" alt="Course review with workload, difficulty and a grade distribution chart"> | <img src="web/landing/assets/classmates-small.webp" width="220" alt="Class roster with fictional student profiles and interests"> | <img src="web/landing/assets/requests-small.webp" width="220" alt="Campus help requests with categories and point rewards"> |
| Compare student-reported grades and review counts. | Meet students in the same class and choose what to share. | Offer help, complete a request and earn points. |

Screens show sample reviews, profiles and postings.

## Android Preview v27

[Open the web pilot](https://clu--pilot.expo.app/) · [Reset a password](https://clu--account.expo.app/udbijakeasbvoycjyghe/reset-password.html) · [Start the phone checklist](#manual-phone-tests)

**Pixel 7 test build** · `Clu-Pixel7-v27.apk` · Android version 1.0.0 (27) · ARM64. The signed APK is distributed separately. Install it over v26 and choose **Update**. The app code and signing certificate match v26. The Windows tester at the end of this page runs a much older build. See [Android build numbering](docs/preview-deployment.md#android-updates).

```text
SHA-256  24ffd0a05dee48410b2140095f2a0d8cc0e5c3be7fbe9f0f3871340e648bcd0c
```

### What changed since v19

- **Courses between terms.** Home and **Courses → Current Term** keep the last semester’s enrolled courses until the next term starts in Vancouver. Tap a Home card for **Classmates**. In Courses, tap the title for reviews or **Classmates** for the roster. During a scheduled break, both students must have joined by the final exam day and stayed enrolled. [Term and roster rules](docs/admin-course-catalog.md)
- **Authenticator setup and sign-in.** The QR code and manual setup key work on Android. The code field stays visible above the keyboard. New entries have distinct Clu labels, and the sign-in prompt shows a masked account hint. Errors distinguish mismatched codes, expired challenges, network changes and retry limits.
- **One phone, signed out everywhere.** Sign in normally, then choose **Can’t use your authenticator? → Use my verified SFU email**. An eligible student can use a separate, previously verified SFU mailbox to open that session for up to eight hours. This option excludes staff and accounts that use an SFU address to sign in. The authenticator remains required for changing a password, managing factors or deleting the account.
- **Backup and support.** A recovery code sent to the Clu sign-in mailbox lets a fully authenticated device add a backup authenticator. Without that device, the code can create a reference for an independent support review. Neither the code nor the reference unlocks the account on its own. [Account recovery steps](docs/account-security.md)
- **Web recovery and live activity.** The password reset page links to the pilot in a separate tab without passing reset details. An older session that still needs the second step should stop receiving new messages and alerts until verified.

**Preview status · December 23, 2026.** Both web links above were published and checked. The [break roster](supabase/migrations/20261223064000_break_classmates.sql), [backup and support](supabase/migrations/20261223074500_mfa_recovery.sql) and [temporary SFU access](supabase/migrations/20261223081000_sfu_recovery.sql) migrations are live with the updated recovery worker. The [ten deferred migrations](scripts/release/preview.cjs) remain separate. The regular SFU inbox delivery check passed. Recovery tests used a simulated inbox, so delivery of the new SFU sign-in code still needs a real phone check.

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
| 9 · Offers and points | Accepting an offer reserves the points for one helper. Completion pays the helper, cancellation releases the reservation, and ratings appear after both students submit. |
| 10 · Messaging | Built private realtime DMs, request-linked conversations, read receipts and unread counts. Students can open a classmate’s profile from a conversation. |
| 11 · Notifications | Connected the bell inbox and Android push to messages and offer decisions. Confirmed background DM delivery on a phone. Public requests stay in the feed by default. |
| 12 · Automated tests | Added component tests, pgTAP checks for row-level security and two-student browser tests to CI. A local run passed 59 concurrency cases, including competing offers and points transfers. [CI workflow](.github/workflows/ci.yml) |
| 13 · Accessibility and usability | Fixed large-text clipping and keyboard layouts, added loading placeholders and reduced-motion support, and separated admin actions from student controls. TalkBack testing is deferred. |
| 14 · Privacy and moderation | Students can block, report and appeal. Admins can remove content and issue warnings or suspensions with reasons. Added admin recovery, account deletion and offline privacy and terms drafts. |
| 15 · Release preparation (in progress) | Applied the Clu branding, hardened sessions, drafts and avatar storage, and built the Preview deployment workflow. Verified the signed APK against the previous release certificate. |

## 🚧 Remaining before launch

- Finish the [phone tests on v27](#manual-phone-tests). Keep conditional tests pending when the required test accounts, dates or isolated catalog are unavailable.
- Before promoting this branch, review the [follow-up suspension check for the SFU recovery timer](supabase/migrations/20261223083000_sfu_recovery_standing.sql). It is separate from the three live migrations and still pending on Preview.
- Review the [Preview workflow](https://github.com/Marchosias405/Clu/actions/workflows/deploy-preview.yml), [release guide](docs/preview-deployment.md) and [database guard](docs/backend-setup.md#installing-the-scope-guard-on-a-hosted-database) before promoting changes. A future web release needs its own current [SFU delivery check](docs/preview-deployment.md#sfu-verification-before-promotion).
- Complete the separate retention and cleanup rollout, verify a hosted backup restore, configure production sign-in and mail delivery, and publish the operator name, privacy mailbox and final policies.
- Finish production credentials, internal testing, store listings, privacy disclosures, crash monitoring, support and rollback procedures. Group conversations and creator-made quests remain deferred.

## Manual phone tests

**Run [the v26 checks](#new-v26-checks) on v27.** Keep the existing test IDs and record the installed build with each result. Then finish the [23 open checks](#open-checks-from-the-original-plan) and [match or retest 13 older results](#match-or-retest-the-v18-results). The v26 → v27 update retained app data on an Android 15 emulator. Physical Pixel 7 confirmation is still pending. Count each checkbox once, even when it covers several IDs.

| Pixel 7 record | Result |
| --- | --- |
| v20 | 14 passed — P1, MFA1, R2, LIVE, P4, S1, C8, A1–2, C1, MFA3, MFA5, P9, P6b, 33 |
| v21 | 5 passed, 0 failed, 0 waiting — **MFA2** cancel and enroll, **A3** one warning, plus three update checks **UP21** install over the previous build, **QR21** QR and manual key, **KEY21** paste with the keyboard open |
| Original 52 cards | 16 confirmed across v20–21, 23 open and 13 to match or retest. The three v21 update checks are separate. |
| v18 history | 28 of 46 passed at the time. Nine passes were reported only as totals. None has been matched to a specific card since. |
| New v26 coverage | 12 additional checks for the current build, courses and account recovery. They are outside the original 52. |

**Test safely.** Use accounts and mailboxes you control. Record the ID, build, device, Android version and result. For email, note Inbox or Spam. Keep email addresses, codes, keys, QR images, support references, receipts and reset links out of public reports. Use disposable students for account changes and keep a working authenticator and a private backup. Leave the sole administrator’s sign-in and role alone.

- **A** is the verified request poster. **B** is the invited student. **U** is an unverified student, who can be B before verification. **C** is another verified student with profile sharing enabled.
- Start **L2a → L11 → L5** early so the four-hour timer can run during other tests. Finish **B1**, **B2–3** and **B5–6** before verifying U. For classmate tests during the break, use students already eligible for that roster or wait for an active term.
- Run **INT** during setup and **TWO** as soon as enrollment finishes. Test recovery before removing any factors. Use a separate one-factor account for **MFA6** and **OFF** if you keep a backup authenticator.

### New v26 checks

- [ ] **UP26 · Install or update.** Note your version, profile, balance and points history. Install the signed v27 APK over v26 where possible. Choose **Update** and keep the existing installation. Stop on a signature mismatch. Reopen twice and check the session, navigation, animations and history. Record a clean install separately.
- [ ] **TERM26 · Between semesters.** Compare Home and Current Term after exams. Still-enrolled courses stay visible, completed courses remain under Previous Terms, future courses stay upcoming and courses you left are absent.
- [ ] **HOME26 · Destination.** Tap an eligible Home course and check the correct Classmates roster opens. Go back. In Courses, check the same course’s title opens reviews and its Classmates button opens the roster.
- [ ] **ROSTER26 · Break cutoff.** Compare two eligible classmates with a separate late enrollee or rejoiner. Both students must have enrolled by the last exam day and stayed enrolled. A late student can neither open the roster nor appear in it. Verify sharing, verification, blocks and suspensions still restrict profiles and messages.
- [ ] **ROLL26 · New term.** At the next Vancouver term start (January 5, 2027 for Spring), leave a tab open and check again within a minute, then background and resume. Old courses move to Previous Terms and the break roster closes, even for a student with no new enrolment. Check a newly enrolled student’s upcoming courses move to Current Term.
- [ ] **LABEL26 · Match the account.** Enroll on a disposable account. Compare the new Clu label across QR, manual setup and sign-in. Confirm the masked login hint identifies the correct account. Try one wrong code, then paste a fresh matching code with the keyboard open. Expect clear guidance, a visible input and successful sign-in. Older entries should still work.

#### Recovery on Android and web

Use the [step-by-step recovery guide](docs/account-security.md). The six-digit authenticator code, 10-character student verification code and 12-character recovery codes have different purposes.

- [ ] **MFA10 · One phone.** Use a non-SFU login with an authenticator and an independently verified SFU mailbox. Sign out everywhere. Within 30 minutes of signing back in, choose **Can’t use your authenticator? → Use my verified SFU email**. Request one code, check Inbox and Spam and paste it into the same session within 10 minutes. Verify profile access after reopening and **Temporary SFU sign-in** under Two-step verification. Repeat separately on web. Another login should stay locked.
- [ ] **MFA11 · Reject invalid recovery.** Try a different controlled SFU address and compare the generic response. Only the verified mailbox should receive a code. Try a replaced, expired, reused and cross-session code. Confirm an SFU sign-in identity and a test staff account cannot use this route. Stop if rate limited.
- [ ] **MFA12 · Limits and expiry.** During temporary access, confirm factor changes, password changes and deletion remain protected. Open recovery help from the [reset page](https://clu--account.expo.app/udbijakeasbvoycjyghe/reset-password.html). The pilot should open in a clean tab without reset details. Check one session ends on sign-out and another locks after eight hours, including after resuming. The original authenticator should still work.
- [ ] **MFA7 · Backup device.** From a locked login choose **Email a recovery code**. On a device already signed in with both steps, open **Profile → Two-step verification → Add a backup authenticator**. Verify the email code, finish enrollment and use the new label on the locked phone. Confirm both authenticators still work.
- [ ] **MFA8 · Backup safeguards.** Try incorrect, expired, replaced and reused login-mailbox codes. A different account or signed-out device must not start setup. Cancel a pending backup and confirm the original factor still works.
- [ ] **MFA9 · No trusted device.** Choose **I have no signed-in device** and use the sign-in mailbox code to get a support reference. With an authorized operator, check it matches only that disposable account. The login stays locked and the authenticator stays enrolled.

### Open checks from the original plan

#### Authenticator lifecycle

- [ ] **INT · Interrupted setup.** Disconnect during session refresh before confirming setup. Reconnect and tap **Retry**. Private screens stay locked until recovery. In the same session, the QR and key stay concealed and the code clears. A fresh login cannot reveal the previous setup.
- [ ] **TWO · Old session.** Leave a chat open on device two before enrolling on device one. Send a new DM and trigger a bell event from another test student. Device two receives neither while locked. Enter a valid authenticator code there, then repeat. Both updates should arrive within 30 seconds without refreshing.
- [ ] **MFA4 · Password reset.** Request a new reset email and open the reset page on the phone. The email code alone must leave the password form locked. Verify with the authenticator, set a new password and confirm the next login still requires two steps.
- [ ] **MFA6 · Last factor.** Keep device one signed in. On device two try **Turn off two-step verification** with an incorrect code, then a fresh valid one. Protection stays on after the error. Complete **OFF** before signing out, then confirm the next login no longer asks for that factor.
- [ ] **OFF · Interrupted removal.** Interrupt connectivity immediately after submitting removal. Reconnect and retry the status check. Cancel cannot restore an outdated enabled state. Once removal is confirmed, send a DM and trigger a bell event. Both arrive on device one within 30 seconds. Reverify the provider and choose **Keep my account** without a removed-factor prompt.

#### Leaderboard

Use **Requests → Leaderboard** with A in the top 50. Refresh the other account after each change.

- [ ] **L2a · Hidden profile.** With A’s profile hidden, choose **Show my name**. U should see name, major and points. Save **Keep my identity private**. U should see **Anonymous User** above the major, with points. Neither card opens a profile or chat.
- [ ] **L11 · Privacy preview.** Leave A anonymous. Change A’s name and enable **Show me to other students** on another device. Note the earliest hide time. Refresh on the first phone, preview **Show my name** and close without saving. Check the updated name, cleared hidden-profile warning and unchanged anonymous choice.
- [ ] **L5 · Four-hour hold.** Reopen A’s profile. Try hiding immediately and then save **Show my name** on the board. Hiding remains blocked until the original deadline. U still sees only name, major and points.
- [ ] **L10 · Force-stop.** Immediately after **Save preference**, force-stop Clu. Reopen, refresh twice and compare the saved privacy setting with another student’s view. Restore anonymous mode. Profile sharing and the timer must stay unchanged.

#### Before verifying B

- [ ] **B1 · Restricted class list.** As U, open A’s exact class. Cards say **Classmate** without full profiles, messages, block or report actions. Reviews are readable. Writing one requires verification.
- [ ] **B2–3 · Restricted links and empty chats.** Before request contact, try a saved profile link and the avatar of an empty classmate-only thread. Expect **Check SFU verification** and **Go Back** without safety actions. The avatar opens only the thread. Mark waiting if there is no suitable thread.
- [ ] **B5–6 · Inbox and blocking.** Message A via a request. Reopen Messages. The avatar opens limited contact and the row opens chat. Block A with the shield, check neither screen opens the profile, then unblock under **Profile → Blocked students**. Contact alone earns no referral.

#### Admin profile reviews

Use the [moderation guide](docs/admin-profile-reviews.md) with disposable accounts and existing authorized staff. Use separate targets for suspensions. **A5, A6 and D3** require two authorized reviewers. Leave those pending if only one is available.

- [ ] **A4 · Direct suspension.** Suspend a visible test student for seven days with a reason. Check access is blocked, the reason and end date appear, and the student disappears from a refreshed roster. Appeal as the student. Overturn it in **Review appeals** and verify access and previous visibility return.
- [ ] **19 · Third warning.** On a different test account with two warnings, review the seven-day consequence and issue warning three. Appeal and overturn it. Expect two warnings, one **Warning overturned** notice, unchanged points and restored access unless a separate suspension applies.
- [ ] **A5 · Same second warning.** Have both admins confirm a second warning from the same starting state. Only one new notice and two total warnings should remain, with no suspension. The stale reviewer must reload. Preview the seven-day consequence of a third warning, then cancel.
- [ ] **A6 · Report versus profile.** While an admin reviews a second warning on an escalated report, have another issue it directly. Confirm the stale decision. Expect a conflict, no extra notice and no suspension. Choose **Review latest report**, preview the third warning and cancel. Repeat with two reports on another disposable student.
- [ ] **D3 · Same case.** Decide a test report and then an appeal concurrently. Only one final decision should persist per case. Check access respects current roles and private evidence stays restricted.

#### Course catalog

Use separate disposable reviews whose codes never appeared in the catalog or its history. Follow [private review deletion](docs/preview-deployment.md#verify-private-review-deletion). Keep the [local web fixture](#local-web-test) off Preview.

- [ ] **C10 · Current Android and web.** Search the exact code as author and peer. Expect **Course not found**. Clear the search. Only the author should see **Your unlisted reviews**. Delete one test entry on Android and check web, then reverse with a second entry. **Retry unlisted reviews** indicates a load failure.
- [ ] **C10a · Older Android.** On a spare device with a build predating the owner list, search part of another retained code. Only the author sees **Your unlisted reviews · Delete only** and their own entries. Check no public scores or edits are available. Delete one test review and verify other terms remain intact.
- [ ] **FETCH · Preview worker.** Confirm the [deployed worker revision](docs/preview-deployment.md#update-the-catalog-worker) and advancing heartbeat. Use only a designated test term with weekly refresh off and no open job. Select **Fetch from SFU**, wait for **Ready for review** and discard only that fetch. Otherwise leave FETCH pending.

**C2–4 require an isolated [disposable catalog and worker](docs/admin-course-catalog.md#run-the-backend).** Keep these writes off the shared Preview catalog.

- [ ] **C2 · Semester settings.** Weekly refresh starts off. Reversed dates, overlap and duplicates fail. Save an announced semester with official dates, change the refresh setting and verify both persist after reopening.
- [ ] **C3 · Review and discard.** Fetch, leave the screen and return. Refresh status and compare counts with added, changed and missing offerings across pages. Retry a failed fetch if needed. Discard the test fetch and verify published courses, enrolments and reviews remain unchanged.
- [ ] **C4 · Publish.** Review a fresh fetch. Gaps must block approval until acknowledged. Approve once. Reopen **Courses → Add a Course** as a student. Check term, campus, units and title. Existing enrolments, reviews and courses missing from the fetch must remain accessible.

### Match or retest the v18 results

If the old browser still has **Show results**, match the original IDs before repeating anything. Otherwise run all 13 below. Don’t subtract nine from this list. Some of the unidentified passes may overlap later confirmations.

#### SFU verification and rewards

Section 6 had **5 of 6** passes. The report didn’t identify which card was left. Use histories for accounts that already completed a transfer.

- [ ] **S3 · Verify B once.** Use B’s own unused SFU mailbox. Enter the 10-character code within ten minutes. Check for a badge, one +100 welcome credit and an unchanged personal login email.
- [ ] **S3b · Both histories.** Refresh both after reopening. Before any transfer, B should have 100 and A 150, with exactly one +50 referral.
- [ ] **S4 · Shared classmate profiles.** As verified, sharing classmates, check badges and send a message. Chat and inbox avatars should open full profiles with **Block** and **Report student**. Leave the report unsent.
- [ ] **S5 · Anonymous review.** A peer sees **Anonymous student** and the author’s major, without name or photo. When no major is set, omit it.
- [ ] **L1–3 · Top 50.** Check descending total points including reservations, the visibility rules below, badges, no self-message, reuse of the same chat, and reduced motion.
- [ ] **L8 · Switch apps.** Switch away immediately after each privacy save without force-stopping. Return and compare both accounts after refreshing. Sharing and the four-hour deadline stay unchanged.

| A’s leaderboard choice | A’s profile | U sees | Verified, sharing C sees |
| --- | --- | --- | --- |
| Keep my identity private | Either | Anonymous User, major and points | Anonymous User, major and points |
| Show my name | Hidden | Name, major and points | Name, major and points |
| Show my name | Visible | Name, major and points | A tappable card with profile, year, interests and **Message** |

#### Additional checks

Section 8 had **4 of 12** passes. Five cards in that group now have named v20 passes (P4, S1, C8, P6b and 33). Match or retest these seven.

- [ ] **L4 · Leaderboard-only chat.** As C, message a named, sharing unverified student with no prior request contact. The recipient can read but cannot reply until verified. A separate request chat still works.
- [ ] **L6–7 · Stale profile and save.** Make A anonymous before C taps **Message**. Check stale contact is blocked, saving an old privacy form prompts refresh, and blocking in either direction hides identity. Undo test blocks and switch accounts. No previous rank or photo should remain.
- [ ] **T1 · Reciprocal blocks.** Use two verified, sharing students without prior contact. Block both ways via a saved link. Removing one block leaves the other active. Check lookup retry and remove the remaining block without reporting.
- [ ] **L9 · T2 · After four hours.** Leave Edit profile open on device two. Hide A on device one, then save an unrelated name edit on device two. A stays hidden. With names shown, both sides see only name, major and points. Check **Go Back** width and a fresh timer on sharing again.
- [ ] **S2 · Inbox key.** Use a spare login and mailbox. Space requests over a minute apart. If prompted on the third request, use the 32-character Inbox key from the past hour. A fresh verification code is still required. Stop if throttled.
- [ ] **D1 · TalkBack.** Check control names, verification status and focus after navigating back through sign-in, classmates, messages and requests.
- [ ] **D2 · Background alerts.** On two devices, tap DM and offer notifications and check their destinations. Disable alerts, sign out and switch accounts. Old alerts should stop.

### Already recorded

The v18 report identified **P1, P6** (install and deletion receipt), **M6, P5, P5b, INV** (signup, social links and invite), **C7, C5–6, C9, POST** (catalog, retry and request), **P2, B4** (invited student and request contact), **PAY, R1** (10-point transfer and password reset) and **P7, P8, P10, P11** (social deletion). **33** passed again on v20. **19** remains open. Keep those results tied to their tested builds.

## Local web test

- [ ] **C10 · Retained reviews.** Follow the [local Expo and Supabase setup for C10](docs/backend-setup.md#local-web-fixture-for-c10). Use the legacy review for `ZZQB 501`, a code that never appeared in the catalog or its history. The Preview APK connects to a different backend. See the [Preview release check](docs/preview-deployment.md#catalog-and-review-rollout) for that environment.
  1. In each local browser session, open **Courses → Browse course reviews**. Search for `ZZQB 501` and expect **Course not found** for both accounts.
  2. Clear both searches. Only the author should see this entry under **Your unlisted reviews**. If **Retry unlisted reviews** appears, resolve the load failure and retry before checking privacy.
  3. As the author, choose **Delete → Delete review**. Reload the directory and confirm the entry stays gone.

## 🧪 Run the tester emulator on Windows

Use an Intel or AMD 64-bit PC with Git installed and virtualization enabled. Paste both lines into **PowerShell or Command Prompt**. The tester branch launches its packaged Preview APK and needs no backend credentials. Its current APK predates the Clu branding.

```bat
git clone -c http.sslBackend=schannel --depth 1 --single-branch --branch codex/friend-preview https://github.com/Marchosias405/Clu.git Clu-test
.\Clu-test\Run-on-Windows.cmd
```

Already cloned? From inside the tester folder, run:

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

Open a pull request from a feature branch against `main`. Keep the branch up to date, pass **Lint and typecheck**, and resolve review conversations before merging. CodeRabbit is optional. When reviewing changes, pay particular attention to authentication, permissions, points transactions and data deletion.

Check **Database migrations and pgTAP** as well. It runs the database and browser tests. Preview deployment requires both CI jobs to pass on `main`.

For local app and database setup, follow the [backend setup guide](docs/backend-setup.md). For a hosted rollout, follow the [database guard installation and verification instructions](docs/backend-setup.md#installing-the-scope-guard-on-a-hosted-database).

Feature details are in the [course catalog](docs/spring-2027-course-catalog.md), [requests](docs/task-8-requests.md), [offers and points](docs/task-9-offers.md), and [messaging](docs/task-10-messages.md) guides. [Apache 2.0 license](LICENSE)
