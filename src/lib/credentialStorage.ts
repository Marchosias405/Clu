import AsyncStorage from '@react-native-async-storage/async-storage';
import { isLegacySessionKey, migrateCredentials, type CredentialStore } from './credentialMigration';

// accountDeletion uses encodeURIComponent on the complete HTTP(S) backend URL.
const receiptPrefix = 'campusclutch:account-deletion:v1:';
const encodedBackendUrl = /^https?%3A%2F%2F(?:[\w.!~*'()-]|%[\da-f]{2})+$/i;

// Discard plaintext tokens left by older releases. New browser sessions use
// the same encrypted IndexedDB format as account-deletion receipts.
export function sessionStorageForProject() {
  if (typeof window !== 'undefined') {
    try {
      const storage = window.localStorage;
      // Removing a key can change the browser's enumeration order.
      const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
      for (const key of keys) {
        if (!key) continue;
        if (isLegacySessionKey(key)) storage.removeItem(key);
        else if (key.startsWith(receiptPrefix) && encodedBackendUrl.test(key.slice(receiptPrefix.length))) {
          // Each namespace migrates independently. A failed write keeps the old
          // receipt for the next startup or an explicit read by its own project.
          void credentialStorage.getItem(key).catch(() => {});
        }
      }
    } catch (error) {
      // Browser storage may be disabled. Only ignore denial of access.
      if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error;
    }
  }
  return typeof window === 'undefined' ? undefined : encryptedBrowserStorage;
}

// A deletion receipt can be needed after sign-out or a browser restart.
// IndexedDB can store a non-extractable CryptoKey with the encrypted receipt.
type BrowserReceipt = { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer };
async function receiptRecord<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('campusclutch-deletion-receipts', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('receipts');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('receipts', mode);
      const request = action(tx.objectStore('receipts'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error ?? new Error('Unable to save deletion status.'));
    });
  } finally { db.close(); }
}

async function seal(name: string, value: string): Promise<BrowserReceipt> {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv,
    additionalData: new TextEncoder().encode(name) }, key, new TextEncoder().encode(value));
  return { key, iv, ciphertext };
}

async function unseal(name: string, entry: BrowserReceipt) {
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: entry.iv,
    additionalData: new TextEncoder().encode(name) }, entry.key, entry.ciphertext);
  return new TextDecoder().decode(bytes);
}

const encryptedBrowserStorage: CredentialStore = {
  async getItem(name) {
    if (typeof indexedDB === 'undefined') return null;
    const entry: BrowserReceipt | undefined = await receiptRecord('readonly', store => store.get(name));
    return entry ? unseal(name, entry) : null;
  },
  async importLegacyIfCurrent(name, value) {
    const record = await seal(name, value);
    await receiptRecord('readwrite', store => {
      const read = store.get(name);
      read.onsuccess = () => {
        // AsyncStorage on web uses this same localStorage key. Recheck both
        // copies inside the write transaction. A different tab may already
        // have migrated, replaced or cleared the receipt during encryption.
        if (read.result === undefined && window.localStorage.getItem(name) === value) {
          store.put(record, name);
        }
      };
      return read;
    });
  },
  async setItem(name, value) {
    const record = await seal(name, value);
    await receiptRecord('readwrite', store => store.put(record, name));
  },
  async removeItem(name) {
    await receiptRecord('readwrite', store => store.delete(name));
  },
};

const receipts = migrateCredentials(encryptedBrowserStorage, {
  getItem: name => AsyncStorage.getItem(name),
  setItem: (name, value) => AsyncStorage.setItem(name, value),
  removeItem: name => AsyncStorage.removeItem(name),
  async removeIfCurrent(name, value) {
    const storage = window.localStorage;
    if (storage.getItem(name) === value) storage.removeItem(name);
  },
});

// Two tabs can open the same origin during an upgrade. Serialize migration
// with updates and removal so a delayed tab cannot restore a cleared receipt.
async function withReceiptLock<T>(name: string, operation: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.locks) {
    return navigator.locks.request(name, operation);
  }
  return operation();
}

export const credentialStorage = {
  compareExchange: (name: string, expected: string | null, value: string | null) =>
    withReceiptLock(name, async () => {
      // Finish any legacy migration before comparing the protected copy.
      if (await receipts.getItem(name) !== expected) return false;
      const before: BrowserReceipt | undefined = await receiptRecord('readonly', store => store.get(name));
      if ((before ? await unseal(name, before) : null) !== expected) return false;
      const next = value === null ? null : await seal(name, value);
      let matched = false;
      await receiptRecord('readwrite', store => {
        const read = store.get(name);
        read.onsuccess = () => {
          const current: BrowserReceipt | undefined = read.result;
          // Every protected write generates a new IV. Check it within the write
          // transaction so a delayed tab cannot clear a replacement receipt.
          matched = before && current ? before.iv.every((byte, i) => current.iv[i] === byte) : before === current;
          if (matched) {
            if (next) store.put(next, name);
            else store.delete(name);
          }
        };
        return read;
      });
      return matched;
    }),
  getItem: (name: string) => withReceiptLock(name, () => receipts.getItem(name)),
  setItem: (name: string, value: string) => withReceiptLock(name, () => receipts.setItem(name, value)),
  removeItem: (name: string) => withReceiptLock(name, () => receipts.removeItem(name)),
};

export const webOperationStorage = {
  ...credentialStorage,
  async getAllKeys() {
    if (typeof indexedDB === 'undefined') return [];
    const keys = await receiptRecord('readonly', store => store.getAllKeys());
    return keys.filter((key): key is string => typeof key === 'string');
  },
};
