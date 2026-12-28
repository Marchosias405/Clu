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

For a custom stack, verify that the API and database ports belong to the same disposable instance. Set all three variables in the test shell. Use the API port in `EXPO_PUBLIC_SUPABASE_URL`. For example, a PowerShell session with API port 57641 and database port 57642 would use these settings.

```powershell
$env:CAMPUSCLUTCH_TEST_API_PORT = '57641'
$env:CAMPUSCLUTCH_TEST_DB_PORT = '57642'
$env:EXPO_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:57641'
```

- Use the selected stack's public key. Update `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` when switching stacks. Keys from files with a hosted URL are ignored.
- Standalone catalog, offer and message tests prefer a complete matching URL and key in `.env.local`. With a complete default file, they ignore a lone port override and use ports 54321 and 54322 together.
- Otherwise, the shell overrides each local file setting by name, as in the student journey. A file publishable key takes precedence over a shell anon key even after a loopback port change.
- SQL-only and mock browser checks validate only the port they use.

### Recovering temporary test accounts

The offer test retries cleanup while a lock persists, even with redirected output or an inherited `CI` setting. GitHub's database job has a 25-minute timeout. For a shorter local run, use `node scripts/test-offers-local.cjs --bounded-cleanup` to stop after a 30-second attempt and a 60-second retry.

1. If cleanup reports a SQL error or runs out of retries, keep the printed `--retry-cleanup` command private. Copy the entire command, including its checksum.
2. Fix the SQL error or release the lock. Set `CAMPUSCLUTCH_TEST_DB_PORT` to the original disposable database port. Unset it for the default port 54322.
3. Run the printed command. It checks the original database instance and Auth table before deleting test data. Look for `Verified local fixture cleanup.` before reusing the stack.

Running the full test again creates different accounts. Discard the disposable stack if cleanup cannot be verified, the command came from an incompatible older revision or the test was interrupted without a receipt.

Codex applies fixes in the checkout when asked. It uses the signed-in session. No model key, Expo build or hosted database is required. Retest after bringing in newer Clu commits. A pass applies only to the tested revision.
