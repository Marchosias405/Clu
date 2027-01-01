import { serverNow } from '../lib/serverClock';
import { useConfirmation } from '@/context/ConfirmationProvider';
import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useAuth } from '../context/AuthContext';
import { useRequests } from '../context/RequestsContext';
import { changeRequestTeam, type TeamAction, decideOffer, loadOfferPage, offerError, renewOffer, submitOffer, type OfferAction, type RequestOffer } from '../lib/offers';
import type { CampusRequest } from '../types';
import RequestLayout from "@/components/RequestLayout";
import RequestOfferPanel from './RequestOfferPanel';

type Props = { request?: CampusRequest; requestId?: string; manualRefresh?: number; ratingsRevision?: number; onChanged?: (reloadOffers?: boolean) => Promise<void> };
type OfferTerms = { round: number; points: number };
type OfferDraft = { text: string };
type DraftSubmission = {
  matches: (row: RequestOffer) => boolean;
  clear: () => void;
  observedId?: string;
  returnedId?: string;
};
type PendingDraft = React.RefObject<DraftSubmission | null>;

// A duplicate write can return an existing ID without saving the note. A
// replacement list can also see the saved row before the write returns.
function reconcileDraft(pending: PendingDraft, rows?: RequestOffer[]) {
  const submission = pending.current;
  if (!submission) return;
  const match = rows?.find(submission.matches);
  if (match) submission.observedId = match.id;
  if (submission.returnedId && submission.returnedId === submission.observedId) {
    pending.current = null;
    submission.clear();
  }
}

const offerDisclosure = 'The poster will see your name, major, year, reliability rating and whether you’ve verified your SFU email, even if your profile is hidden.';
const labels = { pending: 'Pending', accepted: 'Accepted', rejected: 'Not selected', withdrawn: 'Withdrawn' };

// Re-offering can rotate the action ID. An edit belongs to the helper and
// the current request terms, even across a delayed refresh.
function renewalDraftKey(offer: RequestOffer) {
  return `${offer.request_id}:${offer.offering_user_id}:${offer.request_offer_round}:${offer.request_points}`;
}

// Re-offering rotates the action ID. Map updates keep the original position
// while replacing every field with the most recent page's version.
function mergeOfferPage(previous: RequestOffer[], page: RequestOffer[]) {
  const offers = new Map<string, RequestOffer>();
  for (const row of [...previous, ...page]) {
    offers.set(`${row.request_id}:${row.offering_user_id}`, row);
  }
  return Array.from(offers.values());
}

// Details keys this draft by account, request, round and price. Only the list
// and its pending confirmations need to restart when a team changes.
export default function RequestOffers(props: Props) {
  // Each edit gets a distinct object, even if the helper retypes the same text.
  const [offerDraft, setOfferDraft] = useState<OfferDraft | null>(null);
  const pendingDraft = useRef<DraftSubmission | null>(null);
  useFocusEffect(useCallback(() => { pendingDraft.current = null; setOfferDraft(null); }, []));
  return <OfferList {...props} key={`${props.request?.status}:${props.request?.teamRevision}`}
    pendingDraft={pendingDraft} offerDraft={offerDraft?.text ?? ''}
    setOfferDraft={text => { pendingDraft.current = null; setOfferDraft({ text }); }}
    clearSubmittedDraft={() => setOfferDraft(current => current === offerDraft ? null : current)} />;
}

function OfferList({ request, requestId, manualRefresh = 0, ratingsRevision = 0, onChanged, pendingDraft, offerDraft, setOfferDraft, clearSubmittedDraft }: Props & {
  pendingDraft: PendingDraft; offerDraft: string; setOfferDraft: (text: string) => void; clearSubmittedDraft: () => void;
}) {
  const confirmAction = useConfirmation();
  const { user } = useAuth();
  const router = useRouter();
  const { invalidate } = useRequests();
  const userId = user?.id;
  const scope = `${userId}:${requestId ?? 'history'}`;
  const [loadedScope, setLoadedScope] = useState('');
  const [items, setItems] = useState<RequestOffer[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [renewMessages, setRenewMessages] = useState<Record<string, OfferDraft>>({});
  const [savingOperation, setSavingOperation] = useState<{ scope: string; epoch: number } | null>(null);
  const generation = useRef(0);
  const busy = useRef(false);
  const mutation = useRef<{ scope: string; epoch: number } | null>(null);
  const active = useRef(false);
  const focusEpoch = useRef(0);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const offset = useRef(0);
  const changed = useRef(onChanged);
  changed.current = onChanged;

  const fetchPage = useCallback(async (append = false): Promise<boolean> => {
    if (!userId || !active.current || currentScope.current !== scope || busy.current || mutation.current?.scope === scope) return false;
    const ticket = ++generation.current;
    busy.current = true; setLoading(true);
    try {
      const result = await loadOfferPage(userId, requestId ?? null, append ? offset.current : 0);
      if (ticket !== generation.current || currentScope.current !== scope || !active.current) return false;
      reconcileDraft(pendingDraft, result.items);
      setLoadedScope(scope);
      setItems(previous => append ? mergeOfferPage(previous, result.items) : result.items);
      offset.current = result.nextOffset; setHasMore(result.hasMore); setError('');
      return true;
    } catch (failure) {
      if (ticket === generation.current && currentScope.current === scope && active.current) setError(offerError(failure));
      return false;
    } finally {
      if (ticket === generation.current) { busy.current = false; setLoading(false); }
    }
  }, [userId, requestId, scope, pendingDraft]);

  useFocusEffect(useCallback(() => {
    active.current = true;
    ++focusEpoch.current;
    // My offers can stay mounted behind a request while a save finishes.
    setSavingOperation(mutation.current);
    setRenewMessages({}); setNotice(''); setItems([]); setLoadedScope(''); setHasMore(false);
    void fetchPage();
    const timer = setInterval(() => { void fetchPage(); }, 60000);
    return () => { active.current = false; ++focusEpoch.current; ++generation.current; busy.current = false; clearInterval(timer); };
  }, [fetchPage]));

  // Reload the list and contact cards without discarding the helper's draft.
  const lastRefresh = useRef(manualRefresh);
  useFocusEffect(useCallback(() => {
    if (lastRefresh.current === manualRefresh) return;
    lastRefresh.current = manualRefresh;
    if (mutation.current?.scope === scope) return;
    // A new generation supersedes any read still in flight.
    busy.current = false;
    setItems([]); setLoadedScope(''); setHasMore(false);
    void fetchPage();
  }, [fetchPage, manualRefresh, scope]));

  const visible = loadedScope === scope ? items : [];
  const saving = savingOperation?.scope === scope;
  const owner = !!request && request.ownerId === userId;
  const ready = loadedScope === scope && !loading && !saving && !error;

  const perform = async (action: OfferAction | TeamAction | 'renew' | 'create', terms: OfferTerms, epoch: number, offer?: RequestOffer, offerMessage = '', replaceId?: string) => {
    if (!userId || mutation.current?.scope === scope || !active.current || currentScope.current !== scope || focusEpoch.current !== epoch) return;
    // A poll can start while the confirmation is open. Retire its ticket before saving.
    if (busy.current) {
      ++generation.current;
      busy.current = false;
      setLoading(false);
    }
    const operation = { scope, epoch };
    mutation.current = operation; setSavingOperation(operation); setNotice(''); setError('');
    const target = requestId ?? offer?.request_id;
    const submission: DraftSubmission | null = target && (action === 'create' || action === 'renew') ? {
      matches: row => row.request_id === target && row.offering_user_id === userId &&
        row.offer_round === terms.round && row.request_offer_round === terms.round && row.request_points === terms.points &&
        (row.status === 'pending' || row.status === 'accepted') && row.message === (offerMessage.trim() || null),
      clear: () => {
        if (request) clearSubmittedDraft();
        else if (offer) {
          const key = renewalDraftKey(offer);
          const submitted = renewMessages[key];
          setRenewMessages(previous => {
            if (!submitted || previous[key] !== submitted) return previous;
            const remaining = { ...previous };
            delete remaining[key];
            return remaining;
          });
          setNotice('Your new offer was saved. Its current status is shown below.');
        }
      },
    } : null;
    if (submission) pendingDraft.current = submission;
    let committed = false;
    try {
      let returnedId: string | undefined;
      if (action === 'renew' && offer) {
        const sameRoundWithdrawal = offer.status === 'withdrawn' && offer.offer_round === terms.round;
        returnedId = await renewOffer(userId, offer.id, terms.round, offerMessage, terms.points, sameRoundWithdrawal);
      } else if ((action === 'withdrawn' || action === 'rejected' || action === 'accepted') && offer) await decideOffer(userId, offer.id, action, terms.round, terms.points);
      else if (action === 'create' && requestId) returnedId = await submitOffer(userId, requestId, offerMessage, terms.round, terms.points);
      else if (request && (action === 'add' || action === 'replace' || action === 'remove' || action === 'complete' || action === 'leave')) {
        await changeRequestTeam(userId, request, action, offer?.id, replaceId);
      } else return;
      committed = true;
      invalidate();
      if (!request && active.current && currentScope.current === scope && focusEpoch.current === epoch) {
        setNotice(submission ? 'Check your offer in the list for its latest status.' : 'Your decision was saved.');
      }
      if (submission && pendingDraft.current === submission) {
        submission.returnedId = returnedId;
        reconcileDraft(pendingDraft);
      }
    } catch (failure) {
      if (pendingDraft.current === submission) pendingDraft.current = null;
      if (active.current && currentScope.current === scope && focusEpoch.current === epoch) setError(offerError(failure, action));
    } finally {
      if (mutation.current === operation) {
        mutation.current = null;
        if (active.current) setSavingOperation(null);
      }
      if (currentScope.current === scope) {
        if (!active.current) {
          // A lost response can follow a commit. Let the focused parent recheck
          // Details and any replacement Offers list without repeating the write.
          await changed.current?.(true);
        } else if (committed) {
          await Promise.all([changed.current?.(), fetchPage()]);
        } else if (focusEpoch.current !== epoch) {
          // Refocusing during a failed mutation skipped the initial read.
          const refreshEpoch = focusEpoch.current;
          const refreshed = await fetchPage();
          if (refreshed && active.current && currentScope.current === scope && focusEpoch.current === refreshEpoch) await changed.current?.();
        }
      }
    }
  };

  const confirm = (action: OfferAction, offer: RequestOffer) => {
    const epoch = focusEpoch.current;
    const terms = { round: offer.offer_round, points: offer.request_points };
    const text = action === 'accepted'
      ? `Accept this helper and reserve ${terms.points} points from your available balance? Points transfer only after you confirm completion. Other pending offers will be declined. Reopening releases the reservation and requires fresh offers.`
      : action === 'rejected' ? 'Decline this offer? This helper can offer again after you change the reward or reopen the request.'
      : 'Withdraw your offer? You can offer again while this request is open.';
    confirmAction(action === 'accepted' ? 'Accept helper?' : action === 'rejected' ? 'Decline offer?' : 'Withdraw offer?', text, 'Keep as is',
      { text: action === 'accepted' ? 'Accept' : action === 'rejected' ? 'Decline' : 'Withdraw', style: action === 'accepted' ? 'default' : 'destructive', onPress: () => { void perform(action, terms, epoch, offer); } },
    );
  };

  const confirmOffer = (offer: RequestOffer) => {
    const epoch = focusEpoch.current;
    const terms = { round: offer.request_offer_round, points: offer.request_points };
    const offerMessage = renewMessages[renewalDraftKey(offer)]?.text ?? '';
    confirmAction('Confirm offer again?', `Offer to help for ${terms.points} points? Points transfer after the poster confirms completion.`, 'Cancel',
      { text: 'Confirm offer', onPress: () => { void perform('renew', terms, epoch, offer, offerMessage); } },
    );
  };

  const more = hasMore && <Pressable accessibilityRole="button" disabled={loading || saving} style={styles.secondary} onPress={() => { void fetchPage(true); }}><Text style={styles.secondaryText}>Load more offers</Text></Pressable>;
  const retry = () => { void fetchPage().then(ok => { if (ok) void changed.current?.(); }); };
  if (requestId && request && userId) {
    const epoch = focusEpoch.current;
    const terms = { round: request.offerRound ?? 1, points: request.points };
    return <View>
      {!!error && <View style={styles.section}>
        <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
        <Pressable accessibilityRole="button" disabled={loading || saving} style={styles.secondary} onPress={retry}><Text style={styles.secondaryText}>Refresh offers</Text></Pressable>
      </View>}
      {(loading && !visible.length || saving) && <ActivityIndicator accessibilityLabel={saving ? 'Saving' : 'Loading offers'} color="#9B1C31" />}
      <RequestOfferPanel key={manualRefresh} request={request} userId={userId} owner={owner} rows={visible} ready={ready} hasMore={hasMore}
        revision={ratingsRevision} decide={confirm}
        disclosure={offerDisclosure} draft={offerDraft} setDraft={setOfferDraft}
        team={(action, offer, outgoing) => { void perform(action, terms, epoch, offer, '', outgoing?.id); }}
        submit={(draft, previous) => { void perform(previous ? 'renew' : 'create', terms, epoch, previous, draft); }} />
      {more}
    </View>;
  }

  return <View nativeID={requestId ? undefined : "clu-my-offers"} style={styles.section}>
    <Text accessibilityRole="header" aria-level={requestId ? 2 : 1} style={styles.heading}>{requestId ? 'Your offer' : 'My offers'}</Text>
    <Pressable nativeID={requestId ? undefined : "clu-offers-refresh"} accessibilityRole="button" style={styles.secondary} disabled={loading || saving} onPress={retry}>
      <Text style={styles.secondaryText}>{loading ? 'Refreshing offers…' : 'Refresh offers'}</Text>
    </Pressable>
    {loading && <ActivityIndicator color="#9B1C31" />}
    {!!notice && <Text accessibilityRole="alert" style={styles.text}>{notice}</Text>}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    {saving && <Text accessibilityRole="alert" style={styles.text}>Saving…</Text>}
    {!loading && !error && !visible.length && <Text style={styles.text}>{requestId ? 'You have not offered help for this request.' : 'Your offers will appear here, including accepted and closed requests.'}</Text>}
    <RequestLayout area="offer-cards">
      {visible.map(offer => {
        const open = (offer.request_status === 'open' || offer.accepting_more === true) && Date.parse(offer.request_deadline_at) > serverNow();
        const draftKey = renewalDraftKey(offer);
        const currentRound = offer.offer_round === offer.request_offer_round;
        const actionable = ready && open && currentRound && offer.status === 'pending';
        const canRenew = open && offer.offering_user_id === userId &&
          (offer.status === 'withdrawn' || (!currentRound && offer.status === 'rejected'));
        return <View key={offer.id} style={styles.card}>
          <Text style={styles.title}>{requestId ? 'Your offer' : offer.request_title}</Text>
          <Text style={styles.status}>{open && !currentRound ? 'Confirmation needed' : labels[offer.status]}</Text>
          <Text style={styles.label}>Current reward: {offer.request_points} points</Text>
          {!currentRound && <Text style={styles.text}>The reward changed or the request reopened. Helpers must offer again at the current points.</Text>}
          {!open && <Text style={styles.text}>Request {offer.request_status === 'open' ? 'expired' : offer.request_status}.</Text>}
          {!!offer.message && <Text style={styles.text}>{offer.message}</Text>}
          <Text style={styles.text}>First offered {new Date(offer.created_at).toLocaleString()}</Text>
          {offer.offering_user_id === userId && offer.status === 'pending' && open && currentRound && <Pressable accessibilityRole="button" disabled={!actionable} style={[styles.secondary, !actionable && styles.disabled]} onPress={() => confirm('withdrawn', offer)}><Text style={styles.secondaryText}>Withdraw offer</Text></Pressable>}
          {canRenew && <>
            <Text style={styles.text}>{offerDisclosure}</Text>
            <Text style={styles.label}>New message (optional)</Text>
            <TextInput accessibilityLabel={`New offer message for ${offer.request_title}`} style={styles.input} multiline maxLength={1000} value={renewMessages[draftKey]?.text ?? ''} editable={!saving}
              onChangeText={text => setRenewMessages(previous => ({ ...previous, [draftKey]: { text } }))} placeholder="Confirm you are available to help" textAlignVertical="top" />
            <Pressable accessibilityRole="button" disabled={!ready} style={[styles.primary, !ready && styles.disabled]} onPress={() => confirmOffer(offer)}><Text style={styles.primaryText}>Offer again</Text></Pressable>
          </>}
          {!requestId && (open || offer.status === 'accepted' || offer.has_assignment_history) && <Pressable accessibilityRole="button" style={styles.secondary} onPress={() => router.push({ pathname: '/requests/[id]', params: { id: offer.request_id } })}><Text style={styles.secondaryText}>View request</Text></Pressable>}
          {offer.has_assignment_history && <Text style={styles.text}>Open request details to see past jobs and rate the other person.</Text>}
          {offer.status === 'accepted' && <Text style={styles.text}>{offer.request_status === 'completed' ? 'Request completed. Open its details to rate the other participant.' : 'Accepted. Find this job in My offers (helper) or My requests (poster).'}</Text>}
        </View>;
      })}
    </RequestLayout>
    {more}
  </View>;
}

const styles = StyleSheet.create({
  section: { gap: 14, marginTop: 20 }, heading: { fontSize: 22, fontWeight: '800', color: '#2B2525' },
  card: { padding: 16, borderWidth: 1, borderColor: '#ECE3E3', borderRadius: 18, gap: 12 },
  title: { fontSize: 18, fontWeight: '800', color: '#2B2525' }, status: { color: '#9B1C31', fontWeight: '800', fontSize: 16 },
  text: { fontSize: 15, lineHeight: 22, color: '#635C5C' }, label: { fontSize: 15, color: '#2B2525', fontWeight: '700' },
  error: { color: '#9B1C31', lineHeight: 22 }, input: { minHeight: 100, maxHeight: 128, padding: 12, borderWidth: 1, borderColor: '#BDB3B3', borderRadius: 12, color: '#2B2525', fontSize: 16 },
  primary: { minHeight: 48, padding: 14, borderRadius: 16, backgroundColor: '#9B1C31', alignItems: 'center' }, primaryText: { color: 'white', fontWeight: '800', fontSize: 16 },
  secondary: { minHeight: 44, padding: 12, borderWidth: 1, borderColor: '#9B1C31', borderRadius: 14, alignItems: 'center' }, secondaryText: { color: '#9B1C31', fontWeight: '700', fontSize: 15 }, disabled: { opacity: .45 },
});
