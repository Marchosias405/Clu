import { toByteArray } from 'base64-js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Decode only for routing. Realtime validates the JWT, and Postgres checks the
// recipient's verified factor and live session at join and at delivery.
export function activityRoute(userId: string, accessToken: string): string {
  try {
    const part = accessToken.split('.')[1];
    const bytes = toByteArray(part.padEnd(Math.ceil(part.length / 4) * 4, '='));
    const { sub, aal, session_id } = JSON.parse(new TextDecoder().decode(bytes));
    if (sub === userId && aal === 'aal2' && typeof session_id === 'string' && uuid.test(session_id)) {
      return `aal2:${session_id.toLowerCase()}`;
    }
  } catch { /* No protected route for an unrecognized token. */ }
  return userId;
}
