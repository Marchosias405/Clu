import { MessagingError, openRequestConversation } from './messages';
import { loadReservedRound } from './requestConversations';
import { supabase } from './supabase';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNAVAILABLE = 'Unable to load this request contact. Check your connection and retry.';

export type RequestContact = {
  profileId: string;
  displayName: string;
  major: string | null;
  yearOfStudy: number | null;
  campusDisplayName: string | null;
  isSfuVerified?: boolean;
};

function id(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new MessagingError('INVALID_INPUT', 'Choose a valid request or account.');
  }
  return value.toLowerCase();
}

async function sessionFor(userId: string) {
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) throw error;
    if (data.session?.user.id.toLowerCase() !== userId || !data.session.access_token) {
      throw new MessagingError('ACCOUNT_CHANGED', 'Your account changed. Reopen this request before continuing.');
    }
    return data.session;
  } catch (error) {
    if (error instanceof MessagingError) throw error;
    throw new MessagingError('CONTACT_UNAVAILABLE', UNAVAILABLE);
  }
}

async function call(userId: string, requestId: string, otherProfileId: string, method: string): Promise<unknown> {
  const actor = id(userId), request = id(requestId), other = id(otherProfileId);
  if (actor === other) throw new MessagingError('INVALID_INPUT', 'Choose someone else to message.');
  const session = await sessionFor(actor);
  const accessToken = session.access_token;
  let response: { data: unknown; error: unknown } | undefined;
  try {
    response = await supabase.rpc(method, { p_request_id: request, p_other_profile_id: other })
      .setHeader('Authorization', `Bearer ${accessToken}`);
  } catch {
    // Check the session even after failure; stale errors must not belong to another account.
  }
  await sessionFor(actor);
  if (!response || response.error) {
    const code = response?.error && typeof response.error === 'object' && 'code' in response.error
      ? response.error.code : null;
    if (method === 'get_request_contact_v3' && code === 'PGRST202') {
      throw new MessagingError(code, UNAVAILABLE);
    }
    if (code === '42501' || code === '22023') {
      throw new MessagingError(String(code), 'This request contact is unavailable to your account. Refresh the request.');
    }
    throw new MessagingError('CONTACT_UNAVAILABLE', UNAVAILABLE);
  }
  return response.data;
}

export async function loadRequestContact(userId: string, requestId: string, otherProfileId: string): Promise<RequestContact> {
  try {
    return await readContact(userId, requestId, otherProfileId, 'get_request_contact_v3');
  } catch (error) {
    // v2 can predate the per-offer disclosure. Fall back to a badge-free
    // contact on a missing RPC only, never on denied or invalid contacts.
    if (!(error instanceof MessagingError) || error.code !== 'PGRST202') throw error;
    return readContact(userId, requestId, otherProfileId, 'get_request_contact');
  }
}

async function readContact(userId: string, requestId: string, otherProfileId: string,
  method: 'get_request_contact' | 'get_request_contact_v3'): Promise<RequestContact> {
  const data = await call(userId, requestId, otherProfileId, method);
  try {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    const row = data as Record<string, unknown>;
    if (id(row.profile_id) !== id(otherProfileId) || typeof row.display_name !== 'string' || !row.display_name.trim()
      || (row.major !== null && typeof row.major !== 'string')
      || (row.campus_display_name !== null && typeof row.campus_display_name !== 'string')
      || (row.year_of_study !== null && (typeof row.year_of_study !== 'number'
        || !Number.isInteger(row.year_of_study) || row.year_of_study < 1 || row.year_of_study > 8))) throw new Error();
    return { profileId: id(row.profile_id), displayName: row.display_name, major: row.major as string | null,
      ...(method === 'get_request_contact_v3' && typeof row.is_sfu_verified === 'boolean'
        ? { isSfuVerified: row.is_sfu_verified } : {}),
      yearOfStudy: row.year_of_study as number | null, campusDisplayName: row.campus_display_name as string | null };
  } catch {
    throw new MessagingError('INVALID_RESPONSE', UNAVAILABLE);
  }
}

/** One DM can span multiple requests. Look up only a currently readable
 * context and keep the limited DM projection without verification status.
 * A past conversation alone is never permission to read profile fields. */
export async function loadRequestChatContact(userId: string, otherProfileId: string): Promise<RequestContact | null> {
  const actor = id(userId), peer = id(otherProfileId);
  if (actor === peer) throw new MessagingError('INVALID_INPUT', 'Choose another request contact.');
  const session = await sessionFor(actor);
  const authorization = `Bearer ${session.access_token}`;
  let requestId: string | undefined;
  try {
    // requests_read includes live posts and accepted or historical assignments.
    const post = await supabase.from('requests').select('id').eq('owner_id', peer)
      .order('created_at', { ascending: false }).limit(1).maybeSingle().setHeader('Authorization', authorization);
    if (post.error) throw post.error;
    if (post.data) requestId = id(post.data.id);
    else {
      // RLS on another student's offers limits these to the viewer's own posts.
      const offer = await supabase.from('request_offers').select('request_id').eq('offering_user_id', peer)
        .order('created_at', { ascending: false }).limit(1).maybeSingle().setHeader('Authorization', authorization);
      if (offer.error) throw offer.error;
      if (offer.data) requestId = id(offer.data.request_id);
    }
  } catch {
    await sessionFor(actor);
    throw new MessagingError('CONTACT_UNAVAILABLE', UNAVAILABLE);
  }
  await sessionFor(actor);
  if (!requestId) return null;
  try {
    return await readContact(actor, requestId, peer, 'get_request_contact');
  } catch (error) {
    // An expired or removed post can disappear between the two reads.
    if (error instanceof MessagingError && error.code === '42501') return null;
    throw error;
  }
}

export async function startRequestContactConversation(userId: string, requestId: string, otherProfileId: string): Promise<string> {
  // Only a successful empty lookup allows the pre-offer route. Never bypass a
  // failed assignment link by silently opening an unassociated direct message.
  const round = await loadReservedRound(userId, requestId, otherProfileId);
  if (round !== null) return openRequestConversation(userId, requestId, round);
  const data = await call(userId, requestId, otherProfileId, 'start_request_contact_conversation');
  try { return id(data); } catch { throw new MessagingError('INVALID_RESPONSE', UNAVAILABLE); }
}
