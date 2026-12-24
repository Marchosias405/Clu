import { toByteArray } from 'base64-js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// For local continuity across bearer refreshes only. Auth establishes the session.
export function sessionIdFor(token: string, accountId: string): string | null {
  try {
    const part = token.split('.')[1];
    const bytes = toByteArray(part.padEnd(Math.ceil(part.length / 4) * 4, '='));
    const { session_id, sub } = JSON.parse(Array.from(bytes, b => String.fromCharCode(b)).join(''));
    if (accountId && sub === accountId && typeof session_id === 'string' && uuid.test(session_id)) {
      return session_id.toLowerCase();
    }
  } catch { /* No usable session identity. */ }
  return null;
}
