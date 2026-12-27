import { PointsLeaderboard } from '@/components/PointsLeaderboard';
import { LoadingSkeleton } from '@/components/LoadingState';
import RequestMascot from '@/components/RequestMascot';
import RequestLayout from '@/components/RequestLayout';
import { Ionicons } from '@expo/vector-icons';
import { useRouter, useFocusEffect } from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
import {
  BackHandler, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, useWindowDimensions, View,
} from 'react-native';
import ScreenHeader from '../../components/ScreenHeader';
import NotificationBell from '../../components/NotificationBell';
import { useAuth } from '../../context/AuthContext';
import { isTakingOffers, loadRequests, requestError } from '../../lib/requests';
import type { CampusRequest, RequestCategory } from '../../types';

const COLORS = {
  primary: '#9B1C31',
  darkRed: '#8F1428',
  text: '#2B2525',
  muted: '#635C5C',
  border: '#ECE3E3',
  softPink: '#FBECEC',
  open: '#22684C',
};

// Legacy pickups share the Delivery filter and route presentation.
type FeedCategory = Exclude<RequestCategory, 'PICKUP'>;
const categories: Record<FeedCategory, string> = {
  ALL: 'All types',
  DELIVERY: 'Delivery',
  'EVENT HELP': 'Event help',
  'STUDY HELP': 'Study help',
  OTHER: 'Other',
};

const closedLabels: Record<NonNullable<CampusRequest['status']>, string> = {
  open: 'Offers closed',
  offered: 'Offered',
  accepted: 'Helper selected',
  cancelled: 'Cancelled',
  expired: 'Expired',
  completed: 'Completed',
};

const campusDeadline = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Vancouver', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

function deadlineLabel(item: CampusRequest) {
  const ms = Date.parse(item.deadlineAt ?? '');
  const deadline = Number.isFinite(ms) ? campusDeadline.format(ms) : item.timeLabel;
  return deadline ? `Ends ${deadline}` : '';
}

function availability(item: CampusRequest, open: boolean) {
  const count = item.selectedHelperCount;
  if (!open && item.status !== 'accepted') return item.status ? closedLabels[item.status] : '';
  if (item.peopleNeeded != null) {
    const selected = count ?? (item.status === 'accepted' ? 1 : 0);
    return `${selected} of ${item.peopleNeeded} selected`;
  }
  if (count === undefined) return item.status === 'accepted' ? closedLabels.accepted : '';
  if (count === 0) return 'No helper selected';
  return `${count} ${count === 1 ? 'helper' : 'helpers'} selected`;
}

function route(item: CampusRequest) {
  const pickup = item.pickupLocation?.trim();
  const dropoff = item.dropoffLocation?.trim();
  const destination = dropoff || (!pickup ? item.location : '');
  return (
    <View style={styles.route}>
      {!!pickup && (
        <View style={styles.stop}>
          <Ionicons name="cube-outline" size={16} color={COLORS.primary} />
          <Text numberOfLines={2} style={styles.location}>{pickup}</Text>
        </View>
      )}
      {!!destination && (
        <View style={styles.stop}>
          <Ionicons name="location-outline" size={16} color={COLORS.primary} />
          <Text numberOfLines={2} style={styles.location}>{destination}</Text>
        </View>
      )}
    </View>
  );
}

export default function RequestsFeedScreen() {
  const router = useRouter();
  const { width, fontScale } = useWindowDimensions();
  const desktop = Platform.OS === 'web' && width >= 896;
  const { user } = useAuth();
  const userId = user?.id;
  const [boardOwner, setBoardOwner] = useState<string>();
  const showBoard = !!userId && boardOwner === userId;
  const closeBoard = useCallback(() => setBoardOwner(undefined), []);
  const [selectedFilter, setSelectedFilter] = useState<FeedCategory>('ALL');
  const [mine, setMine] = useState(false);
  const [archived, setArchived] = useState(false);
  const scope = JSON.stringify([userId, selectedFilter, mine, archived]);
  const [requests, setRequests] = useState<CampusRequest[]>([]);
  const [loadedFor, setLoadedFor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [typesOpen, setTypesOpen] = useState(false);
  const offset = useRef(0);
  const generation = useRef(0);
  const busy = useRef(false);
  const activeScope = useRef(scope);
  const expanded = useRef(false);
  const fetchPage = useCallback(async (append = false) => {
    if (!userId || busy.current) return;
    const ticket = ++generation.current;
    busy.current = true;
    setLoading(true);
    setError('');
    try {
      const result = await loadRequests(selectedFilter, mine ? userId : null, append ? offset.current : 0, archived);
      if (ticket !== generation.current) return;
      setLoadedFor(scope);
      setRequests(previous => append ? [...previous, ...result.items.filter(item => !previous.some(old => old.id === item.id))] : result.items);
      offset.current = result.nextOffset;
      expanded.current = append;
      setHasMore(result.hasMore);
    } catch (failure) {
      if (ticket === generation.current) setError(requestError(failure));
    } finally {
      if (ticket === generation.current) {
        setLoading(false);
        busy.current = false;
      }
    }
  }, [userId, selectedFilter, mine, archived, scope]);
  useFocusEffect(useCallback(() => {
    if (showBoard) return;
    if (activeScope.current !== scope) {
      activeScope.current = scope;
      setRequests([]);
      offset.current = 0;
      expanded.current = false;
      setHasMore(false);
    }
    void fetchPage();
    // Keep older loaded pages in place until the student explicitly refreshes.
    const timer = setInterval(() => { if (!expanded.current) void fetchPage(); }, 60000);
    return () => {
      clearInterval(timer);
      setTypesOpen(false);
      ++generation.current;
      busy.current = false;
    };
  }, [fetchPage, scope, showBoard]));
  useFocusEffect(useCallback(() => {
    if (!typesOpen) return;
    if (Platform.OS === 'android') {
      const listener = BackHandler.addEventListener('hardwareBackPress', () => { setTypesOpen(false); return true; });
      return () => listener.remove();
    }
    if (Platform.OS === 'web') {
      const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setTypesOpen(false); };
      document.addEventListener('keydown', close);
      return () => document.removeEventListener('keydown', close);
    }
  }, [typesOpen]));
  const visibleRequests = loadedFor === scope ? requests : [];

  if (showBoard) {
    return <PointsLeaderboard key={userId} userId={userId} onBack={closeBoard} />;
  }

  const createRequest = () => router.push('/requests/create');
  const total = visibleRequests.length;
  const more = loadedFor === scope && hasMore;
  const count = total === 1 ? '1 request' : `${total} requests`;
  const heading = !mine ? 'Around campus' : archived ? 'Archived requests' : 'My requests';
  const subtitle = total && !more && visibleRequests.every(isTakingOffers)
    ? `${count} open for offers` : total ? `Showing ${count}` : '';

  const tab = (label: string, selected: boolean, action: () => void) => (
    <Pressable accessibilityRole="tab" accessibilityState={{ selected }} onPress={action}
      style={[styles.tab, selected && styles.selectedTab]}>
      <Text style={[styles.tabLabel, selected && styles.selectedText]}>{label}</Text>
    </Pressable>
  );

  return (
    <View nativeID="clu-request-page-feed" style={styles.screen}>
      <ScreenHeader tab="requests" rowID="clu-request-header-feed">
        <Text style={styles.headerTitle}>Requests</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Leaderboard"
          style={styles.leaderboard} onPress={() => setBoardOwner(userId)}>
          <Ionicons name="trophy-outline" size={20} color="#fff" />
          {(desktop || width / fontScale >= 345) && <Text style={styles.leaderboardLabel}>Leaderboard</Text>}
        </Pressable>
        <NotificationBell />
      </ScreenHeader>
      <ScrollView
        nativeID="clu-request-scroll-feed"
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => { void fetchPage(); }} />}
        style={styles.scroll}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <RequestLayout area="filters">
          <View style={[styles.banner, desktop && styles.desktopBanner]}>
            <View style={styles.headingBlock}>
              <Text accessibilityRole="header" style={styles.heading}>{heading}</Text>
              {mine ? (
                <Pressable accessibilityRole="button" accessibilityLabel={archived ? 'Back to my requests' : 'View archive'}
                  style={styles.archiveLink} onPress={() => setArchived(!archived)}>
                  <Ionicons name={archived ? 'arrow-back' : 'archive-outline'} size={16} color="#fff" />
                  <Text style={styles.archiveLabel}>{archived ? 'Back to my requests' : 'View archive'}</Text>
                </Pressable>
              ) : !!subtitle && <Text style={styles.subtitle}>{subtitle}</Text>}
            </View>
            <RequestMascot size={desktop ? 60 : 88} />
          </View>
          <View style={[styles.controls, desktop && styles.desktopControls]}>
            <View style={styles.tabs}>
              {tab('Campus feed', !mine, () => setMine(false))}
              {tab('My requests', mine, () => setMine(true))}
              <Pressable accessibilityRole="button" onPress={() => router.push('/requests/offers')} style={styles.tab}>
                <Text style={styles.tabLabel}>My offers</Text>
                <Ionicons name="chevron-forward" size={14} color={COLORS.muted} />
              </Pressable>
            </View>
            <View style={styles.types}>
              <Pressable accessibilityRole="button" accessibilityLabel={`Request type, ${categories[selectedFilter]}`}
                accessibilityState={{ expanded: typesOpen }} aria-expanded={typesOpen}
                onPress={() => setTypesOpen(open => !open)}
                style={[styles.typeRow, styles.typeSelector, typesOpen && styles.typeSelectorOpen]}>
                <Ionicons name="options-outline" size={18} color={COLORS.primary} />
                <Text style={styles.typeLabel}>{categories[selectedFilter]}</Text>
                <Ionicons name={typesOpen ? 'chevron-up' : 'chevron-down'} size={16} color={COLORS.muted} />
              </Pressable>
              {typesOpen && (
                <View accessibilityRole="radiogroup" accessibilityLabel="Request type" style={styles.typeMenu}>
                  {(Object.keys(categories) as FeedCategory[]).map(filter => {
                    const selected = selectedFilter === filter;
                    return (
                      <Pressable key={filter} accessibilityRole="radio" accessibilityState={{ checked: selected }}
                        aria-checked={selected} style={[styles.typeRow, selected && styles.checkedType]}
                        onPress={() => { setSelectedFilter(filter); setTypesOpen(false); }}>
                        <Text style={[styles.typeLabel, selected && styles.selectedText]}>{categories[filter]}</Text>
                        {selected && <Ionicons name="checkmark" size={18} color={COLORS.primary} />}
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </View>
          </View>
        </RequestLayout>
        <RequestLayout area="results">
          {!!error && (
            <Pressable accessibilityRole="button" accessibilityLabel="Retry requests" style={styles.retry}
              onPress={() => { void fetchPage(); }}>
              <Text accessibilityRole="alert" style={styles.retryText}>{error}</Text>
              <Text style={styles.selectedText}>Retry</Text>
            </Pressable>
          )}
          <View nativeID={total ? 'clu-request-cards' : 'clu-request-feed-state'} style={!desktop && styles.results}>
            {loading && !total && !error && <LoadingSkeleton variant="requests" label="Loading requests…" />}
            {!total && !more && !loading && !error && (
              <View style={styles.empty}>
                <Text style={styles.emptyTitle}>{mine && archived ? 'No archived requests' : 'No requests found'}</Text>
                {selectedFilter !== 'ALL'
                  ? <Pressable accessibilityRole="button" onPress={() => setSelectedFilter('ALL')} style={styles.more}>
                      <Text style={styles.selectedText}>Show all categories</Text>
                    </Pressable>
                  : !archived || !mine
                    ? <Pressable accessibilityRole="button" onPress={createRequest} style={styles.more}>
                        <Text style={styles.selectedText}>Create request</Text>
                      </Pressable>
                    : null}
              </View>
            )}
            {visibleRequests.map(item => {
              const open = isTakingOffers(item);
              const state = availability(item, open);
              const pending = mine && open ? item.pendingOfferCount : undefined;
              const offerLabel = pending === undefined ? '' : `${pending} ${pending === 1 ? 'offer' : 'offers'}`;
              const deadline = open ? deadlineLabel(item) : '';
              const multipleHelpers = (item.peopleNeeded ?? 1) > 1;
              const urgent = item.secondaryCategory === 'URGENT' || item.isUrgent;
              return (
                <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={`View ${item.title}`}
                  accessibilityHint={[urgent && open && 'Urgent', `${item.points} points${multipleHelpers ? ' per helper' : ''}`,
                    item.pickupLocation && `Pickup at ${item.pickupLocation}`,
                    item.dropoffLocation ? `Drop-off at ${item.dropoffLocation}` : item.location,
                    open && 'Offers open', offerLabel, state, deadline].filter(Boolean).join(', ')}
                  style={({ pressed }) => [styles.row, desktop && styles.desktopRow, pressed && styles.pressed]}
                  onPress={() => router.push({ pathname: '/requests/[id]', params: { id: item.id } })}>
                  <View style={styles.summary}>
                    <View style={styles.top}>
                      <Text numberOfLines={2} style={styles.title}>{item.title}</Text>
                      <Text style={styles.reward}>{item.points} pts{multipleHelpers ? ' each' : ''}</Text>
                      {mine && <Ionicons name="chevron-forward" color={COLORS.primary} size={17} />}
                    </View>
                    {!mine && route(item)}
                    <View style={styles.meta}>
                      {urgent && open && <Text style={styles.urgent}>Urgent</Text>}
                      {pending !== undefined
                        ? <View style={styles.offers}>
                            <Ionicons name="people-outline" color={COLORS.primary} size={17} />
                            <Text style={styles.selectedText}>{offerLabel}</Text>
                          </View>
                        : open && <Text style={styles.available}>Offers open</Text>}
                      {!!state && <Text style={styles.status}>{state}</Text>}
                      {!!deadline && <Text style={styles.deadline}>{deadline}</Text>}
                    </View>
                  </View>
                </Pressable>
              );
            })}
          </View>
          {more && (
            <Pressable accessibilityRole="button" disabled={loading} style={styles.more}
              onPress={() => { void fetchPage(true); }}>
              <Text style={styles.selectedText}>Load more</Text>
            </Pressable>
          )}
        </RequestLayout>
      </ScrollView>

      <Pressable nativeID="clu-request-post" accessibilityRole="button" accessibilityLabel="Post a request"
        style={styles.fab} onPress={createRequest}>
        <Ionicons name="add" size={28} color="#fff" />
        <Text nativeID="clu-request-post-label" style={styles.desktopPostLabel}>Post a request</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#fff' },
  headerTitle: { fontSize: 20, fontWeight: '800', color: '#fff', flexShrink: 1 },
  leaderboard: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    marginLeft: 'auto', minWidth: 48, minHeight: 48, gap: 6, paddingHorizontal: 6,
  },
  leaderboardLabel: { fontSize: 14, fontWeight: '600', color: '#fff' },
  scroll: { flex: 1 },
  content: { paddingBottom: 106 },
  banner: {
    flexDirection: 'row', alignItems: 'center', paddingLeft: 20, paddingRight: 12,
    backgroundColor: COLORS.primary, paddingBottom: 26, gap: 12,
  },
  desktopBanner: { paddingHorizontal: 14, paddingTop: 15, paddingBottom: 33, borderTopLeftRadius: 16, borderTopRightRadius: 16, gap: 6 },
  headingBlock: { flex: 1, gap: 5 },
  heading: { color: '#fff', fontSize: 22, lineHeight: 27, fontWeight: '800', letterSpacing: -0.5 },
  subtitle: { color: '#FFE6E9', fontSize: 13, lineHeight: 18 },
  archiveLink: { alignSelf: 'flex-start', flexDirection: 'row', gap: 6, minHeight: 48, alignItems: 'center' },
  archiveLabel: { color: '#fff', flexShrink: 1, fontWeight: '600', fontSize: 14 },
  controls: {
    backgroundColor: '#fff', borderTopLeftRadius: 22, borderTopRightRadius: 22,
    paddingTop: 6, paddingHorizontal: 14, marginTop: -18,
  },
  desktopControls: { paddingHorizontal: 9, paddingBottom: 10, borderBottomLeftRadius: 16, borderBottomRightRadius: 16 },
  tabs: { flexDirection: 'row', flexWrap: 'wrap', borderBottomColor: COLORS.border, borderBottomWidth: 1 },
  tab: {
    minHeight: 48, flexBasis: 84, flexGrow: 1, flexDirection: 'row', gap: 2, paddingVertical: 9,
    borderBottomWidth: 2, borderBottomColor: 'transparent', justifyContent: 'center', alignItems: 'center',
  },
  selectedTab: { borderBottomColor: COLORS.primary },
  tabLabel: { flexShrink: 1, textAlign: 'center', fontSize: 14, fontWeight: '600', color: COLORS.muted },
  selectedText: { fontWeight: '700', color: COLORS.primary, fontSize: 14 },
  types: { marginTop: 12, marginHorizontal: 4, gap: 6 },
  typeRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 13, paddingVertical: 8 },
  typeLabel: { flex: 1, fontSize: 15, fontWeight: '500', color: COLORS.text },
  typeSelector: { borderWidth: 1, borderRadius: 12, borderColor: '#DFCFCF' },
  typeSelectorOpen: { borderColor: COLORS.primary },
  typeMenu: { borderWidth: 1, borderRadius: 12, borderColor: COLORS.border, overflow: 'hidden' },
  checkedType: { backgroundColor: COLORS.softPink },
  results: { paddingHorizontal: 20 },
  row: { minHeight: 64, paddingVertical: 19, borderBottomWidth: 1, borderBottomColor: COLORS.border },
  desktopRow: { backgroundColor: '#fff', padding: 18, borderRadius: 14, borderWidth: 1, borderColor: COLORS.border },
  pressed: { backgroundColor: '#FCF5F5' },
  summary: { gap: 10 },
  top: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  title: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: COLORS.text },
  reward: { fontSize: 15, fontWeight: '700', lineHeight: 22, color: COLORS.primary, fontVariant: ['tabular-nums'] },
  route: { gap: 6 },
  stop: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  location: { flex: 1, fontSize: 14, lineHeight: 19, color: COLORS.text },
  meta: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 12, rowGap: 5 },
  offers: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  urgent: { fontSize: 13, fontWeight: '700', color: COLORS.primary },
  available: { fontSize: 13, fontWeight: '600', color: COLORS.open },
  status: { fontSize: 13, color: COLORS.muted, fontWeight: '500' },
  deadline: { fontSize: 12.5, color: COLORS.muted, marginLeft: 'auto' },
  retry: { minHeight: 48, justifyContent: 'center', padding: 18, gap: 8 },
  retryText: { color: COLORS.primary, fontSize: 15 },
  empty: { alignItems: 'center', paddingVertical: 48, paddingHorizontal: 16 },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: COLORS.text, textAlign: 'center' },
  more: { minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 10 },
  desktopPostLabel: { display: 'none', color: '#fff', fontSize: 15, fontWeight: '700' },
  fab: {
    position: 'absolute', right: 20, bottom: 24, width: 58, height: 58, borderRadius: 29,
    backgroundColor: COLORS.darkRed, alignItems: 'center', justifyContent: 'center',
    shadowColor: '#44101B', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.18,
    shadowRadius: 8, elevation: 6, zIndex: 10,
  },
});
