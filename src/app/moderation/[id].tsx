import ModerationRegion from '../../components/ModerationRegion';
import { useAuth } from '@/context/AuthContext';
import { useLocalSearchParams } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { ModerationButton, ModerationFrame, ModerationGate, moderationStyles as styles, targetLabel } from '../../components/ModerationShell';
import { getModerationReport, moderationAccessLost, reportStatusLabel } from '../../lib/moderation';
import type { ModerationReport } from '../../lib/moderation';
import { createModerationDecision } from '../../lib/moderationDecision';
import type { DecisionState } from '../../lib/moderationDecision';
import { isReportId, REPORT_REASONS } from '../../lib/safetyReports';
import ModerationActions from '../../components/ModerationActions';

export default function ModerationReportScreen() {
  const { user } = useAuth();
  const { id } = useLocalSearchParams<{ id?: string }>();

  return <ModerationFrame title="Review report">{user && typeof id === 'string' && isReportId(id)
    ? <ModerationGate key={`${user.id}:${id}`} userId={user.id}>{(invalidate, role) =>
      <ReportController key={role} isAdmin={role === 'admin'} userId={user.id} reportId={id} invalidate={invalidate} />}</ModerationGate>
    : <View style={styles.center}><Text style={styles.body}>This report link is unavailable.</Text></View>}
  </ModerationFrame>;
}
type ReportProps = { isAdmin: boolean; userId: string; reportId: string; invalidate(): void };
function ReportController(props: ReportProps) {
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const reload = React.useCallback((message = '') => {
    setNotice(message);
    setRevision(value => value + 1);
  }, []);
  return <ReportDetail key={revision} {...props} notice={notice} reload={reload} />;
}
function ReportDetail({ isAdmin, userId, reportId, invalidate, reload, notice }: ReportProps & { reload(message?: string): void; notice: string }) {
  const [model, setModel] = useState<ReturnType<typeof createModerationDecision> | null>(null);
  const [decision, setDecision] = useState<DecisionState>({ ready: false, busy: false, pending: null,
    receipt: null, conflict: false, accessLost: false, error: '' });
  const [report, setReport] = useState<ModerationReport | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [actionFrozen, setActionFrozen] = useState(isAdmin);
  useEffect(() => {
    let active = true;
    // Each effect setup owns its model, including React's development remount.
    // A disposed model must never be reused by the next setup.
    const next = createModerationDecision(userId, reportId);
    setModel(next); setDecision(next.getState());
    const unsubscribe = next.subscribe(() => { if (active) setDecision(next.getState()); });
    void next.restore();
    void getModerationReport(userId, reportId).then(value => {
      if (!active) return;
      setReport(value);
    }).catch(cause => {
      if (!active) return;
      setReport(null);
      if (moderationAccessLost(cause)) invalidate();
      else setError('Unable to load this report. Check your connection and retry.');
    });
    return () => { active = false; unsubscribe(); next.dispose(); };
  }, [userId, reportId, invalidate]);
  useEffect(() => { if (decision.accessLost) invalidate(); }, [decision.accessLost, invalidate]);
  useEffect(() => {
    if (decision.receipt && !decision.error) reload('Report updated.');
  }, [decision.receipt, decision.error, reload]);
  if (error) return <View style={styles.center}><Text style={styles.error}>{error}</Text><ModerationButton title="Reload report" onPress={() => reload()} /></View>;
  if (!report || !model) return <View style={styles.center}><ActivityIndicator color="#9B1C31" /><Text style={styles.body}>Loading private report…</Text></View>;
  const decisionFrozen = Boolean(decision.pending || decision.receipt || decision.busy || !decision.ready);
  const frozen = actionFrozen || decisionFrozen;
  const resolved = report.triage_status === 'dismissed';
  const change = resolved ? 'unresolved' : 'resolved';
  return <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <ScrollView nativeID="clu-mod-scroll-case" contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.notice}>
        <Text accessibilityLiveRegion="polite" style={styles.subheading}>{notice || 'Private staff review'}</Text>
      </View>
      <ModerationRegion area="stack">
        <View style={styles.card}>
          <Text style={styles.heading}>{targetLabel(report.target_type)} report</Text>
          <Text style={styles.body}>{REPORT_REASONS.find(reason => reason.value === report.reason)?.label}</Text>
          <Text style={styles.small}>#{report.report_id.slice(0, 8)}</Text>
          <Text style={styles.small}>{new Date(report.created_at).toLocaleString()}</Text>
          <Text style={styles.subheading}>{reportStatusLabel(report.triage_status)}</Text>
          <Text style={styles.subheading}>Report details</Text>
          <Text style={styles.value}>{report.details || 'No additional details submitted.'}</Text>
        </View>
        <View style={styles.card}>
          <Text style={styles.subheading}>Submitted evidence</Text>
          <Text style={styles.small}>Evidence saved with the report. The original may have changed.</Text>
          {report.evidence.map(field => <View key={field.label} style={{ gap: 4 }}>
            <Text style={styles.small}>{field.label}</Text><Text style={styles.value}>{field.value || 'Not provided'}</Text>
          </View>)}
          {!report.evidence.length ? <Text style={styles.body}>No evidence snapshot available.</Text> : null}
        </View>
        {!!report.history.length && <View style={styles.card}>
          <Text style={styles.subheading}>History</Text>
          {report.history.map(item =>
            <View key={item.decision_id} style={{ gap: 6 }}>
              <Text style={styles.small}>{reportStatusLabel(item.to_status)} · {item.is_mine ? 'You' : 'Staff'} · {new Date(item.created_at).toLocaleString()}</Text>
              <Text style={styles.value}>{item.note}</Text>
            </View>)}
        </View>}
      </ModerationRegion>
      <ModerationRegion area="stack">
        <View style={styles.card}>
          {decision.receipt ? <ModerationButton title="Reload report" onPress={() => reload()} />
            : decision.pending ? <>
              <Text style={styles.subheading}>Saved change</Text>
              <Text style={styles.body}>{reportStatusLabel(decision.pending.status)}</Text>
              <Text style={styles.value}>{decision.pending.note}</Text>
              {decision.conflict ? <ModerationButton title="Review latest version" disabled={decision.busy}
                onPress={() => { void model.clearConflict().then(cleared => { if (cleared) reload(); }); }} />
                : <ModerationButton title={decision.busy ? 'Saving…' : 'Retry saved decision'} primary disabled={decision.busy}
                  onPress={() => { void model.submit(); }} />}
            </> : !decision.ready ? <ModerationButton title="Retry loading" disabled={decision.busy} onPress={() => { void model.restore(); }} />
              : <>
                <Text style={styles.small}>Changing the status won’t warn or suspend the student.</Text>
                <TextInput accessibilityLabel="Staff note" maxLength={1950} editable={!frozen} value={note}
                  style={styles.input} onChangeText={setNote} placeholder="Staff note (optional)" placeholderTextColor="#635C5C" />
                <ModerationButton title={`Mark as ${change}`} primary disabled={frozen} onPress={() => {
                  void model.submit({ expectedVersion: report.triage_version, status: resolved ? 'new' : 'dismissed',
                    note: `Marked ${change}. ${note.trim()}`.trim() });
                }} />
              </>}
          {decision.error ? <Text accessibilityLiveRegion="polite" style={styles.error}>{decision.error}</Text> : null}
        </View>
        {isAdmin && <ModerationActions resolved={resolved} userId={userId} reportId={reportId} expectedVersion={report.triage_version}
          disabled={decisionFrozen} invalidate={invalidate} reload={reload} onFreeze={setActionFrozen} />}
      </ModerationRegion>
    </ScrollView>
  </KeyboardAvoidingView>;
}
