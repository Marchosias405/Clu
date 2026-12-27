import { LoadingSkeleton, LoadingNotice } from '@/components/LoadingState';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useAuth } from '../context/AuthContext';
import { loadProfileRatingSummary, type ProfileRatingSummary } from '../lib/ratings';

type Props = { profileId: string; requestId?: string; compact?: boolean };

export default function RatingSummary({ profileId, requestId, compact = false }: Props) {
  const { user } = useAuth();
  const userId = user?.id;
  const scope = `${userId}:${profileId}:${requestId ?? 'profile'}`;
  const [result, setResult] = useState<{ scope: string; value: ProfileRatingSummary } | null>(null);
  const [errorScope, setErrorScope] = useState('');
  const [loadingScope, setLoadingScope] = useState('');
  const active = useRef(false);
  const generation = useRef(0);
  const busy = useRef<number | null>(null);
  const currentScope = useRef(scope);
  currentScope.current = scope;

  const refresh = useCallback(async () => {
    if (!userId || busy.current !== null || !active.current || currentScope.current !== scope) return;
    const ticket = ++generation.current;
    busy.current = ticket;
    setLoadingScope(scope);
    try {
      const value = await loadProfileRatingSummary(userId, profileId, requestId);
      if (active.current && currentScope.current === scope && ticket === generation.current) {
        setResult({ scope, value }); setErrorScope('');
      }
    } catch {
      if (active.current && currentScope.current === scope && ticket === generation.current) setErrorScope(scope);
    } finally {
      if (busy.current === ticket) busy.current = null;
      if (active.current && currentScope.current === scope && ticket === generation.current) setLoadingScope('');
    }
  }, [userId, profileId, requestId, scope]);

  useFocusEffect(useCallback(() => {
    active.current = true;
    if (compact) setResult(null);
    void refresh();
    return () => { active.current = false; ++generation.current; busy.current = null; };
  }, [compact, refresh]));

  if (!userId) return null;
  const visible = result?.scope === scope ? result.value : null;
  const error = errorScope === scope;
  const loading = loadingScope === scope;
  if (compact) {
    // This row can be inside a tappable offer, so it has no nested actions.
    if (error) return <Text accessibilityLabel="Rating unavailable" style={styles.count}>Unavailable</Text>;
    if (!visible) return <ActivityIndicator accessibilityLabel="Loading reliability" size="small" color="#9B1C31" />;
    if (!visible.rating_count || visible.average_score === null) {
      return <Text accessibilityLabel="No published ratings" style={styles.count}>Not rated</Text>;
    }
    const score = Number(visible.average_score).toFixed(1);
    // A pre-migration server only reports the number of assignments, which
    // can overstate the number of people. Show the score alone in that case.
    const count = visible.rater_count;
    const hasCount = typeof count === 'number' && Number.isSafeInteger(count) && count > 0 && count <= visible.rating_count;
    const label = `Reliability ${score} out of 5${hasCount ? ` from ${count} ${count === 1 ? 'student' : 'students'}` : ''}`;
    return <View style={styles.compact} accessible accessibilityLabel={label}>
      <Ionicons name="star" size={15} color="#CD820D" accessible={false} />
      <Text style={styles.compactScore}>{score}</Text>
      {hasCount && <Text style={styles.count}>({count})</Text>}
    </View>;
  }
  return <View style={styles.section}>
    <Text style={styles.heading}>Reliability</Text>
    {loading && !error && (visible ? <LoadingNotice label="Refreshing reliability rating" /> : <LoadingSkeleton variant="details" rows={1} label="Loading reliability rating" />)}
    {error ? <>
      <Text accessibilityRole="alert" style={styles.text}>Unable to load the reliability rating. Check your connection and try again.</Text>
      <Pressable accessibilityRole="button" disabled={loading} style={styles.retry} onPress={() => { void refresh(); }}><Text style={styles.retryText}>Retry rating</Text></Pressable>
    </> : visible && <>
      {visible.rating_count > 0 && visible.average_score !== null ? <View style={styles.scoreRow}>
        <Ionicons name="star" size={20} color="#9B1C31" />
        <Text style={styles.score}>{Number(visible.average_score).toFixed(1)} / 5</Text>
        <Text style={styles.text}>Based on {visible.rating_count} {visible.rating_count === 1 ? 'rating' : 'ratings'}</Text>
      </View> : <Text style={styles.text}>No published ratings yet.</Text>}
      <Text style={styles.text}>New ratings for completed or cancelled jobs count right away. Ratings submitted under the earlier rules stay private and don’t count until both people rate.</Text>
    </>}
  </View>;
}

const styles = StyleSheet.create({
  compact: { flexDirection: 'row', alignItems: 'center', gap: 4, flexWrap: 'wrap' },
  compactScore: { fontSize: 14, fontWeight: '700', color: '#2B2525', fontVariant: ['tabular-nums'] },
  count: { color: '#695F60', fontSize: 12, fontVariant: ['tabular-nums'], flexShrink: 1 },
  section: { gap: 8, paddingVertical: 12 }, heading: { fontSize: 16, fontWeight: '800', color: '#2B2525' },
  text: { fontSize: 14, lineHeight: 20, color: '#635C5C' }, scoreRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  score: { fontSize: 15, fontWeight: '700', lineHeight: 22, color: '#2B2525', flexShrink: 1 },
  retry: { minHeight: 48, padding: 12, borderWidth: 1, borderColor: '#9B1C31', borderRadius: 14, alignItems: 'flex-start' }, retryText: { color: '#9B1C31', fontWeight: '700', fontSize: 15 },
});
