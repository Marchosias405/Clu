import type { SupabaseClient, User } from '@supabase/supabase-js';

type Auth = SupabaseClient['auth'];
export const verifiedTotpFactors = (user: User | null | undefined) =>
  user?.factors?.filter(factor => factor.status === 'verified' && factor.factor_type === 'totp') ?? [];

export type Authenticator = { id: string; friendly_name?: string };

export async function readFactors(auth: Auth, token: string, accountId: string) {
  const { data, error } = await auth.getUser(token);
  if (error || !data.user || data.user.id !== accountId) throw new Error('Unable to check this account.');
  return verifiedTotpFactors(data.user);
}

// Passing the JWT explicitly makes Auth JS check live factor state. A cached
// User from before enrollment cannot be used to skip a challenge.
export async function signInChallenge(auth: Auth, token: string, accountId: string): Promise<Authenticator[]> {
  const { data, error } = await auth.mfa.getAuthenticatorAssuranceLevel(token);
  if (!error && data?.currentLevel === 'aal2') return [];
  if (!error && data?.currentLevel === 'aal1') {
    if (data.nextLevel === 'aal1') return [];
    if (data.nextLevel === 'aal2') {
      const factors = await readFactors(auth, token, accountId);
      if (factors.length) return factors;
    }
  }
  throw new Error('Unable to check two-step verification.');
}

// Used by both the active login and the isolated reauthentication clients
// for account deletion. Never substitute a token from a different session.
export async function verifyTotp(auth: Auth, accountId: string, factorId: string, code: string): Promise<string> {
  if (!factorId || !/^\d{6}$/.test(code)) throw new Error('Enter the six digits from your authenticator.');
  const failed = new Error('Couldn’t verify that code. Check your connection and try the next code.');
  try {
    const session = await auth.getSession();
    if (session.error || session.data.session?.user.id !== accountId) throw failed;
    const { data, error } = await auth.mfa.challengeAndVerify({ factorId, code });
    if (error || !data?.access_token || data.user?.id !== accountId) throw failed;
    return data.access_token;
  } catch {
    throw failed;
  }
}

export type Setup = { id: string; secret: string; qr: string };

export async function beginSetup(client: SupabaseClient, accountId: string): Promise<Setup> {
  // Do not offer enrollment on older deployments or if PostgREST has not
  // picked up the enforcement hook yet. This is checked again on every setup.
  const ready = await client.rpc('is_mfa_enforcement_ready');
  if (ready.error || ready.data !== true) throw new Error('Two-step verification is not ready on this server yet. Try again later.');
  const session = await client.auth.getSession();
  const login = session.data.session;
  if (session.error || !login || login.user.id !== accountId ||
      (await readFactors(client.auth, login.access_token, accountId)).length) {
    throw new Error('Your account changed. Open two-step verification again.');
  }
  // Leaving setup (including a closed tab) may leave an unverified factor
  // until Auth expires it. Give a retry its own name without deleting others.
  const { data, error } = await client.auth.mfa.enroll({
    factorType: 'totp', issuer: 'Clu', friendlyName: 'Clu ' + globalThis.crypto.randomUUID().slice(0, 8),
  });
  if (error || !data?.totp?.secret || !data.id) throw new Error('Couldn’t start setup. Check your connection and try again.');
  // Render only as an image on web. The native setup uses the same key.
  const svg = data.totp.qr_code?.replace(/^data:image\/svg\+xml;utf-8,/, '');
  return { id: data.id, secret: data.totp.secret,
    qr: svg ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) : '' };
}

export async function removeAuthenticator(auth: Auth, accountId: string, factorId: string, code: string) {
  await verifyTotp(auth, accountId, factorId, code);
  const { data, error } = await auth.mfa.unenroll({ factorId });
  if (error || data?.id !== factorId) throw new Error('Couldn’t remove the authenticator.');
  // Supabase keeps the old AAL and factor list until the session refreshes.
  const refreshed = await auth.refreshSession();
  if (refreshed.error || refreshed.data.session?.user.id !== accountId) {
    throw new Error('Sign in again to check your settings.');
  }
}
