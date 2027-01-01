import { Ionicons } from '@expo/vector-icons';
import { Redirect, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import ScreenHeader from '../../../components/ScreenHeader';
import { actionButton, actionButtonText } from '../../../constants/actionStyles';
import { useAuth } from '../../../context/AuthContext';
import { useSfuVerification } from '../../../context/SfuVerificationContext';
import { getConversationProfileTarget, getConversationStudentReportTarget } from '../../../lib/groupMessagingUi';
import { isConversationId } from '../../../lib/messageThread';
import { loadConversationSummary } from '../../../lib/messages';
import { loadRequestChatContact } from '../../../lib/requestContacts';

type ProfileState =
  | { kind: 'loading' | 'error' | 'private' }
  | { kind: 'full'; profileId: string }
  | { kind: 'request'; name: string; started: string; major?: string | null; year?: number | null;
      report: NonNullable<ReturnType<typeof getConversationStudentReportTarget>> };

export default function ConversationProfile() {
  const { user, draftSessionId } = useAuth();
  const { isVerified } = useSfuVerification();
  const { id } = useLocalSearchParams<{ id: string | string[] }>();
  const conversationId = isConversationId(id) ? id.toLowerCase() : '';
  if (!user || !conversationId) return <Redirect href="/(tabs)/messages" />;
  return <Contact key={`${user.id}:${draftSessionId}:${conversationId}:${isVerified}`}
    userId={user.id} conversationId={conversationId} verified={isVerified} />;
}

function Contact({ userId, conversationId, verified }: { userId: string; conversationId: string; verified: boolean }) {
  const router = useRouter();
  const [profile, setProfile] = useState<ProfileState>({ kind: 'loading' });
  const [active, setActive] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const focused = useRef(false);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    setActive(AppState.currentState === 'active');
    const listener = AppState.addEventListener('change', state => setActive(state === 'active'));
    return () => { focused.current = false; listener.remove(); setActive(false); };
  }, []));
  useEffect(() => {
    if (!active) return;
    let current = true;
    async function load() {
      const summary = await loadConversationSummary(userId, conversationId);
      if (!current) return;
      const target = getConversationProfileTarget(summary, verified);
      if (summary.type !== 'direct' || !target) return setProfile({ kind: 'private' });
      if (target.pathname === '/students/[id]') return setProfile({ kind: 'full', profileId: target.params.id });

      const report = getConversationStudentReportTarget(summary, userId, conversationId);
      if (!report) return setProfile({ kind: 'private' });
      const contact = await loadRequestChatContact(userId, summary.other_profile_id);
      if (current) setProfile({
        kind: 'request', report, name: contact?.displayName ?? summary.other_display_name ?? 'Clu member',
        started: summary.created_at, major: contact?.major, year: contact?.yearOfStudy,
      });
    }
    void load().catch(() => { if (current) setProfile({ kind: 'error' }); });
    return () => { current = false; setProfile({ kind: 'loading' }); };
  }, [conversationId, userId, verified, active, attempt]);

  if (profile.kind === 'full') return <Redirect href={{ pathname: '/students/[id]', params: { id: profile.profileId } }} />;
  const back = () => router.canGoBack() ? router.back() : router.replace('/(tabs)/messages');
  return <View style={styles.screen}>
    <ScreenHeader>
      <Pressable accessibilityRole="button" accessibilityLabel="Back to messages" onPress={back} style={styles.back}>
        <Ionicons name="arrow-back" size={24} color="white" /><Text style={styles.header}>Student profile</Text>
      </Pressable>
    </ScreenHeader>
    <ScrollView contentContainerStyle={styles.content}>
      {profile.kind === 'loading' && <ActivityIndicator accessibilityLabel="Loading student profile" color="#9B1C31" />}
      {profile.kind === 'error' && <>
        <Text style={styles.note} accessibilityRole="alert">Unable to load this profile. Check your connection and try again.</Text>
        <Pressable accessibilityRole="button" onPress={() => setAttempt(value => value + 1)} style={styles.action}>
          <Text style={styles.actionText}>Retry</Text>
        </Pressable>
      </>}
      {profile.kind === 'private' && <Text style={styles.note}>This profile isn’t available in this conversation.</Text>}
      {profile.kind === 'request' && <>
        <View style={styles.avatar}><Text style={styles.initials}>
          {profile.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase()}
        </Text></View>
        <Text accessibilityRole="header" style={styles.name}>{profile.name}</Text>
        <View style={styles.badge}><Ionicons name="people-outline" size={18} color="#9B1C31" />
          <Text style={styles.badgeText}>Request contact</Text></View>
        <View style={styles.details}>
          {!!profile.major && <Text style={styles.field}>{profile.major}</Text>}
          {!!profile.year && <Text style={styles.field}>Year {profile.year}</Text>}
          {!profile.major && !profile.year && <Text style={styles.note}>No additional profile details are shared in this chat.</Text>}
          <Text style={styles.note}>Chat started {new Date(profile.started).toLocaleDateString(undefined, {
            month: 'long', day: 'numeric', year: 'numeric',
          })}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Report student" style={styles.report} onPress={() => {
          if (focused.current && AppState.currentState === 'active') router.push(profile.report);
        }}>
          <Text style={actionButtonText}>Report student</Text>
        </Pressable>
      </>}
      {profile.kind !== 'loading' && <Pressable accessibilityRole="button" style={styles.action} onPress={back}>
        <Text style={styles.actionText}>Back to messages</Text>
      </Pressable>}
    </ScrollView>
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: 'white' },
  back: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 },
  header: { color: 'white', fontWeight: '800', fontSize: 20 },
  content: { padding: 24, paddingTop: 44, width: '100%', alignSelf: 'center', maxWidth: 500, alignItems: 'center', gap: 14 },
  avatar: { width: 96, height: 96, borderRadius: 48, alignItems: 'center', justifyContent: 'center', backgroundColor: '#9B1C31' },
  initials: { color: 'white', fontSize: 34, fontWeight: '800' },
  name: { fontSize: 26, color: '#2B2525', fontWeight: '800', textAlign: 'center' },
  badge: { backgroundColor: '#FBECEC', paddingHorizontal: 14, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 24 },
  badgeText: { color: '#9B1C31', fontWeight: '700' },
  details: { width: '100%', gap: 8, marginVertical: 14, padding: 22, backgroundColor: '#FAF7F7', borderRadius: 20 },
  field: { textAlign: 'center', fontSize: 17, color: '#2B2525', fontWeight: '600' },
  note: { color: '#635C5C', lineHeight: 22, textAlign: 'center' },
  report: { ...actionButton, width: '100%' },
  action: { width: '100%', minHeight: 48, alignItems: 'center', justifyContent: 'center', backgroundColor: '#9B1C31', borderRadius: 14 },
  actionText: { fontSize: 16, color: 'white', fontWeight: '700' },
});
