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
};

export type Leaderboard = {
  identity_private: boolean;
  revision: string;
  entries: LeaderboardEntry[];
};

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function parseBoard(data: Leaderboard, viewer: string): Leaderboard {
  if (typeof data?.identity_private !== 'boolean' || !uuid.test(data.revision)
    || !Array.isArray(data.entries) || data.entries.length > 50) {
    throw new Error('Invalid leaderboard');
  }

  const entries = data.entries.map((row, index) => {
    if (row.rank !== index + 1 || !Number.isSafeInteger(row.points) || typeof row.is_self !== 'boolean') {
      throw new Error('Invalid standing');
    }
    const id = row.profile_id;
    const name = row.display_name?.trim();
    const visible = id && uuid.test(id) && name && (id === viewer) === row.is_self &&
      !(row.is_self && data.identity_private);
    // Discard all identity fields for anonymous students, even on a partial response.
    return {
      rank: row.rank, points: row.points, is_self: row.is_self, major: row.major?.trim() || null,
      profile_id: visible ? id : null,
      display_name: visible ? name : null,
      avatar_path: visible && row.avatar_path?.startsWith(id + '/') ? row.avatar_path : null,
      is_sfu_verified: visible ? row.is_sfu_verified === true : null,
    };
  });
  return { identity_private: data.identity_private, revision: data.revision, entries };
}

export async function readLeaderboard(userId: string): Promise<Leaderboard> {
  const session = await assertOfferSession(userId);
  const { data, error } = await supabase.rpc('get_points_leaderboard')
    .setHeader('Authorization', 'Bearer ' + session.access_token);
  if (error) throw error;
  await assertOfferSession(userId);
  return parseBoard(data, userId);
}

export async function setLeaderboardPrivacy(userId: string, identityPrivate: boolean, revision: string) {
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
