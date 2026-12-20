import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect } from "@react-navigation/native";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { LoadingNotice, LoadingSkeleton } from "@/components/LoadingState";
import CoursePage from "@/components/CoursePage";
import ScreenHeader from "../../components/ScreenHeader";
import { useAuth } from "@/context/AuthContext";
import { searchReviewCourses, type ReviewCourse } from "@/lib/courseReviewDirectory";
import { deleteCourseReview, getMyUnlistedReviews, type UnlistedReview } from "@/lib/courseReviews";

export default function ReviewDirectoryRoute() {
  const { user } = useAuth();
  return user ? <ReviewDirectory key={user.id} userId={user.id} /> : null;
}

// Keep legacy reviews out of search results, including for their author.
function useUnlistedReviews(userId: string) {
  const [rows, setRows] = useState<UnlistedReview[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = useRef(0);
  const running = useRef(false);
  const deletion = useRef<Promise<void> | null>(null);

  const run = useCallback(async (action: "list" | "delete", id: string | null) => {
    if (running.current) return;
    const ticket = ++current.current;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      if (action === "delete" && id) {
        const removing = deleteCourseReview(id, userId);
        deletion.current = removing.then(() => undefined, () => undefined);
        try {
          await removing;
        } finally {
          deletion.current = null;
        }
        if (current.current !== ticket) return;
        setRows(previous => previous.filter(item => item.id !== id));
        setConfirm(null);
      } else {
        // A blur invalidates the old UI ticket, but its deletion may still commit.
        if (deletion.current) await deletion.current;
        if (current.current !== ticket) return;
        const page = await getMyUnlistedReviews(userId, id);
        if (current.current !== ticket) return;
        setRows(previous => id ? [...previous, ...page.reviews] : page.reviews);
        setNext(page.nextId);
      }
    } catch {
      if (current.current !== ticket) return;
      setError(action === "delete" ? "Couldn’t confirm deletion. Try again."
        : "Couldn’t load your unlisted reviews.");
    } finally {
      if (current.current === ticket) {
        running.current = false;
        setBusy(false);
      }
    }
  }, [userId]);

  useFocusEffect(useCallback(() => {
    void run("list", null);
    return () => {
      current.current++;
      running.current = false;
      setRows([]);
      setNext(null);
      setConfirm(null);
      setError("");
    };
  }, [run]));

  if (!rows.length && !next && !error) return null;
  return <View style={styles.feedback}>
    <Text accessibilityRole="header" style={styles.code}>Your unlisted reviews</Text>
    <Text style={styles.title}>These courses aren’t in the catalog. Only you can see this list.</Text>
    {rows.map(row => <View key={row.id} style={styles.review}>
      <Text style={styles.code}>{row.code} · {row.term}</Text>
      {confirm === row.id ? <>
        <Text style={styles.title}>{row.hidden ? "Remove this hidden review from your list? Moderators keep the original."
          : "Delete this review permanently?"}</Text>
        {error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
        <View style={styles.choices}>
          <Pressable accessibilityRole="button" disabled={busy} style={styles.action}
            onPress={() => { setConfirm(null); setError(""); }}><Text style={styles.actionText}>Cancel</Text></Pressable>
          <Pressable accessibilityRole="button" disabled={busy} style={styles.action}
            onPress={() => void run("delete", row.id)}><Text style={styles.actionText}>{busy ? "Deleting…" : "Delete review"}</Text></Pressable>
        </View>
      </> : <Pressable accessibilityRole="button" accessibilityLabel={`Delete your ${row.code} ${row.term} review`}
        disabled={busy || !!confirm} style={styles.action} onPress={() => { setConfirm(row.id); setError(""); }}>
        <Text style={styles.actionText}>Delete</Text>
      </Pressable>}
    </View>)}
    {!confirm && !!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
    {!confirm && !!(next || error) && <Pressable accessibilityRole="button" style={styles.action} disabled={busy}
      onPress={() => void run("list", next)}><Text style={styles.actionText}>{busy ? "Loading…" : error
        ? "Retry unlisted reviews" : "Show more unlisted reviews"}</Text></Pressable>}
  </View>;
}

function ReviewDirectory({ userId }: { userId: string }) {
  const router = useRouter();
  const unlisted = useUnlistedReviews(userId);
  const insets = useSafeAreaInsets();
  const list = useRef<FlatList<ReviewCourse>>(null);
  const ticket = useRef(0);
  const inFlight = useRef(false);
  const [query, setQuery] = useState("");
  const [courses, setCourses] = useState<ReviewCourse[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const fetchPage = useCallback(async (after: string | null) => {
    if (inFlight.current) return;
    const request = ++ticket.current;
    inFlight.current = true;
    setFailed(false);
    setLoading(true);
    try {
      const page = await searchReviewCourses(query, after);
      if (request !== ticket.current) return;
      setCourses(previous => after ? [...previous, ...page.courses] : page.courses);
      setCursor(page.nextCode);
    } catch {
      if (request === ticket.current) setFailed(true);
    } finally {
      if (request === ticket.current) {
        inFlight.current = false;
        setLoading(false);
      }
    }
  }, [query]);

  const cancelSearch = useCallback(() => {
    ticket.current++;
    inFlight.current = false;
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => { void fetchPage(null); }, query ? 250 : 0);
    return () => {
      clearTimeout(timer);
      cancelSearch();
    };
  }, [cancelSearch, fetchPage, query]);

  function changeQuery(value: string) {
    if (value === query) return;
    cancelSearch();
    setCourses([]);
    setCursor(null);
    setLoading(true);
    setFailed(false);
    setQuery(value);
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }

  return <CoursePage nativeID="clu-course-page-directory" style={styles.screen}>
    <ScreenHeader rowID="clu-course-header-directory">
      <Pressable accessibilityRole="button" accessibilityLabel="Back"
        onPress={() => router.canGoBack() ? router.back() : router.replace("/(tabs)")} style={styles.back}>
        <Ionicons name="arrow-back" size={24} color="#FFFFFF" />
      </Pressable>
      <Text accessibilityRole="header" style={styles.heading}>Course reviews</Text>
    </ScreenHeader>
    <View nativeID="clu-directory-body" style={styles.body}>
      <View nativeID="clu-directory-search" style={styles.searchArea}>
        <Text style={styles.hint}>Read reviews from any term or share your experience with a course you took.</Text>
        <View nativeID="clu-directory-query" style={styles.searchBox}>
          <Ionicons name="search" size={20} color="#635C5C" />
          <TextInput style={styles.input} value={query} onChangeText={changeQuery}
            placeholder="Course code or title" placeholderTextColor="#635C5C" accessibilityLabel="Search by course code or title"
            maxLength={80} autoCorrect={false} autoCapitalize="none" returnKeyType="search" />
          {query.length > 0 && <Pressable accessibilityRole="button" accessibilityLabel="Clear search"
            style={styles.clear} onPress={() => changeQuery("")}>
            <Ionicons name="close-circle" size={20} color="#635C5C" />
          </Pressable>}
        </View>
      </View>
      <FlatList nativeID="clu-directory-results" ref={list} data={courses} keyExtractor={course => course.course_code}
        ListHeaderComponent={query.trim() ? null : unlisted}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        contentContainerStyle={[styles.results, { paddingBottom: insets.bottom + 24 }]}
        renderItem={({ item }) => <Pressable accessibilityRole="button"
          accessibilityLabel={item.title === item.course_code ? item.course_code : `${item.course_code}, ${item.title}`}
          accessibilityHint="Opens course reviews" style={styles.row}
          onPress={() => router.push({ pathname: "/courses/reviews", params: { code: item.course_code } })}>
          <View style={styles.course}>
            <Text style={styles.code}>{item.course_code}</Text>
            {item.title !== item.course_code && <Text style={styles.title}>{item.title}</Text>}
          </View>
          <Ionicons name="chevron-forward" size={18} color="#9B1C31" />
        </Pressable>}
        ListEmptyComponent={loading ? <LoadingSkeleton variant="courses" label="Loading courses for review…" /> :
          failed ? null : <View style={styles.feedback} accessibilityLiveRegion="polite">
            <Text style={styles.code}>{query.trim() ? "Course not found" : "No courses available"}</Text>
            {!!query.trim() && <Text style={styles.title}>Check the course code or try part of the title.</Text>}
          </View>}
        ListFooterComponent={<>
          {loading && courses.length > 0 && <LoadingNotice label="Loading more courses…" />}
          {failed && <Text accessibilityLiveRegion="polite" style={styles.error}>Course search couldn’t load. Try again.</Text>}
          {!loading && (failed || cursor) && <Pressable style={styles.action} accessibilityRole="button"
            onPress={() => void fetchPage(cursor)}><Text style={styles.actionText}>{failed ? "Try again" : "Show more courses"}</Text></Pressable>}
        </>} />
    </View>
  </CoursePage>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#FFFFFF" },
  back: { width: 48, minHeight: 48, justifyContent: "center" },
  heading: { flex: 1, color: "#FFFFFF", fontSize: 20, fontWeight: "900" },
  body: { flex: 1 },
  searchArea: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 8, gap: 12 },
  hint: { color: "#635C5C", fontSize: 15, lineHeight: 22 },
  searchBox: { flexDirection: "row", alignItems: "center", minHeight: 52, paddingLeft: 14,
    borderColor: "#ECE3E3", borderWidth: 1, borderRadius: 13, gap: 8 },
  input: { flex: 1, minWidth: 0, color: "#2B2525", fontSize: 16, paddingVertical: 12, paddingRight: 8 },
  clear: { minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center" },
  results: { paddingHorizontal: 20 },
  row: { flexDirection: "row", alignItems: "center", minHeight: 56, gap: 12, paddingVertical: 14,
    borderBottomWidth: 1, borderBottomColor: "#ECE3E3" },
  course: { flex: 1, gap: 3 },
  review: { paddingTop: 10, gap: 6, borderBottomWidth: 1, borderBottomColor: "#ECE3E3" },
  choices: { flexDirection: "row", flexWrap: "wrap", columnGap: 24 },
  code: { color: "#2B2525", fontSize: 17, fontWeight: "700" },
  title: { color: "#635C5C", fontSize: 15, lineHeight: 21 },
  feedback: { paddingTop: 20, gap: 6 },
  action: { alignSelf: "flex-start", minHeight: 48, justifyContent: "center", paddingVertical: 10 },
  actionText: { color: "#9B1C31", fontSize: 15, fontWeight: "700" },
  error: { color: "#9B1C31", fontSize: 15, paddingTop: 16 },
});
