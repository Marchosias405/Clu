import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../context/AuthContext';
import { sfuAccessSeconds, signInChallenge, verificationMessage, verifyTotp, type Authenticator, type Setup } from '../lib/mfa';
import { supabase } from '../lib/supabase';
import AuthenticatorCode from './AuthenticatorCode';
import MfaRecovery, { SfuRecovery, signInHint } from './MfaRecovery';
import { LoadingState } from './LoadingState';
import { ModerationButton, moderationStyles as styles } from './ModerationShell';

type Check = 'checking' | 'failed' | 'allowed' | Authenticator[] | { expiresAt: number };
const TemporaryAccess = createContext(false);
export const useTemporaryAccess = () => useContext(TemporaryAccess);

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
  const { signOut, session } = useAuth();
  const insets = useSafeAreaInsets();
  const [state, setState] = useState<Check>('checking');
  const draft = useState<Setup | null>(null);
  const [attempt, retry] = useState(0);
  const [selected, select] = useState('');
  const [recovery, setRecovery] = useState<'sfu' | 'help' | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  useEffect(() => {
    let active = true;
    setCode(''); setError('');
    void signInChallenge(supabase.auth, token, accountId).then(async factors => {
      if (!active) return;
      if (factors.length) {
        const started = Date.now();
        const seconds = await sfuAccessSeconds(supabase, token);
        if (!active) return;
        const expiresAt = started + seconds * 1000;
        if (seconds && expiresAt > Date.now()) {
          setRecovery(null);
          setState({ expiresAt });
          return;
        }
      }
      select(factors[0]?.id ?? '');
      setState(factors.length ? factors : 'allowed');
    }).catch(() => { if (active) setState('failed'); });
    return () => { active = false; };
  }, [accountId, token, attempt]);

  const until = typeof state === 'object' && !Array.isArray(state) ? state.expiresAt : 0;
  useEffect(() => {
    if (!until) return;
    const lock = () => {
      setState('checking');
      retry(value => value + 1);
    };
    const timer = setTimeout(lock, Math.max(0, until - Date.now()));
    const resume = AppState.addEventListener('change', status => {
      if (status === 'active' && Date.now() >= until) lock();
    });
    return () => { clearTimeout(timer); resume.remove(); };
  }, [until]);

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
    } catch (cause) {
      setError(logout ? 'Unable to sign out. Try again.' : verificationMessage(cause));
    } finally {
      running.current = false;
      setBusy(false); setCode('');
    }
  }

  if (state === 'allowed' || (typeof state === 'object' && !Array.isArray(state))) {
    return <TemporaryAccess.Provider value={state !== 'allowed'}>
      <SetupDraft.Provider value={draft}>{children}</SetupDraft.Provider>
    </TemporaryAccess.Provider>;
  }
  function changeMethod(method: typeof recovery) {
    setCode(''); setError(''); setRecovery(method);
    if (!method) {
      setState('checking');
      retry(value => value + 1);
    }
  }

  // The server checks the verified mailbox, linked identities and staff roles.
  // Don't suggest a second step we already know uses the sign-in mailbox.
  const usesSfuLogin = /[@.]sfu\.ca$/i.test(session?.user.email?.trim() ?? '');
  const hint = signInHint(session?.user.email);
  const label = Array.isArray(state) && state.length === 1 ? state[0].friendly_name : undefined;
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
          </> : recovery === 'sfu' && !usesSfuLogin ? <>
            <SfuRecovery accountId={accountId} back={() => changeMethod(null)} help={() => changeMethod('help')} />
          </> : recovery ? <>
            <MfaRecovery accountId={accountId} cancel={() => changeMethod(null)} />
          </> : <>
            <Text accessibilityRole="header" style={styles.heading}>Two-step verification</Text>
            {!!hint && <Text style={styles.subheading}>Signing in as {hint}</Text>}
            {label && /^Clu-[0-9a-f]{8}$/i.test(label)
              ? <Text style={styles.body}>Enter the six-digit code for {label} from your authenticator.</Text>
              : <Text style={styles.body}>Use the six-digit code from the Clu entry for your sign-in email. Your SFU verification email may be different.</Text>}
            <AuthenticatorCode code={code} onChange={setCode} factors={state} factorId={selected} onSelect={id => { select(id); setError(''); }}
              busy={busy} submit={() => void submit()} label="Verify and sign in" />
            {!!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
            <Text style={styles.subheading}>Can’t use your authenticator?</Text>
            {usesSfuLogin ? <Text style={styles.small}>You already use SFU email to sign in. Use a backup authenticator or ask support for help.</Text> : <>
              <ModerationButton title="Use my verified SFU email" disabled={busy} onPress={() => changeMethod('sfu')} />
              <Text style={styles.small}>Get a one-time code even if you’re signed out on every device.</Text>
            </>}
            <ModerationButton title="Other recovery options" disabled={busy} onPress={() => changeMethod('help')} />
          </>}
          {state === 'failed' && !!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
          {(!recovery || state === 'failed') && <ModerationButton title="Sign out" disabled={busy} onPress={() => void submit(true)} />}
        </>}
      </View>
    </ScrollView>
  </KeyboardAvoidingView>;
}
