import { useEffect, useRef, useState } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { enterWhenIdle } from '../demo/mode';
import { Image, StyleSheet, Text, View } from 'react-native';
import { MotionPressable as Pressable } from './motion';
import { availableSocialProviders, startSocialSignIn, type SocialProvider } from '@/lib/socialSignIn';

const names = { google: 'Google', discord: 'Discord' };

export default function SocialSignInButtons({ disabled, onBusy, onError, signup = false, invite = '' }: {
  disabled: boolean; onBusy: (busy: boolean) => void; onError: (error: string | null) => void;
  signup?: boolean; invite?: string;
}) {
  const [providers, setProviders] = useState<SocialProvider[]>([]);
  const [opening, setOpening] = useState<SocialProvider | null>(null);
  const busy = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    availableSocialProviders(signup, controller.signal).then(result => {
      if (!controller.signal.aborted) setProviders(result);
    }).catch(() => { /* Email sign-in stays available offline. */ });
    return () => controller.abort();
  }, [signup]);

  async function open(provider: SocialProvider) {
    if (disabled || busy.current) return;
    busy.current = true;
    setOpening(provider); onBusy(true); onError(null);
    try { await startSocialSignIn(provider, invite); }
    catch (error) { onError(error instanceof Error ? error.message : 'Unable to start sign-in. Try again.'); }
    finally { busy.current = false; setOpening(null); onBusy(false); }
  }

  if (!providers.length) return null;
  return <View style={styles.group}>
    {providers.map(provider => (
      <Pressable key={provider} accessibilityRole="button" disabled={disabled || !!opening}
        accessibilityState={{ disabled: disabled || !!opening, busy: opening === provider }}
        style={[styles.button, provider === 'google' && styles.googleButton]} onPress={() => void enterWhenIdle(() => open(provider))}>
        {provider === 'google' ? (
          <Image source={require('../assets/images/google-sign-in.png')} accessible={false}
            resizeMode="contain" style={styles.googleLogo} />
        ) : (
          <Ionicons name="logo-discord" size={20} color="#5865F2" accessible={false} />
        )}
        <Text style={[styles.text, provider === 'google' && styles.googleText]}>{opening === provider ? 'Opening' : 'Continue with'} {names[provider]}</Text>
      </Pressable>
    ))}
    <Text style={styles.divider}>or use email</Text>
  </View>;
}

const styles = StyleSheet.create({
  group: { marginBottom: 16, gap: 8 },
  button: { flexDirection: 'row', gap: 10, minHeight: 48, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: '#A4989A', backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  text: { fontSize: 16, color: '#2B2525', fontWeight: '700' },
  googleButton: { paddingHorizontal: 12, borderColor: '#747775' },
  googleLogo: { width: 20, height: 20 },
  googleText: { fontSize: 14, lineHeight: 20, fontWeight: '500', color: '#1F1F1F', flexShrink: 1 },
  divider: { fontSize: 14, color: '#635C5C', textAlign: 'center', marginTop: 6 },
});
