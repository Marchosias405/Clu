import type { User } from '@supabase/supabase-js';
import { Linking, Platform } from 'react-native';
import { credentialStorage } from './credentialStorage';
import { env } from './env';
import { supabase } from './supabase';

export type SocialProvider = 'google' | 'discord';
const providers: SocialProvider[] = ['google', 'discord'];
const callbackPath = '/auth/social-callback';
const draftKey = 'clu:oauth-invite:' + env.supabaseUrl;
const invitePattern = /^[A-F0-9]{16}$/;
let exchange: { code: string; done: Promise<void> } | undefined;

export function isSocialSignup(user: User | null) {
  const originalProvider = user?.app_metadata?.provider;
  // Existing accounts can finish onboarding after a sign-in option is retired.
  return originalProvider === 'facebook' || providers.some(provider => originalProvider === provider);
}

export async function availableSocialProviders(signup: boolean, signal: AbortSignal) {
  const response = await fetch(env.supabaseUrl + '/auth/v1/settings', {
    headers: { apikey: env.supabasePublishableKey }, signal,
  });
  if (!response.ok) return [];
  const settings = await response.json();
  return signup && settings.disable_signup === true ? [] :
    providers.filter(provider => settings.external?.[provider] === true);
}

export async function startSocialSignIn(provider: SocialProvider, invite = '') {
  const code = invite.trim().toUpperCase();
  if (code && !invitePattern.test(code)) throw new Error('Check the 16-character invite code, or clear it to continue.');
  const redirectTo = Platform.OS === 'web' ? window.location.origin + callbackPath : 'clu://auth/social-callback';
  // The SDK stores the PKCE verifier before leaving this device. The OAuth app
  // secrets and the upstream provider callback are handled by Supabase Auth.
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider, options: { redirectTo, skipBrowserRedirect: true, ...(provider === 'discord' && { scopes: 'identify email' }) },
  });
  if (error || !data.url) throw new Error('Unable to start sign-in. Please try again.');
  const target = new URL(data.url);
  if (target.origin !== new URL(env.supabaseUrl).origin || target.pathname !== '/auth/v1/authorize'
      || !target.searchParams.get('code_challenge')
      || target.searchParams.get('code_challenge_method')?.toLowerCase() !== 's256') {
    throw new Error('A secure sign-in connection is unavailable on this device.');
  }
  if (code) {
    await credentialStorage.setItem(draftKey, JSON.stringify({ code, provider, expires: Date.now() + 15 * 60_000 }));
  } else {
    await credentialStorage.removeItem(draftKey);
  }
  if (Platform.OS === 'web') window.location.assign(data.url);
  else await Linking.openURL(data.url);
}

async function exchangeOnce(code: string) {
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user) throw new Error('This sign-in link has expired. Try the sign-in button again.');
  // The authenticated session is already established. The optional draft may
  // fail independently; onboarding also accepts a manually entered code.
  try {
    const raw = await credentialStorage.getItem(draftKey);
    if (raw) {
      const draft = JSON.parse(raw);
      if (draft.expires > Date.now() && draft.provider === data.user.app_metadata.provider && invitePattern.test(draft.code)) {
        await credentialStorage.setItem(draftKey + ':' + data.user.id, JSON.stringify({ code: draft.code, expires: draft.expires }));
      }
      await credentialStorage.compareExchange(draftKey, raw, null);
    }
  } catch { /* The student can enter the invite during onboarding. */ }
}

export function finishSocialSignIn(code: string) {
  // Strict Mode, remounts and deep-link delivery can repeat the same callback.
  if (exchange?.code !== code) exchange = { code, done: exchangeOnce(code) };
  return exchange.done;
}

export async function getSocialInvite(userId: string): Promise<string> {
  await exchange?.done.catch(() => {});
  const raw = await credentialStorage.getItem(draftKey + ':' + userId);
  if (!raw) return '';
  const draft = JSON.parse(raw);
  return draft.expires > Date.now() && invitePattern.test(draft.code) ? draft.code : '';
}

export async function attachSocialInvite(invite: string) {
  const code = invite.trim().toUpperCase();
  if (!invitePattern.test(code)) throw new Error('Enter a 16-character invite code or leave it blank.');
  const { error } = await supabase.rpc('attach_my_oauth_referral', { p_code: code });
  if (error) throw new Error('Unable to apply that invite. Check the code and your connection, or clear it to continue.');
}

export async function clearSocialInvite(userId: string) {
  await credentialStorage.removeItem(draftKey + ':' + userId);
}
