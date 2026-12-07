# Google and Facebook sign-in

Clu accepts email/password accounts from any email provider. Users with a Gmail address can also choose **Continue with Google**. Clu displays a social sign-in button when that provider is enabled in the connected Supabase project's public Auth settings.

## Enable a provider in Preview

1. In Google Cloud, configure the OAuth consent screen, then create an OAuth client of type **Web application**. Set its authorized redirect URI to `https://udbijakeasbvoycjyghe.supabase.co/auth/v1/callback`. In the Clu Preview Supabase dashboard, open **Authentication → Sign In / Providers → Google** and save the client ID and secret. While the Google consent screen is in testing, add each test Google account to its audience. [Supabase Google setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)
2. For Facebook, create a Meta app with Facebook Login. Add the same Supabase callback under **Valid OAuth Redirect URIs**. Enable email access, supply the required privacy policy and data deletion information, and complete Meta's access requirements before making the app live. During development, use a Meta app role or test user. Save the app ID and secret under **Authentication → Sign In / Providers → Facebook**. [Supabase Facebook setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-facebook)
3. In **Authentication → URL Configuration → Redirect URLs**, retain the existing Clu email and recovery callbacks. The two social callbacks for Preview are `https://clu--pilot.expo.app/auth/social-callback` and `clu://auth/social-callback`. When adding another web origin, allow its exact callback in that environment. [Supabase redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)

Supabase holds the provider secrets. Clu starts the sign-in in the system browser using PKCE and exchanges the returned authorization code on the same device. Opening the sign-in screen again fetches the provider settings.

## Verify on a phone and the web pilot

- Start signed out. Choose an enabled provider and finish its consent screen. Confirm a new user lands in onboarding and a returning user lands in their account. On Android, the browser should return to Clu. On the web pilot, refresh after sign-in and check the account persists.
- Cancel at the provider. Check you can still sign in by email or retry the provider.
- Open a referral link with a new provider account. Check the invite carries into onboarding. Verify a separate SFU mailbox in **Profile**. The inviter should receive 50 points once and the new member should receive the 100-point welcome bonus once. A social login requires the SFU mailbox check even if the provider supplies an SFU address.

Instagram Login serves professional Instagram accounts (businesses and creators). Clu students with personal Instagram accounts can use email, Google or Facebook. [Meta Instagram Login](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/)
