# Clu web release

[The student app](https://app.joinclu.app/) runs on Firebase Hosting in Clu Production. The public [website](https://joinclu.app/) has its own GitHub Pages branch. Preview uses its own backend, hosting and tester sign-ins. Keep the three releases separate.

## Export

Use a clean checkout with Node 22 and installed lockfile dependencies. Supply the Production publishable client key as `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in the release process. Never put an admin key or a service account in the client. Clear stale Expo and EAS settings. Start with an empty output directory.

Run from the repository root in PowerShell.

```powershell
$env:EXPO_NO_DOTENV = '1'
$env:CLU_WEB_PRODUCTION = '1'
$env:EXPO_PUBLIC_APP_ENV = 'production'
$env:EXPO_PUBLIC_SUPABASE_URL = 'https://ncinkovzwdwkxphkohzl.supabase.co'
node --test scripts/test-public-client-security.cjs
if ($LASTEXITCODE) { throw 'Client checks failed' }
node node_modules/expo/bin/cli export --platform web --output-dir web/production/public
if ($LASTEXITCODE) { throw 'Web export failed' }
```

Metro writes package assets under `/assets/vendor/` for this export. Check the generated Ionicons font and navigation images are present there. Keep the Firebase dependency exclusion in place. On the deployed site, verify the font response matches the local font bytes. The HTML fallback for a missing font can also return HTTP 200. Open Explore demo and check the Profile icons and chevrons on desktop and mobile.

## Publish

1. Check that the exported JavaScript uses the Production Supabase origin and its public key. Keep source maps, local settings and credentials outside the upload.
2. Confirm the account can access the **clu-production-518910** Spark project and that it still serves **app.joinclu.app**. From `web/production`, use the Firebase CLI with `firebase deploy --only hosting --project clu-production-518910`. This uploads the static web export only. The rewrite in `firebase.json` lets Expo Router resolve direct links.
3. Check the live sign-in, sign-up and course review links in a fresh browser. Confirm the exact social redirect `https://app.joinclu.app/auth/social-callback` and the account deletion origin `https://app.joinclu.app`. Test sign-in, recovery and a refresh on a protected page with an authorized account.
4. Check the public site’s course search and verify Preview still allows existing testers to sign in. Close temporary CLI sessions. If needed, roll back to the previous known-good Hosting release in Firebase. Keep student-facing links on Production.
