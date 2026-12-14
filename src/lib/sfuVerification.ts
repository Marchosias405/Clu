import { FunctionsHttpError } from '@supabase/supabase-js';
import { assertOfferSession } from './offers';
import { supabase } from './supabase';

const emailInUse = 'This SFU email is already in use by another Clu account. Sign in to that account or contact support@joinclu.app for help. Never share your code.';

export async function readSfuVerification(userId: string) {
  const session = await assertOfferSession(userId);
  const { data, error } = await supabase.rpc('is_my_sfu_verified')
    .setHeader('Authorization', `Bearer ${session.access_token}`);
  if (error || typeof data !== 'boolean') throw new Error('Unable to check SFU verification.');
  return data;
}

export async function requestSfuCode(userId: string, email: string, inboxKey?: string) {
  const key = inboxKey?.trim();
  if (key !== undefined && !/^[0-9a-f]{32}$/i.test(key)) {
    throw new Error('Enter the 32-character Inbox key using only 0–9 and A–F.');
  }
  const session = await assertOfferSession(userId);
  const { data, error, response } = await supabase.functions.invoke('sfu-verification', {
    headers: { Authorization: `Bearer ${session.access_token}` }, body: key ? { email, inboxKey: key } : { email },
  });
  const httpResponse: Response | undefined = response ?? (error instanceof FunctionsHttpError ? error.context : undefined);
  // Older workers returned a conflict before proof. Show the same inbox step.
  if (httpResponse?.status === 409) return 'accepted';
  if (httpResponse?.status === 429 || httpResponse?.status === 503) {
    // Gateways can return HTML or an already-consumed body. Trust only
    // the worker's explicit flags, never display provider response text.
    const body = await httpResponse.json().catch(() => null);
    if (httpResponse.status === 429) {
      if (body?.mailboxLimited === true) return 'mailbox_limited';
      throw new Error('Please wait before asking for another code.');
    }
    if (body?.deliveryUncertain === true) {
      throw new Error('We couldn’t confirm delivery. If a code arrives, choose “I already have a code”. Otherwise, try again shortly.');
    }
  }
  if (!error && data?.alreadyVerified === true) return 'already_verified';
  if (error || data?.accepted !== true) throw new Error('Unable to send a code right now. Try again shortly.');
  return 'accepted';
}

export async function confirmSfuCode(userId: string, code: string) {
  const session = await assertOfferSession(userId);
  const { data, error } = await supabase.rpc('confirm_my_sfu_email', { p_code: code })
    .setHeader('Authorization', `Bearer ${session.access_token}`);
  if (error?.code === 'PT409') throw new Error(emailInUse);
  if (error) throw new Error('Unable to verify right now. Try again.');
  if (data !== true) throw new Error('This code is incorrect or has expired. Use the latest code or request a new one.');
}
