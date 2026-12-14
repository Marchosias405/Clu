import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import fixtures from './local-student-fixtures.cjs';
import { handleVerificationRequest } from '../supabase/functions/sfu-verification/worker.mjs';

// Use real local Auth, RPCs and wallets. Capture the outbound email in memory.
const { url, key } = fixtures.localClientConfig();
const serviceKey = process.env.CAMPUSCLUTCH_LOCAL_SERVICE_KEY;
assert.ok(serviceKey, 'Set the local service role key');
const client = (apiKey = key) => createClient(url, apiKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});
const admin = client(serviceKey);
const created = [];
const tag = 'membership-' + randomUUID();
async function signup(email, invite) {
  const student = client();
  const { data, error } = await student.auth.signUp({
    email, password: randomBytes(24).toString('hex'),
    options: { data: invite ? { clu_referral_code: invite } : {} },
  });
  assert.ifError(error);
  assert.equal(data.user.email, email);
  created.push({ id: data.user.id, email });
  assert.ok(data.session, 'Use the disposable stack with local auto-confirm enabled');
  return student;
}
async function rpc(student, name, args) {
  const { data, error } = await student.rpc(name, args);
  assert.ifError(error);
  return data;
}
try {
  const inviter = await signup(tag + '@sfu.ca');
  assert.equal(await rpc(inviter, 'is_my_sfu_verified'), true);
  const invite = await rpc(inviter, 'get_my_referral_code');
  const newcomer = await signup(tag + '@example.org', invite);
  assert.equal(await rpc(newcomer, 'is_my_sfu_verified'), false);
  const wallet = (student) => rpc(student, 'get_my_points');
  assert.equal((await wallet(newcomer)).balance, 0);
  assert.equal((await wallet(inviter)).balance, 100);

  async function requestCode(student, destination, { inboxKey, limited = false, reject = false, loseReceipt = false } = {}) {
    let receivedCode;
    let receivedKey;
    const { data: { session } } = await student.auth.getSession();
    const reply = await handleVerificationRequest(new Request(url, {
      method: 'POST', headers: { Authorization: 'Bearer ' + session.access_token },
      body: JSON.stringify({ email: destination, inboxKey }),
    }), { backend: url, publicKey: key, serviceKey, mailKey: 'local-mail-fixture' }, async (target, options) => {
      if (target === 'https://api.resend.com/emails') {
        const message = JSON.parse(options.body);
        assert.deepEqual(message.to, [destination]);
        receivedCode = message.text.match(/\b[A-F0-9]{10}\b/)?.[0];
        receivedKey = message.text.match(/Inbox key: ([a-f0-9]{32})/)?.[1];
        if (reject) return Response.json({}, { status: 403 });
        if (loseReceipt) throw new Error('Response lost after local inbox received the message');
        return Response.json({ id: 'local-mail-fixture' });
      }
      assert.equal(new URL(target).origin, url);
      return fetch(target, options);
    });
    if (limited) {
      assert.equal(reply.status, 429);
      assert.equal((await reply.json()).mailboxLimited, true);
      assert.equal(receivedCode, undefined);
      return;
    }
    if (reject) {
      assert.equal(reply.status, 503);
      assert.ok(receivedCode);
      assert.equal(await rpc(student, 'confirm_my_sfu_email', { p_code: receivedCode }), false);
      return;
    }
    if (loseReceipt) {
      assert.equal(reply.status, 503);
      assert.equal((await reply.json()).deliveryUncertain, true);
    } else {
      assert.equal(reply.status, 202);
      assert.deepEqual(await reply.json(), { accepted: true });
    }
    assert.ok(receivedCode);
    assert.ok(receivedKey);
    return { code: receivedCode, key: receivedKey };
  }

  const destination = tag + '-campus@sfu.ca';
  // Simulate four other requests against this unique disposable mailbox.
  fixtures.localSql(`insert into account_private.sfu_code_requests(actor,mailbox)
    select gen_random_uuid(), account_private.sfu_mailbox_key('${destination}') from generate_series(1,4);`);
  const rejected = await signup(tag + '-rejected@example.org');
  await requestCode(rejected, destination, { reject: true });
  // A provider error must leave a slot free for the real student.
  // Even when the provider response never arrives, the code and key must
  // work, and the fifth charged slot must stay occupied beyond one minute.
  const { code: receivedCode, key: inboxKey } = await requestCode(newcomer, destination, { loseReceipt: true });
  fixtures.localSql(`update account_private.sfu_code_requests set sent_at=now()-interval '2 minutes'
    where mailbox=account_private.sfu_mailbox_key('${destination}');`);
  const confirm = () => rpc(newcomer, 'confirm_my_sfu_email', { p_code: receivedCode });
  assert.equal(await confirm(), true);
  assert.equal(await rpc(newcomer, 'is_my_sfu_verified'), true);
  assert.equal(await confirm(), false);
  assert.equal((await wallet(newcomer)).balance, 100);
  assert.equal((await wallet(inviter)).balance, 150);

  const other = await signup(tag + '-other@example.org');
  await requestCode(other, destination, { limited: true });
  await requestCode(other, destination, { inboxKey: '0'.repeat(32), limited: true });
  const { code: conflictCode } = await requestCode(other, destination, { inboxKey });
  assert.equal(await rpc(other, 'is_my_sfu_verified'), false);
  assert.equal(await rpc(other, 'confirm_my_sfu_email', { p_code: receivedCode }), false);
  assert.equal(await rpc(other, 'confirm_my_sfu_email', { p_code: 'wrong' }), false);
  const conflict = await other.rpc('confirm_my_sfu_email', { p_code: conflictCode });
  assert.equal(conflict.error?.code, 'PT409');
  assert.match(conflict.error.message, /already in use/);
  assert.equal(await rpc(newcomer, 'is_my_sfu_verified'), true);
  assert.equal((await wallet(newcomer)).balance, 100);
  assert.equal((await wallet(inviter)).balance, 150);
  assert.equal(await rpc(other, 'is_my_sfu_verified'), false);
  assert.equal((await wallet(other)).balance, 0);
  console.log('Passed provider rejection, lost receipt, inbox recovery, fresh and claimed SFU addresses, welcome grant and one-time referral payment.');
} finally {
  fixtures.localSql(`delete from account_private.sfu_code_requests
    where mailbox=account_private.sfu_mailbox_key('${tag}-campus@sfu.ca');`);
  for (const { id, email } of created.reverse()) {
    // As in the app's deletion flow, revoke membership before Auth cleanup.
    // Auth cannot update profile badges. Keep that permission out of its role.
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.match(email, /^membership-[0-9a-f-]{36}(-other|-rejected)?@(sfu\.ca|example\.org)$/);
    const badge = fixtures.localSql(`
      delete from account_private.sfu_memberships m using auth.users u
      where m.profile_id = u.id and u.id = '${id}' and u.email = '${email}';
      select p.is_sfu_verified from public.profiles p join auth.users u on u.id = p.id
      where u.id = '${id}' and u.email = '${email}';`);
    assert.equal(badge, 'f', 'Fixture belongs to this run and its verification badge is cleared');
    const { error } = await admin.auth.admin.deleteUser(id);
    assert.ifError(error);
  }
}
