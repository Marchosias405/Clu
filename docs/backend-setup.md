# Clu Backend Setup

For Google and Discord sign-in, follow the [provider setup and phone checks](social-sign-in.md).

## Purpose

This guide explains how to configure and run the Clu Supabase foundation.

Task 4 only establishes the backend and environment foundation. It does not migrate profiles, courses, requests, offers, conversations, messages, or notifications.

For the full architecture, see `docs/backend-plan.md`.

## Current Environment Structure

The [Preview deployment guide](preview-deployment.md) covers the GitHub Actions release workflow and its setup.

| Environment | Supabase backend | EAS environment |
|---|---|---|
| Local | Local Supabase through Docker | Local `.env.local` |
| Development | Clu Development | `development` |
| Preview | Clu Preview | `preview` |
| Production | Not created yet | `production` reserved |

The repository is linked to the hosted Development project. Do not relink it to Preview unless a later deployment procedure explicitly requires it.

## Required Software

Install:

- Node.js
- npm
- Docker Desktop
- Git
- PowerShell
- Expo and EAS access
- Supabase account access

The Task 4 setup was verified with:

- Node.js 22.11.0
- npm 11.2.0
- Supabase CLI 2.109.1
- Docker Desktop 29.1.3

One dependency reports an engine warning with Node 22.11.0 and prefers Node 22.13.0 or newer in the Node 22 release line. The current checks still pass.

Verify the tools:

```powershell
node --version
npm --version
docker --version
npx supabase --version
npx eas-cli@latest whoami
```

## Install Project Dependencies

From the repository root:

```powershell
npm install
```

Do not run `npm audit fix --force` without reviewing the dependency changes.

## Environment Variables

Clu uses these public Expo variables:

```text
EXPO_PUBLIC_APP_ENV
EXPO_PUBLIC_SUPABASE_URL
EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY
```

Only public client configuration may use the `EXPO_PUBLIC_` prefix.

Never place any of the following in Expo client configuration:

- Supabase secret key
- Service-role key
- Database password
- Supabase access token
- Private server credentials

## Create the Local Environment File

Copy the example file:

```powershell
Copy-Item .env.example .env.local
```

Open it:

```powershell
notepad .env.local
```

For local development, use:

```text
EXPO_PUBLIC_APP_ENV=development
EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<local publishable key>
```

Replace the placeholder with the local publishable key shown by the Supabase CLI.

Do not place secret, service-role, JWT, or database credentials in `.env.local`.

Verify that Git ignores the file:

```powershell
git check-ignore -v -- .env.local
git status --short --untracked-files=all
```

`.env.local` must not appear as an untracked or modified file.

## Start Local Supabase

Start Docker Desktop first.

Then run:

```powershell
npx supabase start
```

View the local service status:

```powershell
npx supabase status
```

Default local endpoints:

```text
API: http://127.0.0.1:54321
Database: port 54322
Studio: http://127.0.0.1:54323
Mailpit: http://127.0.0.1:54324
```

Do not paste complete `supabase status` output into public chats because it can display local development credentials.

## Open Supabase Studio

After the local stack starts, open:

```text
http://127.0.0.1:54323
```

Supabase Studio can be used to inspect the local database, authentication records, storage, and SQL state.

## Local web fixture for C10

Use a disposable local checkout and local Supabase with the migrations and seed from the same revision. The [owner-list migration](../supabase/migrations/20261218220200_own_unlisted_reviews.sql) must be installed. The [automated test](../supabase/tests/historical_course_reviews.test.sql) rolls back its rows, so the browser check needs its own fixture.

1. [Start local Supabase](#start-local-supabase) and [configure the development environment](#create-the-local-environment-file) with `http://127.0.0.1:54321` and the local publishable key. Run `npm run web -- --clear`. Confirm the app's requests go to that local API.
2. In two separate browser profiles, create and finish onboarding two local accounts. Use `review-a@example.org` for the author and `review-b@example.org` for the other student.
3. In [local Studio](http://127.0.0.1:54323) only, open **SQL Editor** and run this once. It recreates a review written before catalog checks existed. Omitting a course from a later import leaves its catalog entry intact and cannot reproduce this case.

```sql
insert into course_reviews_private.reviews
  (author_id, term_id, course_code, difficulty, workload, recommend, comment)
select p.id, t.id, 'ZZQB 501', 3, 4, true, 'Historical review.'
from auth.users u
join public.profiles p on p.id = u.id
cross join public.academic_terms t
where u.email = 'review-a@example.org'
  and p.onboarding_completed_at is not null
  and t.code = '2026-spring'
  and course_reviews_private.review_title('ZZQB 501') is null
returning course_code;
```

Expect exactly one row. If it is missing, check the account, seed and migrations. Keep existing catalog and history entries intact. Complete [C10 in the local web app](../README.md#local-web-test) to remove the test review.

## Local Database Reset

Reset the local database from version-controlled migrations:

```powershell
npx supabase db reset --local
```

This command recreates the local database, applies migrations from `supabase/migrations`, and runs `supabase/seed.sql`.

A reset deletes local database records. It does not delete data from hosted Supabase projects.

## Create a Migration

Create a migration with a descriptive lowercase name:

```powershell
npx supabase migration new descriptive_migration_name
```

Edit the generated SQL file under:

```text
supabase/migrations/
```

Test the full migration history locally:

```powershell
npx supabase db reset --local
```

Schema changes must be stored in migrations. Do not rely on manual dashboard changes as the permanent source of truth.

Task 4 does not create application tables.

## Seed Data

Local development seed data belongs in:

```text
supabase/seed.sql
```

Seed data is loaded automatically by:

```powershell
npx supabase db reset --local
```

Seed data must contain only fake development records.

Never add real student data, production credentials, private messages, or personal information.

## Installing the scope guard on a hosted database

At the first rollout of this guard on **each** hosted project, check its history and catalog in a fresh owner connection, even if the CLI reports an empty plan.

```sql
select to_regclass('supabase_migrations.schema_migrations') as history_table,
       to_regclass('migration_guard_private.protected_relations') as registry,
       to_regprocedure('migration_guard_private.verify_scope_enrollment()') as verifier;
```

When `history_table` exists, run the version query.

```sql
select exists (
  select 1 from supabase_migrations.schema_migrations where version = '20261211035358'
) as version_recorded;
```

If the history table is absent, skip the version query. On a fresh project with neither guard object, review the full initial migration plan and follow the installation procedure below. On an existing project without history, establish which migrations actually ran before approving a push.

When history exists, a pending version with both guard objects absent follows the installation procedure below. For a recorded version with both objects present, confirm the recorded version came from the reviewed SQL and run the verifier before accepting the installation. If history and objects disagree, or an earlier body was applied under that version, pause the rollout. Preserve existing history and registrations. Prepare and test a **new, later migration** against the installed revision and run the enrollment check before resuming schema changes.

When the pending plan includes `20261211035358_guard_protected_scope_changes.sql`, the database owner needs a schema-maintenance window. A transaction that started changing tables before the new event triggers became visible could otherwise commit after the initial table inventory. Use the existing approval for the exact deployment plan.

1. Before approving the plan, pause other migration jobs, dashboard schema edits, scheduled DDL and service or extension upgrades on the target project. Have each schema writer finish or roll back its open transactions, including idle and queued sessions. Resolve prepared transactions with their owners. If an external writer's pause cannot be confirmed, postpone installation. Ordinary student requests can continue.
2. Keep the window open through the approved push. The migration checks for other sessions' held or waiting exclusive table locks and prepared transactions, then registers the tables and verifies their coverage before commit. If installation stops, inspect the cause and remote migration history before retrying.
3. After commit, open a **fresh connection** to the verified project as the database owner. Run `select migration_guard_private.verify_scope_enrollment();`. Successful completion confirms current registrations and their required truncate triggers, including scope registration for foreign tables. Record the result alongside the project, commit and migration approval. Resume schema changes only after this check succeeds.
4. If verification fails, keep the window open. In an owner `psql` session on the verified project, run this read-only inventory. It lists every unregistered table covered by the scope rules or still carrying a guard. Each entry contains the OID, schema, table name and whether the table is currently in scope. Compare the entire list with the reviewed schema. Investigate moved tables, mismatched registrations or unexpected trigger definitions separately.

```sql
\set ON_ERROR_STOP on
select $query$
  select coalesce(jsonb_agg(jsonb_build_array(c.oid::text,n.nspname,c.relname,
    migration_guard_private.protected_schema(n.nspname)) order by c.oid),'[]'::jsonb) as missing
  from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
  where c.relkind in ('r','p','f') and c.relpersistence <> 't'
    and not exists (select from migration_guard_private.protected_relations r where r.relation_id=c.oid)
    and (migration_guard_private.protected_schema(n.nspname) or exists (
      select from pg_catalog.pg_trigger t where t.tgrelid=c.oid and t.tgname='clu_guard_truncate'
        and t.tgfoid='migration_guard_private.guard_truncate()'::regprocedure))
$query$ as inventory_sql \gset
:inventory_sql;
```

5. Obtain the maintainer's approval for the project and the exact list of missing registrations. In the same session paste that reviewed JSON at the prompt. The transaction holds the guard's DDL fence, rechecks every identity and restores the full set together. An empty, changed or out-of-scope list stops the repair.

```sql
\prompt 'Paste the approved JSON array (or [] to cancel): ' approved
begin;
set local lock_timeout = '5s';
select singleton from migration_guard_private.schema_ddl_fence where singleton for update;
:inventory_sql \gset
select :'approved'::jsonb = :'missing'::jsonb and :'approved'::jsonb <> '[]'::jsonb
  and not exists (select from jsonb_array_elements(:'missing'::jsonb) as entries(item)
                  where (item->>3)::boolean is not true) as matches_approval \gset
\if :matches_approval
  select migration_guard_private.check_relation_scope((item->>0)::oid)
  from jsonb_array_elements(:'approved'::jsonb) as entries(item);
  select migration_guard_private.verify_scope_enrollment();
  commit;
\else
  rollback;
  \echo 'Repair stopped. Recheck the project and review the current inventory.'
\endif
```

6. On any SQL error, roll back the open transaction or close the session and investigate. After a successful commit, repeat step 3 in a fresh connection before reopening schema changes.

## Hosted Development Project

At the first Development rollout of the scope guard, check its history and installed objects even if the plan is empty. For a pending installation, open the maintenance window before approving the Development manifest. [Hosted scope guard procedure](#installing-the-scope-guard-on-a-hosted-database)

Use a clean, isolated checkout of the commit tested on a disposable database. Install the locked dependencies there and reserve that checkout for the release. If an owner already committed a migration through the SQL Editor or `psql`, first follow [Reconcile a manual Development migration](#reconcile-a-manual-development-migration). Otherwise run the entire PowerShell block below as one command from the checkout root. It pauses for the maintainer to review the Development project reference, tested commit, ordered filenames and SHA-256 hashes. Save that manifest with the approval.

Read each pending SQL file before approving. For a protected operation, obtain separate approval for the exact Development object, operation, affected rows, dependencies and recovery plan. The database owner runs the reviewed file interactively. Its SQL may call `migration_guard_private.authorize_change(operation, target, reason)` immediately before the approved statement, inside the same transaction. The unlock expires at commit or rollback. Automation cannot issue the unlock. At the final CLI prompt, accept only if the displayed pending list still exactly matches the approved manifest. [Hosted database rules](../AGENTS.md)

```powershell
& {
  $ErrorActionPreference = 'Stop'
  $devRef = 'ayisjsajufjkebvbzpdr'
  function Assert-DevProject {
    if ((Get-Content -Raw -LiteralPath 'supabase/.temp/project-ref').Trim() -cne $devRef) { throw 'Wrong Development project' }
  }
  function Get-DevPlan {
    Assert-DevProject
    # Keep native stderr separate for the CLI parser, including on Windows PowerShell 5.1.
    $names = @(node -e "
      const { spawnSync } = require('node:child_process');
      const { parsePlan } = require('./scripts/release/preview-migrations.cjs');
      const cli = require.resolve('supabase/dist/supabase.js');
      const run = spawnSync(process.execPath, [cli, 'db', 'push', '--linked', '--dry-run'], { encoding: 'utf8' });
      if (run.error) throw run.error;
      if (run.status !== 0) { console.error(run.stderr); process.exit(1); }
      for (const name of parsePlan(run.stdout, run.stderr)) console.log(name);
    ")
    if ($LASTEXITCODE -ne 0) { throw 'Development dry run failed' }
    foreach ($name in $names) {
      $hash = Get-FileHash -LiteralPath (Join-Path 'supabase/migrations' $name) -Algorithm SHA256
      "$name $($hash.Hash)"
    }
  }
  $commit = git rev-parse --verify HEAD
  if ($LASTEXITCODE -ne 0) { throw 'Cannot identify the tested checkout' }
  npx supabase link --project-ref $devRef
  if ($LASTEXITCODE -ne 0) { throw 'Development link failed' }
  $reviewed = @(Get-DevPlan)
  if (!$reviewed.Count) { Write-Host 'Development is up to date.'; return }
  Write-Host "Development $devRef at $commit"
  $reviewed | ForEach-Object { Write-Host $_ }
  if ((Read-Host 'Type APPLY to approve this Development manifest') -cne 'APPLY') { return }
  $current = @(Get-DevPlan)
  if (($current -join "`n") -cne ($reviewed -join "`n")) { throw 'Development plan changed' }
  Assert-DevProject
  npx supabase db push --linked
  if ($LASTEXITCODE -ne 0) { throw 'Check the effects and history before retrying' }
  npx supabase migration list --linked
  if ($LASTEXITCODE -ne 0) { throw 'Check Development migration history before retrying' }
}
```

Verify the intended effects and that each applied version appears in Development’s remote history. `db push` records successful migrations automatically.

### Reconcile a manual Development migration

Use this procedure only when the database owner already committed a reviewed file outside the CLI. Keep the interactive push on hold until the owner completes these checks.

1. From the isolated checkout of the approved commit, run `npx supabase link --project-ref ayisjsajufjkebvbzpdr`. Confirm it succeeds and `supabase/.temp/project-ref` contains exactly `ayisjsajufjkebvbzpdr`. Verify the SQL Editor project or `psql` execution record identifies that same Development project.
2. Match the executed SQL to the approved file and its recorded SHA-256 using `Get-FileHash -Algorithm SHA256 -LiteralPath "supabase/migrations/$filename"`, with `$filename` set to the reviewed filename. Verify that the transaction committed and that every expected schema and data effect is present. Run `npx supabase migration list --linked` and compare the local and remote columns for that file's timestamp. Stop on a partial or uncertain commit, different SQL, unexpected effects, conflicting history or a failed command. Investigate before replaying SQL or editing history.
3. Check every earlier local timestamp before repairing history. If an earlier version is missing remotely, stop and establish the actual execution order. If that file already committed first, verify its SQL and effects as in step 2 and reconcile it first. If the later file ran first, determine whether its schema and data effects are valid without the earlier migration. Leave the earlier version pending and obtain the maintainer’s approval for a separate recovery plan. Do not add `--include-all` to the normal push or mark an unexecuted version applied.
4. If recovery calls for applying the earlier file late, test the exact SQL against a disposable database in the observed order. The approval must identify the Development project, file hashes, execution order, expected effects and recovery steps. Obtain any required protected-operation approval. The owner then runs only the approved pending SQL and verifies the committed effects of both files. If either result differs, stop before changing history.
5. If the matching version is already recorded, leave history as it stands. Only if every effect and the exact SQL are verified and the remote version is missing, the owner records that one version with `npx supabase migration repair VERSION --status applied --linked`. Replace `VERSION` with the filename’s timestamp. This command records a history entry without executing the SQL. [Supabase migration history](https://supabase.com/docs/reference/cli/supabase-migration-repair)
6. Recheck `npx supabase migration list --linked` and `npx supabase db push --linked --dry-run`. Confirm each reconciled version now appears in remote history and has left the pending list. Run the normal interactive block for any remaining pending files and review its fresh manifest.

Do not create feature tables during Task 4.

## Hosted Preview Project

The Preview backend is:

```text
Clu Preview
```

The local repository should remain linked to Development, not Preview.

Preview deployment will be handled through a controlled workflow after migrations exist.

## EAS Environment Configuration

The following EAS environments are used:

```text
development
preview
production
```

The Development and Preview environments currently contain:

```text
EXPO_PUBLIC_APP_ENV
EXPO_PUBLIC_SUPABASE_URL
EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY
```

The Production environment is reserved but is not configured yet.

View configured variable names with:

```powershell
npx eas-cli@latest env:list --environment development
npx eas-cli@latest env:list --environment preview
```

Do not paste complete environment output into public chats.

The EAS build profiles in `eas.json` map to environments with the same names.

## Typed Environment Configuration

Public configuration is validated in:

```text
src/lib/env.ts
```

The module validates the environment name, Supabase URL, Supabase publishable key, and missing configuration.

Invalid or missing configuration produces a clear startup error instead of silently connecting to the wrong backend.

## Supabase Client

The Supabase client is located at:

```text
src/lib/supabase.ts
```

It configures:

- React Native URL support
- AsyncStorage session persistence
- Automatic token refresh
- Persistent sessions
- Disabled browser URL-session detection

Authentication lifecycle handling will be implemented in Task 5.

## Run the Application

Ensure `.env.local` exists and local Supabase is running.

Then run:

```powershell
npx expo start --clear
```

Task 4 must not break the existing mock-data application flows.

## Quality Checks

Run:

```powershell
npm run check
git diff --check
git status
```

The current known Courses dependency warnings are tracked separately and are not part of Task 4.

Expected Task 4 result:

- Zero errors from `npm run check`
- No whitespace errors
- No committed environment files
- No committed secret keys
- Existing application flows still work

## Stop Local Supabase

Stop the Clu local services while preserving local database state:

```powershell
npx supabase stop
```

Do not use volume-deletion options unless local data should intentionally be removed.

## Security Checklist

Before committing backend work, confirm:

- `.env.local` is ignored.
- `.env.example` contains placeholders only.
- No database password is committed.
- No Supabase secret or service-role key is committed.
- Only publishable keys are used by the Expo client.
- Schema changes are stored in migrations.
- Seed data contains only fake records.
- The repository remains linked to Development.
- Preview and Development remain isolated.
- Production credentials do not exist in the repository.

## Task 4 Completion Boundary

Task 4 is complete when:

- Local Supabase can start.
- Development and Preview projects exist.
- EAS Development and Preview variables are configured.
- Typed environment validation exists.
- A Supabase client exists.
- Setup documentation exists.
- No secrets are committed.
- Project checks pass.
- The application still works with its existing mock data.

Authentication starts in Task 5.
