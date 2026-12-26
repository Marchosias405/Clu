import type { SupabaseClient, User } from '@supabase/supabase-js';
import { sessionIdFor } from './sessionIdentity';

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

// Never render a provider message. Only these app-authored errors can cross
// the sign-in boundary, including when the SDK throws instead of returning.
class VerificationError extends Error {}

const unavailable = 'Couldn’t verify that code. Check your connection, then try again.';

function verificationFailure(error: unknown): VerificationError {
  const { code, status } = (error ?? {}) as { code?: string; status?: number };
  if (status === 429 || code === 'over_request_rate_limit') {
    return new VerificationError('Too many attempts. Wait a few minutes before trying again.');
  }
  switch (code) {
    case 'mfa_verification_failed':
      return new VerificationError('That code didn’t match. Check which account you used in your authenticator and turn on automatic date and time. Use a fresh code from the matching Clu entry.');
    case 'mfa_challenge_expired':
      return new VerificationError('The verification request expired. Enter a new code to try again.');
    case 'mfa_ip_address_mismatch':
      return new VerificationError('Your network changed. Stay on one connection and try a fresh code.');
    case 'mfa_verification_rejected':
    case 'mfa_totp_verify_not_enabled':
      return new VerificationError('Two-step verification is unavailable. Contact support@joinclu.app without sharing any codes or keys.');
    case 'mfa_factor_not_found':
    case 'bad_jwt':
    case 'session_not_found':
    case 'session_expired':
      return new VerificationError('Your sign-in or authenticator changed. Sign out and sign in again.');
    default:
      return new VerificationError(unavailable);
  }
}

export function verificationMessage(error: unknown) {
  return error instanceof VerificationError ? error.message : unavailable;
}

// Used by both the active login and the isolated reauthentication clients
// for account deletion. Never substitute a token from a different session.
export async function verifyTotp(auth: Auth, accountId: string, factorId: string, code: string): Promise<string> {
  if (!factorId || !/^\d{6}$/.test(code)) throw new VerificationError('Enter the six digits from your authenticator.');
  const sessionChanged = () => verificationFailure({ code: 'session_not_found' });
  try {
    const session = await auth.getSession();
    if (session.error) throw session.error;
    if (session.data.session?.user.id !== accountId) throw sessionChanged();
    const { data, error } = await auth.mfa.challengeAndVerify({ factorId, code });
    if (error) throw error;
    if (!data?.access_token || data.user?.id !== accountId) throw sessionChanged();
    return data.access_token;
  } catch (error) {
    throw error instanceof VerificationError ? error : verificationFailure(error);
  }
}

export type Setup = { id: string; label: string; secret: string; qrSvg: string };

// Only surface messages written here. An SDK failure can contain private details.
class SetupError extends Error {}

export function setupErrorMessage(error: unknown) {
  return error instanceof SetupError ? error.message : 'Couldn’t start setup. Check your connection and try again.';
}

type RecoveryAction = 'send' | 'support';
const recoveryUnavailable = 'Email recovery is unavailable. Try again later or contact support@joinclu.app.';

// Supabase still regards this as a first-factor login. Clu's own server
// authorizes exactly one live session, never an account-wide MFA change.
export async function sfuAccessSeconds(client: SupabaseClient, token: string): Promise<number> {
  try {
    const { data, error } = await client.rpc('my_sfu_recovery_remaining')
      .setHeader('Authorization', 'Bearer ' + token);
    return !error && typeof data === 'number' && Number.isInteger(data) && data > 0 && data <= 28800 ? data : 0;
  } catch {
    // Ordinary locked sessions cannot pass the API pre-request check.
    return 0;
  }
}

// Only use the canonical form for local comparisons. The destination must
// match the exact address authenticated by the server, including a plus tag.
function mailbox(value: string) {
  const [name, domain] = value.trim().toLowerCase().split('@');
  if (!name || !domain) return '';
  const local = name.split('+')[0];
  if (domain === 'gmail.com' || domain === 'googlemail.com') return local.replaceAll('.', '') + '@gmail.com';
  if (/(^|\.)sfu\.ca$/.test(domain)) return '@sfu.ca';
  return local + '@' + domain;
}

export function backupEmailError(value: string, signIn?: string) {
  const address = value.trim();
  const [name, domain, extra] = address.split('@');
  if (address.length > 254 || !name || name.length > 64 || !domain || extra !== undefined ||
      !/^[a-zA-Z0-9.!#$%&'*+/=?^_\x60{|}~-]+$/.test(name) || name.startsWith('.') ||
      name.endsWith('.') || name.includes('..') || !/\.[a-zA-Z]{2,63}$/.test(domain) ||
      domain.split('.').some(part => !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(part))) {
    return 'Enter a valid email address.';
  }
  const candidate = mailbox(address);
  if (signIn && candidate === mailbox(signIn)) {
    return candidate === '@sfu.ca'
      ? 'You sign in with SFU. Choose a different inbox outside SFU so the code can’t go to an alias of your login.'
      : 'Choose a different inbox from the one you use to sign in. An alias of that inbox won’t work.';
  }
  return '';
}

type BackupAction =
  | { action: 'backup-status' }
  | { action: 'remove-backup-email'; revision: string }
  | { action: 'send-backup-setup'; email: string; revision: string }
  | { action: 'verify-backup-setup'; email: string; code: string }
  | { action: 'send-backup-email'; email: string }
  | { action: 'verify-backup-email'; email: string; code: string };

export type BackupStatus = { status: 'configured' | 'inactive' | 'empty' | 'ineligible'; revision: string };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Only a definite rejection leaves an email setup proof safe to retry.
class BackupCodeRejected extends SetupError {}
export const canRetryBackupCode = (cause: unknown) => cause instanceof BackupCodeRejected;

class BackupSendUncertain extends SetupError {}
export const isBackupSendUncertain = (cause: unknown) => cause instanceof BackupSendUncertain;

// A verification may have used up the one-time code. Keep only a way to
// refresh this login in memory. Never retain the code or send it again.
class BackupRefreshPending extends SetupError {
  constructor(readonly retry: () => Promise<void>) {
    super('Couldn’t refresh this sign-in. Check your connection and retry without entering another code.');
  }
}
export const backupRefreshRetry = (cause: unknown) => cause instanceof BackupRefreshPending ? cause.retry : null;

async function requireCurrentLogin(auth: Auth, accountId: string, token: string, deliverySession?: string) {
  const live = await auth.getSession();
  const session = live.data.session;
  if (live.error || !session?.access_token || session.user?.id !== accountId ||
      (deliverySession ? sessionIdFor(session.access_token, accountId) !== deliverySession : session.access_token !== token)) {
    throw new SetupError('Your sign-in changed. Reopen Clu.');
  }
}

async function refreshBackupSignIn(client: SupabaseClient, accountId: string, token: string, accepted: boolean) {
  // A failed response can arrive after the single-use grant committed. Do
  // not replay the code. Wait for a token issued after the redemption second.
  await new Promise(resolve => setTimeout(resolve, 1200));
  let renewed: string;
  try {
    await requireCurrentLogin(client.auth, accountId, token);
    const refreshed = await client.auth.refreshSession();
    const session = refreshed.data?.session;
    if (refreshed.error || !session?.access_token || session.access_token === token) throw new Error();
    if (session.user.id !== accountId) throw new SetupError('Your sign-in changed. Reopen Clu.');
    renewed = session.access_token;
  } catch (cause) {
    if (cause instanceof SetupError) throw cause;
    throw new BackupRefreshPending(() => refreshBackupSignIn(client, accountId, token, false));
  }
  await requireCurrentLogin(client.auth, accountId, renewed);
  if (!accepted) {
    // Never treat a token refresh as proof. The gate independently checks
    // this same bearer before showing private screens, including on retry.
    const seconds = await sfuAccessSeconds(client, renewed);
    await requireCurrentLogin(client.auth, accountId, renewed);
    if (!seconds) {
      throw new SetupError('Couldn’t confirm this sign-in. Go back to sign-in to check again before requesting another code.');
    }
  }
}

async function requestBackup(client: SupabaseClient, accountId: string, body: BackupAction) {
  try {
    const current = await client.auth.getSession();
    const login = current.data.session;
    if (current.error || !login?.access_token || login.user?.id !== accountId) throw new SetupError('Your sign-in changed. Reopen Clu.');
    const token = login.access_token;
    if ('email' in body) {
      const message = backupEmailError(body.email, login.user.email);
      if (message) throw new SetupError(message);
      body = { ...body, email: body.email.trim().toLowerCase() };
    }
    if ('code' in body && !/^[A-F0-9]{12}$/.test(body.code)) {
      throw new SetupError('Enter the 12 characters from the email.');
    }
    // Only delivery may keep the code entry open across a bearer refresh.
    // Checking, changing or redeeming a backup still requires the exact token.
    const sending = body.action === 'send-backup-setup' || body.action === 'send-backup-email';
    const deliverySession = sending ? sessionIdFor(token, accountId) : undefined;
    if (deliverySession === null) throw new SetupError('Your sign-in changed. Reopen Clu.');
    // Race the entire invocation, including JSON parsing. Some native fetch
    // implementations don't settle after aborting a partially received body.
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<null>(resolve => {
      timer = setTimeout(() => { resolve(null); controller.abort(); }, 15000);
    });
    let response;
    try {
      response = await Promise.race([deadline, client.functions.invoke('mfa-recovery', {
        body, headers: { Authorization: 'Bearer ' + token }, signal: controller.signal,
      })]);
    } catch {
      // A transport or response parsing error leaves the outcome unknown.
      response = null;
    } finally {
      clearTimeout(timer);
    }
    switch (response?.error?.context?.status) {
      case 400: throw new BackupCodeRejected('Check the address and newest code. It may have expired.');
      case 401: throw new SetupError('Your sign-in changed. Reopen Clu.');
      case 403: throw new SetupError('Try a fresh sign-in or choose another recovery option.');
      case 409: throw new SetupError('Your backup email changed. Reopen settings to check it.');
      case 422: throw new BackupCodeRejected('Choose a different inbox from any account you use to sign in.');
      case 429: throw new BackupCodeRejected(body.action === 'send-backup-setup'
        ? 'Too many requests. Wait at least a minute. If setup is still limited, try later or use another inbox you control.'
        : 'Too many requests. Wait at least a minute between codes. You can request up to five per hour.');
    }
    const data = response?.error ? null : response?.data;
    if (body.action === 'verify-backup-email') {
      await refreshBackupSignIn(client, accountId, token, data?.status === 'granted');
      return { status: 'granted' };
    }
    await requireCurrentLogin(client.auth, accountId, token, deliverySession);
    if (sending && data?.status !== 'sent') {
      throw new BackupSendUncertain('We couldn’t confirm delivery. If a code arrives, enter it here within 10 minutes.');
    }
    if (!data) throw new SetupError(recoveryUnavailable);
    return data;
  } catch (error) {
    throw error instanceof SetupError ? error : new SetupError(recoveryUnavailable);
  }
}

export async function getBackupStatus(client: SupabaseClient, accountId: string): Promise<BackupStatus> {
  const result = await requestBackup(client, accountId, { action: 'backup-status' });
  if (result?.status === 'ineligible') return { status: 'ineligible', revision: 'none' };
  if (result?.status === 'empty' && result.revision === 'none') return { status: 'empty', revision: 'none' };
  if ((result?.status === 'configured' || result?.status === 'inactive') &&
      typeof result.revision === 'string' && uuid.test(result.revision)) {
    return { status: result.status, revision: result.revision };
  }
  throw new SetupError(recoveryUnavailable);
}

export async function updateBackup(client: SupabaseClient, accountId: string, body: Exclude<BackupAction, { action: 'backup-status' }>) {
  const result = await requestBackup(client, accountId, body);
  const expected = {
    'send-backup-setup': 'sent', 'verify-backup-setup': 'configured', 'remove-backup-email': 'removed',
    'send-backup-email': 'sent', 'verify-backup-email': 'granted',
  }[body.action];
  if (result?.status !== expected) throw new SetupError(recoveryUnavailable);
}

// Support requests take no destination or user ID. The worker derives both from the login
// and validates the live session before sending or consuming a challenge.
async function requestRecovery(client: SupabaseClient, token: string, action: RecoveryAction, code?: string) {
  const body = action === 'send' ? { action } : { action: 'verify', purpose: action, code };
  const { data, error } = await client.functions.invoke('mfa-recovery', {
    body, headers: { Authorization: 'Bearer ' + token },
  });
  if (error) {
    switch (error.context?.status) {
      case 400: throw new SetupError('That recovery code is invalid or expired. Use the latest email.');
      case 429: throw new SetupError('Too many requests. Wait before trying again.');
      case 401:
      case 403: throw new SetupError('This session can’t complete recovery. Check the account and device or contact support@joinclu.app.');
      default: throw new SetupError(recoveryUnavailable);
    }
  }
  if (data?.status !== (action === 'send' ? 'sent' : action)) throw new SetupError(recoveryUnavailable);
  return data;
}

export async function emailRecovery(client: SupabaseClient, accountId: string, action: RecoveryAction, code?: string) {
  try {
    if (action !== 'send' && !/^[A-F0-9]{12}$/.test(code ?? '')) throw new SetupError('Enter the 12 characters from the email.');
    const current = await client.auth.getSession();
    const login = current.data.session;
    if (current.error || !login || login.user.id !== accountId) throw new SetupError('Your sign-in changed. Reopen Clu.');
    const data = await requestRecovery(client, login.access_token, action, code);
    if (action === 'support') {
      if (typeof data.reference !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(data.reference)) {
        throw new SetupError(recoveryUnavailable);
      }
      return data.reference as string;
    }
    return '';
  } catch (error) {
    throw error instanceof SetupError ? error : new SetupError(recoveryUnavailable);
  }
}

export async function beginSetup(client: SupabaseClient, accountId: string): Promise<Setup> {
  // Do not offer enrollment on older deployments or if PostgREST has not
  // picked up the enforcement hook yet. This is checked again on every setup.
  const ready = await client.rpc('is_mfa_enforcement_ready');
  if (ready.error) throw new Error('Unable to check two-step verification.');
  if (ready.data !== true) throw new SetupError('Two-step verification is not ready on this server yet. Try again later.');
  const session = await client.auth.getSession();
  const login = session.data.session;
  if (session.error || !login || login.user.id !== accountId ||
      (await readFactors(client.auth, login.access_token, accountId)).length > 0) {
    throw new SetupError('Your account changed. Open two-step verification again.');
  }
  // Leaving setup (including a closed tab) may leave an unverified factor
  // until Auth expires it. Give a retry its own name without deleting others.
  // Authenticator apps display the QR issuer, while Clu reads friendly_name.
  // Use the same public label for both and for manual key entry.
  // Older "Clu xxxxxxxx" names were internal and never appeared in the QR.
  const label = 'Clu-' + globalThis.crypto.randomUUID().slice(0, 8);
  const { data, error } = await client.auth.mfa.enroll({
    factorType: 'totp', issuer: label, friendlyName: label,
  });
  // Auth enrollment can be paused independently of the Data API safeguard.
  if (error?.code === 'mfa_totp_enroll_not_enabled') {
    throw new SetupError('New authenticator setup is paused. Try again later. You can keep signing in as usual.');
  }
  if (error || !data?.totp?.secret || !data.id) throw new Error('Couldn’t start setup. Check your connection and try again.');
  // Auth JS prefixes the SVG with a data URI. Keep it with the in-memory
  // enrollment only. An absent image must not prevent manual setup.
  const svg = data.totp.qr_code?.replace(/^data:image\/svg\+xml;utf-8,/, '') ?? '';
  return { id: data.id, label, secret: data.totp.secret, qrSvg: svg.includes('<svg') ? svg : '' };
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
