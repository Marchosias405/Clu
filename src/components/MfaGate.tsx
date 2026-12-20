import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../context/AuthContext';
import { signInChallenge, verifyTotp, type Authenticator, type Setup } from '../lib/mfa';
import { supabase } from '../lib/supabase';
import AuthenticatorCode from './AuthenticatorCode';
import { LoadingState } from './LoadingState';
import { ModerationButton, moderationStyles as styles } from './ModerationShell';

type Check = 'checking' | 'failed' | 'allowed' | Authenticator[];

// A failed recheck unmounts private screens, including their native modals.
// Keep only the pending enrollment in memory for this login, never the code.
const SetupDraft = createContext<[Setup | null, (next: Setup | null) => void] | null>(null);

export function useSetupDraft() {
  const draft = useContext(SetupDraft);
  if (!draft) throw new Error('Authenticator setup requires a checked session.');
  return draft;
}

export default function MfaGate({ children }: { children: ReactNode }) {
  const { session, draftSessionId } = useAuth();
  if (!session) return <>{children}</>;
  // A new login, including the same account on another tab, starts locked.
  // Token rotation within one live session should not discard a form draft.
  return <SessionCheck key={session.user.id + ':' + draftSessionId}
    accountId={session.user.id} token={session.access_token}>{children}</SessionCheck>;
}

function SessionCheck({ accountId, token, children }: { accountId: string; token: string; children: ReactNode }) {
  const { signOut } = useAuth();
  const insets = useSafeAreaInsets();
  const [state, setState] = useState<Check>('checking');
  const draft = useState<Setup | null>(null);
  const [attempt, retry] = useState(0);
  const [selected, select] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  useEffect(() => {
    let active = true;
    setCode(''); setError('');
    void signInChallenge(supabase.auth, token, accountId).then(factors => {
      if (!active) return;
      select(factors[0]?.id ?? '');
      setState(factors.length ? factors : 'allowed');
    }).catch(() => { if (active) setState('failed'); });
    return () => { active = false; };
  }, [accountId, token, attempt]);

  async function submit(logout = false) {
    if (running.current) return;
    running.current = true;
    setBusy(true); setError('');
    try {
      if (logout) {
        if (await signOut()) throw new Error();
      } else {
        // AuthContext receives MFA_CHALLENGE_VERIFIED. Only a fresh check of
        // the new session above opens the protected tree.
        await verifyTotp(supabase.auth, accountId, selected, code);
      }
    } catch {
      setError(logout ? 'Unable to sign out. Try again.' : 'Couldn’t verify that code. Try the next code from your authenticator.');
    } finally {
      running.current = false;
      setBusy(false); setCode('');
    }
  }

  if (state === 'allowed') return <SetupDraft.Provider value={draft}>{children}</SetupDraft.Provider>;
  return <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.center, {
      flex: undefined, flexGrow: 1, paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24,
    }]}>
      <View style={[styles.card, { alignSelf: 'center', width: '100%', maxWidth: 440 }]}>
        {state === 'checking' ? <LoadingState title="Checking sign-in" /> : <>
          <Text style={[styles.subheading, { color: '#9B1C31' }]}>Clu</Text>
          {state === 'failed' ? <>
            <Text accessibilityRole="header" style={styles.heading}>Can’t check your sign-in</Text>
            <Text style={styles.body}>Check your connection and try again. If this continues, contact support@joinclu.app.</Text>
            <ModerationButton title="Retry" primary disabled={busy} onPress={() => { setState('checking'); retry(value => value + 1); }} />
          </> : <>
            <Text accessibilityRole="header" style={styles.heading}>Two-step verification</Text>
            <Text style={styles.body}>Open your authenticator app and enter the six-digit code for Clu.</Text>
            <AuthenticatorCode code={code} onChange={setCode} factors={state} factorId={selected} onSelect={select}
              busy={busy} submit={() => void submit()} label="Verify and sign in" />
            <Text style={styles.small}>Lost your device? Restore your authenticator using your saved setup key. Never send anyone your key or codes.</Text>
          </>}
          {!!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
          <ModerationButton title="Sign out" disabled={busy} onPress={() => void submit(true)} />
        </>}
      </View>
    </ScrollView>
  </KeyboardAvoidingView>;
}
