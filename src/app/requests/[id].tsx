import { useConfirmation } from "@/context/ConfirmationProvider";
import { LoadingSkeleton } from '@/components/LoadingState';
import { useDirectAdmin } from '../../lib/useDirectAdmin';
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter, useFocusEffect } from "expo-router";
import React, { useCallback, useRef, useState } from "react";
import {
  BackHandler,
  Platform,
  RefreshControl,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useAuth } from "../../context/AuthContext";
import { loadRequest, cancelRequest, setRequestArchived, requestError } from "../../lib/requests";
import type { CampusRequest } from "../../types";
import RequestLandscape from '../../components/RequestLandscape';
import RequestMascot from '../../components/RequestMascot';
import { changeRequestTeam } from '../../lib/offers';
import { serverNow } from '../../lib/serverClock';
import ScreenHeader from "../../components/ScreenHeader";
import RequestOffers from "../../components/RequestOffers";
import ReopenRequest from "../../components/ReopenRequest";
import RequestCompletion from "../../components/RequestCompletion";
import RequestRating from "../../components/RequestRating";
import RequestConversation from "../../components/RequestConversation";
import { useRequests } from "../../context/RequestsContext";

const categoryIcons = {
  DELIVERY: 'cube-outline',
  PICKUP: 'cube-outline',
  'EVENT HELP': 'calendar-outline',
  'STUDY HELP': 'book-outline',
  OTHER: 'clipboard-outline',
} as const;

const COLORS = {
  primary: "#9B1C31",
  background: "#FFFFFF",
  textDark: "#2B2525",
  mutedText: "#635C5C",
  border: "#ECE3E3",
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function RequestDetailsScreen() {
  const { user } = useAuth();
  const { id } = useLocalSearchParams();
  const requestId = Array.isArray(id) ? id[0] : id;
  return <RequestDetails key={`${user?.id}:${requestId}`} userId={user?.id} requestId={requestId} />;
}

function RequestDetails({ userId, requestId }: { userId?: string; requestId?: string }) {
  const confirmAction = useConfirmation();
  const router = useRouter();
  const admin = useDirectAdmin(userId ?? '');
  const { width, fontScale } = useWindowDimensions();
  const [request, setRequest] = useState<CampusRequest | null>(null);
  const [details, setDetails] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [manualRefresh, setManualRefresh] = useState(0);
  const showTabs = request?.ownerId === userId && (request?.status === 'open' || request?.status === 'accepted');
  const offers = showTabs && !details;
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android' || !showTabs || !details) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => { setDetails(false); return true; });
    return () => back.remove();
  }, [details, showTabs]));
  const { invalidate } = useRequests();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [ownerAction, setOwnerAction] = useState<'cancel' | 'archive' | 'restore' | null>(null);
  const [ratingsRevision, setRatingsRevision] = useState(0);
  const [historyRevision, setHistoryRevision] = useState(0);
  const lock = useRef(false);
  const focused = useRef(false);
  const focusEpoch = useRef(0);
  const sequence = useRef(0);
  const refreshRatings = (reloadHistory: boolean) => {
    if (!focused.current) return;
    setRatingsRevision(value => value + 1);
    if (reloadHistory) setHistoryRevision(value => value + 1);
  };
  const refresh = useCallback(async (reloadOffers = false, onLoaded?: (row: CampusRequest | null) => void) => {
    if (!focused.current) return;
    if (reloadOffers) setManualRefresh(n => n + 1);
    const ticket = ++sequence.current;
    setLoading(true); setError('');
    try {
      const row = userId && requestId ? await loadRequest(requestId) : null;
      if (ticket === sequence.current) {
        setRequest(row);
        onLoaded?.(row);
      }
    } catch (failure) { if (ticket === sequence.current) setError(requestError(failure)); }
    finally { if (ticket === sequence.current) setLoading(false); }
  }, [requestId, userId]);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 60000);
    return () => { focused.current = false; ++focusEpoch.current; clearInterval(timer); ++sequence.current; setRequest(null); };
  }, [refresh]));
  const performOwnerAction = async (action: 'cancel' | 'archive' | 'restore', epoch: number) => {
    if (!userId || !request || request.ownerId !== userId || lock.current || !focused.current || epoch !== focusEpoch.current) return;
    lock.current = true; setOwnerAction(action); setError('');
    try {
      if (action === 'cancel') {
        if (request.status !== 'open' && request.status !== 'accepted') return;
        if (request.teamRevision != null) await changeRequestTeam(userId, request, 'cancel');
        else await cancelRequest(userId, request.id, request.offerRound ?? 1, request.status);
      } else {
        await setRequestArchived(userId, request.id, action === 'archive');
      }
      invalidate();
      await refresh();
    } catch (failure) {
      if (action === 'cancel' && request.teamRevision != null) {
        // A lost response may follow a committed cancellation. Recheck the
        // current roster instead of submitting the old team revision again.
        await refresh(false, row => {
          if (row?.status === 'cancelled') invalidate();
          else if (epoch === focusEpoch.current) setError(requestError(failure));
        });
      } else if (focused.current && epoch === focusEpoch.current) setError(requestError(failure));
    } finally {
      lock.current = false;
      setOwnerAction(null);
    }
  };
  const handleCancel = () => {
    const epoch = focusEpoch.current;
    const accepted = request?.status === 'accepted';
    if (accepted && request?.teamRevision != null) {
      confirmAction('Cancel this request?', 'All helpers will be released and the reserved points returned to your balance. No one will be paid.', 'Keep request',
        { text: 'Cancel request', style: 'destructive', onPress: () => { void performOwnerAction('cancel', epoch); } });
      return;
    }
    confirmAction(accepted ? 'Cancel accepted request?' : 'Cancel request?', accepted
      ? 'This ends the arrangement with your helper and releases reserved points to your available balance. No points will be paid. You can both rate the cancelled assignment. If the work is finished, use Confirm completion instead.'
      : 'It will leave the campus feed and remain in your history.', 'Keep request',
      { text: 'Cancel request', style: 'destructive', onPress: () => { void performOwnerAction('cancel', epoch); } },
    );
  };
  const firstPostExpired = request?.status === 'expired' && (request.offerRound ?? 1) === 1;
  const handleArchive = () => {
    const epoch = focusEpoch.current;
    const restoring = Boolean(request?.ownerArchivedAt);
    let message = 'You can find this post under My requests → Archived.';
    if (restoring) {
      message = firstPostExpired
        ? 'This returns the post to My requests. If it received no offers, its 90-day window starts again.'
        : 'This returns the request to your main list. Its status and points history stay the same.';
    }
    confirmAction(restoring ? 'Restore request?' : 'Archive request?', message, 'Keep as is',
      { text: restoring ? 'Restore' : 'Archive', onPress: () => { void performOwnerAction(restoring ? 'restore' : 'archive', epoch); } },
    );
  };

  const handleBack = () => router.canGoBack() ? router.back() : router.replace("/(tabs)/requests");

  if (!request) {
    return (
      <View nativeID="clu-request-page-detail" style={styles.safeArea}>
        <ScreenHeader rowID="clu-request-header-detail">
          <Pressable accessibilityRole="button" accessibilityLabel="Back" style={styles.headerBack} onPress={handleBack}>
            <Ionicons name="arrow-back" size={24} color="#FFFFFF" />
          </Pressable>

          <Text style={styles.headerTitle}>Request Details</Text>

          <View style={styles.headerSpacer} />
        </ScreenHeader>

        <ScrollView nativeID="clu-request-scroll-unavailable" style={styles.scrollView} contentContainerStyle={loading && !error ? styles.scrollContent : styles.notFoundContainer}>
          {loading && !error ? <LoadingSkeleton variant="details" rows={1} label="Loading request…" /> : <>
            <Text style={styles.notFoundTitle}>{error ? "Unable to load request" : "Request unavailable"}</Text>
            <Text style={styles.notFoundText}>
              {error || "This request may be closed, expired, or unavailable to your account."}
            </Text>
          </>}

          {!loading && !error && userId && requestId && <View><RequestOffers key={`${userId}:${requestId}`} requestId={requestId} onChanged={refresh} /></View>}
          {!loading && <Pressable accessibilityRole="button" style={styles.backButton} onPress={() => { void refresh(); }}><Text style={styles.backButtonText}>Retry</Text></Pressable>}
          <Pressable accessibilityRole="button" style={styles.backButton} onPress={handleBack}>
            <Text style={styles.backButtonText}>Back to Requests</Text>
          </Pressable>
        </ScrollView>
      </View>
    );
  }

  const owner = request.ownerId === userId;
  const disabled = loading || !!ownerAction;
  const revision = `${request.offerRound ?? 1}:${request.status}:${request.teamRevision ?? ''}`;
  const refreshAll = () => {
    if (disabled) return;
    void refresh(true);
  };
  const legacy = request.teamRevision == null;
  const small = width / fontScale < 340;
  const deadline = localTime(request.deadlineAt) || request.timeLabel;
  const category = request.category === 'PICKUP' ? 'Delivery' : request.category?.[0] + request.category?.slice(1).toLowerCase();
  const closed = ['expired', 'cancelled', 'completed'].includes(request.status ?? '');
  const selection = request.selectedHelperCount ?? (request.status === 'accepted' ? 1 : 0);
  const showHistory = !offers && (closed || request.status === 'accepted' || (request.offerRound ?? 1) > 1);
  let status = request.status ? request.status[0].toUpperCase() + request.status.slice(1) : '';
  if (showTabs && request.peopleNeeded != null) {
    status = `${selection} of ${request.peopleNeeded} selected`;
  } else if (request.status === 'accepted') {
    status = `${selection} ${selection === 1 ? 'helper' : 'helpers'} selected`;
  }
  return (
    <View style={styles.safeArea}>
      <ScreenHeader>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" style={styles.headerBack}
          onPress={showTabs && details ? () => setDetails(false) : handleBack}>
          <Ionicons name="chevron-back" size={25} color="white" />
        </Pressable>
        <Text style={styles.headerTitle}>{offers ? 'Offers' : 'Request details'}</Text>
        {Platform.OS === 'web' && <Pressable accessibilityRole="button" accessibilityLabel="Refresh request and offers"
          style={styles.headerBack} disabled={disabled} onPress={refreshAll}>
          <Ionicons name="refresh-outline" color="white" size={19} />
        </Pressable>}
        {showTabs && <Pressable accessibilityRole="button" style={styles.headerLink} onPress={() => setDetails(!details)}>
          <Text style={styles.linkText}>{offers ? 'Details' : 'Offers'}</Text>
          <Ionicons name="chevron-forward" size={16} color="white" />
        </Pressable>}
      </ScreenHeader>
      <ScrollView key={offers ? 'offers' : 'details'} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
        refreshControl={<RefreshControl refreshing={loading} onRefresh={refreshAll} />}
        style={styles.scrollView} contentContainerStyle={{ flexGrow: 1 }}>
        <View style={styles.banner}>
          <View style={[styles.inner, offers && styles.row]}>
            <View style={styles.flex}>
              {!offers && <View style={styles.meta}>
                <View style={styles.row}>
                  <Ionicons name={categoryIcons[request.category]} size={16} color="white" />
                  <Text style={styles.white}>{category}</Text>
                </View>
                {request.isUrgent && <Text style={styles.linkText}>Urgent</Text>}
                <Text style={styles.white}><Text style={styles.linkText}>{request.points} pts</Text> per helper</Text>
              </View>}
              <Text accessibilityRole="header" aria-level={1} numberOfLines={offers ? 2 : undefined} style={styles.title}>{request.title}</Text>
              {offers && <View style={styles.meta}>
                <Text style={styles.white}>{request.points} pts per helper</Text>
                <Text style={styles.white}>Ends {deadline.replace(/^Today, /, 'today at ')}</Text>
              </View>}
            </View>
            {offers && <RequestMascot size={small ? 62 : 84} />}
          </View>
        </View>
        <View style={styles.paper}>
          <View style={styles.inner}>
            {!offers && <>
              <CampusRoute request={request} small={small} />
              <Text style={styles.description}>{request.description}</Text>
              {[request.eventName, request.eventTask, request.courseOrSubject, request.studyTopic].filter((v): v is string => !!v && v !== request.description && v !== request.title)
                .map((value, index) => <Text key={index} style={styles.detail}>{value}</Text>)}
              <View style={[styles.times, small && styles.stacked]}>
                <View style={styles.flex}>
                  <View style={styles.row}><Ionicons name="time-outline" size={15} color={COLORS.mutedText} /><Text style={styles.label}>Posted</Text></View>
                  <Text style={styles.time}>{localTime(request.createdAt) || 'Unknown'}</Text>
                </View>
                <View style={[styles.flex, !small && styles.divider]}>
                  <View style={styles.row}><Ionicons name="hourglass-outline" size={15} color={COLORS.mutedText} /><Text style={styles.label}>Expires</Text></View>
                  <Text style={styles.time}>{deadline}</Text>
                </View>
              </View>
              {(owner || closed) && <View style={styles.meta}><Text style={styles.label}>Status</Text><Text style={styles.time}>{status}</Text></View>}
            </>}
            {!!error && <Text accessibilityRole="alert" style={styles.notFoundText}>{error}</Text>}
            {(offers || !owner) && <RequestOffers key={`${userId}:${request.id}:${request.offerRound ?? 1}:${request.points}`}
              manualRefresh={manualRefresh} request={request} requestId={requestId} ratingsRevision={ratingsRevision} onChanged={refresh} />}
            {owner && !offers && <View style={styles.ownerActions}>
              {showTabs && <>
                {request.status === 'open' && <Pressable accessibilityRole="button" style={styles.backButton} disabled={disabled} onPress={() => router.push({ pathname: '/requests/create', params: { edit: request.id } })}>
                  <Text style={styles.backButtonText}>Edit Request</Text>
                </Pressable>}
                {request.status === 'open' &&
                  <Pressable accessibilityRole="button" accessibilityState={{ expanded: resetOpen }} style={styles.backButton}
                    disabled={disabled} onPress={() => setResetOpen(value => !value)}>
                    <Text style={styles.backButtonText}>{resetOpen ? 'Hide deadline options' : 'Reset offers and deadline'}</Text>
                  </Pressable>}
                {legacy && (request.status === 'accepted' || resetOpen) &&
                  <ReopenRequest key={revision} request={request} disabled={disabled} onChanged={() => refresh(true)} />}
                <Pressable accessibilityRole="button" style={styles.reportButton} disabled={disabled} onPress={handleCancel}>
                  <Text style={styles.backButtonText}>{ownerAction === 'cancel' ? 'Cancelling…' : 'Cancel Request'}</Text>
                </Pressable>
              </>}
              {closed && <>
                {firstPostExpired && !request.ownerArchivedAt && <Text style={styles.detail}>Archive a post with no offers to keep it beyond 90 days.</Text>}
                <Pressable accessibilityRole="button" style={styles.backButton} disabled={disabled} onPress={handleArchive}>
                  <Text style={styles.backButtonText}>{ownerAction === 'archive' ? 'Archiving…' : ownerAction === 'restore' ? 'Restoring…' : request.ownerArchivedAt ? 'Restore Request' : 'Archive Request'}</Text>
                </Pressable>
              </>}
            </View>}
            {legacy && (request.status === 'accepted' || request.status === 'completed') && (!owner || offers || closed) &&
              <RequestCompletion key={revision} request={request} disabled={disabled} onChanged={refresh} />}
            {showHistory && <RequestConversation requestId={request.id} requestRevision={revision} disabled={disabled} />}
            {showHistory && <RequestRating requestId={request.id} requestRevision={revision} historyRevision={historyRevision}
              disabled={disabled} onChanged={refreshRatings} />}
            {!owner && <View style={styles.links}>
              {admin.allowed && <Pressable accessibilityRole="button" style={styles.reportButton} disabled={disabled}
                onPress={() => { if (focused.current && !loading && !lock.current) admin.open('request', request.id); }}><Text style={styles.reportText}>Admin actions</Text></Pressable>}
              {!!userId && !!request.ownerId && UUID_PATTERN.test(request.id) &&
                <Pressable accessibilityRole="button" accessibilityLabel="Report request" style={styles.reportButton} disabled={loading} onPress={() => {
                  if (focused.current && !loading) router.push({ pathname: '/safety/report', params: { targetType: 'request', targetId: request.id } });
                }}><Text style={styles.reportText}>Report request</Text></Pressable>}
            </View>}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

function localTime(value?: string) {
  if (!value || Number.isNaN(Date.parse(value))) return '';
  const date = new Date(value);
  const options = { timeZone: 'America/Vancouver' };
  const now = new Date(serverNow());
  const today = date.toLocaleDateString('en-CA', options) === now.toLocaleDateString('en-CA', options);
  const day = today ? 'Today' : date.toLocaleDateString('en-CA', { ...options, month: 'short', day: 'numeric' });
  const time = date.toLocaleTimeString('en-US', { ...options, hour: 'numeric', minute: '2-digit' });
  return `${day}, ${time}`;
}

function CampusRoute({ request: r, small }: { request: CampusRequest; small: boolean }) {
  const pickup = !!(r.pickupLocation && r.dropoffLocation);
  return <>
    <View style={styles.route}>
      <View pointerEvents="none" style={styles.art}>
        <RequestLandscape />
        <View style={styles.mascot}><RequestMascot size={small ? 60 : 78} /></View>
      </View>
      <View style={[styles.stops, { paddingRight: small ? 66 : 86 }]}>
        {pickup && <View style={styles.stop}>
          <View style={styles.line} />
          <View style={styles.origin} />
          <View style={styles.flex}><Text style={styles.label}>Pickup</Text><Text style={styles.place}>{r.pickupLocation}</Text></View>
        </View>}
        <View style={styles.stop}>
          <Ionicons name="location-outline" size={19} color={COLORS.primary} />
          <View style={styles.flex}>
            <Text style={styles.label}>{pickup ? 'Drop-off' : r.campus || 'Meet at'}</Text>
            <Text style={styles.place}>{pickup ? r.dropoffLocation : r.roomLocation || r.location}</Text>
          </View>
        </View>
      </View>
    </View>
    {pickup && (r.peopleNeeded == null || r.category === 'PICKUP') && <View style={styles.meta}>
      <Text style={styles.detail}>{[r.campus, r.roomLocation !== r.pickupLocation && r.roomLocation !== r.dropoffLocation && r.roomLocation].filter(Boolean).join(', ')}</Text>
      {!!r.itemSize && <Text style={styles.detail}>{r.itemSize} item</Text>}
    </View>}
  </>;
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.background },
  scrollView: { flex: 1, backgroundColor: 'white' },
  scrollContent: { padding: 20 },
  headerBack: { width: 44, marginLeft: -8, minHeight: 44, justifyContent: 'center' },
  headerTitle: { flex: 1, fontSize: 20, fontWeight: '800', color: 'white' },
  headerSpacer: { width: 44 },
  headerLink: { minHeight: 44, alignItems: 'center', flexDirection: 'row', gap: 4 },
  linkText: { fontWeight: '700', color: 'white', fontSize: 15 },
  banner: { backgroundColor: COLORS.primary, paddingBottom: 38 },
  inner: { width: '100%', maxWidth: 680, alignSelf: 'center', paddingHorizontal: 20 },
  paper: { paddingTop: 22, marginTop: -24, borderTopLeftRadius: 24, borderTopRightRadius: 24, backgroundColor: 'white', paddingBottom: 42 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  meta: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', marginTop: 6 },
  white: { color: 'white', fontSize: 14, fontWeight: '500' },
  title: { fontSize: 25, color: 'white', fontWeight: '900', letterSpacing: -0.6, marginTop: 10 },
  flex: { flex: 1 },
  route: { borderRadius: 16, overflow: 'hidden', backgroundColor: '#fbf2e9', minHeight: 118, justifyContent: 'center' },
  art: { position: 'absolute', bottom: 0, right: 0, width: 220, height: 118 },
  mascot: { position: 'absolute', bottom: 2, right: 4 },
  stops: { paddingLeft: 12, paddingVertical: 15, gap: 15 },
  stop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  origin: { marginHorizontal: 4, width: 11, height: 11, borderRadius: 6, borderWidth: 2, borderColor: COLORS.primary, backgroundColor: 'white' },
  line: { position: 'absolute', left: 9, top: '50%', bottom: -25, width: 1, backgroundColor: '#ae7880' },
  place: { color: COLORS.textDark, fontWeight: '700', fontSize: 15, marginTop: 2 },
  description: { color: COLORS.textDark, fontSize: 16, lineHeight: 24, marginTop: 18 },
  detail: { color: COLORS.mutedText, fontSize: 14, flexShrink: 1, marginTop: 4 },
  label: { color: '#584d4d', fontSize: 13 },
  times: { flexDirection: 'row', flexWrap: 'wrap', paddingVertical: 20, borderBottomWidth: 1, borderBottomColor: COLORS.border, gap: 10 },
  stacked: { flexDirection: 'column', alignItems: 'flex-start' },
  divider: { borderLeftWidth: 1, borderColor: COLORS.border, paddingLeft: 16 },
  time: { fontSize: 14, color: COLORS.textDark, fontWeight: '700', marginTop: 4 },
  notFoundContainer: { padding: 28, gap: 18, flexGrow: 1, justifyContent: 'center' },
  notFoundTitle: { fontSize: 22, fontWeight: '800', color: COLORS.textDark },
  notFoundText: { fontSize: 16, lineHeight: 23, marginVertical: 12, color: COLORS.mutedText },
  ownerActions: { marginTop: 24, gap: 10 },
  backButton: { minHeight: 48, padding: 14, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#d9b3b9', borderRadius: 14 },
  backButtonText: { fontSize: 16, fontWeight: '700', color: COLORS.primary },
  links: { flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap' },
  reportButton: { minHeight: 48, padding: 12, alignItems: 'center', justifyContent: 'center' },
  reportText: { fontSize: 13, color: COLORS.mutedText, textDecorationLine: 'underline' },
});
