/* global __dirname */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const jsx = (type, props, key) => ({ type, props, key });

// Give each keyed component its own hook state. When the gate blocks, the
// settings screen must actually unmount, including its input and reveal state.
function fixture(verified = false) {
  let instances = new Map(), current, index, effects, nodes, text;
  const react = {
    createContext(value) {
      const ctx = { value };
      ctx.Provider = props => { ctx.value = props.value; return props.children; };
      return ctx;
    },
    useContext: ctx => ctx.value,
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
    factors: verified ? [factor] : [], enrollments: 0, removals: 0, refreshes: 0,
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
      async enroll() {
        state.enrollments++;
        state.factors = [factor];
        return { data: { id: factor.id, totp: { secret: 'fixture-key' } } };
      },
      challengeAndVerify: async () => ({ data: { access_token: 'verified', user } }),
      async unenroll({ factorId }) {
        state.removals++;
        state.factors = [];
        return { data: { id: factorId } };
      },
    },
  };
  const mocks = {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { KeyboardAvoidingView: 'Keyboard', Platform: { OS: 'android' }, Text: 'Text', View: 'View', ScrollView: 'Scroll' },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    '@expo/vector-icons': { Ionicons: 'Icon' },
    ModerationShell: { ModerationButton: 'Button', ModerationFrame: 'Frame', moderationStyles: {} },
    LoadingState: { LoadingState: 'Loading' }, AuthenticatorCode: { default: 'Code' },
    AuthContext: { useAuth: () => state }, supabase: { supabase: { auth, rpc: async () => ({ data: true }) } },
  };
  function load(fileName) {
    const source = fs.readFileSync(path.resolve(__dirname, '../src', fileName), 'utf8');
    const output = ts.transpileModule(source, { fileName, compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
    } });
    const exports = {};
    vm.runInNewContext(output.outputText, { exports, crypto, Error, require: id => mocks[id] ?? mocks[path.basename(id)] });
    return exports;
  }
  mocks.mfa = load('lib/mfa.ts');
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
  const find = (type, title) => nodes.find(n => n.type === type && (!title || n.props.title === title))?.props;
  async function press(title) {
    const button = find('Button', title);
    assert.ok(button && !button.disabled, title);
    button.onPress();
    await settle();
  }
  return { state, settle, press, find, shows: value => text.includes(value) };
}

test('temporary assurance failure locks the app, then restores only the same login’s pending setup', async () => {
  const { state, settle, press, find, shows } = fixture();
  await settle();
  await press('Set up authenticator');
  await press('Show setup key');
  assert.ok(shows('fixture-key'));
  find('Code').onChange('123456');
  state.session.access_token = 'rotated';
  state.failCheck = true;
  await settle();
  assert.ok(!find('Frame') && !find('Code') && !shows('fixture-key'));
  state.failCheck = false;
  await press('Retry');
  assert.equal(find('Code').code, '');
  assert.ok(!shows('fixture-key'));
  await press('Show setup key');
  assert.ok(shows('fixture-key'));
  assert.equal(state.enrollments, 1);
  state.draftSessionId = 'new-login';
  await settle();
  assert.ok(!shows('fixture-key') && find('Button', 'Set up authenticator'));
});

for (const loseConnection of [false, true]) {
  test('committed removal with failed refresh reconciles ' + (loseConnection ? 'after Retry' : 'immediately'), async () => {
    const { state, settle, press, find, shows } = fixture(true);
    state.loseConnection = loseConnection;
    await settle();
    await press('Turn off two-step verification');
    await press('Cancel');
    assert.ok(shows('Two-step verification is on'));
    await press('Turn off two-step verification');
    find('Code').onChange('123456');
    await settle();
    find('Code').submit();
    await settle();
    assert.ok(!find('Button', 'Cancel') && !find('Code') && !shows('Two-step verification is on'));
    if (loseConnection) {
      assert.ok(!find('Button', 'Set up authenticator'));
      state.offline = false;
      await press('Retry');
    }
    assert.ok(shows('Protect your Clu account'));
    assert.equal(state.removals, 1);
    assert.equal(state.refreshes, 1);
  });
}
