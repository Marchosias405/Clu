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
    user, session: { user, access_token: 'first' }, draftSessionId: 'login',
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
  const mocks = {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { KeyboardAvoidingView: 'Keyboard', Platform: { OS: platform }, TextInput: 'Code', Text: 'Text', View: 'View', ScrollView: 'Scroll',
      AppState: { addEventListener: () => ({ remove() {} }) } },
    'expo-image': { Image: 'Image' }, 'base64-js': require('base64-js'),
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    '@expo/vector-icons': { Ionicons: 'Icon' },
    ModerationShell: { ModerationButton: 'Button', ModerationFrame: 'Frame', moderationStyles: {} },
    LoadingState: { LoadingState: 'Loading' },
    AuthContext: { useAuth: () => state }, supabase: { supabase: { auth,
      rpc: name => name === 'my_sfu_recovery_remaining' ? {
        setHeader: (key, bearer) => ({ data: key === 'Authorization' && bearer === 'Bearer sfu' ? state.remaining : 0 }),
      } : Promise.resolve({ data: true }),
      functions: { invoke: async (name, options) => {
        assert.equal(name, 'mfa-recovery');
        assert.equal(options.headers.Authorization, 'Bearer first');
        state.recovery.push(JSON.parse(JSON.stringify(options.body)));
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
    vm.runInNewContext(output.outputText, { exports, crypto, Error, TextEncoder,
      setTimeout(fn, delay) { if (delay === 1200) fn(); else state.expire = fn; }, clearTimeout() {},
      require: id => mocks[id] ?? mocks[path.basename(id)] });
    return exports;
  }
  mocks.mfa = load('lib/mfa.ts');
  mocks.AuthenticatorCode = load('components/AuthenticatorCode.tsx');
  mocks.MfaRecovery = load('components/MfaRecovery.tsx');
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
    for (let i = 0; i < 4; i++) { render(); await new Promise(setImmediate); }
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

test('SFU recovery needs a refreshed, server-approved session and relocks on expiry', async () => {
  const { auth, state, settle, press, find, shows, contains } = loginFixture();
  state.remaining = 28795;
  auth.refreshSession = async () => {
    state.session = { ...state.session, access_token: 'sfu' };
    return { data: { session: state.session } };
  };
  await settle();
  await press('Use my verified SFU email');
  assert.equal(find('Button', 'Send SFU code').disabled, true);
  find('Code', 'Verified SFU email').onChangeText(' Test@SFU.ca ');
  await settle();
  await press('Send SFU code');
  assert.deepEqual(state.recovery, [{ action: 'send-sfu', email: 'test@sfu.ca' }]);
  assert.ok(contains('If this address matches'));
  assert.ok(!find('Frame'));
  find('Code', 'SFU recovery code').onChangeText('0123-abcd 4567');
  await settle();
  state.response = { error: { context: { status: 400 } } };
  await press('Verify SFU code and sign in');
  assert.ok(contains('may have expired') && !find('Frame'));
  assert.equal(find('Code', 'SFU recovery code').value, '');
  find('Code', 'SFU recovery code').onChangeText('0123-abcd 4567');
  await settle();
  state.response = { data: { status: 'granted' } };
  await press('Verify SFU code and sign in');
  assert.deepEqual(state.recovery[2], { action: 'verify-sfu', email: 'test@sfu.ca', code: '0123ABCD4567' });
  assert.ok(shows('Temporary SFU sign-in'));
  assert.ok(contains('SFU email backup code'));
  assert.ok(!find('Button', 'Remove authenticator'));
  assert.ok(!find('Button', 'Add a backup authenticator'));
  state.remaining = 0;
  state.expire();
  await settle();
  assert.ok(!find('Frame') && find('Button', 'Use my verified SFU email'));
  assert.equal(state.enrollments + state.removals, 0);
});

test('SFU email validation announces guidance and clears the web error association', async () => {
  const guidance = 'Enter your @sfu.ca address without a plus tag.';
  for (const platform of ['web', 'android']) {
    const { settle, press, find } = loginFixture(platform);
    await settle();
    await press('Use my verified SFU email');
    const field = () => find('Code', 'Verified SFU email');
    const checkClear = () => {
      assert.equal(field()['aria-invalid'], undefined);
      assert.equal(field()['aria-describedby'], undefined);
      assert.equal(find('Text', guidance), undefined);
    };
    checkClear();
    for (const corrected of ['student@sfu.ca', '']) {
      field().onChangeText('student+tag@sfu.ca');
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

test('switching methods clears codes and never routes SFU requests to the primary mailbox', async () => {
  const { state, settle, press, find, contains } = loginFixture();
  state.user.email = 'test@example.test';
  await settle();
  find('Code', 'Authenticator code').onChangeText('123456');
  await settle();
  await press('Use my verified SFU email');
  assert.equal(state.recovery.length, 0);
  assert.ok(!find('Code', 'Authenticator code') && !find('Button', 'Email a recovery code'));
  const email = find('Code', 'Verified SFU email');
  email.onChangeText('test@example.test');
  await settle();
  find('Code', 'Verified SFU email').onSubmitEditing();
  assert.equal(state.recovery.length, 0);
  email.onChangeText('student@sfu.ca');
  await settle();
  const send = find('Button', 'Send SFU code');
  send.onPress(); send.onPress();
  await settle();
  assert.deepEqual(state.recovery, [{ action: 'send-sfu', email: 'student@sfu.ca' }]);
  const code = find('Code', 'SFU recovery code');
  assert.equal(code.autoComplete, 'one-time-code');
  code.onChangeText('ABCDE');
  await settle();
  find('Code', 'SFU recovery code').onSubmitEditing();
  assert.equal(state.recovery.length, 1);
  find('Code', 'Verified SFU email').onChangeText('different@sfu.ca');
  await settle();
  assert.ok(!find('Code', 'SFU recovery code') && !contains('ABCDE'));
  await press('Other recovery options');
  assert.ok(find('Button', 'Get help from support') && !find('Code', 'Verified SFU email'));
  await press('Back to sign-in');
  assert.equal(find('Code', 'Authenticator code').value, '');
  await press('Use my verified SFU email');
  assert.equal(find('Code', 'Verified SFU email').value, '');
  assert.ok(!find('Frame'));
});

test('a sign-in that already uses SFU mail offers separate recovery help', async () => {
  for (const address of ['student@SFU.CA', 'student@mail.sfu.ca']) {
    const { state, settle, press, find } = loginFixture();
    state.user.email = address;
    await settle();
    assert.ok(!find('Button', 'Use my verified SFU email') && find('Code', 'Authenticator code'));
    await press('Other recovery options');
    assert.ok(find('Button', 'Get help from support'));
    assert.equal(state.recovery.length, 0);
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
  await press('Use my verified SFU email');
  find('Code', 'Verified SFU email').onChangeText('student@sfu.ca');
  await settle();
  find('Code', 'Verified SFU email').onSubmitEditing();
  await settle();
  find('Code', 'SFU recovery code').onChangeText('ABCDEF012345');
  await settle();
  state.response = { data: { status: 'granted' } };
  find('Code', 'SFU recovery code').onSubmitEditing();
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
  assert.deepEqual(checks, ['first', 'verified']);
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

test('only backup proof on a trusted device starts another setup, and cancellation keeps the original factor', async () => {
  const { state, settle, press, find, shows, contains } = fixture(true);
  await settle();
  await press('Add a backup authenticator');
  assert.equal(state.recovery.length, 0);
  for (const response of [{ data: { status: 'support' } }, { error: { context: { status: 400 } } }]) {
    state.response = response;
    find('Code').onChangeText('123456abcdef');
    await settle();
    await press('Verify and add authenticator');
    assert.equal(state.enrollments, 0);
    assert.ok(!find('Image') && !shows('fixture-key'));
    assert.equal(find('Code').value, '');
  }
  assert.ok(contains('invalid or expired'));
  state.response = { data: { status: 'backup' } };
  find('Code').onChangeText('112233AABBCC');
  await settle();
  await press('Verify and add authenticator');
  assert.deepEqual(state.recovery[2], { action: 'verify', purpose: 'backup', code: '112233AABBCC' });
  assert.ok(find('Image') && shows(state.issuer));
  assert.equal(state.enrollments, 1);
  assert.equal(state.factors.length, 2);
  await press('Cancel setup');
  assert.ok(shows('Two-step verification is on'));
  assert.deepEqual(state.factors.map(f => f.id), ['one']);
});

test('a backup becomes available only after confirming the new authenticator, even after an interruption', async () => {
  const { auth, state, settle, press, find, shows } = fixture(true);
  state.user.email = 'student12@example.test';
  await settle();
  await press('Add a backup authenticator');
  assert.ok(shows('s•••12@example.test') && !shows('student12@example.test'));
  await press('Email a recovery code');
  state.response = { data: { status: 'backup' } };
  find('Code').onChangeText('123456abcdef');
  await settle();
  await press('Verify and add authenticator');
  state.session.access_token = 'rotated';
  state.failCheck = true;
  await settle();
  assert.ok(!find('Image') && !find('Frame'));
  state.failCheck = false;
  await press('Retry');
  assert.ok(find('Button', 'Show QR code') && !find('Image') && shows(state.issuer));
  assert.equal(state.factors[1].status, 'unverified');
  auth.mfa.challengeAndVerify = async ({ factorId, code }) => {
    assert.equal(factorId, 'backup');
    assert.equal(code, '012345');
    state.factors[1].status = 'verified';
    return { data: { access_token: 'confirmed', user: state.user } };
  };
  find('Code').onChangeText('012345');
  await settle();
  await press('Verify and turn on');
  assert.ok(find('Button', 'Remove ' + state.issuer) && shows('Two-step verification is on'));
  assert.equal(state.factors.filter(f => f.status === 'verified').length, 2);
  assert.equal(state.removals, 0);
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

test('settings show verified authenticators and explain where to request an SFU backup code', async () => {
  const { state, settle, find, shows, contains, press, auth } = fixture(true);
  await settle();
  assert.ok(shows('Your authenticator is already set up.') && !find('Button', 'Set up authenticator'));
  assert.ok(shows('SFU email backup code') && shows('Use my verified SFU email'));
  assert.ok(contains('Staff and anyone with an SFU sign-in') && !find('Button', 'Send SFU code'));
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
