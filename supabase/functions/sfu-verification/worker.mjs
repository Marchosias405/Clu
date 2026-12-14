const headers = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
};
const reply = (status, body) => Response.json(body, { status, headers });

export async function handleVerificationRequest(request, config, send) {
  const configured = config.mailKey && config.publicKey && config.serviceKey && config.backend;
  // No account lookup, message, or provider call for release probes.
  if (request.method === 'HEAD') return new Response(null, { status: configured ? 204 : 503, headers });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply(405, { error: 'Use POST.' });
  const authorization = request.headers.get('authorization') || '';
  if (!/^Bearer [^\s]+$/i.test(authorization)) return reply(401, { error: 'Sign in first.' });
  let email;
  try {
    const body = await request.json();
    email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  } catch { return reply(400, { error: 'Enter your SFU email address.' }); }
  if (!/^[a-z0-9][a-z0-9._+-]*@sfu\.ca$/.test(email) || email.length > 254)
    return reply(400, { error: 'Enter an address ending in @sfu.ca.' });
  if (!configured)
    return reply(503, { error: 'Verification emails are temporarily unavailable.' });
  try {
    const options = { redirect: 'error', signal: AbortSignal.timeout(15000) };
    const auth = await send(config.backend + '/auth/v1/user', {
      ...options, headers: { apikey: config.publicKey, Authorization: authorization },
    });
    if (auth.status === 401 || auth.status === 403) return reply(401, { error: 'Sign in again to verify.' });
    if (!auth.ok) throw Error('Auth unavailable');
    const user = await auth.json();
    // Auth validated this exact bearer token. Bind the challenge to its live session.
    const payload = authorization.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(payload));
    if (!user.id || claims.sub !== user.id || typeof claims.session_id !== 'string')
      return reply(401, { error: 'Sign in again to verify.' });
    const issued = await send(config.backend + '/rest/v1/rpc/issue_sfu_verification', {
      ...options, method: 'POST', headers: {
        apikey: config.serviceKey, Authorization: 'Bearer ' + config.serviceKey, 'Content-Type': 'application/json',
      }, body: JSON.stringify({ p_user_id: user.id, p_session_id: claims.session_id, p_email: email }),
    });
    if (!issued.ok) {
      const failure = await issued.json();
      if (failure.code === 'P0001') return reply(429, { error: 'Please wait before requesting another code.' });
      if (failure.code === '42501') return reply(403, { error: 'Sign in again to verify.' });
      throw Error('Could not issue code');
    }
    const code = await issued.json();
    // Keep older issuers from exposing a claim during a rolling deployment.
    if (code === 'email_in_use') return reply(202, { accepted: true });
    if (code === 'already_verified') return reply(200, { alreadyVerified: true });
    if (code === 'rate_limited') return reply(429, { error: 'Please wait before requesting another code.' });
    if (typeof code !== 'string' || !/^[A-F0-9]{10}$/i.test(code)) throw Error('Unexpected verification result');
    const sent = await send('https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: 'Bearer ' + config.mailKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Clu <verification@auth.joinclu.app>', to: [email], subject: 'Verify your SFU email for Clu',
        text: 'Enter this code in Clu to verify your SFU email: ' + code.toUpperCase() +
          '\n\nIt expires in 10 minutes. If you didn’t request this, you can ignore this email.',
      }),
    });
    if (!sent.ok) {
      console.warn('Resend rejected SFU verification email', sent.status);
      throw Error('Email service unavailable');
    }
    const receipt = await sent.json();
    if (!receipt?.id) throw Error('Missing email receipt');
    return reply(202, { accepted: true });
  } catch { return reply(503, { error: 'Unable to send a verification code right now. Try again shortly.' }); }
}
