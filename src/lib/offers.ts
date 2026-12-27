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
  let response = await supabase.rpc('get_request_offer_page_v5', args)
    .setHeader('Authorization', `Bearer ${session.access_token}`);
  // Older servers cannot attest a helper's status. Never downgrade an access error.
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

export async function submitOffer(userId: string, requestId: string, message: string, expectedRound: number, expectedPoints: number) {
  if (message.trim().length > 1000) throw new Error('Keep your message within 1,000 characters.');
  const session = await assertOfferSession(userId);
  const { data, error } = await supabase.rpc('create_my_request_offer_for_terms', {
    p_request_id: requestId, p_expected_round: expectedRound, p_expected_points: expectedPoints, p_message: message.trim() || null,
  }).setHeader('Authorization', `Bearer ${session.access_token}`);
  if (error) throw error;
  await assertOfferSession(userId);
  return data as string;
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
  if (message.trim().length > 1000) throw new Error('Keep your message within 1,000 characters.');
  const session = await assertOfferSession(userId);
  const rpc = sameRoundWithdrawal ? 'reoffer_my_withdrawn_offer_for_terms' : 'renew_my_request_offer_for_terms';
  const { error } = await supabase.rpc(rpc, {
    p_offer_id: offerId, p_expected_round: expectedRound, p_expected_points: expectedPoints, p_message: message.trim() || null,
  }).setHeader('Authorization', `Bearer ${session.access_token}`);
  if (error) throw error;
  await assertOfferSession(userId);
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
