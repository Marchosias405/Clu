import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import ScreenHeader from '../components/ScreenHeader';
import { NotificationPage, PreferencesSection } from '../components/NotificationLayout';
import { actionButton, actionButtonText } from '../constants/actionStyles';
import { useAuth } from '../context/AuthContext';
import { androidAlertWarning, androidPushToken, connectAndroidPush, onAndroidPushReconnect, PushUnavailable } from '../lib/androidPush';
import { loadPushSettings, savePushPreference } from '../lib/notifications';
import type { PushPreference, PushSettings } from '../lib/notifications';

const labels: [PushPreference, string][] = [
  ['push_enabled', 'Allow push notifications'], ['messages', 'Direct messages'],
  ['offers', 'Offers and decisions'], ['request_updates', 'Request updates'],
];
const switchTrack = { true: '#B96477', false: Platform.select({ web: 'var(--clu-push-off, transparent)' }) };
export default function NotificationPreferences() {
  const { user } = useAuth();
  return user ? <Preferences key={user.id} userId={user.id} /> : null;
}
function Preferences({ userId }: { userId: string }) {
  const { isDemo } = useAuth();
  const router = useRouter();
  const [settings, setSettings] = useState<PushSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const android = !isDemo && Platform.OS === 'android';
  const active = useRef(false);
  const locked = useRef(false);
  const recheck = useRef(false);
  const run = useCallback(async function perform(action: () => Promise<PushSettings>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true); setError(''); setWarning('');
    try {
      const result = await action();
      if (!active.current || recheck.current) return;
      setSettings(result);
      if (android && result.registered && result.push_enabled) {
        const message = await androidAlertWarning(result);
        if (active.current && !recheck.current) setWarning(message);
      }
    } catch (cause) {
      if (active.current) setError(cause instanceof PushUnavailable
        ? 'This build needs Android push setup. You can still check your bell inbox.'
        : 'Could not confirm your push settings. Check your connection and retry.');
    } finally {
      locked.current = false;
      if (active.current && recheck.current) {
        // A reconnect raced a load or a manual edit. Re-read after the edit,
        // including a disconnect, instead of applying the reconnect result.
        recheck.current = false;
        void perform(() => loadPushSettings(userId));
      } else if (active.current) setBusy(false);
    }
  }, [android, userId]);
  const reload = useCallback(() => run(() => loadPushSettings(userId)), [run, userId]);
  useEffect(() => {
    active.current = true;
    const unsubscribe = android ? onAndroidPushReconnect(userId, () => {
      if (locked.current) recheck.current = true;
      else void reload();
    }) : null;
    void reload();
    const listener = android ? AppState.addEventListener('change', state => { if (state === 'active') void reload(); }) : null;
    return () => { active.current = false; unsubscribe?.(); listener?.remove(); };
  }, [android, reload, userId]);
  const registerDevice = async () => {
    if (isDemo) return loadPushSettings(userId);
    const token = await androidPushToken(true);
    if (!active.current) throw new Error('Screen closed');
    if (!token) { setWarning('Allow notifications in Android settings, then connect again.'); return loadPushSettings(userId); }
    return connectAndroidPush(userId, token, () => active.current);
  };
  const connect = () => run(() => settings?.registered ? connectAndroidPush(userId, null, () => active.current) : registerDevice());
  const changePreference = (key: PushPreference, enabled: boolean) => run(async () => {
    const saved = await savePushPreference(userId, key, enabled);
    if (android && active.current && key === 'push_enabled' && enabled) {
      setSettings(saved);
      return registerDevice();
    }
    return saved;
  });
  return <NotificationPage nativeID="clu-notification-preferences" style={styles.page}>
    <ScreenHeader rowID="clu-push-header">
      <Pressable accessibilityRole="button" onPress={() => router.canGoBack() ? router.back() : router.replace('/notifications')} style={styles.back} accessibilityLabel="Back">
        <Text style={styles.white}>‹ Back</Text>
      </Pressable><Text style={styles.title}>Push notifications</Text>
    </ScreenHeader>
    <ScrollView nativeID="clu-push-scroll" contentContainerStyle={styles.content}>
      <PreferencesSection area="intro">
        <Text accessibilityRole="header" style={styles.heading}>Alerts outside the app</Text>
        <Text style={styles.body}>Choose push alerts for your account. Updates stay in your bell inbox.</Text>
        {!isDemo && Platform.OS === 'web' && <Text nativeID="clu-push-device-note" style={[styles.body, styles.desktopNote]}>
          To receive push alerts, connect your Android device in the Clu app.
        </Text>}
      </PreferencesSection>
      <PreferencesSection area="settings">
        {settings && <>
          {labels.map(([key, label]) => <View key={key} nativeID={`clu-push-option-${key}`} style={styles.row}>
            <Text style={styles.label}>{label}</Text>
            <Switch accessibilityLabel={label} value={settings[key]} disabled={busy || (key !== 'push_enabled' && !settings.push_enabled)}
              onValueChange={enabled => void changePreference(key, enabled)}
              trackColor={switchTrack} />
          </View>)}
          {isDemo && <Text style={styles.body}>Preferences reset when you exit. No alerts are sent to this device.</Text>}
          {android && <View style={styles.device}>
            <Text style={styles.heading}>This device</Text>
            <Text style={styles.body}>{!settings.push_enabled ? 'Turn on push notifications to get alerts on this phone.' :
              !settings.registered ? 'Connect this phone to receive alerts when Clu is in the background.' :
              warning || error || busy ? 'This phone is registered.' : 'Connected for push notifications.'}</Text>
            {(settings.push_enabled || settings.registered) && <Pressable accessibilityRole="button" disabled={busy} onPress={connect} style={styles.actionButton} accessibilityState={{ disabled: busy, busy }}>
              <Text style={styles.action}>{settings.registered ? 'Disconnect this device' : 'Connect this device'}</Text>
            </Pressable>}
          </View>}
        </>}
        {busy && <ActivityIndicator color="#9B1C31" />}
        {!!warning && <View style={styles.device}>
          <Text accessibilityRole="alert" style={styles.body}>{warning}</Text>
          <Pressable accessibilityRole="button" onPress={() => void Linking.openSettings()} style={styles.actionButton}>
            <Text style={styles.action}>Open Android settings</Text>
          </Pressable>
        </View>}
        {!!error && <View><Text accessibilityRole="alert" style={styles.body}>{error}</Text>
          <Pressable accessibilityRole="button" onPress={reload} style={styles.actionButton} disabled={busy} accessibilityState={{ disabled: busy }}><Text style={styles.action}>Reload settings</Text></Pressable></View>}
      </PreferencesSection>
    </ScrollView></NotificationPage>;
}
const styles = StyleSheet.create({
  page:{flex:1,backgroundColor:'white'}, content:{padding:20,gap:14,paddingBottom:48},
  back:{padding:8,minWidth:48,minHeight:48,justifyContent:'center'},white:{color:'white',fontWeight:'700'},title:{color:'white',fontWeight:'800',fontSize:20,flex:1,marginLeft:8},
  heading:{fontSize:20,fontWeight:'800',color:'#2B2525'},body:{fontSize:15,lineHeight:22,color:'#635B5D'},
  desktopNote:{display:'none'},
  row:{minHeight:50,flexDirection:'row',gap:12,alignItems:'center',borderBottomWidth:1,borderColor:'#EFE1E1'},
  label:{flex:1,fontSize:16,color:'#2B2525',fontWeight:'600'},device:{gap:8,marginTop:10},
  actionButton:actionButton,
  action:actionButtonText,
});
