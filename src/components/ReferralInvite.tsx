import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { env } from '../lib/env';
import { readReferralCode } from '../lib/points';
import ReferralGlass from './ReferralGlass';

export default function ReferralInvite({ userId }: { userId: string }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const mounted = useRef(false);
  const pending = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function showCode() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage('');
    try {
      const value = await readReferralCode(userId);
      if (mounted.current) setCode(value);
    } catch {
      if (mounted.current) setMessage('Couldn’t load your invite. Check your connection and try again.');
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const origin = Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.origin :
    env.appEnvironment === 'preview' ? 'https://clu--pilot.expo.app' : '';
  const link = origin && code ? origin + '/sign-up?ref=' + encodeURIComponent(code) : '';

  async function share() {
    try {
      if (Platform.OS === 'web') {
        if (navigator.share) await navigator.share({ title: 'Join me on Clu', url: link });
        else {
          await navigator.clipboard.writeText(link);
          if (mounted.current) setMessage('Invite link copied.');
        }
      } else {
        await Share.share({ message: 'Join me on Clu! Use my invite code ' + code + (link ? ' or sign up here: ' + link : ' at signup.') });
      }
    } catch (error) {
      if (mounted.current && !(error instanceof Error && error.name === 'AbortError')) {
        setMessage('You can copy and send the invite code shown above.');
      }
    }
  }

  return <ReferralGlass><View style={styles.content}>
    <Text accessibilityRole="header" style={styles.heading}>Invite a friend</Text>
    <Text style={styles.body}>Earn 50 points when a friend signs up with your code and verifies their email.</Text>
    {code ? <Text selectable accessibilityLabel={'Your invite code: ' + code} style={styles.code}>{code}</Text> : null}
    <Pressable accessibilityRole="button" disabled={busy} accessibilityState={{ disabled: busy, busy }}
      style={({ pressed }) => [styles.button, (pressed || busy) && styles.pressed]}
      onPress={code ? share : showCode}>
      <Text style={styles.buttonText}>{busy ? 'Getting invite…' : code ? 'Share invite' : 'Get my invite code'}</Text>
    </Pressable>
    {!!message && <Text accessibilityLiveRegion="polite" style={styles.body}>{message}</Text>}
  </View></ReferralGlass>;
}

const styles = StyleSheet.create({
  content: { gap: 8 }, heading: { fontSize: 19, fontWeight: '800', color: '#48252F' },
  body: { fontSize: 15, lineHeight: 21, color: '#59464B' },
  code: { fontSize: 18, fontWeight: '700', color: '#582436', letterSpacing: 1 },
  button: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 16,
    marginTop: 3, borderRadius: 22, backgroundColor: '#85273A' },
  buttonText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 }, pressed: { opacity: .8 },
});
