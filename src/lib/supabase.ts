import "@/lib/crypto";
import "react-native-url-polyfill/auto";

import { createClient, navigatorLock, processLock } from "@supabase/supabase-js";
import { Platform } from "react-native";

import { fetchWithAuthClock, forAuthScheduler, serverNow, startSampleClock } from './serverClock';
import { env } from "@/lib/env";
import { credentialStorage, sessionStorageForProject } from './credentialStorage';
import { activateDemo, enterWhenIdle, isDemo } from '../demo/mode';

// Static rendering has no browser storage. Native runtimes may also have no window.
const isServerRendering =
  Platform.OS === "web" && typeof window === "undefined";

const storage = sessionStorageForProject();
const storageKey = 'sb-' + new URL(env.supabaseUrl).hostname.split('.')[0] + '-auth-token';
const lock = Platform.OS === "web" && typeof navigator !== "undefined" && navigator.locks
  ? navigatorLock : processLock;
const deletionChannel = 'clu:deleted-account:' + storageKey;

// Auth JS uses one PKCE slot per project. Only the social flow needs a slot
// per redirect. Let it supply a short-lived buffer for the SDK's opaque value,
// leaving persisted sessions and ordinary email callbacks on the usual keys.
const verifierKey = storageKey + '-code-verifier';
type SocialVerifier = { value: string | null };
let socialVerifier: SocialVerifier | undefined;
export async function withSocialVerifier<T>(verifier: SocialVerifier, operation: () => Promise<T>) {
  if (socialVerifier) throw new Error('A sign-in is already in progress. Please wait.');
  socialVerifier = verifier;
  try { return await operation(); }
  finally { socialVerifier = undefined; }
}

const authStorage = storage && {
  async getItem(key: string) {
    if (socialVerifier && key === verifierKey) return socialVerifier.value;
    const raw = await storage.getItem(key);
    return key === storageKey ? forAuthScheduler(raw) : raw;
  },
  async setItem(key: string, value: string) {
    if (socialVerifier && key === verifierKey) socialVerifier.value = value;
    else await storage.setItem(key, value);
  },
  async removeItem(key: string) {
    if (socialVerifier && key === verifierKey) socialVerifier.value = null;
    else await storage.removeItem(key);
  },
};

function openDeletionChannel() {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
  return new BroadcastChannel(deletionChannel);
}

export function onDeletedSession(listener: () => void) {
  const channel = openDeletionChannel();
  if (channel) channel.onmessage = listener;
  return () => channel?.close();
}

export let supabase = createClient(
  env.supabaseUrl,
  env.supabasePublishableKey,
  {
    global: { fetch: fetchWithAuthClock },
    auth: {
      storage: authStorage,
      storageKey,
      autoRefreshToken: !isServerRendering,
      persistSession: !isServerRendering,
      detectSessionInUrl: false,
      flowType: "pkce",
      lock,
    },
  }
);

// Selection is one-way for the lifetime of this JS runtime. In particular,
// a slow sample write can never pick up credentials from a subsequent login.
export async function startStudentDemo() {
  if (isDemo()) throw new Error('Sign out first');
  return enterWhenIdle(openStudentDemo);
}

async function openStudentDemo() {
  const { createStudentDemo } = await import('../demo/backend');
  const live = supabase;
  const { data, error } = await live.auth.getSession();
  if (error || data.session || socialVerifier || isDemo()) throw new Error('Sign out first');
  const sample = createStudentDemo(serverNow);
  supabase = sample.client;
  startSampleClock();
  activateDemo(sample.session, sample.invite);
  void live.auth.stopAutoRefresh();
}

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
