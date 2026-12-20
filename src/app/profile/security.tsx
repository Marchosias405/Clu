import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useState } from 'react';
import { Image, KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import AuthenticatorCode from '../../components/AuthenticatorCode';
import { LoadingState } from '../../components/LoadingState';
import { useSetupDraft } from '../../components/MfaGate';
import { ModerationButton, ModerationFrame, moderationStyles as styles } from '../../components/ModerationShell';
import { useAuth } from '../../context/AuthContext';
import { beginSetup, removeAuthenticator, verifiedTotpFactors, verifyTotp, type Authenticator } from '../../lib/mfa';
import { supabase } from '../../lib/supabase';

export default function SecurityScreen() {
  const { user, draftSessionId } = useAuth();
  return user ? <Settings key={user.id + ':' + draftSessionId} accountId={user.id} /> : null;
}

function Settings({ accountId }: { accountId: string }) {
  const [factors, setFactors] = useState<Authenticator[] | null>(null);
  const [setup, setSetup] = useSetupDraft();
  const [removing, setRemoving] = useState('');
  const [reveal, setReveal] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const protectedAccount = Boolean(factors?.length);

  async function load() {
    const session = await supabase.auth.getSession();
    const login = session.data.session;
    if (session.error || !login || login.user.id !== accountId) throw new Error();
    const { data, error } = await supabase.auth.getUser(login.access_token);
    if (error || !data.user || data.user.id !== accountId) throw new Error();
    const fresh = verifiedTotpFactors(data.user);
    // A setup restored after Retry may have expired or completed elsewhere.
    if (setup && (fresh.length || !data.user.factors?.some(factor =>
      factor.id === setup.id && factor.status === 'unverified' && factor.factor_type === 'totp'))) {
      setSetup(null);
    }
    setFactors(fresh);
    return fresh;
  }

  async function run(action: 'load' | 'start' | 'cancel' | 'verify' | 'remove') {
    if (running.current) return;
    running.current = true;
    setBusy(true); setError('');
    try {
      if (action === 'load') {
        await load();
        return;
      }
      if (action === 'start') {
        setSetup(await beginSetup(supabase, accountId));
        return;
      }
      if (action === 'verify' && setup) {
        await verifyTotp(supabase.auth, accountId, setup.id, code);
      } else if (action === 'remove' && removing) {
        // Unenrollment can commit even if refreshing the session then fails.
        // Drop the old confirmation before reloading. If offline, only Retry
        // is available until Auth can tell us which factors remain.
        let uncertain = false;
        try { await removeAuthenticator(supabase.auth, accountId, removing, code); }
        catch { uncertain = true; }
        setRemoving(''); setFactors(null);
        const fresh = await load();
        if (uncertain && fresh.some(factor => factor.id === removing)) {
          setError('This authenticator is still on. Check your connection and try the next code.');
        }
        return;
      } else if (action === 'cancel' && setup) {
        // A response can be lost after verification. Never remove a verified
        // factor as part of cancelling an unfinished setup.
        const { data } = await supabase.auth.getUser();
        const pending = data.user?.factors?.find(factor => factor.id === setup.id);
        if (data.user?.id === accountId && pending?.status === 'unverified') {
          await supabase.auth.mfa.unenroll({ factorId: setup.id });
        }
      }
      setSetup(null); setRemoving(''); setReveal(false); setFactors(null);
      await load();
    } catch {
      if (action === 'start') setError('Setup is unavailable. Check your connection and try again when this server supports two-step verification.');
      else if (action === 'verify') {
        setError('Couldn’t confirm the change. Try the next code or reopen this screen to check your settings.');
      } else setError('Unable to check two-step verification. Check your connection and retry.');
    } finally {
      setBusy(false); setCode(''); running.current = false;
    }
  }

  useEffect(() => {
    void run('load');
    // Settings is keyed by login. A successful challenge rotates the token
    // without resetting the in-progress setup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <ModerationFrame title="Two-step verification">
    <KeyboardAvoidingView style={[styles.screen, { backgroundColor: '#F8F5F4' }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        <View style={[styles.card, { backgroundColor: 'white', alignSelf: 'center', width: '100%', maxWidth: 520 }]}>
          {factors === null ? error
            ? <ModerationButton title="Retry" disabled={busy} onPress={() => void run('load')} />
            : <LoadingState title="Checking two-step verification" />
          : setup ? <>
            <Text style={styles.heading} accessibilityRole="header">Add Clu to your authenticator</Text>
            {Platform.OS === 'web' && !!setup.qr && <>
              <Text style={styles.body}>Scan this QR code with your authenticator app, or use the setup key below.</Text>
              <Image source={{ uri: setup.qr }} accessibilityLabel="Private Clu setup QR code"
                style={{ width: 192, height: 192, alignSelf: 'center' }} />
            </>}
            <Text style={styles.body}>In your authenticator, choose “Enter a setup key”, name the account Clu and select time-based codes.</Text>
            <View style={styles.notice}>
              <Text style={styles.value}>Keep a backup of the key somewhere safe and separate from your sign-in account. You’ll need it if you lose your device. Never share it.</Text>
              {reveal && <Text selectable style={[styles.value, { fontWeight: '800', letterSpacing: 1 }]}>{setup.secret}</Text>}
              <ModerationButton title={reveal ? 'Hide setup key' : 'Show setup key'} onPress={() => setReveal(!reveal)} />
            </View>
            <AuthenticatorCode code={code} onChange={setCode} busy={busy} label="Verify and turn on" submit={() => void run('verify')} />
            <ModerationButton title="Cancel setup" disabled={busy} onPress={() => void run('cancel')} />
          </> : removing ? <>
            <Text accessibilityRole="header" style={styles.heading}>{factors.length === 1 ? 'Turn off two-step verification?' : 'Remove this authenticator?'}</Text>
            <Text style={styles.body}>{factors.length === 1
              ? 'Anyone who can sign in with a linked account could access Clu without a second code. Enter a fresh code to confirm.'
              : 'Enter a fresh code from the authenticator you want to remove. Your other authenticators will still work.'}</Text>
            <AuthenticatorCode code={code} onChange={setCode} busy={busy} label={factors.length === 1 ? 'Confirm and turn off' : 'Confirm removal'}
              submit={() => void run('remove')} />
            <ModerationButton title="Cancel" disabled={busy} onPress={() => { setCode(''); setError(''); setRemoving(''); }} />
          </> : <>
            <Ionicons name={protectedAccount ? 'shield-checkmark' : 'shield-outline'} size={38} color={protectedAccount ? '#287448' : '#9B1C31'} />
            <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.heading}>
              {protectedAccount ? 'Two-step verification is on' : 'Protect your Clu account'}</Text>
            <Text style={styles.body}>With two-step verification, new sign-ins with Google, Discord or email also require a six-digit code from an authenticator app.</Text>
            {protectedAccount ? factors.map((factor, index) => <ModerationButton key={factor.id} disabled={busy}
              title={factors.length === 1 ? 'Turn off two-step verification' : 'Remove ' + (factor.friendly_name || 'authenticator ' + (index + 1))}
              onPress={() => { setError(''); setRemoving(factor.id); }} />) : <>
              <Text style={styles.body}>Use an authenticator that you can access independently of your Google or Discord account. SFU email verification only confirms your student status.</Text>
              <ModerationButton title={busy ? 'Starting…' : 'Set up authenticator'} primary disabled={busy} onPress={() => void run('start')} />
            </>}
          </>}
          {!!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  </ModerationFrame>;
}
