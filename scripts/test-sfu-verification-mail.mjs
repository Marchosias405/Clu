import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import { handleVerificationRequest } from '../supabase/functions/sfu-verification/worker.mjs';

const config = { backend: 'https://local.invalid', publicKey: 'public-fixture', serviceKey: 'server-fixture', mailKey: 'mail-fixture' };
const claims = Buffer.from(JSON.stringify({ sub: 'test-user', session_id: 'test-session' })).toString('base64url');
const auth = 'Bearer local.' + claims + '.test';
const request = (email = ' Student@SFU.ca ', inboxKey) => new Request('https://local.invalid/functions/v1/sfu-verification', {
  method: 'POST', headers: { Authorization: auth }, body: JSON.stringify({ email, inboxKey }),
});
const reservation = {
  status: 'reserved', delivery_id: '12345678-1234-4567-8901-abcdef123456',
  code: 'ABC0123456', inbox_key: 'fedcba9876543210fedcba9876543210',
};
const authUrl = config.backend + '/auth/v1/user';
const reserveUrl = config.backend + '/rest/v1/rpc/reserve_sfu_verification';
const resendUrl = 'https://api.resend.com/emails';
const finishUrl = config.backend + '/rest/v1/rpc/finish_sfu_delivery';
function fixture({
  user = () => Response.json({ id: 'test-user' }),
  reserve = () => Response.json(reservation),
  receipt = () => Response.json({ id: 'mail' }),
  finish = () => Response.json(true),
} = {}) {
  const calls = [];
  const send = async (url, options) => {
    calls.push({ url, options });
    return ({ [authUrl]: user, [reserveUrl]: reserve, [resendUrl]: receipt, [finishUrl]: finish })[url]();
  };
  return { calls, send };
}
function assertFinished(calls, accepted) {
  assert.deepEqual(calls.map(call => call.url), [authUrl, reserveUrl, resendUrl, finishUrl]);
  assert.deepEqual(JSON.parse(calls[3].options.body), {
    p_user_id: 'test-user', p_delivery_id: reservation.delivery_id, p_accepted: accepted,
  });
}
async function assertUnavailable(response) {
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'Unable to send a verification code right now. Try again shortly.' });
}

test('a bound code and a separate Inbox key only reach the mailbox, and the delivery is confirmed', async () => {
  const { calls, send } = fixture();
  const response = await handleVerificationRequest(request(), config, send);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { accepted: true });
  assertFinished(calls, true);
  assert.equal(calls[0].options.headers.Authorization, auth);
  assert.equal(calls[0].options.headers.apikey, config.publicKey);
  for (const rpc of [calls[1], calls[3]]) {
    assert.equal(rpc.options.headers.Authorization, 'Bearer ' + config.serviceKey);
    assert.equal(rpc.options.headers.apikey, config.serviceKey);
  }
  assert.deepEqual(JSON.parse(calls[1].options.body), {
    p_user_id: 'test-user', p_session_id: 'test-session', p_email: 'student@sfu.ca', p_inbox_key: null,
  });
  const mail = JSON.parse(calls[2].options.body);
  assert.deepEqual(mail.to, ['student@sfu.ca']);
  assert.ok(mail.text.startsWith(reservation.code + '\n'));
  assert.deepEqual(mail.text.match(/\b[A-F0-9]{10}\b/g), [reservation.code]);
  assert.match(mail.text, /10 minutes/);
  assert.match(mail.text, /Never share/);
  assert.match(mail.text, /1 hour/);
  assert.ok(mail.text.endsWith('\nInbox key: ' + reservation.inbox_key));
  assert.equal(calls[2].options.headers.Authorization, 'Bearer ' + config.mailKey);
  assert.equal(new Set(calls.map(call => call.options.signal)).size, 4);
  for (const { options } of calls) {
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
  }
});
test('an optional Inbox key is trimmed and normalized only for the reservation', async () => {
  const { calls, send } = fixture();
  const supplied = 'ABCD'.repeat(8);
  const response = await handleVerificationRequest(request(undefined, ' ' + supplied + '\n'), config, send);
  assert.deepEqual(await response.json(), { accepted: true });
  assert.equal(JSON.parse(calls[1].options.body).p_inbox_key, supplied.toLowerCase());
  assert.ok(!calls[2].options.body.includes(supplied.toLowerCase()));
  assertFinished(calls, true);
});
test('invalid Inbox keys are rejected before any external call', async () => {
  const { calls, send } = fixture();
  for (const value of [null, {}, 123, '', ' ', 'a'.repeat(31), 'b'.repeat(33), 'x'.repeat(32), ['a'.repeat(32)]]) {
    const response = await handleVerificationRequest(request(undefined, value), config, send);
    assert.equal(response.status, 400);
  }
  assert.equal(calls.length, 0);
});
test('only the mailbox throttle prompts for an Inbox key, without returning secrets', async () => {
  for (const [result, rpcStatus, status, expected] of [
    [{ status: 'already_verified' }, 200, 200, { alreadyVerified: true }],
    [{ status: 'rate_limited' }, 200, 429, { error: 'Please wait before requesting another code.' }],
    [{ code: 'P0001' }, 400, 429, { error: 'Please wait before requesting another code.' }],
    [{ code: '42501' }, 403, 403, { error: 'Sign in again to verify.' }],
    [{ status: 'mailbox_limited' }, 200, 429,
      { mailboxLimited: true, error: 'This inbox reached its hourly limit. Use a recent Inbox key or try again later.' }],
  ]) {
    const { calls, send } = fixture({
      reserve: () => Response.json({ ...reservation, ...result }, { status: rpcStatus }),
    });
    const response = await handleVerificationRequest(request(), config, send);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), expected);
    assert.deepEqual(calls.map(call => call.url), [authUrl, reserveUrl]);
  }
});
test('failed authentication and session mismatch never reserve an email', async () => {
  for (const user of [() => Response.json({}, { status: 401 }), () => Response.json({ id: 'someone-else' })]) {
    const { calls, send } = fixture({ user });
    assert.equal((await handleVerificationRequest(request(), config, send)).status, 401);
    assert.deepEqual(calls.map(call => call.url), [authUrl]);
  }
});
test('a malformed or missing reservation never sends mail or uses a legacy issuer', async () => {
  for (const result of [null, 'email_in_use', reservation.code, { ...reservation, delivery_id: 'bad' }]) {
    const { calls, send } = fixture({ reserve: () => Response.json(result) });
    await assertUnavailable(await handleVerificationRequest(request(), config, send));
    assert.deepEqual(calls.map(call => call.url), [authUrl, reserveUrl]);
  }
  for (const invalid of [{ code: 'abcd012345' }, { inbox_key: 'short' }]) {
    const { calls, send } = fixture({ reserve: () => Response.json({ ...reservation, ...invalid }) });
    await assertUnavailable(await handleVerificationRequest(request(), config, send));
    assert.deepEqual(calls.map(call => call.url), [authUrl, reserveUrl, finishUrl]);
    assert.equal(JSON.parse(calls[2].options.body).p_accepted, false);
  }
});
test('provider failures and invalid receipts release shared mailbox capacity exactly once', async () => {
  for (const receipt of [
    () => Response.json({ id: 'mail' }, { status: 403 }), () => { throw Error('timeout'); },
    () => new Response('invalid json'), () => Response.json({}), () => Response.json({ id: '  ' }),
    () => Response.json({ id: 1 }), () => Response.json(null),
  ]) {
    const { calls, send } = fixture({ receipt });
    await assertUnavailable(await handleVerificationRequest(request(), config, send));
    assertFinished(calls, false);
  }
});
test('a missing, expired or ambiguous confirmation cannot report success or cause a second finish', async () => {
  for (const finish of [
    () => Response.json(false), () => Response.json('true'), () => Response.json(true, { status: 503 }),
    () => { throw Error('connection lost'); }, () => new Response('invalid json'),
  ]) {
    for (const accepted of [true, false]) {
      const { calls, send } = fixture({ finish, receipt: () => Response.json(accepted ? { id: 'mail' } : {}) });
      await assertUnavailable(await handleVerificationRequest(request(), config, send));
      assertFinished(calls, accepted);
    }
  }
});
test('unrelated email addresses and incomplete mail configuration do not issue challenges', async () => {
  const { calls, send } = fixture();
  assert.equal((await handleVerificationRequest(request('student@example.com'), config, send)).status, 400);
  assert.equal((await handleVerificationRequest(request(), { ...config, mailKey: '' }, send)).status, 503);
  assert.equal(calls.length, 0);
});

test('readiness probe needs all worker secrets and makes no outbound call', async () => {
  const { calls, send } = fixture();
  for (const missing of ['', ...Object.keys(config)]) {
    const response = await handleVerificationRequest(new Request('https://local.invalid', { method: 'HEAD' }),
      { ...config, [missing]: '' }, send);
    assert.equal(response.status, missing ? 503 : 204);
    assert.equal(await response.text(), '');
  }
  assert.equal(calls.length, 0);
});
