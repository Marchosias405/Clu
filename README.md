# Clu for SFU students

<a href="https://clu.expo.app/"><img align="right" src="web/landing/assets/reading-raccoon.webp" width="96" alt="See Clu’s reading raccoon on the live landing page"></a>

See what a course is like before enrolling. Clu brings student-written reviews, classmates and campus requests into one app. Android and the web pilot share accounts, messages and points through Supabase.

[Explore the project](https://clu.expo.app/) · [Browse course reviews](https://clu--pilot.expo.app/courses/review-directory) · [Open the web pilot](https://clu--pilot.expo.app/)

## Inside Clu

| Course reviews | Find classmates | Campus requests |
| --- | --- | --- |
| <img src="web/landing/assets/reviews-small.webp" width="220" alt="Course review with workload, difficulty and a grade distribution chart"> | <img src="web/landing/assets/classmates-small.webp" width="220" alt="Class roster with fictional student profiles and interests"> | <img src="web/landing/assets/requests-small.webp" width="220" alt="Campus help requests with categories and point rewards"> |
| Compare student-reported grades and review counts. | Meet students in the same class and choose what to share. | Offer help, complete a request and earn points. |

Screens show sample reviews, profiles and postings.

## Recent improvements

- **Landing page.** Beside SFU’s Academic Quadrangle, Clu’s raccoon blinks and turns a book page. Further down, it lifts the 50-point referral banner. Both illustrations stay still when reduced motion is enabled. [See the mascots in action](https://clu.expo.app/)
- **Sign-in and student access.** Create an account with any email address, or use Google (including Gmail) or Facebook when enabled. Confirming an SFU sign-in email verifies student access automatically. Other users can verify a second address in **Profile → SFU email verification**. Verification unlocks writing course reviews, messaging from Courses and full classmate profiles when both students share theirs. Request posters and helpers can message each other without SFU verification.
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

- **Preview rollout.** The earlier Android, iPhone Safari and desktop checks passed on revision `b12aeaf`, including a background Android DM. The new invite and history flow passed a two-student browser test and the database suite passed 3,098 assertions locally. Physical-device confirmation of the new APK is pending. [Preview release workflow](https://github.com/Marchosias405/Clu/actions/workflows/deploy-preview.yml) · [Release guide](docs/preview-deployment.md)
- **Privacy and production readiness.** Retention holds and cleanup passed local tests, including preserving held evidence after account deletion. Deploy the schedules and deferred migrations, verify a hosted backup restore, configure the production sign-in providers and SFU verification mail delivery, and publish the operator name, privacy mailbox and final policies.
- **Phases 16–17 · Store submission and operations (planned).** Finish production credentials and internal testing, submit the store listings and privacy disclosures, and set up crash monitoring, support and rollback procedures.

## 📱 Phone checks still open

The consolidated checklist has **31 of 33** confirmed passes. The later UI and policy checklist has **13 of 14**. Keep these checks open for a later session:

| Check | Pass condition |
| --- | --- |
| **19 · Overturn a warning** | Overturn a warning in the cycle that triggered an automatic suspension. The count drops and access returns unless another suspension applies. |
| **33 · Restore points once** | Delete and recreate a disposable account with the same email. The exact prior balance returns once, survives restart and sign-in, and earns no second welcome grant. |
| **M6 · Sign-in and profile setup** | An unverified sign-in reaches verification recovery. The sign-in screen has no permanent verification shortcut, and the Continue and Delete account buttons on profile setup have visible space between them. |

- **After the hosted rollout** check the Clu wording on the email verification and password-reset pages.
- **Later:** Run the multi-user notification pilot across accounts and devices. TalkBack testing is deferred. Group conversations and creator-made quests are also deferred.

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

Use a feature branch and merge through CI. For local app and database setup, follow the [backend setup guide](docs/backend-setup.md). Feature details are in the [course catalog](docs/spring-2027-course-catalog.md), [requests](docs/task-8-requests.md), [offers and points](docs/task-9-offers.md), and [messaging](docs/task-10-messages.md) guides. [Apache 2.0 license](LICENSE)
