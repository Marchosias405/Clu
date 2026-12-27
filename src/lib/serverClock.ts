import { toByteArray } from 'base64-js';
import { Platform } from 'react-native';
import { env } from './env';

type Sample = { epoch: number; tick: number; wall: number };
let sample: Sample | undefined;
let pending: Promise<void> | undefined;
let retryAfter = 0;

// An absolute server instant plus elapsed time. The phone wall clock is used
// only to detect jumps/sleep and translate Auth JS's refresh schedule.
export function serverNow() {
  if (!sample) throw new Error('Waiting for server time. Please retry.');
  return sample.epoch + (performance.now() - sample.tick);
}

async function calibrate() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    // An anonymous GET avoids recursion under the SDK storage lock. Auth's
    // Date header is hidden by CORS in browsers, so use our own web origin
    // there. Do not send a session, cookies or a URL containing auth codes.
    const web = Platform.OS === 'web';
    const url = web ? window.location.origin + '/?clu-clock=1' : env.supabaseUrl + '/auth/v1/settings';
    const response = await fetch(url, {
      headers: web ? { Accept: 'text/html' } : { apikey: env.supabasePublishableKey },
      signal: controller.signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    });
    if (!response.ok || response.redirected) throw new Error();
    const epoch = Date.parse(response.headers.get('date') ?? '');
    const age = Number(response.headers.get('age') ?? 0);
    if (!Number.isFinite(epoch) || !Number.isSafeInteger(age) || age < 0) throw new Error();
    sample = { epoch: epoch + age * 1000, tick: performance.now(), wall: Date.now() };
  } catch {
    // Never discard a saved login because this device cannot reach the clock.
    if (!sample) throw new Error('Could not check server time. Check your connection and retry.');
    // A failed refresh must not stall every read behind another network timeout.
    retryAfter = performance.now() + 30_000;
  } finally { clearTimeout(timeout); }
}

export async function syncServerClock() {
  if (sample) {
    const tick = performance.now();
    if (tick < retryAfter) return;
    const age = tick - sample.tick;
    if (age >= 0 && age < 15 * 60_000 && Math.abs(Date.now() - sample.wall - age) < 2000) return;
  }
  pending ??= calibrate().finally(() => { pending = undefined; });
  await pending;
}

// Supabase compares expires_at with Date.now() on every storage read. Present
// the remaining server lifetime in that clock domain *only* to its scheduler.
// The original JWT and refresh token are untouched. The server still verifies
// signature, expiry, session, MFA and standing on protected operations.
export async function forAuthScheduler(raw: string | null) {
  if (!raw) return raw;
  let session, exp;
  try {
    session = JSON.parse(raw);
    const part = session.access_token.split('.')[1];
    const bytes = toByteArray(part.padEnd(Math.ceil(part.length / 4) * 4, '='));
    exp = JSON.parse(Array.from(bytes, b => String.fromCharCode(b)).join('')).exp;
    if (!Number.isSafeInteger(exp) || exp <= 0) return raw;
  } catch { return raw; } // Leave malformed sessions to the SDK.
  await syncServerClock();
  const remaining = exp * 1000 - serverNow();
  session.expires_at = Math.floor((Date.now() + remaining) / 1000);
  return JSON.stringify(session);
}
