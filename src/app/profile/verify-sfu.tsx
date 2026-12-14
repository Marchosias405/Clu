import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import ScreenHeader from '../../components/ScreenHeader';
import { useAuth } from '../../context/AuthContext';
import { useSfuVerification } from '../../context/SfuVerificationContext';
import { confirmSfuCode, requestSfuCode } from '../../lib/sfuVerification';

export default function VerifySfuScreen() {
  const { user } = useAuth();
  return user ? <VerificationForm key={user.id} userId={user.id} /> : null;
}

function VerificationForm({ userId }: { userId: string }) {
  const router = useRouter();
  const { status, refresh } = useSfuVerification();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [enteringCode, setEnteringCode] = useState(false);
  const [sentTo, setSentTo] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  async function submit() {
    if (pending.current) return;
    setMessage('');
    const normalized = email.trim().toLowerCase();
    if (!enteringCode && !/^[a-z0-9][a-z0-9._+-]*@sfu\.ca$/.test(normalized)) {
      setMessage('Enter your SFU email address ending in @sfu.ca.'); return;
    }
    const token = code.trim().toUpperCase();
    if (enteringCode && !/^[0-9A-F]{10}$/.test(token)) { setMessage('Enter the 10 characters from the latest email.'); return; }
    pending.current = true; setBusy(true);
    try {
      if (enteringCode) {
        await confirmSfuCode(userId, token);
        setCode(''); await refresh();
      } else {
        const outcome = await requestSfuCode(userId, normalized);
        if (outcome === 'already_verified') { await refresh(); return; }
        setSentTo(normalized); setCode(''); setEnteringCode(true);
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to verify right now. Try again.'); }
    finally { pending.current = false; setBusy(false); }
  }

  const back = () => router.canGoBack() ? router.back() : router.replace('/(tabs)/profile');
  return <View style={styles.page}>
    <ScreenHeader><Pressable accessibilityRole="button" accessibilityLabel="Back from SFU verification" onPress={back} style={styles.back}>
      <Ionicons name="arrow-back" size={24} color="white" /><Text style={styles.header}>SFU verification</Text>
    </Pressable></ScreenHeader>
    <KeyboardAvoidingView style={styles.page} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll}>
        <View style={styles.card}>
          {status === 'loading' ? <ActivityIndicator accessibilityLabel="Checking verification" color="#9B1C31" /> :
            status === 'error' ? <>
              <Text style={styles.title}>Unable to check verification</Text>
              <Pressable accessibilityRole="button" onPress={() => void refresh()} style={styles.button}><Text style={styles.buttonText}>Try again</Text></Pressable>
            </> : status === 'verified' ? <>
              <Ionicons name="checkmark-circle" size={38} color="#287448" />
              <Text accessibilityRole="header" style={styles.title}>SFU email verified</Text>
              <Text style={styles.body}>You can message classmates, write course reviews and view classmates’ full profiles when you both share yours.</Text>
              <Pressable accessibilityRole="button" onPress={back} style={styles.button}><Text style={styles.buttonText}>Done</Text></Pressable>
            </> : <>
              <Text accessibilityRole="header" style={styles.title}>{enteringCode ? 'Check your SFU inbox' : 'Verify your SFU email'}</Text>
              <Text style={styles.body}>{enteringCode
                ? `Look for a 10-character code in ${sentTo || 'your SFU email'}. It expires in 10 minutes. If no code arrives, contact support@joinclu.app.`
                : 'Verify once to qualify for 100 welcome points, message classmates, write course reviews and see full profiles when you and your classmates share them. You can keep using your current sign-in.'}</Text>
              <Text style={styles.label}>{enteringCode ? 'Verification code' : 'SFU email address'}</Text>
              {enteringCode ? <TextInput key="code" accessibilityLabel="Verification code" style={styles.input} editable={!busy}
                value={code} onChangeText={setCode} autoCapitalize="characters" autoCorrect={false} autoComplete="one-time-code"
                maxLength={10} returnKeyType="done" onSubmitEditing={() => void submit()} />
                : <TextInput key="email" accessibilityLabel="SFU email address" style={styles.input} editable={!busy}
                  value={email} onChangeText={setEmail} placeholder="you@sfu.ca" placeholderTextColor="#736a6d" maxLength={254}
                  keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email"
                  returnKeyType="send" onSubmitEditing={() => void submit()} />}
              {!!message && <Text accessibilityLiveRegion="polite" style={styles.error}>{message}</Text>}
              <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} disabled={busy}
                onPress={() => void submit()} style={[styles.button, busy && styles.disabled]}>
                <Text style={styles.buttonText}>{busy ? 'Please wait…' : enteringCode ? 'Verify email' : 'Send verification code'}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" disabled={busy} onPress={() => {
                setEnteringCode(!enteringCode); setMessage(''); setCode('');
              }} style={styles.secondary}><Text style={styles.link}>{enteringCode ? 'Request a new code' : 'I already have a code'}</Text></Pressable>
            </>}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  </View>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#F8F5F4' }, scroll: { padding: 20, alignItems: 'center' },
  back: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 },
  header: { color: 'white', fontSize: 20, fontWeight: '800' },
  card: { width: '100%', maxWidth: 540, borderRadius: 16, borderWidth: 1, borderColor: '#E6DDDF', padding: 24, backgroundColor: 'white', gap: 12 },
  title: { fontSize: 25, fontWeight: '800', color: '#30262A' }, body: { fontSize: 16, lineHeight: 23, color: '#5D5055' },
  label: { marginTop: 6, fontSize: 15, fontWeight: '700', color: '#30262A' },
  input: { minHeight: 48, paddingHorizontal: 12, fontSize: 17, borderWidth: 1, borderColor: '#B8A8AE', borderRadius: 8, color: '#30262A' },
  button: { minHeight: 48, alignItems: 'center', justifyContent: 'center', backgroundColor: '#90283D', borderRadius: 10 },
  buttonText: { color: 'white', fontSize: 16, fontWeight: '700' }, secondary: { minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  link: { color: '#90283D', fontSize: 15, fontWeight: '700' }, error: { color: '#8F1428', fontSize: 15 }, disabled: { opacity: 0.7 },
});
