# Course catalog for admins

Open **Profile → Admin tools → Course catalog**. The first source is Simon Fraser University. Regular students and moderators cannot access the admin screen or call the management API.

## Add an announced semester

1. Choose **Add semester**. Select the year with **Earlier year** or **Later year**, then choose **Spring**, **Summer** or **Fall**. Check the dates shown below the seasons.
   - For SFU terms with [reviewed dates](../src/lib/semesterDates.ts), Clu fills in those dates.
   - For other terms, Clu uses four full months. Spring runs January through April, Summer runs May through August, and Fall runs September through December.
2. Choose whether to turn on **Weekly refresh**. It starts off. Save the semester. This makes the calendar entry visible immediately. A matching historical review placeholder keeps its original ID. The server rejects duplicate terms, past semesters, dates outside the chosen year and overlapping date ranges.
3. Choose **Fetch from SFU**. A server process collects published outlines. You can leave the app while it runs. The screen checks every ten seconds while waiting. **Refresh status** reloads the latest state.
4. Open **Review changes**. Each page covers up to 30 offerings. Compare titles, campuses, units, delivery modes, sections and active status. A campus change appears as a new offering alongside a missing one. Missing rows stay intact. A previously closed or archived offering that reappears will be marked as changing to active.
5. Use **Approve changes → Confirm approval** to apply the whole reviewed set. If there are errors or quarantined records, check the source and explicitly accept partial coverage or discard and retry later. **Discard** also cancels a queued or running request. Late responses cannot publish anything.

Every approval checks the saved snapshot against the live term and course records. If another import changed the catalog, discard the outdated review and fetch again. Reviews expire after seven days. A repeat fetch ignores timestamp-only changes. Approval updates existing IDs in place and leaves missing courses, memberships and course reviews alone.

The [SFU collection rules](spring-2027-course-catalog.md#scope) still apply. The catalog lists undergraduate offerings with at least three units. The worker records section provenance and excludes instructor contact details. Clu does not register students with the university.

## Run the backend

The [catalog migration](../supabase/migrations/20261218174148_admin_course_catalog.sql) follows the [student profile administration migration](../supabase/migrations/20261218163924_admin_student_profiles.sql). The [catalog timing safeguards](../supabase/migrations/20261218220000_catalog_review_guards.sql) check the semester, lease and review deadlines after waiting for database locks. Follow the [database guard procedure](backend-setup.md#installing-the-scope-guard-on-a-hosted-database) before any hosted change. The app build and database migrations alone do not start the worker.

1. Apply the migrations in timestamp order in a disposable environment. The first worker check or admin visit discovers existing terms with official SFU offerings. Manual courses and unrelated terms stay outside catalog management.
2. On a trusted Node 22 server, configure `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` for the same project in a secret store. The worker requires HTTPS for hosted Supabase projects and local loopback connections. Keep the privileged key out of the app, Expo public variables, logs and repository. It has broad database privileges beyond this worker API.
3. From the checkout, start one supervised process with `npm run catalog:worker -- --loop`. It polls every 30 seconds. For a trusted external scheduler, `npm run catalog:worker -- --once` checks the calendar and handles at most one job. The two-hour deadline for collection and staging starts after the worker claims a job. Set the scheduler timeout above two hours to allow for the claim, cache cleanup and final call to report a failure. Use temporary storage with enough free space for a fresh cache per job.
4. Confirm **Last worker check** advances, then try a manual fetch and discard it before enabling scheduled checks. The next weekly refresh becomes due seven days after you enable it or request a manual fetch. A scheduler check queues it once the semester has no open fetch or review, provided refresh is still on and the semester has not ended. Turning off refresh prevents new scheduled fetches. Discard any open job separately.

The worker and admin dashboard drive calendar rollover. A term is current from its first day through its final day in the school's time zone. After that, new fetches and approvals stop. You can still turn off weekly refresh for cleanup. The worker claims the oldest eligible job, skipping ended semesters. It renews a 30-minute lease every minute, including during long fetches. If it stops, jobs stay queued or eventually expire and unattended rollover pauses until the next check. No client or browser needs to stay open when the worker is running.

**Between terms**, Home and Courses → Current Term keep showing the student's saved courses from the most recent semester that started. On the next semester's start date in Vancouver, those courses move to Previous Terms even if the student has no new courses. Enter the next semester in the calendar before it starts.

Tap a course on Home to open Classmates. Under Courses, use the Classmates button for the roster or the course title for reviews. During the break, the roster is limited to students who joined by the final exam day and stayed enrolled. Adding or rejoining after exams does not grant access. To message a classmate from the roster during the break, the sender must be SFU verified and both students must share their profiles. Blocks and suspensions still apply.

Stopping the worker leaves its service-role credential valid. Restrict access to the host and secret store. If you suspect exposure, isolate the host and coordinate credential rotation with the owners of all services using the key. Update `SUPABASE_SERVICE_ROLE_KEY` in the worker's secret store and restart the supervised worker on a trusted host. It reads the key at startup. Verify the dependent services and confirm **Last worker check** advances after the restart before resuming imports.

## Access and recovery

- `admin_course_catalog` verifies the live session, account standing and enabled admin role on every request, including preview pages and approvals. A role in user-editable metadata has no effect. Private tables have row-level security, no direct client grants and database guard coverage.
- `catalog_worker` accepts only service-role calls for claiming, renewing, failing or staging. It has no approval action. The server validates term identity, campus, SFU URLs, sections, units and timestamps. It rejects empty or duplicate snapshots, conflicts with unmanaged rows and older source data. An admin cannot upload arbitrary rows through the management API.
- Failed or expired jobs leave the published catalog intact. Check worker connectivity and retry. If the worker cannot confirm staging, refresh the dashboard and check for a ready review before retrying. After an uncertain approval, refresh the dashboard before doing anything else. The database retains job counts, timing, requester and decision details. Pending snapshots are cleared after a decision or expiry.
- To pause collection, disable weekly refresh and stop the worker. This also pauses unattended rollover. To correct published course details, review a fresh import. For calendar corrections or unintended additions, preserve IDs and follow the database guard procedure for a separately reviewed repair. Never reset the database to undo an import.

## Add another university later

The [worker adapter registry](../scripts/catalog-worker.cjs) maps a university code to a trusted collector. The admin screen gets names and time zones from the server. Scheduling, preview, approval and audit history use a common offering format. Add a source-specific collector and server validator, configure the registry and add fixtures for the school's calendar, campuses and eligibility rules.

The pilot still uses one public calendar and a shared campus namespace. Before operating multiple universities in one database, scope public term keys, campus identities, course lookup, reviews, memberships and staff access by university. Extend the existing SFU-only source constraint and test that identical course codes and dates remain isolated. Registering a second source alone does not provide that isolation.

## Verification

Run `npm run check` and `npm run test:catalog`. On a disposable database, run `supabase test db` including the [admin and worker tests](../supabase/tests/admin_course_catalog.test.sql). The [phone checklist](../README.md#course-catalog) is separate. No external SFU requests or hosted changes are needed for the automated catalog tests.
