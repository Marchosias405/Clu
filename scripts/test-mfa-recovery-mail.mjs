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
const backupRpcUrl = config.backend + '/rest/v1/rpc/process_backup_email';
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
    if ([rpcUrl, sfuRpcUrl, backupRpcUrl].includes(url)) return rpc ? rpc() : Response.json(result ?? { status: 'sent' });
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
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null, calls, bearer };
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
  assert.doesNotMatch(message.text, /Add a backup authenticator/);
  assert.match(message.text, /support reference/);
  assert.doesNotMatch(mail.body, /old@example|other@example|fixture|Bearer/);
  assert.deepEqual(JSON.parse(rpc.body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal1',
    p_email: email, p_action: 'send', p_digest: digest(issued),
  });
  const second = await run(send);
  assert.equal(second.status, 200);
  assert.notEqual(JSON.parse(second.calls[1].body).p_digest, digest(issued));
});

test('primary email can return a support reference only, never a backup authenticator', async () => {
  const expected = { status: 'support', reference };
  const response = await run(support, { result: { access_token: 'private', ...expected } });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, expected);
  assert.deepEqual(response.calls.map(c => c.url), [authUrl, rpcUrl]);
  assert.deepEqual(JSON.parse(response.calls[1].body), {
    p_user_id: userId, p_session_id: sessionId, p_aal: 'aal1',
    p_email: email, p_action: 'support', p_digest: digest(code),
  });
  for (const aal of ['aal1', 'aal2']) {
    const retired = await run(backup, { claims: { aal }, result: { status: 'backup' } });
    assert.equal(retired.status, 400);
    assert.deepEqual(retired.calls, []);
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
    [send, { claims: { aal: 'aal2' } }, 403], [support, { claims: { aal: 'aal2' } }, 403],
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
    if (options.method === 'HEAD') {
      assert.equal(response.headers.get('X-Clu-Backup-Email'), status === 204 ? '2' : null);
    }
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

const trusted = { aal: 'aal2' };
const mailbox = 'student+spare@sub.example.test';
const candidate = '  ' + mailbox.toUpperCase() + '  ';
const settings = { action: 'backup-status' };
const setup = { action: 'send-backup-setup', email: candidate, revision: 'none' };
const confirmSetup = { action: 'verify-backup-setup', email: candidate, code: code.toLowerCase() };
const remove = { action: 'remove-backup-email', revision: reference };
const signIn = { action: 'send-backup-email', email: candidate };
const confirmSignIn = { action: 'verify-backup-email', email: candidate, code: code.toLowerCase() };

test('only enrolled AAL2 sessions can view, add, replace or remove a backup email', async () => {
  for (const body of [settings, setup, confirmSetup, remove, signIn, confirmSignIn]) {
    const signInRequest = body === signIn || body === confirmSignIn;
    const claims = signInRequest ? { aal: 'aal1' } : trusted;
    for (const options of [
      { claims: signInRequest ? trusted : { aal: 'aal1' } },
      { claims, user: { factors: [] } }, { claims, user: { email_confirmed_at: null } },
      { claims, user: { is_anonymous: true } },
    ]) {
      const response = await run(body, options);
      assert.equal(response.status, 403);
      assert.deepEqual(response.calls.map(c => c.url), [authUrl]);
    }
  }
});

test('backup setup prevents use of the primary and honors server checks for sign-in aliases or linked accounts', async () => {
  for (const action of [setup, confirmSetup]) {
    const exact = await run({ ...action, email: ' ' + email.toUpperCase() + ' ' }, { claims: trusted });
    assert.equal(exact.status, 422);
    assert.deepEqual(exact.calls.map(c => c.url), [authUrl]);
    const linked = await run(action, { claims: trusted, result: { status: 'same_email', email: candidate } });
    assert.equal(linked.status, 422);
    assert.deepEqual(linked.calls.map(c => c.url), [authUrl, backupRpcUrl]);
  }
});

test('setup and sign-in send distinct codes to exactly one server-authorized mailbox', async () => {
  for (const request of [setup, { ...setup, revision: reference }, signIn]) {
    const isSetup = request !== signIn;
    const claims = isSetup ? trusted : { aal: 'aal1' };
    const response = await run(request, { claims });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { status: 'sent' });
    assert.deepEqual(response.calls.map(c => c.url), [authUrl, backupRpcUrl, mailUrl]);
    const [, rpc, delivery] = response.calls;
    const message = JSON.parse(delivery.body);
    const issued = message.text.split('\n')[0];
    assert.match(issued, /^[A-F0-9]{12}$/);
    assert.equal(rpc.headers.Authorization, 'Bearer ' + config.serviceKey);
    assert.deepEqual(JSON.parse(rpc.body), {
      p_user_id: userId, p_session_id: sessionId, p_aal: claims.aal, p_email: email,
      p_action: request.action, p_backup_email: mailbox, p_digest: digest(issued),
      p_revision: isSetup ? request.revision : null,
    });
    assert.equal(delivery.headers.Authorization, 'Bearer ' + config.mailKey);
    assert.deepEqual(message.to, [mailbox]);
    assert.equal(message.subject, isSetup ? 'Verify your Clu backup email' : 'Your one-time Clu sign-in code');
    assert.match(message.text, isSetup ? /cannot sign you in/ : /8 hours/);
    assert.match(message.text, /10 minutes/);
    assert.doesNotMatch(message.text, /@|fixture|private|support reference/);
  }
  const independent = await run(signIn, { user: { email: sfuEmail } });
  assert.equal(independent.status, 200);
  assert.deepEqual(JSON.parse(independent.calls[2].body).to, [mailbox]);
});

test('settings status, verification and removal are bound to their own RPC action and revision', async () => {
  for (const [request, expected] of [
    [settings, { status: 'empty', revision: 'none' }],
    [settings, { status: 'configured', revision: reference }],
    [settings, { status: 'inactive', revision: reference }],
    [settings, { status: 'ineligible', revision: 'none' }],
    [confirmSetup, { status: 'configured' }], [remove, { status: 'removed' }],
    [confirmSignIn, { status: 'granted' }],
  ]) {
    const claims = request === confirmSignIn ? { aal: 'aal1' } : trusted;
    const result = { ...expected, email: candidate, access_token: 'private' };
    const response = await run(request, { claims, result });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, expected);
    assert.deepEqual(response.calls.map(c => c.url), [authUrl, backupRpcUrl]);
    assert.deepEqual(JSON.parse(response.calls[1].body), {
      p_user_id: userId, p_session_id: sessionId, p_aal: claims.aal, p_email: email,
      p_action: request.action, p_backup_email: request.email ? mailbox : null,
      p_digest: request.code ? digest(code) : null, p_revision: request.revision ?? null,
    });
  }
});

test('backup email refuses malformed recipients, forged fields, bad revisions and invalid codes before Auth', async () => {
  const malformed = [
    null, false, 7, '', 'a', '   ', '@example.test', 'a@b', 'a@.example.test', 'a@x..example.test',
    '.bad@example.test', 'bad.@example.test', 'bad..alias@example.test', 'bad alias@example.test',
    'name <x@example.test>', 'bad@exampłe.test', 'a@b.test,c@d.test', 'a@b.test;c@d.test', 'a@b.test\nCc:c@d.test',
    'a@b.test@evil.test', 'x@-bad.test', 'x@bad-.test', 'x@bad.123', 'a'.repeat(65) + '@example.test',
    'x@' + 'a'.repeat(64) + '.test', 'a'.repeat(64) + '@' + ('a'.repeat(62) + '.').repeat(3) + 'test',
  ];
  for (const request of [
    ...malformed.flatMap(address => [setup, signIn].map(body => ({ ...body, email: address }))),
    { ...setup, user_id: userId }, { ...settings, email }, { ...confirmSetup, revision: reference },
    { ...setup, revision: null }, { ...remove, revision: 'bad' }, { ...remove, email },
    { ...confirmSetup, code: 123456789012 }, { ...confirmSignIn, code: '123456' }, { ...signIn, code },
    { ...confirmSignIn, session_id: sessionId }, { ...signIn, aal: 'aal2' }, { ...setup, revision: undefined },
  ]) {
    const response = await run(request, { claims: trusted });
    assert.equal(response.status, 400);
    assert.deepEqual(response.calls, []);
  }
});

test('unexpected, stale, throttled and unapproved RPC responses fail closed', async () => {
  const missingRevision = await run(settings, { claims: trusted, result: { status: 'configured', revision: 'none' } });
  assert.equal(missingRevision.status, 503);
  for (const result of [{ status: 'inactive', revision: 'none' }, { status: 'empty', revision: reference }]) {
    assert.equal((await run(settings, { claims: trusted, result })).status, 503);
  }
  for (const [request, status, expected] of [
    [setup, 'limited', 429], [setup, 'conflict', 409], [remove, 'conflict', 409], [confirmSetup, 'invalid', 400],
    [settings, 'configured', 503], [confirmSetup, 'granted', 503], [setup, 'configured', 503], [remove, 'sent', 503],
    [confirmSignIn, 'configured', 503], [signIn, 'limited', 429], [signIn, 'denied', 403],
    [confirmSignIn, 'ignored', 400], [confirmSignIn, 'invalid', 400], [signIn, 'granted', 503],
  ]) {
    const claims = request === signIn || request === confirmSignIn ? { aal: 'aal1' } : trusted;
    const response = await run(request, { claims, result: { status, revision: 'private' } });
    assert.equal(response.status, expected);
    assert.deepEqual(response.calls.map(c => c.url), [authUrl, backupRpcUrl]);
    assert.deepEqual(Object.keys(response.body), ['error']);
  }
});

test('sign-in hides unmatched addresses and provider failures, setup reports delivery failure to a trusted session', async () => {
  const unknown = await run(signIn, { result: { status: 'ignored' } });
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.calls.map(c => c.url), [authUrl, backupRpcUrl]);
  assert.deepEqual(unknown.body, { status: 'sent' });
  for (const mail of [() => new Response('private', { status: 500 }), () => { throw Error('private'); }]) {
    const attempt = await run(signIn, { mail });
    assert.deepEqual(attempt.body, unknown.body);
    assert.equal(attempt.status, unknown.status);
    const trustedAttempt = await run(setup, { claims: trusted, mail });
    assert.equal(trustedAttempt.status, 503);
    assert.deepEqual(trustedAttempt.calls.map(c => c.url), [authUrl, backupRpcUrl, mailUrl]);
  }
});
