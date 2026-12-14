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

export async function requestSfuCode(userId: string, email: string) {
  const session = await assertOfferSession(userId);
  const { data, error, response } = await supabase.functions.invoke('sfu-verification', {
    headers: { Authorization: `Bearer ${session.access_token}` }, body: { email },
  });
  // Older workers returned a conflict before proof. Show the same inbox step.
  if (response?.status === 409) return 'accepted';
  if (response?.status === 429) throw new Error('Please wait before asking for another code.');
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
