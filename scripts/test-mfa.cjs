/* global __dirname */
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function load(name, modules) {
  const exports = {};
  const source = fs.readFileSync(path.resolve(__dirname, '../src/lib', name + '.ts'), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require: id => modules[id], crypto, Error, AbortController, clearTimeout,
    setTimeout(fn, delay) {
      if (delay === 1200) return fn();
      assert.equal(delay, 15000);
      return setTimeout(fn, delay);
    } });
  return exports;
}
const api = load('mfa', { './sessionIdentity': load('sessionIdentity', { 'base64-js': require('base64-js') }) });

const accountId = 'student';
const loginId = crypto.randomUUID();
function bearer(sequence, sessionId = loginId, sub = accountId) {
  return 'header.' + Buffer.from(JSON.stringify({ sub, session_id: sessionId, sequence })).toString('base64url') + '.signature';
}
test('temporary student access is bound to a bearer and rejects malformed lifetimes', async () => {
  for (const [data, expected] of [[1, 1], [28800, 28800], [28801, 0], [-1, 0], [1.1, 0], ['42', 0], [null, 0]]) {
    const rpc = name => ({ setHeader: (key, value) => {
      assert.deepEqual([name, key, value], ['my_sfu_recovery_remaining', 'Authorization', 'Bearer current']);
      return { data };
    } });
    assert.equal(await api.sfuAccessSeconds({ rpc }, 'current'), expected);
  }
  assert.equal(await api.sfuAccessSeconds({ rpc() { throw Error(); } }, 'current'), 0);
});

test('backup addresses allow independent mailboxes and reject sign-in aliases', () => {
  for (const email of ['a@other.test', 't+ag@sfu.ca', 'a.b@my-school.ac.uk', ' a_b+test@Foo.ca ']) {
    assert.equal(api.backupEmailError(email, 'main@example.test'), '');
  }
  for (const email of ['a..b@sfu.ca', 'a.@sfu.ca', 'a b@example.com', 'a@-a.com', 'x@a.t', 'x@y', 'naïve@a.bz',
    'a'.repeat(65) + '@a.ca', 'a@' + 'a'.repeat(64) + '.ca', 'a@' + 'a.'.repeat(126) + 'ca']) {
    assert.match(api.backupEmailError(email), /valid email/);
  }
  for (const [login, email] of [
    ['USER@example.org', ' user@EXAMPLE.org '], ['user+tag@test.org', 'user+other@test.org'],
    ['user.name@gmail.com', 'u.ser.name+backup@googlemail.com'], ['a@SFU.CA', 'alias@mail.sfu.ca'],
  ]) assert.match(api.backupEmailError(email, login), /different inbox/);
  assert.match(api.backupEmailError('nickname@sfu.ca', 'login@sfu.ca'), /outside SFU/);
  assert.equal(api.backupEmailError('student@example.org', 'login@sfu.ca'), '');
});

test('reject sign-in mailbox, malformed code and account switch before requesting access', async () => {
  const { client, state } = fixture();
  state.user.email = 'sign-in@example.test';
  const send = email => api.updateBackup(client, accountId, { action: 'send-backup-email', email });
  await assert.rejects(send('sign-in+backup@example.test'), /different inbox/);
  await assert.rejects(api.updateBackup(client, accountId, {
    action: 'verify-backup-email', email: 'a@sfu.ca', code: '123456',
  }), /12 characters/);
  state.user.id = 'other';
  await assert.rejects(send('a@sfu.ca'), /sign-in changed/);
});
const verified = { factor_type: 'totp', status: 'verified', id: 'app' };
const pending = { ...verified, status: 'unverified', id: 'pending' };
function fixture() {
  const calls = [];
  const user = { id: accountId, factors: [] };
  const state = { ready: true, level: 'aal1', next: 'aal1', user, success: true };
  const session = { access_token: 'first', user };
  const auth = {
    getSession: async () => ({ data: { session } }),
    getUser: async jwt => {
      assert.equal(jwt, 'first');
      return { data: { user: state.user } };
    },
    refreshSession: async () => { calls.push('refresh'); return { data: { session } }; },
    mfa: {
      getAuthenticatorAssuranceLevel: async jwt => {
        assert.equal(jwt, 'first');
        return { data: { currentLevel: state.level, nextLevel: state.next }, error: state.error };
      },
      challengeAndVerify: async ({ factorId, code }) => {
        calls.push('challenge');
        assert.equal(factorId, verified.id);
        assert.equal(code, '012345');
        if (!state.success) throw new Error('private-diagnostics');
        return { data: { access_token: 'second', user: state.user } };
      },
      enroll: async options => {
        calls.push(options.friendlyName);
        assert.equal(options.factorType, 'totp');
        assert.equal(options.issuer, options.friendlyName);
        assert.match(options.issuer, /^Clu-[0-9a-f]{8}$/);
        return { data: { id: 'new', totp: { secret: 'fixture', qr_code: 'data:image/svg+xml;utf-8,<svg/>' } } };
      },
      unenroll: async ({ factorId }) => {
        calls.push('remove');
        return { data: { id: factorId } };
      },
    },
  };
  const client = { auth, rpc: async name => {
    assert.equal(name, 'is_mfa_enforcement_ready');
    return { data: state.ready };
  } };
  return { auth, client, state, calls, check: () => api.signInChallenge(auth, 'first', accountId) };
}

test('Google, Discord and email use live enrollment state, including multiple authenticators', async () => {
  for (const provider of ['google', 'discord', 'email']) {
    const { state, check } = fixture();
    state.user.app_metadata = { provider };
    state.user.factors = [pending];
    assert.equal((await check()).length, 0);
    state.user.factors.push(verified, { ...verified, id: 'backup' });
    state.next = 'aal2';
    assert.deepEqual(Array.from(await check(), f => f.id), ['app', 'backup']);
    state.level = 'aal2';
    assert.equal((await check()).length, 0);
  }
});

test('unavailable Auth, unknown factors, changed identities and malformed assurance fail closed', async () => {
  const { state, check } = fixture();
  state.next = 'aal2';
  for (const factors of [[], [pending], [{ ...verified, factor_type: 'phone' }]]) {
    state.user.factors = factors;
    await assert.rejects(check);
  }
  state.user = { id: 'other', factors: [verified] };
  await assert.rejects(check);
  state.level = null;
  await assert.rejects(check);
  state.level = 'aal2';
  state.error = new Error('unavailable');
  await assert.rejects(check);
});

test('a missing server safeguard prevents setup, and abandoned setups can be retried without removal', async () => {
  const { client, state, calls } = fixture();
  for (const ready of [false, null, 'true']) {
    state.ready = ready;
    await assert.rejects(api.beginSetup(client, accountId));
  }
  state.ready = true;
  state.user.factors = [verified];
  await assert.rejects(api.beginSetup(client, accountId));
  assert.equal(calls.length, 0);
  state.user.factors = [pending];
  const setup = await api.beginSetup(client, accountId);
  assert.equal(setup.qrSvg, '<svg/>');
  assert.equal(setup.label, calls[0]);
  await api.beginSetup(client, accountId);
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0], calls[1]);
});

test('verification only exposes safe guidance for returned and thrown Auth failures', async () => {
  const { auth } = fixture();
  const raw = 'private-diagnostics 012345';
  for (const [code, status, expected] of [
    ['mfa_verification_failed', 422, /automatic date and time/],
    ['mfa_ip_address_mismatch', 422, /network changed/],
    ['mfa_challenge_expired', 422, /expired/],
    ['mfa_factor_not_found', 404, /sign in again/],
    ['mfa_totp_verify_not_enabled', 403, /unavailable/],
    ['over_request_rate_limit', 429, /Too many attempts/],
    [undefined, 429, /Too many attempts/],
    ['unexpected_failure', 500, /connection/],
  ]) {
    const error = Object.assign(new Error(raw), { code, status });
    for (const throws of [true, false]) {
      auth.mfa.challengeAndVerify = async () => {
        if (throws) throw error;
        return { data: null, error };
      };
      await assert.rejects(api.verifyTotp(auth, accountId, verified.id, '012345'), cause => {
        assert.match(api.verificationMessage(cause), expected);
        assert.doesNotMatch(cause.message, /private-diagnostics|012345/);
        return true;
      });
    }
    assert.doesNotMatch(api.verificationMessage(error), /private-diagnostics|012345/);
  }
});

test('backup setup stops on a rotated login, different user, missing assurance or malformed proof', async () => {
  const { client, state, calls, auth } = fixture();
  const verify = (userId, code) => api.updateBackup(client, userId, {
    action: 'verify-backup-setup', email: 'backup@example.com', code,
  });
  const code = 'ABC123ABC123';
  let requests = 0;
  client.functions = { invoke: async () => {
    requests++;
    if (!state.user.factors.length) return { error: { context: { status: 403 } } };
    auth.getSession = async () => ({ data: { session: { user: state.user, access_token: 'another-session' } } });
    return { data: { status: 'configured' } };
  } };
  await assert.rejects(verify('other', code), /sign-in changed/);
  await assert.rejects(verify(accountId, '123456'), /12 characters/);
  assert.equal(requests, 0);
  await assert.rejects(verify(accountId, code), /fresh sign-in/);
  state.user.factors = [verified];
  await assert.rejects(api.beginSetup(client, accountId), /account changed/);
  await assert.rejects(verify(accountId, code), /sign-in changed/);
  assert.equal(requests, 2);
  assert.deepEqual(calls, []);
});

test('uncertain delivery is distinct from a rejected send in both backup email flows', async () => {
  for (const action of ['send-backup-email', 'send-backup-setup']) {
    const { client, calls } = fixture();
    (await client.auth.getSession()).data.session.access_token = bearer(1);
    const request = { action, email: 'backup@example.org', ...(action === 'send-backup-setup' && { revision: 'none' }) };
    for (const status of [400, 401, 403, 409, 422, 429, 503, null]) {
      client.functions = { invoke: async () => {
        if (!status) throw new Error('private-diagnostics');
        return { error: { context: { status } } };
      } };
      await assert.rejects(api.updateBackup(client, accountId, request), error => {
        assert.equal(api.isBackupSendUncertain(error), status === 503 || status === null);
        assert.equal(api.backupRefreshRetry(error), null);
        assert.doesNotMatch(error.message, /private-diagnostics/);
        return true;
      });
    }
    assert.deepEqual(calls, []);
  }
});

test('only the same live login keeps backup code entry open after token rotation', async () => {
  for (const action of ['send-backup-email', 'send-backup-setup']) {
    const request = { action, email: 'backup@example.org', ...(action === 'send-backup-setup' && { revision: 'none' }) };
    for (const lost of [true, false]) {
      for (const [token, userId] of [
        [bearer(2), accountId], [bearer(2, crypto.randomUUID()), accountId],
        [bearer(2, null), accountId], [bearer(2, loginId, 'other'), accountId],
        [bearer(2), 'other'], ['invalid', accountId], [null, null],
      ]) {
        const { client, auth } = fixture();
        let live = { access_token: bearer(1), user: { id: accountId } };
        auth.getSession = async () => ({ data: { session: live } });
        client.functions = { invoke: async () => {
          live = token && { access_token: token, user: { id: userId } };
          if (lost) throw new Error('lost response');
          return { data: { status: 'sent' } };
        } };
        const result = api.updateBackup(client, accountId, request);
        if (token !== bearer(2) || userId !== accountId) {
          await assert.rejects(result, /sign-in changed/);
        } else if (lost) {
          await assert.rejects(result, api.isBackupSendUncertain);
        } else await result;
      }
    }
    const { client } = fixture();
    await assert.rejects(api.updateBackup(client, accountId, request), /sign-in changed/);
  }
});

test('same-session token rotation still blocks verification, removal and status responses', async () => {
  for (const [action, status] of [
    ['verify-backup-setup', 'configured'], ['verify-backup-email', 'granted'],
    ['remove-backup-email', 'removed'], ['backup-status', 'empty'],
  ]) {
    const { auth, client } = fixture();
    const session = (await auth.getSession()).data.session;
    session.access_token = bearer(1);
    client.functions = { invoke: async () => {
      session.access_token = bearer(2);
      return { data: { status, revision: 'none' } };
    } };
    const request = action === 'backup-status' ? api.getBackupStatus(client, accountId)
      : api.updateBackup(client, accountId, { action, email: 'backup@example.org', code: 'ABCDEF012345' });
    await assert.rejects(request, /sign-in changed/);
  }
});

test('refresh-only retry after verification requires the original session and a live grant', async () => {
  for (const outcome of ['success', 'noGrant', 'switched', 'rotated', 'signedOut', 'switchDuringCheck']) {
    const { client, auth, calls, state } = fixture();
    let live = (await auth.getSession()).data.session;
    auth.getSession = async () => ({ data: { session: live } });
    client.functions = { invoke: async (_, options) => {
      calls.push(options.body.action);
      return { data: { status: 'granted' } };
    } };
    auth.refreshSession = async () => {
      calls.push('refresh');
      if (outcome === 'success') throw new Error('private-diagnostics');
      return { error: new Error('private-diagnostics'), data: { session: null } };
    };
    let retry;
    await assert.rejects(api.updateBackup(client, accountId, {
      action: 'verify-backup-email', email: 'other@example.test', code: 'ABCDEF012345',
    }), error => {
      retry = api.backupRefreshRetry(error);
      assert.equal(typeof retry, 'function');
      assert.match(error.message, /refresh this sign-in/);
      assert.doesNotMatch(error.message, /private-diagnostics|ABCDEF012345/);
      return true;
    });
    const changed = { user: { id: 'other' }, access_token: 'other' };
    if (outcome === 'switched') live = changed;
    if (outcome === 'rotated') live = { ...live, access_token: 'new-login' };
    if (outcome === 'signedOut') live = null;
    auth.refreshSession = async () => {
      calls.push('retry');
      live = { user: state.user, access_token: 'renewed' };
      return auth.getSession();
    };
    client.rpc = name => ({ setHeader(key, value) {
      calls.push([name, key, value]);
      if (outcome === 'switchDuringCheck') live = changed;
      return { data: outcome === 'noGrant' ? 0 : 18000 };
    } });
    if (outcome === 'success') await retry();
    else await assert.rejects(retry);
    const expected = ['verify-backup-email', 'refresh'];
    if (['success', 'noGrant', 'switchDuringCheck'].includes(outcome)) {
      expected.push('retry', ['my_sfu_recovery_remaining', 'Authorization', 'Bearer renewed']);
    }
    assert.deepEqual(calls, expected, outcome);
  }
});

test('lost sign-in replies need a confirmed grant for the renewed bearer and never replay a code', async () => {
  for (const response of [{ error: { context: { status: 503 } } }, { data: { status: 'unexpected' } },
    { error: new Error('transport') }, null]) {
    const { client, state, auth, calls } = fixture();
    client.functions = { invoke: async () => {
      calls.push('verify');
      if (!response) throw new Error('private diagnostics');
      return response;
    } };
    auth.refreshSession = async () => {
      calls.push('refresh');
      auth.getSession = async () => ({ data: { session: { access_token: 'renewed', user: state.user } } });
      return auth.getSession();
    };
    client.rpc = name => ({ setHeader(key, value) {
      calls.push([name, key, value]);
      return { data: 18000 };
    } });
    await api.updateBackup(client, accountId, {
      action: 'verify-backup-email', email: 'other@example.test', code: 'ABCDEF012345',
    });
    assert.deepEqual(calls, ['verify', 'refresh', ['my_sfu_recovery_remaining', 'Authorization', 'Bearer renewed']]);
  }
});

test('a lost reply cannot refresh a replaced sign-in, trust another bearer or claim an unavailable grant', async () => {
  for (const outcome of ['signout', 'switched', 'rotated', 'inPlace', 'stale', 'switchOnRefresh', 'switchDuringCheck', 'unavailable', 'rejected']) {
    const { client, auth, state, calls } = fixture();
    const next = { user: state.user, access_token: 'new' };
    const other = { user: { id: 'other' }, access_token: 'other' };
    const live = session => { auth.getSession = async () => ({ data: { session } }); };
    client.functions = { invoke: async () => {
      if (outcome === 'signout') live(null);
      if (outcome === 'switched') live(other);
      if (outcome === 'rotated') live(next);
      if (outcome === 'inPlace') (await auth.getSession()).data.session.access_token = 'replaced';
      if (outcome === 'rejected') return { error: { context: { status: 400 } } };
      throw new Error('response lost');
    } };
    auth.refreshSession = async () => {
      calls.push('refresh');
      if (outcome === 'stale') return auth.getSession();
      live(outcome === 'switchOnRefresh' ? other : next);
      return { data: { session: next } };
    };
    client.rpc = () => ({ setHeader() {
      calls.push('grant');
      if (outcome === 'switchDuringCheck') live(other);
      if (outcome === 'unavailable') throw new Error('offline');
      return { data: 28800 };
    } });
    await assert.rejects(api.updateBackup(client, accountId, {
      action: 'verify-backup-email', email: 'other@example.test', code: 'ABCDEF012345',
    }), /sign-in changed|refresh this sign-in|confirm this sign-in|expired/);
    if (['stale', 'switchOnRefresh'].includes(outcome)) assert.deepEqual(calls, ['refresh']);
    else if (['switchDuringCheck', 'unavailable'].includes(outcome)) assert.deepEqual(calls, ['refresh', 'grant']);
    else assert.deepEqual(calls, []);
  }
});

test('removal requires a fresh same-account challenge, then refreshes assurance', async () => {
  const { auth, state, calls } = fixture();
  const remove = code => api.removeAuthenticator(auth, accountId, verified.id, code);
  await assert.rejects(remove('1234'));
  await assert.rejects(api.verifyTotp(auth, 'other', verified.id, '012345'));
  assert.deepEqual(calls, []);
  state.success = false;
  await assert.rejects(remove('012345'), error => !error.message.includes('private-diagnostics'));
  state.success = true;
  state.user = { id: 'other' };
  await assert.rejects(remove('012345'));
  assert.deepEqual(calls, ['challenge', 'challenge']);
  state.user = { id: accountId };
  await remove('012345');
  assert.deepEqual(calls.slice(-3), ['challenge', 'remove', 'refresh']);
});
