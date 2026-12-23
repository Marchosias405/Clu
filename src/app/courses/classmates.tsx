import { LoadingSkeleton, LoadingNotice } from '@/components/LoadingState';
import { FontAwesome5, Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import React, {
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AppState,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import CoursePage from "@/components/CoursePage";
import { SfuVerificationBadge } from "@/components/SfuVerificationBadge";
import ScreenHeader from "../../components/ScreenHeader";

import { useAuth } from "@/context/AuthContext";
import { useSfuVerification } from "@/context/SfuVerificationContext";
import { useProfile } from "@/context/ProfileContext";
import { startDirectConversation } from "@/lib/messages";
import { getProfileAvatarSignedUrl } from "@/lib/avatars";
import { getCourseClassmates } from "@/lib/courses";
import { getCourseList, watchCourseDay } from "@/lib/courseList";
import type {
  CourseClassmate,
  MyCourse,
} from "@/types";


type DisplayClassmate = CourseClassmate & {
  avatarSignedUrl: string | null;
};

const COLORS = {
  primary: "#9B1C31",
  background: "#FFFFFF",
  cardWhite: "#FFFFFF",
  textDark: "#2B2525",
  mutedText: "#635C5C",
  border: "#EFE1E1",
  inactiveGray: "#A5AAB3",
  tagGray: "#F4F1F1",
  softPink: "#FBECEC",
  disabled: "#C8BFC1",
};


function formatYear(year: number | null) {
  if (!year) {
    return "Year not added";
  }

  const suffix =
    year === 1
      ? "st"
      : year === 2
        ? "nd"
        : year === 3
          ? "rd"
          : "th";

  return `${year}${suffix} year`;
}

function getInitials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
}

function getConnectionNote(
  classmate: DisplayClassmate
) {
  const sharedCount =
    classmate.sharedInterestCount;

  if (sharedCount > 0) {
    return `${sharedCount} shared ${
      sharedCount === 1 ? "interest" : "interests"
    }`;
  }

  return "Enrolled in this course with you";
}

export default function ClassmateMatchesScreen() {
  const { user } = useAuth();
  const { profile } = useProfile();
  const { isVerified, status } = useSfuVerification();
  const showProfiles = isVerified && !!user && profile?.id === user.id && profile.isDiscoverable === true;
  const params = useLocalSearchParams<{
    courseId?: string | string[];
  }>();

  const routeCourseId = Array.isArray(
    params.courseId
  )
    ? params.courseId[0] ?? ""
    : params.courseId ?? "";

  return <ClassmateMatchesContent key={`${user?.id}:${routeCourseId}:${showProfiles}`} viewerId={user?.id} routeCourseId={routeCourseId} showProfiles={showProfiles} verificationStatus={status} />;
}

function ClassmateMatchesContent({ viewerId, routeCourseId, showProfiles, verificationStatus }: {
  viewerId?: string; routeCourseId: string; showProfiles: boolean;
  verificationStatus: ReturnType<typeof useSfuVerification>["status"];
}) {
  const router = useRouter();
  const { profile } = useProfile();
  const canMessage = verificationStatus === "verified" && !!viewerId && profile?.id === viewerId && !!profile?.onboardingCompletedAt;
  const focused = useRef(false);
  const foreground = useRef(AppState.currentState === "active");
  const focusEpoch = useRef(0);
  const generation = useRef(0);
  const opening = useRef<object | null>(null);
  const [openingProfileId, setOpeningProfileId] = useState<string | null>(null);
  const [messageError, setMessageError] = useState<{ profileId: string; text: string } | null>(null);


  const [course, setCourse] =
    useState<MyCourse | null>(null);

  const [classmates, setClassmates] = useState<
    DisplayClassmate[]
  >([]);

  const [isLoading, setIsLoading] =
    useState(true);

  const [loadError, setLoadError] =
    useState<{ message: string; retry?: boolean } | null>(null);

  const loadClassmates = useCallback(
    async () => {
      if (!focused.current || !foreground.current) return;
      const ticket = ++generation.current;
      const isCurrent = () => focused.current && foreground.current && ticket === generation.current;
      if (!routeCourseId || !viewerId) {
        setCourse(null);
        setClassmates([]);
        setLoadError({ message: viewerId ? "No course was selected." : "Sign in to see your classmates." });
        setIsLoading(false);
        return;
      }

      setIsLoading(true);
      setLoadError(null);

      try {
        const myCourses = await getCourseList(viewerId);
        if (!isCurrent()) return;

        const selectedCourse =
          myCourses.find(
            (item) =>
              item.id === routeCourseId
          ) ?? null;

        if (selectedCourse?.list !== "current") {
          setCourse(null);
          setClassmates([]);

          setLoadError({ message: "Classmates are not available for this course. Choose a course under Current Term." });

          return;
        }

        setCourse(selectedCourse);

        const result =
          await getCourseClassmates(
            selectedCourse.id
          );
        if (!isCurrent()) return;

        const displayClassmates =
          await Promise.all(
            result.map(async (classmate) => {
              if (!showProfiles || !classmate.canViewProfile || !classmate.avatarPath) {
                return {
                  ...classmate,
                  avatarSignedUrl: null,
                };
              }

              try {
                const signedUrl =
                  await getProfileAvatarSignedUrl(
                    classmate.avatarPath
                  );

                return {
                  ...classmate,
                  avatarSignedUrl: signedUrl,
                };
              } catch {
                return {
                  ...classmate,
                  avatarSignedUrl: null,
                };
              }
            })
          );

        if (isCurrent()) setClassmates(displayClassmates);
      } catch (error) {
        if (!isCurrent()) return;

        setCourse(null);
        setClassmates([]);
        const unavailable = error && typeof error === "object" && "message" in error &&
          error.message === "Classmate discovery is unavailable for this course.";
        setLoadError(unavailable
          ? { message: "During the break, only students who joined by the final exam day and stayed enrolled can see classmates. Adding or rejoining after exams won’t unlock the list." }
          : { message: "We couldn't load classmates for this course. Please try again.", retry: true });
      } finally {
        if (isCurrent()) setIsLoading(false);
      }
    },
    [routeCourseId, viewerId, showProfiles]
  );

  useFocusEffect(useCallback(() => {
    focused.current = true;
    let stopWatching: (() => void) | undefined;
    const clearRoster = () => {
      ++focusEpoch.current; ++generation.current;
      setClassmates([]);
      setCourse(null);
      setMessageError(null);
      opening.current = null; setOpeningProfileId(null);
    };
    const refresh = () => {
      clearRoster();
      void loadClassmates();
    };
    const onAppState = (state: string) => {
      stopWatching?.();
      foreground.current = state === "active";
      if (foreground.current) {
        stopWatching = watchCourseDay(refresh);
        refresh();
      } else {
        stopWatching = undefined;
        clearRoster();
      }
    };
    onAppState(AppState.currentState);
    const subscription = AppState.addEventListener("change", onAppState);
    return () => {
      focused.current = false;
      subscription.remove();
      stopWatching?.();
      clearRoster();
    };
  }, [loadClassmates]));

  const visibleClassmates = useMemo(() => {
    return [...classmates].sort(
      (a, b) =>
        b.sharedInterestCount -
          a.sharedInterestCount ||
        (showProfiles && a.canViewProfile && b.canViewProfile ? a.displayName.localeCompare(b.displayName) : 0)
    );
  }, [classmates, showProfiles]);

  const openStudent = (
    profileId: string
  ) => {
    if (!showProfiles || !classmates.some(item => item.profileId === profileId && item.canViewProfile)
      || !focused.current || !foreground.current || isLoading || opening.current) return;
    router.push({
      pathname: "/students/[id]",
      params: {
        id: profileId,
      },
    } as any);
  };

  const duringBreak = course?.term.status === "past";
  const canContact = (item: DisplayClassmate) =>
    !duringBreak || (showProfiles && item.canViewProfile);

  const handleMessage = async (profileId: string) => {
    if (!canMessage || !viewerId || profileId.toLowerCase() === viewerId.toLowerCase()
      || !course || !classmates.some(item => item.profileId === profileId && canContact(item))
      || !focused.current || !foreground.current || opening.current || isLoading) return;
    const operation = {};
    const epoch = focusEpoch.current;
    opening.current = operation;
    setOpeningProfileId(profileId);
    setMessageError(null);
    try {
      const conversationId = await startDirectConversation(viewerId, profileId);
      if (focused.current && foreground.current && focusEpoch.current === epoch) {
        router.push({ pathname: "/messages/[id]", params: { id: conversationId } });
      }
    } catch {
      if (focused.current && foreground.current && focusEpoch.current === epoch) {
        setMessageError({ profileId, text: "Unable to open this chat. Check your connection and try again." });
      }
    } finally {
      if (opening.current === operation) { opening.current = null; setOpeningProfileId(null); }
    }
  };

  const emptyMessage = "No discoverable classmates are enrolled in this course yet.";

  return (
    <View style={styles.safeArea}>
      <CoursePage nativeID="clu-course-page-people" style={styles.screen}>
        <ScreenHeader rowID="clu-course-header-people">
          <Pressable
            style={styles.backRow}
            accessibilityRole="button"
            accessibilityLabel="Back from classmates"
            hitSlop={10}
            onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)/courses")}
          >
            <Ionicons
              name="arrow-back"
              size={24}
              color="#FFFFFF"
            />

            <Text style={styles.headerTitle}>
              Classmates
            </Text>
          </Pressable>

          <View />
        </ScreenHeader>

        {isLoading && visibleClassmates.length === 0 && !loadError ? (
          <ScrollView nativeID="clu-course-scroll-people" contentContainerStyle={styles.scrollContent}>
            <LoadingSkeleton variant="people" label="Loading classmates…" />
          </ScrollView>
        ) : loadError ? (
          <ScrollView nativeID="clu-course-scroll-people" contentContainerStyle={styles.stateContainer} accessibilityLiveRegion="polite">
            <Ionicons
              name="alert-circle-outline"
              size={56}
              color={COLORS.primary}
            />

            <Text style={styles.stateTitle}>
              {loadError.retry ? "Unable to load classmates" : "Classmates unavailable"}
            </Text>

            <Text style={styles.stateText}>
              {loadError.message}
            </Text>

            {loadError.retry && <Pressable
              style={styles.retryButton}
              accessibilityRole="button"
              accessibilityLabel="Retry loading classmates"
              onPress={() =>
                void loadClassmates()
              }
            >
              <Text
                style={styles.retryButtonText}
              >
                Try Again
              </Text>
            </Pressable>}
          </ScrollView>
        ) : (
          <ScrollView nativeID="clu-course-scroll-people"
            style={styles.scrollView}
            contentContainerStyle={
              styles.scrollContent
            }
            showsVerticalScrollIndicator={false}
          >
            <Text style={styles.pageTitle}>
              {course?.code ?? "Course"}{" "}
              Classmates
            </Text>

            <Text style={styles.subtitle}>
              {course
                ? `Find discoverable students enrolled with you in ${course.title}.`
                : "Find discoverable students enrolled with you."}
            </Text>

            <Text style={[styles.subtitle, { marginBottom: 16 }]}>Sorted by shared interests</Text>
            {verificationStatus !== "loading" && (!showProfiles || visibleClassmates.some(item => !item.canViewProfile)) && (
              <View style={styles.privacyNote}>
                <Text style={styles.privacyText}>{duringBreak
                  ? "During the break, you can message classmates here only if you’re SFU verified and you both share your profiles."
                  : verificationStatus === "verified"
                  ? "Your profile is hidden. You can see classmates’ interests, majors and years. Sending a direct message shares your names with each other."
                  : "You can see classmates’ interests, majors and years. Verify your SFU email to message classmates. Sharing your profile after verification also lets you see full profiles of classmates who share theirs."}</Text>
                <Pressable accessibilityRole="button" onPress={() => router.push(verificationStatus === "verified" ? "/profile/settings" : "/profile/verify-sfu")} style={styles.visibilityLink}>
                  <Text style={styles.visibilityLinkText}>{verificationStatus === "verified" ? "Edit profile visibility" : "Check SFU verification"}</Text>
                </Pressable>
              </View>
            )}
            {isLoading && <LoadingNotice label="Refreshing classmates…" />}

            {visibleClassmates.length === 0 ? (
              <View style={styles.emptyContainer}>
                <Ionicons
                  name="people-outline"
                  size={48}
                  color={COLORS.inactiveGray}
                />

                <Text style={styles.emptyTitle}>
                  No classmates found
                </Text>

                <Text style={styles.emptyText}>
                  {emptyMessage}
                </Text>
              </View>
            ) : (
              <View nativeID="clu-classmate-cards" style={styles.studentsList}>
                {visibleClassmates.map(
                  (item) => {
                    const identified = showProfiles && item.canViewProfile;
                    const showMessage = verificationStatus === "verified" && canContact(item) && item.profileId.toLowerCase() !== viewerId?.toLowerCase();
                    const displayName = identified ? item.displayName : "Classmate";
                    const interests = identified ? item.sharedInterests : item.interests;

                    const year = formatYear(
                      item.yearOfStudy
                    );

                    const major =
                      item.major ??
                      "Major not added";


                    const connectionNote =
                      getConnectionNote(item);

                    return (
                      <View
                        key={item.profileId}
                        style={
                          styles.studentCard
                        }
                      >
                        <View
                          style={
                            styles.cardTopRow
                          }
                        >
                          <View
                            style={
                              styles.avatarWrap
                            }
                          >
                            {identified && item.avatarSignedUrl ? (
                              <Image
                                source={{
                                  uri: item.avatarSignedUrl,
                                }}
                                style={
                                  styles.avatar
                                }
                              />
                            ) : (
                              <View
                                style={
                                  styles.avatarFallback
                                }
                              >
                                {identified
                                  ? <Text style={styles.avatarInitials}>{getInitials(displayName) || "S"}</Text>
                                  : <Ionicons name="person-outline" size={24} color={COLORS.primary} />}
                              </View>
                            )}
                          </View>

                          <View
                            style={
                              styles.studentInfo
                            }
                          >
                            <View style={styles.studentNameRow}>
                              <Text style={styles.studentName}>{displayName}</Text>
                              {identified && typeof item.isSfuVerified === "boolean" && (
                                <SfuVerificationBadge verified={item.isSfuVerified} compact />
                              )}
                            </View>

                            <Text
                              style={
                                styles.studentMeta
                              }
                            >
                              {major}, {year}
                            </Text>


                          </View>

                          {item.sharedInterestCount >
                            0 && (
                            <View
                              style={
                                styles.matchBadge
                              }
                            >
                              <FontAwesome5
                                name="star"
                                size={10}
                                color={
                                  COLORS.primary
                                }
                                solid
                              />

                              <Text
                                style={
                                  styles.matchBadgeText
                                }
                              >
                                {
                                  item.sharedInterestCount
                                }{" "}
                                shared
                              </Text>
                            </View>
                          )}
                        </View>

                        {interests.length > 0 ? (
                          <View
                            style={
                              styles.interestsRow
                            }
                          >
                            {interests.map(
                              (interest) => (
                                <View
                                  key={
                                    interest
                                  }
                                  style={
                                    styles.interestTag
                                  }
                                >
                                  <Text
                                    style={
                                      styles.interestText
                                    }
                                  >
                                    {
                                      interest
                                    }
                                  </Text>
                                </View>
                              )
                            )}
                          </View>
                        ) : (
                          <Text
                            style={
                              styles.noInterestsText
                            }
                          >
                            {identified ? "No shared interests yet." : "No interests listed yet."}
                          </Text>
                        )}

                        <View
                          style={styles.noteBox}
                        >
                          <FontAwesome5
                            name="graduation-cap"
                            size={12}
                            color={
                              COLORS.primary
                            }
                            solid
                          />

                          <Text
                            style={
                              styles.noteText
                            }
                          >
                            {connectionNote}
                          </Text>
                        </View>

                        {(identified || showMessage) && (
                          <View style={styles.actionRow}>
                            {identified && (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`View ${displayName}'s profile`}
                                style={styles.actionButton}
                                disabled={isLoading || !!openingProfileId}
                                accessibilityState={{ disabled: isLoading || !!openingProfileId }}
                                onPress={() => openStudent(item.profileId)}
                              >
                                <Text style={styles.viewProfileText}>View Profile</Text>
                              </Pressable>
                            )}
                            {identified && showMessage && <View style={styles.actionDivider} />}
                            {showMessage && (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={identified ? `Message ${displayName}` : "Message classmate"}
                                disabled={isLoading || !canMessage || !!openingProfileId}
                                accessibilityState={{ disabled: isLoading || !canMessage || !!openingProfileId, busy: openingProfileId === item.profileId }}
                                onPress={() => { void handleMessage(item.profileId); }}
                                style={styles.actionButton}
                              >
                                <Text style={[
                                  styles.messageText,
                                  (isLoading || !canMessage || !!openingProfileId) && styles.messageDisabledText,
                                ]}>
                                  {openingProfileId === item.profileId ? "Opening chat…"
                                    : messageError?.profileId === item.profileId ? "Retry Message" : "Message"}
                                </Text>
                              </Pressable>
                            )}
                          </View>
                        )}
                        {messageError?.profileId === item.profileId && <Text accessibilityRole="alert" style={styles.messageError}>{messageError.text}</Text>}
                      </View>
                    );
                  }
                )}
              </View>
            )}
          </ScrollView>
        )}
      </CoursePage>
    </View>
  );
}

const styles = StyleSheet.create({
  privacyNote: { paddingHorizontal: 16, paddingTop: 12, marginBottom: 16, borderRadius: 12, backgroundColor: COLORS.softPink },
  privacyText: { fontSize: 14, lineHeight: 21, color: COLORS.textDark },
  visibilityLink: { alignSelf: "flex-start", minHeight: 44, justifyContent: "center" },
  visibilityLinkText: { color: COLORS.primary, fontWeight: "700", fontSize: 14 },
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
  },

  screen: {
    flex: 1,
    backgroundColor: COLORS.background,
  },

  backRow: {
    minHeight: 48,
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },

  headerTitle: {
    flexShrink: 1,
    fontSize: 19,
    fontWeight: "900",
    color: "#FFFFFF",
  },

  scrollView: {
    flex: 1,
  },

  scrollContent: {
    paddingHorizontal: 20,
    paddingTop: 28,
    paddingBottom: 32,
  },

  pageTitle: {
    fontSize: 24,
    fontWeight: "900",
    color: COLORS.textDark,
    marginBottom: 6,
  },

  subtitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
    color: COLORS.mutedText,
    marginBottom: 21,
  },






  studentsList: {
    gap: 17,
  },

  studentCard: {
    borderRadius: 13,
    backgroundColor: COLORS.cardWhite,
    borderWidth: 1,
    borderColor: "#F1E6E6",
    overflow: "hidden",
    paddingTop: 18,
    shadowColor: "#000",
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 2,
  },

  cardTopRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    alignItems: "center",
    paddingHorizontal: 18,
  },

  avatarWrap: {
    width: 72,
    height: 72,
  },

  avatar: {
    width: 72,
    height: 72,
    borderRadius: 13,
    backgroundColor: COLORS.softPink,
  },

  avatarFallback: {
    width: 72,
    height: 72,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.softPink,
  },

  avatarInitials: {
    fontSize: 22,
    fontWeight: "900",
    color: COLORS.primary,
  },

  studentInfo: {
    flexGrow: 1,
    flexBasis: 160,
    minWidth: 0,
  },

  studentNameRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  studentName: {
    flexShrink: 1,
    fontSize: 21,
    fontWeight: "900",
    color: COLORS.textDark,
  },

  studentMeta: {
    marginTop: 2,
    fontSize: 13,
    fontWeight: "600",
    color: "#6F6A6A",
  },



  matchBadge: {
    minWidth: 70,
    maxWidth: "100%",
    paddingVertical: 8,
    minHeight: 45,
    borderRadius: 20,
    backgroundColor: "#FFDDE2",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },

  matchBadgeText: {
    marginTop: 2,
    fontSize: 11,
    lineHeight: 13,
    fontWeight: "900",
    color: COLORS.primary,
    textAlign: "center",
  },

  interestsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    paddingHorizontal: 18,
    marginTop: 15,
    gap: 8,
  },

  interestTag: {
    maxWidth: "100%",
    backgroundColor: COLORS.tagGray,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },

  interestText: {
    fontSize: 12,
    fontWeight: "800",
    color: "#676060",
  },

  noInterestsText: {
    paddingHorizontal: 18,
    marginTop: 15,
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.mutedText,
  },

  noteBox: {
    marginHorizontal: 18,
    marginTop: 13,
    borderRadius: 7,
    backgroundColor: COLORS.softPink,
    paddingHorizontal: 11,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
  },

  noteText: {
    flex: 1,
    marginLeft: 8,
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.mutedText,
  },

  actionRow: {
    marginTop: 16,
    minHeight: 55,
    borderTopWidth: 1,
    borderTopColor: "#F0EAEA",
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
  },

  actionButton: {
    flexGrow: 1,
    flexBasis: 140,
    minHeight: 55,
    paddingVertical: 12,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
  },

  actionDivider: {
    display: "none",
    backgroundColor: "#F0EAEA",
  },

  viewProfileText: {
    textAlign: "center",
    fontSize: 15,
    fontWeight: "800",
    color: "#6E6262",
  },

  messageText: {
    fontSize: 14,
    fontWeight: "800",
    color: COLORS.primary,
    textAlign: "center",
  },

  messageDisabledText: {
    color: COLORS.disabled,
  },

  messageError: {
    paddingHorizontal: 18,
    paddingBottom: 14,
    color: COLORS.primary,
    fontSize: 14,
    lineHeight: 20,
  },

  stateContainer: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
    paddingVertical: 28,
  },

  stateTitle: {
    marginTop: 14,
    fontSize: 22,
    fontWeight: "900",
    color: COLORS.textDark,
    textAlign: "center",
  },

  stateText: {
    marginTop: 10,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
    color: COLORS.mutedText,
    textAlign: "center",
  },

  retryButton: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 18,
    paddingHorizontal: 22,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: COLORS.primary,
  },

  retryButtonText: {
    fontSize: 14,
    fontWeight: "800",
    color: "#FFFFFF",
  },

  emptyContainer: {
    alignItems: "center",
    paddingHorizontal: 24,
    paddingVertical: 48,
  },

  emptyTitle: {
    textAlign: "center",
    marginTop: 12,
    fontSize: 18,
    fontWeight: "900",
    color: COLORS.textDark,
  },

  emptyText: {
    marginTop: 7,
    fontSize: 13,
    lineHeight: 19,
    fontWeight: "600",
    color: COLORS.mutedText,
    textAlign: "center",
  },
});
