# Clu student demo

In a build that includes the demo, scroll to **Explore demo** below the account options on either **Create your account** or **Welcome back**. Anyone who is signed out can use it. No student mailbox, login, location setting or one-time code is needed.

Look for **Demo with fictional data** along the bottom of the screen. You start as Alex Park with a sample verified profile and 150 points. Use fictional text throughout. **Exit demo** reloads Clu and discards changes. Opening the demo again starts a fresh session.

## Suggested Play Console instructions

After checking this flow on the Android build you intend to upload, use these directions in [App access](https://support.google.com/googleplay/android-developer/answer/15748846?hl=en).

> On Create your account or Welcome back, scroll down and tap Explore demo. No password or code is needed. Open CMPT 120 for classmates and reviews. Under Requests, offer help on the print shop delivery, or open Set up our club table to accept helpers, complete the job and rate them. Try Leaderboard, Messages and Profile. All students, reports and points in the demo are fictional. Tap Exit demo to reset.

## Quick walkthrough

| Where | Try this | What to check |
| --- | --- | --- |
| Home | Open **CMPT 120**, then **View Profile** on Maya Chen. | See the sample verification badge, shared interests and Message button. |
| Courses | Open CMPT 120 course reviews, write a review and edit it. Try joining **CMPT 225**. | Reviews omit student names. Course changes appear on the current roster. |
| Requests | Choose **Pick up a poster from the print shop**. Offer help, withdraw, then offer again. | Only one offer stays active. |
| My requests | Open **Set up our club table**. Select one helper and confirm. Complete the job, then rate the helper. | One 15-point hold leaves 135 available. Completion releases the hold and leaves 135 total. |
| Create request | Post a short request with a future expiry and 5 points. | A fictional helper offers to help. Check the offer and the bell inbox. |
| Requests → Leaderboard | Open a visible student and change your own leaderboard privacy. | The anonymous and hidden entries limit what you can see. The profile privacy switch stays independent. |
| Messages | Reply to Maya, open her profile and try reporting and blocking. | The report stays local. Blocking stops new messages. Unblock in Profile. |
| Profile | Edit the bio, interests and visibility. View points history, get your invite code and tap **Try a sample referral**. | A fictional referral adds 50 points once. No invitation is sent. |
| Exit demo | Reopen **Explore demo**. | The example profile, inbox, offers and 150 points are restored. |

## Scope and release checks

- The app runs the student screens against an in-memory client with an invalid service origin. Unknown operations fail locally. No account gains a verification badge, role, access to other students or a real points balance.
- The demo models a verified student. It does not send email, enable an authenticator, register a device, upload photos, deliver reports, invite people, delete an account or grant admin access. Real account management needs a separate test with an ordinary account.
- Keep production credentials, personal logins, test codes and admin access out of these instructions. Include any separately required access directions only in the private Play Console form.
- Run `node --test scripts/test-student-demo.cjs scripts/test-auth-routing.cjs scripts/test-notifications-ui.cjs` locally. On the final Android build, enter from each signed-out screen, check the walkthrough, then exit and confirm a normal sign-in still works.
