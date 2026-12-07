import { useEffect, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { finishSocialSignIn } from '@/lib/socialSignIn';
import { LoadingState } from '@/components/LoadingState';

export default function SocialCallback() {
  const { code, error, error_code } = useLocalSearchParams<{ code?: string; error?: string; error_code?: string }>();
  const [failure, setFailure] = useState('');
  const router = useRouter();
  useEffect(() => {
    let active = true;
    if (error || error_code || typeof code !== 'string' || !code.length || code.length > 2048) {
      setFailure('Sign-in was interrupted. You can try again or use your email.');
    } else {
      setFailure('');
      finishSocialSignIn(code).catch(() => {
        if (active) setFailure('Unable to finish sign-in. Please try again on the device where you started.');
      });
    }
    return () => { active = false; };
  }, [code, error, error_code]);
  return <View style={styles.screen}>
    {failure ? <>
      <Text accessibilityRole="alert" style={styles.message}>{failure}</Text>
      <Pressable accessibilityRole="button" onPress={() => router.replace('/sign-in')} style={styles.button}>
        <Text style={styles.label}>Return to Sign In</Text>
      </Pressable>
    </> : <LoadingState title="Finishing sign-in" />}
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, gap: 16, backgroundColor: '#FFFFFF' },
  message: { maxWidth: 420, fontSize: 16, textAlign: 'center', color: '#2B2525' },
  button: { padding: 14, borderRadius: 12, backgroundColor: '#9B1C31' },
  label: { fontSize: 16, fontWeight: '700', color: '#FFFFFF' },
});
