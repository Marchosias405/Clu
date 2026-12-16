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

- **Preview rollout.** Complete the [manual phone tests](#manual-phone-tests) with Android Preview v12 and its matching Preview backend. [Preview release workflow](https://github.com/Marchosias405/Clu/actions/workflows/deploy-preview.yml) · [Release guide](docs/preview-deployment.md)
- **Privacy and production readiness.** Retention holds and cleanup passed local tests, including preserving held evidence after account deletion. Deploy the schedules and deferred migrations, verify a hosted backup restore, configure the production sign-in providers and SFU verification mail delivery, and publish the operator name, privacy mailbox and final policies.
- **Phases 16–17 · Store submission and operations (planned).** Finish production credentials and internal testing, submit the store listings and privacy disclosures, and set up crash monitoring, support and rollback procedures.

## Manual phone tests

### Android Preview v12

Install **Clu-Preview-v12.apk** (version code 12) over the existing local v11 build. Android should offer **Update**. If Android reports an incompatible signature, stop and record the installed version before uninstalling anything. The older tester emulator below runs a different build.

Start with the [leaderboard checks](#leaderboard-on-android-preview-v12) after launch. Keep the [SFU mailbox checks](#follow-up-checks-after-the-client-and-backend-update) separate so an unverified account remains available for the privacy tests.

Use Preview test accounts only. Record the phone model, Android version, build number and result for each check. Keep emails, verification codes, reset links and student information out of public reports.

**Start with two students in the same course.** A is SFU-verified, shares their profile, has a major and posts a request. B has confirmed a personal email but has not verified an SFU address. Use a fresh B with A’s invite for the reward checks. Do the restricted-profile checks before starting a conversation or verifying B.

### On one Android phone

- [ ] **Update and launch.** Install v12 over v11. Open Clu without a development server. Force-close and reopen it. Check that the existing session and points history survive, navigation works and the tab mascots animate.
- [ ] **M6 · Sign-in and setup.** Try signing in before confirming a fresh email. Check that Clu offers verification recovery and the normal sign-in screen has no permanent verification shortcut. On profile setup, confirm clear space between **Continue** and **Delete account** without tapping Delete.
- [ ] **Email confirmation.** Open the latest confirmation email on the phone. The page should identify Clu and direct you back to sign in. Finish onboarding and confirm that an ordinary email alone grants no welcome points.
- [ ] **Google and Discord.** Cancel each provider once and retry. The phone browser should return to Clu. With the same confirmed email as an existing account, check that the same profile, balance and messages appear. An unfamiliar provider account should reach onboarding. Check that email sign-in still works.
- [ ] **Restricted class list.** As B, check **Profile** says **SFU email not verified**. In **Courses → Classmates**, cards say **Classmate** and offer no **View Profile**, **Message**, **Block** or **Report student**. Check that B can read reviews but cannot publish one.
- [ ] **Restricted profile link.** Open a saved link to A’s student profile as B. Expect **Check SFU verification** and **Go Back**, with no block or report actions. On a verified test account with a hidden profile, check the same safety restrictions and that **Go Back** fits the other buttons.
- [ ] **Request chat before verification.** As B, message A from **Requests** before making an offer. Leave an unsent draft and tap A’s avatar or name in the chat header. Expect **Request contact** without private details or social links. Return and check the draft is intact.
- [ ] **Inbox navigation.** Reopen Clu. In **Messages**, tap A’s initials to open the contact view. Tap the rest of the row to open the conversation.
- [ ] **Conversation safety.** Use the chat shield to block A. Neither the chat nor inbox should open A’s profile while blocked. Unblock A under **Profile → Blocked students**.
- [ ] **SFU mailbox and rewards.** Use an unused SFU test mailbox you control to verify B. Check the badge, B’s single +100 and eligible A’s single +50 in points history. Reopen both accounts and verify neither reward repeats. Repeat the invite path with a fresh social sign-up if available.
- [ ] **Full profiles and badges.** With both accounts verified and sharing, check the badges on **Profile** and the class list. Send a classmate message. Tap the picture in the chat and in the inbox. The full profile should open with **Block** and **Report student**. Don’t submit a report.
- [ ] **Anonymous reviews.** As the other student, read a new review and an older one. Expect **Anonymous student · Computing Science** or the author’s current major, without a name or photo. An author without a major should show just **Anonymous student**.

### Leaderboard on Android Preview v12

Use **Requests → Leaderboard** on the local v12 APK. The [leaderboard migration](supabase/migrations/20261216015244_points_leaderboard.sql) must be on Preview before testing. Follow the [database guard instructions](docs/backend-setup.md#installing-the-scope-guard-on-a-hosted-database) for hosted changes. Use two devices if possible. Start with A and B above, then use a verified student C who shares their profile. Check the cards of students in the top 50 and refresh after each change.

| A’s leaderboard choice | A’s profile | What B sees before verification | What C sees |
| --- | --- | --- | --- |
| Keep my identity private | Hidden or visible | Anonymous User, major and points | Anonymous User, major and points |
| Show my name | Hidden | Name, major and points | Name, major and points |
| Show my name | Visible | Name, major and points | A tappable card with A’s profile and **Message** |

- [ ] **Rankings.** Compare your points with **Profile → Your points**, including reserved points. Check the order from highest to lowest, with at most 50 students. If ranked, tap **Your rank**. Check the raccoon and background animation, then enable reduced motion and reopen.
- [ ] **Privacy.** Check every row above, including both profile settings for a private card. A new card should start anonymous. Restricted cards have no photo, badge, profile link or chat action. Hide C’s profile when the cooldown allows and confirm C now sees the same limited cards as B.
- [ ] **Profile and chat.** As a verified student sharing your profile, tap another fully visible card. Check name, major, points, year, interests and any verified badge. Send a test message, reopen the card and confirm it opens the same thread. Your own card should never offer **Message**.
- [ ] **Sender verification.** As C, start a new leaderboard chat with an opted-in unverified student who shares their profile and has no request chat with C. Check that they can read it but cannot reply before verifying. Confirm B can still message A about a request.
- [ ] **Separate settings.** Change leaderboard privacy in both directions. Reopen Clu and check that profile sharing and its four-hour deadline stayed unchanged. Change profile visibility when eligible and check that the saved leaderboard choice persists.
- [ ] **Stale access.** Open A’s shared card as C. Make A anonymous before C taps **Message**. Check the board refreshes and no chat opens, even with an existing thread. Repeat with the list still open and tap the old card. Check that blocking either way also hides A’s identity from C and disables contact from the board. Undo the test block.
- [ ] **Device changes.** Save an unchanged private choice and confirm it stays private. Reopen Privacy, then select **Show my name** for the same account on another device. On the first device, tap **Save preference** without changing anything. Expect a refresh prompt. Tap **Try again** and check the new setting before restoring privacy. Switch accounts and confirm the previous rank, photo and open profile have cleared.
- [ ] **Interrupted save.** On a test account, choose **Show my name**, tap **Save preference** and immediately switch away from Clu. Return and open **Privacy** as soon as it’s available. Check that the saved choice matches what another student sees. Repeat with **Keep my identity private**.

### Follow-up checks after the client and backend update

- [ ] **Mailbox privacy.** With an unverified test login, request a code for an SFU mailbox you control that is already linked to another test account. Expect the same inbox prompt as for a fresh address. Only the correct code should show the in-use message. Confirm the login remains unverified and no points are granted.
- [ ] **Inbox recovery.** On an unverified test account use your own SFU test mailbox. Request a code twice, waiting over a minute between requests. Wait another minute, then request again. At the prompt, paste the **Inbox key** from a recent email. Check that you still need the new 10-character code. Never share either value. Run this separately from the reward test so the account starts unverified.
- [ ] **Invite isolation.** Start a social sign-up, cancel, then retry with a different invite. Only the latest invite should reach setup. Also run the [two-tab browser test](docs/social-sign-in.md).
- [ ] **Inbox actions.** For an unverified account with an empty classmate thread, tapping the avatar should open the conversation without offering a profile. A request introduction should still open the limited contact view.
- [ ] **Reciprocal safety.** With two sharing, verified test accounts that have never interacted, block one from the other. On the receiving account open the saved profile link. The profile should stay hidden. Check that a failed lookup can be retried, that reporting is available without submitting a report, and that a block back survives the first student unblocking.
- [ ] **Sharing across devices.** Leave an older edit screen open on another device. Hide a previously visible profile with no active hold. Save a name edit on the other device. The profile should stay hidden. On the updated client opt into sharing, save and confirm that the four-hour deadline survives reopening the app.

### Email recovery on the phone

Use an account whose **sign-in email** is an SFU address. An SFU address added only for student verification is a different case.

- [ ] **SFU delivery and reset.** Choose **Forgot password?**, check delivery to the SFU mailbox, open the [Preview recovery page](https://clu--account.expo.app/udbijakeasbvoycjyghe/reset-password.html) from the email, use the newest code and set a password. Return to Clu and sign in.
- [ ] **Expired or reused code.** Re-enter the same email and used code. Check for an invalid, expired or already-used warning and directions to request another code. The password fields must stay hidden.
- [ ] **Legacy link, if available.** Open a previously used or expired reset link from before the switch to codes. Tap **Continue to password reset** if prompted. Expect a clear warning and no usable password form.

### With an admin or additional devices

- [ ] **19 · Overturn a warning.** Have an existing Preview admin overturn a warning that triggered a test student’s automatic suspension. The warning count should decrease and access should return unless an independent suspension applies. Check that points stay unchanged.
- [ ] **D1 · Android TalkBack.** Navigate sign-in, classmates, messages and a request. Check that buttons and verification status are announced clearly and Back restores focus.
- [ ] **D2 · Notification pilot.** Use distinct accounts on multiple devices. With the recipient in the background, send a DM and respond to an offer. Check delivery and tap targets. Disable the relevant preference, then sign out and switch accounts. Confirm the old account’s notifications stop.
- [ ] **D3 · Multiple admins.** With existing authorized test staff, try concurrent report and appeal decisions on disposable cases. Check that only one final decision sticks, role changes take effect and private evidence stays restricted. Do not grant extra roles for this test.

### Already recorded

The earlier phone checklist has **32 of 33** passes and the UI and policy checklist has **13 of 14**. **19** and **M6** remain open. **33 · Restore points once** passed on December 13, 2026. The balance returned once without a second welcome grant. The v12 checks above are separate from those historical totals.

Group conversations and creator-made quests remain deferred.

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

Open a pull request from a feature branch. CodeRabbit reviews architecture, security, performance and correctness, with particular attention to authentication, transactions and data deletion. Address inline findings on the same branch so CodeRabbit can review the changes. The **AI architecture review** check passes when CodeRabbit explicitly approves the latest commit.

For local app and database setup, follow the [backend setup guide](docs/backend-setup.md). For a hosted rollout, follow the [database guard installation and verification instructions](docs/backend-setup.md#installing-the-scope-guard-on-a-hosted-database).

Feature details are in the [course catalog](docs/spring-2027-course-catalog.md), [requests](docs/task-8-requests.md), [offers and points](docs/task-9-offers.md), and [messaging](docs/task-10-messages.md) guides. [Apache 2.0 license](LICENSE)
