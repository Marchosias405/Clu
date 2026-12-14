import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useAuth } from './AuthContext';
import { readSfuVerification } from '../lib/sfuVerification';

type Status = 'loading' | 'verified' | 'unverified' | 'error';
const SfuContext = createContext<{ status: Status; isVerified: boolean; refresh(): Promise<void> } | undefined>(undefined);

export function SfuVerificationProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const id = user?.id;
  const [result, setResult] = useState<{ id: string; status: Status } | null>(null);
  const request = useRef(0);
  const invalidatePending = useCallback(() => ++request.current, []);
  const refresh = useCallback(async () => {
    if (!id) return;
    const version = invalidatePending();
    let status: Status;
    try { status = await readSfuVerification(id) ? 'verified' : 'unverified'; }
    catch { status = 'error'; }
    if (request.current === version) setResult({ id, status });
  }, [id, invalidatePending]);
  useEffect(() => {
    if (!id) { setResult(null); return; }
    void refresh();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { invalidatePending(); sub.remove(); };
  }, [id, refresh, invalidatePending]);
  const status = result && result.id === id ? result.status : 'loading';
  const value = useMemo(() => ({ status, isVerified: status === 'verified', refresh }), [status, refresh]);
  return <SfuContext.Provider value={value}>{children}</SfuContext.Provider>;
}

export function useSfuVerification() {
  const value = useContext(SfuContext);
  if (!value) throw new Error('SFU verification requires SfuVerificationProvider.');
  return value;
}
