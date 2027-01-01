import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useAuth } from '../context/AuthContext';
import { openRequestConversation } from '../lib/messages';
import { loadRequestConversationAssignments } from '../lib/requestConversations';
import type { RequestConversationAssignment } from '../lib/requestConversations';

type Props = { requestId: string; requestRevision: string; disabled?: boolean };

export default function RequestConversation({ requestId, requestRevision, disabled = false }: Props) {
  const { user } = useAuth();
  // Reset identity-sensitive state immediately if an account or route changes.
  return user ? <AssignmentChats key={`${user.id}:${requestId}:${requestRevision}`} userId={user.id} requestId={requestId}
    requestRevision={requestRevision} disabled={disabled} /> : null;
}

function AssignmentChats({ userId, requestId, disabled }: Props & { userId: string }) {
  const router = useRouter();
  const [items, setItems] = useState<RequestConversationAssignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openError, setOpenError] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [openingRound, setOpeningRound] = useState<number | null>(null);
  const active = useRef(false);
  const foreground = useRef(AppState.currentState === 'active');
  const epoch = useRef(0);
  const generation = useRef(0);
  const reading = useRef(false);
  const opening = useRef<object | null>(null);
  const nextRound = useRef<number | null>(null);
  const currentDisabled = useRef(disabled);
  currentDisabled.current = disabled;

  const load = useCallback(async (append = false) => {
    if (!active.current || !foreground.current || reading.current || (append && nextRound.current === null)) return;
    reading.current = true;
    const ticket = ++generation.current;
    setLoading(true);
    try {
      const page = await loadRequestConversationAssignments(userId, requestId, append ? nextRound.current : null);
      if (!active.current || ticket !== generation.current) return;
      // The client rejects any round at or above the previous page's cursor.
      // Active pairs already have a Message action on the offer or poster card.
      const ended = page.items.filter(item => item.status !== 'reserved');
      setItems(previous => append ? [...previous, ...ended] : ended);
      setHasMore(page.hasMore); nextRound.current = page.nextRound; setError('');
    } catch {
      if (active.current && ticket === generation.current) setError('Unable to load assignment chats. Check your connection and refresh.');
    } finally {
      if (ticket === generation.current) { reading.current = false; setLoading(false); }
    }
  }, [userId, requestId]);

  useFocusEffect(useCallback(() => {
    active.current = true; ++epoch.current;
    setItems([]); setError(''); setOpenError(''); setHasMore(false); nextRound.current = null;
    void load();
    return () => { active.current = false; ++epoch.current; ++generation.current; reading.current = false; };
  }, [load]));

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      foreground.current = state === 'active';
      if (!foreground.current) { ++epoch.current; ++generation.current; reading.current = false; }
      else if (active.current) void load();
    });
    return () => subscription.remove();
  }, [load]);

  const open = async (assignment: RequestConversationAssignment) => {
    if (!active.current || !foreground.current || opening.current || currentDisabled.current || reading.current
      || (assignment.poster_id !== userId && assignment.helper_id !== userId)) return;
    const operation = {};
    const focus = epoch.current;
    opening.current = operation; setOpeningRound(assignment.offer_round); setOpenError('');
    try {
      const conversationId = await openRequestConversation(userId, requestId, assignment.offer_round);
      if (active.current && foreground.current && epoch.current === focus) {
        router.push({ pathname: '/messages/[id]', params: { id: conversationId } });
      }
    } catch {
      if (active.current && foreground.current && epoch.current === focus) setOpenError('Unable to open this chat. Check your connection and try again.');
    } finally {
      if (opening.current === operation) {
        opening.current = null;
        setOpeningRound(null);
      }
    }
  };

  if (!items.length && !hasMore && !error) return null;
  const blocked = Boolean(disabled || loading || openingRound !== null);
  return <View style={styles.section}>
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    {!!openError && <Text accessibilityRole="alert" style={styles.error}>{openError}</Text>}
    {!!error && <Pressable accessibilityRole="button" disabled={blocked} style={styles.action}
      onPress={() => { void load(); }}><Text style={styles.link}>Retry</Text></Pressable>}
    {items.map(assignment => {
      const label = assignment.poster_id === userId ? 'Message helper' : 'Message poster';
      return <Pressable key={assignment.offer_round} accessibilityRole="button"
        accessibilityLabel={`${label} for round ${assignment.offer_round}`} disabled={blocked}
        style={[styles.action, blocked && styles.disabled]} onPress={() => { void open(assignment); }}>
        <Text style={styles.link}>{openingRound === assignment.offer_round ? 'Opening chat…' : label}</Text>
        <Text style={styles.round}>Round {assignment.offer_round}</Text>
      </Pressable>;
    })}
    {hasMore && <Pressable accessibilityRole="button" style={styles.action} disabled={blocked}
      onPress={() => { void load(true); }}><Text style={styles.link}>{loading ? 'Loading…' : 'Older chats'}</Text></Pressable>}
  </View>;
}

const styles = StyleSheet.create({
  section: { marginTop: 12 },
  action: { minHeight: 48, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  round: { color: '#635C5C', fontSize: 14 },
  error: { color: '#9B1C31', fontSize: 14, lineHeight: 21 },
  link: { color: '#9B1C31', fontWeight: '700', fontSize: 15 },
  disabled: { opacity: 0.5 },
});
