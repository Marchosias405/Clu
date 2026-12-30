import { serverNow } from '../lib/serverClock';
import { router, type Href } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Text, TextInput, View } from 'react-native';
import { moderationAccessLost } from '../lib/moderation';
import { actionNoteError, ENFORCEMENT_ACTIONS, enforcementLabel, getEnforcementContext } from '../lib/moderationEnforcement';
import type { EnforcementContext, EnforcementKind } from '../lib/moderationEnforcement';
import { createModerationEnforcement } from '../lib/moderationEnforcementDraft';
import type { EnforcementState } from '../lib/moderationEnforcementDraft';
import AdminCorrections from './AdminCorrections';
import type { StudentAction } from '../lib/adminCorrections';
import { ModerationButton, moderationStyles as styles } from './ModerationShell';

export default function ModerationActions({ userId, reportId, expectedVersion, resolved, disabled, invalidate, reload, onFreeze }: {
  userId: string; reportId: string; expectedVersion: number; resolved: boolean; disabled: boolean; invalidate(): void; reload(message?: string): void; onFreeze(value: boolean): void;
}) {
  const [context, setContext] = useState<EnforcementContext | null>(null);
  const [error, setError] = useState('');
  const [model, setModel] = useState<ReturnType<typeof createModerationEnforcement> | null>(null);
  const [state, setState] = useState<EnforcementState | null>(null);
  const [kind, setKind] = useState<EnforcementKind | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const [reason, setReason] = useState('');
  useEffect(() => {
    let active = true;
    const next = createModerationEnforcement(userId, reportId);
    setModel(next); setState(next.getState());
    const unsubscribe = next.subscribe(() => { if (active) setState(next.getState()); });
    void next.restore();
    void getEnforcementContext(userId, reportId).then(value => { if (active) setContext(value); }).catch(cause => {
      if (!active) return;
      if (moderationAccessLost(cause)) invalidate();
      else setError('Unable to load admin actions. Reload this report to retry.');
    });
    return () => { active = false; unsubscribe(); next.dispose(); };
  }, [userId, reportId, invalidate]);
  useEffect(() => { if (state?.accessLost) invalidate(); }, [state?.accessLost, invalidate]);
  useEffect(() => {
    onFreeze(correcting || !context || context.version !== expectedVersion ||
      (context.is_admin && (!state?.ready || Boolean(state?.pending || state?.busy || state?.receipt || kind))));
  }, [context, expectedVersion, state, onFreeze, kind, correcting]);
  useEffect(() => {
    if (state?.receipt && !state.error) {
      reload(state.receipt.automatic_suspension ? 'Warning sent. This student is suspended for 7 days.'
        : state.receipt.kind === 'suspend_7_days' ? 'Suspended for 7 days.' : 'Action recorded.');
    }
  }, [state?.receipt, state?.error, reload]);
  if (error) return <View style={styles.card}><Text style={styles.error}>{error}</Text><ModerationButton title="Reload report" onPress={() => reload()} /></View>;
  if (!context || !state || !model) return <ActivityIndicator color="#9B1C31" />;
  if (context.version !== expectedVersion && !state.pending && !state.receipt) return <View style={styles.card}>
    <Text style={styles.body}>This report changed while loading. Reload to review the latest version before an admin action.</Text>
    <ModerationButton title="Reload report" onPress={() => reload()} />
  </View>;
  if (!context.is_admin) return null;
  const corrections = context.actions.filter((item): item is typeof item & StudentAction =>
    !item.revoked_at && (item.kind === 'warn' || (item.kind === 'suspend_7_days' && item.can_lift)));
  const frozen = correcting || disabled || state.busy || !state.ready || Boolean(state.pending || state.receipt);
  const choices = ENFORCEMENT_ACTIONS.filter(value => value !== 'remove_request' && !context.actions.some(item => item.kind === value)
    && (value !== 'remove_review' || (context.current_review && !context.review_removed)));
  return <View style={styles.card}>
    <Text style={styles.heading}>Student account</Text>
    <Text style={styles.body}>Warnings · {context.warning_count}</Text>
    <Text style={styles.small}>Every third warning suspends the student for 7 days.</Text>
    {context.suspended_until && Date.parse(context.suspended_until) > serverNow() ? <Text style={styles.body}>Suspended until {new Date(context.suspended_until).toLocaleString(undefined, { timeZone: 'America/Vancouver', timeZoneName: 'short' })}</Text> : null}
    {context.review_removed ? <Text style={styles.body}>Review hidden from the course page and statistics. The student can post a revision.</Text> : null}
    {context.current_review && !context.review_removed ? <View style={styles.notice}>
      <Text style={styles.subheading}>Current review</Text>
      <Text style={styles.small}>This is the latest version, which may differ from the submitted evidence. Review it before removal.</Text>
      <Text style={styles.body}>Difficulty: {context.current_review.difficulty}/5</Text>
      <Text style={styles.body}>Workload: {context.current_review.workload}/5</Text>
      <Text style={styles.body}>Grade: {context.current_review.grade ?? 'Not provided'}</Text>
      <Text style={styles.value}>{context.current_review.comment}</Text>
      {!!context.current_review.tips && <Text style={styles.value}>Study tips: {context.current_review.tips}</Text>}
      {!!context.current_review.instructor && <Text style={styles.value}>Instructor: {context.current_review.instructor}</Text>}
    </View> : null}
    {context.actions.filter(item => !corrections.some(c => c.id === item.id)).map(action => <View key={action.id} style={styles.notice}>
      <Text style={styles.subheading}>{{ warn: 'Warning sent', suspend_7_days: '7-day suspension', remove_review: 'Review hidden', remove_request: 'Request removed' }[action.kind]}</Text>
      <Text style={styles.small}>{new Date(action.created_at).toLocaleString(undefined, { timeZone: 'America/Vancouver', timeZoneName: 'short' })}</Text>
      {action.revoked_at && <Text style={styles.subheading}>Removed</Text>}
      <Text style={styles.value}>{action.reason}</Text>
      {action.automatic_suspension && <Text style={styles.body}>This warning led to a 7-day suspension.</Text>}
    </View>)}
    {!!corrections.length && <AdminCorrections userId={userId} report={{ id: reportId, items: corrections }}
      name="this student" invalidate={invalidate} disabled={frozen || Boolean(kind)} onBusy={setCorrecting} onDone={reload} />}
    {state.receipt ? <ModerationButton title="Reload report" onPress={() => reload()} />
      : state.pending ? <View style={styles.notice}>
      <Text style={styles.subheading}>Saved action</Text>
      <Text style={styles.body}>{enforcementLabel(state.pending.kind)}</Text><Text style={styles.value}>{state.pending.reason}</Text>
      <Text style={styles.small}>Retrying won’t send the action twice.</Text>
      {state.conflict ? <ModerationButton title="Review latest report" disabled={state.busy} onPress={() => { void model.clearConflict().then(cleared => { if (cleared) reload(); }); }} />
        : <ModerationButton title={state.busy ? 'Confirming action…' : 'Retry saved action'} primary disabled={state.busy || disabled} onPress={() => { void model.submit(); }} />}
    </View> : !context.can_act ? <Text style={styles.body}>{resolved
      ? 'Mark the report as unresolved to take action.'
      : 'Actions are only available for active student accounts.'}</Text> : choices.length ? <>
      <Text style={styles.subheading}>Note to student</Text>
      <Text style={styles.small}>Keep the reporter’s name private.</Text>
      <TextInput accessibilityLabel="Explanation for the student" value={reason} multiline editable={!frozen} style={styles.input}
        placeholder="e.g. Spam" placeholderTextColor="#635C5C"
        onChangeText={value => { setReason(Array.from(value).slice(0, 2000).join('')); setKind(null); }} />
      {kind ? <View style={styles.notice}>
        <Text style={styles.body}>{kind === 'remove_review' ? 'Hide this review and remove it from course statistics? The student can submit a revision.'
          : kind === 'suspend_7_days' ? 'Suspend this student for 7 days?'
            : context.warning_count % 3 === 2 ? 'This warning will also suspend the student for 7 days.'
              : 'Send one warning?'}</Text>
        <ModerationButton title={kind === 'warn' ? 'Confirm warning' : kind === 'suspend_7_days' ? 'Confirm suspension' : 'Confirm hide review'}
          primary disabled={frozen || Boolean(actionNoteError(kind, reason)) || !choices.includes(kind)} onPress={() => {
            void model.submit({ expectedVersion: context.version, kind, reason,
              ...(kind === 'warn' ? { expectedWarningCount: context.warning_count } : {}),
              reviewUpdatedAt: kind === 'remove_review' ? context.review_updated_at : null }); setKind(null);
          }} />
        <ModerationButton title="Cancel" disabled={frozen} onPress={() => setKind(null)} />
      </View> : <>
        <View style={styles.row}>{choices.map(value => <ModerationButton key={value} title={enforcementLabel(value)}
          disabled={frozen || Boolean(actionNoteError(value, reason))} onPress={() => setKind(value)} />)}</View>
        {choices.includes('remove_review') && <Text style={styles.small}>To hide a review, write at least 10 characters.</Text>}
      </>}
    </> : <Text style={styles.body}>No more actions for this report.</Text>}
    <ModerationButton title="Retention holds for this case" disabled={frozen || Boolean(kind)}
      onPress={() => router.push(('/moderation/holds?reportId=' + encodeURIComponent(reportId)) as Href)} />
    {!state.ready && <ModerationButton title="Retry saved action loading" disabled={state.busy} onPress={() => { void model.restore(); }} />}
    {!!state.error && <Text accessibilityLiveRegion="polite" style={styles.error}>{state.error}</Text>}
  </View>;
}
