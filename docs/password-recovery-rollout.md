# Preview password recovery rollout and rollback

**Publish and verify the reset page before changing the email template.** The Preview project `udbijakeasbvoycjyghe` sends recovery mail. The Expo Hosting `account` alias serves the [Preview reset page](https://clu--account.expo.app/udbijakeasbvoycjyghe/reset-password.html). The Android workflow and browser pilot deploy separately. Rebuilding either client leaves the email template and reset page unchanged.

## Release in this order

1. **Record the working pair.** The Expo owner saves the current `account` deployment ID, export configuration for **all** existing project directories, and the last working export. The Auth owner saves the current Preview recovery subject, HTML, redirect settings and configured code lifetime. Confirm the exact reset URL above is allowed. Keep test codes, tokens and live email links out of release notes.
2. **Test the candidate.** Run `npm run test:password-recovery` and check the same commit passed the real-email recovery and exported browser tests in the [database CI job](../.github/workflows/ci.yml). The [local recovery suite](../scripts/test-password-recovery-local.cjs) covers emailed codes, older links, replay, expiry and interrupted sign-out. It requires the disposable local Auth and mail fixtures configured in CI.
3. **Build the account export.** Use a fresh output directory. Prepare `.expo/account-public.json` outside the export. It contains a JSON array with one entry per hosted project. Preserve every other directory on this alias and use only public keys. The Preview entry has this shape.

   ```json
   {
     "directory": "udbijakeasbvoycjyghe",
     "url": "https://udbijakeasbvoycjyghe.supabase.co",
     "key": "REPLACE_WITH_PREVIEW_PUBLISHABLE_KEY"
   }
   ```

   Run these commands from the reviewed checkout in the Clu Expo project. The second command publishes the entire `account` alias.

   ```sh
   node scripts/build-password-recovery-site.cjs .expo/account-release .expo/account-public.json
   eas deploy --export-dir .expo/account-release --environment preview --alias account
   ```

4. **Verify the live alias while the previous template is active.** Open the plain reset URL in a fresh browser. Confirm **Account email**, **Reset code** and **Verify code** appear. Reload and check no verification request fires before submission. Confirm the HTML, JavaScript and CSS load from the intended deployment and the script targets the Preview project. Check the other hosted paths still work. Use a dedicated test account to complete the previous email format. Stop here if any check fails. Retain the verified code-capable export for rollback.
5. **Switch the Preview template.** In Supabase Authentication, edit the password recovery email for this project only. Set the subject to **Your Clu password reset code** and paste [the reviewed template](../supabase/templates/preview-recovery.html). It sends `{{ .Token }}` and the plain reset URL. Save and re-open the template to verify it.
6. **Check a fresh email.** Request one reset through **Forgot password?** for a designated test account. Open the email on a separate device, enter the account email and newest code, and save a new password. Wait for **Password updated**. If the page says **Password saved**, keep it open and use **Retry sign-out**. A successful sign-in alone does not confirm global sign-out. Then sign in with the new password and confirm reusing the code shows the invalid or expired warning. Record the tested commit, alias deployment ID and result.

## If a release fails

- **Before the template change**, keep the previously working template and restore the matching `account` export if needed. Recheck a fresh recovery email.
- **After code emails have been sent**, restore a known-good code-capable export first. Keep it available at the same URL for every outstanding code. Older pages requiring an access-token fragment cannot redeem these messages. A rollback of the app or pilot alone cannot correct this mismatch.
- **If a return to link-only mail is unavoidable**, restore the matching legacy recovery template and subject first. Keep a page supporting both formats until the configured code lifetime has elapsed since the last code was sent. Verify a fresh legacy link before moving to a link-only page. If the code-capable page is unavailable, restore the compatible template and export together, then have affected testers request new mail through **Forgot password?** and use only the newest message. Confirm recovery and sign-out before resuming promotion.
