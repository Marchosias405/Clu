/* global __dirname */
// Exercise production runtime selection and the installed SDK without contacting a backend.
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const ts = require(path.join(root, 'node_modules/typescript'));
const sdk = require(path.join(root, 'node_modules/@supabase/supabase-js'));
function load(file, modules, globals = {}) {
  const source = ts.transpileModule(fs.readFileSync(path.join(root, 'src/lib', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, { exports, URL, ...globals, require: name => {
    if (!(name in modules)) throw Error('Unexpected import: ' + name);
    return modules[name];
  } }, { filename: file });
  return exports;
}
const backend = 'https://campusclutch-runtime.invalid';
const key = 'synthetic-publishable-key';
const userId = 'a0000000-0000-4000-8000-000000000001';
const clients = [];
let checks = 0;
async function test(name, run) { await run(); checks++; console.log('PASS ' + name); }

function production(os, storage, createClient, browserWindow, returnModule = false, clockFetch) {
  const modules = {
    '@/lib/crypto': {}, 'react-native-url-polyfill/auto': {},
    '@react-native-async-storage/async-storage': { default: storage, __esModule: true },
    '@supabase/supabase-js': { createClient, processLock: sdk.processLock, navigatorLock: sdk.navigatorLock },
    'react-native': { Platform: { OS: os } },
    '@/lib/env': { env: { supabaseUrl: backend, supabasePublishableKey: key } },
  };
  const globals = browserWindow === undefined ? {} : { window: browserWindow, navigator: { locks: {} } };
  modules['../demo/mode'] = load('../demo/mode.ts', {});
  modules['./credentialMigration'] = load('credentialMigration.ts', {});
  modules['expo-secure-store'] = storage.keychain;
  modules['react-native-quick-crypto'] = { ...crypto, Buffer };
  modules['./credentialStorage'] = load(os === 'web' ? 'credentialStorage.ts' : 'credentialStorage.native.ts', modules, globals);
  modules['./serverClock'] = load('serverClock.ts', {
    './env': modules['@/lib/env'], 'react-native': modules['react-native'], 'base64-js': require('base64-js'),
  }, { ...globals, Date, performance, AbortController, setTimeout, clearTimeout,
    fetch: clockFetch ?? (async () => new Response(null, { headers: { Date: new Date().toUTCString() } })),
  });
  const runtime = load('supabase.ts', modules, globals);
  return returnModule ? runtime : runtime.supabase;
}

function browserStorage() {
  const values = new Map(), operations = [];
  const browserWindow = { localStorage: {
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
    getItem: item => { operations.push(['get', item]); return values.get(item) ?? null; },
    setItem: (item, value) => { operations.push(['set', item]); values.set(item, String(value)); },
    removeItem: item => { operations.push(['remove', item]); values.delete(item); },
  } };
  // Use the same installed web adapter named in the reported stack trace.
  const exports = {};
  const file = path.join(root, 'node_modules/@react-native-async-storage/async-storage/lib/commonjs/AsyncStorage.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { exports, window: browserWindow, require: name => {
    assert.equal(name, 'merge-options'); return require(path.join(root, 'node_modules/merge-options'));
  } }, { filename: file });
  return { storage: exports.default, browserWindow, values, operations };
}

function nativeStorage() {
  const values = new Map(), keys = new Map(), operations = [];
  return { values, operations, storage: {
    getAllKeys: async () => [...values.keys()],
    keychain: { WHEN_UNLOCKED_THIS_DEVICE_ONLY: 3,
      getItemAsync: async k => keys.get(k) ?? null,
      setItemAsync: async (k,v) => { assert.ok(v.length < 100); keys.set(k,v); },
      deleteItemAsync: async k => { keys.delete(k); } },
    getItem: async item => { operations.push(['get', item]); return values.get(item) ?? null; },
    setItem: async (item, value) => { operations.push(['set', item]); values.set(item, value); },
    removeItem: async item => { operations.push(['remove', item]); values.delete(item); },
  } };
}

function fakeSession(epoch = Date.now()) {
  const expiresAt = Math.floor(epoch / 1000) + 3600;
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return {
    access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: userId, exp: expiresAt })}.synthetic-signature`,
    refresh_token: 'synthetic-refresh-token', token_type: 'bearer', expires_in: 3600, expires_at: expiresAt,
    user: { id: userId, aud: 'authenticated', role: 'authenticated', email: 'runtime-test@example.invalid',
      app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
  };
}

function realClient(os, storage, browserWindow, clockFetch) {
  const requests = [];
  const {supabase, reconcileDeletedSession} = production(os, storage, (url, publishableKey, options) => {
    assert.equal(url, backend); assert.equal(publishableKey, key);
    const client = sdk.createClient(url, publishableKey, { ...options, global: {
      fetch: async (input, init) => {
        const requestUrl = String(input);
        requests.push(requestUrl);
        assert.equal(requestUrl, backend + '/auth/v1/token?grant_type=password', 'Unexpected auth network operation');
        assert.equal(init.method, 'POST');
        assert.equal(JSON.parse(init.body).email, 'runtime-test@example.invalid');
        return new Response(JSON.stringify(fakeSession()), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    } });
    clients.push(client);
    return client;
  }, browserWindow, true, clockFetch);
  return { supabase, requests, reconcileDeletedSession };
}

async function session(client) {
  const result = await client.auth.getSession();
  assert.equal(result.error, null);
  return result.data.session;
}

async function syntheticSignIn(client) {
  const result = await client.auth.signInWithPassword({ email: 'runtime-test@example.invalid', password: 'synthetic-test-password' });
  assert.equal(result.error, null);
  assert.equal(result.data.user.id, userId);
}

(async () => {
  await test('web server has no browser storage, persistence or token-refresh timer', () => {
    const storage = {};
    const config = production('web', storage, (_url, _key, options) => options);
    assert.equal(config.auth.storage, undefined);
    assert.equal(config.auth.persistSession, false);
    assert.equal(config.auth.autoRefreshToken, false);
  });

  await test('browser and native use protected persistent storage and refresh while running', () => {
    for (const [os, browserWindow] of [['web', browserStorage().browserWindow], ['android', undefined], ['ios', undefined]]) {
      const storage = {};
      const config = production(os, storage, (_url, _key, options) => options, browserWindow);
      assert.ok(config.auth.storage, os);
      assert.notEqual(config.auth.storage, storage, os);
      assert.equal(config.auth.persistSession, true, os);
      assert.equal(config.auth.autoRefreshToken, true, os);
    }
  });

  await test('all runtimes preserve PKCE and explicit URL handling, and browser tabs coordinate refreshes', () => {
    for (const [os, browserWindow] of [['web', undefined], ['web', browserStorage().browserWindow], ['android', undefined], ['ios', undefined]]) {
      const config = production(os, {}, (_url, _key, options) => options, browserWindow);
      assert.equal(config.auth.flowType, 'pkce');
      assert.equal(config.auth.detectSessionInUrl, false);
      assert.equal(config.auth.lock, browserWindow ? sdk.navigatorLock : sdk.processLock);
    }
  });

  await test('real SDK initialization and initial-session event avoid window-dependent storage on web server', async () => {
    let attemptedStorage = 0;
    const unavailableStorage = {};
    for (const method of ['getItem', 'setItem', 'removeItem']) unavailableStorage[method] = async () => {
      attemptedStorage++; throw new ReferenceError('window is not defined');
    };
    const { supabase, requests } = realClient('web', unavailableStorage);
    let resolveInitial, initialTimeout;
    const initial = new Promise((resolve, reject) => {
      resolveInitial = resolve;
      initialTimeout = setTimeout(() => reject(Error('INITIAL_SESSION was not emitted')), 2000);
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, current) => {
      if (event === 'INITIAL_SESSION') resolveInitial(current);
    });
    try {
      assert.equal(await session(supabase), null);
      assert.equal(await initial, null);
      assert.equal(attemptedStorage, 0);
      assert.equal(requests.length, 0);
    } finally { clearTimeout(initialTimeout); subscription.unsubscribe(); }
  });

  await test('server sessions are in memory and cannot restore a previous client session', async () => {
    const supplied = nativeStorage();
    const first = realClient('web', supplied.storage);
    assert.equal(await session(first.supabase), null);
    await syntheticSignIn(first.supabase);
    assert.equal((await session(first.supabase)).user.id, userId);
    const next = realClient('web', supplied.storage);
    assert.equal(await session(next.supabase), null);
    assert.equal((await session(first.supabase)).user.id, userId);
    assert.equal(supplied.operations.length, 0);
    assert.equal(supplied.values.size, 0);
    assert.equal(first.requests.length, 1);
    assert.equal(next.requests.length, 0);
  });

  await test('Android clock jumps and a skewed cold start preserve the same live login without refresh loops', async () => {
    const native = nativeStorage();
    const first = realClient('android', native.storage);
    await syntheticSignIn(first.supabase);
    const initial = await session(first.supabase);
    const originalNow = Date.now;
    try {
      for (const jump of [2 * 3600, 86400, -86400, 0]) {
        Date.now = () => originalNow() + jump * 1000;
        const current = await session(first.supabase);
        assert.equal(current.access_token, initial.access_token);
        assert.ok(Math.abs(current.expires_at - Date.now() / 1000 - 3600) < 10);
        const reopened = realClient('android', native.storage);
        assert.equal((await session(reopened.supabase)).access_token, initial.access_token);
        assert.equal(reopened.requests.length, 0);
      }
      assert.equal(first.requests.length, 1);
    } finally { Date.now = originalNow; }
  });

  await test('the installed SDK restores encrypted credentials after a cold-start clock failure', async () => {
    const native = nativeStorage();
    const first = realClient('android', native.storage);
    await syntheticSignIn(first.supabase);
    const initial = await session(first.supabase);
    await first.supabase.auth.stopAutoRefresh();
    const persisted = [...native.values];
    for (const fail of [
      () => { throw new Error('Offline'); },
      () => new Response(null),
      () => ({ ok: true, redirected: true, headers: new Headers({ Date: 'Sat, 01 Jan 2000 00:00:00 GMT' }) }),
    ]) {
      const calls = [];
      const reopened = realClient('android', native.storage, undefined, async url => {
        calls.push(url);
        return fail();
      });
      assert.equal((await session(reopened.supabase)).access_token, initial.access_token);
      assert.equal((await session(reopened.supabase)).refresh_token, initial.refresh_token);
      assert.deepEqual(calls, [backend + '/auth/v1/settings']);
      assert.deepEqual(reopened.requests, []);
      assert.deepEqual([...native.values], persisted);
      await reopened.supabase.auth.stopAutoRefresh();
    }
  });

  await test('web clock fallback is anonymous, preserves raw credentials and recalibrates after an outage', async () => {
    const origin = 'https://web.invalid';
    const raw = JSON.stringify(fakeSession());
    const calls = [];
    let tick = 0;
    const clock = load('serverClock.ts', {
      './env': { env: { supabaseUrl: backend, supabasePublishableKey: key } },
      'base64-js': require('base64-js'), 'react-native': { Platform: { OS: 'web' } },
    }, {
      window: { location: { origin } }, performance: { now: () => tick }, AbortController, setTimeout, clearTimeout,
      Date: class extends Date { static now() { return Date.now() + 86400000; } },
      fetch: async (url, options) => {
        calls.push({ url, options });
        if (url === origin + '/?clu-clock=1') throw Error('Web clock down');
        return new Response(null, { headers: tick ? { Date: new Date().toUTCString() } : {} });
      },
    });
    assert.equal(await clock.forAuthScheduler(raw), raw);
    assert.ok(Number.isFinite(clock.serverNow()), 'offline calendars still render');
    assert.equal(await clock.forAuthScheduler(raw), raw);
    assert.equal(calls.length, 2, 'back off instead of blocking each storage read');
    assert.equal(calls[0].url, origin + '/?clu-clock=1');
    assert.deepEqual(Object.keys(calls[0].options.headers), ['Accept']);
    assert.equal(calls[1].url, backend + '/auth/v1/settings');
    assert.deepEqual(Object.keys(calls[1].options.headers), ['apikey']);
    assert.equal(calls[1].options.headers.apikey, key);
    for (const { options } of calls) {
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      assert.equal(options.referrerPolicy, 'no-referrer');
    }
    tick = 31000;
    const restored = JSON.parse(await clock.forAuthScheduler(raw));
    assert.equal(calls.length, 4);
    assert.ok(Math.abs(clock.serverNow() - Date.now()) < 2000);
    assert.ok(Math.abs(restored.expires_at - JSON.parse(raw).expires_at - 86400) < 2);
  });

  await test('web and Android discard stale Date headers after sleep and preserve the offline fallback', async () => {
    const epoch = Date.parse('2026-12-27T01:00:00Z');
    const raw = JSON.stringify(fakeSession(epoch));
    const origin = 'https://web.invalid';
    const webUrl = origin + '/?clu-clock=1', settings = backend + '/auth/v1/settings';
    for (const os of ['web', 'android']) {
      for (const [wallDelay, tickDelay] of [[0, 0], [7200000, 0], [0, 7200000], [7200000, 7200000], [-1000, 0]]) {
        let wall = epoch + 60000, tick = 0;
        const urls = [], samples = [];
        const clock = load('serverClock.ts', {
          './env': { env: { supabaseUrl: backend, supabasePublishableKey: key } },
          'base64-js': require('base64-js'), 'react-native': { Platform: { OS: os } },
        }, {
          window: { location: { origin } }, AbortController, setTimeout, clearTimeout,
          Date: class extends Date { static now() { return wall; } }, performance: { now: () => tick },
          fetch: async url => {
            urls.push(url);
            const header = new Date(wall - 62000).toUTCString();
            wall += wallDelay;
            tick += tickDelay;
            return new Response(null, { headers: { Date: header, Age: '2' } });
          },
        });
        clock.subscribeServerClock(() => samples.push(clock.serverNow()));
        const view = await clock.forAuthScheduler(raw);
        if (wallDelay || tickDelay) {
          assert.deepEqual(samples, [], 'a delayed response must not notify clock listeners');
          assert.equal(view, raw, 'retain the original token expiry offline');
          assert.equal(await clock.forAuthScheduler(raw), raw);
          assert.deepEqual(urls, os === 'web' ? [webUrl, settings] : [settings]);
        } else {
          assert.deepEqual(samples, [epoch]);
          assert.equal(JSON.parse(view).expires_at, JSON.parse(raw).expires_at + 60);
          assert.deepEqual(urls, [os === 'web' ? webUrl : settings]);
        }
      }
    }
  });

  await test('a fresh Auth grant restores authoritative expiry when all Date headers are hidden', async () => {
    const grant = fakeSession();
    const originalNow = Date.now;
    const calls = [];
    try {
      Date.now = () => originalNow() + 86400000;
      const client = production('android', nativeStorage().storage, sdk.createClient, undefined, false, async url => {
        calls.push(url);
        if (url !== backend + '/auth/v1/token?grant_type=password') return new Response(null, { status: 400 });
        return Response.json(grant);
      });
      clients.push(client);
      await syntheticSignIn(client);
      const current = await session(client);
      assert.equal(current.access_token, grant.access_token);
      assert.ok(Math.abs(current.expires_at - Date.now() / 1000 - 3600) < 10);
      assert.deepEqual(calls, [backend + '/auth/v1/token?grant_type=password']);
    } finally { Date.now = originalNow; }
  });

  await test('delayed Auth grants cannot recalibrate the clock or extend an expired session', async () => {
    const epoch = Date.parse('2026-12-27T01:00:00Z');
    const stored = fakeSession(epoch), raw = JSON.stringify(stored);
    const tokenUrl = backend + '/auth/v1/token?grant_type=refresh_token';
    // Sleep may pause the monotonic timer, or a wall-clock change may mask elapsed time.
    for (const [wallDelay, tickDelay] of [[7200000, 7200000], [7200000, 0], [0, 7200000], [-1000, 0]]) {
      let wall = epoch, tick = 0;
      const calls = [];
      const clock = load('serverClock.ts', {
        './env': { env: { supabaseUrl: backend, supabasePublishableKey: key } },
        'base64-js': require('base64-js'), 'react-native': { Platform: { OS: 'android' } },
      }, {
        AbortController, setTimeout, clearTimeout,
        Date: class extends Date { static now() { return wall; } }, performance: { now: () => tick },
        fetch: async url => {
          calls.push(url);
          if (url !== tokenUrl) throw Error('Offline');
          wall += wallDelay;
          tick += tickDelay;
          return Response.json(stored);
        },
      });
      const response = await clock.fetchWithAuthClock(tokenUrl);
      assert.deepEqual(await response.json(), stored);
      assert.equal(await clock.forAuthScheduler(raw), raw, 'use the original expiry when recalibration fails');
      assert.deepEqual(calls, [tokenUrl, backend + '/auth/v1/settings']);
    }
  });

  await test('a failed clock refresh shares a retry delay and keeps elapsed server time', async () => {
    let tick = 0, requests = 0;
    const epoch = Date.parse('2026-12-27T01:00:00Z');
    const clock = load('serverClock.ts', {
      './env': { env: { supabaseUrl: backend, supabasePublishableKey: key } },
      'base64-js': require('base64-js'), 'react-native': { Platform: { OS: 'android' } },
    }, {
      Date: class extends Date { static now() { return epoch + tick; } },
      performance: { now: () => tick }, AbortController, setTimeout, clearTimeout,
      fetch: async () => {
        requests++;
        if (requests === 1 || requests === 3) throw new Error('Offline');
        return new Response(null, { headers: { Date: new Date(epoch + tick).toUTCString() } });
      },
    });
    const samples = [];
    const unsubscribe = clock.subscribeServerClock(() => samples.push(clock.serverNow()));
    await assert.rejects(clock.syncServerClock(), /check server time/);
    await Promise.all([clock.syncServerClock(), clock.syncServerClock()]);
    assert.equal(requests, 2);
    assert.deepEqual(samples, [epoch]);
    tick += 16 * 60_000;
    await clock.syncServerClock();
    tick += 1000;
    await clock.syncServerClock();
    assert.equal(requests, 3);
    assert.equal(clock.serverNow(), epoch + tick);
    assert.deepEqual(samples, [epoch]);
    const laterSamples = [];
    const stopLater = clock.subscribeServerClock(() => laterSamples.push(clock.serverNow()));
    unsubscribe();
    tick += 30_000;
    await clock.syncServerClock();
    assert.equal(requests, 4);
    assert.deepEqual(samples, [epoch]);
    assert.deepEqual(laterSamples, [epoch + tick]);
    stopLater();
  });

  await test('sleep and a failed web clock check expire the scheduler view throughout backoff', async () => {
    const epoch = Date.parse('2026-12-27T01:00:00Z');
    const stored = fakeSession(epoch);
    const raw = JSON.stringify(stored);
    let wall = epoch, tick = 0, reads = 0;
    const clock = load('serverClock.ts', {
      './env': { env: { supabaseUrl: backend, supabasePublishableKey: key } },
      'base64-js': require('base64-js'), 'react-native': { Platform: { OS: 'web' } },
    }, {
      window: { location: { origin: 'https://web.invalid' } }, AbortController, setTimeout, clearTimeout,
      Date: class extends Date { static now() { return wall; } }, performance: { now: () => tick },
      fetch: async () => {
        reads++;
        if (reads === 2 || reads === 3) throw Error('Offline');
        return new Response(null, { headers: { Date: new Date(wall).toUTCString() } });
      },
    });
    await clock.syncServerClock();
    // The monotonic timer paused for two hours. Turning the wall clock back
    // during retry must not revive either the token or the invalid sample.
    for (wall of [epoch + 7200000, epoch - 86400000, epoch]) {
      await assert.rejects(clock.syncServerClock(), /check server time/,
        'a drifted sample cannot establish a deadline after failure or during backoff');
      assert.equal(clock.serverNow(), epoch, 'the existing estimate stays available for display');
      const view = JSON.parse(await clock.forAuthScheduler(raw));
      assert.ok(view.expires_at && view.expires_at * 1000 < wall, 'Auth must refresh on the next read');
      assert.deepEqual({ ...view, expires_at: stored.expires_at }, stored);
      assert.equal(reads, 3);
    }
    tick = 31000;
    wall = epoch + 7200000 + tick;
    const restored = JSON.parse(await clock.forAuthScheduler(raw));
    assert.equal(reads, 4);
    assert.equal(restored.expires_at, stored.expires_at);
  });

  await test('a fresh token repairs a drifted Android clock without repeated SDK refreshes', async () => {
    const originalNow = Date.now;
    const epoch = originalNow();
    const first = fakeSession(epoch), next = fakeSession(epoch + 7200000);
    const calls = [];
    const client = production('android', nativeStorage().storage, sdk.createClient, undefined, false, async url => {
      calls.push(url);
      if (url === backend + '/auth/v1/token?grant_type=password') return Response.json(first);
      if (url === backend + '/auth/v1/token?grant_type=refresh_token') return Response.json(next);
      throw Error('Clock unavailable');
    });
    clients.push(client);
    try {
      await syntheticSignIn(client);
      await client.auth.stopAutoRefresh();
      assert.equal((await session(client)).access_token, first.access_token);
      Date.now = () => originalNow() + 7200000;
      assert.equal((await session(client)).access_token, next.access_token);
      assert.equal((await session(client)).access_token, next.access_token);
      assert.deepEqual(calls, [backend + '/auth/v1/token?grant_type=password',
        backend + '/auth/v1/settings', backend + '/auth/v1/token?grant_type=refresh_token']);
    } finally { Date.now = originalNow; }
  });

  await test('the phone clock cannot postpone a real server expiry', async () => {
    const fixture = fakeSession();
    const claim = Buffer.from(JSON.stringify({ sub: userId, exp: Math.floor(Date.now()/1000)-120 })).toString('base64url');
    fixture.access_token = 'header.' + claim + '.test';
    const raw = JSON.stringify(fixture);
    const module = load('serverClock.ts', {
      './env': { env: { supabaseUrl: backend, supabasePublishableKey: key } },
      'base64-js': require('base64-js'), 'react-native': { Platform: { OS: 'android' } },
    }, { Date: class extends Date { static now() { return Date.now() - 86400000; } },
      performance, AbortController, setTimeout, clearTimeout,
      fetch: async (url, options) => {
        assert.equal(url, backend + '/auth/v1/settings');
        assert.deepEqual(Object.keys(options.headers), ['apikey']);
        return new Response(null, { headers: { Date: new Date().toUTCString() } });
      },
    });
    const projected = JSON.parse(await module.forAuthScheduler(raw));
    assert.ok(projected.expires_at * 1000 < Date.now() - 86400000);
    assert.equal(projected.access_token, fixture.access_token);
    assert.equal(projected.refresh_token, fixture.refresh_token);
  });

  await test('browser removes legacy plaintext credentials before opening protected storage', async () => {
    const browser = browserStorage();
    const item = 'sb-campusclutch-runtime-auth-token';
    for (const suffix of ['', '-user', '-code-verifier']) browser.values.set(item + suffix, 'old credential');
    browser.values.set('sb-other-dev-auth-token', 'old development credential');
    browser.values.set('unrelated', 'retained');
    const config = production('web', browser.storage, (_url, _key, options) => options, browser.browserWindow);
    assert.ok(config.auth.storage);
    assert.deepEqual([...browser.values], [['unrelated','retained']]);
    assert.ok(!browser.operations.some(([operation]) => operation === 'set'));
  });

  await test('browser startup migrates every legacy receipt independently and retries an interrupted write', async () => {
    const { storage, browserWindow, values } = browserStorage();
    const prefix = 'campusclutch:account-deletion:v1:';
    const current = prefix + encodeURIComponent('http://127.0.0.1:54321');
    const previous = prefix + encodeURIComponent('https://past-project.invalid');
    const unrelated = previous + ':display';
    values.set(current, 'pending current receipt');
    values.set(previous, 'pending previous receipt');
    values.set(unrelated, 'keep');
    const protectedValues = new Map();
    let interrupt = true;
    const failed = [];
    const protectedStore = {
      getItem: async name => protectedValues.get(name) ?? null,
      async setItem(name, value) {
        if (interrupt && name === previous) {
          failed.push(name);
          throw Error('Interrupted protected write');
        }
        protectedValues.set(name, value);
      },
      removeItem: async name => { protectedValues.delete(name); },
    };
    const migration = load('credentialMigration.ts', {});
    const web = load('credentialStorage.ts', {
      '@react-native-async-storage/async-storage': { default: storage, __esModule: true },
      './credentialMigration': {
        ...migration,
        migrateCredentials: (_indexedDb, legacy) => migration.migrateCredentials(protectedStore, legacy),
      },
    }, { window: browserWindow });
    async function start() {
      assert.ok(web.sessionStorageForProject());
      await new Promise(setImmediate); // Drain the in-memory stores' queued promises.
    }
    await start();
    assert.deepEqual(failed, [previous]);
    assert.equal(protectedValues.get(current), 'pending current receipt');
    assert.equal(values.has(current), false);
    assert.equal(values.get(previous), 'pending previous receipt');
    interrupt = false;
    values.set(current, 'stale duplicate');
    await start();
    assert.equal(await web.credentialStorage.getItem(current), 'pending current receipt');
    assert.equal(protectedValues.get(previous), 'pending previous receipt');
    assert.deepEqual([...values], [[unrelated, 'keep']]);
    assert.equal(protectedValues.has(unrelated), false);
  });

  await test('a delayed browser receipt migration cannot restore a cleared receipt or overwrite its replacement', async () => {
    const {storage, browserWindow, values} = browserStorage();
    const name = 'campusclutch:account-deletion:v1:' + encodeURIComponent(backend);
    const records = new Map();
    // Each synthetic transaction runs to completion in one turn, including
    // requests added by its read callback. This test exercises the actual
    // migration, encryption and compare-exchange code without a browser.
    const indexedDB = {open() {
      const open = {result: {close() {}, transaction() {
        let read;
        const store = {
          get(key) { read = {result: records.get(key)}; return read; },
          put(value, key) { records.set(key, value); return {result: key}; },
          delete(key) { records.delete(key); return {}; },
        };
        const tx = {objectStore: () => store};
        queueMicrotask(() => { read?.onsuccess?.(); tx.oncomplete(); });
        return tx;
      }}};
      queueMicrotask(() => open.onsuccess());
      return open;
    }};
    let delayed, resume;
    const waiting = () => new Promise(resolve => { delayed = resolve; });
    const cryptoForSlowTab = {
      getRandomValues: bytes => crypto.webcrypto.getRandomValues(bytes),
      subtle: { async generateKey(...args) {
        if (delayed) {
          const notify = delayed; delayed = undefined;
          await new Promise(resolve => { resume = resolve; notify(); });
        }
        return crypto.webcrypto.subtle.generateKey(...args);
      },
      encrypt: (...args) => crypto.webcrypto.subtle.encrypt(...args),
      decrypt: (...args) => crypto.webcrypto.subtle.decrypt(...args) },
    };
    function tab(webCrypto) {
      return load('credentialStorage.ts', {
        '@react-native-async-storage/async-storage': {default: storage, __esModule: true},
        './credentialMigration': load('credentialMigration.ts', {}),
      }, {window: browserWindow, indexedDB, crypto: webCrypto, TextEncoder, TextDecoder}).credentialStorage;
    }
    const slow = tab(cryptoForSlowTab), active = tab(crypto.webcrypto);
    for (const next of [null, 'replacement receipt']) {
      values.set(name, 'legacy receipt');
      const started = waiting();
      const lateRead = slow.getItem(name);
      await started;
      assert.equal(await active.compareExchange(name, 'legacy receipt', next), true);
      resume();
      assert.equal(await lateRead, next);
      assert.equal(await active.getItem(name), next);
    }
    await active.removeItem(name);
    values.set(name, 'legacy receipt');
    const started = waiting();
    const lateRead = slow.getItem(name);
    await started;
    values.set(name, 'new legacy receipt');
    resume();
    assert.equal(await lateRead, null);
    assert.equal(values.get(name), 'new legacy receipt');
    assert.equal(await active.getItem(name), 'new legacy receipt');
  });

  await test('native restores signed-in sessions across launches with only ciphertext in AsyncStorage', async () => {
    const native = nativeStorage();
    const first = realClient('android', native.storage);
    assert.equal(await session(first.supabase), null);
    await syntheticSignIn(first.supabase);
    const next = realClient('android', native.storage);
    assert.equal((await session(next.supabase)).user.id, userId);
    assert.ok(native.operations.some(([operation]) => operation === 'set'));
    assert.ok(native.operations.some(([operation]) => operation === 'get'));
    assert.equal(first.requests.length, 1);
    assert.equal(next.requests.length, 0);
    assert.ok(!JSON.stringify([...native.values.values()]).includes('synthetic-refresh-token'));
    assert.ok(!native.values.has('sb-campusclutch-runtime-auth-token'));
  });

  await test('native migrates active session and PKCE companion, handles large data, and serializes sign-out', async () => {
    const native = nativeStorage();
    const item = 'sb-campusclutch-runtime-auth-token';
    const old = fakeSession();
    old.user.user_metadata = { description: 'long profile '.repeat(1100) };
    native.values.set(item, JSON.stringify(old)); native.values.set(item + '-code-verifier','private verifier');
    native.values.set('sb-other-dev-auth-token', JSON.stringify(old));
    native.values.set('unrelated', 'keep');
    const client = realClient('android', native.storage);
    assert.equal((await session(client.supabase)).user.id, userId);
    assert.ok(!native.values.has(item));
    assert.ok(!native.values.has(item + '-code-verifier'));
    assert.ok(!native.values.has('sb-other-dev-auth-token'));
    assert.equal(native.values.get('unrelated'),'keep');
    assert.ok([...native.values.values()].every(v => !v.includes('long profile') && !v.includes('private verifier')));
    const adapter = production('android', native.storage, (_u, _k, options) => options).auth.storage;
    const read = adapter.getItem(item);
    const signout = adapter.removeItem(item);
    assert.equal(JSON.parse(await read).user.id, userId);
    await signout;
    assert.equal(await adapter.getItem(item), null);
  });

  await test('failed protected write preserves legacy data for retry and never falls back to a plaintext write', async () => {
    const native = nativeStorage();
    native.values.set('receipt','pending-deletion');
    const write = native.storage.keychain.setItemAsync;
    native.storage.keychain.setItemAsync = async () => { throw Error('Keystore locked'); };
    const adapter = production('android', native.storage, (_u, _k, options) => options).auth.storage;
    await assert.rejects(adapter.getItem('receipt'), /Keystore locked/);
    assert.equal(native.values.get('receipt'), 'pending-deletion');
    await assert.rejects(adapter.setItem('new','secret'), /Keystore locked/);
    assert.equal(native.values.has('new'), false);
    native.storage.keychain.setItemAsync = write;
    assert.equal(await adapter.getItem('receipt'),'pending-deletion');
    assert.ok(!native.values.has('receipt'));
    const sealed = 'campusclutch:sealed:v1:receipt';
    const bytes = Buffer.from(native.values.get(sealed), 'base64'); bytes[28] ^= 1;
    native.values.set(sealed,bytes.toString('base64'));
    await assert.rejects(adapter.getItem('receipt'));
  });
  await test('completed deletion retires the matching unexpired session and preserves a replacement login', async () => {
    const {supabase, requests, reconcileDeletedSession} = realClient('android', nativeStorage().storage);
    await syntheticSignIn(supabase);
    assert.ok((await session(supabase)).expires_at > Date.now() / 1000);
    await reconcileDeletedSession('previous-account');
    assert.equal((await session(supabase)).user.id, userId);
    await reconcileDeletedSession(userId);
    assert.equal(await session(supabase), null);
    assert.equal(requests.length, 1, 'Completion is local after server deletion');
  });
  console.log(`Supabase runtime regressions: ${checks} passed.`);
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await Promise.all(clients.map(client => client.auth.stopAutoRefresh()));
});
