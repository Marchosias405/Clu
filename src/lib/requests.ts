import { serverNow } from './serverClock';
import { supabase } from './supabase';
import { getCampuses } from './profiles';
import { readWallet } from './points';
import { assertOfferSession } from './offers';
import type { CampusRequest, RequestCategory } from '../types';

const categories = { DELIVERY: 'delivery', PICKUP: 'pickup', 'EVENT HELP': 'event_help', 'STUDY HELP': 'study_help' } as const;
type Related<T> = T | T[] | null;
const one = <T,>(value: Related<T>): T | null => Array.isArray(value) ? value[0] ?? null : value;
type Row = {
  id: string; owner_id: string; offer_round: number; owner_archived_at: string | null; category: string; title: string; description: string;
  campus_id: string; room_location: string; deadline_at: string; points: number;
  item_size: string; status: CampusRequest['status']; created_at: string; is_urgent: boolean;
  campuses: { display_name: string; slug: string } | null;
  delivery_request_details: Related<{ pickup_location: string; dropoff_location: string }>;
  pickup_request_details: Related<{ pickup_location: string; destination: string }>;
  event_help_request_details: Related<{ event_name: string; help_needed: string }>;
  study_help_request_details: Related<{ course_or_subject: string; topic: string }>;
};
const selection = '*,campuses(display_name,slug),delivery_request_details(*),pickup_request_details(*),event_help_request_details(*),study_help_request_details(*)';
function mapRow(row: Row): CampusRequest {
  const delivery = one(row.delivery_request_details);
  const pickup = one(row.pickup_request_details);
  const event = one(row.event_help_request_details);
  const study = one(row.study_help_request_details);
  return {
    id: row.id, ownerId: row.owner_id, offerRound: row.offer_round, ownerArchivedAt: row.owner_archived_at, campusId: row.campus_id,
    category: Object.keys(categories).find(key => categories[key as keyof typeof categories] === row.category) as CampusRequest['category'],
    title: row.title, description: row.description, campus: row.campuses ? row.campuses.slug[0].toUpperCase() + row.campuses.slug.slice(1) : undefined,
    roomLocation: row.room_location, location: `${row.campuses?.display_name ?? 'Campus'}, ${row.room_location}`,
    deadlineAt: row.deadline_at, timeLabel: new Date(row.deadline_at).toLocaleString(undefined, { timeZone: 'America/Vancouver' }),
    points: row.points, itemSize: (row.item_size[0].toUpperCase() + row.item_size.slice(1)) as CampusRequest['itemSize'],
    status: row.status === 'open' && Date.parse(row.deadline_at) <= serverNow() ? 'expired' : row.status,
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
export async function loadRequest(id: string): Promise<CampusRequest | null> {
  const { data, error } = await supabase.from('requests').select(selection).eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? mapRow(data as unknown as Row) : null;
}
export async function loadRequests(category: RequestCategory, ownerId: string | null, offset: number, archived = false) {
  if (ownerId) {
    let query = supabase.from('requests').select(selection).eq('owner_id', ownerId).order('created_at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + 19);
    query = archived ? query.not('owner_archived_at', 'is', null) : query.is('owner_archived_at', null);
    if (category !== 'ALL') query = query.eq('category', categories[category]);
    const { data, error } = await query;
    if (error) throw error;
    const items = (data as unknown as Row[]).map(mapRow);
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
    return item?.status === 'open' && (category === 'ALL' || item.category === category) ? [item] : [];
  });
  return { items, hasMore: ids.length === 20, nextOffset: offset + ids.length };
}
export async function saveRequest(request: Omit<CampusRequest, 'id'>, id?: string): Promise<string> {
  const { data: initial } = await supabase.auth.getSession();
  const userId = initial.session?.user.id;
  if (!userId) throw new Error('Please sign in again.');
  // Check again on every save; an earlier form load may predate a reservation.
  // The database repeats this check under a wallet lock before writing.
  const wallet = await readWallet(userId);
  if (request.points > wallet.available) {
    throw Object.assign(new Error(`You have ${wallet.available} available points. Offer no more than this amount.`), { code: 'P0002' });
  }
  const campuses = await getCampuses();
  const campusId = campuses.find(campus => campus.slug === request.campus?.toLowerCase())?.id;
  if (!campusId) throw new Error('Campus unavailable. Please try again.');
  const details = request.category === 'DELIVERY' ? { pickup_location: request.pickupLocation, dropoff_location: request.dropoffLocation }
    : request.category === 'PICKUP' ? { pickup_location: request.pickupLocation, destination: request.dropoffLocation }
    : request.category === 'EVENT HELP' ? { event_name: request.eventName, help_needed: request.eventTask }
    : { course_or_subject: request.courseOrSubject, topic: request.studyTopic };
  const { data: current } = await supabase.auth.getSession();
  if (current.session?.user.id !== userId) throw new Error('Your account changed. Please reopen the form.');
  const { data, error } = await supabase.rpc('save_my_request', { p_request_id: id ?? null, p_payload: {
    category: categories[request.category], title: request.title, description: request.description,
    campus_id: campusId, room_location: request.roomLocation, deadline_at: request.deadlineAt,
    points: request.points, item_size: request.itemSize?.toLowerCase(), is_urgent: request.isUrgent ?? false, details,
  } }).setHeader('Authorization', `Bearer ${current.session.access_token}`);
  if (error) throw error;
  const { data: after } = await supabase.auth.getSession();
  if (after.session?.user.id !== userId) throw new Error('Your account changed. Please reopen the form.');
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
