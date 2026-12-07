import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleVerificationRequest } from '../supabase/functions/sfu-verification/worker.mjs';

const config = { backend: 'https://local.invalid', publicKey: 'public-fixture', serviceKey: 'server-fixture', mailKey: 'mail-fixture' };
const claims = Buffer.from(JSON.stringify({ sub: 'test-user', session_id: 'test-session' })).toString('base64url');
const auth = 'Bearer local.' + claims + '.test';
const request = (email = ' Student@SFU.ca ') => new Request('https://local.invalid/functions/v1/sfu-verification', {
  method: 'POST', headers: { Authorization: auth }, body: JSON.stringify({ email }),
});
function fixture(code = 'ABC0123456') {
  const calls = [];
  const send = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/auth/v1/user')) return Response.json({ id: 'test-user' });
    if (url.endsWith('/issue_sfu_verification')) return Response.json(code);
    assert.equal(url, 'https://api.resend.com/emails');
    return Response.json({ id: 'mail' });
  };
  return { calls, send };
}

test('a signed-in student receives a bound code only by email', async () => {
  const { calls, send } = fixture();
  const response = await handleVerificationRequest(request(), config, send);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { accepted: true });
  assert.equal(calls[0].options.headers.Authorization, auth);
  assert.deepEqual(JSON.parse(calls[1].options.body), { p_user_id: 'test-user', p_session_id: 'test-session', p_email: 'student@sfu.ca' });
  const mail = JSON.parse(calls[2].options.body);
  assert.deepEqual(mail.to, ['student@sfu.ca']);
  assert.match(mail.text, /ABC0123456/);
  assert.equal(calls[2].options.headers.Authorization, 'Bearer mail-fixture');
});
test('duplicate or unavailable destination has the same public reply and sends no email', async () => {
  const { calls, send } = fixture(null);
  const response = await handleVerificationRequest(request(), config, send);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { accepted: true });
  assert.equal(calls.length, 2);
});
test('unrelated email addresses and incomplete mail configuration do not issue challenges', async () => {
  const { calls, send } = fixture();
  assert.equal((await handleVerificationRequest(request('student@example.com'), config, send)).status, 400);
  assert.equal((await handleVerificationRequest(request(), { ...config, mailKey: '' }, send)).status, 503);
  assert.equal(calls.length, 0);
});
