import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { env } from './env';
import { loadPushSettings, refreshPushDevice, savePushDevice, type PushSettings } from './notifications';

const channels = [['messages', 'Direct messages'], ['requests', 'Requests and offers']] as const;

export class PushUnavailable extends Error {}

export async function androidPushToken(prompt: boolean, devicePushToken?: import('expo-notifications').DevicePushToken) {
  if (Platform.OS !== 'android') return null;
  const notifications = await import('expo-notifications');
  for (const [id, name] of channels) {
    await notifications.setNotificationChannelAsync(id, { name, importance: notifications.AndroidImportance.HIGH });
  }
  let permission = await notifications.getPermissionsAsync();
  if (!permission.granted && prompt && permission.canAskAgain) permission = await notifications.requestPermissionsAsync();
  if (!permission.granted) return null;
  const projectId = Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId;
  if (!projectId) throw new PushUnavailable();
  try {
    return (await notifications.getExpoPushTokenAsync({ projectId, devicePushToken })).data;
  } catch (error) {
    if (error instanceof Error && /FirebaseApp is not initialized|fcm-credentials/i.test(error.message)) {
      throw new PushUnavailable();
    }
    throw error;
  }
}

export async function androidAlertWarning(settings: PushSettings) {
  const api = await import('expo-notifications');
  if (!(await api.getPermissionsAsync()).granted) return 'Allow notifications in Android settings.';
  const muted: string[] = [];
  for (const [id, name] of channels) {
    if (!(id === 'messages' ? settings.messages : settings.request_updates || settings.offers)) continue;
    if ((await api.getNotificationChannelAsync(id))?.importance === api.AndroidImportance.NONE) muted.push(name);
  }
  return muted.length ? 'Android has turned off ' + muted.join(' and ') + '.' : '';
}

// Supabase registrations expire with the login. Remember only an explicit
// connection on this installation, never the Expo token or a different user's choice.
const consentKey = (account: string) => 'clu.push.' + env.appEnvironment + '.' + account;
const optedIn = async (account: string) => await SecureStore.getItemAsync(consentKey(account)) === env.supabaseUrl;

// Keep a denial separately from SecureStore so a failed delete cannot revive consent
// after a restart. Use the existing account-deletion namespace and store no token.
const disconnectKey = (account: string) => `campusclutch:${env.supabaseUrl}:${account.toLowerCase()}:push-disconnect:${env.appEnvironment}`;
const unrecordedDisconnects = new Set<string>();
export async function isAndroidDisconnectPending(account: string) {
  const key = disconnectKey(account);
  return unrecordedDisconnects.has(key) || await AsyncStorage.getItem(key) !== null;
}

// A foreground reconnect can finish after a screen's first settings read.
// Invalidate that account only. Never cache or replay a previous login's settings.
const reconnectListeners = new Set<(account: string) => void>();
export function onAndroidPushReconnect(account: string, reload: () => void) {
  const listener = (id: string) => { if (id === account) reload(); };
  reconnectListeners.add(listener);
  return () => { reconnectListeners.delete(listener); };
}

let pending = Promise.resolve();
function inOrder<T>(task: () => Promise<T>) {
  const result = pending.then(task);
  pending = result.then(() => {}, () => {});
  return result;
}

export function connectAndroidPush(account: string, token: string | null, active: () => boolean) {
  return inOrder<PushSettings & { consentStorageFailed?: true }>(async () => {
    // Leaving settings cancels opt-in, but a queued disconnect must still revoke consent.
    if (token !== null && !active()) throw new Error('Screen closed');
    const key = disconnectKey(account);
    let saved: PushSettings;
    if (token === null) {
      // Deny automatic reconnect before either operation. If local storage is
      // unavailable, still disconnect on the server and block this process.
      try {
        await AsyncStorage.setItem(key, '1');
      } catch {
        unrecordedDisconnects.add(key);
      }
      const [server, local] = await Promise.allSettled([
        savePushDevice(account, null),
        SecureStore.deleteItemAsync(consentKey(account)),
      ]);
      if (server.status === 'rejected') throw server.reason;
      saved = server.value;
      if (local.status === 'rejected') return { ...saved, consentStorageFailed: true };
      if (saved.registered) return saved;
    } else {
      saved = await savePushDevice(account, token);
      if (!saved.registered) return saved;
    }
    try {
      // Only a completed disconnect or a new explicit opt-in clears the denial.
      if (token !== null) await SecureStore.setItemAsync(consentKey(account), env.supabaseUrl);
      await AsyncStorage.removeItem(key);
      unrecordedDisconnects.delete(key);
    } catch {
      return { ...saved, consentStorageFailed: true };
    }
    return saved;
  });
}

export async function refreshAndroidPush(account: string, active: () => boolean, deviceToken?: import('expo-notifications').DevicePushToken) {
  const settings = await loadPushSettings(account);
  if (!active() || !settings.push_enabled || await isAndroidDisconnectPending(account)) return;
  if (!settings.registered && !await optedIn(account)) return;
  const token = await androidPushToken(false, deviceToken);
  if (!token || !active()) return;
  return inOrder(async () => {
    // A disconnect can start while Android is fetching a replacement token.
    if (await isAndroidDisconnectPending(account) || !active()) return;
    if (settings.registered) {
      // Refresh cannot re-create a registration that the user disconnected.
      const saved = await refreshPushDevice(account, token);
      if (!saved.registered || await optedIn(account)) return;
      await SecureStore.setItemAsync(consentKey(account), env.supabaseUrl);
    } else {
      // The user may have disconnected while Android retrieved the token.
      if (!await optedIn(account) || !active()) return;
      const saved = await savePushDevice(account, token);
      if (!saved.registered) return;
    }
    // A repaired consent write and a restored registration both clear the retry prompt.
    if (active()) {
      for (const listener of reconnectListeners) listener(account);
    }
  });
}
