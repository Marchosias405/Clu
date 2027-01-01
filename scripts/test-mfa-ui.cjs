/* global __dirname */
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const jsx = (type, props, key) => ({ type, props, key });
const loginId = crypto.randomUUID();
const bearer = sequence => 'header.' + Buffer.from(JSON.stringify({
  sub: 'student', session_id: loginId, sequence,
})).toString('base64url') + '.signature';

// Give each keyed component its own hook state. When the gate blocks, the
// settings screen must actually unmount, including its input and reveal state.
function fixture(verified = false, platform = 'android') {
  let instances = new Map(), current, index, effects, nodes, text;
  const react = {
    createContext(value) {
      const ctx = { value };
      ctx.Provider = props => { ctx.value = props.value; return props.children; };
      return ctx;
    },
    useContext: ctx => ctx.value,
    useId: () => 'fixture-id',
    useMemo: fn => fn(),
    useRef(value) { return current[index++] ??= { current: value }; },
    useState(initial) {
      const slot = current[index++] ??= { value: initial };
      return [slot.value, update => { slot.value = typeof update === 'function' ? update(slot.value) : update; }];
    },
    useEffect(fn, deps) {
      const slot = current[index++] ??= {};
      if (!slot.deps || deps.some((v, i) => v !== slot.deps[i])) {
        effects.push(() => { slot.cleanup?.(); slot.deps = deps; slot.cleanup = fn(); });
      }
    },
  };
  const user = { id: 'student' };
  const factor = { id: 'one', factor_type: 'totp', status: verified ? 'verified' : 'unverified' };
  const state = {
    user, session: { user, access_token: bearer(1) }, draftSessionId: loginId,
    qr: 'data:image/svg+xml;utf-8,<svg><title>Clu · fixture</title></svg>',
    factors: verified ? [factor] : [], enrollments: 0, removals: 0, refreshes: 0, recovery: [],
  };
  const auth = {
    getSession: async () => ({ data: { session: state.session } }),
    getUser: async () => {
      if (state.offline) throw new Error('unreachable');
      return { data: { user: { ...user, factors: state.factors } } };
    },
    refreshSession: async () => {
      state.refreshes++;
      state.offline = state.loseConnection;
      return { error: new Error('refresh failed'), data: { session: null } };
    },
    mfa: {
      async getAuthenticatorAssuranceLevel() {
        if (state.failCheck) throw new Error('unreachable');
        const level = verified ? 'aal2' : 'aal1';
        return { data: { currentLevel: level, nextLevel: level } };
      },
      async enroll(options) {
        state.issuer = options.issuer;
        state.enrollments++;
        if (state.enrollError) return { data: null, error: state.enrollError };
        const next = { ...factor, id: verified ? 'backup' : factor.id, status: 'unverified', friendly_name: options.issuer };
        state.factors = [...state.factors.filter(f => f.id !== next.id), next];
        return { data: { id: next.id, totp: { secret: 'fixture-key', qr_code: state.qr } } };
      },
      challengeAndVerify: async () => ({ data: { access_token: 'verified', user } }),
      async unenroll({ factorId }) {
        state.removals++;
        state.factors = state.factors.filter(item => item.id !== factorId);
        return { data: { id: factorId } };
      },
    },
  };
  const listeners = new Set();
  state.appState = status => {
    mocks['react-native'].AppState.currentState = status;
    for (const listener of [...listeners]) listener(status);
  };
  const mocks = {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { KeyboardAvoidingView: 'Keyboard', Platform: { OS: platform }, TextInput: 'Code', Text: 'Text', View: 'View', ScrollView: 'Scroll',
      AppState: { currentState: 'active', addEventListener(event, listener) {
        assert.equal(event, 'change');
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      } } },
    'expo-image': { Image: 'Image' }, 'base64-js': require('base64-js'),
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    '@expo/vector-icons': { Ionicons: 'Icon' },
    ModerationShell: { ModerationButton: 'Button', ModerationFrame: 'Frame', moderationStyles: {} },
    LoadingState: { LoadingState: 'Loading' },
    AuthContext: { useAuth: () => state }, supabase: { supabase: { auth,
      rpc: name => name === 'my_sfu_recovery_remaining' ? {
        setHeader: async (key, bearer) => ({
          data: key === 'Authorization' && bearer === 'Bearer sfu' ? await state.remaining : 0,
        }),
      } : Promise.resolve({ data: true }),
      functions: { invoke: async (name, options) => {
        assert.equal(name, 'mfa-recovery');
        assert.equal(options.headers.Authorization, 'Bearer ' + state.session.access_token);
        if (state.stall === options.body.action) {
          state.signal = options.signal;
          if (state.partialBody) {
            // Headers arrived, but the transport ignores abort mid-JSON.
            const stream = new ReadableStream({ start(controller) {
              controller.enqueue(new TextEncoder().encode('{"status":'));
              state.finishBody = () => controller.close();
            } });
            return new Response(stream).json();
          }
          return new Promise(() => {});
        }
        if (options.body.action === 'backup-status') {
          assert.deepEqual(Object.keys(options.body), ['action']);
          return state.backupStatus ?? { data: { status: 'empty', revision: 'none' } };
        }
        state.recovery.push(JSON.parse(JSON.stringify(options.body)));
        state.onRequest?.();
        if (state.response instanceof Error) throw state.response;
        return state.response ?? { data: { status: 'sent' } };
      } },
    } },
  };
  function load(fileName) {
    const source = fs.readFileSync(path.resolve(__dirname, '../src', fileName), 'utf8');
    const output = ts.transpileModule(source, { fileName, compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
    } });
    const exports = {};
    vm.runInNewContext(output.outputText, { exports, crypto, Error, TextEncoder, AbortController, performance,
      setTimeout(fn, delay) {
        if (delay === 1200) return fn();
        if (delay === 15000) { state.deadline = fn; return fn; }
        state.expire = fn;
      },
      clearTimeout(timer) { if (timer === state.deadline) state.deadline = null; },
      require: id => mocks[id] ?? mocks[path.basename(id)] });
    return exports;
  }
  mocks.sessionIdentity = load('lib/sessionIdentity.ts');
  mocks.mfa = load('lib/mfa.ts');
  mocks.AuthenticatorCode = load('components/AuthenticatorCode.tsx');
  mocks.MfaRecovery = load('components/MfaRecovery.tsx');
  mocks.BackupEmail = load('components/BackupEmail.tsx');
  mocks.MfaGate = load('components/MfaGate.tsx');
  const Security = load('app/profile/security.tsx').default;

  function render() {
    const next = new Map();
    nodes = []; effects = []; text = [];
    function visit(node, parent) {
      if (Array.isArray(node)) return node.forEach(child => visit(child, parent));
      if (typeof node === 'string') return text.push(node);
      if (!node || typeof node !== 'object') return;
      const { type, props, key } = node;
      if (typeof type === 'function') {
        const name = parent + '/' + type.name + ':' + (key ?? '');
        current = instances.get(name) ?? []; index = 0;
        next.set(name, current);
        return visit(type(props), name);
      }
      nodes.push(node);
      visit(props.children, parent);
    }
    visit(jsx(mocks.MfaGate.default, { children: jsx(Security, {}) }), '');
    for (const [name, slots] of instances) if (!next.has(name)) slots.forEach(slot => slot.cleanup?.());
    instances = next;
    effects.forEach(run => run());
  }
  async function settle() {
    for (let i = 0; i < 5; i++) { render(); await new Promise(setImmediate); }
  }
  const find = (type, title) => nodes.find(n => n.type === type &&
    (!title || n.props.title === title || n.props.accessibilityLabel === title || n.props.children === title))?.props;
  async function press(title) {
    const button = find('Button', title);
    assert.ok(button && !button.disabled, title);
    button.onPress();
    await settle();
  }
  return {
    state, auth, settle, press, find,
    shows: value => text.includes(value),
    contains: fragment => text.some(value => value.includes(fragment)),
  };
}

function loginFixture(platform) {
  const screen = fixture(true, platform);
  const { auth, state } = screen;
  state.factors[0].friendly_name = 'Clu-ab12cd34';
  const attempts = [], checks = [];
  let confirm;
  const assurance = new Promise(resolve => { confirm = resolve; });
  auth.mfa.getAuthenticatorAssuranceLevel = async token => {
    checks.push(token);
    if (token === 'verified') return assurance;
    return { data: { currentLevel: 'aal1', nextLevel: 'aal2' } };
  };
  auth.mfa.challengeAndVerify = async ({ factorId, code }) => {
    attempts.push([factorId, code]);
    if (state.verifyError) return { data: null, error: state.verifyError };
    // AuthContext receives the rotated token before the SDK call resolves.
    state.session = { ...state.session, access_token: 'verified' };
    return { data: state.session, error: null };
  };
  return { ...screen, attempts, checks, confirm };
}

test('resuming during a recovery check rejects a stale grant and checks again', async () => {
  for (const platform of ['android', 'web']) {
    const { state, settle, checks, find, shows } = loginFixture(platform);
    state.session = { ...state.session, access_token: 'sfu' };
    let finishOld, finishNew;
    state.remaining = new Promise(resolve => { finishOld = resolve; });
    await settle();
    assert.ok(!find('Frame'));
    state.appState('background');
    state.remaining = new Promise(resolve => { finishNew = resolve; });
    state.appState('active');
    // A suspended request can finish before React has run effect cleanup.
    finishOld(7200);
    await new Promise(setImmediate);
    await settle();
    assert.deepEqual(checks, ['sfu', 'sfu']);
    assert.ok(!find('Frame') && !shows('Temporary email sign-in'));
    finishNew(0);
    await settle();
    assert.ok(find('Code', 'Authenticator code') && !find('Frame'));

    // Switching to an authenticator app must not erase an ordinary challenge.
    find('Code', 'Authenticator code').onChangeText('123');
    state.appState('background');
    state.appState('active');
    await settle();
    assert.equal(find('Code', 'Authenticator code').value, '123');
    assert.equal(checks.length, 2);
  }
});

test('a background recovery reply cannot unlock a suspended session', async () => {
  const { state, settle, find, shows } = loginFixture();
  state.session = { ...state.session, access_token: 'sfu' };
  let finish;
  state.remaining = new Promise(resolve => { finish = resolve; });
  await settle();
  state.appState('background');
  finish(600);
  await settle();
  assert.ok(!find('Frame'));
  state.remaining = 300;
  state.appState('active');
  await settle();
  assert.ok(shows('Temporary email sign-in'));
  state.remaining = 0;
  state.appState('background');
  state.appState('active');
  await settle();
  assert.ok(!find('Frame') && find('Code', 'Authenticator code'));
});

test('SFU recovery needs a refreshed, server-approved session and relocks on expiry', async () => {
  const { auth, state, settle, press, find, shows, contains, confirm } = loginFixture();
  state.remaining = 28795;
  auth.refreshSession = async () => {
    state.session = { ...state.session, access_token: 'sfu' };
    return { data: { session: state.session } };
  };
  await settle();
  await press('Use my backup email');
  assert.equal(find('Button', 'Send sign-in code').disabled, true);
  find('Code', 'Backup email').onChangeText(' Test@SFU.ca ');
  await settle();
  await press('Send sign-in code');
  assert.deepEqual(state.recovery, [{ action: 'send-backup-email', email: 'test@sfu.ca' }]);
  assert.ok(contains('If this address matches'));
  assert.ok(!find('Frame'));
  find('Code', 'Backup email code').onChangeText('0123-abcd 4567');
  await settle();
  state.response = { error: { context: { status: 400 } } };
  await press('Verify code and sign in');
  assert.ok(contains('may have expired') && !find('Frame'));
  assert.equal(find('Code', 'Backup email code').value, '');
  find('Code', 'Backup email code').onChangeText('0123-abcd 4567');
  await settle();
  state.response = { data: { status: 'granted' } };
  await press('Verify code and sign in');
  assert.deepEqual(state.recovery[2], { action: 'verify-backup-email', email: 'test@sfu.ca', code: '0123ABCD4567' });
  assert.ok(shows('Temporary email sign-in'));
  assert.ok(contains('backup email code'));
  assert.ok(!find('Button', 'Remove authenticator'));
  assert.ok(!find('Button', 'Add backup email'));
  state.remaining = 0;
  state.expire();
  await settle();
  assert.ok(!find('Frame') && find('Button', 'Use my backup email'));
  find('Code').onChangeText('012345');
  await settle();
  await press('Verify and sign in');
  assert.ok(!find('Frame') && !find('Button', 'Remove authenticator'));
  confirm({ data: { currentLevel: 'aal2', nextLevel: 'aal2' } });
  await settle();
  assert.ok(find('Frame') && shows('Two-step verification is on'));
  assert.ok(find('Button', 'Remove authenticator') && !shows('Temporary email sign-in'));
  assert.equal(state.enrollments + state.removals, 0);
});

test('backup email validation announces guidance and clears the web error association', async () => {
  const guidance = 'Enter a valid email address.';
  for (const platform of ['web', 'android']) {
    const { settle, press, find } = loginFixture(platform);
    await settle();
    await press('Use my backup email');
    const field = () => find('Code', 'Backup email');
    const checkClear = () => {
      assert.equal(field()['aria-invalid'], undefined);
      assert.equal(field()['aria-describedby'], undefined);
      assert.equal(find('Text', guidance), undefined);
    };
    checkClear();
    for (const corrected of ['student@sfu.ca', 'student+tag@example.org', '']) {
      field().onChangeText('student..tag@sfu.ca');
      await settle();
      const hint = find('Text', guidance);
      assert.equal(hint.accessibilityLiveRegion, 'polite');
      if (platform === 'web') {
        assert.equal(field()['aria-invalid'], true);
        assert.ok(hint.id);
        assert.equal(field()['aria-describedby'], hint.id);
      }
      field().onChangeText(corrected);
      await settle();
      checkClear();
    }
  }
});

test('switching methods clears codes and never routes backup sign-in requests to the primary mailbox', async () => {
  const { state, settle, press, find, contains } = loginFixture();
  state.user.email = 'test@example.test';
  await settle();
  find('Code', 'Authenticator code').onChangeText('123456');
  await settle();
  await press('Use my backup email');
  assert.equal(state.recovery.length, 0);
  assert.ok(!find('Code', 'Authenticator code') && !find('Button', 'Email a recovery code'));
  const email = find('Code', 'Backup email');
  email.onChangeText('test@example.test');
  await settle();
  find('Code', 'Backup email').onSubmitEditing();
  assert.equal(state.recovery.length, 0);
  email.onChangeText('student@sfu.ca');
  await settle();
  const send = find('Button', 'Send sign-in code');
  send.onPress(); send.onPress();
  await settle();
  assert.deepEqual(state.recovery, [{ action: 'send-backup-email', email: 'student@sfu.ca' }]);
  const code = find('Code', 'Backup email code');
  assert.equal(code.autoComplete, 'one-time-code');
  code.onChangeText('ABCDE');
  await settle();
  find('Code', 'Backup email code').onSubmitEditing();
  assert.equal(state.recovery.length, 1);
  find('Code', 'Backup email').onChangeText('different@sfu.ca');
  await settle();
  assert.ok(!find('Code', 'Backup email code') && !contains('ABCDE'));
  await press('Other recovery options');
  assert.ok(find('Button', 'Get help from support') && !find('Code', 'Backup email'));
  await press('Back to sign-in');
  assert.equal(find('Code', 'Authenticator code').value, '');
  await press('Use my backup email');
  assert.equal(find('Code', 'Backup email').value, '');
  assert.ok(!find('Frame'));
});

test('a sign-in that already uses SFU mail offers separate recovery help', async () => {
  for (const address of ['student@SFU.CA', 'student@mail.sfu.ca']) {
    const { state, settle, press, find } = loginFixture();
    state.user.email = address;
    await settle();
    assert.ok(find('Code', 'Authenticator code'));
    await press('Use my backup email');
    find('Code', 'Backup email').onChangeText('alias@sfu.ca');
    await settle();
    assert.equal(find('Button', 'Send sign-in code').disabled, true);
    find('Code', 'Backup email').onChangeText('student@other.test');
    await settle();
    assert.equal(find('Button', 'Send sign-in code').disabled, false);
    await press('Other recovery options');
    assert.ok(find('Button', 'Get help from support'));
    assert.equal(state.recovery.length, 0);
  }
});

test('stalled headers and bodies release every backup action and reconcile uncertain changes', async () => {
  for (const partialBody of [false, true]) {
    async function expire(screen) {
      const { state, settle } = screen;
      assert.equal(state.signal.aborted, false);
      state.stall = null;
      state.deadline();
      await settle();
      assert.equal(state.signal.aborted, true);
      assert.equal(state.deadline, null);
      state.finishBody?.();
      await settle();
    }
    for (const setup of [true, false]) {
      const screen = setup ? fixture(true) : loginFixture();
      const { auth, state, settle, press, find, contains, shows } = screen;
      state.partialBody = partialBody;
      await settle();
      await press(setup ? 'Add backup email' : 'Use my backup email');
      find('Code', 'Backup email').onChangeText('backup@example.org');
      await settle();
      state.stall = setup ? 'send-backup-setup' : 'send-backup-email';
      await press(setup ? 'Send verification code' : 'Send sign-in code');
      const back = setup ? 'Cancel' : 'Back to sign-in';
      assert.ok(find('Button', back).disabled);
      await expire(screen);
      assert.ok(!find('Button', back).disabled && contains('couldn’t confirm delivery'));
      find('Code', 'Backup email code').onChangeText('abcd-ef01 2345');
      await settle();
      state.stall = setup ? 'verify-backup-setup' : 'verify-backup-email';
      state.backupStatus = { data: { status: 'configured', revision } };
      state.remaining = 27000;
      auth.refreshSession = async () => {
        state.session = { ...state.session, access_token: 'sfu' };
        return auth.getSession();
      };
      await press(setup ? 'Verify backup email' : 'Verify code and sign in');
      await expire(screen);
      assert.ok(setup ? find('Button', 'Change backup email') : shows('Temporary email sign-in'));
      assert.equal(state.recovery.length, 0, 'No extra send or verify call');
    }

    const screen = fixture(true);
    const { state, settle, press, find } = screen;
    state.partialBody = partialBody;
    state.stall = 'backup-status';
    await settle();
    await expire(screen);
    state.backupStatus = { data: { status: 'configured', revision } };
    await press('Check backup email again');
    await press('Remove backup email');
    state.stall = 'remove-backup-email';
    await press('Confirm email removal');
    await expire(screen);
    assert.ok(!find('Button', 'Confirm email removal'));
    state.backupStatus = { data: { status: 'empty', revision: 'none' } };
    await press('Check backup email again');
    assert.ok(find('Button', 'Add backup email'));
  }
});

test('a lost initial send across token refresh lets a delivered code work without a resend in setup and sign-in', async () => {
  for (const setup of [true, false]) {
    const { state, auth, press, settle, find, contains, shows } = setup ? fixture(true) : loginFixture();
    const email = 'backup@example.org';
    const send = setup ? 'Send verification code' : 'Send sign-in code';
    const verify = setup ? 'Verify backup email' : 'Verify code and sign in';
    await settle();
    await press(setup ? 'Add backup email' : 'Use my backup email');
    find('Code', 'Backup email').onChangeText(email);
    await settle();
    state.response = { error: { context: { status: 429 } } };
    await press(send);
    assert.ok(contains('Too many requests') && !find('Code', 'Backup email code'));
    state.response = setup ? new Error('private-diagnostics') : { error: { context: { status: 503 } } };
    state.onRequest = () => { state.session = { ...state.session, access_token: bearer(2) }; };
    await press(send);
    state.onRequest = null;
    assert.ok(contains('couldn’t confirm delivery') && !contains('private-diagnostics'));
    assert.ok(find('Button', verify).disabled && find('Button', 'Resend code'));
    assert.equal(find('Code', 'Backup email code').value, '');
    find('Code', 'Backup email code').onChangeText('abcd-ef01 2345');
    await settle();
    if (setup) {
      state.response = { data: { status: 'configured' } };
      state.backupStatus = { data: { status: 'configured', revision } };
    } else {
      state.response = { data: { status: 'granted' } };
      state.remaining = 28000;
      auth.refreshSession = async () => {
        state.session = { ...state.session, access_token: 'sfu' };
        return auth.getSession();
      };
    }
    await press(verify);
    assert.equal(state.recovery.length, 3);
    assert.deepEqual(state.recovery[2], { action: setup ? 'verify-backup-setup' : 'verify-backup-email', email, code: 'ABCDEF012345' });
    assert.ok(setup ? find('Button', 'Change backup email') : shows('Temporary email sign-in'));
  }
});

test('after failed refresh, retry sign-in only refreshes and never sends or submits a second code', async () => {
  const { auth, state, settle, press, find, shows } = loginFixture();
  await settle();
  await press('Use my backup email');
  find('Code', 'Backup email').onChangeText('backup@example.org');
  await settle();
  await press('Send sign-in code');
  find('Code', 'Backup email code').onChangeText('ABCDEF012345');
  await settle();
  state.response = { data: { status: 'granted' } };
  await press('Verify code and sign in');
  for (let attempt = 1; attempt <= 2; attempt++) {
    assert.equal(state.refreshes, attempt);
    assert.ok(!find('Frame') && !find('Code'));
    for (const title of ['Verify code and sign in', 'Send sign-in code', 'Resend code']) {
      assert.ok(!find('Button', title));
    }
    if (attempt === 1) await press('Retry sign-in');
  }
  state.remaining = 28795;
  auth.refreshSession = async () => {
    state.refreshes++;
    state.session = { ...state.session, access_token: 'sfu' };
    return auth.getSession();
  };
  const retry = find('Button', 'Retry sign-in');
  retry.onPress(); retry.onPress();
  await settle();
  assert.equal(state.refreshes, 3);
  assert.deepEqual(state.recovery.map(req => req.action), ['send-backup-email', 'verify-backup-email']);
  assert.ok(shows('Temporary email sign-in') && !find('Button', 'Remove authenticator'));
});

test('a lost sign-in response never opens Clu or claims success without a current server grant', async () => {
  for (const remaining of [0, 28795]) {
    const { auth, state, settle, press, find, shows, contains } = loginFixture();
    state.remaining = remaining;
    auth.refreshSession = async () => {
      state.refreshes++;
      state.session = { ...state.session, access_token: 'sfu' };
      return { data: { session: state.session } };
    };
    await settle();
    await press('Use my backup email');
    find('Code', 'Backup email').onChangeText('different@example.org');
    await settle();
    await press('Send sign-in code');
    find('Code', 'Backup email code').onChangeText('ABCDEF012345');
    await settle();
    state.response = new Error('private-diagnostics');
    await press('Verify code and sign in');
    assert.equal(state.refreshes, 1);
    assert.equal(state.recovery.length, 2);
    assert.ok(!contains('Code accepted') && !contains('private-diagnostics'));
    if (remaining) {
      assert.ok(shows('Temporary email sign-in') && !find('Code'));
      assert.ok(!find('Button', 'Remove authenticator'));
    } else {
      assert.ok(!find('Frame') && contains('Couldn’t confirm this sign-in'));
      assert.equal(find('Code', 'Backup email code').value, '');
    }
  }
});

test('accepted code alone never unlocks Clu without a server-confirmed grant', async () => {
  const { auth, state, settle, press, find } = loginFixture();
  state.remaining = 0;
  auth.refreshSession = async () => {
    state.session = { ...state.session, access_token: 'sfu' };
    return { data: { session: state.session } };
  };
  await settle();
  await press('Use my backup email');
  find('Code', 'Backup email').onChangeText('different@example.org');
  await settle();
  find('Code', 'Backup email').onSubmitEditing();
  await settle();
  find('Code', 'Backup email code').onChangeText('ABCDEF012345');
  await settle();
  state.response = { data: { status: 'granted' } };
  find('Code', 'Backup email code').onSubmitEditing();
  await settle();
  assert.ok(!find('Frame') && !find('Code'));
  state.remaining = 28794;
  await press('Check sign-in again');
  assert.ok(find('Frame'));
  assert.equal(state.recovery.length, 2);
});

test('legacy entries show a masked login hint without suggesting a server-only label', async () => {
  const { state, settle, find, shows, contains } = loginFixture();
  state.factors[0].friendly_name = 'Clu ab12cd34';
  state.user.email = 'student12@example.test';
  await settle();
  assert.ok(shows('s•••12@example.test') && contains('sign-in email'));
  assert.ok(!contains('ab12cd34') && !contains('student12') && !find('Frame'));
  state.user.email = 'a@example.test';
  await settle();
  assert.ok(!contains('a@example.test') && !contains('12@example.test'));
});

test('login identifies one authenticator, clears a rejected code and waits for fresh assurance on retry', async () => {
  const { state, settle, press, find, shows, contains, attempts, checks, confirm } = loginFixture();
  await settle();
  assert.ok(shows('Clu-ab12cd34'));
  assert.ok(!find('Frame'));
  state.verifyError = { code: 'mfa_verification_failed', status: 422, message: 'private-diagnostics' };
  find('Code').onChangeText('012 345');
  await settle();
  assert.equal(find('Code').value, '012345');
  await press('Verify and sign in');
  assert.deepEqual(attempts, [['one', '012345']]);
  assert.ok(contains('automatic date and time'));
  assert.ok(!contains('private-diagnostics') && !contains('012345') && !find('Frame'));
  assert.equal(find('Code').value, '');
  assert.ok(find('Button', 'Verify and sign in').disabled);

  state.verifyError = null;
  find('Code').onChangeText('098 765');
  await settle();
  await press('Verify and sign in');
  assert.deepEqual(attempts, [['one', '012345'], ['one', '098765']]);
  assert.deepEqual(checks, [bearer(1), 'verified']);
  assert.ok(!find('Frame') && !contains('automatic date and time'));
  confirm({ data: { currentLevel: 'aal2', nextLevel: 'aal2' } });
  await settle();
  assert.ok(find('Frame') && shows('Two-step verification is on') && !find('Code'));
});

test('email recovery on a locked device never signs in, enrolls, or sends the user ID or email', async () => {
  const { state, settle, press, find, shows, contains, attempts } = loginFixture();
  await settle();
  await press('Other recovery options');
  assert.equal(state.recovery.length, 0);
  assert.ok(!find('Code') && !find('Frame'));
  state.response = { error: { context: { status: 429 }, message: 'private-diagnostics' } };
  await press('Email a recovery code');
  assert.ok(contains('Too many requests') && !contains('private-diagnostics'));
  state.response = null;
  const send = find('Button', 'Email a recovery code');
  send.onPress(); send.onPress();
  await settle();
  assert.deepEqual(state.recovery, [{ action: 'send' }, { action: 'send' }]);
  assert.ok(contains('Email sent') && !find('Frame'));
  await press('Get help from support');
  find('Code').onChangeText('0123-abcd 6789');
  await settle();
  const reference = '7ca2e12b-1ed7-4b49-aa55-a98460602823';
  state.response = { data: { status: 'support', reference } };
  await press('Get support reference');
  assert.deepEqual(state.recovery[2], { action: 'verify', purpose: 'support', code: '0123ABCD6789' });
  assert.ok(shows(reference) && !find('Frame') && !find('Code'));
  assert.equal(state.enrollments + state.removals + attempts.length, 0);
  state.factors.push({ ...state.factors[0], id: 'backup', friendly_name: 'Clu-5555abcd' });
  await press('Back to sign-in');
  assert.ok(find('Button', 'Clu-5555abcd') && !shows(reference) && !find('Frame'));
});

const revision = 'e1d56dd1-d8c4-40e8-b3c4-9faca6bb8c31';

test('add a verified backup email without creating a second authenticator', async () => {
  for (const platform of ['android', 'web']) {
    const { state, settle, press, find, contains } = fixture(true, platform);
    state.user.email = 'student12@gmail.com';
    await settle();
    await press('Add backup email');
    assert.ok(!find('Button', 'Remove authenticator') && !find('Image'));
    assert.ok(contains('update Clu on your devices or sign in on the web'));
    find('Code', 'Backup email').onChangeText('Student.12+alt@googlemail.com');
    await settle();
    assert.ok(find('Button', 'Send verification code').disabled && contains('different inbox'));
    find('Code', 'Backup email').onSubmitEditing();
    assert.equal(state.recovery.length, 0);
    find('Code', 'Backup email').onChangeText('  Second+Tag@Example.org ');
    await settle();
    const send = find('Button', 'Send verification code');
    send.onPress(); send.onPress();
    await settle();
    const email = 'second+tag@example.org';
    assert.deepEqual(state.recovery, [{ action: 'send-backup-setup', email, revision: 'none' }]);
    assert.ok(find('Button', 'Verify backup email').disabled);
    assert.ok(contains('Verify your Clu backup email'));
    if (platform === 'android') {
      let scrolls = 0;
      find('Scroll').ref.current = { scrollToEnd() { scrolls++; } };
      find('Code', 'Backup email code').onFocus();
      find('Scroll').onLayout();
      find('Code', 'Backup email code').onBlur();
      find('Scroll').onLayout();
      assert.equal(scrolls, 2);
    }
    for (const response of [{ error: { context: { status: 429 } } }, { error: { context: { status: 400 } } }]) {
      state.response = response;
      find('Code', 'Backup email code').onChangeText('123456abcdef');
      await settle();
      await press('Verify backup email');
      assert.equal(find('Code', 'Backup email code').value, '');
      assert.ok(!find('Button', 'Remove backup email'));
    }
    assert.ok(contains('may have expired'));
    state.response = { data: { status: 'configured' } };
    state.backupStatus = { data: { status: 'configured', revision } };
    find('Code', 'Backup email code').onChangeText('0123-abcd 5678');
    await settle();
    await press('Verify backup email');
    assert.deepEqual(state.recovery.at(-1), { action: 'verify-backup-setup', email, code: '0123ABCD5678' });
    assert.ok(find('Button', 'Change backup email') && find('Button', 'Remove backup email'));
    assert.ok(contains('Only this address') && !contains(email) && !find('Code'));
    assert.equal(state.enrollments + state.removals, 0);
  }
});

test('a lost setup response discards the old proof and fetches a new revision before another send', async () => {
  for (const response of [new Error('private-diagnostics'), { error: { context: { status: 503 } } },
    { error: new Error('fetch failed') }, { data: { status: 'support' } }]) {
    const { state, settle, press, find, contains } = fixture(true);
    await settle();
    await press('Add backup email');
    find('Code', 'Backup email').onChangeText('new@example.org');
    await settle();
    await press('Send verification code');
    find('Code', 'Backup email code').onChangeText('012345abcdef');
    await settle();
    state.response = response;
    // Status can fail too. While offline, no code or edit actions should remain.
    state.backupStatus = { error: { context: { status: 503 } } };
    await press('Verify backup email');
    assert.ok(!find('Code') && !find('Button', 'Resend code') && !contains('private-diagnostics'));
    assert.ok(!find('Button', 'Add backup email') && !find('Button', 'Change backup email'));
    state.backupStatus = { data: { status: 'configured', revision } };
    await press('Check backup email again');
    assert.ok(contains('couldn’t confirm your change') && !find('Button', 'Add backup email'));
    await press('Change backup email');
    assert.equal(find('Code', 'Backup email').value, '');
    find('Code', 'Backup email').onChangeText('other@example.org');
    await settle();
    state.response = null;
    await press('Send verification code');
    assert.equal(state.recovery.length, 3);
    assert.deepEqual(state.recovery.at(-1), { action: 'send-backup-setup', email: 'other@example.org', revision });
  }
});

test('replace and remove backup email only with the displayed revision, rechecking unknown outcomes', async () => {
  const { state, settle, press, find, contains } = fixture(true);
  state.backupStatus = { data: { status: 'configured', revision } };
  await settle();
  await press('Change backup email');
  assert.ok(contains('stays active'));
  find('Code', 'Backup email').onChangeText('new@example.net');
  await settle();
  state.response = { error: { context: { status: 422 } } };
  await press('Send verification code');
  assert.ok(contains('different inbox') && !find('Code', 'Backup email code'));
  state.response = null;
  await press('Send verification code');
  assert.deepEqual(state.recovery.at(-1), { action: 'send-backup-setup', email: 'new@example.net', revision });
  find('Code', 'Backup email code').onChangeText('abcdefffffff');
  find('Code', 'Backup email').onChangeText('other@example.net');
  await settle();
  assert.ok(!find('Code', 'Backup email code'));
  await press('Cancel');
  await press('Remove backup email');
  assert.ok(contains('separate verified SFU email') && contains('authenticator stays on'));
  await press('Cancel');
  assert.equal(state.recovery.length, 2);
  await press('Remove backup email');
  state.response = { error: { context: { status: 409 } } };
  await press('Confirm email removal');
  assert.ok(contains('backup email changed') && !find('Button', 'Remove backup email'));
  assert.deepEqual(state.recovery.at(-1), { action: 'remove-backup-email', revision });
  const updated = crypto.randomUUID();
  state.backupStatus = { data: { status: 'configured', revision: updated } };
  await press('Check backup email again');
  await press('Remove backup email');
  state.response = { data: { status: 'removed' } };
  state.backupStatus = { data: { status: 'empty', revision: 'none' } };
  await press('Confirm email removal');
  assert.deepEqual(state.recovery.at(-1), { action: 'remove-backup-email', revision: updated });
  assert.ok(find('Button', 'Add backup email') && find('Button', 'Remove authenticator'));
  assert.equal(state.enrollments + state.removals, 0);
});

test('an inactive backup can be removed without creating another one on Android and web', async () => {
  for (const platform of ['android', 'web']) {
    const { state, settle, press, find, contains } = fixture(true, platform);
    state.backupStatus = { data: { status: 'inactive', revision } };
    await settle();
    assert.ok(contains('inactive') && !contains('Your backup email is verified'));
    assert.ok(!find('Button', 'Change backup email') && !find('Button', 'Add backup email'));
    await press('Remove backup email');
    state.response = { data: { status: 'removed' } };
    state.backupStatus = { data: { status: 'empty', revision: 'none' } };
    await press('Confirm email removal');
    assert.deepEqual(state.recovery, [{ action: 'remove-backup-email', revision }]);
    assert.ok(find('Button', 'Add backup email') && find('Button', 'Remove authenticator'));
  }
});

test('disabled or missing email recovery never hides existing authenticator removal', async () => {
  const { state, settle, press, find, contains } = fixture(true);
  state.factors.push({ ...state.factors[0], id: 'backup', friendly_name: 'Clu-5555abcd' });
  state.backupStatus = { data: { status: 'configured', revision: 'none' } };
  await settle();
  assert.ok(!find('Button', 'Remove backup email') && find('Button', 'Remove Clu-5555abcd'));
  state.backupStatus = { data: { status: 'ineligible', revision: 'none' } };
  await press('Check backup email again');
  assert.ok(!find('Button', 'Add backup email') && !find('Button', 'Check backup email again'));
  await press('Remove Clu-5555abcd');
  assert.ok(contains('other authenticators will still work'));
  find('Code').onChangeText('012345');
  await settle();
  await press('Confirm removal');
  assert.deepEqual(state.factors.map(f => f.id), ['one']);
});

test('an interruption clears pending email entry and rechecks server state', async () => {
  const { state, settle, press, find, contains } = fixture(true);
  await settle();
  await press('Add backup email');
  find('Code', 'Backup email').onChangeText('test@example.net');
  await settle();
  await press('Send verification code');
  find('Code', 'Backup email code').onChangeText('012345abcdef');
  state.session.access_token = 'rotated';
  state.failCheck = true;
  await settle();
  assert.ok(!find('Code') && !find('Frame'));
  state.failCheck = false;
  await press('Retry');
  assert.ok(find('Button', 'Add backup email') && !contains('test@example.net'));
  assert.equal(state.recovery.length, 1);
  assert.equal(state.enrollments + state.removals, 0);
});

test('rate-limited login stays locked and gives safe guidance without retrying automatically', async () => {
  const { state, settle, press, find, contains, attempts } = loginFixture();
  state.verifyError = { code: 'over_request_rate_limit', status: 429, message: 'private-diagnostics' };
  await settle();
  find('Code').onChangeText('001234');
  await settle();
  await press('Verify and sign in');
  assert.deepEqual(attempts, [['one', '001234']]);
  assert.ok(contains('Too many attempts') && !contains('automatic date and time'));
  assert.ok(!contains('private-diagnostics') && !contains('001234') && !find('Frame'));
  assert.equal(find('Code').value, '');
});

test('paused enrollment shows safe guidance and a retry can start setup after rollout', async () => {
  const { state, settle, press, find, shows } = fixture();
  await settle();
  const paused = 'New authenticator setup is paused. Try again later. You can keep signing in as usual.';
  state.enrollError = { code: 'mfa_totp_enroll_not_enabled', status: 422, message: 'private-diagnostics' };
  await press('Set up authenticator');
  assert.ok(shows(paused));
  assert.ok(!shows('private-diagnostics') && !find('Code') && !find('Button', 'Show setup key'));

  state.enrollError = { code: 'unexpected_failure', status: 422, message: 'private-diagnostics' };
  await press('Set up authenticator');
  assert.ok(!shows(paused) && !shows('private-diagnostics') && !find('Code'));
  assert.ok(shows('Couldn’t start setup. Check your connection and try again.'));

  state.enrollError = null;
  await press('Set up authenticator');
  assert.ok(!shows(paused) && find('Code') && find('Button', 'Show setup key'));
  assert.equal(state.removals, 0);
});

test('Android shows a local, uncached QR and never displays both setup credentials together', async () => {
  const { state, settle, press, find, shows } = fixture();
  await settle();
  await press('Set up authenticator');
  const image = find('Image');
  assert.match(state.issuer, /^Clu-[0-9a-f]{8}$/);
  assert.ok(shows(state.issuer));
  assert.equal(image.cachePolicy, 'none');
  assert.equal(image.accessibilityLabel, 'Private Clu setup QR code');
  assert.match(image.source.uri, /^data:image\/svg\+xml;base64,/);
  assert.equal(Buffer.from(image.source.uri.split(',')[1], 'base64').toString(), '<svg><title>Clu · fixture</title></svg>');
  assert.ok(!shows('fixture-key'));
  await press('Hide QR code');
  assert.ok(!find('Image') && !shows('fixture-key'));
  await press('Show setup key');
  assert.ok(!find('Image') && shows('fixture-key') && shows(state.issuer));
  await press('Show QR code');
  assert.ok(find('Image') && !shows('fixture-key'));
  await press('Cancel setup');
  assert.ok(!find('Image') && !find('Code') && !shows('fixture-key'));
});

test('a missing or unreadable QR still permits same-phone manual setup', async () => {
  for (const qr of [undefined, 'https://invalid.example/external', '<svg/>']) {
    const { state, settle, press, find, shows } = fixture();
    state.qr = qr;
    await settle();
    await press('Set up authenticator');
    if (qr === '<svg/>') {
      find('Image').onError();
      await settle();
    }
    assert.ok(!find('Image') && !shows('fixture-key'));
    await press('Show setup key');
    assert.ok(shows('fixture-key') && find('Code'));
  }
});

test('Android scrolls on focus and keyboard resize and accepts a spaced paste with a leading zero', async () => {
  const { settle, press, find } = fixture();
  await settle();
  await press('Set up authenticator');
  assert.equal(find('Keyboard').behavior, 'height');
  let scrolls = 0;
  find('Scroll').ref.current = { scrollToEnd() { scrolls++; } };
  find('Scroll').onLayout();
  assert.equal(scrolls, 0);
  find('Code').onFocus();
  find('Scroll').onLayout();
  assert.equal(scrolls, 2);
  find('Code').onChangeText('012 345');
  await settle();
  assert.equal(find('Code').value, '012345');
  assert.ok(!find('Button', 'Verify and turn on').disabled);
  find('Code').onBlur();
  find('Scroll').onLayout();
  assert.equal(scrolls, 2);
});

test('temporary assurance failure locks the app, then restores only the same login’s pending setup', async () => {
  const { state, settle, press, find, shows } = fixture();
  await settle();
  await press('Set up authenticator');
  await press('Show setup key');
  assert.ok(shows('fixture-key'));
  find('Code').onChangeText('123456');
  state.session.access_token = 'rotated';
  state.failCheck = true;
  await settle();
  assert.ok(!find('Frame') && !find('Code') && !shows('fixture-key'));
  state.failCheck = false;
  await press('Retry');
  assert.equal(find('Code').value, '');
  assert.ok(!shows('fixture-key') && !find('Image') && find('Button', 'Show QR code'));
  await press('Show setup key');
  assert.ok(shows('fixture-key'));
  assert.equal(state.enrollments, 1);
  state.draftSessionId = 'new-login';
  await settle();
  assert.ok(!shows('fixture-key') && find('Button', 'Set up authenticator'));
});

test('settings show verified authenticators and explain where to request a backup email code', async () => {
  const { state, settle, find, shows, contains, press, auth } = fixture(true);
  await settle();
  assert.ok(shows('Your authenticator is already set up.') && !find('Button', 'Set up authenticator'));
  assert.ok(shows('Backup email') && shows('Use my backup email'));
  assert.ok(contains('separate verified SFU email') && !find('Button', 'Send sign-in code'));
  await press('Remove authenticator');
  assert.ok(contains('Removing your last authenticator turns off two-step verification'));
  auth.mfa.challengeAndVerify = async () => ({ error: { code: 'mfa_verification_failed' } });
  find('Code').onChangeText('654321');
  await settle();
  find('Code').onSubmitEditing();
  await settle();
  assert.ok(contains('This authenticator is still on.') && find('Button', 'Remove authenticator'));
  assert.equal(state.removals, 0);
  assert.deepEqual(state.recovery, []);
});

for (const loseConnection of [false, true]) {
  test('committed removal with failed refresh reconciles ' + (loseConnection ? 'after Retry' : 'immediately'), async () => {
    const { state, settle, press, find, shows } = fixture(true);
    state.loseConnection = loseConnection;
    await settle();
    await press('Remove authenticator');
    await press('Cancel');
    assert.ok(shows('Two-step verification is on'));
    await press('Remove authenticator');
    find('Code').onChangeText('123456');
    await settle();
    find('Code').onSubmitEditing();
    await settle();
    assert.ok(!find('Button', 'Cancel') && !find('Code') && !shows('Two-step verification is on'));
    if (loseConnection) {
      assert.ok(!find('Button', 'Set up authenticator'));
      state.offline = false;
      await press('Retry');
    }
    assert.ok(shows('Protect your Clu account'));
    assert.ok(!shows('Your authenticator is already set up.') && !find('Button', 'Remove authenticator'));
    assert.equal(state.removals, 1);
    assert.equal(state.refreshes, 1);
  });
}
