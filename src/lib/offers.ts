import { supabase } from './supabase';
import type { CampusRequest } from '../types';

export type OfferAction = 'accepted' | 'rejected' | 'withdrawn';
export type RequestOffer = {
  id: string;
  request_id: string;
  offering_user_id: string;
  status: 'pending' | OfferAction;
  message: string | null;
  created_at: string;
  offer_round: number;
  request_offer_round: number;
  request_points: number;
  request_title: string;
  request_status: 'open' | 'accepted' | 'completed' | 'cancelled' | 'expired';
  accepting_more?: boolean;
  request_deadline_at: string;
  has_assignment_history: boolean;
  helper_display_name: string | null;
  helper_is_sfu_verified: boolean | null;
  helper_major: string | null;
  helper_year: number | null;
  helper_campus: string | null;
};

export async function assertOfferSession(expectedUserId: string) {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (data.session?.user.id !== expectedUserId) {
    throw new Error('Your account changed. Reopen this screen before continuing.');
  }
  return data.session;
}

export async function loadOfferPage(userId: string, requestId: string | null, offset = 0) {
  let session = await assertOfferSession(userId);
  const args = { p_request_id: requestId, p_limit: 20, p_offset: offset };
  let response = await supabase.rpc('get_request_offer_page_v6', args)
    .setHeader('Authorization', `Bearer ${session.access_token}`);
  // v5 can predate the per-offer disclosure. Skip it entirely, including
  // when the schema cache has not yet picked up the notice migration.
  const legacy = response.error?.code === 'PGRST202';
  if (legacy) {
    session = await assertOfferSession(userId);
    response = await supabase.rpc('get_request_offer_page_v4', args)
      .setHeader('Authorization', `Bearer ${session.access_token}`);
  }
  const { data, error } = response;
  if (error) throw error;
  const items = (data as RequestOffer[]).map(row => ({
    ...row,
    helper_is_sfu_verified: !legacy && typeof row.helper_is_sfu_verified === 'boolean'
      ? row.helper_is_sfu_verified : null,
  }));
  // History includes legacy single-helper jobs and posts no longer visible in the feed.
  // Only show offer actions when the current account can still read matching team terms.
  if (!requestId) {
    const candidates = items.filter(o => o.request_status === 'accepted' && o.status !== 'accepted');
    if (candidates.length) {
      const { data: teams, error: lookupError } = await supabase.from('requests')
        .select('id,offer_round,points').in('id', candidates.map(o => o.request_id))
        .eq('status', 'accepted').not('team_revision', 'is', null)
        .setHeader('Authorization', `Bearer ${session.access_token}`);
      if (!lookupError && teams) {
        for (const o of candidates) {
          o.accepting_more = teams.some(r => r.id === o.request_id && r.offer_round === o.request_offer_round && r.points === o.request_points);
        }
      }
    }
  }
  await assertOfferSession(userId);
  return { items, hasMore: items.length === 20, nextOffset: offset + items.length };
}

const noticeRpc = 'submit_my_request_offer_with_notice';
const legacyOfferRpcs = {
  create: 'create_my_request_offer_for_terms',
  renew: 'renew_my_request_offer_for_terms',
  reoffer: 'reoffer_my_withdrawn_offer_for_terms',
} as const;

async function submitOfferWithNotice(
  userId: string, action: keyof typeof legacyOfferRpcs, targetId: string,
  message: string, expectedRound: number, expectedPoints: number,
) {
  const note = message.trim();
  if (note.length > 1000) throw new Error('Keep your message within 1,000 characters.');
  const terms = { p_expected_round: expectedRound, p_expected_points: expectedPoints, p_message: note || null };
  const session = await assertOfferSession(userId);
  let response = await supabase.rpc(noticeRpc, {
    p_action: action, p_target_id: targetId, ...terms,
  }).setHeader('Authorization', `Bearer ${session.access_token}`);
  // Only a schema-cache miss for this exact RPC proves the write never ran.
  if (response.status === 404 && response.error?.code === 'PGRST202' &&
      response.error.message?.startsWith(`Could not find the function public.${noticeRpc}(`)) {
    const current = await assertOfferSession(userId);
    const target = action === 'create' ? { p_request_id: targetId } : { p_offer_id: targetId };
    response = await supabase.rpc(legacyOfferRpcs[action], { ...target, ...terms })
      .setHeader('Authorization', `Bearer ${current.access_token}`);
  }
  if (response.error) throw response.error;
  await assertOfferSession(userId);
  return response.data as string;
}

export async function submitOffer(userId: string, requestId: string, message: string, expectedRound: number, expectedPoints: number) {
  return submitOfferWithNotice(userId, 'create', requestId, message, expectedRound, expectedPoints);
}

export async function decideOffer(userId: string, offerId: string, action: OfferAction, expectedRound: number, expectedPoints?: number) {
  const session = await assertOfferSession(userId);
  const { error } = await supabase.rpc('decide_request_offer_for_round', {
    p_offer_id: offerId, p_action: action, p_expected_round: expectedRound, p_expected_points: expectedPoints ?? null,
  }).setHeader('Authorization', `Bearer ${session.access_token}`);
  if (error) throw error;
  await assertOfferSession(userId);
}

export async function renewOffer(userId: string, offerId: string, expectedRound: number, message: string, expectedPoints: number, sameRoundWithdrawal = false) {
  return submitOfferWithNotice(userId, sameRoundWithdrawal ? 'reoffer' : 'renew', offerId, message, expectedRound, expectedPoints);
}

export async function reopenRequest(userId: string, requestId: string, expectedRound: number, deadlineIso: string) {
  const session = await assertOfferSession(userId);
  const { error } = await supabase.rpc('reopen_my_request', {
    p_request_id: requestId, p_expected_round: expectedRound, p_deadline: deadlineIso,
  }).setHeader('Authorization', `Bearer ${session.access_token}`);
  if (error) throw error;
  await assertOfferSession(userId);
}

export type TeamAction = 'add' | 'replace' | 'remove' | 'leave' | 'complete' | 'cancel';

/** Pin the displayed roster, price and offer identities across confirmation and network retries. */
export async function changeRequestTeam(userId: string, request: CampusRequest, action: TeamAction, offerId?: string, replaceId?: string) {
  if (request.teamRevision === undefined) throw new Error('Refresh this request before choosing a helper');
  const session = await assertOfferSession(userId);
  const { error } = await supabase.rpc('change_request_team', {
    p_request_id: request.id, p_action: action, p_expected_round: request.offerRound,
    p_expected_points: request.points, p_expected_revision: request.teamRevision ?? 0,
    p_offer_id: offerId ?? null, p_replace_id: replaceId ?? null,
  }).setHeader('Authorization', `Bearer ${session.access_token}`);
  if (error) throw error;
  await assertOfferSession(userId);
}

export function offerError(error: unknown, action?: OfferAction | TeamAction | 'create' | 'renew') {
  const failure = error && typeof error === 'object' ? error : {};
  const code = 'code' in failure ? failure.code : null;
  if (code === '23514' && (action === 'add' || action === 'accepted') && 'message' in failure
    && typeof failure.message === 'string' && failure.message.includes('requests_helper_capacity_check')) {
    return 'Refresh to check who’s selected. If all spots are filled, replace a helper.';
  }
  if (code === 'P0005') return 'You’ve offered several times. Wait five minutes, then refresh and try again.';
  if (code === 'P0004') return 'You can have at most 3 active requests. Complete or cancel an active request and try again.';
  if (code === 'P0002') return 'Not enough available points to accept this helper. Check your balance and reserved points in Profile.';
  if (code === '22023') return 'This request or offer has changed. Refresh to see its latest status.';
  if (code === '42501') return 'This action is unavailable to your account. Refresh or sign in again.';
  return 'Unable to confirm the action or load offers. Check your connection and refresh before retrying; your offer may already have been saved.';
}
