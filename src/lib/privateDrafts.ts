import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { isDemo } from '../demo/mode';
import { credentialStorage, webOperationStorage } from './credentialStorage';
import type { CredentialStore } from './credentialMigration';
import { env } from './env';
import { sessionIdFor } from './sessionIdentity';

type Session = { user: { id: string }; access_token: string };
type Lease = { owner: string; sessionId: string };
type PendingIntroduction = { clientMessageId: string; body: string };
type LocalStore = CredentialStore & { getAllKeys(): Promise<readonly string[]> };
const sealed = 'campusclutch:sealed:v1:';

function leaseFor(session: Session | null): Lease | null {
  if (!session?.user?.id) return null;
  const sessionId = sessionIdFor(session.access_token, session.user.id);
  return sessionId ? { owner: session.user.id.toLowerCase(), sessionId } : null;
}

export function createPrivateDrafts(namespace: string, local: LocalStore, protectedStore: CredentialStore | null, browserOperations?: LocalStore) {
  const project = encodeURIComponent(namespace);
  const upgradeKey = 'campusclutch:draft-upgrade:v1:' + project;
  const operations = ['moderation-decision', 'moderation-enforcement', 'moderation-appeal'];
  const operationUpgradeKey = 'campusclutch:moderation-upgrade:v1:' + project;
  const operationPrefixes = operations.map(kind => `campusclutch:${kind}:v1:${project}:`);
  for (const target of ['student', 'request', 'course_review']) {
    operationPrefixes.push('campusclutch:moderation-enforcement:v1:' +
      encodeURIComponent(namespace + '/direct/' + target) + ':');
  }
  const prefixes = ['message', 'report'].map(kind => `campusclutch:${kind}-draft:v1:${project}:`);
  const allPrefixes = [...prefixes, ...operationPrefixes];
  const isOperation = (name: string) => operationPrefixes.some(prefix => name.startsWith(prefix));
  const storeFor = (name: string) => protectedStore ?? (isOperation(name) ? browserOperations : null);
  const memory = new Map<string, string>();
  // Only dispatched classmate introductions need to survive route changes.
  // Keep the retry ID and original text in memory for this login only.
  const introductions = new Map<string, PendingIntroduction>();
  let current: Lease | null | undefined;
  let tail: Promise<unknown> = Promise.resolve();
  let prepare: (() => Promise<void>) | undefined;

  // Finish older IO before cleanup. A screen that outlives sign-out can never
  // borrow the next login's lease, even when the same person signs back in.
  function ordered<T>(operation: () => Promise<T>) {
    const result = tail.catch(() => undefined).then(operation);
    tail = result;
    return result;
  }
  function owner(key: string) {
    const prefix = allPrefixes.find(p => key.startsWith(p));
    return prefix ? key.slice(prefix.length).split(':', 1)[0] : undefined;
  }
  const sessionKey = (key: string, lease: Lease) => key + ':session:' + lease.sessionId;

  async function sweep(keep: Lease | null, adoptLegacy: boolean, onlyOwner?: string) {
    // Bind an interrupted upgrade to its original login before moving any text.
    // A later login must never claim its predecessor's unconverted drafts.
    let migrate = false;
    let migrateOperations = false;
    if (protectedStore && !onlyOwner) {
      const saved = await local.getItem(upgradeKey);
      migrate = !!keep && adoptLegacy && (saved === null || saved === keep.sessionId);
      const marker = migrate ? keep!.sessionId : 'complete';
      if (saved !== marker) await local.setItem(upgradeKey, marker);
    }
    if ((protectedStore || browserOperations) && !onlyOwner) {
      const previous = await local.getItem(operationUpgradeKey);
      migrateOperations = !!keep && adoptLegacy && (previous === null || previous === keep.sessionId);
      const operationMarker = migrateOperations ? keep!.sessionId : 'complete';
      if (previous !== operationMarker) await local.setItem(operationUpgradeKey, operationMarker);
    }
    // IndexedDB stores the browser's submitted retry records. Text being
    // composed in a message or report stays in this page's memory.
    const entries = new Set(await local.getAllKeys());
    if (browserOperations) {
      for (const name of await browserOperations.getAllKeys()) {
        if (isOperation(name)) entries.add(sealed + name);
      }
    }
    for (const entry of entries) {
      const encrypted = entry.startsWith(sealed);
      const name = encrypted ? entry.slice(sealed.length) : entry;
      const user = owner(name);
      if (!user || (onlyOwner && user !== onlyOwner)) continue;
      const store = storeFor(name);
      if (encrypted) {
        if (store && (user !== keep?.owner || !name.endsWith(':session:' + keep.sessionId))) {
          await store.removeItem(name);
        }
        continue;
      }
      const mayAdopt = isOperation(name) ? migrateOperations : migrate;
      if (store && keep?.owner === user && mayAdopt && !name.includes(':session:')) {
        const destination = sessionKey(name, keep);
        const prior = await local.getItem(name);
        if (prior !== null && await store.getItem(destination) === null) {
          // Keep the original serialized attempt and operation ID intact.
          await store.setItem(destination, prior);
        }
      }
      await local.removeItem(name);
    }
    if (migrate) await local.setItem(upgradeKey, 'complete');
    if (migrateOperations) await local.setItem(operationUpgradeKey, 'complete');
  }
  async function ready() {
    const work = prepare;
    if (work) {
      await work();
      if (prepare === work) prepare = undefined;
    }
  }
  function setSession(session: Session | null, restored = false) {
    const next = leaseFor(session);
    if (current === undefined || current?.sessionId !== next?.sessionId || current?.owner !== next?.owner) {
      const adoptLegacy = current === undefined && restored;
      current = next;
      memory.clear();
      introductions.clear();
      // Capture this transition's cleanup even if another login arrives before
      // it runs. A failed scan is retried before subsequent draft operations.
      // A demo still invalidates the old lease and drains queued work. It
      // must never migrate or remove a real student's drafts.
      const work = isDemo() ? () => Promise.resolve() : () => sweep(next, adoptLegacy);
      prepare = work;
      return ordered(async () => {
        await work();
        if (prepare === work) prepare = undefined;
      });
    }
    return ordered(ready);
  }
  function introductionsFor(userId: string, courseId: string) {
    const lease = current;
    if (!lease || lease.owner !== userId.toLowerCase()) return null;
    const key = (peerId: string) => courseId + ':' + peerId;
    return {
      get: (peerId: string) => current === lease ? introductions.get(key(peerId)) : undefined,
      set(peerId: string, attempt: PendingIntroduction) {
        if (current !== lease) throw new Error('Your draft session has ended.');
        introductions.set(key(peerId), attempt);
      },
      delete: (peerId: string) => current === lease && introductions.delete(key(peerId)),
    };
  }
  function forAccount(userId: string): CredentialStore {
    const lease = current;
    const draftStore = isDemo() ? () => null : storeFor;
    function access<T>(key: string, operation: (physical: string) => Promise<T>) {
      function check() {
        if (!lease || current !== lease || lease.owner !== userId.toLowerCase() || owner(key) !== lease.owner || key.includes(':session:')) {
          throw new Error('Your draft session has ended.');
        }
      }
      return ordered(async () => {
        check();
        await ready();
        check();
        const value = await operation(sessionKey(key, lease!));
        check();
        return value;
      });
    }
    return {
      getItem: key => access(key, async name => {
        const store = draftStore(name);
        if (!store) return memory.get(name) ?? null;
        const value = await store.getItem(name);
        if (value === null && await local.getItem(sealed + name) !== null) throw new Error('Unable to unlock saved draft.');
        return value;
      }),
      setItem: (key, value) => access(key, async name => {
        const store = draftStore(name);
        if (store) await store.setItem(name, value);
        else memory.set(name, value);
      }),
      removeItem: key => access(key, async name => {
        const store = draftStore(name);
        if (store) await store.removeItem(name);
        else memory.delete(name);
      }),
    };
  }
  function clearAccount(userId: string) {
    const user = userId.toLowerCase();
    if (current?.owner === user) return setSession(null);
    if (isDemo()) return ordered(ready);
    return ordered(() => sweep(null, false, user));
  }
  return { setSession, forAccount, introductionsFor, clearAccount, get sessionId() { return current?.sessionId; } };
}

export const privateDrafts = createPrivateDrafts(env.supabaseUrl, AsyncStorage, Platform.OS === 'web' ? null : credentialStorage, webOperationStorage);
