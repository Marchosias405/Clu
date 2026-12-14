# Google and Discord sign-in

Clu accepts email/password accounts from any email provider. Users with a Gmail address can also choose **Continue with Google**. Clu displays a social sign-in button when that provider is enabled in the connected Supabase project's public Auth settings.

## Enable a provider in Preview

1. In Google Cloud, configure the OAuth consent screen, then create an OAuth client of type **Web application**. Set its authorized redirect URI to `https://udbijakeasbvoycjyghe.supabase.co/auth/v1/callback`. In the Clu Preview Supabase dashboard, open **Authentication → Sign In / Providers → Google** and save the client ID and secret. While the Google consent screen is in testing, add each test Google account to its audience. [Supabase Google setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)
2. Open the [Discord Developer Portal](https://discord.com/developers/applications), choose **New Application**, and name it **Clu**. Under **OAuth2 > Redirects**, add `https://udbijakeasbvoycjyghe.supabase.co/auth/v1/callback` and save. In Supabase, enable **Authentication > Sign In / Providers > Discord** and save the Discord OAuth2 client ID and client secret. Clu requests identity and email. [Supabase Discord setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-discord)
3. In **Authentication → URL Configuration → Redirect URLs**, retain the existing Clu email and recovery callbacks. The two social callbacks for Preview are `https://clu--pilot.expo.app/auth/social-callback` and `clu://auth/social-callback`. When adding another web origin, allow its exact callback in that environment. [Supabase redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)

Supabase holds the provider secrets. Clu starts the sign-in in the system browser using PKCE and exchanges the returned authorization code on the same device. Opening the sign-in screen again fetches the provider settings.

## Verify on a phone and the web pilot

- Start signed out. Choose an enabled provider and finish its consent screen. Confirm a new user lands in onboarding and a returning user lands in their account. On Android, the browser should return to Clu. On the web pilot, refresh after sign-in and check the account persists.
- Cancel at the provider. Check you can still sign in by email or retry the provider.
- In tabs A and B, start Google sign-up with different invites before completing either. Leave tab B on Google’s consent screen. In tab A, check that onboarding shows invite A, finish onboarding, then sign out using **Profile → Log Out**. The tabs share a Clu session. Once signed out, complete Google sign-up in tab B with a different account and check that onboarding shows invite B.
- On Android, leave the first provider flow unfinished, then start another with a different invite. The latest handoff should carry its own code into onboarding even if Clu restarts. An earlier callback must never apply the newer invite.
- Open a referral link with a new provider account. Check the invite carries into onboarding. Verify a separate SFU mailbox in **Profile**. The inviter should receive 50 points once and the new member should receive the 100-point welcome bonus once. A social login requires the SFU mailbox check even if the provider supplies an SFU address.

Instagram Login serves professional Instagram accounts (businesses and creators). Clu students with personal Instagram accounts can use email, Google or Discord. [Meta Instagram Login](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/)
