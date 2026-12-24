import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { correctStudentAction, listStudentActions, pageSize, type Correction, type StudentAction } from '../lib/adminCorrections';
import { moderationAccessLost } from '../lib/moderation';
import { ModerationButton, moderationStyles as styles } from './ModerationShell';

type Selection = { id: string; correction: Correction };

type Scope = { studentId: string; report?: never } | { report: { id: string; items: StudentAction[] }; studentId?: never };

export default function AdminCorrections({ userId, studentId, report, name, invalidate, onDone, onBusy, disabled }: Scope & {
  userId: string; name: string; invalidate(): void;
  onDone(message: string): void; onBusy(value: boolean): void; disabled: boolean;
}) {
  const [before, setBefore] = useState<StudentAction>();
  const [history, setItems] = useState<StudentAction[]>();
  const [selection, setSelection] = useState<Selection>();
  const [error, setError] = useState('');
  const sending = useRef(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    let current = true;
    setItems(undefined); setError(''); setSelection(undefined);
    if (!studentId) return () => { active.current = false; };
    void listStudentActions(userId, studentId, before).then(rows => {
      if (current) setItems(rows);
    }).catch(cause => {
      if (!current) return;
      if (moderationAccessLost(cause)) invalidate();
      else setError('Could not load previous actions.');
    });
    return () => { current = false; active.current = false; };
  }, [userId, studentId, before, invalidate]);

  async function confirm({ id, correction }: Selection) {
    if (disabled || sending.current) return;
    sending.current = true;
    onBusy(true);
    try {
      await correctStudentAction(userId, report ? { reportId: report.id } : { studentId }, id, correction);
      if (active.current) onDone(correction === 'remove_warning' ? 'Warning removed.' : 'Suspension removed.');
    } catch (cause) {
      if (!active.current) return;
      if (moderationAccessLost(cause)) invalidate();
      else setError('Could not confirm the change. Refresh to check the student’s current status.');
    } finally {
      sending.current = false;
      if (active.current) onBusy(false);
    }
  }

  const items = report?.items ?? history;
  if (error) return <View style={styles.notice}>
    <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>
    <ModerationButton title={report ? 'Reload report' : 'Refresh student'} disabled={disabled} onPress={() => onDone('')} />
  </View>;
  if (!items) return <ActivityIndicator accessibilityLabel="Loading previous actions" color="#9B1C31" />;
  if (!items.length && !before) return null;
  return <View style={styles.card}>
    <Text style={styles.subheading}>Correct a mistake</Text>
    {items.map(item => {
      const selected = selection?.id === item.id ? selection : undefined;
      const warn = item.kind === 'warn';
      return <View style={{ gap: 8 }} key={item.id}>
        <Text style={styles.small}>{warn ? 'Warning' : '7-day suspension'} · {new Date(item.created_at).toLocaleString()}</Text>
        <Text style={styles.value}>{item.reason}</Text>
        {selected ? <View style={styles.notice}>
          <Text style={styles.body}>{selected.correction === 'remove_warning'
            ? `Remove this warning for ${name}? Any suspension caused by this warning ends too.`
            : `Remove this suspension for ${name}? Their warning count stays the same.`}</Text>
          <Text style={styles.small}>Other suspensions stay in place.</Text>
          <ModerationButton title="Confirm removal" primary disabled={disabled} onPress={() => { void confirm(selected); }} />
          <ModerationButton title="Cancel" disabled={disabled} onPress={() => setSelection(undefined)} />
        </View> : <View style={styles.row}>
          {warn && item.can_lift && <Text style={styles.small}>This warning also caused a 7-day suspension.</Text>}
          {item.can_lift && <ModerationButton title="Remove suspension" disabled={disabled}
            onPress={() => setSelection({ id: item.id, correction: 'remove_suspension' })} />}
          {warn && <ModerationButton title="Lower warning count" disabled={disabled}
            onPress={() => setSelection({ id: item.id, correction: 'remove_warning' })} />}
        </View>}
      </View>;
    })}
    {!items.length && <Text style={styles.body}>No older actions.</Text>}
    {items.length === pageSize && <ModerationButton title="Older actions" disabled={disabled} onPress={() => setBefore(items[items.length - 1])} />}
    {before && <ModerationButton title="Latest actions" disabled={disabled} onPress={() => setBefore(undefined)} />}
  </View>;
}
