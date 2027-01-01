import { serverNow } from '../../lib/serverClock';
import { useRouter } from 'expo-router';
import type { Href } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import ModerationRegion from '../../components/ModerationRegion';
import { ModerationButton, ModerationFrame, ModerationGate, moderationStyles as styles } from '../../components/ModerationShell';
import { useAuth } from '../../context/AuthContext';
import { listAdminStudents, STUDENT_PAGE_SIZE } from '../../lib/directModeration';
import type { StudentSummary } from '../../lib/directModeration';
import { moderationAccessLost } from '../../lib/moderation';

export default function StudentProfilesScreen() {
  const { user } = useAuth();
  if (!user) return null;
  return <ModerationFrame title="Student profiles">
    <DirectoryForAccount key={user.id} userId={user.id} />
  </ModerationFrame>;
}

type Page = { search: string; cursors: string[] };
function DirectoryForAccount({ userId }: { userId: string }) {
  // Keep just the navigation state while the gate rechecks access on Back.
  // Rows and in-flight reads belong exclusively to the authorized child.
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<Page>({ search: '', cursors: [] });
  return <ModerationGate userId={userId} adminOnly>
    {invalidate => <StudentDirectory userId={userId} invalidate={invalidate}
      query={query} setQuery={setQuery} page={page} setPage={setPage} />}
  </ModerationGate>;
}

function StudentDirectory({ userId, invalidate, query, setQuery, page, setPage }: {
  userId: string; invalidate(): void; query: string; setQuery(value: string): void; page: Page; setPage(value: Page): void;
}) {
  const router = useRouter();
  const scroll = useRef<ScrollView>(null);
  const [rows, setRows] = useState<StudentSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const { search, cursors } = page;
  const previous = cursors.length > 0;
  const open = (next: Page) => {
    setRows(null);
    setFailed(false);
    setPage(next);
    scroll.current?.scrollTo({ y: 0, animated: false });
  };
  const submit = () => open({ search: query.trim(), cursors: [] });
  useEffect(() => {
    let active = true;
    const after = page.cursors[page.cursors.length - 1] ?? null;
    void listAdminStudents(userId, page.search, after).then(data => {
      if (active) setRows(data);
    }).catch(cause => {
      if (!active) return;
      if (moderationAccessLost(cause)) invalidate();
      else setFailed(true);
    });
    return () => { active = false; };
  }, [page, userId, invalidate]);

  return <ScrollView ref={scroll} nativeID="clu-mod-scroll-students" contentContainerStyle={styles.content}
    keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
    <ModerationRegion area="context">
      <Text style={styles.heading}>Find a student</Text>
      <Text style={styles.body}>Review profile content, including hidden profiles, for safety concerns. Only admins have this access.</Text>
      <TextInput style={[styles.input, local.search]} accessibilityLabel="Search by display name"
        placeholder="Search by display name" placeholderTextColor="#635C5C" value={query}
        autoCorrect={false} autoComplete="off" maxLength={80} returnKeyType="search"
        onChangeText={setQuery} onSubmitEditing={submit} />
      <View style={styles.row}>
        <ModerationButton primary title={query.trim() || search ? 'Search' : 'Refresh'} onPress={submit} />
        {!!(query || search) && <ModerationButton title="Clear" onPress={() => {
          setQuery(''); open({ search: '', cursors: [] });
        }} />}
      </View>
    </ModerationRegion>
    <ModerationRegion area="records">
      <Text accessibilityRole="header" style={styles.subheading}>{search ? `Results for “${search}”` : 'All students'}</Text>
      {failed ? <View style={styles.notice}>
        <Text accessibilityLiveRegion="polite" style={styles.error}>Unable to load student profiles. Check your connection and retry.</Text>
        <ModerationButton title="Retry" onPress={() => open({ ...page })} />
      </View> : !rows ? <ActivityIndicator accessibilityLabel="Loading student profiles" color="#9B1C31" />
        : !rows.length ? <Text accessibilityLiveRegion="polite" style={styles.body}>
          {previous ? 'No more students.' : 'No students found.'}
        </Text> : rows.map(student => {
          const until = student.suspendedUntil;
          const shortId = student.profileId.slice(0, 8);
          return <Pressable key={student.profileId} accessibilityRole="button" testID="admin-student-row"
            accessibilityHint="Open student profile for review" style={({ pressed }) => [styles.card, local.card, pressed && styles.selected]}
            onPress={() => router.push({ pathname: '/moderation/direct',
              params: { targetType: 'student', targetId: student.profileId } } as Href)}>
            <View style={local.title}>
              <Text style={[styles.subheading, local.name]}>{student.displayName}</Text>
              <Text style={styles.small}>#{shortId}</Text>
            </View>
            <Text style={styles.body}>{student.major || 'Major not listed'} · {student.isDiscoverable ? 'Visible' : 'Hidden'}</Text>
            {until && Date.parse(until) > serverNow() && <Text style={styles.error}>Suspended until {new Date(until).toLocaleString(undefined, { timeZone: 'America/Vancouver', timeZoneName: 'short' })}</Text>}
            <View style={local.title}>
              <Text style={styles.small}>{student.warningCount} {student.warningCount === 1 ? 'warning' : 'warnings'}</Text>
              <Text style={styles.buttonText}>Review profile ›</Text>
            </View>
          </Pressable>;
        })}
      {(rows || (failed && previous)) && <View style={styles.row}>
        {previous && <ModerationButton title="Previous" onPress={() => open({ search, cursors: cursors.slice(0, -1) })} />}
        {rows && rows.length === STUDENT_PAGE_SIZE && <ModerationButton title="Next" onPress={() =>
          open({ search, cursors: [...cursors, rows[rows.length - 1].profileId] })} />}
      </View>}
    </ModerationRegion>
  </ScrollView>;
}

const local = StyleSheet.create({
  search: { minHeight: 48, textAlignVertical: 'center' },
  card: { backgroundColor: '#FFFFFF', gap: 6, alignSelf: 'stretch' },
  title: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', alignItems: 'center' },
  name: { flexShrink: 1 },
});
