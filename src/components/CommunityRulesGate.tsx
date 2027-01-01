import AsyncStorage from '@react-native-async-storage/async-storage';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { COMMUNITY_RULES_VERSION } from '@/content/legalDocuments';
import { DeleteAccountButton } from '@/context/AccountDeletionProvider';
import { useAuth } from '@/context/AuthContext';
import { env } from '@/lib/env';
import LegalLinks from './LegalLinks';
import { LoadingState } from './LoadingState';
import { ModerationButton, moderationStyles as styles } from './ModerationShell';

export default function CommunityRulesGate({ children }: { children: ReactNode }) {
  const { session, isRestoringSession, restorationError, isPasswordRecovery } = useAuth();
  if (env.appEnvironment !== 'production' || !session || isRestoringSession || restorationError || isPasswordRecovery) {
    return <>{children}</>;
  }

  // Remount before the new account can render a route or reuse an old storage result.
  const userId = session.user.id;
  return <Agreement key={userId} userId={userId}>{children}</Agreement>;
}

function Agreement({ userId, children }: { userId: string; children: ReactNode }) {
  const { signOut } = useAuth();
  const insets = useSafeAreaInsets();
  // Use the existing account-deletion namespace. Only the accepted version is stored.
  const key = `campusclutch:${env.supabaseUrl}:${userId.toLowerCase()}:community-rules`;
  const [state, setState] = useState<'checking' | 'review' | 'accepted'>('checking');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  useEffect(() => {
    let current = true;
    void AsyncStorage.getItem(key).then(version => {
      if (current) setState(version === COMMUNITY_RULES_VERSION ? 'accepted' : 'review');
    }).catch(() => { if (current) setState('review'); });
    return () => { current = false; };
  }, [key]);

  async function respond(agree: boolean) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      if (agree) {
        await AsyncStorage.setItem(key, COMMUNITY_RULES_VERSION);
        setState('accepted');
      } else {
        const failure = await signOut();
        if (failure) throw failure;
      }
    } catch {
      setError(agree ? 'Couldn’t save your choice. Check device storage and try again.' : 'Couldn’t sign out. Please try again.');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  if (state === 'accepted') return <>{children}</>;
  if (state === 'checking') return <LoadingState title="Opening Clu" fullScreen />;
  return <ScrollView style={styles.screen} contentContainerStyle={{
    flexGrow: 1, justifyContent: 'center', paddingHorizontal: 20,
    paddingTop: insets.top + 20, paddingBottom: insets.bottom + 20,
  }}>
    <StatusBar style="dark" />
    <View style={[styles.card, { width: '100%', maxWidth: 460, alignSelf: 'center' }]}>
      <Text accessibilityRole="header" style={styles.heading}>Clu community rules</Text>
      <Text style={styles.body}>Respect other students. Don’t harass, threaten or scam anyone, or share someone else’s private information.</Text>
      <Text style={styles.body}>No public nudity, non-newsworthy graphic violence or child sexual abuse or exploitation.</Text>
      <Text style={styles.body}>Use Report or Block for unsafe contact. Report child safety concerns immediately. Never send abusive images.</Text>
      <LegalLinks disabled={busy} />
      <Text style={styles.small}>By continuing, you agree to Clu’s Terms, including these rules. Your choice is saved for this account on this device.</Text>
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      <ModerationButton title="Agree and continue" primary disabled={busy} onPress={() => void respond(true)} />
      <ModerationButton title="Decline and sign out" disabled={busy} onPress={() => void respond(false)} />
      {!busy && <DeleteAccountButton variant="profile" />}
    </View>
  </ScrollView>;
}
