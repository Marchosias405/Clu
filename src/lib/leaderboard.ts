import { assertOfferSession } from './offers';
import { supabase } from './supabase';

export type LeaderboardEntry = {
  rank: number;
  major: string | null;
  points: number;
  is_self: boolean;
  profile_id: string | null;
  display_name: string | null;
  avatar_path: string | null;
  is_sfu_verified: boolean | null;
  year_of_study: number | null;
  interests: string[] | null;
};

export type Leaderboard = {
  identity_private: boolean;
  revision: string;
  entries: LeaderboardEntry[];
};

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

type BoardResponse = Omit<Leaderboard, 'entries'> & {
  entries: (LeaderboardEntry & { access_level: 'anonymous' | 'name' | 'profile' })[];
};

function parseBoard(data: BoardResponse, viewer: string): Leaderboard {
  if (typeof data?.identity_private !== 'boolean' || !uuid.test(data.revision)
    || !Array.isArray(data.entries) || data.entries.length > 50) {
    throw new Error('Invalid leaderboard');
  }

  const entries = data.entries.map((row, index) => {
    if (row.rank !== index + 1 || !Number.isSafeInteger(row.points) || typeof row.is_self !== 'boolean') {
      throw new Error('Invalid standing');
    }
    const id = row.profile_id;
    const name = row.is_self && data.identity_private ? null : row.display_name?.trim();
    // A name is not permission to open a profile. Fail closed on partial or
    // contradictory responses, including a private card belonging to the viewer.
    const full = row.access_level === 'profile' && !!name && typeof id === 'string' && uuid.test(id)
      && (id === viewer) === row.is_self;
    const year = row.year_of_study;
    return {
      rank: row.rank, points: row.points, is_self: row.is_self, major: row.major?.trim() || null,
      profile_id: full ? id : null,
      display_name: full || row.access_level === 'name' ? name || null : null,
      avatar_path: full && row.avatar_path?.startsWith(id + '/') ? row.avatar_path : null,
      is_sfu_verified: full ? row.is_sfu_verified === true : null,
      year_of_study: full && year !== null && Number.isInteger(year) && year >= 1 && year <= 8 ? year : null,
      interests: full && Array.isArray(row.interests)
        ? row.interests.filter(label => typeof label === 'string' && label.trim().length > 0) : null,
    };
  });
  return { identity_private: data.identity_private, revision: data.revision, entries };
}

// A screen can lose focus or unmount while its privacy write is still pending.
// Keep only the completion signal for that account across screen lifetimes.
const privacyWrites = new Map<string, Promise<void>>();

export async function readLeaderboard(userId: string): Promise<Leaderboard> {
  // Pause clears the sheet and board. Keep them unavailable until a fresh
  // read can see the settled write, including after a lost response.
  const pending = privacyWrites.get(userId);
  if (pending) await pending;
  const session = await assertOfferSession(userId);
  const { data, error } = await supabase.rpc('get_points_leaderboard')
    .setHeader('Authorization', 'Bearer ' + session.access_token);
  if (error) throw error;
  await assertOfferSession(userId);
  return parseBoard(data, userId);
}

export async function setLeaderboardPrivacy(userId: string, identityPrivate: boolean, revision: string) {
  if (privacyWrites.has(userId)) throw new Error('A privacy save is already in progress');
  const save = writePrivacy(userId, identityPrivate, revision);
  privacyWrites.set(userId, save.then(() => undefined, () => undefined));
  try {
    return await save;
  } finally {
    privacyWrites.delete(userId);
  }
}

async function writePrivacy(userId: string, identityPrivate: boolean, revision: string) {
  const session = await assertOfferSession(userId);
  const { data, error } = await supabase.rpc('set_leaderboard_privacy', {
    p_identity_private: identityPrivate, p_revision: revision,
  }).setHeader('Authorization', 'Bearer ' + session.access_token);
  if (error) throw error;
  await assertOfferSession(userId);
  const saved = parseBoard(data, userId);
  if (saved.identity_private !== identityPrivate) throw new Error('Preference not confirmed');
  return saved;
}

// Sign authorized thumbnails in one request. Missing or inaccessible photos use initials.
export async function leaderboardPhotos(userId: string, entries: LeaderboardEntry[]) {
  const photos = new Map<string, string>();
  const paths = entries.flatMap(row => row.avatar_path && row.profile_id ? [row.avatar_path] : []);
  if (!paths.length) return photos;
  await assertOfferSession(userId);
  const { data } = await supabase.storage.from('avatars').createSignedUrls(paths, 120);
  await assertOfferSession(userId);
  for (const item of data ?? []) {
    if (item.path && item.signedUrl && !item.error) photos.set(item.path, item.signedUrl);
  }
  return photos;
}
