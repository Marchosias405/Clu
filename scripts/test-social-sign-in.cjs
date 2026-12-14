/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { AuthClient } = require('@supabase/auth-js');
const ts = require('typescript');

const endpoint = 'https://fixture.supabase.co';
const webOrigin = 'https://clu--pilot.expo.app';
const invite = '0123456789ABCDEF';
const file = path.join(__dirname, '../src/lib/socialSignIn.ts');
const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function harness(os = 'web') {
  const records = new Map();
  const storage = {
    async setItem(key, value) { records.set(key, value); },
    async getItem(key) { return records.get(key) ?? null; },
    async removeItem(key) { records.delete(key); },
    async compareExchange(key, expected, value) {
      if (records.get(key) !== expected) return false;
      if (value === null) records.delete(key); else records.set(key, value);
      return true;
    },
  };
  const browser = [], native = [], exchanges = [], claims = [];
  const settings = { external: { google: true, discord: false, facebook: true } };
  // Generate the start URL with the installed Auth SDK, without contacting a provider.
  const sdk = new AuthClient({ url: endpoint + '/auth/v1', storage, storageKey: 'fixture',
    autoRefreshToken: false, detectSessionInUrl: false, flowType: 'pkce' });
  const auth = {
    signInWithOAuth: params => sdk.signInWithOAuth(params),
    async exchangeCodeForSession(code) {
      exchanges.push(code);
      return { data: { user: { id: 'student', app_metadata: { provider: 'google' } } } };
    },
  };
  const modules = {
    'react-native': { Platform: { OS: os }, Linking: { openURL: url => native.push(url) } },
    './credentialStorage': { credentialStorage: storage },
    './env': { env: { supabaseUrl: endpoint, supabasePublishableKey: 'public-fixture' } },
    './supabase': { supabase: { auth, rpc(name, params) { claims.push([name, params.p_code]); return {}; } } },
  };
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, URL, require: key => modules[key],
    window: { location: { origin: webOrigin, assign: url => browser.push(url) } },
    fetch: async (url, options) => {
      assert.equal(url, endpoint + '/auth/v1/settings');
      assert.equal(options.headers.apikey, 'public-fixture');
      return { ok: true, json: () => settings };
    },
  });
  return { api: exports, browser, native, exchanges, claims, auth, settings };
}

test('buttons follow this backend’s enabled providers and registration settings', async () => {
  const { api, settings } = harness();
  const signal = new AbortController().signal;
  assert.deepEqual([...await api.availableSocialProviders(true, signal)], ['google']);
  settings.external.discord = true;
  settings.disable_signup = true;
  assert.deepEqual([...await api.availableSocialProviders(false, signal)], ['google', 'discord']);
  assert.deepEqual([...await api.availableSocialProviders(true, signal)], []);
  settings.external = { email: true };
  assert.deepEqual([...await api.availableSocialProviders(false, signal)], []);
});

for (const [os, expectedCallback] of [
  ['web', webOrigin + '/auth/social-callback'], ['android', 'clu://auth/social-callback'],
]) {
  test(os + ' opens the Supabase PKCE flow and requests the provider email', async () => {
    const { api, browser, native } = harness(os);
    await api.startSocialSignIn('discord');
    const [target] = os === 'web' ? browser : native;
    const url = new URL(target);
    assert.equal(url.origin + url.pathname, endpoint + '/auth/v1/authorize');
    assert.equal(url.searchParams.get('provider'), 'discord');
    assert.equal(url.searchParams.get('scopes'), 'identify email');
    assert.equal(url.searchParams.get('redirect_to'), expectedCallback);
    assert.equal(url.searchParams.get('code_challenge_method'), 's256');
    assert.match(url.searchParams.get('code_challenge'), /^[A-Za-z0-9_-]{43}$/);
    assert.equal(os === 'web' ? native.length : browser.length, 0);
  });
}

test('a repeated callback exchanges once and restores an invite only for its account', async () => {
  const { api, exchanges, claims } = harness();
  await api.startSocialSignIn('google', invite.toLowerCase());
  await Promise.all([api.finishSocialSignIn('once'), api.finishSocialSignIn('once')]);
  assert.deepEqual(exchanges, ['once']);
  assert.equal(await api.getSocialInvite('someone-else'), '');
  assert.equal(await api.getSocialInvite('student'), invite);
  await api.attachSocialInvite(invite.toLowerCase());
  assert.deepEqual(claims, [['attach_my_oauth_referral', invite]]);
  await api.clearSocialInvite('student');
  assert.equal(await api.getSocialInvite('student'), '');
});

test('abandoned or mismatched-provider drafts never attach to another sign-in', async () => {
  const { api } = harness();
  await api.startSocialSignIn('discord', invite);
  await api.finishSocialSignIn('google-result');
  assert.equal(await api.getSocialInvite('student'), '');
  await api.startSocialSignIn('google', invite);
  await api.startSocialSignIn('google');
  await api.finishSocialSignIn('new-attempt');
  assert.equal(await api.getSocialInvite('student'), '');
});

test('invalid invites, rejected exchanges and invalid provider URLs fail without navigation', async () => {
  const { api, browser, auth } = harness();
  await assert.rejects(api.startSocialSignIn('google', 'wrong'), /invite code/);
  await assert.rejects(api.attachSocialInvite('wrong'), /invite code/);
  for (const url of ['https://another.invalid/auth/v1/authorize', endpoint + '/auth/v1/authorize?code_challenge_method=plain&code_challenge=test']) {
    auth.signInWithOAuth = async () => ({ data: { url } });
    await assert.rejects(api.startSocialSignIn('google'), /secure sign-in/);
  }
  auth.exchangeCodeForSession = async () => ({ error: true, data: {} });
  await assert.rejects(api.finishSocialSignIn('expired'), /expired/);
  assert.deepEqual(browser, []);
});
