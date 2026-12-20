const headers = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
};
const reply = (status, body) => Response.json(body, { status, headers });

const limited = () => reply(429, { error: 'Please wait before requesting another code.' });
const options = (timeout = 15000) => ({ redirect: 'error', signal: AbortSignal.timeout(timeout) });

async function deliver(send, mailKey, email, { delivery_id: deliveryId, code, inbox_key: inboxKey }) {
  if (typeof code !== 'string' || !/^[A-F0-9]{10}$/.test(code)
    || typeof inboxKey !== 'string' || !/^[a-f0-9]{32}$/.test(inboxKey)) return 'rejected';
  const sent = await send('https://api.resend.com/emails', {
    ...options(), method: 'POST',
    headers: {
      Authorization: 'Bearer ' + mailKey, 'Content-Type': 'application/json',
      'Idempotency-Key': 'clu-sfu/' + deliveryId,
    },
    body: JSON.stringify({
      from: 'Clu <verification@auth.joinclu.app>', to: [email], subject: 'Verify your SFU email for Clu',
      text: code + '\n\nEnter this code in Clu to verify your SFU email. It expires 10 minutes after you first requested this code.' +
        '\nNever share your code or Inbox key. If you didn’t request this, ignore this email.' +
        '\n\nOnly use the Inbox key if Clu asks for it when you request a new code after reaching the inbox limit.' +
        ' It expires 1 hour after the original request.\nInbox key: ' + inboxKey,
    }),
  });
  // Only explicit rejections prove the provider did not accept the mail.
  if ([400, 401, 403, 422, 429].includes(sent.status)) return 'rejected';
  if (!sent.ok) return 'unknown';
  const receipt = await sent.json();
  return typeof receipt?.id === 'string' && receipt.id.trim().length > 0 ? 'accepted' : 'unknown';
}

async function recordDelivery(rpc, userId, deliveryId, outcome) {
  const receipt = { p_user_id: userId, p_delivery_id: deliveryId, p_outcome: outcome };
  // Only retry the idempotent receipt write. If all attempts fail, the
  // reservation remains available for recovery with the same provider key.
  for (const delay of [0, 100, 300]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    try {
      const response = await rpc('record_sfu_delivery', receipt, 2000);
      if (response.ok && await response.json() === true) return;
    } catch {
      // A lost response might mean the write already committed.
    }
  }
}

export async function handleVerificationRequest(request, config, send) {
  const configured = config.mailKey && config.publicKey && config.serviceKey && config.backend;
  // No account lookup, message, or provider call for release probes.
  if (request.method === 'HEAD') return new Response(null, { status: configured ? 204 : 503, headers });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply(405, { error: 'Use POST.' });
  const authorization = request.headers.get('authorization') || '';
  if (!/^Bearer [^\s]+$/i.test(authorization)) return reply(401, { error: 'Sign in first.' });
  let email;
  let inboxKey = null;
  try {
    const body = await request.json();
    if (body?.inboxKey !== undefined) {
      inboxKey = typeof body.inboxKey === 'string' ? body.inboxKey.trim().toLowerCase() : '';
      if (!/^[a-f0-9]{32}$/.test(inboxKey)) return reply(400, { error: 'Enter the 32-character Inbox key.' });
    }
    email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  } catch { return reply(400, { error: 'Enter your SFU email address.' }); }
  if (!/^[a-z0-9][a-z0-9._+-]*@sfu\.ca$/.test(email) || email.length > 254)
    return reply(400, { error: 'Enter an address ending in @sfu.ca.' });
  if (!configured)
    return reply(503, { error: 'Verification emails are temporarily unavailable.' });
  try {
    const auth = await send(config.backend + '/auth/v1/user', {
      ...options(), headers: { apikey: config.publicKey, Authorization: authorization },
    });
    if (auth.status === 401 || auth.status === 403) return reply(401, { error: 'Sign in again to verify.' });
    if (!auth.ok) throw Error('Auth unavailable');
    const user = await auth.json();
    // Auth validated this exact bearer token. Bind the challenge to its live session.
    const payload = authorization.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(payload));
    if (!user.id || claims.sub !== user.id || typeof claims.session_id !== 'string')
      return reply(401, { error: 'Sign in again to verify.' });
    // The reservation below uses service credentials. Check the caller first,
    // using only the live Auth user and the bearer validated by that same call.
    if (user.factors?.some(factor => factor.status === 'verified')) {
      const denied = () => reply(403, { error: 'Complete two-step verification before requesting a code.' });
      if (claims.aal !== 'aal2') return denied();
      // An older AAL2 JWT can outlive its factor. Check the live session
      // through PostgREST under the caller's role, never the worker's.
      const check = await send(config.backend + '/rest/v1/rpc/is_mfa_enforcement_ready', {
        ...options(), method: 'POST', body: '{}',
        headers: { apikey: config.publicKey, Authorization: authorization, 'Content-Type': 'application/json' },
      });
      if (!check.ok || await check.json() !== true) return denied();
    }
    const rpc = (name, body, timeout) => send(config.backend + '/rest/v1/rpc/' + name, {
      ...options(timeout), method: 'POST', headers: {
        apikey: config.serviceKey, Authorization: 'Bearer ' + config.serviceKey, 'Content-Type': 'application/json',
      }, body: JSON.stringify(body),
    });
    const reserved = await rpc('reserve_sfu_verification', {
      p_user_id: user.id, p_session_id: claims.session_id, p_email: email, p_inbox_key: inboxKey,
      // Enrollment can change after the Auth lookup. Always carry the validated
      // token's own assurance, even if the session has since been upgraded.
      p_token_aal: claims.aal === 'aal2' ? 'aal2' : 'aal1',
    });
    const result = await reserved.json();
    if (!reserved.ok) {
      if (result?.code === 'P0001') return limited();
      if (result?.code === '42501') return reply(403, { error: 'Sign in again to verify.' });
      throw Error('Could not reserve a delivery');
    }
    if (result?.status === 'already_verified') return reply(200, { alreadyVerified: true });
    if (result?.status === 'rate_limited') return limited();
    if (result?.status === 'mailbox_limited') return reply(429, {
      mailboxLimited: true, error: 'This inbox reached its hourly limit. Use a recent Inbox key or try again later.',
    });
    if (result?.status !== 'issued' || typeof result.delivery_id !== 'string'
      || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(result.delivery_id))
      throw Error('Unexpected reservation');

    // Issuance commits the challenge and mailbox charge before sending.
    // A lost receipt must leave both valid, just like a successful delivery.
    const outcome = await deliver(send, config.mailKey, email, result).catch(() => 'unknown');
    // A later authorization or rate-limit failure cannot prove that the
    // original send failed. Retain the pending charge and both live codes.
    const ambiguousReplay = result.replay === true && outcome === 'rejected';
    if (outcome === 'rejected' && !ambiguousReplay) {
      // A separate commit is the durable instruction to restore the prior
      // code. The normal receipt path can also finish it if this call fails.
      await rpc('note_sfu_rejection', {
        p_user_id: user.id, p_delivery_id: result.delivery_id,
      }, 2000).catch(() => {});
    }
    if (!ambiguousReplay) await recordDelivery(rpc, user.id, result.delivery_id, outcome);
    if (outcome === 'unknown' || ambiguousReplay) return reply(503, {
      deliveryUncertain: true,
      error: 'We couldn’t confirm delivery. If a code arrives, choose “I already have a code”. Otherwise, try again shortly.',
    });
    if (outcome === 'rejected') throw Error('Delivery rejected');
    return reply(202, { accepted: true });
  } catch { return reply(503, { error: 'Unable to send a verification code right now. Try again shortly.' }); }
}
