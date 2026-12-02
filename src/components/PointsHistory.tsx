import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { pointsLabels, readPointsHistory, type PointsEntry } from '../lib/points';
import ProfileActionRow from './ProfileActionRow';

function HistoryList({ userId }: { userId: string }) {
  const [entries, setEntries] = useState<PointsEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState<{ before?: PointsEntry }>({});
  const pending = useRef(true);

  useEffect(() => {
    let active = true;
    readPointsHistory(userId, page.before).then(result => {
      if (!active) return;
      setEntries(previous => page.before ? [...previous, ...result.entries] : result.entries);
      setHasMore(result.hasMore);
    }).catch(() => {
      if (active) setError('Your transactions couldn’t be loaded. Please try again.');
    }).finally(() => {
      if (active) { pending.current = false; setBusy(false); }
    });
    return () => { active = false; };
  }, [userId, page]);

  function nextPage() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setPage({ before: entries[entries.length - 1] });
  }

  return <View style={styles.list}>
    <Text accessibilityRole="header" style={styles.heading}>Last 6 months</Text>
    {entries.map(entry => <View key={entry.id} style={styles.row}>
      <View style={styles.details}>
        <Text style={styles.label}>{pointsLabels[entry.kind]}</Text>
        <Text style={styles.muted}>{new Date(entry.created_at).toLocaleString()}</Text>
      </View>
      <Text style={[styles.amount, entry.amount > 0 && styles.credit]}>{entry.amount > 0 ? '+' : ''}{entry.amount}</Text>
    </View>)}
    {!!error && <Text accessibilityRole="alert" style={styles.muted}>{error}</Text>}
    {busy && <Text accessibilityLiveRegion="polite" style={styles.muted}>Loading transactions…</Text>}
    {!busy && !error && !entries.length && <Text style={styles.muted}>No points transactions in the last six months.</Text>}
    {!busy && (hasMore || !!error) && <ProfileActionRow icon="list-outline" label={error ? 'Retry transactions' : 'Show older transactions'} onPress={nextPage} chevron={false} />}
  </View>;
}

export default function PointsHistory({ userId, children }: React.PropsWithChildren<{ userId: string }>) {
  const [open, setOpen] = useState(false);
  return <>
    <ProfileActionRow icon="time-outline" label={open ? 'Back to recent activity' : 'View 6-month transaction history'}
      onPress={() => setOpen(value => !value)} />
    {open ? <HistoryList userId={userId} /> : children}
  </>;
}

const styles = StyleSheet.create({
  list: { gap: 12 }, heading: { fontSize: 18, fontWeight: '800', color: '#2B2525' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: 1, borderBottomColor: '#ECE3E3', paddingVertical: 8 },
  details: { flex: 1 }, label: { fontSize: 15, fontWeight: '700', color: '#2B2525' },
  muted: { fontSize: 14, color: '#635C5C', lineHeight: 21 },
  amount: { color: '#91283A', fontWeight: '800', fontSize: 17 }, credit: { color: '#287741' },
});
