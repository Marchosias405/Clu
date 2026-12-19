# Clu for SFU students

<a href="https://joinclu.app/"><img align="right" src="web/landing/assets/reading-raccoon.webp" width="96" alt="See Clu’s reading raccoon on the live landing page"></a>

See what a course is like before enrolling. Clu brings student-written reviews, classmates and campus requests into one app. Android and the web pilot share accounts, messages and points through Supabase.

[Explore the project](https://joinclu.app/) · [Browse course reviews](https://clu--pilot.expo.app/courses/review-directory) · [Open the web pilot](https://clu--pilot.expo.app/) · [Manual phone tests](#manual-phone-tests)

## Inside Clu

| Course reviews | Find classmates | Campus requests |
| --- | --- | --- |
| <img src="web/landing/assets/reviews-small.webp" width="220" alt="Course review with workload, difficulty and a grade distribution chart"> | <img src="web/landing/assets/classmates-small.webp" width="220" alt="Class roster with fictional student profiles and interests"> | <img src="web/landing/assets/requests-small.webp" width="220" alt="Campus help requests with categories and point rewards"> |
| Compare student-reported grades and review counts. | Meet students in the same class and choose what to share. | Offer help, complete a request and earn points. |

Screens show sample reviews, profiles and postings.

## Recent improvements

- [Join Clu](https://joinclu.app/) shows the live count toward the iOS launch goal of 500 students with verified SFU email addresses.
- Join with email, Google or Discord. Confirming an SFU email used for email sign-up verifies student access. For a personal address or social sign-in, use **Profile → SFU email verification**. Each SFU address can verify one account.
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

- **Android Preview v15.** Complete the [remaining phone tests](#manual-phone-tests), including [student course search](#student-course-search), [leaderboard privacy](#leaderboard), [admin profile reviews](#admin-profile-reviews) and [catalog administration](#course-catalog). See the [Preview workflow](https://github.com/Marchosias405/Clu/actions/workflows/deploy-preview.yml) and [release guide](docs/preview-deployment.md).
- **Privacy and production readiness.** Retention holds and cleanup passed local tests, including preserving held evidence after account deletion. Deploy the schedules and deferred migrations, verify a hosted backup restore, configure the production sign-in providers and SFU verification mail delivery, and publish the operator name, privacy mailbox and final policies.
- **Phases 16–17 · Store submission and operations (planned).** Finish production credentials and internal testing, submit the store listings and privacy disclosures, and set up crash monitoring, support and rollback procedures.

## Manual phone tests

### Android Preview v15

Use **Clu-Preview-v15.apk** (version code **15**). For P1, note your session and points on v14 before choosing **Update**. If Android reports a signature mismatch, stop and record the installed version before uninstalling anything. The Windows tester below uses a much older build.

The local v15 APK’s SHA-256 is `4dc130a4ae458ce284c373e12d2583a9b1309b713547bbda07218da69d00ff2b`.

**Already verified on December 18, 2026.** The signed APK upgraded v14 in place on an Android 15 Pixel 7 emulator. Two cold starts showed email, Google and Discord sign-in. Preview’s review lookup rejected unlisted codes and still recognized current and archived courses. Physical phone results and actual sign-ins remain open.

Use only test accounts and mailboxes you control. Record the check ID, phone model, Android version, build and result. Keep email addresses, codes, reset links, profile photos and other personal details out of public reports.

| Test account | Starting state |
| --- | --- |
| A | SFU-verified, sharing a profile with a major, in a current course, has posted a request and can share an invite. |
| B | Fresh personal-email account using A’s invite. Confirm the sign-in email, join A’s course and leave SFU verification pending. |
| C | Another SFU-verified student who shares their profile. Use a second device for the live privacy checks. |

Run [sign-in](#install-and-sign-in) and [course search](#student-course-search) first. Finish [restricted access](#before-verifying-b) and [leaderboard privacy](#leaderboard) before verifying B. The [SFU mailbox](#sfu-verification-and-rewards) and [password reset](#email-recovery-on-the-phone) checks can wait for email access. Use separate staff and student fixtures for [admin reviews](#admin-profile-reviews) and [catalog changes](#course-catalog).

### Install and sign in

- [ ] **P1 · Update and launch.** On v14, note the signed-in account and points history. Update to v15, open Clu without a development server, force-close it and reopen. Check the session, balance and history survive. Switch tabs and check navigation and mascot animations.
- [ ] **M6 · Sign-in and setup.** Try signing in before confirming a fresh email. Check Clu offers verification recovery and ordinary sign-in has no permanent verification shortcut. After confirmation, check the space between **Continue** and **Delete account** on profile setup. Leave the account intact.
- [ ] **P2 · Email confirmation.** Open the latest confirmation email on the phone. The page should identify Clu and direct you back to sign in. Finish onboarding with a personal email and confirm the balance starts at zero.
- [ ] **P3 · Google and Discord.** Cancel each provider once, retry and confirm the browser returns to Clu. With the same confirmed email as an existing account, check the same profile, balance and messages appear. A new provider account should reach onboarding. Check email sign-in still works.
- [ ] **P4 · Invite isolation.** Leave one social sign-up incomplete, then start another with a different invite. Restart Clu during the handoff. Only the latest invite should reach its own setup screen. Check that an older callback cannot claim it. See also the separate [two-tab browser test](docs/social-sign-in.md).

### Student course search

Use A for these checks. Preview has the [catalog-only review migration](supabase/migrations/20261218191747_require_catalog_course_for_reviews.sql). These checks do not require a catalog refresh.

- [ ] **C5 · Missing courses.** Search for `ZZXY 223W` and `zzxy223w` in **Courses → Add a Course** and **Browse course reviews**. Try an unmatched title too. Expect **Course not found** with no option to add, open or review the missing course. Switch quickly from a real code to a miss and confirm late results do not reappear.
- [ ] **C6 · My courses.** In **Search your courses**, repeat the miss under **Current Term**, **Upcoming** and **Previous Terms**. The message should refer to that list. Clear the search and check your original courses return.
- [ ] **C7 · Listed courses.** Find an active course by code and part of its title. Check the term, campus and units in the confirmation. Cancel once, then add it and check it appears only once. In reviews, open `CMPT 120` and a listed historical course. Check that reading reviews never enrolls you.
- [ ] **C8 · Direct link.** While signed in, open [a direct link to an unlisted course](https://clu--pilot.expo.app/courses/reviews?code=ZZXY%20223W) on the phone. Expect **Course not found** and no review editor. Confirm the code still has no directory entry.
- [ ] **C9 · Connection failure.** With the search screen open, go offline and enter another query. Expect a loading error instead of a missing course. Reconnect and use **Retry course search** in Add or **Try again** in reviews. Confirm only the latest query appears.

### Before verifying B

- [ ] **B1 · Restricted class list.** B’s profile says **SFU email not verified**. In **Courses → Classmates**, cards say **Classmate** and offer no **View Profile**, **Message**, **Block** or **Report student**. B can read reviews but cannot publish one.
- [ ] **B2 · Restricted profile link.** Open A’s saved student profile link as B. Expect **Check SFU verification** and **Go Back**, with no block or report actions. Repeat as a verified student with a hidden profile. Check the hidden-profile notice and that **Go Back** matches the other buttons’ width.
- [ ] **B3 · Inbox actions.** On an unverified account with an empty classmate thread, tap the avatar. The conversation should open without a profile option. Do this before using the same contact for a request.
- [ ] **B4 · Request chat.** Before making an offer, message A from **Requests** as B. Leave an unsent draft. Tap A’s avatar or name in the chat header. Expect **Request contact** without private details or social links. Go back and check the draft is intact.
- [ ] **B5 · Inbox navigation.** Reopen Clu. In **Messages**, tap A’s initials to open the limited contact view. Tap the rest of the row to open the conversation.
- [ ] **B6 · Conversation safety.** Use the chat shield to block A. Neither the chat nor inbox should open A’s profile while blocked. Unblock A under **Profile → Blocked students**.

### Leaderboard

Open **Requests → Leaderboard** with A in the top 50. Refresh after each change. B is still unverified. C is verified and sharing. Test C’s visible-profile cases before hiding C’s profile.

| A’s leaderboard choice | A’s profile | What B sees before verification | What C sees |
| --- | --- | --- | --- |
| Keep my identity private | Hidden or visible | Anonymous User, major and points | Anonymous User, major and points |
| Show my name | Hidden | Name, major and points | Name, major and points |
| Show my name | Visible | Name, major and points | A tappable card with A’s profile and **Message** |

- [ ] **L1 · Rankings.** Compare your points with **Profile → Your points**, including reserved points. Check the order from highest to lowest, with at most 50 students. If ranked, tap **Your rank**. Check the raccoon and background animation, then enable reduced motion and reopen. The board should stay usable without looping animation.
- [ ] **L2 · Privacy.** Check every row above, including both profile settings for a private card. A new card should start anonymous. Restricted cards have no photo, badge, profile link or chat action.
- [ ] **L3 · Profile and chat.** As a verified student sharing your profile, tap another fully visible card. Check name, major, points, year, interests and any verified badge. Send a test message, reopen the card and confirm it opens the same thread. Your own card should never offer **Message**.
- [ ] **L4 · Sender verification.** As C, start a new leaderboard chat with an opted-in unverified student who shares their profile and has no request chat with C. Check that they can read it but cannot reply before verifying. Confirm B can still message A about a request.
- [ ] **L5 · Separate settings.** Change leaderboard privacy in both directions. Reopen Clu and check that profile sharing and its four-hour deadline stayed unchanged. Change profile visibility when eligible and check that the saved leaderboard choice persists.
- [ ] **L6 · Stale access.** Open A’s shared card as C. Make A anonymous before C taps **Message**. Check the board refreshes and no chat opens, even with an existing thread. Repeat with the list still open and tap the old card. Check that blocking either way also hides A’s identity from C and disables contact from the board. Undo the test block.
- [ ] **L7 · Device changes.** Save an unchanged private choice and confirm it stays private. Reopen Privacy, then select **Show my name** for the same account on another device. On the first device, tap **Save preference** without changing anything. Expect a refresh prompt. Tap **Try again** and check the new setting before restoring privacy. Switch accounts and confirm the previous rank, photo and open profile have cleared.
- [ ] **L8 · Interrupted save.** On a test account, choose **Show my name**, tap **Save preference** and immediately switch away from Clu. Return and open **Privacy** as soon as it’s available. Check that the saved choice matches what another student sees. Repeat with **Keep my identity private**.
- [ ] **L9 · Hidden viewer.** Once C’s cooldown allows it, hide C’s profile. C should now see the same limited cards as B. Restore sharing after the test and confirm the four-hour timer starts.

**After PR #48’s fixes reach Preview and a newer build is available**

- [ ] **L10 · Cold restart.** Repeat L8, this time force-stopping Clu immediately after tapping **Save preference**. Reopen and refresh. Confirm the preference agrees with another student’s view and stays consistent after a second refresh. Restore anonymous mode.
- [ ] **L11 · Privacy preview.** Change your test name and enable profile sharing on another device. Refresh the board on the first phone, open **Leaderboard privacy** and select **Show my name**. Check the new name appears and the hidden-profile warning clears. Close without saving and confirm your leaderboard choice stayed unchanged.

### SFU verification and rewards

Use separate unverified logins for S1 and S2 so B can finish the invite test. Use only SFU mailboxes you control. If a mailbox receives nothing, leave that check open.

- [ ] **S1 · Mailbox privacy.** With an unverified test login, request a code for an SFU mailbox you control that is already linked to another test account. Expect the same inbox prompt as for a fresh address. Only the correct code should show the in-use message. Confirm the login remains unverified and no points are granted.
- [ ] **S2 · Inbox recovery.** On an unverified test account use your own SFU test mailbox. Request a code twice, waiting over a minute between requests. Wait another minute, then request again. At the prompt, paste the 32-character **Inbox key** from an email sent to that address within the last hour. Check that you still need the new 10-character code. Never share either value.
- [ ] **S3 · SFU mailbox and rewards.** Use an unused SFU test mailbox you control to verify B. Check the badge, B’s single +100 and eligible A’s single +50 in points history. Reopen both accounts and verify neither reward repeats. Repeat with a fresh social sign-up and another unused SFU mailbox if available. Check no reward is credited before verification.
- [ ] **S4 · Full profiles and badges.** With both accounts verified and sharing, check the badges on **Profile** and the class list. Send a classmate message. Tap the picture in the chat and in the inbox. The full profile should open with **Block** and **Report student**. Don’t submit a report.
- [ ] **S5 · Anonymous reviews.** As the other student, read a new review and an older one. Expect **Anonymous student · Computing Science** or the author’s current major, without a name or photo. An author without a major should show just **Anonymous student**.

### Email recovery on the phone

Use an account whose **sign-in email** is an SFU address. An SFU address added only for student verification is a different case.

- [ ] **R1 · SFU delivery and reset.** Choose **Forgot password?**, check delivery to the SFU mailbox, open the [Preview recovery page](https://clu--account.expo.app/udbijakeasbvoycjyghe/reset-password.html) from the email, use the newest code and set a password. If the page says **Password saved**, use **Retry sign-out**. Once it says **Password updated**, return to Clu and sign in with the new password.
- [ ] **R2 · Expired or reused code.** Re-enter the same email and used code. Check for an invalid, expired or already-used warning and directions to request another code. The password fields must stay hidden.
- [ ] **R3 · Legacy link, if available.** Open a previously used or expired reset link from before the switch to codes. Tap **Continue to password reset** if prompted. Expect a clear warning and no usable password form.

### Safety and additional devices

- [ ] **T1 · Reciprocal safety.** With two sharing, verified test accounts that have never interacted, block one from the other. On the receiving account open the saved profile link. The profile should stay hidden. Check that a failed lookup can be retried, that reporting is available without submitting a report, and that a block back survives the first student unblocking.
- [ ] **T2 · Sharing across devices.** Leave an older edit screen open on another device. Hide a previously visible profile with no active hold. Save a name edit on the other device. The profile should stay hidden. Opt into sharing on v15. Reopen Clu and confirm hiding is blocked until the same four-hour deadline.
- [ ] **D1 · Android TalkBack.** Navigate sign-in, classmates, messages and a request. Check that buttons and verification status are announced clearly and Back restores focus.
- [ ] **D2 · Notification pilot.** Use distinct accounts on multiple devices. With the recipient in the background, send a DM and respond to an offer. Check delivery and tap targets. Disable the relevant preference, then sign out and switch accounts. Confirm the old account’s notifications stop.
- [ ] **D3 · Multiple admins.** With existing authorized test staff, try concurrent report and appeal decisions on disposable cases. Check that only one final decision sticks, role changes take effect and private evidence stays restricted. Do not grant extra roles for this test.

### Admin profile reviews

Use **Profile → Admin tools → Student profiles** with existing authorized staff and disposable student accounts. Use separate accounts for the automatic and direct suspension checks. See the [admin profile guide](docs/admin-profile-reviews.md) and [Preview migration](supabase/migrations/20261218163924_admin_student_profiles.sql).

- [ ] **A1 · Access.** Confirm an admin can open the directory. Check that students and moderators have no entry and cannot open the directory or action screen from a saved link.
- [ ] **A2 · Privacy.** Search by part of a hidden student’s display name. Check their current photo, major, year, campus, interests, verification status and shared links. Confirm private links, sign-in email, messages, staff and deleted accounts stay out. Switch accounts and check that no profile data carries over.
- [ ] **A3 · Warning.** Edit the student’s profile from another device after the admin opens it. A stale action should require a refresh. Match the short account ID, enter a reason of at least 10 characters, then choose **Review action → Keep editing**. Check no notice was sent. Confirm once and check that the same decision appears once in the bell inbox and in **Account decisions & appeals**, with the exact reason.
- [ ] **A4 · Direct suspension.** Confirm a seven-day suspension with a reason for a disposable account with a visible profile. Reopen as that student. Check ordinary access is blocked, the reason and end date appear and an appeal can be submitted. Check the student disappears from a refreshed roster. Overturn the suspension and confirm access and the previous visibility return.
- [ ] **19 · Overturn a warning.** Use a test account automatically suspended by a third warning. Appeal the warning. In **Review appeals**, have an admin overturn it. Check the count falls from three to two with one **Warning overturned** notice. Access should return unless a separate suspension applies. Points must stay unchanged.

- [ ] **A5 · Concurrent warnings (updated build only).** After the [warning confirmation migration](supabase/migrations/20261218220400_direct_warning_confirmation.sql), have two admins open the same disposable student with one warning. Both confirm a second warning. Expect one new notice, two warnings total and no suspension. The other admin must reload. Check the next warning shows the seven-day suspension before confirming, then cancel.
- [ ] **A6 · Warnings from reports (updated build only).** After the [report warning migration](supabase/migrations/20261218220500_report_warning_confirmation.sql), open an escalated report for a disposable student with one warning. Choose **Issue a warning → Review admin action**. Have another admin issue a second warning from the student's profile. Confirm the open report action. Expect a conflict, two total warnings and no suspension. Choose **Review latest report**. Preview the next warning, check the seven-day suspension is explicit and cancel. Repeat with two different reports for the same student on fresh fixtures.

### Course catalog

Open **Profile → Admin tools → Course catalog**. Preview has the [catalog migration](supabase/migrations/20261218174148_admin_course_catalog.sql) and a configured worker. Use a disposable environment with its own worker for C2–C4. Leave real pending imports untouched. See the [operator guide](docs/admin-course-catalog.md) and [student searches C5–C9](#student-course-search).

- [ ] **C1 · Access and worker.** Confirm an admin can open the catalog and **Last worker check** advances on refresh. A student and moderator should have no menu entry or access through a direct link to `/moderation/catalog`.
- [ ] **C2 · Semester.** Check **Weekly refresh** starts off. Try reversed dates, an overlap and a duplicate semester. All should fail. Save an announced semester with official dates, change the refresh setting and reopen to check that both persist.
- [ ] **C3 · Review and discard.** Choose **Fetch from SFU**, leave Clu and return. Refresh the status. Compare counts and pages of added, changed and missing offerings. If a fetch fails, try **Retry fetch**. Discard a test fetch. Check course details, enrolments and reviews stay unchanged.
- [ ] **C4 · Publish.** Review a fresh test fetch. If it has gaps, check **Confirm approval** stays disabled until the gaps are acknowledged. Confirm once. Reopen **Courses → Add a Course** as a student and check term, campus, units and title. Verify prior enrolments, reviews and courses missing from the fetch remain accessible.

### Already recorded

Earlier checklists have **32 of 33** phone checks and **13 of 14** UI and policy checks passed. The two remaining checks, **19** and **M6**, appear above. **33 · Restore points once** passed on December 13, 2026. The balance returned once without a second welcome grant. Track v15 results separately from those totals.

Group conversations and creator-made quests remain deferred.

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
