import AsyncStorage from '@react-native-async-storage/async-storage';
import { isDemo } from './mode';

// The demo ends with a JS reload. No sample draft or retry marker should
// survive it, or see any records left by a real student on this device.
const values = new Map<string, string>();
const scratch = {
  async getItem(key: string) { return values.get(key) ?? null; },
  async setItem(key: string, value: string) { values.set(key, value); },
  async removeItem(key: string) { values.delete(key); },
  async getAllKeys() { return [...values.keys()]; },
  async multiRemove(keys: readonly string[]) { keys.forEach(key => values.delete(key)); },
};

export function sessionDataStore() {
  return isDemo() ? scratch : AsyncStorage;
}
