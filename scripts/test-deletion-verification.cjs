/* global __dirname */
// Exercise the installed Supabase PKCE client with synthetic provider results.
// No real accounts, browser, Auth network traffic or deletion calls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createClient } = require('@supabase/supabase-js');
const source = fs.readFileSync(path.resolve(__dirname, '../src/lib/deletionVerification.ts'), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const mfa = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '../src/lib/mfa.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: mfa, Error, require(id) { assert.equal(id, './sessionIdentity'); return {}; } });

const account = { id: 'clu-student', app_metadata: { providers: ['google', 'discord', 'email'] } };
function fixture(platform, scenario = 'success') {
  const now = Date.now();
  const state = { now, wall: now, url: null, request: null, logout: 0, popup: 0 };
  const env = { supabaseUrl: 'https://fixture.invalid', supabasePublishableKey: 'public-test' };
  const window = { opener: {}, location: { origin: 'https://clu.invalid', pathname: '/auth/social-callback' } };
  const modules = {
    './serverClock': {
      serverNow: () => state.now,
      async syncServerClock() {
        await Promise.resolve();
        if (scenario === 'clock-failed') throw new Error('private-clock-error');
        state.now = state.calibratedNow ?? state.now;
      },
    },
    '@/lib/crypto': {}, './env': { env }, './mfa': mfa, 'react-native': { Platform: { OS: platform } },
    '@supabase/supabase-js': {
      createClient(url, key, options) {
        state.options = options.auth;
        const client = createClient(url, key, { ...options, global: {
          fetch: async (address, init) => {
            const endpoint = new URL(address);
            if (endpoint.pathname.endsWith('/logout')) {
              state.logout++;
              state.scope = endpoint.searchParams.get('scope');
              return new Response(null, { status: 204 });
            }
            const user = scenario === 'other' ? { ...account, id: 'different-student' } :
              scenario === 'mfa' ? { ...account, factors: [
                { id:'pending', status:'unverified', factor_type:'totp' },
                { id:'phone', status:'verified', factor_type:'totp' },
                { id:'backup', status:'verified', factor_type:'totp' },
              ] } : account;
            if (endpoint.pathname.endsWith('/user')) {
              state.checked = new Headers(init.headers).get('Authorization');
              return Response.json(user);
            }
            if (endpoint.pathname.endsWith('/factors/backup/challenge')) {
              state.challenged = new Headers(init.headers).get('Authorization');
              return Response.json({ id:'temporary-challenge',type:'totp' });
            }
            if (endpoint.pathname.endsWith('/factors/backup/verify')) {
              state.verified = JSON.parse(init.body);
              if (state.wait) await state.wait;
              if (state.verified.code !== '012345') return Response.json({message:'secret-error'}, { status:400 });
              return Response.json({ user, access_token:'test-elevated', refresh_token:'elevated-refresh',
                token_type:'bearer', expires_in:3600 });
            }
            state.request = { address, body: JSON.parse(init.body) };
            if (scenario === 'failed') return Response.json({message:'secret-provider-error'}, { status: 400 });
            return Response.json({ user, access_token: 'test-access', refresh_token: 'test-refresh',
              token_type: 'bearer', expires_in: 3600 });
          },
        } });
        if (scenario === 'plain') {
          const start = client.auth.signInWithOAuth.bind(client.auth);
          client.auth.signInWithOAuth = async params => {
            const result = await start(params);
            result.data.url = result.data.url.replace('method=s256', 'method=plain');
            return result;
          };
        }
        return client;
      },
    },
    'expo-web-browser': {
      maybeCompleteAuthSession() { state.popup++; },
      async openAuthSessionAsync(url, redirect) {
        state.url = new URL(url);
        state.redirect = redirect;
        if (scenario === 'cancel') return { type: 'cancel' };
        const callback = {
          hostile: 'https://other.invalid/auth/social-callback?code=stale',
          duplicate: redirect + '?code=one&code=two',
          error: redirect + '?error=access_denied&code=fake',
          fragment: redirect + '#access_token=private',
          missing: redirect + '?state=unknown',
        }[scenario] ?? redirect + '?code=synthetic';
        return { type: 'success', url: callback };
      },
    },
  };
  const api = {};
  vm.runInNewContext(code, { exports: api, URL, window, Error, Date: { now: () => state.wall },
    require(name) { assert.ok(name in modules, name); return modules[name]; } });
  return { api, window, state };
}

(async () => {
  for (const platform of ['android', 'web']) {
    for (const provider of ['google', 'discord']) {
      const { api, window, state } = fixture(platform);
      api.completeDeletionPopup();
      window.location.pathname = '/profile';
      api.completeDeletionPopup();
      assert.equal(state.popup, platform === 'web' ? 1 : 0);
      assert.deepEqual([...api.deletionProviders({ user_metadata: { provider } })], []);
      assert.deepEqual([...api.deletionProviders({ identities: [{ provider }] })], [provider]);
      assert.deepEqual([...api.deletionProviders({ app_metadata: { provider } })], [provider]);
      await assert.rejects(api.verifyDeletionProvider({ id:'email-only' }, provider), /linked/);
      // A cold start can provisionally put serverNow an hour ahead or behind.
      state.calibratedNow = state.now + (platform === 'web' ? 1 : -1) * 3_600_000;
      const proof = await api.verifyDeletionProvider(account, provider);
      assert.equal(proof.expiresAt, state.calibratedNow + 300_000);
      assert.equal(state.redirect, platform === 'web' ? 'https://clu.invalid/auth/social-callback' : 'clu://auth/social-callback');
      assert.equal(state.options.persistSession, false);
      assert.equal(state.options.detectSessionInUrl, false);
      assert.equal(state.options.autoRefreshToken, false);
      assert.equal(state.url.searchParams.get('provider'), provider);
      assert.equal(state.url.searchParams.get('code_challenge_method'), 's256');
      assert.ok(state.request.body.code_verifier);
      assert.equal(state.request.body.auth_code, 'synthetic');
      assert.equal(state.request.address, 'https://fixture.invalid/auth/v1/token?grant_type=pkce');
      assert.equal(proof.provider, provider);
      await assert.rejects(proof.takeToken('wrong-student'), /again/);
      state.now += 299_999;
      state.wall += 299_999;
      assert.equal(await proof.takeToken(account.id), 'test-access');
      await assert.rejects(proof.takeToken(account.id), /again/);
      proof.dispose(); proof.dispose();
      await new Promise(setImmediate);
      assert.equal(state.logout, 1);
      assert.equal(state.scope, 'local');
    }
  }
  for (const scenario of ['plain', 'failed', 'cancel', 'other', 'hostile', 'duplicate', 'missing', 'fragment', 'error']) {
    const { api, state } = fixture('android', scenario);
    await assert.rejects(api.verifyDeletionProvider(account, 'discord'),
      scenario === 'other' ? /doesn’t match/ : scenario === 'cancel' ? /cancelled/ : /Couldn’t verify/);
    await new Promise(setImmediate);
    if (scenario === 'other') assert.equal(state.scope, 'local');
    if (scenario !== 'other' && scenario !== 'failed') assert.equal(state.request, null);
    if (scenario === 'plain') assert.equal(state.url, null);
  }
  {
    const { api, state } = fixture('android', 'clock-failed');
    await assert.rejects(api.verifyDeletionProvider(account, 'google'),
      { message: 'Couldn\u2019t verify with Google. Try again on this device.' });
    await new Promise(setImmediate);
    assert.equal(state.logout, 1);
    assert.equal(state.scope, 'local');
  }
  for (const scenario of ['expire', 'sleep', 'dispose']) {
    const { api, state } = fixture('android');
    const proof = await api.verifyDeletionProvider(account, 'google');
    if (scenario === 'expire') state.now += 300_000;
    else if (scenario === 'sleep') state.wall += 300_000;
    else proof.dispose();
    await assert.rejects(proof.takeToken(account.id), /again/);
    assert.equal(state.checked, undefined);
    proof.dispose();
  }
  for (const provider of ['google','discord']) {
    for (const scenario of ['pass','missing','unverified','wrong','expire','sleep','dispose']) {
      const { api, state } = fixture('android', 'mfa');
      const proof = await api.verifyDeletionProvider(account, provider);
      assert.deepEqual(Array.from(proof.factors, factor => factor.id), ['phone','backup']);
      const input = scenario === 'missing' ? undefined : {
        factorId: scenario === 'unverified' ? 'pending' : 'backup',
        code: scenario === 'wrong' ? '000000' : '012345',
      };
      let release;
      if (['expire','sleep','dispose'].includes(scenario)) state.wait = new Promise(resolve => { release = resolve; });
      const result = proof.takeToken(account.id,input);
      if (release) {
        await new Promise(setImmediate);
        assert.ok(state.verified);
        if (scenario === 'dispose') proof.dispose();
        else if (scenario === 'sleep') state.wall += 300_000;
        else state.now += 300_000;
        release();
        await assert.rejects(result,/again/);
      } else if (scenario === 'pass') {
        assert.equal(await result,'test-elevated');
        assert.equal(state.challenged, 'Bearer test-access');
        assert.deepEqual(state.verified, { challenge_id:'temporary-challenge',code:'012345' });
      } else if (scenario === 'wrong') {
        await assert.rejects(result,/verify that code/);
      } else {
        await assert.rejects(result,/authenticator settings changed/);
        assert.equal(state.challenged,undefined);
      }
      assert.equal(state.checked, 'Bearer test-access');
      await assert.rejects(proof.takeToken(account.id,input),/again/);
      proof.dispose();
      await new Promise(setImmediate);
      assert.equal(state.logout,1);assert.equal(state.scope,'local');
    }
  }
  console.log('PASS Google and Discord deletion verification using Supabase PKCE and MFA, cancellation, identity, one-use and expiry checks');
})().catch(error => { console.error(error); process.exitCode = 1; });
