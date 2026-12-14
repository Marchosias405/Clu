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

- **Landing page.** [Join Clu](https://joinclu.app/) shows live progress toward the iOS launch goal of 500 students with verified SFU email addresses.
- **Profiles and reviews.** Tap a photo or initials in a direct message to see the profile details the other student shares with you. Request chats offer a limited contact view when the full profile is private. Anonymous course reviews show the writer’s major when available.
- **Sign-in and student access.** Create an account with any email address, or use Google (including Gmail) or Discord when enabled. Confirming an SFU sign-in email verifies student access automatically. Other users can verify a second address in **Profile → SFU email verification**. Verification unlocks writing course reviews, messaging from Courses and full classmate profiles when both students share theirs. Request posters and helpers can message each other without SFU verification.
- **Points and referrals.** SFU verification qualifies new students for the one-time 100-point welcome grant. Open **Profile → Your points** for six months of dated transactions and a shareable invite. An SFU-verified student earns 50 points once a new student uses their invite and verifies an SFU email. Re-registering the same verified email earns no second reward.
- **Web and Android.** Desktop screens use the extra width across courses, requests, conversations, profiles, notifications and moderation. Shared links survive sign-in and Back works after a refresh. Each main tab has its own animated raccoon pose, with reduced-motion support.
- **Privacy and release checks.** Classmate discovery respects reciprocal profile visibility. Preview builds are tied to the tested commit, public build settings are checked before bundling, and private account operations enforce account access on the server.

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

- **Preview rollout.** The server now checks who can block or report a classmate, and Preview includes review majors and the updated password reset page. Complete the [manual phone tests](#manual-phone-tests) on Android Preview v10. [Preview release workflow](https://github.com/Marchosias405/Clu/actions/workflows/deploy-preview.yml) · [Release guide](docs/preview-deployment.md)
- **Privacy and production readiness.** Retention holds and cleanup passed local tests, including preserving held evidence after account deletion. Deploy the schedules and deferred migrations, verify a hosted backup restore, configure the production sign-in providers and SFU verification mail delivery, and publish the operator name, privacy mailbox and final policies.
- **Phases 16–17 · Store submission and operations (planned).** Finish production credentials and internal testing, submit the store listings and privacy disclosures, and set up crash monitoring, support and rollback procedures.

## Manual phone tests

### Android Preview v10

Use disposable Preview accounts in the same course. Have an SFU-verified student with a visible profile and a major post a request. Sign in on the phone as a second student with a confirmed sign-in email but no SFU verification. Check privacy **before** starting a chat.

- [ ] **Classmate list.** Open **Courses → Classmates**. The cards say **Classmate** and show no **View Profile**, **Message**, **Block** or **Report student** actions. Check that your own **Profile** says **SFU email not verified**.
- [ ] **Restricted profile.** Open a saved link to the test poster’s profile while signed in as the second student. The preview offers **Check SFU verification** and **Go Back**. Neither **Block** nor **Report student** should appear. Check that those actions also stay hidden when the viewer’s own profile is hidden.
- [ ] **Request messages.** Message the poster from **Requests** before making an offer. Type an unsent draft, then tap the poster’s avatar or name in the chat header. **Request contact** opens without private details or social links. Go back and confirm the draft is intact.
- [ ] **Messages inbox.** Reopen Clu. In **Messages**, tap the poster’s initials to open the same contact view. Tap the rest of the row to open the conversation.
- [ ] **Conversation safety.** Use the shield in the request chat to block the test poster. Their profile should no longer open from the chat or inbox. Unblock them under **Profile → Blocked students**.
- [ ] **Full profiles and badges.** Repeat with two SFU-verified students who both share their profiles. The chat header opens the full student profile. Confirm the verified badge appears on **Profile** and beside the student’s name in the class list. Check that **Block** and **Report student** are available on the full profile without submitting a report.
- [ ] **Anonymous reviews.** Have the verified student post a review. From the other account, check a new and an older review. Each shows the writer’s current major, such as **Anonymous student · Computing Science**, without a name or photo. A writer without a major shows only **Anonymous student**.

### Email and password recovery

- [ ] **Email confirmation.** Open a fresh confirmation email on the phone. The hosted page identifies Clu and directs the student back to the app. Confirm sign-in works.
- [ ] **SFU delivery and reset.** For a test account that signs in with an SFU address, tap **Forgot password?**. Confirm the email reaches the SFU inbox, open the Clu reset page, verify the latest code, save a new password and sign in with it.
- [ ] **Expired or reused code.** Reopen the reset page. The code entry screen should still load. Submit the same email and used code. A visible alert should explain that the code is invalid, expired or already used and direct you to **Forgot password**. The password form stays hidden.
- [ ] **Older reset links.** If you still have an expired one-time link from before Clu switched to codes, open it and tap **Continue to password reset** if prompted. Check for the same warning about the link and confirm you cannot change the password.

### Earlier checks still open

The original phone checklist has **32 of 33** passes and the UI and policy checklist has **13 of 14**. These totals exclude the new tests above. **33 · Restore points once** passed on December 13, 2026. The prior balance returned once and no second welcome grant appeared.

- [ ] **19 · Overturn a warning.** As a Preview admin, overturn a warning that contributed to a test account’s automatic suspension. Confirm the warning count drops and access returns unless another suspension applies.
- [ ] **M6 · Sign-in and profile setup.** Sign in with an unconfirmed email. Clu should offer verification recovery. The normal sign-in screen has no permanent verification shortcut. On profile setup, confirm clear space between **Continue** and **Delete account** without tapping Delete.

### Deferred device tests

- [ ] **Notifications across devices.** With separate accounts on two devices, send a message and respond to an offer while the recipient’s app is in the background. Confirm each alert reaches the intended account and opens the right conversation or request.
- [ ] **Android TalkBack.** Navigate sign-in, classmates, messages and a request using TalkBack. Check that it announces buttons and verification status clearly and that Back returns focus to the previous screen.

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

Use Node 22 and npm. From the source checkout, run:

```sh
npm ci
npm run check
node --test scripts/release/preview.test.cjs
```

Open a pull request from a feature branch. CodeRabbit reviews architecture, security, performance and correctness, with particular attention to authentication, transactions and data deletion. Address inline findings on the same branch so CodeRabbit can review the changes. The **AI architecture review** check passes when CodeRabbit explicitly approves the latest commit.

For local app and database setup, follow the [backend setup guide](docs/backend-setup.md). For a hosted rollout, follow the [database guard installation and verification instructions](docs/backend-setup.md#installing-the-scope-guard-on-a-hosted-database).

Feature details are in the [course catalog](docs/spring-2027-course-catalog.md), [requests](docs/task-8-requests.md), [offers and points](docs/task-9-offers.md), and [messaging](docs/task-10-messages.md) guides. [Apache 2.0 license](LICENSE)
