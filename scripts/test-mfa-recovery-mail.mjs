import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { handleMfaRecoveryRequest } from '../supabase/functions/mfa-recovery/worker.mjs';

const config = { backend: 'https://local.invalid', publicKey: 'public-fixture', serviceKey: 'service-fixture', mailKey: 'mail-fixture' };
const endpoint = config.backend + '/functions/v1/mfa-recovery';
const authUrl = config.backend + '/auth/v1/user';
const rpcUrl = config.backend + '/rest/v1/rpc/process_mfa_recovery';
const sfuRpcUrl = config.backend + '/rest/v1/rpc/process_sfu_recovery';
const mailUrl = 'https://api.resend.com/emails';
const userId = 'f1111111-1111-4111-8111-111111111111';
const sessionId = 'f2222222-2222-4222-8222-222222222222';
const reference = 'f3333333-3333-4333-8333-333333333333';
const email = 'student+clu@example.test';
const code = '0A1B2C3D4EF5';
const send = { action: 'send' };
const support = { action: 'verify', purpose: 'support', code: code.toLowerCase() };
const backup = { action: 'verify', purpose: 'backup', code };
const digest = value => createHash('sha256').update(value).digest('hex');

async function run(body = send, {
  claims, user, authorization, method = 'POST', env, auth, rpc, mail, result,
} = {}) {
  const payload = { sub: userId, session_id: sessionId, aal: 'aal1', email: 'old@example.test', ...claims };
  const bearer = 'Bearer local.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.mock';
  const liveUser = {
    id: userId, email, email_confirmed_at: '2026-01-02T00:00:00Z',
    factors: [{ factor_type: 'totp', status: 'verified' }],
    user_metadata: { aal: 'aal2', email: 'other@example.test' }, ...user,
  };
  const calls = [];
  const mockFetch = async (url, options) => {
    calls.push({ url, ...options });
    if (url === authUrl) return auth ? auth() : Response.json(liveUser);
    if (url === rpcUrl || url === sfuRpcUrl) return rpc ? rpc() : Response.json(result ?? { status: 'sent' });
    if (url === mailUrl) return mail ? mail() : Response.json({ id: 'receipt' });
    throw new Error('Unexpected URL');
  };
  const request = new Request(endpoint, {
    method, headers: { Authorization: authorization ?? bearer, 'Content-Type': 'application/json' },
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  const response = await handleMfaRecoveryRequest(request, { ...config, ...env }, mockFetch);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const text = await response.text();
  assert.doesNotMatch(text, /private|fixture|@|0a1b2c3d4ef5|Bearer/i);
  return { status: response.status, body: text ? JSON.parse(text) : null, calls, bearer };
}

test('only a live, confirmed sign-in address receives a recovery code after reservation', async () => {
  const { status, body, calls, bearer } = await run();
  assert.equal(status, 200);
  assert.deepEqual(body, { status: 'sent' });
  assert.deepEqual(calls.map(c => c.url), [authUrl, rpcUrl, mailUrl]);
  const [auth, rpc, mail] = calls;
  assert.deepEqual(auth.headers, { apikey: config.publicKey, Authorization: bearer });
  assert.equal(rpc.headers.apikey, config.serviceKey);
  assert.equal(rpc.headers.Authorization, 'Bearer ' + config.serviceKey);
  assert.equal(mail.headers.Authorization, 'Bearer ' + config.mailKey);
  assert.match(mail.headers['Idempotency-Key'], /^clu-mfa\/[0-9a-f-]{36}$/);
  assert.ok(calls.every(c => c.redirect === 'error' && c.signal));
  const message = JSON.parse(mail.body);
  assert.deepEqual(message.to, [email]);
  assert.equal(message.from, 'Clu <verification@auth.joinclu.app>');
  const issued = message.text.split('\n')[0];
  assert.match(issued, /^[A-F0-9]{12}$/);
  assert.match(message.text, /10 minutes/);
  assert.match(message.text, /Add a backup authenticator/);
  assert.match(message.text, /support reference/);
  assert.doesNotMatch(mail.body, /old@example|other@example|fixture|Bearer/);
  assert.deepEqual(JSON.parse(rpc.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal1',
    p_email: email, p_action: 'send', p_digest: digest(issued),
  });
  const second = await run(send, { claims: { aal: 'aal2' } });
  assert.equal(second.status, 200);
  const backupMail = JSON.parse(second.calls[2].body);
  assert.match(backupMail.text, /Add a backup authenticator/);
  assert.doesNotMatch(backupMail.text, /support reference/);
  assert.notEqual(JSON.parse(second.calls[1].body).p_digest, digest(issued));
});

test('verify sends canonical digests and returns only the expected recovery outcome', async () => {
  for (const [request, aal, expected] of [
    [support, 'aal1', { status: 'support', reference }],
    [backup, 'aal2', { status: 'backup' }],
  ]) {
    const result = { reference, access_token: 'private', ...expected };
    const response = await run(request, { claims: { aal }, result });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, expected);
    assert.deepEqual(response.calls.map(c => c.url), [authUrl, rpcUrl]);
    assert.deepEqual(JSON.parse(response.calls[1].body), {
      p_user_id: userId, p_session_id: sessionId, p_aal: aal,
      p_email: email, p_action: request.purpose, p_digest: digest(code),
    });
  }
});

test('rejects alternate destinations, extra fields, invalid proof and oversized streams', async () => {
  for (const body of [
    null, '{', ' '.repeat(513) + JSON.stringify(send), {}, { ...send, email }, { ...send, userId },
    { ...support, sessionId }, { ...support, purpose: 'send' }, { ...support, code: 123456789012 },
    { ...support, code: 'ABCDEFGHIJKL' }, { ...support, code: code + '1' }, { ...support, code: '012345' },
  ]) {
    const response = await run(body);
    assert.equal(response.status, 400);
    assert.deepEqual(response.calls, []);
  }
});

test('no service call for rejected Auth, mismatched sessions or incorrect assurance', async () => {
  for (const [body, options, expected] of [
    [send, { auth: () => Response.json({ error: 'private' }, { status: 401 }) }, 401],
    [send, { claims: { sub: sessionId } }, 401], [send, { claims: { session_id: 'invalid' } }, 401],
    [send, { claims: { aal: null } }, 401], [send, { user: { email_confirmed_at: null } }, 403],
    [send, { user: { email: 'x@example.test,other@example.test' } }, 403],
    [send, { user: { is_anonymous: true } }, 403], [send, { user: { factors: [] } }, 403],
    [send, { user: { factors: [{ factor_type: 'totp', status: 'unverified' }] } }, 403],
    [send, { user: { factors: [{ factor_type: 'phone', status: 'verified' }] } }, 403],
    [backup, {}, 403], [support, { claims: { aal: 'aal2' } }, 403],
  ]) {
    const response = await run(body, options);
    assert.equal(response.status, expected);
    assert.deepEqual(response.calls.map(c => c.url), [authUrl]);
  }
});

test('limits, invalid proofs, live session denials and unexpected RPC outcomes never send mail', async () => {
  for (const [body, result, status] of [
    [send, { status: 'limited' }, 429], [send, { status: 'denied' }, 403],
    [support, { status: 'invalid' }, 400], [support, { status: 'support' }, 503],
    [support, { status: 'support', reference: 'private' }, 503],
    [support, { status: 'sent' }, 503], [support, { status: 'backup' }, 503],
    [send, { status: 'support', reference }, 503], [send, { status: 'unknown' }, 503],
  ]) {
    const response = await run(body, { result });
    assert.equal(response.status, status);
    assert.deepEqual(response.calls.map(c => c.url), [authUrl, rpcUrl]);
  }
});

test('provider and server failures stay private with no automatic retry', async () => {
  const failed = () => new Response('private', { status: 500 });
  const offline = () => { throw Error('private'); };
  for (const [options, count] of [
    [{ auth: failed }, 1], [{ auth: offline }, 1], [{ rpc: failed }, 2], [{ rpc: offline }, 2],
    [{ mail: failed }, 3], [{ mail: offline }, 3], [{ mail: () => Response.json({ error: 'private' }) }, 3],
  ]) {
    const response = await run(send, options);
    assert.equal(response.status, 503);
    assert.equal(response.calls.length, count);
  }
});

test('release probes, preflight, missing secrets and malformed bearers make no outbound calls', async () => {
  for (const [options, status] of [
    [{ method: 'HEAD' }, 204], [{ method: 'HEAD', env: { mailKey: '' } }, 503],
    [{ method: 'OPTIONS' }, 204], [{ method: 'GET' }, 405], [{ authorization: '' }, 401],
    [{ authorization: 'Bearer invalid' }, 401], [{ env: { serviceKey: '' } }, 503],
  ]) {
    const response = await run(send, options);
    assert.equal(response.status, status);
    assert.deepEqual(response.calls, []);
  }
});

const sfuEmail = 'test_student.1@sfu.ca';
const sendSfu = { action: 'send-sfu', email: '  Test_Student.1@SFU.CA  ' };
const verifySfu = { action: 'verify-sfu', email: sendSfu.email, code: code.toLowerCase() };

test('a confirmed independent mailbox gets only a single-use Clu sign-in message after server authorization', async () => {
  const { status, body, calls, bearer } = await run(sendSfu);
  assert.equal(status, 200);
  assert.deepEqual(body, { status: 'sent' });
  assert.deepEqual(calls.map(c => c.url), [authUrl, sfuRpcUrl, mailUrl]);
  const [auth, rpc, mail] = calls;
  assert.equal(auth.headers.Authorization, bearer);
  assert.equal(rpc.headers.apikey, config.serviceKey);
  assert.equal(rpc.headers.Authorization, 'Bearer ' + config.serviceKey);
  assert.equal(mail.headers.Authorization, 'Bearer ' + config.mailKey);
  const message = JSON.parse(mail.body);
  assert.deepEqual(message.to, [sfuEmail]);
  assert.match(message.subject, /one-time Clu sign-in/);
  assert.match(message.text, /10 minutes/);
  assert.match(message.text, /8 hours/);
  assert.match(message.text, /Never share/);
  assert.doesNotMatch(mail.body, /example\.test|support reference|fixture|Bearer/);
  const issued = message.text.split('\n')[0];
  assert.match(issued, /^[A-F0-9]{12}$/);
  assert.deepEqual(JSON.parse(rpc.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal1',
    p_email: email, p_sfu_email: sfuEmail, p_action: 'send', p_digest: digest(issued),
  });
});

test('SFU verification only accepts a grant from the matching RPC and returns no private details', async () => {
  const response = await run(verifySfu, { result: { status: 'granted', access_token: 'private' } });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { status: 'granted' });
  assert.deepEqual(response.calls.map(c => c.url), [authUrl, sfuRpcUrl]);
  assert.deepEqual(JSON.parse(response.calls[1].body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal1',
    p_email: email, p_sfu_email: sfuEmail, p_action: 'verify', p_digest: digest(code),
  });
  for (const [request, status, expected] of [
    [verifySfu, 'limited', 429], [verifySfu, 'denied', 403], [verifySfu, 'invalid', 400],
    [verifySfu, 'ignored', 400], [verifySfu, 'sent', 503], [verifySfu, 'support', 503],
    [verifySfu, 'backup', 503], [sendSfu, 'granted', 503], [sendSfu, 'limited', 429],
    [sendSfu, 'denied', 403], [sendSfu, 'unknown', 503],
  ]) {
    const failure = await run(request, { result: { status, reference } });
    assert.equal(failure.status, expected);
    assert.deepEqual(failure.calls.map(c => c.url), [authUrl, sfuRpcUrl]);
    assert.deepEqual(Object.keys(failure.body), ['error']);
  }
});

test('SFU requests reject aliases, unrelated domains, extra fields, and invalid verification codes before Auth', async () => {
  for (const request of [sendSfu, verifySfu]) {
    for (const address of [
      null, 123, '', '@sfu.ca', 'x+tag@sfu.ca', 'x@sub.sfu.ca', 'x@sfu.ca.example.test',
      'x@sfu.ca,other@sfu.ca', 'x..a@sfu.ca', 'x.@sfu.ca', 'x@ſfu.ca', 'x\nb@sfu.ca', 'a'.repeat(65) + '@sfu.ca',
    ]) {
      const result = await run({ ...request, email: address });
      assert.equal(result.status, 400);
      assert.deepEqual(result.calls, []);
    }
  }
  for (const request of [
    { ...sendSfu, code }, { ...sendSfu, sessionId }, { ...verifySfu, purpose: 'backup' },
    { ...verifySfu, code: 123456789012 }, { ...verifySfu, code: '012345' }, { ...verifySfu, code: '0A1B2C3D4EFZ' },
  ]) {
    const result = await run(request);
    assert.equal(result.status, 400);
    assert.deepEqual(result.calls, []);
  }
});

test('SFU fallback requires an enrolled AAL1 session and a primary login outside SFU', async () => {
  for (const request of [sendSfu, verifySfu]) {
    for (const options of [
      { claims: { aal: 'aal2' } }, { user: { email: sfuEmail } }, { user: { email: 'other+tag@SFU.CA' } },
      { user: { email_confirmed_at: null } }, { user: { factors: [] } },
    ]) {
      const result = await run(request, options);
      assert.equal(result.status, 403);
      assert.deepEqual(result.calls.map(c => c.url), [authUrl]);
    }
  }
});

test('an ignored SFU address never receives mail and responses conceal delivery status', async () => {
  const ignored = await run(sendSfu, { result: { status: 'ignored' } });
  assert.deepEqual(ignored.calls.map(c => c.url), [authUrl, sfuRpcUrl]);
  assert.equal(ignored.status, 200);
  assert.deepEqual(ignored.body, { status: 'sent' });
  for (const mail of [
    () => Response.json({ id: 'mail' }), () => new Response('private', { status: 500 }),
    () => { throw Error('private'); },
  ]) {
    const attempted = await run(sendSfu, { mail });
    assert.equal(attempted.status, ignored.status);
    assert.deepEqual(attempted.body, ignored.body);
    assert.deepEqual(attempted.calls.map(c => c.url), [authUrl, sfuRpcUrl, mailUrl]);
  }
});

test('Supabase returns the same acknowledgment before SFU email delivery completes', async () => {
  const previous = globalThis.EdgeRuntime;
  const pending = [];
  let finish;
  const provider = new Promise(resolve => { finish = resolve; });
  try {
    globalThis.EdgeRuntime = { waitUntil: promise => pending.push(promise) };
    const result = await run(sendSfu, { mail: () => provider });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { status: 'sent' });
    assert.equal(pending.length, 1);
  } finally {
    if (previous === undefined) delete globalThis.EdgeRuntime;
    else globalThis.EdgeRuntime = previous;
    finish(Response.json({ id: 'mail' }));
    await Promise.all(pending);
  }
});
