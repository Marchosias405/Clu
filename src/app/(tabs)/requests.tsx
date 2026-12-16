import { TabRaccoon } from '@/components/TabRaccoon';
import { PointsLeaderboard } from '@/components/PointsLeaderboard';
import { LoadingSkeleton } from '@/components/LoadingState';
import { Ionicons } from "@expo/vector-icons";
import { useRouter, useFocusEffect } from "expo-router";
import React, { useCallback, useRef, useState } from "react";
import {
  RefreshControl,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import RequestLayout from "@/components/RequestLayout";
import ScreenHeader from "../../components/ScreenHeader";
import NotificationBell from "../../components/NotificationBell";
import { useAuth } from "../../context/AuthContext";
import { loadRequests, requestError } from "../../lib/requests";
import type { CampusRequest, RequestCategory } from "../../types";





const COLORS = {
  primary: "#9B1C31",
  darkRed: "#8F1428",
  background: "#FFFFFF",
  cardWhite: "#FFFFFF",
  textDark: "#2B2525",
  mutedText: "#635C5C",
  border: "#ECE3E3",
  inactiveGray: "#A5AAB3",
  lightPillGray: "#F4F1F1",
  softPink: "#FBECEC",
};

const filters: RequestCategory[] = [
  "ALL",
  "DELIVERY",
  "EVENT HELP",
  "PICKUP",
  "STUDY HELP",
];

const statusLabels: Record<NonNullable<CampusRequest["status"]>, string> = {
  open: "Open",
  offered: "Offered",
  accepted: "Accepted",
  cancelled: "Cancelled",
  expired: "Expired",
  completed: "Completed",
};


export default function RequestsFeedScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const userId = user?.id;
  const [boardOwner, setBoardOwner] = useState<string>();
  const showBoard = !!userId && boardOwner === userId;
  const closeBoard = useCallback(() => setBoardOwner(undefined), []);
  const [selectedFilter, setSelectedFilter] = useState<RequestCategory>("ALL");
  const [mine, setMine] = useState(false);
  const [archived, setArchived] = useState(false);
  const scope = JSON.stringify([userId, selectedFilter, mine, archived]);
  const [requests, setRequests] = useState<CampusRequest[]>([]);
  const [loadedFor, setLoadedFor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [hasMore, setHasMore] = useState(false);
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
    setError("");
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
      ++generation.current;
      busy.current = false;
    };
  }, [fetchPage, scope, showBoard]));
  const visibleRequests = loadedFor === scope ? requests : [];

  const handleFilterChange = (filter: RequestCategory) => {
    setSelectedFilter(filter);
  };

  const handleOpenRequest = (id: string) => {
    router.push({
      pathname: "/requests/[id]",
      params: { id },
    } as any);
  };

  const handleOfferHelp = (id: string) => {
    router.push({
      pathname: "/requests/[id]",
      params: { id },
    } as any);
  };

  const handleCreateRequest = () => {
    router.push("/requests/create" as any);
  };

  if (showBoard) {
    return <PointsLeaderboard key={userId} userId={userId} onBack={closeBoard} />;
  }

  return (
    <View style={styles.safeArea}>
      <View nativeID="clu-request-page-feed" style={styles.screen}>
        <TabRaccoon scene="requests" />
        <ScreenHeader tab="requests" rowID="clu-request-header-feed">
          <Text style={styles.headerTitle}>Requests</Text>

          <NotificationBell />
        </ScreenHeader>

        <ScrollView
          nativeID="clu-request-scroll-feed"
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => { void fetchPage(); }} />}
          style={styles.scrollView}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          <RequestLayout area="filters">
            <View style={styles.feedTabs}>
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{ selected: !mine }}
                style={[styles.feedTab, !mine && styles.activeFilterPill]}
                onPress={() => setMine(false)}
              >
                <Text style={[styles.filterText, !mine && styles.activeFilterText]}>Campus feed</Text>
              </Pressable>
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{ selected: mine }}
                style={[styles.feedTab, mine && styles.activeFilterPill]}
                onPress={() => setMine(true)}
              >
                <Text style={[styles.filterText, mine && styles.activeFilterText]}>My requests</Text>
              </Pressable>
            </View>
            {mine && (
              <View>
              <Text style={styles.feedDescription}>
                Open and accepted requests count toward your limit of 3. You can archive expired, cancelled, or completed requests from their details.
              </Text>
              <View style={styles.feedTabs}>
                <Pressable accessibilityRole="tab" accessibilityState={{ selected: !archived }} style={[styles.feedTab, !archived && styles.activeFilterPill]} onPress={() => setArchived(false)}>
                  <Text style={[styles.filterText, !archived && styles.activeFilterText]}>Unarchived</Text>
                </Pressable>
                <Pressable accessibilityRole="tab" accessibilityState={{ selected: archived }} style={[styles.feedTab, archived && styles.activeFilterPill]} onPress={() => setArchived(true)}>
                  <Text style={[styles.filterText, archived && styles.activeFilterText]}>Archived</Text>
                </Pressable>
              </View>
              </View>
            )}
            <View style={styles.shortcuts}>
              <Pressable accessibilityRole="button" style={[styles.feedTab, styles.shortcut]} onPress={() => router.push('/requests/offers')}>
                <Text style={styles.filterText}>My offers</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Leaderboard" style={[styles.feedTab, styles.shortcut, styles.boardLink]} onPress={() => setBoardOwner(userId)}>
                <Ionicons name="trophy-outline" size={17} color={COLORS.primary} />
                <Text style={[styles.filterText, styles.boardLinkText]}>Leaderboard</Text>
              </Pressable>
            </View>
            {!!error && <Pressable accessibilityRole="button" accessibilityLabel="Retry requests" style={styles.retryButton} onPress={() => { void fetchPage(); }}><Text accessibilityRole="alert" style={styles.retryText}>{error} Tap to retry.</Text></Pressable>}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              nativeID="clu-request-categories"
              contentContainerStyle={styles.filtersRow}
            >
              {filters.map((filter) => {
                const isActive = selectedFilter === filter;
                const label = filter === "ALL" ? "All" : filter;

                return (
                  <Pressable
                    key={filter}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: isActive }}
                    style={[
                      styles.filterPill,
                      isActive && styles.activeFilterPill,
                    ]}
                    onPress={() => handleFilterChange(filter)}
                  >
                    <Text
                      style={[
                        styles.filterText,
                        isActive && styles.activeFilterText,
                      ]}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </RequestLayout>
          <RequestLayout area="results">
            <View nativeID={visibleRequests.length ? "clu-request-cards" : "clu-request-feed-state"} style={styles.requestList}>
              {loading && visibleRequests.length === 0 && !error && <LoadingSkeleton variant="requests" label="Loading requests…" />}
              {visibleRequests.length === 0 && !loading && !error ? (
                <View style={styles.emptyState}>
                  <View style={styles.emptyStateIcon}>
                    <Ionicons
                      name="document-text-outline"
                      size={34}
                      color={COLORS.primary}
                    />
                  </View>

                  <Text style={styles.emptyStateTitle}>
                    {mine && archived ? 'No archived requests' : 'No requests found'}
                  </Text>

                  <Text style={styles.emptyStateText}>
                    {mine && archived ? 'Archived requests will appear here. Open one to restore it to your list.' : 'There are currently no requests in this category.'}
                  </Text>

                  <Pressable
                    style={styles.emptyStateButton}
                    onPress={handleCreateRequest}
                  >
                    <Ionicons
                      name="add"
                      size={19}
                      color={COLORS.cardWhite}
                    />

                    <Text style={styles.emptyStateButtonText}>
                      Create Request
                    </Text>
                  </Pressable>
                </View>
              ) : (
                visibleRequests.map((item) => (
                  <Pressable
                    key={item.id}
                    style={styles.requestCard}
                    onPress={() => handleOpenRequest(item.id)}
                  >
                    <View style={styles.cardTopRow}>
                      <View style={styles.badgesRow}>
                        <View style={styles.categoryBadge}>
                          <Text style={styles.categoryBadgeText}>
                            {item.category}
                          </Text>
                        </View>

                        {item.secondaryCategory && (
                          <View style={styles.categoryBadge}>
                            <Text style={styles.categoryBadgeText}>
                              ! {item.secondaryCategory}
                            </Text>
                          </View>
                        )}

                        {mine && (
                          <View style={styles.statusBadge}>
                            <Text style={styles.statusBadgeText}>
                              {statusLabels[item.status ?? "open"]}
                            </Text>
                          </View>
                        )}
                      </View>

                      <Text style={styles.pointsText}>
                        {item.points} pts
                      </Text>
                    </View>

                    <Text style={styles.requestTitle} numberOfLines={1}>
                      {item.title}
                    </Text>

                    <Text
                      style={styles.requestDescription}
                      numberOfLines={2}
                    >
                      {item.description}
                    </Text>

                    <View style={styles.cardBottomRow}>
                      <View style={styles.metaRow}>
                        <View style={styles.metaItem}>
                          <Ionicons
                            name="location-sharp"
                            size={14}
                            color="#747474"
                          />

                          <Text style={styles.metaText}>
                            {item.location}
                          </Text>
                        </View>

                        <View style={styles.metaItem}>
                          <Ionicons
                            name="time"
                            size={14}
                            color="#747474"
                          />

                          <Text style={styles.metaText}>
                            {item.timeLabel}
                          </Text>
                        </View>
                      </View>

                      <Pressable
                        style={styles.offerButton}
                        onPress={(event) => {
                          event.stopPropagation();
                          handleOfferHelp(item.id);
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={`View ${item.title}`}
                      >
                        <Text style={styles.offerButtonText}>
                          View Details
                        </Text>
                      </Pressable>
                    </View>
                  </Pressable>
                ))
              )}
            </View>











            {hasMore && <Pressable accessibilityRole="button" disabled={loading} style={styles.emptyStateButton} onPress={() => { void fetchPage(true); }}><Text style={styles.emptyStateButtonText}>Load more</Text></Pressable>}
          </RequestLayout>
        </ScrollView>

        <Pressable nativeID="clu-request-post" accessibilityRole="button" accessibilityLabel="Post a request" style={styles.fab} onPress={handleCreateRequest}>
          <Ionicons name="add" size={28} color={COLORS.cardWhite} />
          <Text nativeID="clu-request-post-label" style={styles.desktopPostLabel}>Post a request</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
  },

  screen: {
    flex: 1,
    backgroundColor: COLORS.background,
  },

  headerTitle: {
    fontSize: 20,
    fontWeight: "900",
    color: "#FFFFFF",
  },

  scrollView: {
    flex: 1,
  },

  scrollContent: {
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 106,
  },

  balanceBar: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 14,
    backgroundColor: COLORS.softPink,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 18,
  },

  balanceIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: COLORS.primary,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },

  balanceTextBlock: {
    flex: 1,
  },

  balanceLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.mutedText,
  },

  balanceAmount: {
    marginTop: 1,
    fontSize: 17,
    fontWeight: "900",
    color: COLORS.textDark,
  },

  balanceTrend: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },

  balanceTrendText: {
    fontSize: 12,
    fontWeight: "800",
    color: COLORS.primary,
  },

  filtersRow: {
    paddingBottom: 16,
  },
  refreshStatus: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 12,
  },

  shortcuts: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    marginBottom: 16,
  },
  shortcut: { flexBasis: 105, flexGrow: 1 },
  boardLink: { flexDirection: "row", gap: 6, backgroundColor: COLORS.softPink },
  boardLinkText: { flexShrink: 1, color: COLORS.primary },

  feedTabs: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 12,
  },

  feedTab: {
    flex: 1,
    minHeight: 48,
    minWidth: 0,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 21,
    backgroundColor: COLORS.cardWhite,
    borderWidth: 1,
    borderColor: "#E4CACA",
    alignItems: "center",
    justifyContent: "center",
  },

  feedDescription: {
    color: COLORS.mutedText,
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 14,
  },

  filterPill: {
    minHeight: 48,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 18,
    backgroundColor: COLORS.cardWhite,
    borderWidth: 1,
    borderColor: "#E4CACA",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 9,
  },

  activeFilterPill: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },

  filterText: {
    maxWidth: "100%",
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.mutedText,
    textAlign: "center",
  },

  retryButton: {
    minHeight: 48,
    justifyContent: "center",
    paddingVertical: 12,
    marginBottom: 12,
  },

  retryText: {
    color: COLORS.primary,
    fontSize: 15,
  },

  activeFilterText: {
    color: COLORS.cardWhite,
  },

  requestList: {
    gap: 14,
  },

  requestCard: {
    borderRadius: 16,
    backgroundColor: COLORS.cardWhite,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 16,
    paddingVertical: 15,
    shadowColor: "#000",
    shadowOffset: {
      width: 0,
      height: 2,
    },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },

  cardTopRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 11,
  },

  badgesRow: {
    flexDirection: "row",
    alignItems: "center",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 150,
    minWidth: 0,
    maxWidth: "100%",
    flexWrap: "wrap",
    gap: 7,
  },

  categoryBadge: {
    maxWidth: "100%",
    backgroundColor: COLORS.softPink,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },

  categoryBadgeText: {
    fontSize: 11,
    fontWeight: "900",
    color: COLORS.primary,
    letterSpacing: 0.2,
  },

  statusBadge: {
    maxWidth: "100%",
    backgroundColor: COLORS.lightPillGray,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },

  statusBadgeText: {
    fontSize: 11,
    fontWeight: "800",
    color: COLORS.textDark,
  },

  pointsText: {
    fontSize: 13,
    fontWeight: "900",
    color: COLORS.primary,
    maxWidth: "100%",
    flexShrink: 1,
    backgroundColor: COLORS.softPink,
    overflow: "hidden",
    borderRadius: 9,
    paddingHorizontal: 11,
    paddingVertical: 5,
  },

  requestTitle: {
    fontSize: 19,
    fontWeight: "900",
    color: COLORS.textDark,
    marginBottom: 5,
  },

  requestDescription: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "500",
    color: "#6D6666",
    marginBottom: 18,
  },

  cardBottomRow: {
    gap: 12,
  },

  metaRow: {
    gap: 6,
  },

  metaItem: {
    flexDirection: "row",
    alignItems: "center",
    minWidth: 0,
  },

  metaText: {
    flex: 1,
    marginLeft: 5,
    fontSize: 11,
    fontWeight: "700",
    color: "#747474",
  },

  offerButton: {
    alignSelf: "flex-end",
    maxWidth: "100%",
    minHeight: 48,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 19,
    backgroundColor: COLORS.primary,
    alignItems: "center",
    justifyContent: "center",
  },

  offerButtonText: {
    flexShrink: 1,
    textAlign: "center",
    fontSize: 14,
    fontWeight: "700",
    color: COLORS.cardWhite,
  },

  desktopPostLabel: { display: "none", color: COLORS.cardWhite, fontSize: 15, fontWeight: "700" },
  fab: {
    position: "absolute",
    right: 20,
    bottom: 24,
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: COLORS.darkRed,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: {
      width: 0,
      height: 4,
    },
    shadowOpacity: 0.18,
    shadowRadius: 8,
    elevation: 6,
    zIndex: 10,
  },


  emptyState: {
    minHeight: 260,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: "rgba(255, 255, 255, 0.38)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    paddingVertical: 32,
  },

  emptyStateIcon: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: COLORS.softPink,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },

  emptyStateTitle: {
    fontSize: 19,
    fontWeight: "900",
    color: COLORS.textDark,
    textAlign: "center",
    marginBottom: 7,
  },

  emptyStateText: {
    maxWidth: 280,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "500",
    color: COLORS.mutedText,
    textAlign: "center",
    marginBottom: 20,
  },

  emptyStateButton: {
    minHeight: 48,
    maxWidth: "100%",
    borderRadius: 21,
    backgroundColor: COLORS.primary,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
    paddingVertical: 12,
    gap: 7,
  },

  emptyStateButtonText: {
    flexShrink: 1,
    textAlign: "center",
    fontSize: 14,
    fontWeight: "800",
    color: COLORS.cardWhite,
  },











});
