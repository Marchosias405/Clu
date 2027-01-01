# Clu for SFU students

<a href="https://joinclu.app/"><img align="right" src="web/landing/assets/reading-raccoon.webp" width="96" alt="Clu’s raccoon reading a book"></a>

**[Visit joinclu.app](https://joinclu.app/)** · [Browse course reviews](https://clu--pilot.expo.app/courses/review-directory) · [Create a Preview account](https://clu--pilot.expo.app/sign-up) · [Sign in to Preview](https://clu--pilot.expo.app/sign-in)

Find classmates at Simon Fraser University, compare courses and trade help for points. Read a review before enrolling, ask for a hand picking up club supplies or earn points by helping another student.

### Where to sign in

| Version | Who it’s for | How to open it |
| --- | --- | --- |
| Web pilot and Android Preview | Students testing Clu on the web or Android. Both use the same Preview accounts, messages and points. | Open the [web pilot](https://clu--pilot.expo.app/) in Safari or Chrome, or use [Android Preview v50](#android-preview-v50). |
| Production | The upcoming Canada closed test. Production accounts and points are separate from Preview. | Google Play build **1.0.0 (3)** is saved as a draft. Invitations and rollout are pending. |

**The signup links here and on [joinclu.app](https://joinclu.app/) create Preview accounts.** If you already signed up there, use your original sign-in method. Choose **Continue with Google** or **Continue with Discord** if that’s how you joined.

**January 1, 2027** · Android Preview v50 passed all 13 main and 2 optional checks on a Pixel 7. The [v50 browser test](https://clu--u9xiw7gbhp.expo.app/sign-in) can run a different version from the pilot. See [PR #57](https://github.com/Marchosias405/Clu/pull/57) for the release candidate.

[Main screens](#inside-clu) · [Tech stack](#tech-stack) · [Security](#security-and-privacy) · [Edge cases](#edge-cases) · [All 15 phases](#project-milestones) · [Test results](#release-status) · [Launch checklist](#whats-left-before-launch) · [Developer setup](#develop-and-verify)

## Inside Clu

| Course reviews | Classmates | Campus requests |
| --- | --- | --- |
| [<img src="https://raw.githubusercontent.com/Marchosias405/Clu/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/images/clu-reviews.png" width="250" alt="CMPT 225 review summary with difficulty, workload, recommendations and a grade distribution">](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/images/clu-reviews.png) | [<img src="https://raw.githubusercontent.com/Marchosias405/Clu/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/images/clu-classmates.png" width="250" alt="Classmates with SFU verification badges, shared interests and message buttons">](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/images/clu-classmates.png) | [<img src="https://raw.githubusercontent.com/Marchosias405/Clu/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/images/clu-requests.png" width="250" alt="Campus feed showing a delivery with one of two helpers selected, a study request and an event">](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/images/clu-requests.png) |
| Compare student-reported grades and workload. | Find shared interests and start a conversation. | See who still needs help and what each helper earns. |

<details>
<summary>See how to post a delivery and offer help</summary>

| 1. Describe the task | 2. Set the reward | What helpers see |
| --- | --- | --- |
| [<img src="https://raw.githubusercontent.com/Marchosias405/Clu/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/images/clu-task.png" width="250" alt="New delivery form with title, pickup, drop-off and description">](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/images/clu-task.png) | [<img src="https://raw.githubusercontent.com/Marchosias405/Clu/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/images/clu-points.png" width="250" alt="Two helpers at 25 points each with a posting expiry">](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/images/clu-points.png) | [<img src="https://raw.githubusercontent.com/Marchosias405/Clu/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/images/clu-delivery.png" width="250" alt="A delivery route, poster verification and rating, plus Message and Offer help buttons">](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/images/clu-delivery.png) |

</details>

Screens captured from the web app at phone size with fictional students, reviews and requests. Select an image to enlarge it.

## What students can do

| Screen | Actions in Preview |
| --- | --- |
| Home | Open a course to see classmates. Current courses stay on Home through the break until the next term starts in Vancouver. |
| Courses | Search official offerings, compare student-reported workload and difficulty, and read anonymous reviews. Reviews can show the author’s major. SFU verification is required to write one. |
| Requests | Select **Delivery**, **Event help**, **Study help** or **Other**. Describe the task and location, then choose helpers needed, points per person and expiry. Delivery uses pickup and drop-off locations. |
| Offers | Message the poster before offering. The offer note appears on the offer card. Posters can add or replace helpers, see reliability scores and distinct rater counts, and receive more offers until expiry. |
| Messages and alerts | Open the available profile from a conversation, block or report a student, see unread counts and manage Android notifications. |
| Profile | Add a photo, major, year, interests, an optional 150-character bio and optional social links. Control classmate visibility separately from leaderboard identity. |
| Requests → Leaderboard | View the top 50 by points. An anonymous entry shows **Anonymous User**, major and points. A named entry can still have a private profile. |

**How points work.** Eligible students receive **100 starting points** when they verify an SFU email, so they can post before helping anyone. An eligible inviter earns **50 points** once the invited student verifies. Selecting a helper reserves that helper’s share. Completion transfers the points. See **Profile → Your points** for the ledger.

<img src="docs/images/clu-referral-banner.png" width="620" alt="Clu’s raccoon holding a 50-point referral banner">

[Join Clu](https://joinclu.app/) tracks progress toward iPhone launch at **500 verified SFU students**. The counter uses Production accounts. It includes students who confirm an SFU sign-up address and those who verify an SFU address later. Preview activity stays separate.

## Try a fictional student account

In v50, sign out, scroll down on either sign-in or account creation and tap **Explore demo**. Try classmates, course reviews, requests, points, messages and reports with sample data. **Exit demo** resets the session. No SFU email or password is needed. See the [demo walkthrough](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/student-demo.md).

## Tech stack

These versions describe the [release candidate](https://github.com/Marchosias405/Clu/tree/8c8e3e974faec8708b8b556aebab6e6ec507951b) used for the January 1 checks.

| Layer | Technology and role |
| --- | --- |
| Android and web | [Expo SDK 54 (54.0.38), React 19, React Native 0.81, React Native Web and TypeScript](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/package.json). Expo Router handles navigation and Reanimated supports motion. |
| Backend | Supabase Auth, PostgreSQL with row-level security, Realtime, Storage and [Edge Functions](https://github.com/Marchosias405/Clu/tree/8c8e3e974faec8708b8b556aebab6e6ec507951b/supabase/functions). [Migrations](https://github.com/Marchosias405/Clu/tree/8c8e3e974faec8708b8b556aebab6e6ec507951b/supabase/migrations) version the database changes. |
| Email and notifications | Resend delivers verification and recovery mail. Expo Notifications and the [Android push worker](https://github.com/Marchosias405/Clu/tree/8c8e3e974faec8708b8b556aebab6e6ec507951b/supabase/functions/android-push) deliver alerts through Expo and Firebase Cloud Messaging. |
| Course data | The [catalog worker](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/scripts/catalog-worker.cjs) collects published SFU offerings. Admins review changes before publishing. Optional weekly fetches are separate from approval. |
| Delivery | The [public site](https://joinclu.app/) runs on GitHub Pages. Expo hosts the web pilot. Android uses Gradle for local APKs and EAS build profiles for distribution. |
| Verification | GitHub Actions, ESLint, TypeScript, Node tests, Python concurrency checks, Playwright and pgTAP against disposable local Supabase services. |

## Security and privacy

- **Community rules.** In the Play candidate, students agree to [the community rules](https://joinclu.app/privacy/#safety) before accessing student features. Declining signs them out. The app remembers the accepted version for each account on that device. The demo uses fictional data.
- **Sign-in.** [Google and Discord](docs/social-sign-in.md) use PKCE. Each web origin needs its exact social callback. The [two-step verification guide](docs/account-security.md) covers authenticator setup and [backup email](docs/account-security.md#add-a-backup-email). SFU verification establishes student status separately. Staff accounts with two-step verification must use their authenticator. Email backup codes are unavailable to staff.
- **Session storage.** [Native sessions](src/lib/credentialStorage.native.ts) use encrypted storage with keys in Expo SecureStore. The [web client](src/lib/credentialStorage.ts) encrypts session records in IndexedDB. Server-only credentials stay out of app bundles.
- **Student privacy.** Database policies and server functions limit roster, chat and staff access. Full classmate profiles require a verified viewer and both students sharing their profiles. A verification badge indicates student status without showing the email address.
- **Moderation.** Students can block, report and appeal. Admins can [review profiles, issue warnings and correct suspensions](docs/admin-profile-reviews.md). The server restricts [course catalog changes](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/admin-course-catalog.md) to admins.
- **Database changes.** Follow the [hosted database guard](AGENTS.md) and [installation and verification guide](docs/backend-setup.md#installing-the-scope-guard-on-a-hosted-database). Review the exact project, SQL, affected records and recovery plan before seeking approval.
- **Get help.** Read the [privacy policy](https://joinclu.app/privacy/), [request account deletion](https://joinclu.app/delete-account/) or [report a security issue privately](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/SECURITY.md). Keep credentials, codes, sign-in URLs and student details out of public issues.

## Edge cases

| Situation | Clu’s response |
| --- | --- |
| A student hides their profile | Their classmate card keeps major and year without their name. When a hidden student starts a new classmate conversation, opening and cancelling the draft keeps names hidden. Sending the first message reveals the two names while the profile stays hidden. |
| A helper withdraws or edits an offer | The helper can offer again. Refreshing preserves a newer draft, and only one current offer per helper and request can be active. |
| An accepted post expires | New offers close. Existing work can still finish. Cancellation releases outstanding holds, and a departing helper’s share is released. [Recovery steps](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/preview-deployment.md#request-teams-and-rollbacks) cover older clients. |
| Someone rates first or changes tabs during a save | A new individual rating can appear without the other person submitting one. Refresh checks saved state. The number beside the score counts distinct raters. Older private ratings retain their original rules. |
| A student changes the phone clock or resumes a suspended app | Clu checks server time for deadlines and uses Vancouver dates for terms. It rechecks pending saves, invitation validity and time-limited account actions when the app resumes. |
| An SFU address is already verified on another account | An SFU mailbox can verify one student account at a time. Confirming a new login does not move the badge or award another welcome grant. Use the original sign-in method or [contact support](https://joinclu.app/privacy/). |
| A student cannot use an authenticator | A verified, separate backup inbox can give eligible students temporary access. Sensitive changes still require the authenticator. Reused or expired recovery codes cannot reset a password. |
| A social login has no Clu password | The student can verify with a linked provider before confirming deletion. Cancelling or choosing a different account leaves the original account intact. A pending deletion can be checked with its receipt. |
| A course is missing or a semester was entered incorrectly | Students see **Course not found**. Admins can correct an unused semester, fetch again and inspect the proposed changes before publication. |

## Project milestones

Clu started as a five-tab prototype. Phases 1–14 are implemented in Preview. Phase 15 covers Production verification and the [Google Play launch checklist](#whats-left-before-launch).

| Phase | What we built |
| --- | --- |
| **1. Build setup** | Linked Expo to EAS and configured development, Preview and Production build profiles. |
| **2. Android Preview** | Built and installed a signed APK that runs without a development server. The v50 install and demo check passed on a Pixel 7. |
| **3. Backend design** | Mapped student workflows to [Postgres tables and access rules](docs/backend-plan.md) for profiles, courses, requests, messages and points. |
| **4. Environments** | Set up local Supabase and separate Development, Preview and Production projects. Android Preview and the web pilot share the Preview database. |
| **5. Authentication** | Added email, Google and Discord sign-in, session restoration, cross-device password reset, authenticator protection and [backup email recovery](docs/account-security.md). |
| **6. Student profiles** | Added onboarding, photos, interests, optional social links, a 150-character bio, SFU verification badges and profile visibility controls. |
| **7. Courses and reviews** | Imported Fall 2026 and Spring 2027 offerings. Added class lists, anonymous reviews, grade charts, term transitions and [catalog management](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/admin-course-catalog.md). |
| **8. Campus requests** | Built a two-step form for Delivery, Event help, Study help and Other. Added route details, filters, expiry, editing and cancellation. Older pickups appear under Delivery. |
| **9. Offers and points** | Added team selection, repeat offers after withdrawal, per-helper reservations and payouts, individual ratings, referral rewards and the top 50 leaderboard. |
| **10. Messaging** | Added real-time private chats, request conversations, read receipts, unread counts and profile access from the chat header. |
| **11. Notifications** | Connected the in-app inbox and Android push alerts to messages and offers. Confirmed background message delivery on a phone. |
| **12. Automated tests** | Added [continuous integration](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/.github/workflows/ci.yml) for app behavior, database permissions, two-student browser flows and security checks. Tested competing offers and points transfers. |
| **13. Accessibility and usability** | Improved large-text layouts, keyboard handling, loading states, reduced motion, confirmation dialogs and Android Back navigation. TalkBack coverage remains separate from the v50 results. |
| **14. Privacy and moderation** | Added blocking, reporting, appeals, account deletion, [admin corrections](docs/admin-profile-reviews.md) and account recovery safeguards. |
| **15. Release preparation** (in progress) | Published [Join Clu](https://joinclu.app/) and the [web pilot](https://clu--pilot.expo.app/). Tested the demo and Preview v50, configured Production signing, notifications and administration, and saved build 3 in the Canada closed testing draft. |

## Release status

| Test run | Recorded outcome |
| --- | --- |
| v38 friend test | Pixel 7, Samsung Android and web passed the three-person checklist. |
| v42 Preview | Added [verification badges](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/supabase/migrations/20261227051922_request_verification_badges.sql) and [profile bios](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/supabase/migrations/20261227061400_optional_profile_bio.sql). Later changes added [offer notices](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/supabase/migrations/20261227061405_offer_badge_notice.sql), [older client compatibility](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/supabase/migrations/20261227064831_legacy_request_compatibility.sql) and [versioned badge readers](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/supabase/migrations/20261227085244_request_badge_endpoints.sql). |
| v49 Pixel 7 and web | **11 of 19 passed**. These covered installation, demo privacy and messaging, browser registration, SFU verification, course reviews, anonymity and a real first message. Eight checks carried forward. |
| v50 Pixel 7 | **13 of 13 main checks passed**, including all **8** carryovers. **2 of 2 optional checks passed**. Zero failed or waiting. All 19 original cases are covered across v49 and v50. |
| Production 1.0.0 (3) | Passed 31 signed bundle checks, including the Production backend, Firebase registration, upload certificate, target API 36 and permissions. All 50 64-bit native libraries passed the 16 KB alignment check. |
| Dependency and security checks | The January 1 audit of the candidate lockfile and installed packages reported zero known npm vulnerabilities. The [PR checks](https://github.com/Marchosias405/Clu/pull/57/checks) include student privacy, access, dependency and CodeQL checks. |
| Production database | 1,530 assertions in 25 local SQL suites passed. Production retained its student records. The final request reader permission check passed. |
| Google Play | All 11 setup tasks are complete. Build 3 replaced build 2 in the saved Canada draft. The release still needs a tester list and Google review. |
| v50 web | The hosted sign-in handoff and cancellation paths returned to the v50 callback in simulated tests. Full Google and Discord account sign-ins still need confirmation. |

<details>
<summary>Pixel 7 v50 results by test ID</summary>

| Passed | Test IDs |
| --- | --- |
| Install, new offer note, reserve and cancel, refresh rating, reset demo | UP50, DRAFT50, HOLD50, RATE50, RESET50 |
| Sign-in, account switch and notification settings | SIGN50, ACCOUNT50, PUSH50 |
| Message retry, background alert, re-offer and completion | RETRY50, ALERT50, OFFER50, FINISH50 |
| Report queue instructions | MOD50 |
| Optional social signup and deletion verification timers | INVITE50, TIME50 |

</details>

## Android Preview v50

**Clu-Preview-v50.apk** · 1.0.0 (50) · ARM64 · Pixel 7

Use the separately shared Preview APK. Choose **Update** over an existing compatible install. Stop on a signing conflict. The [v50 web test](https://clu--u9xiw7gbhp.expo.app/sign-up) works without an APK. The APK and browser sessions are separate from Google Play closed testing.

```text
SHA-256  8820d0c383e8de7caee688ce8aa1adfeb6127a5634a3f4334db658ca6c2d8049
```

**Can’t finish a request on an older Android build?** Sign in to the [web pilot](https://clu--pilot.expo.app/sign-in) with the same Preview account. Posters can complete or cancel under **Requests → My requests**. Helpers can leave under **My offers → View request**. If the pilot is down, ask the release owner for the [verified backup link](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/preview-deployment.md#keep-a-second-way-to-reach-accepted-requests) before retrying a transfer.

## What’s left before launch

- [x] Complete the v49 and v50 Preview phone checklist. Keep results tied to the tested build.
- [ ] Confirm Google sign-in in Edge and iPhone Safari, then Discord in a browser. Follow the [web checks below](#manual-phone-tests).
- [ ] Complete the [Preview release checks](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/preview-deployment.md) for the candidate, including a fresh SFU delivery result and the signed-in standby browser tests.
- [x] Apply the 15 reviewed Production migrations, check the request readers and update the catalog worker. The ten [deferred migrations](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/scripts/release/preview.cjs) stayed separate.
- [x] Register the Production Android app, set up its upload key and connect its Firebase Cloud Messaging sender. Keep Preview credentials separate.
- [x] Confirm Production email signup and delivery of the SFU verification code.
- [ ] Check Production account recovery, cleanup and rollback. Confirm the next scheduled course refresh before publishing any catalog updates.
- [x] Validate the signed Production bundle and check the final manifest for the advertising ID and overlay permissions. Both are absent.
- [ ] On a fresh Play install, check the version code and test the dedicated reviewer sign-in and **Explore demo** separately. Decline the community rules, sign in again and accept. Check account switching, profile privacy, badges, messages, background alerts and both wallets.
- [x] Configure Production admin access and verify the role and audit event.
- [ ] Confirm an authorized Production moderator can review and resolve a test report. Compare the store images with the release candidate.
- [x] Save restricted reviewer access, audience ages 16–17 and 18+, and [child safety standards](https://joinclu.app/privacy/#safety) in the Google Play draft.
- [x] Compare the approved Data safety answers with the signed Android bundle and save them in Play Console. Recheck the [privacy and terms guide](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/privacy-and-terms-review.md) if data practices change.
- [x] Replace build 2 with the signed Production bundle **1.0.0 (3)** in Google Play’s Canada closed testing draft.
- [ ] Collect Google Play account emails privately from all testers, including the owner. Confirm each account uses Canada as its Play country. Assign the tester list and send the release for review. After approval, distribute the opt-in link privately. Keep at least 12 testers opted in continuously for 14 days, collect feedback and [apply for production access](https://support.google.com/googleplay/android-developer/answer/14151465?hl=en).

## Manual phone tests

**Web sign-in on v50.** Open [Sign in](https://clu--u9xiw7gbhp.expo.app/sign-in) in the named browser. Start a fresh attempt and finish in the same tab. Confirm that the correct Preview profile opens, refresh and check the session again. If it fails, share the browser and error text privately. Keep the return URL and codes private.

- [ ] **Edge** — Continue with Google. Check that the browser returns to Clu instead of localhost.
- [ ] **iPhone Safari** — Open the link directly in Safari and repeat with a Google account you control.
- [ ] **Discord** — Sign out, use Continue with Discord and verify the linked profile.

The checks in the following sections are a regression reference for matching builds and test fixtures. The [v50 score](#release-status) counts only the cases in the reported run.

Use disposable accounts you control. Use public meeting locations and test points. Keep passwords, codes, QR images, email addresses and support references out of screenshots and reports. Mark a check **Waiting** if a required device, date or fixture is unavailable.

<details>
<summary>Android, web and request regression checks</summary>

### Android and web

- **Upgrade.** Record the current account and points, update in place and reopen twice. Check the same profile, messages, balance and history. A clean install leaves the upgrade check open.
- **Dialogs and navigation.** Add a course and cancel a request action. Confirm Clu’s own dialogs appear and cancellation leaves the request unchanged. Open Delete account twice. Android Back and **Keep my account** should both return to Profile and clear the form.
- **Server time.** Advance the phone clock two hours and then one day. Reopen Clu each time. Check access, course dates and Vancouver deadlines. Restore automatic time before testing authenticator codes.
- **Bios and badges.** Save a 150-character bio, check it on web, then clear it. Check hidden and blocked profiles. Compare verified and unverified posters and helpers. Badges must never reveal an email.
- **Policies.** Open Privacy and Terms from sign-in and Profile on both clients. Check the text, navigation and support links.

### Requests with friends

Use one poster and two helpers on separate Preview accounts. Compare wallets before and after each decision.

- **Post and edit.** Start a delivery without a campus, use Back and restore the draft. Confirm both locations, two helpers, points per person and expiry. Try Event help, Study help and Other. Check that Delivery includes older pickups. A fourth active post should be refused.
- **Offers and chat.** Message the poster, open the permitted profile, then withdraw and offer again with a new note. Check that one current offer remains, the old acceptance fails and private chats stay separate. Change the reward and require fresh agreement.
- **Team changes.** Select one helper and check the other can still offer. Add, remove and replace a helper, then have one leave. Check that each reservation moves or releases once. Also check decline, cancellation and archive.
- **Payment and ratings.** Complete a two-helper job and compare all three histories. Each helper receives their share once. Have one person rate first and check the recipient’s score. Repeat with the same rater on a different job and confirm the distinct rater count stays the same.
- **Expiry.** Leave one accepted job and one open post until the Vancouver deadline. Check that new offers stop and accepted work can still be completed.

### Compatibility across versions

- **Disclosure.** Compare an offer from v42 with one submitted after the new SFU notice. Check the offer list and contact view. Only the disclosed submission should show the helper’s badge. A missing badge does not indicate verification status. Confirm a failed submission keeps its note.
- **Compatibility.** Withdraw a resubmitted offer from an older client after refreshing. A stale withdrawal must fail. Older rating screens should wait for both submissions. A new client should show individually published scores and keep pending legacy ratings private. Verify that a session awaiting its second factor cannot load either view.
- **Sign-in and clocks.** Finish Google and Discord sign-in on web. Reopen a saved session during a clock-service outage. Keep Edit Profile open as server time returns. Check the visibility switch unlocks at the four-hour deadline without refreshing. Change device time zones and reopen a draft. Known Vancouver dates and unchanged server deadlines must stay intact. If an older Android draft lacks a reliable date, check that Clu asks you to choose it and keeps your other edits after reopening.

</details>

<details>
<summary>Accounts, recovery and privacy checks</summary>

### Account protection and recovery

Use a disposable student account with a working authenticator. Keep the original authenticator entry until each test is complete. Follow the [full recovery walkthrough](docs/account-security.md#recovery-phone-checks) on Android and web. Record whether each message arrived in Inbox, Spam or neither.

- **TWO, MFA13.** Sign in on two devices. Enroll on one and check that the other stops receiving private activity until challenged. After verification, confirm the enabled status, backup options and removal controls on both devices.
- **MFA4.** Use [Forgot Password](https://clu--account.expo.app/udbijakeasbvoycjyghe/reset-password.html) on an enrolled account. The authenticator must succeed before the new password can be saved. Try the new login and recheck protection.
- **MFA7, MFA8.** Under **Profile → Two-step verification**, add a different backup email. Reject a linked sign-in address. Verify the new address, interrupt delivery and retry. Replace it and check that a stale screen cannot remove the replacement.
- **MFA10, MFA10W, MFA15.** Sign out everywhere. Choose **Use my backup email** and enter the latest code in that session. Repeat on web with a fresh code. Separately check the verified SFU fallback on an eligible account without a custom backup. Use TalkBack to check the invalid-address error.
- **MFA9, MFA11.** Reject mismatched, expired, replaced, reused and cross-session codes. Check the inactive-backup notice and staff restrictions. A support reference alone must leave the account locked. Stop on any rate limit.
- **MFA12, MFA12b.** Check ordinary access, protected settings, password changes and deletion during temporary access. Try signing out. On a separate session wait eight hours and confirm access ends.
- **MFA6, OFF, MFA6W.** Remove the backup email and confirm the authenticator still works. On Android and web, cancel authenticator removal and try a wrong code before confirming with a valid one. Interrupt removal, reconnect and check the status before retrying. Verify sign-in, notifications and re-enrollment. A backup email needs fresh verification after re-enrollment.

### Classmates and privacy

Use an unverified student U and an eligible classmate A. For break access, use students who joined by the last exam day.

- **B1 · Open Classmates as U.** Check for **Classmate** cards without profile, message, block or report actions. Reviews allow reading and prompt for verification before writing.
- **B2–3 · Try a restricted link and empty chat.** Open a saved profile link and an empty classmate-only conversation before any request contact. Expect verification and Back controls on the link. The avatar opens only the thread.

### Matching historical v18 results

Use original **Show results** entries when comparing v18 against later test runs. The v18 run recorded 28 of 46 passes, including five in verification and rewards and four in additional checks without individual IDs. Those nine remain unidentified and may overlap later passes.

- **L9 · T2 · Return after four hours.** After A’s sharing deadline, hide A and save an unrelated edit from an older screen. With both board names visible, verify A stays hidden and both students see only name, major and points. Check Back sizing and the new hold when sharing again.
- **S2 · Check the Inbox key prompt.** On a spare login, space verification requests over a minute apart. If prompted, use the recent 32-character Inbox key. A fresh 10-character verification code is still required. Stop on a limit.
- **D1 · Navigate with TalkBack.** Check labels, badges, focus and Back through sign-in, classmates, messages and requests. Restore the original setting.
- **D2 · Tap background alerts.** Check each DM and offer alert opens the correct destination. Disable alerts, sign out and switch accounts. Expect no new alerts for the old account or leftover private data.

</details>

### Admin profile reviews

<details>
<summary>Admin-only and two-admin checks</summary>


Use [Admin tools](docs/admin-profile-reviews.md) on disposable students and reports only. For A5, A6 and A10, use two existing authorized admins on separate devices. Leave them waiting if a second admin is unavailable.

- **A7 · Correct a warning.** Reject a blank note, issue one warning with a single letter and choose **Correct a mistake → Lower warning count**. Check one notice per action, the original count and unchanged points.
- **A8 · Remove a suspension.** Test direct and third-warning seven-day suspensions separately. **Remove suspension** leaves warning counts intact. Access returns only if no other suspension applies.
- **A9 · Resolve and reopen.** Move a report between **Unresolved** and **Resolved** without a note or penalty. Warn from the open report, resolve it and correct that warning there. Other actions remain intact and students have no admin controls.
- **A5 · Confirm the same second warning.** Have both admins confirm from one warning. Expect two in total, one new notice and a refresh for the stale admin. Preview the next suspension and cancel.
- **A6 · Compare simultaneous decisions.** Preview a report warning, then issue warning two from the profile. The older confirmation must require review. Repeat with two different reports. Check for no duplicate notice or suspension.
- **A10 · Correct during an appeal.** Preview an appeal decision. Have the other admin remove that warning. Try to finish the original decision and refresh. Check one correction, one notice and no second decision.
- **A11 · Overlapping suspensions.** Correct the warning behind one suspension. Check that the unrelated suspension remains and the student gets the right notice.
- **A12 · Clock difference.** On a test device with a fast clock, check that the server determines whether a suspension is still active and can be removed.
- **A13 · Interrupted warning.** Interrupt a short-note save and retry the same action. Check the student receives one warning and one notice. Never send another warning just to check the first.

</details>

### Course catalog

<details>
<summary>Course import, review and term checks</summary>


- **C10 · Check unlisted reviews.** Use authorized test reviews absent from the catalog and its history. Search as author and peer, then clear the search. Only the author sees **Your unlisted reviews**. Delete one test entry on Android and verify on web, then reverse with another entry.
- **C10a · Check an older client.** On a spare device, search a retained code in an older build. Only the author sees their delete-only entries. Verify no editing, public scores or unrelated removals. Keep the current build on the Pixel.
- **FETCH · Check the Preview worker.** Confirm the deployed revision and advancing heartbeat. Use only a designated test term with weekly refresh off and no open job. Fetch, review and discard that test fetch alone.

For **C2–C4** use an [isolated disposable catalog and worker](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/admin-course-catalog.md). Never publish these tests to shared Preview.

- **C2 · Validate settings.** Reject invalid dates, overlaps and duplicates. Save valid dates and a refresh preference and reopen to check them.
- **C3 · Review and discard.** Fetch from SFU, leave and return. Compare added, changed and missing counts with the lists. Discard and check existing offerings, enrollments and reviews stay unchanged.
- **C4 · Publish once.** Confirm unacknowledged gaps prevent approval. Approve in the disposable catalog and check each change appears once. Retain enrollments, reviews and courses missing from the fetch.

### Term change

- **Term change.** Spring 2027 opened early for testing on December 28, 2026 in Vancouver. At the next scheduled term boundary, check Home and Courses on both sides of the change. Verify the previous roster closes, the new term becomes current and the right students see classmates. Repeat after resuming and reopening.

</details>

<details>
<summary>Earlier phone test records</summary>

### Previously recorded results

| Physical build | Passed IDs |
| --- | --- |
| v38 · Three-person test | Pixel 7, Samsung Android and web passed the friend checklist. See v49 and v50 above for follow-ups. |
| v31 · 3 passed | UP31, INT, LABEL26 |
| v27 · 21 passed | UP26, L2a, L11, L5, TERM26, HOME26, ROSTER26, B5–6, L4, S3, S3b, S4, S5, L1–3, L8, L10, L6–7, T1, A4, 19, D3 |
| v21 · 5 passed | UP21, QR21, KEY21, MFA2, A3 |
| v20 · 14 passed | P1, MFA1, R2, LIVE, P4, S1, C8, A1–2, C1, MFA3, MFA5, P9, P6b, 33 |

The v18 report identified **P1, P6** (install and deletion receipt), **M6, P5, P5b, INV** (signup, social links and invite), **C7, C5–6, C9, POST** (catalog, retry and request), **P2, B4** (invited student and request contact), **PAY, R1** (10-point transfer and password reset) and **P7, P8, P10, P11** (social deletion). **33** passed again on v20. **19** passed on v27. Keep those results tied to their tested builds.

</details>

## Local web test

**C10 · Local fixture only.** Follow the [local Expo and Supabase setup for C10](docs/backend-setup.md#local-web-fixture-for-c10). Use the legacy review for `ZZQB 501`, a code that never appeared in the catalog or its history. The Preview APK connects to a different backend. See the [Preview release check](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/preview-deployment.md#catalog-and-review-rollout) for that environment.
  1. In each local browser session, open **Courses → Browse course reviews**. Search for `ZZQB 501` and expect **Course not found** for both accounts.
  2. Clear both searches. Only the author should see this entry under **Your unlisted reviews**. If **Retry unlisted reviews** appears, resolve the load failure and retry before checking privacy.
  3. As the author, choose **Delete → Delete review**. Reload the directory and confirm the entry stays gone.

## Test Clu on Windows

Open the [web pilot](https://clu--pilot.expo.app/) in your browser. For phone-specific tests, install the separately shared [Android Preview APK](#android-preview-v50) on an Android device.

## Develop and verify

See the [backend design](docs/backend-plan.md) and [Preview release guide](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/preview-deployment.md). Group conversations and creator-made quests are deferred.

For the commands below, use the [candidate source](https://github.com/Marchosias405/Clu/tree/8c8e3e974faec8708b8b556aebab6e6ec507951b) with npm and Node 22.24.0 to match EAS. Configure a disposable local Supabase project using the [local setup instructions](docs/backend-setup.md#start-local-supabase). Keep real credentials out of source control. Run these checks from the repository root.

```sh
npm ci
npm run check
npm run security:check
npm run test:auth-ui
npm run test:auth-runtime
node --test scripts/release/preview.test.cjs scripts/release/preview-migrations.test.cjs scripts/release/preview-reader-proof.test.cjs scripts/test-build-dependencies.cjs
```

Run `npm audit` after dependency updates. The Expo SDK 54 adapters for [file matching](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/vendor/expo-cli-glob/README.md) and [archive extraction](vendor/expo-cli-tar/README.md) keep the CLI compatible with patched packages. Use `node --test scripts/release/client-bundles.test.cjs` to check Android and web exports offline.

Use `npm run web` or `npm run android` for development. The [security guide](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/SECURITY.md) covers local fixtures and temporary account cleanup. See the [social provider setup](docs/social-sign-in.md) for callback configuration.

The [CI workflow](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/.github/workflows/ci.yml) runs on pull requests regardless of the target branch. Before merging into `main`, update the branch, resolve review conversations and pass both required GitHub Actions checks.

- **Lint and typecheck** runs the client tests for student privacy, account isolation, sign-in, recovery and two-step verification. It checks tracked files for credentials. On PRs it also rejects newly introduced dependency vulnerabilities reported by GitHub at any severity, including development dependencies.
- **Database migrations and pgTAP** runs permission and browser tests against disposable local services. The cases include hidden profiles, private messages, blocked students, staff access and revoked sessions.
- **Student privacy and access checks** includes [security regression tests](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/.github/workflows/clu-security.yml) on the release candidate. These include checks for account separation and accidental inclusion of Android push credentials.

GitHub secret scanning and push protection are enabled. Dependabot opens security-fix PRs for supported alerts when a patch is available. They go through the same checks. CodeRabbit is optional. PR checks do not submit Expo builds. The [Preview workflow](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/.github/workflows/deploy-preview.yml) requires both jobs to pass on a push to `main`. The skip list covers README-only and selected CI changes. Screenshot assets count as other files.

For local app and database setup, follow the [backend setup guide](docs/backend-setup.md). For a hosted rollout, follow the [database guard installation and verification instructions](docs/backend-setup.md#installing-the-scope-guard-on-a-hosted-database).

Feature details are in the [course catalog](docs/spring-2027-course-catalog.md), [requests](docs/task-8-requests.md), [offers and points](https://github.com/Marchosias405/Clu/blob/8c8e3e974faec8708b8b556aebab6e6ec507951b/docs/task-9-offers.md), and [messaging](docs/task-10-messages.md) guides. [Apache 2.0 license](LICENSE)
