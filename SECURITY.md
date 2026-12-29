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

### Configure a disposable local Supabase stack

Check the ports in your disposable project's `supabase/config.toml`. Use the API, database and mail service from that same instance. This PowerShell example assumes the stack is already running on custom ports.

```powershell
$env:CAMPUSCLUTCH_TEST_API_PORT = '54421'
$env:CAMPUSCLUTCH_TEST_DB_PORT = '54422'
$env:EXPO_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54421'
$env:CAMPUSCLUTCH_TEST_MAIL_PORT = '54424'
```

- Set the API and database overrides together and use the API port in `EXPO_PUBLIC_SUPABASE_URL`. For `npm run test:catalog-local`, a lone database override can send the import and enrollment checks to different stacks.
- Email verification and password recovery tests use the inbox's HTTP API. Set `CAMPUSCLUTCH_TEST_MAIL_PORT` to the `port` under `[local_smtp]` (default `54324`). The SMTP delivery port is a separate setting.
- For email verification, match the local Auth callback in `additional_redirect_urls` to the API port, such as `http://127.0.0.1:54421/functions/v1/email-verified`. Follow the [CI setup](.github/workflows/ci.yml) for enabling confirmations and serving the callback.
- The [starter grant](scripts/test-starter-grants-concurrency.py) and [returning balance](scripts/test-returning-balances-concurrency.py) concurrency tests accept only database ports `54322` and `54422`. Run them with Python assertions enabled on a disposable instance configured for one of those ports.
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

### Review existing reports locally

Run `npm run security:report` in a clean, trusted checkout. It runs the same offline tests as `security:check`. The security workflow displays file counts and skipped cases in its job summary. PR checks test the report reader with synthetic files and a simulated API response.

To include private reports you already have, use either or both options. Store reports outside the repository.

```sh
npm run security:report -- --strix ../private/findings.sarif --cloudflare ../private/findings.json
```

- The Strix reader counts result records in Strix SARIF 2.1.0. The Cloudflare reader groups records by verdict. Each input must be a local JSON file up to 8 MiB.
- Imports provide historical counts only. No scanner runs. Review any confirmed or pending records privately against the current commit. The exit code reflects local tests and report processing. It cannot clear an imported finding.
- Default runs make no model calls. For an optional **metered** summary, use `--openai` only after confirming available credits and the project limit. Supply a dedicated `CLU_OPENAI_API_KEY` privately for that local process. Keep it out of files, Expo, GitHub and command arguments.
- The optional summary sends only numeric counts in one [Responses API](https://developers.openai.com/api/docs/guides/migrate-to-responses) request to GPT-5.4 nano with `store: false`, a 192-token output limit and no retries. A summary cannot change a failed test into a pass. Leave the flag off when charges must be zero.
