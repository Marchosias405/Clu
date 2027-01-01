import { sessionDataStore } from '../demo/storage';
import { env } from './env';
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
  viewer: { display_name: string; major: string | null; is_discoverable: boolean } | null;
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
  const self = data.viewer;
  const preview = typeof self?.display_name === 'string' && typeof self.is_discoverable === 'boolean'
    ? { display_name: self.display_name.trim(), is_discoverable: self.is_discoverable,
        major: typeof self.major === 'string' ? self.major.trim() : null }
    : null;
  return { identity_private: data.identity_private, revision: data.revision, entries, viewer: preview };
}

const SAVE_DEADLINE_MS = 30_000;
const privacyWrites = new Map<string, Promise<void>>();
const generations = new Map<string, number>();

// Persist a one-bit intent per revision before dispatch, never a board, profile
// or token. A delayed cleanup in another tab cannot erase a newer revision.
function markerPrefix(userId: string) {
  return 'campusclutch:board-save:v1:' + encodeURIComponent(env.supabaseUrl) + ':' + userId.toLowerCase() + ':';
}

export async function readLeaderboard(userId: string): Promise<Leaderboard> {
  // Pause clears the sheet and board. Keep them unavailable until a fresh
  // read can see the settled write, including after a lost response.
  const storage = sessionDataStore();
  const pending = privacyWrites.get(userId);
  if (pending) await pending;
  const generation = generations.get(userId);
  const prefix = markerPrefix(userId);
  // Only retire keys observed before the server snapshot.
  const keys = (await storage.getAllKeys()).filter(key => key.startsWith(prefix) && uuid.test(key.slice(prefix.length)));
  const session = await assertOfferSession(userId);
  const { data, error } = await supabase.rpc('get_points_leaderboard')
    .setHeader('Authorization', 'Bearer ' + session.access_token);
  if (error) throw error;
  await assertOfferSession(userId);
  const board = parseBoard(data, userId);
  const key = prefix + board.revision;
  const stale = keys.filter(name => name !== key);
  if (stale.length) await storage.multiRemove(stale);
  const prior = await storage.getItem(key);
  if (privacyWrites.has(userId) || generations.get(userId) !== generation || (prior === null && keys.includes(key))) {
    throw new Error('Leaderboard privacy changed. Refresh to check it.');
  }
  if (prior === null) return board;
  // A lost response can precede the server commit. Use the more private of
  // the requested and observed values. Never replay a choice to reveal a name.
  // Either this rotates the revision or the competing save wins (PT409).
  return savePrivacy(userId, board.identity_private || prior !== 'show', board.revision, true);
}

export async function setLeaderboardPrivacy(userId: string, identityPrivate: boolean, revision: string) {
  if (privacyWrites.has(userId)) throw new Error('A privacy save is already in progress');
  if (!uuid.test(revision)) throw new Error('Refresh to check your privacy preference');
  return savePrivacy(userId, identityPrivate, revision);
}

async function savePrivacy(userId: string, identityPrivate: boolean, revision: string, recovering = false) {
  generations.set(userId, (generations.get(userId) ?? 0) + 1);
  const key = markerPrefix(userId) + revision;
  const save = writePrivacy(userId, identityPrivate, revision, key, recovering);
  privacyWrites.set(userId, save.then(() => undefined, () => undefined));
  try {
    return await save;
  } finally {
    privacyWrites.delete(userId);
  }
}

async function writePrivacy(userId: string, identityPrivate: boolean, revision: string, key: string, recovering: boolean) {
  const storage = sessionDataStore();
  if (!recovering && await storage.getItem(key) !== null) throw new Error('Refresh to confirm the last privacy save');
  const session = await assertOfferSession(userId);
  await storage.setItem(key, identityPrivate ? 'hide' : 'show');
  const { data, error } = await saveWithDeadline(session.access_token, identityPrivate, revision);
  if (error) {
    if (error.code === 'PT409') await storage.removeItem(key);
    throw error;
  }
  await assertOfferSession(userId);
  const saved = parseBoard(data, userId);
  if (saved.identity_private !== identityPrivate || saved.revision === revision) throw new Error('Preference not confirmed');
  await storage.removeItem(key);
  return saved;
}

async function saveWithDeadline(token: string, identityPrivate: boolean, revision: string) {
  const controller = new AbortController();
  const rpc = supabase.rpc('set_leaderboard_privacy', {
    p_identity_private: identityPrivate, p_revision: revision,
  }).setHeader('Authorization', 'Bearer ' + token).abortSignal(controller.signal);
  // Also bound clients whose fetch implementation ignores the abort.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Leaderboard save timed out'));
      controller.abort();
    }, SAVE_DEADLINE_MS);
  });
  try {
    return await Promise.race([rpc, timeout]);
  } finally {
    clearTimeout(timer);
  }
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
