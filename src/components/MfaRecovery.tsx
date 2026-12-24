import { useRef, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { emailRecovery, setupErrorMessage } from '../lib/mfa';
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
};

export default function MfaRecovery({ accountId, cancel }: Props) {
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
    <Text accessibilityRole="header" style={styles.heading}>Recover access</Text>
    {!!hint && <Text style={styles.subheading}>Clu account · {hint}</Text>}
    {reference ? <>
      <Text style={styles.body}>Email confirmed. Contact support@joinclu.app with this reference within 24 hours for an independent ownership check.</Text>
      <Text selectable style={styles.subheading}>{reference}</Text>
      <Text style={styles.small}>Your account is still locked. Never send a code, setup key or QR image to support.</Text>
    </> : <>
      <Text style={styles.body}>This code goes to your Clu sign-in email. Use it to get help from support. It won’t sign you in here.</Text>
      {sent && <Text accessibilityLiveRegion="polite" style={styles.small}>Email sent. The newest code works once for 10 minutes. Check Spam too.</Text>}
      <ModerationButton title={sent ? 'Send a new code' : 'Email a recovery code'}
        disabled={busy} onPress={() => void run(true)} />
      {!support && <ModerationButton title="Get help from support" disabled={busy} onPress={() => setSupport(true)} />}
      {support && <Text style={styles.body}>Enter the code here only to get a support reference. This uses the code and keeps your account locked until ownership is checked.</Text>}
      {support && <>
        <Text style={styles.value}>Email recovery code</Text>
        <TextInput accessibilityLabel="Email recovery code" value={code} editable={!busy}
          autoCapitalize="characters" autoCorrect={false} spellCheck={false} autoComplete="off" placeholder="12 characters" placeholderTextColor="#88797B"
          onChangeText={value => setCode(value.toUpperCase().replace(/[\s-]/g, '').slice(0, 12))}
          returnKeyType="done" style={[styles.input, { minHeight: 56, textAlignVertical: 'center', letterSpacing: 2 }]} />
        <ModerationButton title="Get support reference"
          primary disabled={busy || !/^[A-F0-9]{12}$/.test(code)} onPress={() => void run(false)} />
      </>}
      {!!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
    </>}
    <ModerationButton title="Back to sign-in" disabled={busy} onPress={cancel} />
  </View>;
}
