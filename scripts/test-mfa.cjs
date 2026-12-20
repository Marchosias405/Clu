/* global __dirname */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const api = {};
const source = fs.readFileSync(path.resolve(__dirname, '../src/lib/mfa.ts'), 'utf8');
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: api, crypto, Error });

const accountId = 'student';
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
        assert.equal(options.issuer, 'Clu');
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
  assert.match(setup.qr, /^data:image\/svg\+xml;charset=utf-8,%3Csvg/);
  await api.beginSetup(client, accountId);
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0], calls[1]);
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
