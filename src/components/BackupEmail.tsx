import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Platform, Text, TextInput, View } from 'react-native';
import { useAuth } from '../context/AuthContext';
import {
  backupEmailError, backupRefreshRetry, canRetryBackupCode, getBackupStatus, isBackupSendUncertain,
  setupErrorMessage, updateBackup, type BackupStatus,
} from '../lib/mfa';
import { supabase } from '../lib/supabase';
import { ModerationButton, moderationStyles as styles } from './ModerationShell';

type EmailForm = { accountId: string; cancel(): void } & (
  | { mode: 'signin'; help(): void }
  | { mode: 'setup'; current: BackupStatus; finish(confirmed: boolean): void; onFocusChange(focused: boolean): void }
);

export function BackupEmailForm(props: EmailForm) {
  const { session } = useAuth();
  const [email, setEmail] = useState('');
  const [canVerify, setCanVerify] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [retry, setRetry] = useState<(() => Promise<void>) | null>(null);
  const running = useRef(false);
  const emailErrorId = useId();
  const message = backupEmailError(email, session?.user.email);
  const showError = !!email && !!message;
  const validCode = /^[A-F0-9]{12}$/.test(code);
  const setup = props.mode === 'setup';
  const changing = setup && props.current.status === 'configured';

  async function run(verify: boolean) {
    if (running.current || checking || message || (verify && (!canVerify || !validCode))) return;
    running.current = true;
    setBusy(true); setError(''); setCode('');
    try {
      if (props.mode === 'setup') {
        await updateBackup(supabase, props.accountId, verify
          ? { action: 'verify-backup-setup', email, code }
          : { action: 'send-backup-setup', email, revision: props.current.revision });
        if (verify) props.finish(true);
      } else {
        await updateBackup(supabase, props.accountId, verify
          ? { action: 'verify-backup-email', email, code }
          : { action: 'send-backup-email', email });
        if (verify) setChecking(true);
      }
      if (!verify) setCanVerify(true);
    } catch (cause) {
      // A lost confirmation can consume both the proof and the revision.
      // Unmount the form and re-read settings before another send.
      if (props.mode === 'setup' && verify && !canRetryBackupCode(cause)) {
        props.finish(false);
      } else {
        if (!verify && isBackupSendUncertain(cause)) setCanVerify(true);
        const refresh = backupRefreshRetry(cause);
        if (refresh) {
          setChecking(true);
          setRetry(() => refresh);
        }
        setError(setupErrorMessage(cause));
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function retrySignIn() {
    if (!retry || running.current) return;
    running.current = true;
    setBusy(true); setError('');
    try {
      await retry();
      setRetry(null);
    } catch (cause) {
      const refresh = backupRefreshRetry(cause);
      setRetry(() => refresh);
      setError(setupErrorMessage(cause));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  if (checking) return <View style={{ gap: 12 }}>
    <Text accessibilityLiveRegion="polite" style={styles.body}>{error || (busy
      ? 'Checking this sign-in…' : 'If Clu hasn’t opened, check your sign-in again.')}</Text>
    {retry && <ModerationButton title="Retry sign-in" primary disabled={busy} onPress={() => void retrySignIn()} />}
    <ModerationButton title={retry ? 'Back to sign-in' : 'Check sign-in again'} primary={!retry} disabled={busy} onPress={props.cancel} />
  </View>;

  return <View style={{ gap: 12 }}>
    <Text accessibilityRole="header" style={styles.subheading}>{setup
      ? changing ? 'Change backup email' : 'Add backup email'
      : 'Sign in with your backup email'}</Text>
    <Text style={styles.body}>{setup
      ? 'Use any other inbox you control. Choose one you can reach even if you lose access to your sign-in account.'
      : 'Enter your verified backup email. If you haven’t added one, eligible accounts can use a separate SFU email already verified with Clu.'}</Text>
    {setup && <Text style={styles.small}>To use this backup email, update Clu on your devices or sign in on the web.</Text>}
    {changing && <Text style={styles.small}>Your current backup email stays active until you verify its replacement.</Text>}
    <Text style={styles.value}>Backup email</Text>
    <TextInput accessibilityLabel="Backup email" value={email} editable={!busy}
      {...(Platform.OS === 'web' && showError && { 'aria-invalid': true, 'aria-describedby': emailErrorId })}
      keyboardType="email-address" autoCapitalize="none" autoCorrect={false} placeholder="backup@example.com"
      autoComplete="off" returnKeyType="done" onSubmitEditing={() => { if (!canVerify) void run(false); }}
      onFocus={() => { if (setup && !canVerify) props.onFocusChange(true); }}
      onBlur={() => { if (setup) props.onFocusChange(false); }}
      placeholderTextColor="#88797B" style={[styles.input, { minHeight: 56, textAlignVertical: 'center' }]}
      onChangeText={value => { setEmail(value); setCanVerify(false); setCode(''); setError(''); }} />
    {showError && <Text id={emailErrorId} accessibilityLiveRegion="polite" style={styles.error}>{message}</Text>}
    {canVerify && <>
      <Text accessibilityLiveRegion="polite" style={styles.small}>{setup
        ? 'Check your backup inbox and Spam for “Verify your Clu backup email”. Enter the latest code within 10 minutes.'
        : 'If this address matches, check your inbox and Spam for “Your one-time Clu sign-in code”. Enter the latest code here within 10 minutes.'}</Text>
      <Text style={styles.value}>Backup email code</Text>
      <TextInput accessibilityLabel="Backup email code" value={code} editable={!busy}
        autoCapitalize="characters" autoCorrect={false} spellCheck={false} autoComplete="one-time-code"
        onFocus={() => { if (setup) props.onFocusChange(true); }} onBlur={() => { if (setup) props.onFocusChange(false); }}
        returnKeyType="done" onSubmitEditing={() => void run(true)}
        placeholder="12 characters" placeholderTextColor="#88797B"
        style={[styles.input, { minHeight: 56, textAlignVertical: 'center', letterSpacing: 2 }]}
        onChangeText={value => setCode(value.toUpperCase().replace(/[\s-]/g, '').slice(0, 12))} />
      <ModerationButton title={setup ? 'Verify backup email' : 'Verify code and sign in'} primary disabled={busy || !validCode}
        onPress={() => void run(true)} />
    </>}
    {!!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
    <ModerationButton title={canVerify ? 'Resend code' : setup ? 'Send verification code' : 'Send sign-in code'} primary={!canVerify}
      disabled={busy || !!message} onPress={() => void run(false)} />
    {!setup && <Text style={styles.small}>Access lasts up to 8 hours on this device. Staff accounts require their authenticator.</Text>}
    <ModerationButton title={setup ? 'Cancel' : 'Back to sign-in'} disabled={busy} onPress={props.cancel} />
    {!setup && <ModerationButton title="Other recovery options" disabled={busy} onPress={props.help} />}
  </View>;
}

type SettingsProps = { accountId: string; onFocusChange(focused: boolean): void; children: ReactNode };

export function BackupEmailSettings({ accountId, onFocusChange, children }: SettingsProps) {
  const [current, setCurrent] = useState<BackupStatus | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);

  useEffect(() => {
    let active = true;
    void getBackupStatus(supabase, accountId).then(result => {
      if (active) setCurrent(result);
    }).catch(cause => { if (active) setError(setupErrorMessage(cause)); });
    return () => { active = false; };
  }, [accountId, attempt]);

  function reload() {
    onFocusChange(false);
    setError(''); setEditing(false); setRemoving(false); setCurrent(null);
    setAttempt(value => value + 1);
  }

  async function remove() {
    if (running.current || (current?.status !== 'configured' && current?.status !== 'inactive')) return;
    running.current = true;
    setBusy(true);
    try {
      await updateBackup(supabase, accountId, { action: 'remove-backup-email', revision: current.revision });
      reload();
    } catch (cause) {
      // If the response was lost, recheck before offering another removal.
      setError(setupErrorMessage(cause)); setCurrent(null); setRemoving(false);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  if (current && editing) return <BackupEmailForm mode="setup" accountId={accountId}
    current={current} cancel={reload} onFocusChange={onFocusChange}
    finish={confirmed => { setUnconfirmed(!confirmed); reload(); }} />;
  if (removing) return <View style={styles.notice}>
    <Text accessibilityRole="header" style={styles.subheading}>Remove your backup email?</Text>
    <Text style={styles.body}>Your authenticator stays on. A separate verified SFU email can receive sign-in codes again if your account qualifies.</Text>
    <ModerationButton title="Confirm email removal" disabled={busy} primary onPress={() => void remove()} />
    <ModerationButton title="Cancel" disabled={busy} onPress={() => setRemoving(false)} />
  </View>;

  const configured = current?.status === 'configured';
  const inactive = current?.status === 'inactive';
  return <>
    {current?.status !== 'ineligible' && <View style={[styles.notice, { backgroundColor: '#F8F5F4' }]}>
      <Text accessibilityRole="header" style={styles.subheading}>Backup email</Text>
      {!current ? error ? <>
        <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>
        <ModerationButton title="Check backup email again" onPress={reload} />
      </> : <Text style={styles.small}>Checking backup email…</Text> : <>
        {unconfirmed && <Text accessibilityLiveRegion="polite" style={styles.small}>We couldn’t confirm your change. Here’s your current backup status.</Text>}
        {inactive ? <Text accessibilityLiveRegion="polite" style={styles.body}>
          Your saved backup email is inactive. It can’t receive Clu sign-in codes. Remove it to clear the old settings.
        </Text> : <>
          <Text accessibilityLiveRegion="polite" style={styles.body}>{configured
            ? 'Your backup email is verified. Only this address can receive backup sign-in codes.'
            : 'Add a different email to receive sign-in codes if you lose your authenticator. Until then, eligible accounts can use a separate verified SFU email.'}</Text>
          <Text style={styles.small}>At sign-in, choose <Text style={{ fontWeight: '700' }}>Use my backup email</Text> for up to eight hours of access. Security changes still require your authenticator.</Text>
          <ModerationButton title={configured ? 'Change backup email' : 'Add backup email'} primary onPress={() => { setUnconfirmed(false); setEditing(true); }} />
        </>}
        {(configured || inactive) && <ModerationButton title="Remove backup email" onPress={() => { setUnconfirmed(false); setRemoving(true); }} />}
      </>}
    </View>}
    {children}
  </>;
}
