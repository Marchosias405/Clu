/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, modules, fetch) {
  const exports = {};
  const source = fs.readFileSync(path.join(__dirname, '../src/lib', file), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  vm.runInNewContext(code, { exports, require: name => modules[name], fetch });
  return exports;
}

const admin = '00000000-0000-4000-8000-000000000001';
const student = '00000000-0000-4000-8000-000000000002';
const file = `${student}/1760000000000-abc.jpg`;
const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
const env = { supabaseUrl: 'https://test.invalid', supabasePublishableKey: 'public' };
const reports = load('safetyReports.ts', { './offers': {}, './supabase': {} });
function setup() {
  const controller = new AbortController();
  const state = {
    requests: [], sessions: [], token: 'initial', controller,
    response: () => new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } }),
  };
  const api = load('adminProfileAvatar.ts', {
    'base64-js': require('base64-js'), './env': { env }, './safetyReports': reports,
    './offers': { assertOfferSession: async user => {
      state.sessions.push(user);
      return { access_token: state.token };
    } },
  }, async (url, options) => {
    state.requests.push({ url, options });
    return state.response();
  });
  state.get = (avatar = file) => api.loadAdminProfileAvatar(admin, student, avatar, controller.signal);
  return state;
}

test('only the authenticated endpoint receives the reviewer credential', async () => {
  const state = setup();
  assert.equal(await state.get(), 'data:image/jpeg;base64,/9j/2Q==');
  assert.deepEqual(state.sessions, [admin, admin]);
  assert.equal(state.requests.length, 1);
  const { url, options } = state.requests[0];
  assert.equal(url, `${env.supabaseUrl}/storage/v1/object/authenticated/avatars/${file}`);
  assert.equal(options.headers.Authorization, 'Bearer initial');
  assert.equal(options.headers.apikey, 'public');
  assert.equal(options.cache, 'no-store');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'error');
  assert.equal(options.signal, state.controller.signal);
});

test('invalid and cross-owner paths never start a request', async () => {
  const state = setup();
  for (const avatar of [null, 'https://test.invalid/photo.jpg', `${admin}/photo.jpg`,
    ...['../photo.jpg', '%2e%2e%2Fphoto.jpg', 'sub/photo.jpg', 'photo.jpg?x', 'photo.jpg#x', 'photo.svg']
      .map(name => `${student}/${name}`)]) {
    assert.equal(await state.get(avatar), null);
  }
  assert.equal(state.requests.length, 0);
});

test('PNG and WebP need matching signatures and file types', async () => {
  const state = setup();
  for (const [ext, bytes] of [
    ['png', Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)],
    ['webp', Uint8Array.of(82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80)],
  ]) {
    state.response = () => new Response(bytes, { headers: { 'Content-Type': `image/${ext}` } });
    assert.ok((await state.get(`${student}/a.${ext}`)).startsWith(`data:image/${ext};base64,`));
    assert.equal(await state.get(), null);
  }
});

test('denials, mismatched types, invalid bytes and excessive sizes fail closed', async () => {
  const state = setup();
  const headers = { 'Content-Type': 'image/jpeg' };
  const oversized = new Uint8Array(5242881);
  oversized.set(jpeg);
  for (const response of [
    new Response(jpeg, { headers, status: 403 }),
    new Response(jpeg, { headers: { 'Content-Type': 'image/png' } }),
    new Response('<svg />', { headers }),
    new Response(jpeg, { headers: { ...headers, 'Content-Length': '5242881' } }),
    new Response(oversized, { headers }),
  ]) {
    state.response = () => response;
    assert.equal(await state.get(), null);
  }
});

test('an aborted request or a replaced session cannot display a late response', async () => {
  for (const cancel of [state => state.controller.abort(), state => { state.token = 'replacement'; }]) {
    const state = setup();
    const response = state.response;
    state.response = () => { cancel(state); return response(); };
    assert.equal(await state.get(), null);
  }
});
