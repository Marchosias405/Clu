/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { AuthClient } = require('@supabase/auth-js');
const { createHash } = require('node:crypto');
const ts = require('typescript');

const endpoint = 'https://fixture.supabase.co';
const webOrigin = 'https://clu--pilot.expo.app';
const invite = '0123456789ABCDEF';
function compile(name) {
  return ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/lib', name), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}
const compiled = compile('socialSignIn.ts'), runtime = compile('supabase.ts');

function harness(os = 'web', records = new Map(), tab = new Map(), serverNow = Date.now) {
  const sessionStorage = {
    setItem(key, value) { tab.set(key, value); },
    getItem(key) { return tab.get(key) ?? null; },
    removeItem(key) { tab.delete(key); },
  };
  const storage = {
    async getAllKeys() { return [...records.keys()]; },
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
  // Exercise the production storage adapter and installed SDK in both directions.
  // Only the token endpoint is simulated. For overlapping attempts it checks PKCE.
  const expected = new Map();
  function expectExchange(code, url, userId) {
    expected.set(code, { challenge: new URL(url).searchParams.get('code_challenge'), userId });
  }
  async function tokenEndpoint(url, init) {
    assert.equal(url, endpoint + '/auth/v1/token?grant_type=pkce');
    const { auth_code: code, code_verifier: verifier } = JSON.parse(init.body);
    exchanges.push(code);
    const attempt = expected.get(code);
    if (attempt && createHash('sha256').update(verifier).digest('base64url') !== attempt.challenge) {
      return Response.json({ message: 'Incorrect verifier' }, { status: 400 });
    }
    return Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600,
      user: { id: attempt?.userId ?? 'student', app_metadata: { provider: 'google' } } });
  }
  const env = { supabaseUrl: endpoint, supabasePublishableKey: 'public-fixture' };
  const modules = {
    './serverClock': { forAuthScheduler: raw => raw, serverNow, trustedServerNow: serverNow, syncServerClock: async () => {} },
    'react-native': { Platform: { OS: os }, Linking: { openURL: url => native.push(url) } },
    './credentialStorage': { credentialStorage: storage, sessionStorageForProject: () => storage,
      webOperationStorage: os === 'web' ? storage : undefined },
    './env': { env }, '@/lib/env': { env }, '@/lib/crypto': {}, 'react-native-url-polyfill/auto': {},
    '@supabase/supabase-js': {
      createClient(url, key, options) {
        const auth = new AuthClient({ ...options.auth, url: url + '/auth/v1',
          autoRefreshToken: false, fetch: tokenEndpoint });
        return { auth, rpc(name, params) { claims.push([name, params.p_code]); return {}; } };
      },
    },
  };
  const window = { sessionStorage, location: { origin: webOrigin, assign: url => browser.push(url) } };
  modules['./supabase'] = {};
  vm.runInNewContext(runtime, { exports: modules['./supabase'], URL, window, require: key => modules[key] });
  const { auth } = modules['./supabase'].supabase;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, URL, require: key => modules[key], window,
    fetch: async (url, options) => {
      assert.equal(url, endpoint + '/auth/v1/settings');
      assert.equal(options.headers.apikey, 'public-fixture');
      return { ok: true, json: () => settings };
    },
  });
  return { api: exports, browser, native, exchanges, claims, auth, settings, expectExchange, clock: modules['./serverClock'], storage };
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

for (const os of ['web', 'android']) {
  test(os + ' can start OAuth through a clock timeout and restore the verifier after reload', async () => {
    const records = new Map(), tab = new Map();
    const otherTab = 'clu:oauth-attempt:' + endpoint + ':' + (Date.now() + 60000) + ':' + 'y'.repeat(43);
    if (os === 'web') records.set(otherTab, 'other tab verifier');
    const start = harness(os, records, tab, () => Date.now() + 7200000);
    start.clock.syncServerClock = async () => { throw Error('Clock request timed out'); };
    const before = Date.now();
    await start.api.startSocialSignIn('google', invite);
    const [target] = os === 'web' ? start.browser : start.native;
    const prefix = 'clu:oauth-attempt:' + endpoint + ':';
    const key = prefix + (os === 'web' ? tab.get(prefix) : 'native');
    const { expires } = JSON.parse(records.get(key));
    assert.ok(expires >= before + 900000 && expires <= Date.now() + 900000);
    if (os === 'web') assert.equal(records.get(otherTab), 'other tab verifier');
    let trusted = Date.now() - 7200000;
    const callback = harness(os, records, tab, () => trusted);
    callback.expectExchange('timeout', target, 'alice');
    await callback.api.finishSocialSignIn('timeout');
    assert.equal(await callback.api.getSocialInvite('alice'), invite);
    trusted += 15 * 60000;
    assert.equal(await callback.api.getSocialInvite('alice'), '', 'a fast device cannot extend invite retention');
    assert.equal(records.has(key), false);
  });

  for (const clock of ['local', 'server']) {
    test(os + ' keeps the original ' + clock + ' invite deadline through a callback clock outage', async () => {
      const records = new Map(), tab = new Map();
      const key = 'clu:oauth-invite:' + endpoint + ':alice';
      const offline = async () => { throw Error('No time sample'); };
      let now = Date.now() - 7200000;
      const start = harness(os, records, tab, () => now);
      if (clock === 'local') start.clock.syncServerClock = offline;
      await start.api.startSocialSignIn('google', invite);
      const attempt = [...records.keys()].find(name => name.startsWith('clu:oauth-attempt:'));
      const { expires } = JSON.parse(records.get(attempt));
      const callback = harness(os, records, tab, () => now);
      callback.clock.syncServerClock = offline;
      callback.expectExchange('offline', (os === 'web' ? start.browser : start.native)[0], 'alice');
      await callback.api.finishSocialSignIn('offline');
      assert.equal(records.has(attempt), false);
      assert.equal(tab.size, 0);
      assert.deepEqual(JSON.parse(records.get(key)), { code: invite, clock, expires });
      assert.equal(await callback.api.getSocialInvite('alice'), clock === 'local' ? invite : '');
      assert.equal(await callback.api.getSocialInvite('bob'), '');
      const restored = harness(os, records, tab, () => now);
      assert.equal(await restored.api.getSocialInvite('alice'), invite);
      if (clock === 'server') {
        now = expires;
        assert.equal(await restored.api.getSocialInvite('alice'), '');
      }
    });
  }

  test(os + ' keeps a slow-clock attempt when server time recovers in another tab or on return', async () => {
    const records = new Map(), tab = new Map();
    const trusted = () => Date.now() + 7200000;
    const start = harness(os, records, tab, trusted);
    start.clock.syncServerClock = async () => { throw Error('Clock request timed out'); };
    await start.api.startSocialSignIn('google', invite);
    if (os === 'web') {
      const other = harness('web', records, new Map(), trusted);
      await other.api.startSocialSignIn('google');
    }
    const callback = harness(os, records, tab, trusted);
    callback.expectExchange('slow', (os === 'web' ? start.browser : start.native)[0], 'alice');
    await callback.api.finishSocialSignIn('slow');
    assert.equal(await callback.api.getSocialInvite('alice'), invite);
  });

  test(os + ' still requires verifier storage when server time is unavailable', async () => {
    const start = harness(os);
    start.clock.syncServerClock = async () => { throw Error('Clock request timed out'); };
    start.storage.setItem = async () => { throw Error('Cannot persist verifier'); };
    await assert.rejects(start.api.startSocialSignIn('discord'), /Cannot persist verifier/);
    assert.deepEqual([...start.browser, ...start.native], []);
  });
}

test('cold onboarding waits for trusted time without losing or extending the saved invite', async () => {
  const key = 'clu:oauth-invite:' + endpoint + ':alice';
  const expires = Date.now() + 7200000;
  const raw = JSON.stringify({ code: invite, expires, clock: 'server' });
  const records = new Map([[key, raw]]);
  let trusted = Date.now();
  const app = harness('web', records, new Map(), () => trusted);
  app.clock.syncServerClock = async () => { throw Error('No time sample'); };
  assert.equal(await app.api.getSocialInvite('alice'), '');
  assert.equal(records.get(key), raw);
  app.clock.syncServerClock = async () => { trusted = expires + 60000; };
  assert.equal(await app.api.getSocialInvite('alice'), '');
});

test('a server invite can expire during the final storage read', async () => {
  const key = 'clu:oauth-invite:' + endpoint + ':alice';
  let now = Date.now();
  const expires = now + 5000;
  const records = new Map([[key, JSON.stringify({ code: invite, expires, clock: 'server' })]]);
  const app = harness('web', records, new Map(), () => now);
  const read = app.storage.getItem;
  let reads = 0;
  app.storage.getItem = async name => {
    if (name === key && ++reads === 2) now = expires;
    return read(name);
  };
  assert.equal(await app.api.getSocialInvite('alice'), '');
});

const serverClock = compile('serverClock.ts');
for (const [os, sleepMs, afterSync] of [
  ['web', 10_000, invite], ['web', 16 * 60_000, ''],
  ['android', 10_000, invite], ['android', 16 * 60_000, ''],
]) {
  test(os + ' rechecks server time after sleeping ' + sleepMs + ' ms during the final invite read', async () => {
    const key = 'clu:oauth-invite:' + endpoint + ':alice';
    const epoch = Date.parse('2026-12-31T20:00:00Z');
    const raw = JSON.stringify({ code: invite, expires: epoch + 60000, clock: 'server' });
    const records = new Map([[key, raw]]);
    const app = harness(os, records);
    let wall = epoch, tick = 0, samples = 0, reads = 0;
    // Use the real drift check with independent wall and elapsed clocks.
    vm.runInNewContext(serverClock, {
      exports: app.clock, AbortController, setTimeout, clearTimeout,
      Date: class extends Date { static now() { return wall; } },
      performance: { now: () => tick }, window: { location: { origin: webOrigin } },
      require: name => ({
        './env': { env: { supabaseUrl: endpoint, supabasePublishableKey: 'public-fixture' } },
        'react-native': { Platform: { OS: os } }, 'base64-js': require('base64-js'),
      })[name],
      fetch: async () => {
        samples++;
        return new Response(null, { headers: { Date: new Date(wall).toUTCString() } });
      },
    });
    const read = app.storage.getItem;
    app.storage.getItem = async name => {
      if (name === key && ++reads === 2) {
        tick += 1000;
        wall += sleepMs;
      }
      return read(name);
    };
    assert.equal(await app.api.getSocialInvite('alice'), afterSync, 'onboarding reads the invite only once');
    assert.equal(samples, 2, 'resync once after sleep');
    assert.equal(reads, 3, 'recheck the same invite after resync');
    assert.equal(records.get(key), raw, 'keep the original deadline');
  });
}

test('invite recovery stops after one retry even if the clock drifts again', async () => {
  const key = 'clu:oauth-invite:' + endpoint + ':alice';
  const raw = JSON.stringify({ code: invite, expires: Date.now() + 60000, clock: 'server' });
  const records = new Map([[key, raw]]);
  const app = harness('android', records);
  let samples = 0;
  app.clock.syncServerClock = async () => { samples++; };
  app.clock.trustedServerNow = () => samples <= 2 ? undefined : Date.now();
  assert.equal(await app.api.getSocialInvite('alice'), '');
  assert.equal(samples, 2);
  assert.equal(records.get(key), raw);
});

test('an invite replaced by another tab during resync cannot prefill the old or new code', async () => {
  const key = 'clu:oauth-invite:' + endpoint + ':alice';
  const draft = { code: invite, expires: Date.now() + 60000, clock: 'server' };
  const replacement = JSON.stringify({ ...draft, code: 'FEDCBA9876543210' });
  const records = new Map([[key, JSON.stringify(draft)]]);
  const app = harness('web', records);
  let samples = 0;
  app.clock.syncServerClock = async () => {
    if (++samples === 2) records.set(key, replacement);
  };
  app.clock.trustedServerNow = () => samples === 1 ? undefined : Date.now();
  assert.equal(await app.api.getSocialInvite('alice'), '');
  assert.equal(records.get(key), replacement);
});

test('clock recovery cannot revive cleared or expired device-time invites', async () => {
  const key = 'clu:oauth-invite:' + endpoint + ':alice';
  const now = Date.now() - 7200000;
  const app = harness('web', new Map(), new Map(), () => now);
  const expires = now + 60000;
  await app.storage.setItem(key, JSON.stringify({ code: invite, expires, clock: 'server' }));
  app.clock.syncServerClock = async () => app.api.clearSocialInvite('alice');
  assert.equal(await app.api.getSocialInvite('alice'), '');
  app.clock.syncServerClock = async () => {};
  for (const clock of ['local', undefined]) {
    await app.storage.setItem(key, JSON.stringify({ code: invite, expires, clock }));
    assert.equal(await app.api.getSocialInvite('alice'), '');
  }
});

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

test('a fractional server timestamp keeps the web PKCE verifier available after redirect', async () => {
  const records = new Map(), tab = new Map();
  const now = () => 1_800_000_000_000.75;
  const start = harness('web', records, tab, now);
  await start.api.startSocialSignIn('google', invite);
  const locator = tab.get('clu:oauth-attempt:' + endpoint + ':');
  assert.match(locator, /^server:1800000900000:[A-Za-z0-9_-]{43}$/);
  const callback = harness('web', records, tab, now);
  callback.expectExchange('fractional', start.browser[0], 'alice');
  await callback.api.finishSocialSignIn('fractional');
  assert.equal(await callback.api.getSocialInvite('alice'), invite);
  assert.equal(tab.size, 0);
});

const secondInvite = 'FEDCBA9876543210';

test('two tabs completing Google sign-in after reload keep their own verifiers and invites', async () => {
  const records = new Map(), tabA = new Map(), tabB = new Map();
  const a = harness('web', records, tabA), b = harness('web', records, tabB);
  await a.api.startSocialSignIn('google', invite);
  await b.api.startSocialSignIn('google', secondInvite);
  assert.notDeepEqual(tabA, tabB);
  for (const tab of [tabA, tabB]) {
    assert.equal(tab.size, 1);
    assert.match([...tab.values()][0], /^server:\d{13}:[A-Za-z0-9_-]{43}$/);
  }
  const first = harness('web', records, tabA), second = harness('web', records, tabB);
  first.expectExchange('code-a', a.browser[0], 'alice');
  second.expectExchange('code-b', b.browser[0], 'bob');
  await first.api.finishSocialSignIn('code-a');
  assert.equal(tabA.size, 0);
  assert.equal(tabB.size, 1);
  assert.equal(await first.api.getSocialInvite('alice'), invite);
  await second.api.finishSocialSignIn('code-b');
  assert.equal(await second.api.getSocialInvite('bob'), secondInvite);
  assert.equal(await first.api.getSocialInvite('alice'), invite);
  assert.equal([...records.keys()].some(key => key.startsWith('clu:oauth-attempt:')), false);
});

for (const source of ['legacy device', 'v49 server']) {
  test('an untagged ' + source + ' deadline survives a web upgrade without restarting', async () => {
    const records = new Map(), tab = new Map();
    const prefix = 'clu:oauth-attempt:' + endpoint + ':';
    const start = harness('web', records, tab);
    await start.api.startSocialSignIn('google', invite);
    const current = prefix + tab.get(prefix);
    const { code, provider, verifier } = JSON.parse(records.get(current));
    records.delete(current);
    const local = Date.now();
    let now = local + (source === 'legacy device' ? 7200000 : -7200000);
    const expires = (source === 'legacy device' ? local : now) + 60000;
    const locator = expires + ':' + new URL(start.browser[0]).searchParams.get('code_challenge');
    tab.set(prefix, locator);
    records.set(prefix + locator, JSON.stringify({ code, provider, expires, verifier }));
    const callback = harness('web', records, tab, () => now);
    await harness('web', records, new Map(), () => now).api.startSocialSignIn('google');
    callback.expectExchange('legacy', start.browser[0], 'alice');
    await callback.api.finishSocialSignIn('legacy');
    assert.equal(await callback.api.getSocialInvite('alice'), invite);
    now += 60000;
    assert.equal(await callback.api.getSocialInvite('alice'), '');
  });
}

test('a second Google start after the first exchange cannot replace the first invite', async () => {
  const records = new Map();
  const first = harness('web', records), second = harness('web', records);
  await first.api.startSocialSignIn('google', invite);
  first.expectExchange('code-a', first.browser[0], 'alice');
  const exchange = first.auth.exchangeCodeForSession.bind(first.auth);
  first.auth.exchangeCodeForSession = async code => {
    const result = await exchange(code);
    await second.api.startSocialSignIn('google', secondInvite);
    return result;
  };
  await first.api.finishSocialSignIn('code-a');
  second.expectExchange('code-b', second.browser[0], 'bob');
  await second.api.finishSocialSignIn('code-b');
  assert.equal(await first.api.getSocialInvite('alice'), invite);
  assert.equal(await second.api.getSocialInvite('bob'), secondInvite);
});

test('a superseded native callback cannot claim or erase the new invite after a cold start', async () => {
  const records = new Map();
  const start = harness('android', records);
  await start.api.startSocialSignIn('google', invite);
  await start.api.startSocialSignIn('google', secondInvite);
  const callback = harness('android', records);
  callback.expectExchange('code-a', start.native[0], 'alice');
  callback.expectExchange('code-b', start.native[1], 'bob');
  await assert.rejects(callback.api.finishSocialSignIn('code-a'), /expired/);
  assert.equal(await callback.api.getSocialInvite('alice'), '');
  await callback.api.finishSocialSignIn('code-b');
  assert.equal(await callback.api.getSocialInvite('bob'), secondInvite);
});

test('social sign-in preserves an unrelated email verifier and prunes abandoned web attempts', async () => {
  const verifierKey = 'sb-fixture-auth-token-code-verifier';
  const abandonedKey = 'clu:oauth-attempt:' + endpoint + ':1000000000000:' + 'x'.repeat(43);
  const records = new Map([[verifierKey, 'prior email flow'], [abandonedKey, 'expired']]);
  const { api } = harness('web', records);
  await api.startSocialSignIn('google', invite);
  assert.ok(!records.has(abandonedKey));
  await api.finishSocialSignIn('code');
  assert.equal(records.get(verifierKey), 'prior email flow');
});

test('an older client can finish sign-in without applying its unbound invite', async () => {
  const records = new Map([['sb-fixture-auth-token-code-verifier', JSON.stringify('legacy')],
    ['clu:oauth-invite:' + endpoint, JSON.stringify({ code: invite, provider: 'google', expires: Date.now() + 60000 })]]);
  const { api, exchanges } = harness('web', records);
  await api.finishSocialSignIn('legacy');
  assert.deepEqual(exchanges, ['legacy']);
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
