import { Ionicons } from '@expo/vector-icons';
import { fromByteArray } from 'base64-js';
import { Image } from 'expo-image';
import { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import AuthenticatorCode from '../../components/AuthenticatorCode';
import { LoadingState } from '../../components/LoadingState';
import { useSetupDraft, useTemporaryAccess } from '../../components/MfaGate';
import MfaRecovery from '../../components/MfaRecovery';
import { ModerationButton, ModerationFrame, moderationStyles as styles } from '../../components/ModerationShell';
import { useAuth } from '../../context/AuthContext';
import { beginSetup, removeAuthenticator, setupErrorMessage, verificationMessage, verifiedTotpFactors, verifyTotp, type Authenticator } from '../../lib/mfa';
import { supabase } from '../../lib/supabase';

export default function SecurityScreen() {
  const { user, draftSessionId } = useAuth();
  const temporary = useTemporaryAccess();
  if (temporary) return <ModerationFrame title="Two-step verification">
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.card}>
        <Text accessibilityRole="header" style={styles.heading}>Temporary SFU sign-in</Text>
        <Text style={styles.body}>Your SFU email backup code gives you access on this device for up to eight hours. Your authenticator is still on.</Text>
        <Text style={styles.body}>To change security settings, sign in with your authenticator. If you lost it, restore your saved setup key or contact support@joinclu.app. Never share your key or codes.</Text>
      </View>
    </ScrollView>
  </ModerationFrame>;
  return user ? <Settings key={user.id + ':' + draftSessionId} accountId={user.id} /> : null;
}

function Settings({ accountId }: { accountId: string }) {
  const [factors, setFactors] = useState<Authenticator[] | null>(null);
  const [setup, setSetup] = useSetupDraft();
  const [removing, setRemoving] = useState('');
  const [recovering, recover] = useState(false);
  const [reveal, setReveal] = useState<'qr' | 'key' | null>(null);
  const [qrFailed, setQrFailed] = useState(false);
  // Android's Expo Image loader expects base64 for inline SVG. Never send
  // the QR to a conversion service or put the setup credential in a cache.
  const qrSvg = setup?.qrSvg;
  const qrSource = useMemo(() => qrSvg ? {
    uri: 'data:image/svg+xml;base64,' + fromByteArray(new TextEncoder().encode(qrSvg)),
  } : null, [qrSvg]);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const scroll = useRef<ScrollView>(null);
  const codeFocused = useRef(false);
  const protectedAccount = Boolean(factors?.length);

  // Focus can precede the Android keyboard resize, or the keyboard may
  // already be open. Keep the field and the actions below it together.
  function keepCodeVisible() {
    if (codeFocused.current && Platform.OS !== 'web') scroll.current?.scrollToEnd({ animated: false });
  }
  function onCodeFocus(focused: boolean) {
    codeFocused.current = focused;
    keepCodeVisible();
  }

  async function load() {
    const session = await supabase.auth.getSession();
    const login = session.data.session;
    if (session.error || !login || login.user.id !== accountId) throw new Error();
    const { data, error } = await supabase.auth.getUser(login.access_token);
    if (error || !data.user || data.user.id !== accountId) throw new Error();
    const fresh = verifiedTotpFactors(data.user);
    // A setup restored after Retry may have expired or completed elsewhere.
    if (setup && (Boolean(fresh.length) !== setup.backup || !data.user.factors?.some(factor =>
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
        const next = await beginSetup(supabase, accountId);
        setQrFailed(false);
        setReveal(next.qrSvg ? 'qr' : null);
        setSetup(next);
        return;
      }
      if (action === 'verify' && setup) {
        await verifyTotp(supabase.auth, accountId, setup.id, code);
      } else if (action === 'remove' && removing) {
        // Unenrollment can commit even if refreshing the session then fails.
        // Drop the old confirmation before reloading. If offline, only Retry
        // is available until Auth can tell us which factors remain.
        let removalError = '';
        try { await removeAuthenticator(supabase.auth, accountId, removing, code); }
        catch (cause) { removalError = verificationMessage(cause); }
        setRemoving(''); setFactors(null);
        const fresh = await load();
        if (removalError && fresh.some(factor => factor.id === removing)) {
          setError('This authenticator is still on. ' + removalError);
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
      setSetup(null); setRemoving(''); setReveal(null); setFactors(null);
      await load();
    } catch (error) {
      if (action === 'start') setError(setupErrorMessage(error));
      else if (action === 'verify') {
        setError(verificationMessage(error) + ' Reopen this screen to check your settings if needed.');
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
      behavior={Platform.OS === 'ios' ? 'padding' : Platform.OS === 'android' ? 'height' : undefined}>
      <ScrollView ref={scroll} style={{ flex: 1 }} onLayout={keepCodeVisible}
        keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        <View style={[styles.card, { backgroundColor: 'white', alignSelf: 'center', width: '100%', maxWidth: 520 }]}>
          {factors === null ? error
            ? <ModerationButton title="Retry" disabled={busy} onPress={() => void run('load')} />
            : <LoadingState title="Checking two-step verification" />
          : recovering ? <MfaRecovery accountId={accountId} cancel={() => recover(false)}
              onFocusChange={onCodeFocus} onSetup={next => {
                recover(false); setQrFailed(false); setReveal(next.qrSvg ? 'qr' : null); setSetup(next);
              }} />
          : setup ? <>
            <Text style={styles.heading} accessibilityRole="header">Add Clu to your authenticator</Text>
            {setup.backup && <Text style={styles.small}>Keep your original entry. After confirming this new one, go back to sign-in on the other device and select the new label.</Text>}
            <Text style={styles.subheading}>{setup.label}</Text>
            {qrSource && !qrFailed && reveal === 'qr' && <>
              <Text style={styles.body}>Scan this QR code with an authenticator on another device.</Text>
              <View style={{ alignSelf: 'center', width: '100%', maxWidth: 240, padding: 14, backgroundColor: '#FFFFFF' }}>
                <Image source={qrSource} accessibilityLabel="Private Clu setup QR code"
                  cachePolicy="none" contentFit="contain" style={{ width: '100%', aspectRatio: 1 }}
                  onError={() => { setQrFailed(true); setReveal(null); }} />
              </View>
            </>}
            {qrSource && !qrFailed && <ModerationButton title={reveal === 'qr' ? 'Hide QR code' : 'Show QR code'}
              onPress={() => setReveal(reveal === 'qr' ? null : 'qr')} />}
            <View style={styles.notice}>
              <Text style={styles.value}>{!qrSource || qrFailed ? 'QR code unavailable. Use the setup key below.' : 'Using this device? Add Clu with the setup key.'}</Text>
              {reveal === 'key' && <>
                <Text style={styles.small}>In your authenticator, choose “Enter a setup key”, name the account {setup.label} and select time-based codes.</Text>
                <Text selectable style={[styles.value, { fontWeight: '800', letterSpacing: 1 }]}>{setup.secret}</Text>
              </>}
              <ModerationButton title={reveal === 'key' ? 'Hide setup key' : 'Show setup key'}
                onPress={() => setReveal(reveal === 'key' ? null : 'key')} />
              <Text style={styles.small}>Back up your key somewhere safe in case you lose your device. Never share the key or QR code.</Text>
            </View>
            <AuthenticatorCode code={code} onChange={setCode} busy={busy} onFocusChange={onCodeFocus} label="Verify and turn on" submit={() => void run('verify')} />
            <ModerationButton title="Cancel setup" disabled={busy} onPress={() => void run('cancel')} />
          </> : removing ? <>
            <Text accessibilityRole="header" style={styles.heading}>{factors.length === 1 ? 'Turn off two-step verification?' : 'Remove this authenticator?'}</Text>
            <Text style={styles.body}>{factors.length === 1
              ? 'Removing your last authenticator turns off two-step verification for all sign-ins. Enter a fresh six-digit code from your authenticator to confirm.'
              : 'Enter a fresh code from the authenticator you want to remove. Your other authenticators will still work.'}</Text>
            <AuthenticatorCode code={code} onChange={setCode} busy={busy} onFocusChange={onCodeFocus} label={factors.length === 1 ? 'Confirm and turn off' : 'Confirm removal'}
              submit={() => void run('remove')} />
            <ModerationButton title="Cancel" disabled={busy} onPress={() => { setCode(''); setError(''); setRemoving(''); }} />
          </> : <>
            <Ionicons name={protectedAccount ? 'shield-checkmark' : 'shield-outline'} size={38} color={protectedAccount ? '#287448' : '#9B1C31'} />
            <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.heading}>
              {protectedAccount ? 'Two-step verification is on' : 'Protect your Clu account'}</Text>
            {protectedAccount ? <>
              <Text style={styles.body}>{factors.length === 1
                ? 'Your authenticator is already set up.'
                : `You have ${factors.length} authenticators set up.`}</Text>
              <ModerationButton title="Add a backup authenticator" primary disabled={busy}
                onPress={() => { setCode(''); setError(''); recover(true); }} />
              {factors.map((factor, index) => <ModerationButton key={factor.id} disabled={busy}
                title={factors.length === 1 ? 'Remove authenticator' : 'Remove ' + (factor.friendly_name || 'authenticator ' + (index + 1))}
                onPress={() => { setCode(''); setError(''); setRemoving(factor.id); }} />)}
            </> : <>
              <Text style={styles.body}>Protect Google, Discord and email sign-ins with a six-digit code. Use an authenticator you can access separately from those accounts.</Text>
              <ModerationButton title={busy ? 'Starting…' : 'Set up authenticator'} primary disabled={busy} onPress={() => void run('start')} />
            </>}
            <View style={[styles.notice, { backgroundColor: '#F8F5F4' }]}>
              <Text accessibilityRole="header" style={styles.subheading}>SFU email backup code</Text>
              <Text style={styles.body}>If you lose your authenticator, choose <Text style={{ fontWeight: '700' }}>Use my verified SFU email</Text> at the two-step sign-in screen. A one-time code gives you up to eight hours of access.</Text>
              <Text style={styles.small}>Verify your SFU email in Profile first. Staff and anyone with an SFU sign-in need another recovery option. An email code can’t remove your authenticator.</Text>
            </View>
          </>}
          {!!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  </ModerationFrame>;
}
