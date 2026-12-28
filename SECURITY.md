# Reporting a security issue in Clu

Please report suspected vulnerabilities privately through [GitHub’s security reporting form](https://github.com/Marchosias405/Clu/security/advisories/new). If the form is unavailable, email [support@joinclu.app](mailto:support@joinclu.app).

Include the affected screen or feature, your app version or commit, the platform, and what you expected and observed. Mention whether you used Preview or the public app. Reports about older versions are welcome if the issue may still affect students.

Use only accounts and test data you control. Remove student names, email addresses, messages and other identifying details from examples and screenshots. Keep passwords, tokens, signing keys, one-time codes, authenticator setup keys and recovery links private.

If you spot an exposed credential, share its file path and commit ID privately. Leave out the credential itself. Please avoid posting security details in a public issue or pull request.

## Run Clu security checks

Open the `codex/clu-security-skill` checkout in Codex. To test and repair the code on that branch, ask

> Use $clu-security to run all checks, fix confirmed regressions and retest. Show me the diff before publishing.

For tests alone, use Node 22 and Git in a clean checkout. Install the locked dependencies once with `npm ci --ignore-scripts --no-audit --no-fund`. Then run `npm run security:check`. To focus on specific groups, use `npm run security:check -- auth privacy`. The [skill](.agents/skills/clu-security/SKILL.md) lists all eight groups.

The [security workflow](.github/workflows/clu-security.yml) runs only on pushes to `codex/clu-security-skill` in the public upstream repository [Marchosias405/Clu](https://github.com/Marchosias405/Clu). It has read-only access and compares dependencies against `main`. Forks skip this job. On a fork, run the fixtures locally with `npm run security:check`, then compare dependency changes against the upstream default branch with `git diff upstream/main...HEAD -- package.json package-lock.json` using an up-to-date `upstream/main`. Check affected versions with `npm audit`.

Use a disposable local Supabase stack for integration tests.

- For a custom stack, set both `CAMPUSCLUTCH_TEST_API_PORT` and `CAMPUSCLUTCH_TEST_DB_PORT` and verify they belong to the same stack. SQL-only and mock browser checks validate only the port they use.
- With a complete default loopback URL and key in `.env.local`, the standalone offer and message tests ignore a lone port override and use ports 54321 and 54322 together.
- For the student journey, the shell overrides each local file setting by name. A file publishable key takes precedence over a shell anon key even after a loopback port change. Set `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in the shell to the current stack's key when switching stacks. Keys from a file with a hosted URL are ignored.

If cleanup stalls, release any local locks. The local offer test keeps retrying even with output redirected. To stop after two timeouts, use `node scripts/test-offers-local.cjs --bounded-cleanup`. CI always uses that limit.

1. After two timeouts, keep the printed `--retry-cleanup` command private. Its receipt identifies the failed run's temporary accounts without storing their passwords.
2. Release the lock and check that `CAMPUSCLUTCH_TEST_DB_PORT` selects the original disposable database. Unset it for the default port 54322.
3. Run the printed command and check for `Verified local fixture cleanup.` before reusing the stack. Running the full test again creates different accounts. Discard the disposable stack if cleanup cannot be verified or was interrupted without a receipt.

Codex applies fixes in the checkout when asked. It uses the signed-in session. No model key, Expo build or hosted database is required. Retest after bringing in newer Clu commits. A pass applies only to the tested revision.
