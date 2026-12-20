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
- **Two-step verification** in Android Preview v19 adds an optional authenticator under **Profile → Two-step verification**. Once enrolled, the same Clu account requires a code across linked email, Google and Discord sign-ins. SFU email verification still determines student eligibility. [Account security guide](docs/account-security.md)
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

- **Android Preview v19.** Test the [update and authenticator on a phone](#android-preview-v19) and finish the [outstanding v18 checks](#remaining-v18-checks). See [tests on hold](#tests-on-hold), the [Preview workflow](https://github.com/Marchosias405/Clu/actions/workflows/deploy-preview.yml) and the [release guide](docs/preview-deployment.md).
- **Web pilot and two-step verification.** Keep new authenticator enrollment closed in Supabase Auth and verification available for existing users. Follow the [rollout order](docs/account-security.md#server-and-client-rollout), including the [SFU inbox delivery check](docs/preview-deployment.md#sfu-verification-before-promotion), before opening setup. The current web pilot cannot prompt for authenticator codes.
- **Privacy and production readiness.** Retention holds and cleanup passed local tests, including preserving held evidence after account deletion. Deploy the schedules and deferred migrations, verify a hosted backup restore, configure the production sign-in providers and SFU verification mail delivery, and publish the operator name, privacy mailbox and final policies.
- **Phases 16–17 · Store submission and operations (planned).** Finish production credentials and internal testing, submit the store listings and privacy disclosures, and set up crash monitoring, support and rollback procedures.

## Manual phone tests

**Android v18 · 28 of 46 passed, 18 left.** Eight core checks and ten optional checks remain. No failures or waiting items were reported. Each card counts once, including grouped IDs such as C5–6. Track the [v19 update and authenticator checks](#android-preview-v19) and [deferred tests](#tests-on-hold) separately.

| v18 checklist section | Passed | Completed checks | Left to test |
| --- | ---: | --- | --- |
| 1 · Install on Android | 2/2 | P1 install and reopen, P6 saved deletion receipt | None |
| 2 · Create student A | 4/4 | M6 confirmation recovery, P5 and P5b optional links, INV invite and initial leaderboard privacy | None |
| 3 · Find a course and post a request | 4/4 | C7 listed course, C5–6 missing courses, C9 connection retry, POST 10-point request | None |
| 4 · Create B and check privacy | 1/5 | P2 personal email and invite, zero starting points | [L2a, L5](#leaderboard), [B1, B2–3](#before-verifying-b) |
| 5 · Message through Requests | 2/3 | B4 limited contact and saved draft, P3 linked Google and Discord sign-in | [B5–6](#before-verifying-b) |
| 6 · Verify B and check rewards | 5/6 | Five passes recorded as a group | [1 core check](#sfu-verification-and-rewards) |
| 7 · Finish a request and recover access | 2/5 | PAY 10-point reservation and transfer, R1 reset and sign back in | [R2](#email-recovery-on-the-phone), [A1–2](#admin-profile-reviews), [C1](#course-catalog) |
| 8 · Additional checks | 4/12 | Four passes recorded as a group | [8 optional checks](#additional-checks) |
| 9 · Google and Discord deletion | 4/5 | P7 provider verification, P8 cancel and retry, P10 exact `DELETE` and five-minute timeout, P11 disposable account deletion | [P9](#google-and-discord-deletion) |

**Resume where you left off.** Start with the [nine known open cards](#remaining-v18-checks). For the other nine, open **Show results** in the browser used for the v18 checklist. Sections 6 and 8 have totals only here. Run only the rows still marked **To test**.

### Android Preview v19

**Preview rollout · December 20, 2026.** The [MFA migration](supabase/migrations/20261220074021_require_enrolled_mfa.sql), `email-verified` confirmation page, `sfu-verification` function and [password recovery page](https://clu--account.expo.app/udbijakeasbvoycjyghe/reset-password.html) are live. The other six migrations remain pending. The web pilot still needs a fresh SFU inbox check. Earlier verification and reset messages arrived in Spam, so record where new messages land.

**After v19 · Pending rollout.** Three follow-up migrations cover [activity routing](supabase/migrations/20261220082349_mfa_activity.sql), [SFU verification mail reservations](supabase/migrations/20261220082422_sfu_reservation_mfa.sql) and [access checks when live updates are delivered](supabase/migrations/20261220092554_authorize_activity_at_delivery.sql). Apply them in order before publishing the matching worker and clients. A newer Android build is needed to test live updates, setup, removal and deletion. The v19 APK below predates those fixes.

**Automated checks.** All 31 local MFA database tests and 24 release and MFA checks passed. The live recovery and confirmation pages passed mobile browser checks. A real inbox delivery check is still required for the web release.

Use **Clu-Preview-v19.apk** (version code **19**). Android 15 accepted the signed update over v18 in the emulator. Email, Google and Discord appeared on two cold starts. The Windows tester below uses a much older build.

The local v19 APK’s SHA-256 is `0f16aa13327daa80078e893d7537b61063b16fac8ec31ac46201056c00edb28b`.

**Ready to test on a physical phone**

- [ ] **P1 · Update v18 to v19.** Note the signed-in profile, balance and points history. Choose **Update**, open Clu, force-close it and reopen. Verify the session, history, navigation and mascot animations. Stop on a signature mismatch and record the installed version before uninstalling anything.
- [ ] **MFA1 · Confirmation link.** Open a fresh signup link, then reopen it. The second visit should explain that the email may already be confirmed. Sign in and use **Resend Verification Email** only if Clu asks.

**After the rollout and enrollment checks pass**, use a disposable student and the [full authenticator steps](docs/account-security.md#manual-tests-after-rollout). Run the [interruption, two-device and removal checks](docs/account-security.md#regression-tests-for-the-updated-clients) on the updated clients. Keep the setup key backed up privately. Leave the sole administrator out of these tests.

- [ ] **MFA2 · Setup.** Cancel setup, sign in again without a code, then finish enrollment with a valid code.
- [ ] **MFA3 · Linked accounts.** Test each linked sign-in method. A wrong code, restart or profile link must leave private screens locked. Test signing out at the prompt and returning with a valid code.
- [ ] **MFA4 · Recovery.** Require an authenticator code before the new password form. Sign back in and confirm protection is still on.
- [ ] **MFA5 · Deletion.** After provider or password verification, confirm a missing or incorrect authenticator code blocks deletion. Choose **Keep my account**.
- [ ] **MFA6 · Disable.** A wrong code leaves protection on. Use a fresh valid code to disable it, then check the next sign-in.

### Remaining v18 checks

Use only test accounts and mailboxes you control. Record the check ID, phone model, Android version, build and result. Keep email addresses, codes, reset links, photos and receipt secrets out of public reports.

Use **A** for the SFU-verified request poster. **B** is the invited student. If B has already verified, use a spare unverified student for the restricted views. **C** is another verified student with a shared profile. For the empty-thread check, pick a pair with no request contact yet. Record any remaining checks run on v19 under that build.

#### Leaderboard

Open **Requests → Leaderboard** with A in the top 50. Start with A’s main profile hidden, then test sharing. Refresh the other student’s board after each change.

- [ ] **L2a · Named but hidden.** With **Show my name** on, B should see only A’s name, major and points. As A, select **Keep my identity private** and save. B should now see **Anonymous User** above the major, with points only. Neither card should open a profile or chat.
- [ ] **L5 · Independent controls.** Enable **Show me to other students** on A and note the earliest hide time. Reopen Clu and try to hide immediately. The four-hour hold should still apply. A should stay anonymous until **Show my name** is selected. Changing leaderboard privacy must leave the deadline unchanged.

| A’s leaderboard choice | A’s profile | What B sees before verification | What C sees |
| --- | --- | --- | --- |
| Keep my identity private | Hidden or visible | Anonymous User, major and points | Anonymous User, major and points |
| Show my name | Hidden | Name, major and points | Name, major and points |
| Show my name | Visible | Name, major and points | A tappable card with A’s profile and **Message** |

#### Before verifying B

- [ ] **B1 · Classmates.** Add A’s exact course. B should see **Classmate** without profile, message, block or report actions. Reviews should be readable. Writing one should prompt verification.
- [ ] **B2–3 · Restricted links and chats (optional).** Before messaging about a request, open a saved profile link and tap the avatar in an empty classmate thread if available. Expect **Check SFU verification** and **Go Back** without safety actions. The avatar should open only the chat.
- [ ] **B5–6 · Inbox and blocking.** After making request contact, reopen Clu. Tap A’s avatar for the limited contact and the rest of the row for the conversation. Block A with the chat shield. Neither screen should open A’s profile. Unblock under **Profile → Blocked students**.

#### Email recovery on the phone

- [ ] **R2 · Used code.** Re-enter A’s sign-in email and used code on the [Preview recovery page](https://clu--account.expo.app/udbijakeasbvoycjyghe/reset-password.html). Also try an expired legacy link if available (R3 in the older list). Expect an invalid, expired or already-used warning with recovery instructions and no usable password fields.

#### Admin profile reviews

- [ ] **A1–2 · Directory access and privacy.** Confirm students and moderators cannot open the directory through menus or saved links. As the existing admin, open **Profile → Admin tools → Student profiles** and search part of a test name. Include a hidden profile. Check the current profile and shared links without private links, sign-in email, DMs, staff or deleted accounts. Take no action. Switch to a student and confirm no admin data remains.

#### Course catalog

- [ ] **C1 · Access and worker.** As admin, open **Admin tools → Course catalog**. Choose **Refresh status**, wait a minute or two and refresh again. Check **Last worker check** advances and the admin’s balance stays unchanged. Students and moderators should have no menu or direct access to `/moderation/catalog`. Leave imports and semester settings untouched.

#### Google and Discord deletion

- [ ] **P9 · Wrong provider account (optional).** Under **Profile → Delete account**, start verification with Google or Discord. Choose a second existing disposable login on that provider. Expect a mismatch, the original Clu account still signed in and deletion unavailable. Stop there. Never use an unrelated account or repeat a permanent deletion to check its status.

#### SFU verification and rewards

**Section 6 · 5 of 6 passed.** Match the one open card to the saved report. If the original accounts have already earned rewards or completed the transfer, use their histories to check amounts. The starting balances below apply before the transfer.

| Card | Expected result |
| --- | --- |
| S3 | Verifying an unused SFU address gives B a badge and one +100 welcome credit. B keeps the personal sign-in email. |
| S3b | After reopening and refreshing both histories, B has 100 and A has 150 with exactly one +50 referral. |
| S4 | With both profiles shared, verify badges and classmate messaging. The chat and inbox avatars open the full profile with **Block** and **Report student**. Leave the report unsent. |
| S5 | Another student sees **Anonymous student** and the author’s major without a name or photo. Omit the major if absent. |
| L1–3 | Check the top 50 in descending order against total points including reservations. Verify the [privacy table](#leaderboard), profile details, badges, no self-message option, same chat on reopening and reduced motion. |
| L8 | Switch away immediately after each privacy save without force-stopping. On return, compare both students’ views. Sharing and the four-hour timer stay unchanged. |

#### Additional checks

**Section 8 · 4 of 12 passed.** Use the saved report to identify the eight open optional cards. Some require a second device, a spare mailbox or a disposable account.

| Card | What to check |
| --- | --- |
| L9 · T2 | After four hours, hide A on one device. Save an unrelated edit from an older screen on another device. A stays hidden, both views are limited and **Go Back** matches the other buttons. Sharing again starts a new hold. |
| L6–7 | Make a visible card anonymous before the other student taps **Message**. Check stale cards and blocks prevent contact. A stale privacy save should prompt a refresh. Undo test blocks and check switching accounts clears the old rank and photo. |
| L4 | C starts a leaderboard-only conversation with a named, sharing, unverified student. That student can read but cannot reply until verified. A separate request chat still works. |
| T1 | With two verified, sharing students who have never interacted, block in both directions using a saved link. Removing the first block leaves the second in place. Check lookup retry and undo both blocks without filing a report. |
| P4 | Interrupt a social signup and restart with another invite. Only the latest invite should reach its own setup. An old callback must not claim it. See [social sign-in](docs/social-sign-in.md). |
| S1 | On a spare login, request a code for an already linked SFU mailbox you control. Only a valid code reveals the conflict. The login stays unverified without points. |
| S2 | On a separate login and test mailbox, space requests over a minute apart. If prompted on the third request, use the 32-character **Inbox key** from the past hour. A fresh 10-character code is still required. |
| C8 | Signed in on the phone browser, open [an unlisted course](https://clu--pilot.expo.app/courses/reviews?code=ZZXY%20223W). Expect **Course not found** without a review editor. Record web-only differences separately. |
| D1 | With TalkBack, check control names, verification status and focus after going back through sign-in, classmates, messages and a request. |
| D2 | On two devices, check background DM and offer notifications open the correct screen. Disable alerts, sign out and switch accounts. Old alerts should stop. |
| P6b | Only if intentionally deleting a disposable password account, record the balance, resolve accepted work and check the login before confirming once. Keep the receipt and use **Check deletion status** on the original device if pending. |
| 33 | Only after an ordinary deletion finishes, rejoin with the same student email. After two restarts, the balance returns once without another welcome grant, old chats or courses. |

### Tests on hold

These checks are outside the 46-card score. The original six pending database changes cover catalog review guards, profile link concurrency, unlisted reviews, leaderboard eligibility and two warning confirmations. Older Android builds also need the separate [review compatibility migration](supabase/migrations/20261220153705_legacy_review_access.sql). See the [Preview rollout guide](docs/preview-deployment.md#catalog-and-review-rollout).

**Leaderboard · Wait for the matching backend and client.**

- [ ] **L10 · Cold restart.** Repeat L8, this time force-stopping Clu immediately after tapping **Save preference**. Reopen and refresh. Confirm the preference agrees with another student’s view and stays consistent after a second refresh. Restore anonymous mode.
- [ ] **L11 · Privacy preview.** Change your test name and enable profile sharing on another device. Refresh the board on the first phone, open **Leaderboard privacy** and select **Show my name**. Check the new name appears and the hidden-profile warning clears. Close without saving and confirm your leaderboard choice stayed unchanged.

**Moderation · Wait for the warning and report rollout.** Use [admin profile reviews](docs/admin-profile-reviews.md) with disposable students and existing test staff. Use separate accounts for direct and automatic suspensions. Preserve the sole administrator’s role.

- [ ] **A3 · Warning.** Edit the student’s profile from another device after the admin opens it. A stale action should require a refresh. Match the short account ID, enter a reason of at least 10 characters, then choose **Review action → Keep editing**. Check no notice was sent. Confirm once and check that the same decision appears once in the bell inbox and in **Account decisions & appeals**, with the exact reason.
- [ ] **A4 · Direct suspension.** Confirm a seven-day suspension with a reason for a disposable account with a visible profile. Reopen as that student. Check ordinary access is blocked, the reason and end date appear and an appeal can be submitted. Check the student disappears from a refreshed roster. Overturn the suspension and confirm access and the previous visibility return.
- [ ] **19 · Overturn a warning.** Use a test account automatically suspended by a third warning. Appeal the warning. In **Review appeals**, have an admin overturn it. Check the count falls from three to two with one **Warning overturned** notice. Access should return unless a separate suspension applies. Points must stay unchanged.
- [ ] **A5 · Concurrent warnings (updated build only).** After the [warning confirmation migration](supabase/migrations/20261218220400_direct_warning_confirmation.sql), have two admins open the same disposable student with one warning. Both confirm a second warning. Expect one new notice, two warnings total and no suspension. The other admin must reload. Check the next warning shows the seven-day suspension before confirming, then cancel.
- [ ] **A6 · Warnings from reports (updated build only).** After the [report warning migration](supabase/migrations/20261218220500_report_warning_confirmation.sql), open an escalated report for a disposable student with one warning. Choose **Issue a warning → Review admin action**. Have another admin issue a second warning from the student's profile. Confirm the open report action. Expect a conflict, two total warnings and no suspension. Choose **Review latest report**. Preview the next warning, check the seven-day suspension is explicit and cancel. Repeat with two different reports for the same student on fresh fixtures.
- [ ] **D3 · Multiple admins.** With existing authorized test staff, try concurrent report and appeal decisions on disposable cases. Check that only one final decision sticks, role changes take effect and private evidence stays restricted. Do not grant extra roles for this test.

**Course imports · Use a disposable catalog with its own worker.** Follow the [operator guide](docs/admin-course-catalog.md). For [C10](#local-web-test), use a retained review and the matching owner-list migration. Preview may show **Retry unlisted reviews** until that change is live.

- [ ] **C2 · Semester.** Check **Weekly refresh** starts off. Try reversed dates, an overlap and a duplicate semester. All should fail. Save an announced semester with official dates, change the refresh setting and reopen to check that both persist.
- [ ] **C3 · Review and discard.** Choose **Fetch from SFU**, leave Clu and return. Refresh the status. Compare counts and pages of added, changed and missing offerings. If a fetch fails, try **Retry fetch**. Discard a test fetch. Check course details, enrolments and reviews stay unchanged.
- [ ] **C4 · Publish.** Review a fresh test fetch. If it has gaps, check **Confirm approval** stays disabled until the gaps are acknowledged. Confirm once. Reopen **Courses → Add a Course** as a student and check term, campus, units and title. Verify prior enrolments, reviews and courses missing from the fetch remain accessible.
- [ ] **C10a · Older Android compatibility.** After the compatibility migration reaches Preview, use a disposable author account on an older build. Search for part of a missing code and open **Your unlisted reviews · Delete only**. Check that another student cannot find it, edits fail and the author can delete their review. Follow the [device and web checks](docs/preview-deployment.md#verify-private-review-deletion).

### Already recorded

The earlier phone and UI checklists recorded 32 of 33 and 13 of 14 passes respectively. **M6** has since passed on v18. **19** remains on hold. **33 · Restore points once** passed on December 13, 2026. That earlier result is separate from the optional v18 repeat.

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
