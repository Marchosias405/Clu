import React, { useEffect, useMemo, useState } from 'react';
import { AppState, Text, TextInput, View } from 'react-native';
import { createAppealOperation } from '../lib/appealOperation';
import { decisionValidation } from '../lib/moderation';
import { appealChoice, appealResponse, type AppealAttempt } from '../lib/moderationAppeals';
import type { EnforcementKind } from '../lib/moderationEnforcement';
import { ModerationButton, moderationStyles as styles } from './ModerationShell';

type EditorProps = {
  userId: string; targetId: string; onDone(): void; onAccessLost(): void;
} & ({ kind: 'submit'; action?: never; expectedVersion?: never } |
  { kind: 'resolve'; action: EnforcementKind; expectedVersion: number });

export default function AppealEditor({ userId, targetId, kind, action, expectedVersion = 0, onDone, onAccessLost }: EditorProps) {
  const model = useMemo(() => createAppealOperation(userId, targetId, kind), [userId, targetId, kind]);
  const [state, setState] = useState(model.getState());
  const [reason, setReason] = useState('');
  const [outcome, setOutcome] = useState<AppealAttempt['outcome'] | null>(null);
  const [editing, setEditing] = useState(kind === 'resolve');
  useEffect(() => {
    const unsubscribe = model.subscribe(() => setState(model.getState()));
    void model.restore();
    const subscription = AppState.addEventListener('change', value => model.setActive(value === 'active'));
    return () => { unsubscribe(); subscription.remove(); model.dispose(); };
  }, [model]);
  useEffect(() => { if (state.accessLost) onAccessLost(); }, [state.accessLost, onAccessLost]);
  const disabled = !state.ready || state.busy;
  const response = action && outcome ? appealResponse(action, outcome, reason) : reason;
  // Restore pending submissions even while the new-appeal form is collapsed.
  if (kind === 'submit' && !editing && !state.pending && !state.receipt) return <View>
    <ModerationButton title="Appeal this decision" disabled={disabled}
      onPress={() => setEditing(true)} />
    {!!state.error && <Text accessibilityLiveRegion="polite" style={styles.error}>{state.error}</Text>}
    {!state.ready && !state.busy && <ModerationButton title="Retry loading appeal" onPress={() => { void model.restore(); }} />}
  </View>;
  return <View style={styles.notice}>
    <Text style={styles.subheading}>{kind === 'submit' ? 'Appeal this decision' : 'Decide this appeal'}</Text>
    {state.receipt ? <><Text style={styles.body}>{kind === 'submit' ? 'Your appeal was received.' : 'Appeal decision recorded.'}</Text>
      <ModerationButton title="Refresh result" onPress={onDone} /></>
      : state.pending ? <>
        <Text style={styles.body}>Saved {kind === 'submit' ? 'appeal' : 'decision'} awaiting confirmation</Text>
        <Text style={styles.value}>{state.pending.reason}</Text>
        {action && <Text style={styles.body}>{appealChoice(action, state.pending.outcome)}</Text>}
        {state.conflict ? <ModerationButton title="View recorded result" disabled={disabled} onPress={() => { void model.clearConflict().then(cleared => { if (cleared) onDone(); }); }} />
          : <ModerationButton title={state.busy ? 'Confirming…' : 'Retry saved attempt'} primary disabled={disabled} onPress={() => { void model.submit(); }} />}
      </> : <>
        {kind === 'submit' ? <>
          <Text style={styles.body}>Explain why this decision should change. You can appeal once. The decision stays in effect during review.</Text>
          <TextInput accessibilityLabel="Appeal explanation" multiline style={styles.input}
            editable={!disabled} value={reason} onChangeText={value => { setReason(Array.from(value).slice(0,2000).join('')); setOutcome(null); }} />
          <Text style={styles.small}>{Array.from(reason.trim()).length}/2,000 (at least 10 characters)</Text>
        </> : !outcome && <>
          <Text style={styles.body}>Note to the student (optional)</Text>
          <TextInput accessibilityLabel="Note to the student" multiline style={[styles.input, { minHeight: 72 }]}
            editable={!disabled} value={reason} onChangeText={value => setReason(Array.from(value).slice(0,1900).join(''))} />
          <Text style={styles.small}>Keep names and staff notes private.</Text>
          {(['overturned','upheld'] as const).map(choice => <ModerationButton key={choice}
            title={appealChoice(action, choice)} disabled={disabled} onPress={() => setOutcome(choice)} />)}
        </>}
        {outcome ? <>
          {kind === 'submit' ? <Text style={styles.body}>Send this explanation for admin review?</Text> : <>
            <Text style={styles.subheading}>{appealChoice(action, outcome)}?</Text>
            {outcome === 'overturned' && <Text style={styles.small}>{{
              warn: 'Remove this one warning and any suspension it triggered. Other suspensions stay in place.',
              suspend_7_days: 'Only this suspension will end. Other suspensions stay in place.',
              remove_review: 'A deleted or replaced review stays archived.',
              remove_request: 'The request stays closed. Payments stay the same.',
            }[action]}</Text>}
            <Text style={styles.body}>The student will see</Text>
            <Text style={styles.value}>{response}</Text>
          </>}
          <ModerationButton title={kind === 'submit' ? 'Confirm appeal' : 'Confirm appeal decision'} primary disabled={disabled}
            onPress={() => { void model.submit({ expectedVersion, outcome, reason: response }); }} />
          <ModerationButton title="Keep editing" disabled={disabled} onPress={() => setOutcome(null)} />
        </> : kind === 'submit' && <>
          <ModerationButton title="Review appeal" primary disabled={disabled || !!decisionValidation(reason)} onPress={() => setOutcome('upheld')} />
          <ModerationButton title="Cancel" disabled={disabled} onPress={() => setEditing(false)} />
        </>}
      </>}
    {!!state.error && <Text accessibilityLiveRegion="polite" style={styles.error}>{state.error}</Text>}
    {!state.ready && !state.busy && <ModerationButton title="Retry saved attempt loading" onPress={() => { void model.restore(); }} />}
  </View>;
}
