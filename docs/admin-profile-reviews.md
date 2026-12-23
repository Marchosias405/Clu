# Admin profile reviews

1. Open **Profile → Admin tools → Student profiles** and select the student. Check their name and short account ID.
2. Write a short note the student will see, such as **Spam**. Choose **Warn student** or **Suspend for 7 days**, check the consequence and confirm once.
3. To fix a mistake, find the date and note under **Correct a mistake**. Choose **Lower warning count** to remove that warning or **Remove suspension** to end that suspension while keeping the warnings. Choose **Confirm removal**. The student can also appeal through **Account decisions & appeals**.

Every third warning starts a seven-day suspension. Removing a warning that contributed to it ends that suspension. Other suspensions stay in place. If the profile or warning count changes before you confirm, choose **Review latest item** and check the updated details.

## Review reports

Open **Review reports** and choose **Unresolved** or **Resolved**. Open a report to change its status. The staff note is optional. Changing status alone never warns or suspends a student.

Admins can act directly on an unresolved report and correct the specific action from the original report, even after the report is resolved. The same note and confirmation rules apply. Keep the reporter’s name private. Direct profile actions stay out of both report lists.

## Preview rollout

Preview has all three updates below. For another environment, apply them in order after the earlier profile and warning migrations. Follow the [hosted database guard](backend-setup.md#installing-the-scope-guard-on-a-hosted-database) before any hosted changes.

1. [Short student notices](../supabase/migrations/20261223210000_short_student_notices.sql) changes note validation for warnings, suspensions and their private records. Student complaints and content removal keep their existing minimum lengths.
2. [Simple report review](../supabase/migrations/20261223210100_simple_report_review.sql) groups existing open reports under **Unresolved** and closed reports under **Resolved**. It lets admins act on open reports without changing their status first.
3. [Student corrections](../supabase/migrations/20261223210200_student_moderation_corrections.sql) adds admin-only functions, records who made each correction, and updates how Clu calculates suspensions and displays notices. It preserves earlier decisions and checks admin access again on every change.

These updates leave existing student data and report statuses in place. If a step fails, pause the rollout before distributing the client. If a correction has already been recorded, preserve the audit columns and suspension calculation while preparing a reviewed fix. Run the [correction tests](../supabase/tests/student_moderation_corrections.test.sql) on a disposable database.

### Follow-up for suspension notices

The [suspension outcome migration](../supabase/migrations/20261223232730_student_suspension_outcomes.sql) follows the three admin updates and still needs separate Preview approval. It updates two existing functions. It leaves stored actions, earlier notifications and access policies unchanged at installation.

When a correction ends an automatic suspension, the student's bell explains the result and the third warning's entry reflects the change. **Account decisions & appeals** shows whether that specific suspension ended, even when a separate suspension still blocks access. Older servers keep the historical third-warning label until the migration is deployed.

On a disposable student, issue three warnings and a separate suspension. Remove the first warning. Verify both bell entries, two remaining warnings and the end of only the automatic suspension. Remove the separate suspension and confirm access returns.

### Earlier migrations

Apply the [direct warning migration](../supabase/migrations/20261218220400_direct_warning_confirmation.sql) followed by the [report warning migration](../supabase/migrations/20261218220500_report_warning_confirmation.sql) before distributing the matching admin client. Both paths compare the confirmed count under the student's profile lock. A warning on another report or a successful appeal can change this count while a report stays open. A conflict leaves the report unchanged and sends no notice. Choose **Review latest report** and check the consequences again.

Exact retries return the original decision when the client can restore the saved action. Older clients can issue a first warning, but must upgrade to issue subsequent warnings. Pause warnings if the rollout is interrupted. Check both RPC signatures and the [two-admin phone tests](../README.md#admin-profile-reviews) before resuming.

The intended project is Clu Preview (`udbijakeasbvoycjyghe`). The [initial admin profile migration](../supabase/migrations/20261218163924_admin_student_profiles.sql) precedes the [profile edit concurrency fix](../supabase/migrations/20261218220100_profile_link_concurrency.sql). Check migration history and apply only pending changes. Follow the [database safeguards](backend-setup.md#installing-the-scope-guard-on-a-hosted-database) and get specific maintainer approval before submitting each migration. Deploy the matching client after the migrations succeed.

- **Access.** The private view `safety_private.reviewable_students` and the two RPCs `list_admin_student_profiles` and `get_admin_student_profile` let active admins review completed student profiles, including hidden and suspended accounts. They exclude enabled staff, deleted accounts, private social links, account email and messages. The migration grants no staff role.
- **Photos.** The new policy on `storage.objects` permits a live admin session to fetch a student's current photo through authenticated GET. It grants no additional listing or URL signing rights. An ordinary student may still have a cached photo or an earlier signed link until it expires.
- **Enforcement.** The migration updates `safety_private.direct_target` and `courses_private.get_course_classmates` and adds a restrictive read policy on `public.profiles`. During suspension, peers lose access to the class roster entry and profile without changing either privacy preference. An admin action uses the existing report, standing, notice and appeal workflow.
- **Rows and locks.** The initial migration changes no existing student rows. It briefly locks `public.profiles`, `storage.objects`, `public.profile_interests`, `public.profile_social_links` and `safety_private.enforcement_actions`. It stops on lock contention. A trigger rejects blank or undersized notices on future warnings and suspensions.
- **Concurrent edits.** The follow-up migration briefly locks the three profile tables. It changes no existing student rows. Admins can read the same profile concurrently. Student profile, interest and link edits serialize per student. A conflicting profile edit may need a retry. Interest and link edits, including deletions, advance one private timestamp in `safety_private.profile_review_edits` without updating the parent profile. The admin review uses the later of the profile and child edit timestamps. If a student is editing while an admin tries to act, reload the profile and review it again. Authorized account deletion skips the revision write while it clears child rows and hides the account.
- **Names and notices.** Admins see **Unnamed student** beside the account ID when a completed profile has a legacy name made of spaces or other whitespace. Missing names remain excluded. New whitespace-only names are rejected. Warning and suspension notes accept 1–2,000 characters after trimming whitespace, including nonbreaking spaces.

## Recovery

### Before rolling back an admin client

Earlier builds can display recorded warnings and suspensions with short notes. They reject a **saved, unconfirmed action with a 1–9 character note** locally before asking the server whether it succeeded. A missing response can mean the action already took effect.

1. Pause new admin actions. Keep the short-note migration in place. On each affected device, keep the original admin session and app data. Signing out, changing accounts, uninstalling or clearing site data can erase the saved operation.
2. Reopen the same student, item or report in a compatible client (v30 or later with short-note support). If the earlier client is already installed, update in place with a correctly signed build and a higher version code. On web, restore the compatible client at the same origin in the same browser profile.
3. Choose **Retry saved action**. This reuses the operation ID, note and original confirmation details. It retrieves the receipt if the action committed, or attempts the original submission if it did not. Never lengthen the note or submit a new action to check the outcome.
4. Confirm the receipt and current warning count or suspension. If the server reports a conflict, review the latest details. If the session or saved attempt is missing, stop and have an authorized operator check the action history before considering any new decision.

Keep a compatible client available until every pending action is reconciled. For a rollback build, retain the short-note validation in [moderationEnforcement.ts](../src/lib/moderationEnforcement.ts) and [directModeration.ts](../src/lib/directModeration.ts) together. Run `npm run test:direct-moderation` to check the original operation survives a rejected restore and retries unchanged for both reports and direct actions.

### Database recovery

Each migration rolls back its own transaction on error. If a problem appears after commit, pause the rollout and review a corrective migration with the maintainer. Keep revision tracking active while admins can issue sanctions. With maintainer approval, revoke the new directory and detail function grants, withdraw the admin photo policy and restore the previous client. For a complete reversal, use a reviewed follow-up migration to restore the [previous direct target resolver](../supabase/migrations/20261114082728_direct_admin_actions.sql) and [class roster function](../supabase/migrations/20261202112816_reciprocal_classmate_visibility.sql), then remove the new policies, triggers, functions and view in dependency order. Preserve all warnings, suspensions, appeals, notices and audit history. Use **Correct a mistake** for individual actions.

Repeat the [database tests](../supabase/tests/admin_student_profiles.test.sql) on a disposable database and the [phone checks](../README.md#admin-profile-reviews) against the matching build.
