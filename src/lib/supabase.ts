import "@/lib/crypto";
import "react-native-url-polyfill/auto";

import { createClient, navigatorLock, processLock } from "@supabase/supabase-js";
import { Platform } from "react-native";

import { env } from "@/lib/env";
import { credentialStorage, sessionStorageForProject } from './credentialStorage';

// Static rendering has no browser storage. Native runtimes may also have no window.
const isServerRendering =
  Platform.OS === "web" && typeof window === "undefined";

const storage = sessionStorageForProject();
const storageKey = 'sb-' + new URL(env.supabaseUrl).hostname.split('.')[0] + '-auth-token';
const lock = Platform.OS === "web" && typeof navigator !== "undefined" && navigator.locks
  ? navigatorLock : processLock;
const deletionChannel = 'clu:deleted-account:' + storageKey;

function openDeletionChannel() {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
  return new BroadcastChannel(deletionChannel);
}

export function onDeletedSession(listener: () => void) {
  const channel = openDeletionChannel();
  if (channel) channel.onmessage = listener;
  return () => channel?.close();
}

export const supabase = createClient(
  env.supabaseUrl,
  env.supabasePublishableKey,
  {
    auth: {
      storage,
      storageKey,
      autoRefreshToken: !isServerRendering,
      persistSession: !isServerRendering,
      detectSessionInUrl: false,
      flowType: "pkce",
      lock,
    },
  }
);

// The server has already deleted this account. Retire its cached credential
// even if the access token has time left. Serialize with the SDK's storage
// lock and compare the record again in storage for browsers without Web Locks.
export async function reconcileDeletedSession(userId: string) {
  if (!storage) return;
  await lock('lock:' + storageKey, 10000, async () => {
    const saved = await storage.getItem(storageKey);
    if (!saved || JSON.parse(saved)?.user?.id !== userId) return;
    if (!await credentialStorage.compareExchange(storageKey, saved, null)) {
      const latest = await storage.getItem(storageKey);
      if (latest && JSON.parse(latest)?.user?.id === userId) {
        throw new Error('Your session changed during cleanup. Please retry.');
      }
    }
  });
  // Other tabs re-read their current session, including any replacement login.
  const channel = openDeletionChannel();
  if (channel) {
    try { channel.postMessage('session-changed'); } finally { channel.close(); }
  }
}
