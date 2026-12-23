const headers = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
};
const reply = (status, body) => Response.json(body, { status, headers });
const unavailable = () => reply(503, { error: 'Unable to complete account recovery right now.' });
const denied = () => reply(403, { error: 'Recovery is unavailable for this sign-in.' });
const invalid = () => reply(400, { error: 'Check your recovery code or request a new one.' });
const unauthorized = () => reply(401, { error: 'Sign in again to continue.' });
const options = () => ({ redirect: 'error', signal: AbortSignal.timeout(15000) });
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
const hex = bytes => Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');

// Bound even chunked input. The SFU address must match the account's previously
// verified mailbox in the RPC before any message can go to it.
async function readAction(request) {
  const bytes = new Uint8Array(512);
  if (!request.body || Number(request.headers.get('content-length')) > bytes.length) return null;
  const reader = request.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.byteLength > bytes.length) {
        void reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)));
    if (body?.action === 'send' && Object.keys(body).length === 1) return { action: 'send' };
    if (body?.action === 'verify' && Object.keys(body).length === 3 &&
        ['backup', 'support'].includes(body.purpose) && typeof body.code === 'string' && /^[a-f0-9]{12}$/i.test(body.code)) {
      return { action: body.purpose, code: body.code.toUpperCase() };
    }
    if ((body?.action === 'send-sfu' || body?.action === 'verify-sfu') && typeof body.email === 'string') {
      const address = body.email.trim();
      if (!/^[a-z0-9][a-z0-9._-]{0,63}@sfu\.ca$/i.test(address) ||
          address.includes('..') || address.includes('.@')) return null;
      const sfuEmail = address.toLowerCase();
      if (body.action === 'send-sfu' && Object.keys(body).length === 2) return { action: 'send', sfuEmail };
      if (body.action === 'verify-sfu' && Object.keys(body).length === 3 &&
          typeof body.code === 'string' && /^[a-f0-9]{12}$/i.test(body.code)) {
        return { action: 'verify', sfuEmail, code: body.code.toUpperCase() };
      }
    }
  } catch { return null; }
  finally { reader.releaseLock(); }
  return null;
}

async function sendMail(send, mailKey, email, subject, text) {
  const response = await send('https://api.resend.com/emails', {
    ...options(), method: 'POST',
    headers: {
      Authorization: 'Bearer ' + mailKey, 'Content-Type': 'application/json',
      'Idempotency-Key': 'clu-mfa/' + crypto.randomUUID(),
    },
    body: JSON.stringify({
      from: 'Clu <verification@auth.joinclu.app>', to: [email], subject, text,
    }),
  });
  if (!response.ok) return false;
  const receipt = await response.json();
  return typeof receipt?.id === 'string' && receipt.id.trim().length > 0;
}

function deliver(send, mailKey, email, code, aal) {
  const backupPath = 'Profile → Two-step verification → Add a backup authenticator';
  const instructions = aal === 'aal2'
    ? 'On the device already signed in with two-step verification, enter the code under ' + backupPath + '.'
    : 'If another device is already signed in with two-step verification, open ' + backupPath + ' on that device and enter the code there.' +
      '\n\nOtherwise, enter it on the original Clu sign-in screen to create a support reference. Support must verify ownership independently.';
  return sendMail(send, mailKey, email, 'Your Clu account recovery code',
    code + '\n\nThis single-use code expires in 10 minutes. Use it in Clu only.\n\n' + instructions +
    '\n\nThe code alone cannot sign you in or remove your authenticator.' +
    '\n\nNever share this code with anyone, including support. If you didn’t request this, ignore this message and review your sign-in security.');
}

async function sfuOutcome(input, result, send, mailKey, code) {
  if (input.action === 'verify') {
    if (result?.status === 'granted') return reply(200, { status: 'granted' });
    return result?.status === 'ignored' ? invalid() : unavailable();
  }
  if (result?.status === 'sent') {
    // A provider error or its round-trip time must not identify which SFU
    // address matched. Keep the delivery alive after replying on Supabase.
    const delivery = sendMail(send, mailKey, input.sfuEmail, 'Your one-time Clu sign-in code',
      code + '\n\nOnly enter this code if you started this sign-in yourself. Return to the same Clu sign-in screen to use it.' +
      '\n\nThe code expires in 10 minutes. It works once and gives you access to Clu for 8 hours on this device. Your authenticator stays enabled.' +
      '\n\nNever share this code, even with support. If you didn’t request it, ignore this email and secure your sign-in account.').catch(() => false);
    if (globalThis.EdgeRuntime?.waitUntil) globalThis.EdgeRuntime.waitUntil(delivery);
    else await delivery;
  } else if (result?.status !== 'ignored') return unavailable();
  return reply(200, { status: 'sent' });
}

export async function handleMfaRecoveryRequest(request, config, send) {
  const configured = config.backend && config.publicKey && config.serviceKey && config.mailKey;
  if (request.method === 'HEAD') return new Response(null, { status: configured ? 204 : 503, headers });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply(405, { error: 'Use POST.' });
  const authorization = request.headers.get('authorization') || '';
  const token = /^Bearer [\w-]+\.([\w-]+)\.[\w-]+$/i.exec(authorization);
  if (!token) return unauthorized();
  const input = await readAction(request);
  if (!input) return invalid();
  if (!configured) return unavailable();
  try {
    const auth = await send(config.backend + '/auth/v1/user', {
      ...options(), headers: { apikey: config.publicKey, Authorization: authorization },
    });
    if (auth.status === 401 || auth.status === 403) return unauthorized();
    if (!auth.ok) return unavailable();
    const user = await auth.json();
    // Decode only the exact bearer just validated by Auth. Never use metadata
    // or the JWT email, which may be stale after an address change.
    const claims = JSON.parse(atob(token[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (!uuid(user?.id) || claims?.sub !== user.id || !uuid(claims.session_id) ||
        !['aal1', 'aal2'].includes(claims.aal)) return unauthorized();
    const email = user.email;
    if (user.is_anonymous || typeof user.email_confirmed_at !== 'string' || !Number.isFinite(Date.parse(user.email_confirmed_at)) ||
        typeof email !== 'string' || email.length > 254 || !/^[^\s@<>,;:"\\\p{Cc}]+@[a-z0-9.-]+$/iu.test(email) ||
        !Array.isArray(user.factors) || !user.factors.some(f => f?.factor_type === 'totp' && f.status === 'verified')) return denied();
    if ((input.action === 'backup' && claims.aal !== 'aal2') ||
        (input.action === 'support' && claims.aal !== 'aal1')) return denied();
    if (input.sfuEmail && (claims.aal !== 'aal1' || /@sfu\.ca\.?$/i.test(email))) return denied();

    // The service-only RPC rechecks the live session, assurance, factors and
    // confirmed email under lock. Reserve capacity first, even if delivery fails.
    const code = input.code ?? hex(crypto.getRandomValues(new Uint8Array(6))).toUpperCase();
    const digest = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code))));
    const endpoint = input.sfuEmail ? 'process_sfu_recovery' : 'process_mfa_recovery';
    const rpc = await send(config.backend + '/rest/v1/rpc/' + endpoint, {
      ...options(), method: 'POST',
      headers: { apikey: config.serviceKey, Authorization: 'Bearer ' + config.serviceKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_user_id: user.id, p_session_id: claims.session_id, p_aal: claims.aal,
        p_email: email, p_action: input.action, p_digest: digest,
        ...(input.sfuEmail ? { p_sfu_email: input.sfuEmail } : {}),
      }),
    });
    if (!rpc.ok) return unavailable();
    const result = await rpc.json();
    if (result?.status === 'limited') return reply(429, { error: 'Please wait before trying again.' });
    if (result?.status === 'denied') return denied();
    if (result?.status === 'invalid') return invalid();
    if (input.sfuEmail) return await sfuOutcome(input, result, send, config.mailKey, code);
    if (input.action === 'send' && result?.status === 'sent') {
      if (!await deliver(send, config.mailKey, email, code, claims.aal)) return unavailable();
      return reply(200, { status: 'sent' });
    }
    if (input.action === 'support' && result?.status === 'support' && uuid(result.reference)) {
      return reply(200, { status: 'support', reference: result.reference });
    }
    if (input.action === 'backup' && result?.status === 'backup') return reply(200, { status: 'backup' });
    return unavailable();
  } catch { return unavailable(); }
}
