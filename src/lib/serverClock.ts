import { toByteArray } from 'base64-js';
import { Platform } from 'react-native';
import { env } from './env';

type ClockReading = { tick: number; wall: number };
type Sample = ClockReading & { epoch: number; drifted?: boolean };
let sample: Sample | undefined;
let pending: Promise<void> | undefined;
let retryAfter = 0;
let displayEstimate: { epoch: number; tick: number } | undefined;
const clockListeners = new Set<() => void>();

export function subscribeServerClock(listener: () => void) {
  clockListeners.add(listener);
  return () => { clockListeners.delete(listener); };
}

// Keep calendars and countdowns renderable while offline. A provisional clock
// is never used to project token expiry or to satisfy syncServerClock().
// The server still enforces deadlines, visibility holds and account access.
export function serverNow() {
  const clock = sample ?? (displayEstimate ??= { epoch: Date.now(), tick: performance.now() });
  return clock.epoch + (performance.now() - clock.tick);
}

function readClocks(): ClockReading {
  return { tick: performance.now(), wall: Date.now() };
}

function recordTime(epoch: number, started: ClockReading) {
  if (!Number.isSafeInteger(epoch) || epoch <= 0 || !Number.isFinite(new Date(epoch).getTime())) return false;
  // Timers can pause during sleep. Require a prompt response on both clocks,
  // whether the time came from a Date header or a parsed token response.
  const { tick, wall } = readClocks();
  if (!withinSampleWindow(tick - started.tick) || !withinSampleWindow(wall - started.wall)) return false;
  sample = { epoch, tick, wall };
  retryAfter = 0;
  clockListeners.forEach(listener => listener());
  return true;
}

// Device sleep may pause the monotonic timer. Once the two clocks diverge,
// only a new server observation can make the scheduler trust the time again.
function trustedTime(tick = performance.now(), wall = Date.now()) {
  if (!sample || sample.drifted) return;
  const age = tick - sample.tick;
  if (age >= 0 && Math.abs(wall - sample.wall - age) < 2000) return sample.epoch + age;
  sample.drifted = true;
}

// Deadlines need a fresh drift check after awaiting work such as storage I/O.
// Unlike serverNow(), this never returns a provisional or drifted estimate.
export function trustedServerNow() {
  return trustedTime();
}

function withinSampleWindow(elapsedMs: number) {
  return elapsedMs >= 0 && elapsedMs <= 5000;
}

// A fresh token response can recover a skewed device even if the browser
// hides every Date header. Never infer the current time from a stored token.
export const fetchWithAuthClock: typeof fetch = async (input, init) => {
  const started = typeof input === 'string' && input.startsWith(env.supabaseUrl + '/auth/v1/token?')
    ? readClocks() : undefined;
  const response = await fetch(input, init);
  if (started && response.ok && !response.redirected && trustedTime() === undefined) {
    try {
      const { expires_at, expires_in } = await response.clone().json();
      if (trustedTime() === undefined && Number.isSafeInteger(expires_at) && Number.isSafeInteger(expires_in) && expires_in > 0) {
        recordTime((expires_at - expires_in) * 1000, started);
      }
    } catch { /* Always return the original response to Auth JS. */ }
  }
  return response;
};

async function readTime(web: boolean, timeoutMs: number) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Anonymous GET avoids recursion under the SDK storage lock.
    const url = web ? window.location.origin + '/?clu-clock=1' : env.supabaseUrl + '/auth/v1/settings';
    const started = readClocks();
    const response = await fetch(url, {
      headers: web ? { Accept: 'text/html' } : { apikey: env.supabasePublishableKey },
      signal: controller.signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
    });
    if (!response.ok || response.redirected) return false;
    const epoch = Date.parse(response.headers.get('date') ?? '');
    const age = Number(response.headers.get('age') ?? 0);
    return Number.isSafeInteger(age) && age >= 0 && recordTime(epoch + age * 1000, started);
  } catch { return false; }
  finally { clearTimeout(timeout); }
}

async function calibrate() {
  // Browsers may hide Auth's Date header. Try the app origin first, then the
  // configured project, sharing the same overall timeout as native.
  const web = Platform.OS === 'web';
  if (web && await readTime(true, 2500)) return;
  if (await readTime(false, web ? 2500 : 5000)) return;
  retryAfter = performance.now() + 30_000;
}

// The isolated sample campus uses only elapsed local time until app reload.
let sampleOnly = false;
export function startSampleClock() { sampleOnly = true; }

export async function syncServerClock() {
  if (sampleOnly) return;
  const tick = performance.now();
  if (sample && trustedTime(tick) !== undefined && tick - sample.tick < 15 * 60_000) return;
  if (!sample || tick >= retryAfter) {
    pending ??= calibrate().finally(() => { pending = undefined; });
    await pending;
  }
  // A retained estimate can still render the UI, but it cannot start a new
  // verification window after clock drift, including during the retry delay.
  if (trustedTime() === undefined) throw new Error('Could not check server time. Check your connection and retry.');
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
  // A failed clock read must not hide a saved session. On cold starts let
  // Auth JS use its original metadata and retry calibration on a later read.
  if (!sample && performance.now() < retryAfter) return raw;
  try { await syncServerClock(); } catch { /* Recheck the sample below. */ }
  if (!sample) return raw;
  const wall = Date.now();
  const now = trustedTime(performance.now(), wall);
  // During a failed resync or retry delay, ask Auth to refresh immediately.
  // Never fall back to the phone's idea of the original expiry after drift.
  // Auth JS treats zero as missing, so keep the expired timestamp nonzero.
  const remaining = now === undefined ? -1000 : exp * 1000 - now;
  session.expires_at = Math.floor((wall + remaining) / 1000) || -1;
  return JSON.stringify(session);
}
