import { serverNow, syncServerClock } from './serverClock';
import '@/lib/crypto';
import { createClient, type Session, type SupabaseClient, type User } from '@supabase/supabase-js';
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';
import { env } from './env';
import { readFactors, verifiedTotpFactors, verifyTotp } from './mfa';
import type { SocialProvider } from './socialSignIn';

const callback = '/auth/social-callback';
const proofLifetimeMs = 5 * 60_000;
const supported: SocialProvider[] = ['google', 'discord'];
class VerificationNotice extends Error {}
export const providerNames = { google: 'Google', discord: 'Discord' };

// These hints only choose the UI. Authorization comes from a fresh Supabase
// session and the server's caller-bound deletion checks, never profile fields.
export function deletionProviders(user: User | null) {
  const linked = user?.app_metadata?.providers;
  return supported.filter(provider =>
    user?.identities?.some(identity => identity.provider === provider) ||
    (Array.isArray(linked) && linked.includes(provider)) ||
    user?.app_metadata?.provider === provider);
}

// The normal sign-in route is protected while the main account is signed in.
// Return the popup's code to the opener before mounting the authenticated stack.
export function completeDeletionPopup() {
  if (Platform.OS !== 'web' || typeof window === 'undefined' ||
      !window.opener || window.location.pathname !== callback) return;
  try { WebBrowser.maybeCompleteAuthSession(); }
  catch { /* The opener was closed. No verifier survives a closed tab. */ }
}

export type DeletionCode = { factorId: string; code: string };

// The original app session may already be at AAL2. The new, isolated login
// still needs its own challenge before it can authorize either deletion RPC.
export async function deletionSessionToken(
  auth: SupabaseClient['auth'], session: Session, account: string, totp?: DeletionCode,
): Promise<string> {
  if (session.user.id !== account || !session.access_token) throw new Error('Verify your account again before deleting.');
  const factors = await readFactors(auth, session.access_token, account);
  if (!totp && !factors.length && !session.user.factors?.some(factor => factor.status === 'verified')) {
    return session.access_token;
  }
  if (!totp || !factors.some(factor => factor.id === totp.factorId)) {
    throw new Error('Your authenticator settings changed. Sign in again before deleting your account.');
  }
  if (!/^\d{6}$/.test(totp.code)) throw new Error('Enter the six-digit code from your authenticator app.');
  return verifyTotp(auth, account, totp.factorId, totp.code);
}

export type DeletionVerification = {
  provider: SocialProvider;
  expiresAt: number;
  factors: ReturnType<typeof verifiedTotpFactors>;
  takeToken: (account: string, totp?: DeletionCode) => Promise<string>;
  dispose: () => void;
};

export async function verifyDeletionProvider(user: User, provider: SocialProvider): Promise<DeletionVerification> {
  if (!deletionProviders(user).includes(provider)) throw new Error('Choose a linked sign-in method.');
  const name = providerNames[provider];
  const redirectTo = Platform.OS === 'web' ? window.location.origin + callback : 'clu://auth/social-callback';
  // A different provider account must never replace the active Clu session.
  // Keep the verifier and returned session in this client's memory only.
  const { auth } = createClient(env.supabaseUrl, env.supabasePublishableKey, {
    auth: {
      storageKey: 'clu-deletion-verification', flowType: 'pkce',
      persistSession: false, autoRefreshToken: false, detectSessionInUrl: false,
    },
  });
  const failed = new Error(`Couldn’t verify with ${name}. Try again on this device.`);
  let disposed = false, verifying = false;
  function signOut() {
    void auth.signOut({ scope: 'local' }).catch(() => undefined);
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    // A pending MFA response may install a new token. Clean up after it settles.
    if (!verifying) signOut();
  }
  try {
    const { data, error } = await auth.signInWithOAuth({
      provider,
      options: {
        redirectTo, skipBrowserRedirect: true,
        ...(provider === 'google' ? { queryParams: { prompt: 'select_account' } }
          : { scopes: 'identify email', queryParams: { prompt: 'consent' } }),
      },
    });
    if (error || !data.url) throw failed;
    const url = new URL(data.url);
    if (url.origin !== new URL(env.supabaseUrl).origin || url.pathname !== '/auth/v1/authorize' ||
        url.searchParams.get('provider') !== provider ||
        url.searchParams.get('redirect_to') !== redirectTo ||
        url.searchParams.get('code_challenge_method')?.toLowerCase() !== 's256' ||
        !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get('code_challenge') ?? '')) throw failed;
    const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
    if (result.type !== 'success') throw new VerificationNotice('Verification cancelled. Your account is unchanged.');
    const returned = new URL(result.url);
    const codes = returned.searchParams.getAll('code');
    if (result.url.split(/[?#]/)[0] !== redirectTo || returned.hash ||
        returned.searchParams.has('error') || returned.searchParams.has('error_code') ||
        codes.length !== 1 || !codes[0] || codes[0].length > 2048) throw failed;
    const login = await auth.exchangeCodeForSession(codes[0]);
    if (login.error || !login.data.session?.access_token) throw failed;
    if (login.data.user?.id !== user.id || login.data.session.user.id !== user.id ||
        !deletionProviders(login.data.user).includes(provider)) {
      throw new VerificationNotice(`That ${name} account doesn’t match this Clu account. Choose the linked account.`);
    }

    const session = login.data.session;
    await syncServerClock();
    const expiresAt = serverNow() + proofLifetimeMs;
    // The elapsed timer behind serverNow can pause during device sleep.
    // Wall time may shorten this window but can never extend the server deadline.
    const wallExpiresAt = Date.now() + proofLifetimeMs;
    let used = false;
    function checkActive(account: string) {
      if (disposed || user.id !== account || serverNow() >= expiresAt || Date.now() >= wallExpiresAt) {
        throw new Error('Verify your account again before deleting.');
      }
    }
    return {
      provider, expiresAt, dispose, factors: verifiedTotpFactors(session.user),
      async takeToken(account, totp) {
        checkActive(account);
        if (used) throw new Error('Verify your account again before deleting.');
        used = true;
        verifying = true;
        try {
          const token = await deletionSessionToken(auth, session, account, totp);
          checkActive(account);
          return token;
        } finally {
          verifying = false;
          if (disposed) signOut();
        }
      },
    };
  } catch (error) {
    dispose();
    // Never display an SDK error containing a callback URL or login details.
    if (error instanceof VerificationNotice) throw error;
    throw failed;
  }
}
