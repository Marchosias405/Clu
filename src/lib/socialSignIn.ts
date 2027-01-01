import { syncServerClock, trustedServerNow } from './serverClock';
import type { User } from '@supabase/supabase-js';
import { Linking, Platform } from 'react-native';
import { credentialStorage, webOperationStorage } from './credentialStorage';
import { env } from './env';
import { supabase, withSocialVerifier } from './supabase';

export type SocialProvider = 'google' | 'discord';
const providers: SocialProvider[] = ['google', 'discord'];
const callbackPath = '/auth/social-callback';
const draftKey = 'clu:oauth-invite:' + env.supabaseUrl;
const invitePattern = /^[A-F0-9]{16}$/;
const attemptPrefix = 'clu:oauth-attempt:' + env.supabaseUrl + ':';
const challengePattern = /^[A-Za-z0-9_-]{43}$/;
const lifetime = 15 * 60_000;

// Include the clock so other tabs can prune attempts without reading the verifier.
const locatorPattern = /^(?:(server|local):)?(\d{13}):[A-Za-z0-9_-]{43}$/;

async function syncInviteClock() {
  try {
    await syncServerClock();
    return trustedServerNow();
  } catch { return undefined; }
}

function remainingAttemptTime(clock: string | undefined, expires: number, now: number | undefined) {
  if (clock === 'server') return now === undefined ? undefined : expires - now;
  const local = Date.now();
  // Legacy deadlines use device time. Preview v49 also wrote untagged server
  // times. Only recognize that case when the two 15-minute windows are disjoint.
  if (!clock && now !== undefined && Math.abs(local - now) > lifetime && expires > now && expires <= now + lifetime) {
    return expires - now;
  }
  return expires - local;
}

// Only the opaque locator goes in sessionStorage. It follows this tab through
// the redirect, even on a reload. The verifier and invite stay encrypted in
// one record. Native has a single active browser handoff, including cold starts.
function currentAttemptKey() {
  if (Platform.OS !== 'web') return attemptPrefix + 'native';
  const id = window.sessionStorage.getItem(attemptPrefix);
  return id && locatorPattern.test(id) ? attemptPrefix + id : null;
}

async function pruneAbandonedAttempts(now: number) {
  if (!webOperationStorage) return;
  for (const key of await webOperationStorage.getAllKeys()) {
    if (!key.startsWith(attemptPrefix)) continue;
    const match = locatorPattern.exec(key.slice(attemptPrefix.length));
    if (!match) continue;
    const [, clock, expires] = match;
    const remaining = remainingAttemptTime(clock, Number(expires), now);
    if (remaining !== undefined && remaining <= 0) await webOperationStorage.removeItem(key);
  }
}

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
  const verifier: { value: string | null } = { value: null };
  const { data, error } = await withSocialVerifier(verifier, () => supabase.auth.signInWithOAuth({
    provider, options: { redirectTo, skipBrowserRedirect: true, ...(provider === 'discord' && { scopes: 'identify email' }) },
  }));
  if (error || !data.url) throw new Error('Unable to start sign-in. Please try again.');
  const target = new URL(data.url);
  const challenge = target.searchParams.get('code_challenge');
  if (target.origin !== new URL(env.supabaseUrl).origin || target.pathname !== '/auth/v1/authorize'
      || !challenge || !challengePattern.test(challenge) || !verifier.value
      || target.searchParams.get('code_challenge_method')?.toLowerCase() !== 's256') {
    throw new Error('A secure sign-in connection is unavailable on this device.');
  }
  // Only the optional invite needs a deadline. A clock outage must not prevent
  // the PKCE handoff or let a provisional timestamp prune other tabs' verifiers.
  const now = await syncInviteClock();
  const expires = Math.floor((now ?? Date.now()) + lifetime);
  const clock = now === undefined ? 'local' : 'server';
  const id = Platform.OS === 'web' ? `${clock}:${expires}:${challenge}` : 'native';
  const attempt = JSON.stringify({ code, provider, expires, clock, verifier: verifier.value });
  await credentialStorage.setItem(attemptPrefix + id, attempt);
  try {
    if (Platform.OS === 'web') {
      window.sessionStorage.setItem(attemptPrefix, id);
      if (now !== undefined) await pruneAbandonedAttempts(now).catch(() => {});
      window.location.assign(data.url);
    } else await Linking.openURL(data.url);
  } catch {
    await credentialStorage.compareExchange(attemptPrefix + id, attempt, null);
    throw new Error('Unable to open sign-in. Please check browser storage and try again.');
  }
}

async function exchangeOnce(code: string) {
  // Snapshot the invite and matching verifier together before the exchange.
  // A stale native callback cannot authenticate against a newer verifier.
  const key = currentAttemptKey();
  const raw = key ? await credentialStorage.getItem(key) : null;
  const draft = raw ? JSON.parse(raw) : null;
  const exchangeCode = () => supabase.auth.exchangeCodeForSession(code);
  // In-flight logins from an older build may still use the SDK's default
  // verifier. Never attach the unbound invite from that build.
  const { data, error } = draft
    ? await withSocialVerifier({ value: draft.verifier }, exchangeCode)
    : await exchangeCode();
  if (error || !data.user) throw new Error('This sign-in link has expired. Try the sign-in button again.');
  // The authenticated session is already established. The optional draft may
  // fail independently; onboarding also accepts a manually entered code.
  try {
    if (!key || !raw || !draft) return;
    await credentialStorage.compareExchange(key, raw, null);
    if (Platform.OS === 'web' && currentAttemptKey() === key) window.sessionStorage.removeItem(attemptPrefix);
    if (draft.provider !== data.user.app_metadata.provider || !invitePattern.test(draft.code)
        || !Number.isFinite(draft.expires)) return;

    const now = await syncInviteClock();
    const remaining = remainingAttemptTime(draft.clock, draft.expires, now);
    if (remaining !== undefined && remaining <= 0) return;

    // An outage must not drop an invite or restart its lifetime. Retain only
    // the code and its original deadline until trusted time is available.
    const expires = now !== undefined && remaining !== undefined
      ? now + Math.min(remaining, lifetime) : draft.expires;
    const clock = now !== undefined || draft.clock === 'server' ? 'server' : 'local';
    const restored = JSON.stringify({ code: draft.code, expires, clock });
    await credentialStorage.setItem(draftKey + ':' + data.user.id, restored);
  } catch { /* The student can enter the invite during onboarding. */ }
}

export function finishSocialSignIn(code: string) {
  // Strict Mode, remounts and deep-link delivery can repeat the same callback.
  if (exchange?.code !== code) exchange = { code, done: exchangeOnce(code) };
  return exchange.done;
}

export async function getSocialInvite(userId: string): Promise<string> {
  await exchange?.done.catch(() => {});
  const key = draftKey + ':' + userId;
  const raw = await credentialStorage.getItem(key);
  if (!raw) return '';
  const draft = JSON.parse(raw);
  if (!invitePattern.test(draft.code) || !Number.isFinite(draft.expires)) return '';
  // A stored invite has no live OAuth exchange to establish its age. Preserve
  // device time for untagged records and require trusted time for server ones.
  let now = draft.clock === 'server' ? undefined : Date.now();
  // Onboarding asks once. If sleep invalidates the sample during storage I/O,
  // resync once and recheck the same invite before using its original deadline.
  for (let attempt = 0; now === undefined && attempt < 2; attempt++) {
    try { await syncServerClock(); } catch { return ''; }
    if (await credentialStorage.getItem(key) !== raw) return '';
    now = trustedServerNow();
  }
  return now !== undefined && draft.expires > now && draft.expires <= now + lifetime ? draft.code : '';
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
