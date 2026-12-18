# Admin profile reviews

Open **Profile → Admin tools → Student profiles**. Search by display name and compare the short account ID with the one on the confirmation screen. Describe the problem and the change the student needs to make. The student receives the explanation in Clu and can appeal through **Account decisions & appeals**.

Clu uses the existing warning cycle and seven-day suspension. Each third effective warning also suspends the account. A profile edit can invalidate an open review. Reload it and check the content again before confirming.

## Preview rollout

The intended project is Clu Preview (`udbijakeasbvoycjyghe`). This plan covers only [20261218163924_admin_student_profiles.sql](../supabase/migrations/20261218163924_admin_student_profiles.sql). Follow the [database safeguards](backend-setup.md#installing-the-scope-guard-on-a-hosted-database) and get specific maintainer approval before submitting it. Deploy the matching client after the migration succeeds.

- **Access.** The private view `safety_private.reviewable_students` and the two RPCs `list_admin_student_profiles` and `get_admin_student_profile` let active admins review completed student profiles, including hidden and suspended accounts. They exclude enabled staff, deleted accounts, private social links, account email and messages. The migration grants no staff role.
- **Photos.** The new policy on `storage.objects` permits a live admin session to fetch a student's current photo through authenticated GET. It grants no additional listing or URL signing rights. An ordinary student may still have a cached photo or an earlier signed link until it expires.
- **Enforcement.** The migration updates `safety_private.direct_target` and `courses_private.get_course_classmates` and adds a restrictive read policy on `public.profiles`. During suspension, peers lose access to the class roster entry and profile without changing either privacy preference. An admin action uses the existing report, standing, notice and appeal workflow.
- **Rows and locks.** The migration changes no existing student rows. It briefly locks `public.profiles`, `storage.objects`, `public.profile_interests`, `public.profile_social_links` and `safety_private.enforcement_actions`. It stops on lock contention. New triggers update the parent profile timestamp on future interest and link edits and reject blank or undersized notices on future warnings and suspensions.

## Recovery

An error during the migration rolls back the transaction. If a problem appears after commit, pause the client rollout. With maintainer approval, revoke the new directory and detail function grants, withdraw the admin photo policy and restore the previous client. For a complete reversal, use a reviewed follow-up migration to restore the [previous direct target resolver](../supabase/migrations/20261114082728_direct_admin_actions.sql) and [class roster function](../supabase/migrations/20261202112816_reciprocal_classmate_visibility.sql), then remove the new policies, triggers, functions and view in dependency order. Preserve all warnings, suspensions, appeals, notices and audit history. Correct a mistaken action through the existing appeal process.

Repeat the [database tests](../supabase/tests/admin_student_profiles.test.sql) on a disposable database and the [phone checks](../README.md#admin-profile-reviews) against the matching build.
