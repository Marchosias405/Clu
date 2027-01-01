import { serverNow } from '../lib/serverClock';
import ProfileActionRow from '../components/ProfileActionRow';
import { LoadingState, LoadingNotice } from '@/components/LoadingState';
import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Modal, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { reconcileDeletedSession } from '../lib/supabase';
import { useAuth } from './AuthContext';
import { ModerationButton, moderationStyles as styles } from '../components/ModerationShell';
import { clearDeletedAccountDrafts, clearDeletionReceipt, confirmAccountDeletion, finishAccountDeletion, readDeletionReceipt } from '../lib/accountDeletion';
import type { DeletionReceipt } from '../lib/accountDeletion';
import { completeDeletionPopup, deletionProviders, providerNames, verifyDeletionProvider, type DeletionCode, type DeletionVerification } from '../lib/deletionVerification';
import { verifiedTotpFactors } from '../lib/mfa';
import type { SocialProvider } from '../lib/socialSignIn';

const Context = createContext<() => void>(() => undefined);
export function DeleteAccountButton({ variant = 'default' }: { variant?: 'default' | 'profile' } = {}) {
  const open = useContext(Context);
  if (variant === 'profile') return <ProfileActionRow label="Delete account" icon="trash-outline" onPress={open} />;
  return <ModerationButton title="Delete account" onPress={open} />;
}
export function AccountDeletionProvider({ children }: { children: React.ReactNode }) {
  const { user, draftSessionId, retrySessionRestore } = useAuth();
  const principal = user ? user.id + ':' + (draftSessionId ?? '') : null;
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [receipt, setReceipt] = useState<DeletionReceipt | null>(null);
  const [error, setError] = useState('');
  const [password, setPassword] = useState('');
  const [verification, setVerification] = useState<DeletionVerification | null>(null);
  const [verifying, setVerifying] = useState<SocialProvider | null>(null);
  const [authenticator, setAuthenticator] = useState<DeletionCode | null>(null);
  const factors = verification ? verification.factors : verifiedTotpFactors(user);
  const factor = factors.find(item => item.id === authenticator?.factorId) ?? factors[0];
  const code = authenticator && authenticator.factorId === factor?.id ? authenticator.code : '';
  const needsCode = !!factor && !/^\d{6}$/.test(code);
  const providers = deletionProviders(user);
  const passwordAllowed = !providers.length || user?.app_metadata?.provider === 'email' ||
    user?.app_metadata?.providers?.includes('email') || user?.identities?.some(identity => identity.provider === 'email');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [recovery, setRecovery] = useState<'unavailable' | 'retry' | null>(null);
  const [formOwner, setFormOwner] = useState(principal);
  const livePrincipal = useRef(principal);
  livePrincipal.current = principal;
  if (formOwner !== principal) {
    setFormOwner(principal);
    setVerification(null);
    setAuthenticator(null);
    setPassword('');
    setConfirmation('');
    setOpen(false);
    setDone(false);
    setError('');
    setRecovery(null);
  }
  const running = useRef(false);
  const codeInput = useRef<TextInput>(null);
  const confirmationInput = useRef<TextInput>(null);
  const insets = useSafeAreaInsets();
  const load = async () => {
    setError('');
    try { setReceipt(await readDeletionReceipt()); setLoaded(true); setError(''); }
    catch { setError('Unable to load your saved account deletion. Please retry.'); }
  };
  useEffect(() => { completeDeletionPopup(); void load(); }, []);
  useEffect(() => {
    livePrincipal.current = principal;
    return () => { livePrincipal.current = null; };
  }, [principal]);
  useEffect(() => {
    if (!verification) return;
    const timer = setTimeout(() => {
      setVerification(null);
      setAuthenticator(null);
      setConfirmation('');
      if (!running.current) setError('Verification expired. Verify your account again.');
    }, Math.max(0, verification.expiresAt - serverNow()));
    return () => { clearTimeout(timer); verification.dispose(); };
  }, [verification]);
  async function verify(provider: SocialProvider) {
    if (!user || running.current || (receipt && receipt.userId !== user.id)) return;
    Keyboard.dismiss();
    running.current = true;
    setVerifying(provider); setBusy(true); setError(''); setPassword(''); setConfirmation(''); setAuthenticator(null);
    try {
      const result = await verifyDeletionProvider(user, provider);
      if (livePrincipal.current !== principal) { result.dispose(); return; }
      setVerification(result);
    } catch (e) {
      if (livePrincipal.current === principal) setError(e instanceof Error ? e.message : 'Unable to verify. Try again.');
    } finally {
      running.current = false; setVerifying(null); setBusy(false);
    }
  }
  async function finish(value: DeletionReceipt) {
    const status = await finishAccountDeletion(value);
    if (status === 'complete') {
      // Clear only this account's local drafts, and sign out before the next
      // student can use the app. Keep the receipt if local cleanup fails.
      await clearDeletedAccountDrafts(value.userId);
      await reconcileDeletedSession(value.userId);
      await retrySessionRestore();
      if (!await clearDeletionReceipt(value)) { await load(); return; }
      setReceipt(null);
      const showCompletion = livePrincipal.current === null || livePrincipal.current.startsWith(value.userId + ':');
      setDone(showCompletion); setOpen(showCompletion); setRecovery(null);
    } else if (status === 'unconfirmed') {
      setRecovery('unavailable'); setConfirmation('');
    } else { setError('Cleanup is in progress. You can close the app and check again later.'); }
  }
  async function forgetUnavailableReceipt() {
    if (running.current || !receipt || recovery !== 'unavailable') return;
    running.current = true; setBusy(true); setError('');
    try {
      if (!await clearDeletionReceipt(receipt)) { await load(); return; }
      setReceipt(null); setRecovery(null); setConfirmation(''); setOpen(false);
    } catch { setError('Unable to remove the saved receipt. Please try again.'); }
    finally { running.current = false; setBusy(false); }
  }
  async function run(confirm: boolean) {
    if (running.current) return;
    Keyboard.dismiss();
    running.current = true; setBusy(true); setError('');
    try {
      let value = receipt;
      if (!confirm) setRecovery(null);
      if (confirm) {
        if (!user?.email || confirmation !== 'DELETE' || !(verification || (passwordAllowed && password))) {
          throw new Error('Confirm your identity and type DELETE.');
        }
        if (needsCode) throw new Error('Enter the six-digit code from your authenticator app.');
        value = await confirmAccountDeletion(user.id, user.email, verification ?? password, receipt,
          saved => { setReceipt(saved); setRecovery(null); }, next => { setReceipt(next); setRecovery(null); },
          () => livePrincipal.current === principal, factor ? { factorId: factor.id, code } : undefined);
      }
      if (value) await finish(value);
    } catch (e) {
      if (!confirm || livePrincipal.current === principal) setError(e instanceof Error ? e.message : 'Unable to finish deletion. Please retry.');
    } finally {
      setVerification(null); setConfirmation('');
      setPassword(''); setAuthenticator(null); running.current = false; setBusy(false);
    }
  }
  function keepAccount() {
    if (running.current || receipt) return;
    Keyboard.dismiss();
    setVerification(null); setPassword(''); setAuthenticator(null);
    setConfirmation(''); setError(''); setOpen(false);
  }
  // Keep the current tab (or onboarding/standing gate) mounted during a
  // cancellable confirmation. A saved receipt still blocks normal app access.
  const confirming = loaded && open && !done && !receipt;
  const screen = <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView nativeID="clu-profile-scroll-deletion" style={{ flex: 1 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={[styles.content, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }, !loaded && { flexGrow: 1, justifyContent: 'center' }]}>
        {loaded && <Text accessibilityRole="header" style={styles.heading}>{done ? 'Account deleted' : recovery === 'unavailable' ? 'Deletion status unavailable' : receipt ? 'Finishing account deletion' : 'Delete your account?'}</Text>}
        {!loaded ? error ? <>
          <Text accessibilityRole="header" style={styles.heading}>Unable to open Clu</Text>
          <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>
          <ModerationButton title="Retry" onPress={() => { void load(); }} />
        </> : <LoadingState title="Opening Clu" /> : done ? <>
          <Text style={styles.body}>Your account and photo have been removed. Past messages remain as “Deleted student”.</Text>
          <ModerationButton title="Return to sign in" primary onPress={() => { setOpen(false); setDone(false); }} />
        </> : <>
          {!receipt && <>
            <Text style={styles.body}>This permanently removes your profile, photo, courses and reviews. Open requests are cancelled and unaccepted offers are withdrawn.</Text>
            <Text style={styles.body}>Your past messages stay in other students’ inboxes as “Deleted student”. Shared job history and private safety records are kept.</Text>
            <View style={styles.notice}><Text style={styles.value}>Your remaining points are saved. Verify the same email when you return to restore them. You won’t get another 100 welcome points.</Text></View>
            <Text style={styles.body}>Finish or cancel any accepted jobs first. Admins must arrange a handover.</Text>
          </>}
          {receipt && (recovery === 'unavailable' ? <>
            <Text style={styles.body}>This receipt may have expired, or your original request may not have reached us. Receipts expire 90 days after cleanup finishes.</Text>
            <Text style={styles.body}>You can check again or remove the receipt from this device. Any accepted deletion will continue.</Text>
          </> : <Text style={styles.body}>Your receipt is saved on this device. You can check it while cleanup is pending and for 90 days after it finishes.</Text>)}
          {(!receipt || recovery === 'retry') && <>
            <Text style={styles.subheading}>Confirm it’s you</Text>
            <Text style={styles.body}>{user?.email ?? 'Sign in to the account that started this deletion.'}</Text>
            {verification ? (
              <Text accessibilityLiveRegion="polite" style={styles.body}>Verified with {providerNames[verification.provider]}. Confirm within five minutes.</Text>
            ) : providers.length > 0 && <>
              <Text style={styles.body}>Choose the account linked to this email. You’ll return here to confirm deletion.</Text>
              {providers.map(provider => (
                <ModerationButton key={provider} title={'Verify with ' + providerNames[provider]}
                  disabled={busy} onPress={() => { void verify(provider); }} />
              ))}
              {passwordAllowed && <Text style={styles.body}>Or enter your Clu password.</Text>}
            </>}
            {!verification && passwordAllowed && <TextInput accessibilityLabel="Account password" placeholder="Password" placeholderTextColor="#635C5C" secureTextEntry
              autoCapitalize="none" autoCorrect={false} returnKeyType="next" submitBehavior="submit"
              onSubmitEditing={() => (factor ? codeInput : confirmationInput).current?.focus()} value={password} onChangeText={setPassword} editable={!busy}
              style={[styles.input, { minHeight: 52, textAlignVertical: 'center' }]} />}
            {(verification || passwordAllowed) && <>
              {factor && <>
                <Text style={styles.body}>Enter a new six-digit code from your authenticator app.</Text>
                {factors.length > 1 && factors.map((item, index) => (
                  <ModerationButton key={item.id} primary={factor.id === item.id} disabled={busy}
                    title={(factor.id === item.id ? 'Selected · ' : '') + (item.friendly_name || 'Authenticator ' + (index + 1))}
                    onPress={() => { setAuthenticator({ factorId: item.id, code: '' }); codeInput.current?.focus(); }} />
                ))}
                <TextInput ref={codeInput} accessibilityLabel="Authenticator code" placeholder="6-digit code" placeholderTextColor="#635C5C"
                  value={code} onChangeText={value => setAuthenticator({ factorId: factor.id, code: value.replace(/\D/g, '').slice(0, 6) })}
                  keyboardType="number-pad" autoComplete="off" autoCorrect={false} editable={!busy}
                  returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => confirmationInput.current?.focus()}
                  style={[styles.input, { minHeight: 52, textAlignVertical: 'center' }]} />
              </>}
              <Text style={styles.body}>Type DELETE to confirm.</Text>
              <TextInput ref={confirmationInput} accessibilityLabel="Type DELETE to confirm" placeholder="DELETE" placeholderTextColor="#635C5C" autoCapitalize="characters" autoCorrect={false}
                returnKeyType="done" onSubmitEditing={Keyboard.dismiss}
                value={confirmation} onChangeText={setConfirmation} editable={!busy} style={[styles.input, { minHeight: 52, textAlignVertical: 'center' }]} />
              <ModerationButton title="Permanently delete account" primary disabled={busy || needsCode || confirmation !== 'DELETE' || (!verification && !password) || !user?.email}
                onPress={() => { void run(true); }} />
            </>}
          </>}
          {receipt && <ModerationButton title="Check deletion status" disabled={busy} onPress={() => { void run(false); }} />}
          {receipt && recovery === 'unavailable' && <>
            {user?.id === receipt.userId && <ModerationButton title="Retry confirmation" disabled={busy} onPress={() => { setError(''); setRecovery('retry'); }} />}
            <ModerationButton title="Remove saved receipt" disabled={busy} onPress={() => { void forgetUnavailableReceipt(); }} />
          </>}
          {!receipt && <ModerationButton title="Keep my account" disabled={busy} onPress={keepAccount} />}
          {busy && <LoadingNotice label={verifying ? 'Verifying with ' + providerNames[verifying] : receipt ? 'Checking deletion status' : 'Deleting account'} />}
        </>}
        {loaded && !!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
      </ScrollView>
    </KeyboardAvoidingView>;
  return <Context.Provider value={() => { Keyboard.dismiss(); setOpen(true); setDone(false); setError(''); setConfirmation(''); setPassword(''); }}>
    {loaded && !receipt && !done ? children : screen}
    {confirming && <Modal visible animationType="slide" onRequestClose={keepAccount}>
      {screen}
    </Modal>}
  </Context.Provider>;
}
