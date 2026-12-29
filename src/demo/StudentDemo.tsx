import { reloadAppAsync } from 'expo';
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Session } from '@supabase/supabase-js';
import { SampleAuthProvider } from '@/context/AuthContext';
import { privateDrafts } from '@/lib/privateDrafts';
import { startStudentDemo } from '@/lib/supabase';
import { demoSession, enterWhenIdle, entryBusy, subscribeDemo } from './mode';

export function useAuthEntry() {
  const busy = useSyncExternalStore(subscribeDemo, entryBusy, entryBusy);
  return { busy, enter: enterWhenIdle };
}

export function useStudentDemo() {
  return useSyncExternalStore(subscribeDemo, demoSession, demoSession);
}

export function DemoButton({ disabled }: { disabled: boolean }) {
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const open = async () => {
    setOpening(true);
    setFailed(false);
    try {
      await startStudentDemo();
    } catch {
      setFailed(true);
    } finally {
      setOpening(false);
    }
  };
  return <View style={styles.option}>
    <Pressable accessibilityRole="button" disabled={opening || disabled} onPress={open}
      style={({ pressed }) => [styles.button, (disabled || pressed) && styles.dim]}>
      <Text style={styles.action}>{opening ? 'Opening demo…' : 'Explore demo'}</Text>
    </Pressable>
    <Text style={styles.caption}>Try verified student features with fictional data. Changes reset on exit.</Text>
    {failed && <Text accessibilityRole="alert" style={styles.caption}>Couldn’t open the demo. Reopen Clu while signed out.</Text>}
  </View>;
}

export function StudentDemo({ session, children }: { session: Session; children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const { bottom } = useSafeAreaInsets();
  useEffect(() => {
    let active = true;
    void privateDrafts.setSession(session).then(() => { if (active) setReady(true); }, () => setFailed(true));
    return () => { active = false; };
  }, [session]);
  async function exit() {
    // Discard the entire sample runtime, including delayed screen callbacks.
    // The next app load starts normally. No sign-out against a live account.
    try {
      if (Platform.OS === 'web') window.location.replace('/sign-in');
      else await reloadAppAsync('Exit student demo');
    } catch { setFailed(true); }
    return null;
  }
  return <View style={styles.shell}>
    <View style={styles.content}>
      {ready && <SampleAuthProvider session={session} exit={exit}>{children}</SampleAuthProvider>}
    </View>
    <View style={[styles.bar, { paddingBottom: bottom }]}>
      <Text style={styles.label}>{failed ? 'Close and reopen Clu to exit.' : 'Demo with fictional data'}</Text>
      <Pressable accessibilityRole="button" onPress={exit} style={styles.exit}><Text style={styles.action}>Exit demo</Text></Pressable>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  option: { borderTopWidth: 1, borderColor: '#EADDD9', paddingTop: 12, gap: 6 },
  button: { minHeight: 44, backgroundColor: '#F8ECEC', borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  action: { fontWeight: '800', color: '#891D31', fontSize: 15 },
  caption: { color: '#605454', fontSize: 13, lineHeight: 18, textAlign: 'center' },
  dim: { opacity: 0.6 },
  shell: { backgroundColor: '#FFF2E7', flex: 1 },
  content: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, borderTopWidth: 1, borderColor: '#EADDD9' },
  label: { flex: 1, color: '#5D342E', fontWeight: '600', fontSize: 14 },
  exit: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 },
});
