import { useId, useRef, useState } from 'react';
import { Platform, Text, TextInput, View } from 'react-native';
import { beginSetup, emailRecovery, recoverWithSfu, setupErrorMessage, sfuRecoveryAddress, type Setup } from '../lib/mfa';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../lib/supabase';
import { ModerationButton, moderationStyles as styles } from './ModerationShell';

export function signInHint(email?: string) {
  if (!email) return '';
  const [name, domain] = email.split('@');
  if (!name || !domain) return '';
  return (name.length > 1 ? name[0] : '') + '•••' + (name.length > 4 ? name.slice(-2) : '') + '@' + domain;
}

type Props = {
  accountId: string;
  cancel(): void;
  // Only a fully signed-in settings screen can receive a new setup.
  onSetup?(setup: Setup): void;
  onFocusChange?(focused: boolean): void;
};

export default function MfaRecovery({ accountId, cancel, onSetup, onFocusChange }: Props) {
  const { session } = useAuth();
  const hint = signInHint(session?.user.email);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [support, setSupport] = useState(false);
  const [reference, setReference] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const running = useRef(false);

  async function run(send: boolean) {
    if (running.current || (!send && code.length !== 12)) return;
    running.current = true;
    setBusy(true); setError(''); setCode('');
    try {
      if (send) {
        await emailRecovery(supabase, accountId, 'send');
        setSent(true);
      } else if (onSetup) {
        onSetup(await beginSetup(supabase, accountId, code));
      } else if (support) {
        setReference(await emailRecovery(supabase, accountId, 'support', code));
      }
    } catch (cause) {
      setError(setupErrorMessage(cause));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return <View style={{ gap: 12 }}>
    <Text accessibilityRole="header" style={styles.heading}>{onSetup ? 'Add a backup authenticator' : 'Recover access'}</Text>
    {!!hint && <Text style={styles.subheading}>Clu account · {hint}</Text>}
    {reference ? <>
      <Text style={styles.body}>Email confirmed. Contact support@joinclu.app with this reference within 24 hours for an independent ownership check.</Text>
      <Text selectable style={styles.subheading}>{reference}</Text>
      <Text style={styles.small}>Your account is still locked. Never send a code, setup key or QR image to support.</Text>
    </> : <>
      <Text style={styles.body}>{onSetup
        ? 'Enter the code sent to your Clu sign-in email. You can then set up a new authenticator here. Your existing one stays on.'
        : 'This code goes to your Clu sign-in email. Use it for support or on a signed-in device under Profile → Two-step verification → Add a backup authenticator. It won’t sign you in here.'}</Text>
      {sent && <Text accessibilityLiveRegion="polite" style={styles.small}>Email sent. The newest code works once for 10 minutes. Check Spam too.</Text>}
      <ModerationButton title={sent ? 'Send a new code' : 'Email a recovery code'}
        disabled={busy} onPress={() => void run(true)} />
      {!onSetup && !support && <ModerationButton title="Get help from support" disabled={busy} onPress={() => setSupport(true)} />}
      {support && <Text style={styles.body}>Enter the code here only to get a support reference. This uses the code and keeps your account locked until ownership is checked.</Text>}
      {(onSetup || support) && <>
        <Text style={styles.value}>Email recovery code</Text>
        <TextInput accessibilityLabel="Email recovery code" value={code} editable={!busy}
          autoCapitalize="characters" autoCorrect={false} spellCheck={false} autoComplete="off" placeholder="12 characters" placeholderTextColor="#88797B"
          onFocus={() => onFocusChange?.(true)} onBlur={() => onFocusChange?.(false)}
          onChangeText={value => setCode(value.toUpperCase().replace(/[\s-]/g, '').slice(0, 12))}
          returnKeyType="done" style={styles.input} />
        <ModerationButton title={onSetup ? 'Verify and add authenticator' : 'Get support reference'}
          primary disabled={busy || !/^[A-F0-9]{12}$/.test(code)} onPress={() => void run(false)} />
      </>}
      {!!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
    </>}
    <ModerationButton title={onSetup ? 'Cancel' : 'Back to sign-in'} disabled={busy} onPress={cancel} />
  </View>;
}

export function SfuRecovery({ accountId, back, help }: { accountId: string; back(): void; help(): void }) {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  const [granted, setGranted] = useState(false);
  const emailErrorId = useId();
  const validEmail = Boolean(sfuRecoveryAddress(email));
  const showEmailError = !!email && !validEmail;
  const validCode = /^[A-F0-9]{12}$/.test(code);

  async function run(verify: boolean) {
    if (running.current || granted || !validEmail || (verify && (!sent || !validCode))) return;
    running.current = true;
    setBusy(true); setError(''); setCode('');
    try {
      await recoverWithSfu(supabase, accountId, email, verify ? code : undefined);
      // Only the gate's check with a fresh token can render the account.
      if (verify) setGranted(true);
      else setSent(true);
    } catch (cause) {
      setError(setupErrorMessage(cause));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  if (granted) return <View style={{ gap: 12 }}>
    <Text accessibilityLiveRegion="polite" style={styles.body}>Code accepted. If Clu hasn’t opened, check your sign-in again.</Text>
    <ModerationButton title="Check sign-in again" primary onPress={back} />
  </View>;

  return <View style={{ gap: 12 }}>
    <Text accessibilityRole="header" style={styles.heading}>Sign in with your SFU email</Text>
    <Text style={styles.body}>Enter the SFU email you verified on this Clu account. You don’t need another signed-in device.</Text>
    <Text style={styles.value}>Verified SFU email</Text>
    <TextInput accessibilityLabel="Verified SFU email" value={email} editable={!busy}
      {...(Platform.OS === 'web' && showEmailError && { 'aria-invalid': true, 'aria-describedby': emailErrorId })}
      keyboardType="email-address" autoCapitalize="none" autoCorrect={false} placeholder="student@sfu.ca"
      autoComplete="off" returnKeyType="done" onSubmitEditing={() => { if (!sent) void run(false); }}
      placeholderTextColor="#88797B" style={styles.input}
      onChangeText={value => { setEmail(value); setSent(false); setCode(''); setError(''); }} />
    {showEmailError && <Text id={emailErrorId} accessibilityLiveRegion="polite" style={styles.small}>Enter your @sfu.ca address without a plus tag.</Text>}
    {sent && <>
      <Text accessibilityLiveRegion="polite" style={styles.body}>If this address matches, check your SFU inbox and Spam for “Your one-time Clu sign-in code”. Enter the newest code here within 10 minutes.</Text>
      <Text style={styles.value}>SFU recovery code</Text>
      <TextInput accessibilityLabel="SFU recovery code" value={code} editable={!busy}
        autoCapitalize="characters" autoCorrect={false} spellCheck={false} autoComplete="one-time-code"
        returnKeyType="done" onSubmitEditing={() => void run(true)}
        placeholder="12 characters" placeholderTextColor="#88797B" style={styles.input}
        onChangeText={value => setCode(value.toUpperCase().replace(/[\s-]/g, '').slice(0, 12))} />
      <ModerationButton title="Verify SFU code and sign in" primary disabled={busy || !validCode}
        onPress={() => void run(true)} />
    </>}
    {!!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
    <ModerationButton title={sent ? 'Resend SFU code' : 'Send SFU code'} primary={!sent}
      disabled={busy || !validEmail} onPress={() => void run(false)} />
    <Text style={styles.small}>Student access lasts up to 8 hours on this device. Security changes still require your authenticator.</Text>
    <Text style={styles.small}>Staff and students who use SFU email to sign in need another recovery option.</Text>
    <ModerationButton title="Back to sign-in" disabled={busy} onPress={back} />
    <ModerationButton title="Other recovery options" disabled={busy} onPress={help} />
  </View>;
}
