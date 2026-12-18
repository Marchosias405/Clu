import { fromByteArray } from 'base64-js';
import { env } from './env';
import { assertOfferSession } from './offers';
import { isReportId } from './safetyReports';

const MAX_BYTES = 5 * 1024 * 1024;

function imageType(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte)) return 'image/png';
  if (String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF'
    && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

// Storage checks the current avatar and admin role at download time. Never
// mint a shareable URL or hand a bearer token to an image loader.
export async function loadAdminProfileAvatar(
  userId: string, profileId: string, path: string, signal: AbortSignal
): Promise<string | null> {
  if (signal.aborted || !isReportId(userId) || !isReportId(profileId)
    || typeof path !== 'string' || !path.startsWith(`${profileId}/`)) return null;
  const file = path.slice(profileId.length + 1);
  const match = /^[a-z0-9_-]{1,128}\.(jpe?g|png|webp)$/i.exec(file);
  if (!match) return null;
  const extension = match[1].toLowerCase();
  const mime = extension === 'jpg' ? 'image/jpeg' : `image/${extension}`;

  const { access_token: token } = await assertOfferSession(userId);
  if (signal.aborted || !token) return null;
  const response = await fetch(`${env.supabaseUrl}/storage/v1/object/authenticated/avatars/${path}`, {
    headers: { Authorization: `Bearer ${token}`, apikey: env.supabasePublishableKey, 'Cache-Control': 'no-store' },
    cache: 'no-store', credentials: 'omit', redirect: 'error', signal,
  });
  if (signal.aborted || !response.ok || response.redirected
    || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== mime
    || Number(response.headers.get('content-length')) > MAX_BYTES) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (signal.aborted || bytes.length > MAX_BYTES || imageType(bytes) !== mime) return null;
  const current = await assertOfferSession(userId);
  if (signal.aborted || current.access_token !== token) return null;
  return `data:${mime};base64,${fromByteArray(bytes)}`;
}
