import { serverNow } from './serverClock';
import { supabase } from './supabase';
import { getCampuses } from './profiles';
import { readWallet } from './points';
import { assertOfferSession } from './offers';
import type { CampusRequest, RequestCategory } from '../types';

const categories = { DELIVERY: 'delivery', PICKUP: 'pickup', 'EVENT HELP': 'event_help', 'STUDY HELP': 'study_help', OTHER: 'other' } as const;
const categoryBySlug = new Map<string, string>(Object.entries(categories).map(([label, slug]) => [slug, label]));
const campusTime = new Intl.DateTimeFormat(undefined, {
  timeZone: 'America/Vancouver', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: 'numeric', second: 'numeric',
});
type Related<T> = T | T[] | null;
const one = <T,>(value: Related<T>): T | null => Array.isArray(value) ? value[0] ?? null : value;
type Row = {
  team_revision?: number | null; selected_helper_count?: number | null;
  id: string; owner_id: string; offer_round: number; owner_archived_at: string | null; category: string; title: string; description: string;
  campus_id: string | null; room_location: string; deadline_at: string; points: number;
  item_size: string | null; people_needed?: number | null;
  status: CampusRequest['status']; created_at: string; is_urgent: boolean;
  campuses: { display_name: string; slug: string } | null;
  delivery_request_details: Related<{ pickup_location: string; dropoff_location: string }>;
  pickup_request_details: Related<{ pickup_location: string; destination: string }>;
  event_help_request_details: Related<{ event_name: string; help_needed: string }>;
  study_help_request_details: Related<{ course_or_subject: string; topic: string }>;
};
const selection = '*,campuses(display_name,slug),delivery_request_details(*),pickup_request_details(*),event_help_request_details(*),study_help_request_details(*)';
function mapRow(row: Row): CampusRequest {
  const deadline = Date.parse(row.deadline_at);
  const delivery = one(row.delivery_request_details);
  const pickup = one(row.pickup_request_details);
  const event = one(row.event_help_request_details);
  const study = one(row.study_help_request_details);
  return {
    teamRevision: row.team_revision,
    selectedHelperCount: row.selected_helper_count ?? (row.status === 'accepted' ? 1 : 0),
    id: row.id, ownerId: row.owner_id, offerRound: row.offer_round, ownerArchivedAt: row.owner_archived_at, campusId: row.campus_id ?? undefined,
    category: categoryBySlug.get(row.category) as CampusRequest['category'],
    title: row.title, description: row.description, campus: row.campuses ? row.campuses.slug[0].toUpperCase() + row.campuses.slug.slice(1) : undefined,
    roomLocation: row.room_location, location: [row.campuses?.display_name, row.room_location].filter(Boolean).join(', '),
    deadlineAt: row.deadline_at, timeLabel: Number.isFinite(deadline) ? campusTime.format(deadline) : 'Invalid Date',
    points: row.points, peopleNeeded: row.people_needed ?? undefined,
    itemSize: row.item_size ? (row.item_size[0].toUpperCase() + row.item_size.slice(1)) as CampusRequest['itemSize'] : undefined,
    status: row.status === 'open' && deadline <= serverNow() ? 'expired' : row.status,
    createdAt: row.created_at, isUrgent: row.is_urgent, secondaryCategory: row.is_urgent ? 'URGENT' : undefined,
    pickupLocation: delivery?.pickup_location ?? pickup?.pickup_location,
    dropoffLocation: delivery?.dropoff_location ?? pickup?.destination,
    eventName: event?.event_name, eventTask: event?.help_needed,
    courseOrSubject: study?.course_or_subject, studyTopic: study?.topic,
  };
}
export function requestError(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'P0004') {
    return 'You can have at most 3 active requests. Complete or cancel an active request before posting another.';
  }
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return 'Unable to reach requests. Check your connection and try again.';
}
export function isTakingOffers(request: CampusRequest): boolean {
  return (request.status === 'open' || (request.status === 'accepted' && request.teamRevision != null))
    && Date.parse(request.deadlineAt ?? '') > serverNow();
}

export function appendRequestPage<T extends { id: string }>(previous: T[], page: T[]) {
  const seen = new Set(previous.map(item => item.id));
  return [...previous, ...page.filter(item => !seen.has(item.id))];
}

export async function loadRequest(id: string): Promise<CampusRequest | null> {
  const { data, error } = await supabase.from('requests').select(selection).eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? mapRow(data as unknown as Row) : null;
}
export async function loadRequests(category: RequestCategory, ownerId: string | null, offset: number, archived = false) {
  if (ownerId) {
    let query = supabase.from('requests').select(selection).eq('owner_id', ownerId).order('created_at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + 19);
    query = archived ? query.not('owner_archived_at', 'is', null) : query.is('owner_archived_at', null);
    // Match get_request_feed before paging. Legacy pickups retain their
    // original category and detail table for reads, edits and history.
    if (category === 'DELIVERY') query = query.in('category', [categories.DELIVERY, categories.PICKUP]);
    else if (category !== 'ALL') query = query.eq('category', categories[category]);
    const { data, error } = await query;
    if (error) throw error;
    const items = (data as unknown as Row[]).map(mapRow);
    const open = items.filter(r => r.teamRevision !== undefined && isTakingOffers(r));
    if (open.length) {
      // A count is optional. A failed secondary read must never look like zero offers.
      const { data: totals, error: countError } = await supabase.rpc('my_pending_offer_counts', { p_ids: open.map(r => r.id) });
      if (!countError && Array.isArray(totals)) {
        for (const item of open) {
          const total = totals.find(row => row?.request_id === item.id);
          if (Number.isSafeInteger(total?.pending_count) && total.pending_count >= 0) item.pendingOfferCount = total.pending_count;
        }
      }
    }
    return { items, hasMore: items.length === 20, nextOffset: offset + items.length };
  }
  const { data: feed, error: feedError } = await supabase.rpc('get_request_feed', { p_category: category === 'ALL' ? null : categories[category], p_limit: 20, p_offset: offset });
  if (feedError) throw feedError;
  const ids = (feed as { id: string }[]).map(row => row.id);
  if (!ids.length) return { items: [], hasMore: false, nextOffset: offset };
  const { data, error } = await supabase.from('requests').select(selection).in('id', ids);
  if (error) throw error;
  const rows = new Map((data as unknown as Row[]).map(row => [row.id, mapRow(row)]));
  const items = ids.flatMap(id => {
    const item = rows.get(id);
    // The request may have changed since the feed selected its ID.
    if (!item || !isTakingOffers(item)) return [];
    const matches = category === 'ALL' || item.category === category ||
      (category === 'DELIVERY' && item.category === 'PICKUP');
    return matches ? [item] : [];
  });
  return { items, hasMore: ids.length === 20, nextOffset: offset + ids.length };
}
export async function saveRequest(request: Omit<CampusRequest, 'id'>, id?: string): Promise<string> {
  const { data: initial } = await supabase.auth.getSession();
  const userId = initial.session?.user.id;
  if (!userId) throw new Error('Please sign in again.');
  const changedAccount = 'Your account changed. Please reopen the form.';
  if (request.ownerId && request.ownerId !== userId) throw new Error(changedAccount);
  const people = request.peopleNeeded ?? 1;
  const total = request.points * people;
  if (![people, request.points, total].every(n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647)) {
    throw new Error('Check the number of people and points per person.');
  }
  // Check again on every save; an earlier form load may predate a reservation.
  // The database repeats this check under a wallet lock before writing.
  const wallet = await readWallet(userId);
  if (total > wallet.available) {
    throw Object.assign(new Error(`You have ${wallet.available} available points. This request needs ${total}.`), { code: 'P0002' });
  }
  // The two-step form uses the poster's campus, or the saved campus on edits.
  const legacy = request.peopleNeeded === undefined;
  let campusId: string | undefined;
  if (legacy) {
    const campuses = await getCampuses();
    campusId = campuses.find(campus => campus.slug === request.campus?.toLowerCase())?.id;
    if (!campusId) throw new Error('Campus unavailable. Please try again.');
  }
  const details = request.category === 'DELIVERY' ? { pickup_location: request.pickupLocation, dropoff_location: request.dropoffLocation }
    : request.category === 'PICKUP' ? { pickup_location: request.pickupLocation, destination: request.dropoffLocation }
    : !legacy || request.category === 'OTHER' ? {}
    : request.category === 'EVENT HELP' ? { event_name: request.eventName, help_needed: request.eventTask }
    : { course_or_subject: request.courseOrSubject, topic: request.studyTopic };
  const { data: current } = await supabase.auth.getSession();
  if (current.session?.user.id !== userId) throw new Error(changedAccount);
  const { data, error } = await supabase.rpc('save_my_request', { p_request_id: id ?? null, p_payload: {
    category: categories[request.category], title: request.title, description: request.description,
    campus_id: campusId, room_location: request.roomLocation, deadline_at: request.deadlineAt,
    points: request.points, people_needed: request.peopleNeeded, item_size: request.itemSize?.toLowerCase(), is_urgent: request.isUrgent ?? false, details,
  } }).setHeader('Authorization', `Bearer ${current.session.access_token}`);
  if (error) throw error;
  const { data: after } = await supabase.auth.getSession();
  if (after.session?.user.id !== userId) throw new Error(changedAccount);
  return data as string;
}
export async function cancelRequest(userId: string, id: string, expectedRound: number, expectedStatus: 'open' | 'accepted') {
  const session = await assertOfferSession(userId);
  const { error } = await supabase.rpc('cancel_my_request_for_round', {
    p_request_id: id, p_expected_round: expectedRound, p_expected_status: expectedStatus,
  }).setHeader('Authorization', `Bearer ${session.access_token}`);
  if (error) throw error;
  await assertOfferSession(userId);
}
export async function setRequestArchived(userId: string, id: string, archived: boolean) {
  const session = await assertOfferSession(userId);
  const { error } = await supabase.rpc('set_my_request_archived', {
    p_request_id: id, p_archived: archived,
  }).setHeader('Authorization', `Bearer ${session.access_token}`);
  if (error) throw error;
  await assertOfferSession(userId);
}
