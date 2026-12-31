import { sessionDataStore } from '../demo/storage';
import type { CampusRequest } from '../types';
import { campusEndOfDay, campusPickerDay } from './campusTime';
import { env } from './env';

export type RequestType = 'Delivery' | 'Pickup' | 'Event Help' | 'Study Help' | 'Other';
export type CampusName = 'Burnaby' | 'Surrey' | 'Vancouver' | '';

export const emptyRequestForm = {
  selectedRequestType: 'Delivery' as RequestType,
  campus: 'Burnaby' as CampusName,
  requestTitle: '', roomLocation: '', pickupLocation: '', dropoffLocation: '',
  eventName: '', eventTask: '', courseOrSubject: '', studyTopic: '',
  description: '', pointsOffered: '', deadlineAt: '', peopleNeeded: '1',
};
export type RequestFormValues = typeof emptyRequestForm;

// The old native picker saved an instant without the student's time zone.
// An intervening app version could carry it into a newer draft unchanged.
// Only an unedited server deadline or a Vancouver end-of-day value is certain.
export function draftNeedsDeadlineConfirmation(draft: RequestFormValues, initial: RequestFormValues) {
  const instant = Date.parse(draft.deadlineAt);
  return !!draft.deadlineAt && instant !== Date.parse(initial.deadlineAt) &&
    instant !== campusEndOfDay(campusPickerDay(instant)).getTime();
}

// After the first two-step save, an explicit legacy size (even Small) and
// campus are indistinguishable from defaults. The pickup replaces the room.
// Move the old details into the editable description before that happens.
function deliveryContext(row?: CampusRequest | null) {
  if (row?.category !== 'DELIVERY' || row.peopleNeeded != null) return '';
  return locationPrefix(row);
}

function locationPrefix(row: Pick<CampusRequest, 'campus' | 'roomLocation' | 'pickupLocation' | 'dropoffLocation' | 'itemSize'>) {
  const room = row.roomLocation?.trim();
  const stop = [row.pickupLocation, row.dropoffLocation].some(value => value?.trim().toLowerCase() === room?.toLowerCase());
  const details = [row.campus, !stop && room, row.itemSize && `${row.itemSize} item`].filter(Boolean).join(', ');
  return details ? details + '\n\n' : '';
}

export function formFromRequest(row: CampusRequest): RequestFormValues {
  const labels = { DELIVERY: 'Delivery', PICKUP: 'Pickup', 'EVENT HELP': 'Event Help', 'STUDY HELP': 'Study Help', OTHER: 'Other' } as const;
  return {
    ...emptyRequestForm, selectedRequestType: labels[row.category], campus: (row.campus ?? '') as CampusName,
    requestTitle: row.title, description: deliveryContext(row) + row.description, pointsOffered: String(row.points),
    peopleNeeded: String(row.peopleNeeded ?? 1),
    roomLocation: row.roomLocation ?? '', pickupLocation: row.pickupLocation ?? '',
    dropoffLocation: row.dropoffLocation ?? '', eventName: row.eventName ?? '',
    eventTask: row.eventTask ?? '', courseOrSubject: row.courseOrSubject ?? '',
    studyTopic: row.studyTopic ?? '', deadlineAt: row.deadlineAt ?? '',
  };
}

export function requestDraftKey(userId: string, editId?: string) {
  return `campusclutch:request-draft:v1:${env.supabaseUrl}:${userId}:${editId ?? 'new'}`;
}

// A read after recreation or a discard after typing must see all preceding writes.
const pending = new Map<string, Promise<unknown>>();
function inOrder<T>(key: string, operation: (storage: ReturnType<typeof sessionDataStore>) => Promise<T>): Promise<T> {
  const storage = sessionDataStore();
  const next = (pending.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => operation(storage));
  pending.set(key, next);
  const finish = () => { if (pending.get(key) === next) pending.delete(key); };
  void next.then(finish, finish);
  return next;
}

export function clearRequestDraft(key: string, submitted?: { baseline: string; values: RequestFormValues }) {
  return inOrder(key, async storage => {
    // A server response can arrive after the student has left and started another draft.
    if (submitted && await storage.getItem(key) !== JSON.stringify(submitted)) return;
    await storage.removeItem(key);
  });
}

export function saveRequestDraft(key: string, baseline: string, values: RequestFormValues) {
  return inOrder(key, storage => storage.setItem(key, JSON.stringify({ baseline, values })));
}

// Two-step posts send a description only. Earlier upgrades may have added
// peopleNeeded without migrating these fields. Ignore other categories' stale inputs.
function restoreTaskDetails(draft: RequestFormValues, initial: RequestFormValues) {
  const fields = draft.selectedRequestType === 'Event Help' ? ['eventName', 'eventTask'] as const
    : draft.selectedRequestType === 'Study Help' ? ['courseOrSubject', 'studyTopic'] as const : null;
  // Already posted details remain on the request. Only recover unsaved text.
  const changed = fields?.filter(field => {
    const value = draft[field].trim();
    return value && value !== initial[field].trim();
  });
  if (!changed?.length) return false;

  // Let the student edit an overlong description instead of silently cutting it.
  draft.description = [...changed.map(field => draft[field]), draft.description]
    .filter(value => value.trim()).join('\n\n');
  for (const field of changed) draft[field] = '';
  return true;
}

// The two-step form hides campus and, on delivery routes, the extra room.
// Older clients may already have upgraded the draft without moving these edits.
function restoreLocation(draft: RequestFormValues, initial: RequestFormValues, request: CampusRequest | null | undefined,
  oldDelivery: boolean, context: string) {
  const route = draft.selectedRequestType === 'Delivery' || draft.selectedRequestType === 'Pickup';
  const campus = draft.campus || initial.campus;
  const room = draft.roomLocation.trim() || initial.roomLocation.trim();
  const changedCampus = campus !== initial.campus;
  const changedRoom = route && room !== initial.roomLocation.trim();
  if (!oldDelivery && !changedCampus && !changedRoom) return false;

  // Replace only the exact prefix generated by a prior upgrade, never the student's text.
  const replace = !oldDelivery && !!context && draft.description.startsWith(context);
  const includeSaved = oldDelivery || replace;
  const prefix = locationPrefix({
    campus: includeSaved || changedCampus ? campus : undefined,
    roomLocation: includeSaved || changedRoom ? room : undefined,
    pickupLocation: draft.pickupLocation, dropoffLocation: draft.dropoffLocation,
    itemSize: includeSaved ? request?.itemSize : undefined,
  });
  draft.description = prefix + (replace ? draft.description.slice(context.length) : draft.description);
  // Reset hidden fields so reopening cannot reinsert text the student has edited out.
  draft.campus = initial.campus;
  if (route) draft.roomLocation = initial.roomLocation;
  return true;
}

export function readRequestDraft(key: string, baseline: string, request?: CampusRequest | null): Promise<RequestFormValues | null> {
  return inOrder(key, async storage => {
    const raw = await storage.getItem(key);
    if (!raw) return null;
    let stored;
    try { stored = JSON.parse(raw); } catch { /* Discard unreadable local data below. */ }
    const v = stored?.values;
    // Pre-team Android drafts share the v1 key but have no peopleNeeded field.
    const original = JSON.parse(baseline || 'null');
    // Compare old drafts to the exact baseline before delivery details were added.
    const context = deliveryContext(request);
    const prior = context ? { ...original, description: request?.description } : original;
    const previous = JSON.stringify({ ...prior, peopleNeeded: undefined });
    const legacy = original?.peopleNeeded === '1' && stored?.baseline === previous &&
      v && typeof v === 'object' && v.peopleNeeded === undefined;
    if (legacy) {
      v.peopleNeeded = '1';
      if (key.endsWith(':new') && v.selectedRequestType === 'Pickup') v.selectedRequestType = 'Delivery';
    }
    const oldDelivery = !!context && (legacy || stored?.baseline === JSON.stringify(prior));
    if ((stored?.baseline === baseline || legacy || oldDelivery) && v &&
        Object.keys(emptyRequestForm).every(field => typeof v[field] === 'string') &&
        ['Delivery', 'Pickup', 'Event Help', 'Study Help', 'Other'].includes(v.selectedRequestType) &&
        (key.endsWith(':new') ? v.selectedRequestType !== 'Pickup' : v.selectedRequestType === original?.selectedRequestType) &&
        ['', 'Burnaby', 'Surrey', 'Vancouver'].includes(v.campus) &&
        (!v.deadlineAt || Number.isFinite(Date.parse(v.deadlineAt)))) {
      const initial = original ?? emptyRequestForm;
      const restoredDetails = restoreTaskDetails(v, initial);
      // A current new delivery can carry the room from a different request type.
      // Only the old form let students change the campus or set a delivery room.
      const restoreHidden = legacy || request || v.campus !== initial.campus;
      const restoredLocation = restoreHidden && restoreLocation(v, initial, request, oldDelivery, context);
      if (legacy || restoredDetails || restoredLocation) {
        // Persist once in the same queue. A failed rewrite must not hide a readable draft.
        await storage.setItem(key, JSON.stringify({ baseline, values: v })).catch(() => undefined);
      }
      return v;
    }
    await storage.removeItem(key);
    return null;
  });
}
