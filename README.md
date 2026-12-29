# Clu for SFU students

<a href="https://joinclu.app/"><img align="right" src="web/landing/assets/reading-raccoon.webp" width="96" alt="Clu’s raccoon reading a book"></a>

Find classmates, compare course reviews and trade help for points. Clu is piloting at Simon Fraser University.

**[Join Clu](https://clu--pilot.expo.app/sign-up)** (web pilot) · [Sign in](https://clu--pilot.expo.app/sign-in) · [Browse course reviews](https://clu--pilot.expo.app/courses/review-directory) · [Visit joinclu.app](https://joinclu.app/)

The [web pilot](https://clu--pilot.expo.app/) and Android Preview share accounts, messages and points. Use the same login on both. Production accounts and points are separate.

**Can’t finish a request on an older Android build?** [Sign in to the web pilot](https://clu--pilot.expo.app/sign-in) with the same account. Posters can complete or cancel under **Requests → My requests**. Helpers can leave under **My offers → View request**. If the pilot is down, ask the release owner for the [verified backup link](docs/preview-deployment.md#keep-a-second-way-to-reach-accepted-requests).

[Android Preview v42](#android-preview-v42) · [Project milestones](#project-milestones) · [Release status](#release-status) · [Remaining tests](#manual-phone-tests) · [Developer setup](#develop-and-verify)

## Inside Clu

| Course reviews | Classmates | Campus requests |
| --- | --- | --- |
| [<img src="docs/images/clu-reviews.png" width="250" alt="CMPT 225 review summary with difficulty, workload, recommendations and a grade distribution">](docs/images/clu-reviews.png) | [<img src="docs/images/clu-classmates.png" width="250" alt="Classmates with SFU verification badges, shared interests and message buttons">](docs/images/clu-classmates.png) | [<img src="docs/images/clu-requests.png" width="250" alt="Campus feed showing a delivery with one of two helpers selected, a study request and an event">](docs/images/clu-requests.png) |
| Compare student-reported grades and workload. | Find shared interests and start a conversation. | See who still needs help and what each helper earns. |

<details>
<summary>See how to post a delivery and offer help</summary>

| 1. Describe the task | 2. Set the reward | What helpers see |
| --- | --- | --- |
| [<img src="docs/images/clu-task.png" width="250" alt="New delivery form with title, pickup, drop-off and description">](docs/images/clu-task.png) | [<img src="docs/images/clu-points.png" width="250" alt="Two helpers at 25 points each with a posting expiry">](docs/images/clu-points.png) | [<img src="docs/images/clu-delivery.png" width="250" alt="A delivery route, poster verification and rating, plus Message and Offer help buttons">](docs/images/clu-delivery.png) |

</details>

Screens captured from the web app at phone size with fictional students, reviews and requests. Select an image to enlarge it.

## What’s complete

| Area | Available in Android Preview v42 and the web pilot |
| --- | --- |
| Accounts | Sign up with email, Google or Discord. Add an authenticator and a separate [backup email](docs/account-security.md#add-a-backup-email). Students who joined through Google or Discord can confirm Clu account deletion with that provider. |
| Profiles | Add an optional 150-character bio, interests, a photo and social links. Choose whether classmates can see your profile. A blue badge indicates SFU verification. |
| Courses | Read anonymous reviews with the author’s major when available. Open classmates from Home or reviews from Courses. Current courses stay visible through the break until the next term starts in Vancouver. |
| Requests | Post Delivery, Event help, Study help or Other in two steps. Set the number of helpers, points per person and expiry. Replace a helper or accept more offers before expiry. A withdrawn offer can be submitted again. |
| Points and ratings | Accepting a helper reserves their share. Completing the job pays the selected helpers. New individual ratings count immediately. The number beside a score counts distinct raters. |
| Messaging | Chat with a request poster before offering help. Tap a name or avatar to open the profile available to you. Classmate messaging requires SFU verification. The inbox shows unread counts and Android supports push alerts. |
| Leaderboard | The top 50 show points and major. Names start hidden. Sharing your name does not change your profile visibility. |
| Privacy and safety | Full classmate profiles require a verified viewer and both students sharing their profiles. Students can block, report and appeal. Admins can [correct warnings and suspensions](docs/admin-profile-reviews.md) and [review course imports](docs/admin-course-catalog.md). |

Verify your SFU email to receive **100 starting points**. An eligible inviter earns **50 points** once the invited student verifies. See **Profile → Your points** for the transactions.

<img src="docs/images/clu-referral-banner.png" width="620" alt="Clu’s raccoon holding a 50-point referral banner">

[Join Clu](https://joinclu.app/) tracks progress toward iPhone launch at **500 verified SFU students**. The counter uses Production accounts. It includes students who confirm an SFU sign-up address and those who verify an SFU address later. Preview activity stays separate.

## Project milestones

Clu started as a five-tab prototype. Phases 1–14 are implemented in Preview. Phase 15 is still in progress, with [device checks](#manual-phone-tests) and [launch work](#whats-left-before-launch) remaining.

| Phase | What we built and verified |
| --- | --- |
| **1. Build setup** | Linked Expo to EAS and configured development, Preview and Production build profiles. |
| **2. Android Preview** | Built and installed a signed APK that runs without a development server. Verified that v42 uses the same signing certificate as v41. |
| **3. Backend design** | Mapped student workflows to [Postgres tables and access rules](docs/backend-plan.md) for profiles, courses, requests, messages and points. |
| **4. Environments** | Set up local Supabase and separate Development, Preview and Production projects. Android Preview and the web pilot share the Preview database. |
| **5. Authentication** | Added email, Google and Discord sign-in, session restoration, cross-device password reset, authenticator protection and [backup email recovery](docs/account-security.md). |
| **6. Student profiles** | Added onboarding, photos, interests, optional social links, a 150-character bio, SFU verification badges and profile visibility controls. |
| **7. Courses and reviews** | Imported Fall 2026 and Spring 2027 offerings. Added class lists, anonymous reviews, grade charts, term transitions and [catalog management](docs/admin-course-catalog.md). |
| **8. Campus requests** | Built a two-step form for Delivery, Event help, Study help and Other. Added route details, filters, expiry, editing and cancellation. Older pickups appear under Delivery. |
| **9. Offers and points** | Added team selection, repeat offers after withdrawal, per-helper reservations and payouts, individual ratings, referral rewards and the top 50 leaderboard. |
| **10. Messaging** | Added real-time private chats, request conversations, read receipts, unread counts and profile access from the chat header. |
| **11. Notifications** | Connected the in-app inbox and Android push alerts to messages and offers. Confirmed background message delivery on a phone. |
| **12. Automated tests** | Added [continuous integration](.github/workflows/ci.yml) for app behavior, database permissions, two-student browser flows and security checks. Tested competing offers and points transfers. |
| **13. Accessibility and usability** | Improved large-text layouts, keyboard handling, loading states, reduced motion, confirmation dialogs and Android Back navigation. TalkBack checks remain open. |
| **14. Privacy and moderation** | Added blocking, reporting, appeals, account deletion, [admin corrections](docs/admin-profile-reviews.md) and in-app privacy and terms drafts. |
| **15. Release preparation** **(in progress)** | Published [Join Clu](https://joinclu.app/) and the [web pilot](https://clu--pilot.expo.app/), built the [Preview deployment workflow](docs/preview-deployment.md) and completed the v38 friend test. Google Play closed testing is pending. |

## Release status

| Version | Evidence |
| --- | --- |
| Preview v38 | The three-person test passed on Pixel 7, Samsung Android and web. Feedback from that session led to the changes below. |
| Preview v42 | A local Android APK and the web pilot are available. The APK signature matches v41. Preview includes the [request badges](supabase/migrations/20261227051922_request_verification_badges.sql) and [profile bio](supabase/migrations/20261227061400_optional_profile_bio.sql) migrations. The [ten deferred migrations](scripts/release/preview.cjs) stay separate. |
| [PR #57](https://github.com/Marchosias405/Clu/pull/57) | [Follow-up checks](https://github.com/Marchosias405/Clu/pull/57/checks) cover the profile timer, legacy draft dates, [team recovery](docs/preview-deployment.md#verify-the-fallback-before-relying-on-it) and [offer badge privacy](docs/preview-deployment.md#offer-badges-during-a-partial-deployment). Local testing passed 4,729 database assertions and 44 release checks. Rollout and device testing remain. |
| Production | A separate Supabase project, sign-in providers, email delivery and SFU verification are configured. The Production test APK received an SFU code. Recheck the release candidate against Production before Google Play closed testing. |

## What’s left before launch

- [ ] Finish the [manual phone tests](#manual-phone-tests) on Android and web. Record the version, device and result for each check. Carry earlier passes forward only as history.
- [ ] Review [PR #57](https://github.com/Marchosias405/Clu/pull/57). Obtain separate [database approval](docs/backend-setup.md#installing-the-scope-guard-on-a-hosted-database) for the [offer notice](supabase/migrations/20261227061405_offer_badge_notice.sql), [legacy client compatibility](supabase/migrations/20261227064831_legacy_request_compatibility.sql) and [versioned badge endpoints](supabase/migrations/20261227085244_request_badge_endpoints.sql) migrations before applying them to Preview.
- [ ] Run a fresh [SFU delivery check](docs/preview-deployment.md#sfu-verification-before-promotion). Test the updated web pilot and a locally signed APK together. Keep a [team-capable client](docs/preview-deployment.md#request-teams-and-rollbacks) available while any helpers have points reserved.
- [ ] Review the Production migration plan independently. Verify sign-in, recovery, email delivery, the SFU catalog worker, retention and cleanup, backup restoration and rollback on the intended release environment.
- [ ] Finalize the [privacy policy and terms](docs/privacy-and-terms-review.md), operator and support contacts, audience, store listing and Google Play disclosures. Verify monitoring and support procedures.
- [ ] Complete security and device checks before the Expo cloud build. Distribute the Production build through the Google Play closed track, collect tester feedback and confirm production access before public release.

## Android Preview v42

If an older app can’t finish an accepted request, [open the web pilot](https://clu--pilot.expo.app/sign-in) with the same Preview account. Under **Requests**, posters can complete or cancel a job in **My requests**. Helpers can leave a job in **My offers**. This applies even with one helper. If the pilot is unavailable, contact support before trying to transfer points again. See [pilot recovery](docs/preview-deployment.md#restore-an-approved-web-pilot).

**Clu-Preview-v42.apk** · 1.0.0 (42) · ARM64 · Pixel 7

Use the separately shared APK for Preview. If you already have v41, choose **Update** to keep your session and data. Stop if Android reports a signing conflict. The [web pilot](https://clu--pilot.expo.app/) works without an APK.

```text
SHA-256  d407f807b1759116bbe1e7326f627c78d2dfa51e8021a6d1250b140d93688531
```

## Manual phone tests

Use disposable accounts you control. Use public meeting locations and test points. Keep passwords, codes, QR images, email addresses and support references out of screenshots and reports. Mark a check **Waiting** if a required device, date or fixture is unavailable.

### Android and web on v42

- [ ] **Upgrade.** Record the current account and points, update in place and reopen twice. Check the same profile, messages, balance and history. A clean install leaves the upgrade check open.
- [ ] **Dialogs and navigation.** Add a course and cancel a request action. Confirm Clu’s own dialogs appear and cancellation leaves the request unchanged. Open Delete account twice. Android Back and **Keep my account** should both return to Profile and clear the form.
- [ ] **Server time.** Advance the phone clock two hours and then one day. Reopen Clu each time. Check access, course dates and Vancouver deadlines. Restore automatic time before testing authenticator codes.
- [ ] **Bios and badges.** Save a 150-character bio, check it on web, then clear it. Check hidden and blocked profiles. Compare verified and unverified posters and helpers. Badges must never reveal an email.
- [ ] **Policies.** Open Privacy and Terms from sign-in and Profile on both clients. Check the text, navigation and support links.

### Requests with friends

Use one poster and two helpers on separate Preview accounts. Compare wallets before and after each decision.

- [ ] **Post and edit.** Start a delivery without a campus, use Back and restore the draft. Confirm both locations, two helpers, points per person and expiry. Try Event help, Study help and Other. Check that Delivery includes older pickups. A fourth active post should be refused.
- [ ] **Offers and chat.** Message the poster, open the permitted profile, then withdraw and offer again with a new note. Check that one current offer remains, the old acceptance fails and private chats stay separate. Change the reward and require fresh agreement.
- [ ] **Team changes.** Select one helper and check the other can still offer. Add, remove and replace a helper, then have one leave. Check that each reservation moves or releases once. Also check decline, cancellation and archive.
- [ ] **Payment and ratings.** Complete a two-helper job and compare all three histories. Each helper receives their share once. Have one person rate first and check the recipient’s score. Repeat with the same rater on a different job and confirm the distinct rater count stays the same.
- [ ] **Expiry.** Leave one accepted job and one open post until the Vancouver deadline. Check that new offers stop and accepted work can still be completed.

### After PR #57 reaches Preview

- [ ] **Disclosure.** Compare an offer from v42 with one submitted after the new SFU notice. Check the offer list and contact view. Only the disclosed submission should show the helper’s badge. A missing badge does not indicate verification status. Confirm a failed submission keeps its note.
- [ ] **Compatibility.** Withdraw a resubmitted offer from an older client after refreshing. A stale withdrawal must fail. Older rating screens should wait for both submissions. A new client should show individually published scores and keep pending legacy ratings private. Verify that a session awaiting its second factor cannot load either view.
- [ ] **Sign-in and clocks.** Finish Google and Discord sign-in on web. Reopen a saved session during a clock-service outage. Keep Edit Profile open as server time returns. Check the visibility switch unlocks at the four-hour deadline without refreshing. Change device time zones and reopen a draft. Known Vancouver dates and unchanged server deadlines must stay intact. If an older Android draft lacks a reliable date, check that Clu asks you to choose it and keeps your other edits after reopening.

### Account protection and recovery

Use a disposable student account with a working authenticator. Keep the original authenticator entry until each test is complete. Follow the [full recovery walkthrough](docs/account-security.md#recovery-phone-checks) on Android and web. Record whether each message arrived in Inbox, Spam or neither.

- [ ] **TWO, MFA13.** Sign in on two devices. Enroll on one and check that the other stops receiving private activity until challenged. After verification, confirm the enabled status, backup options and removal controls on both devices.
- [ ] **MFA4.** Use [Forgot Password](https://clu--account.expo.app/udbijakeasbvoycjyghe/reset-password.html) on an enrolled account. The authenticator must succeed before the new password can be saved. Try the new login and recheck protection.
- [ ] **MFA7, MFA8.** Under **Profile → Two-step verification**, add a different backup email. Reject a linked sign-in address. Verify the new address, interrupt delivery and retry. Replace it and check that a stale screen cannot remove the replacement.
- [ ] **MFA10, MFA10W, MFA15.** Sign out everywhere. Choose **Use my backup email** and enter the latest code in that session. Repeat on web with a fresh code. Separately check the verified SFU fallback on an eligible account without a custom backup. Use TalkBack to check the invalid-address error.
- [ ] **MFA9, MFA11.** Reject mismatched, expired, replaced, reused and cross-session codes. Check the inactive-backup notice and staff restrictions. A support reference alone must leave the account locked. Stop on any rate limit.
- [ ] **MFA12, MFA12b.** Check ordinary access, protected settings, password changes and deletion during temporary access. Try signing out. On a separate session wait eight hours and confirm access ends.
- [ ] **MFA6, OFF, MFA6W.** Remove the backup email and confirm the authenticator still works. On Android and web, cancel authenticator removal and try a wrong code before confirming with a valid one. Interrupt removal, reconnect and check the status before retrying. Verify sign-in, notifications and re-enrollment. A backup email needs fresh verification after re-enrollment.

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
- [ ] **A11 · Overlapping suspensions.** Correct the warning behind one suspension. Check that the unrelated suspension remains and the student gets the right notice.
- [ ] **A12 · Clock difference.** On a test device with a fast clock, check that the server determines whether a suspension is still active and can be removed.
- [ ] **A13 · Interrupted warning.** Interrupt a short-note save and retry the same action. Check the student receives one warning and one notice. Never send another warning just to check the first.

### Course catalog

- [ ] **C10 · Check unlisted reviews.** Use authorized test reviews absent from the catalog and its history. Search as author and peer, then clear the search. Only the author sees **Your unlisted reviews**. Delete one test entry on Android and verify on web, then reverse with another entry.
- [ ] **C10a · Check an older client.** On a spare device, search a retained code in an older build. Only the author sees their delete-only entries. Verify no editing, public scores or unrelated removals. Keep the current build on the Pixel.
- [ ] **FETCH · Check the Preview worker.** Confirm the deployed revision and advancing heartbeat. Use only a designated test term with weekly refresh off and no open job. Fetch, review and discard that test fetch alone.

For **C2–C4** use an [isolated disposable catalog and worker](docs/admin-course-catalog.md). Never publish these tests to shared Preview.

- [ ] **C2 · Validate settings.** Reject invalid dates, overlaps and duplicates. Save valid dates and a refresh preference and reopen to check them.
- [ ] **C3 · Review and discard.** Fetch from SFU, leave and return. Compare added, changed and missing counts with the lists. Discard and check existing offerings, enrollments and reviews stay unchanged.
- [ ] **C4 · Publish once.** Confirm unacknowledged gaps prevent approval. Approve in the disposable catalog and check each change appears once. Retain enrollments, reviews and courses missing from the fetch.

### Term change

- [ ] **ROLL26 · Observe the Spring changeover.** On January 5, 2027 in Vancouver, compare students with and without Spring courses. Keep automatic time on. Check within a minute, resume and reopen. Fall moves to Previous Terms, its roster closes and Spring becomes current. If missed, wait for the next real boundary.

### Previously recorded results

| Physical build | Passed IDs |
| --- | --- |
| v38 · Three-person test | Pixel 7, Samsung Android and web passed the friend checklist. The revised request and profile flows need their own retest. |
| v31 · 3 passed | UP31, INT, LABEL26 |
| v27 · 21 passed | UP26, L2a, L11, L5, TERM26, HOME26, ROSTER26, B5–6, L4, S3, S3b, S4, S5, L1–3, L8, L10, L6–7, T1, A4, 19, D3 |
| v21 · 5 passed | UP21, QR21, KEY21, MFA2, A3 |
| v20 · 14 passed | P1, MFA1, R2, LIVE, P4, S1, C8, A1–2, C1, MFA3, MFA5, P9, P6b, 33 |

The v18 report identified **P1, P6** (install and deletion receipt), **M6, P5, P5b, INV** (signup, social links and invite), **C7, C5–6, C9, POST** (catalog, retry and request), **P2, B4** (invited student and request contact), **PAY, R1** (10-point transfer and password reset) and **P7, P8, P10, P11** (social deletion). **33** passed again on v20. **19** passed on v27. Keep those results tied to their tested builds.

## Try a fictional student account

In a build that includes the [student demo](docs/student-demo.md), scroll down on either sign-in or account creation and tap **Explore demo**. Try classmates, course reviews, requests, points, messages and reports with sample data. **Exit demo** resets the session. No SFU email or password is needed.

## Local web test

**C10 · Local fixture only.** Follow the [local Expo and Supabase setup for C10](docs/backend-setup.md#local-web-fixture-for-c10). Use the legacy review for `ZZQB 501`, a code that never appeared in the catalog or its history. The Preview APK connects to a different backend. See the [Preview release check](docs/preview-deployment.md#catalog-and-review-rollout) for that environment.
  1. In each local browser session, open **Courses → Browse course reviews**. Search for `ZZQB 501` and expect **Course not found** for both accounts.
  2. Clear both searches. Only the author should see this entry under **Your unlisted reviews**. If **Retry unlisted reviews** appears, resolve the load failure and retry before checking privacy.
  3. As the author, choose **Delete → Delete review**. Reload the directory and confirm the entry stays gone.

## Test Clu on Windows

Open the [web pilot](https://clu--pilot.expo.app/) in your browser. For phone-specific tests, install the separately shared [Android Preview APK](#android-preview-v42) on an Android device.

## Develop and verify

Clu uses Expo, React Native, TypeScript and Supabase Postgres. See the [backend design](docs/backend-plan.md) and [Preview release guide](docs/preview-deployment.md). Group conversations and creator-made quests are deferred.

Use Node 22.24.0 and npm. In the source checkout, run these checks.

```sh
npm ci
npm run check
node --test scripts/release/preview.test.cjs scripts/release/preview-migrations.test.cjs scripts/test-build-dependencies.cjs
```

The [CI workflow](.github/workflows/ci.yml) runs on pull requests regardless of the target branch. Before merging into `main`, update the branch, resolve review conversations and pass both required GitHub Actions checks.

- **Lint and typecheck** runs the client tests for student privacy, account isolation, sign-in, recovery and two-step verification. It checks tracked files for credentials. On PRs it also rejects newly introduced dependency vulnerabilities reported by GitHub at any severity, including development dependencies.
- **Database migrations and pgTAP** runs permission and browser tests against disposable local services. The cases include hidden profiles, private messages, blocked students, staff access and revoked sessions.

GitHub secret scanning and push protection are enabled. Dependabot opens security-fix PRs for supported alerts when a patch is available. They go through the same checks. CodeRabbit is optional. PR checks do not submit Expo builds. The [Preview workflow](.github/workflows/deploy-preview.yml) requires both jobs to pass on a push to `main`. The skip list covers README-only and selected CI changes. Screenshot assets count as other files.

For local app and database setup, follow the [backend setup guide](docs/backend-setup.md). For a hosted rollout, follow the [database guard installation and verification instructions](docs/backend-setup.md#installing-the-scope-guard-on-a-hosted-database).

Feature details are in the [course catalog](docs/spring-2027-course-catalog.md), [requests](docs/task-8-requests.md), [offers and points](docs/task-9-offers.md), and [messaging](docs/task-10-messages.md) guides. [Apache 2.0 license](LICENSE)
