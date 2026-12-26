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
const sameEmail = () => reply(422, { error: 'Choose a different email from your sign-in address.' });
const invalid = () => reply(400, { error: 'Check your recovery code or request a new one.' });
const unauthorized = () => reply(401, { error: 'Sign in again to continue.' });
const options = () => ({ redirect: 'error', signal: AbortSignal.timeout(15000) });
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
const hex = bytes => Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');

const validCode = value => typeof value === 'string' && /^[a-f0-9]{12}$/i.test(value);
const validRevision = value => value === 'none' || uuid(value);

// Accept one ASCII mailbox only. The server checks aliases against all current
// login identities. Deliver to exactly the address submitted to that check.
function backupAddress(value) {
  if (typeof value !== 'string') return null;
  const address = value.trim();
  if (address.length > 254 || /[^\x21-\x7e]/.test(address)) return null;
  const [local, domain, extra] = address.toLowerCase().split('@');
  if (extra !== undefined || !domain || !/^[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]{1,64}$/.test(local)
      || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || !/^[a-z]{2,63}$/.test(labels.at(-1))
      || !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  return local + '@' + domain;
}

function parseAction(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const { action, code, revision } = body;
  const size = Object.keys(body).length;
  // The sign-in mailbox can only provide a support reference.
  if (action === 'send' && size === 1) return { action, aal: 'aal1', endpoint: 'process_mfa_recovery' };
  if (action === 'verify' && size === 3 && body.purpose === 'support' && validCode(code)) {
    return { action: 'support', aal: 'aal1', endpoint: 'process_mfa_recovery', code: code.toUpperCase() };
  }
  // Keep the original SFU request format for installed clients.
  if ((action === 'send-sfu' || action === 'verify-sfu') && typeof body.email === 'string') {
    const address = body.email.trim();
    if (!/^[a-z0-9][a-z0-9._-]{0,63}@sfu\.ca$/i.test(address) ||
        address.includes('..') || address.includes('.@')) return null;
    const legacy = { aal: 'aal1', endpoint: 'process_sfu_recovery', email: address.toLowerCase() };
    if (action === 'send-sfu' && size === 2) return { ...legacy, action: 'send' };
    if (action === 'verify-sfu' && size === 3 && validCode(code)) {
      return { ...legacy, action: 'verify', code: code.toUpperCase() };
    }
    return null;
  }
  const setup = { action, aal: 'aal2', endpoint: 'process_backup_email' };
  if (action === 'backup-status' && size === 1) return setup;
  if (action === 'remove-backup-email' && size === 2 && validRevision(revision)) return { ...setup, revision };
  const email = backupAddress(body.email);
  if (!email) return null;
  if (action === 'send-backup-setup' && size === 3 && validRevision(revision)) return { ...setup, email, revision };
  if (action === 'verify-backup-setup' && size === 3 && validCode(code)) return { ...setup, email, code: code.toUpperCase() };
  const signIn = { action, aal: 'aal1', endpoint: 'process_backup_email', email };
  if (action === 'send-backup-email' && size === 2) return signIn;
  if (action === 'verify-backup-email' && size === 3 && validCode(code)) return { ...signIn, code: code.toUpperCase() };
  return null;
}

// Bound even chunked input before parsing JSON.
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
    return parseAction(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))));
  } catch { return null; }
  finally { reader.releaseLock(); }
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

function deliverSupport(send, mailKey, email, code) {
  return sendMail(send, mailKey, email, 'Your Clu account recovery code',
    code + '\n\nThis single-use code expires in 10 minutes. Enter it on the original Clu sign-in screen under Get help from support ' +
    'to create a support reference. Support must verify ownership independently.' +
    '\n\nThe code alone cannot sign you in or remove your authenticator.' +
    '\n\nNever share this code with anyone, including support. If you didn’t request this, ignore this message and review your sign-in security.');
}

async function settingsOutcome(input, result, send, mailKey, code) {
  const status = result?.status;
  if (status === 'same_email') return sameEmail();
  if (status === 'conflict') return reply(409, { error: 'Your backup email settings changed. Refresh and try again.' });
  if (input.action === 'backup-status') {
    if (status === 'ineligible') return reply(200, { status, revision: 'none' });
    if (((status === 'configured' || status === 'inactive') && uuid(result.revision)) ||
        (status === 'empty' && result.revision === 'none')) {
      return reply(200, { status, revision: result.revision });
    }
    return unavailable();
  }
  if (input.action === 'send-backup-setup' && status === 'sent') {
    const sent = await sendMail(send, mailKey, input.email, 'Verify your Clu backup email',
      code + '\n\nUse this code in Profile → Two-step verification only if you chose this backup email for your own Clu account.' +
      '\n\nIt expires in 10 minutes and works once. This code cannot sign you in.' +
      '\n\nNever share this code, even with support. If you didn’t request this, ignore this email.');
    return sent ? reply(200, { status: 'sent' }) : unavailable();
  }
  if (input.action === 'verify-backup-setup' && status === 'configured') return reply(200, { status });
  if (input.action === 'remove-backup-email' && status === 'removed') return reply(200, { status });
  return unavailable();
}

async function signInOutcome(input, result, send, mailKey, code) {
  if (input.code) {
    if (result?.status === 'granted') return reply(200, { status: 'granted' });
    return result?.status === 'ignored' ? invalid() : unavailable();
  }
  if (result?.status === 'sent') {
    // A provider error or its round-trip time must not identify which
    // address matched. Keep the delivery alive after replying on Supabase.
    const delivery = sendMail(send, mailKey, input.email, 'Your one-time Clu sign-in code',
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
  if (request.method === 'HEAD') return new Response(null, {
    status: configured ? 204 : 503,
    headers: configured ? { ...headers, 'X-Clu-Backup-Email': '2' } : headers,
  });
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
    if (claims.aal !== input.aal) return denied();
    if (input.endpoint === 'process_sfu_recovery' && /@sfu\.ca\.?$/i.test(email)) return denied();
    if (input.aal === 'aal2' && input.email === email.trim().toLowerCase()) return sameEmail();

    // The service-only RPC rechecks the live session, assurance, factors and
    // confirmed email under lock. Reserve capacity first, even if delivery fails.
    const code = input.code ?? (input.action.startsWith('send') ? hex(crypto.getRandomValues(new Uint8Array(6))).toUpperCase() : null);
    const digest = code ? hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code)))) : null;
    const rpc = await send(config.backend + '/rest/v1/rpc/' + input.endpoint, {
      ...options(), method: 'POST',
      headers: { apikey: config.serviceKey, Authorization: 'Bearer ' + config.serviceKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_user_id: user.id, p_session_id: claims.session_id, p_aal: claims.aal,
        p_email: email, p_action: input.action, p_digest: digest,
        ...(input.endpoint === 'process_sfu_recovery' && { p_sfu_email: input.email }),
        ...(input.endpoint === 'process_backup_email' && { p_backup_email: input.email ?? null, p_revision: input.revision ?? null }),
      }),
    });
    if (!rpc.ok) return unavailable();
    const result = await rpc.json();
    if (result?.status === 'limited') return reply(429, { error: 'Please wait before trying again.' });
    if (result?.status === 'denied') return denied();
    if (result?.status === 'invalid') return invalid();
    if (input.aal === 'aal2') return await settingsOutcome(input, result, send, config.mailKey, code);
    if (input.email) return await signInOutcome(input, result, send, config.mailKey, code);
    if (input.action === 'send' && result?.status === 'sent') {
      if (!await deliverSupport(send, config.mailKey, email, code)) return unavailable();
      return reply(200, { status: 'sent' });
    }
    if (input.action === 'support' && result?.status === 'support' && uuid(result.reference)) {
      return reply(200, { status: 'support', reference: result.reference });
    }
    return unavailable();
  } catch { return unavailable(); }
}
