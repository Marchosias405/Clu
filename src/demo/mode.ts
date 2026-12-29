import type { Session } from '@supabase/supabase-js';

// A demo is confined to this JS runtime. There is deliberately no setter for
// returning to a hosted client while any work from sample screens can run.
let current: Session | undefined;
let sampleInvite: (() => boolean) | undefined;

export function trySampleInvite() {
  return sampleInvite?.() ?? false;
}
const listeners = new Set<() => void>();

export const demoSession = () => current;
export const isDemo = () => !!current;
export function subscribeDemo(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function activateDemo(session: Session, invite: () => boolean) {
  if (current) throw new Error('A demo is already open');
  current = session;
  sampleInvite = invite;
  listeners.forEach(listener => listener());
}
