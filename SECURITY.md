# Reporting a security issue in Clu

Please report suspected vulnerabilities privately through [GitHub’s security reporting form](https://github.com/Marchosias405/Clu/security/advisories/new). If the form is unavailable, email [support@joinclu.app](mailto:support@joinclu.app).

Include the affected screen or feature, your app version or commit, the platform, and what you expected and observed. Mention whether you used Preview or the public app. Reports about older versions are welcome if the issue may still affect students.

Use only accounts and test data you control. Remove student names, email addresses, messages and other identifying details from examples and screenshots. Keep passwords, tokens, signing keys, one-time codes, authenticator setup keys and recovery links private.

If you spot an exposed credential, share its file path and commit ID privately. Leave out the credential itself. Please avoid posting security details in a public issue or pull request.

## Run Clu security checks

Open the `codex/clu-security-skill` checkout in Codex. To test and repair the code on that branch, ask

> Use $clu-security to run all checks, fix confirmed regressions and retest. Show me the diff before publishing.

For tests alone, use Node 22 and Git in a clean checkout. Install the locked dependencies once with `npm ci --ignore-scripts --no-audit --no-fund`. Then run `npm run security:check`. To focus on specific groups, use `npm run security:check -- auth privacy`. The [skill](.agents/skills/clu-security/SKILL.md) lists all eight groups.

Pushes to this branch run the same fixtures and compare dependency changes with `main` on GitHub. The workflow has read-only access. Codex applies fixes in the checkout when asked. It uses the signed-in session. No model key, Expo build or hosted database is required. Retest after bringing in newer Clu commits. A pass applies only to the tested revision.
