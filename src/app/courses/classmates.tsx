import { LoadingSkeleton, LoadingNotice } from '@/components/LoadingState';
import { FontAwesome5, Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import React, {
  useCallback,
  useRef,
  useState,
} from "react";
import {
  AppState,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  TextInput,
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
import { findSentClassmateConversation, sendMessage, startDirectConversation } from "@/lib/messages";
import { getProfileAvatarSignedUrl } from "@/lib/avatars";
import { privateDrafts } from "@/lib/privateDrafts";
import { getCourseClassmates, type ClassmateCard } from "@/lib/courses";
import { getCourseList, watchCourseDay } from "@/lib/courseList";
import type {
  MyCourse,
} from "@/types";


type DisplayClassmate = ClassmateCard & {
  avatarSignedUrl: string | null;
};

const UNCONFIRMED_INTRODUCTION = "Couldn’t confirm delivery. Retry this message to check.";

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
  const { user, draftSessionId } = useAuth();
  const { profile } = useProfile();
  const { isVerified, status } = useSfuVerification();
  const params = useLocalSearchParams<{
    courseId?: string | string[];
  }>();

  const routeCourseId = Array.isArray(
    params.courseId
  )
    ? params.courseId[0] ?? ""
    : params.courseId ?? "";

  const viewerId = user?.id;
  const showProfiles = isVerified && !!viewerId && profile?.id === viewerId && profile.isDiscoverable === true;
  return <ClassmateMatchesContent key={`${viewerId}:${draftSessionId}:${routeCourseId}:${showProfiles}:${status}`}
    viewerId={viewerId} routeCourseId={routeCourseId} showProfiles={showProfiles} verificationStatus={status} />;
}

function ClassmateMatchesContent({ viewerId, routeCourseId, showProfiles, verificationStatus }: {
  viewerId?: string;
  routeCourseId: string;
  showProfiles: boolean;
  verificationStatus: ReturnType<typeof useSfuVerification>["status"];
}) {
  const pendingIntroductions = viewerId ? privateDrafts.introductionsFor(viewerId, routeCourseId) : null;
  const router = useRouter();
  const { profile } = useProfile();
  const canMessage = verificationStatus === "verified" && !!viewerId && profile?.id === viewerId && !!profile?.onboardingCompletedAt;
  const focused = useRef(false);
  const foreground = useRef(AppState.currentState === "active");
  const focusEpoch = useRef(0);
  const generation = useRef(0);
  const opening = useRef<object | null>(null);
  const [openingProfileId, setOpeningProfileId] = useState<string | null>(null);
  const [introduction, setIntroduction] = useState<{
    profileId: string; body: string; epoch: number; clientMessageId?: string; error?: string;
  } | null>(null);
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
          await getCourseClassmates(selectedCourse.id, true);
        if (!isCurrent()) return;

        const displayClassmates = await Promise.all(result.map(async classmate => {
          const avatarSignedUrl = classmate.profileId && showProfiles && classmate.canViewProfile && classmate.avatarPath
            ? await getProfileAvatarSignedUrl(classmate.avatarPath).catch(() => null)
            : null;
          return { ...classmate, avatarSignedUrl };
        }));
        if (!isCurrent()) return;
        displayClassmates.sort((a, b) =>
          b.sharedInterestCount - a.sharedInterestCount ||
          (showProfiles && a.canViewProfile && b.canViewProfile ? a.displayName.localeCompare(b.displayName) : 0)
        );
        setClassmates(displayClassmates);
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
      setIntroduction(null);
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
    !!item.profileId && (!duringBreak || (showProfiles && item.canViewProfile));

  const handleMessage = async (profileId: string) => {
    const peer = classmates.find(item => item.profileId === profileId);
    if (!canMessage || !viewerId || profileId.toLowerCase() === viewerId.toLowerCase()
      || !course || !peer || !canContact(peer) || introduction
      || !focused.current || !foreground.current || opening.current || isLoading) return;
    const operation = {};
    const epoch = focusEpoch.current;
    opening.current = operation;
    setOpeningProfileId(profileId);
    setMessageError(null);
    try {
      const pending = pendingIntroductions?.get(profileId);
      let conversationId: string | null;
      if (pending) {
        // Sharing may have changed. An existing chat alone can't confirm this send.
        conversationId = await findSentClassmateConversation(viewerId, profileId, pending.clientMessageId);
      } else {
        conversationId = showProfiles && peer.canViewProfile
          ? await startDirectConversation(viewerId, profileId)
          : await findSentClassmateConversation(viewerId, profileId);
      }
      if (!focused.current || !foreground.current || focusEpoch.current !== epoch) return;
      if (pendingIntroductions?.get(profileId) !== pending) return;
      if (!conversationId) {
        if (!pendingIntroductions) throw new Error("Your draft session has ended.");
        setIntroduction(pending
          ? { profileId, epoch, body: pending.body, clientMessageId: pending.clientMessageId, error: UNCONFIRMED_INTRODUCTION }
          : { profileId, body: "", epoch });
        return;
      }
      if (pending) pendingIntroductions?.delete(profileId);
      router.push({ pathname: "/messages/[id]", params: { id: conversationId } });
    } catch {
      if (focused.current && foreground.current && focusEpoch.current === epoch) {
        setMessageError({ profileId, text: "Unable to open this chat. Check your connection and try again." });
      }
    } finally {
      if (opening.current === operation) { opening.current = null; setOpeningProfileId(null); }
    }
  };

  const closeIntroduction = () => {
    if (opening.current || !introduction || introduction.epoch !== focusEpoch.current) return;
    // Closing clears unsent text, but a dispatched send can still commit. Keep its retry ID.
    ++focusEpoch.current;
    setIntroduction(null);
  };

  const body = introduction?.body.trim() ?? "";
  const bodyError = body.includes("\u0000") ? "Your message contains an unsupported character. Try retyping it."
    : Array.from(body).length > 4000 ? "Keep your message within 4,000 characters." : "";
  const validBody = !bodyError && /[^\s\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f]/.test(body);
  const sendIntroduction = async () => {
    if (!canMessage || !viewerId || !course || !introduction || !validBody || !pendingIntroductions || opening.current) return;
    const { profileId, epoch } = introduction;
    const current = () => focused.current && foreground.current && focusEpoch.current === epoch;
    if (!current()) return;
    const operation = {};
    opening.current = operation;
    setOpeningProfileId(profileId);
    const openDelivered = (conversationId: string) => {
      pendingIntroductions.delete(profileId);
      setIntroduction(null);
      router.push({ pathname: "/messages/[id]", params: { id: conversationId } });
    };
    let clientMessageId = introduction.clientMessageId;
    try {
      if (clientMessageId) {
        // The original send may have succeeded before the classmate left.
        const delivered = await findSentClassmateConversation(viewerId, profileId, clientMessageId);
        if (!current()) return;
        if (delivered) return openDelivered(delivered);
      }
      // A previously opened request thread can outlive a class enrollment.
      // Recheck this card before creating or reusing the pair.
      const roster = await getCourseClassmates(course.id, true);
      if (!current()) return;
      if (!roster.some(row => row.profileId === profileId)) {
        setIntroduction(null);
        setMessageError({ profileId, text: "This classmate is no longer available." });
        return;
      }
      const conversationId = await startDirectConversation(viewerId, profileId);
      if (!current()) return;
      clientMessageId ??= globalThis.crypto.randomUUID();
      pendingIntroductions.set(profileId, { clientMessageId, body });
      await sendMessage(viewerId, { conversationId, clientMessageId, body });
      if (!current()) return;
      openDelivered(conversationId);
    } catch {
      // A dropped response may already have committed. Retry only the same
      // text and client ID so that confirmation never creates a second send.
      if (current()) setIntroduction({ ...introduction, clientMessageId, error: clientMessageId
        ? UNCONFIRMED_INTRODUCTION
        : "Couldn’t start the chat. Check your connection and try again." });
    } finally {
      if (opening.current === operation) { opening.current = null; setOpeningProfileId(null); }
    }
  };

  const emptyMessage = "No other classmates are available in this course yet.";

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

        {isLoading && classmates.length === 0 && !loadError ? (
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
                ? `Find students enrolled with you in ${course.title}.`
                : "Find students enrolled with you."}
            </Text>

            <Text style={[styles.subtitle, { marginBottom: 16 }]}>Sorted by shared interests</Text>
            {verificationStatus !== "loading" && (!showProfiles || classmates.some(item => !item.canViewProfile)) && (
              <View style={styles.privacyNote}>
                <Text style={styles.privacyText}>{showProfiles
                  ? "Classmates with hidden profiles show only their major and year."
                  : duringBreak
                  ? "During the break, you can message classmates here only if you’re SFU verified and you both share your profiles."
                  : verificationStatus === "verified"
                  ? "Your card shows only your major and year. Sending a direct message shares your names with each other."
                  : "Verify your SFU email to message classmates. You can see full profiles when you both share yours."}</Text>
                <Pressable accessibilityRole="button" onPress={() => router.push(verificationStatus === "verified" ? "/profile/settings" : "/profile/verify-sfu")} style={styles.visibilityLink}>
                  <Text style={styles.visibilityLinkText}>{verificationStatus === "verified" ? "Edit profile visibility" : "Check SFU verification"}</Text>
                </Pressable>
              </View>
            )}
            {isLoading && <LoadingNotice label="Refreshing classmates…" />}

            {classmates.length === 0 ? (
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
                {classmates.map(
                  (item, index) => {
                    const { profileId } = item;
                    const identified = !!profileId && showProfiles && item.canViewProfile;
                    const showMessage = !!profileId && verificationStatus === "verified" && canContact(item) &&
                      profileId.toLowerCase() !== viewerId?.toLowerCase();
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
                        key={profileId ?? `anonymous-${index}`}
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

                        {!profileId ? null : interests.length > 0 ? (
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
                          style={[styles.noteBox, !identified && !showMessage && styles.noteWithoutActions]}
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
                                onPress={() => openStudent(profileId)}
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
                                onPress={() => { void handleMessage(profileId); }}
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
      {introduction && canMessage && (
        <Modal visible transparent animationType="slide" onRequestClose={closeIntroduction}
          accessibilityLabel="Message classmate">
          <KeyboardAvoidingView style={styles.overlay}
            behavior={Platform.OS === "ios" ? "padding" : Platform.OS === "android" ? "height" : undefined}>
            <View accessibilityViewIsModal style={styles.sheet}>
              <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.compose}>
                <Text accessibilityRole="header" style={styles.composeTitle}>Message classmate</Text>
                <Text style={styles.privacyText}>Once you send a message, you’ll both see each other’s names. Your profile stays hidden.</Text>
                <TextInput multiline autoFocus accessibilityLabel="First message" placeholder="Write a message"
                  placeholderTextColor={COLORS.mutedText} style={styles.input}
                  value={introduction.body} editable={!openingProfileId && !introduction.clientMessageId}
                  onChangeText={text => setIntroduction(previous => previous && !previous.clientMessageId
                    ? { ...previous, body: text, error: undefined } : previous)} />
                {!!bodyError && <Text accessibilityRole="alert" style={styles.messageError}>{bodyError}</Text>}
                {introduction.error && <Text accessibilityRole="alert" style={styles.messageError}>{introduction.error}</Text>}
                <View style={styles.composeActions}>
                  <Pressable accessibilityRole="button" disabled={!!openingProfileId} style={styles.cancel}
                    onPress={closeIntroduction}><Text style={styles.messageText}>Cancel</Text></Pressable>
                  <Pressable accessibilityRole="button" disabled={!validBody || !!openingProfileId}
                    style={[styles.send, (!validBody || !!openingProfileId) && styles.inactive]}
                    onPress={() => { void sendIntroduction(); }}>
                    <Text style={styles.sendLabel}>{openingProfileId ? "Sending…" : introduction.clientMessageId ? "Retry" : "Send"}</Text>
                  </Pressable>
                </View>
              </ScrollView>
            </View>
          </KeyboardAvoidingView>
        </Modal>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: "flex-end", alignItems: "center", backgroundColor: "rgba(43,37,37,0.42)" },
  sheet: { backgroundColor: COLORS.cardWhite, borderTopLeftRadius: 22, borderTopRightRadius: 22, width: "100%", maxWidth: 520, maxHeight: "95%" },
  compose: { padding: 22, paddingBottom: 36, gap: 14 },
  composeTitle: { color: COLORS.textDark, fontSize: 20, fontWeight: "800" },
  input: { color: COLORS.textDark, backgroundColor: COLORS.inactiveGray, borderColor: COLORS.border, borderWidth: 1,
    borderRadius: 14, fontSize: 16, lineHeight: 22, padding: 14, minHeight: 84, maxHeight: 150, textAlignVertical: "top" },
  composeActions: { flexDirection: "row", alignItems: "center", gap: 12 },
  cancel: { minHeight: 48, justifyContent: "center", paddingHorizontal: 16 },
  send: { backgroundColor: COLORS.primary, flex: 1, minHeight: 48, borderRadius: 14, justifyContent: "center", alignItems: "center" },
  sendLabel: { color: COLORS.background, fontWeight: "800", fontSize: 16 },
  inactive: { opacity: 0.45 },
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

  noteWithoutActions: { marginBottom: 18 },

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
