/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const fileName = path.resolve(__dirname, '../src/context/ConfirmationProvider.tsx');
const code = ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
  fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function harness() {
  let prompt, controls, ref, blur, calls = 0;
  const element = (type, props) => ({ type, props });
  const modules = {
    react: {
      createContext: () => ({ Provider: 'Provider' }), useContext: () => controls,
      useRef: value => typeof value === 'symbol' ? { current: value } : ref ??= { current: value },
      useState: () => [prompt, value => { prompt = value; }],
      useCallback: fn => fn, useMemo: fn => controls ??= fn(),
    },
    'react/jsx-runtime': { jsx: element, jsxs: element },
    'expo-router': { useFocusEffect: fn => { blur = fn(); } },
    'react-native': { Modal: 'Modal', Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View',
      StyleSheet: { create: styles => styles }, Keyboard: { dismiss() {} } },
    '@expo/vector-icons': { Ionicons: 'Ionicons' },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
    '@/lib/motionPreference': { useMotionAllowed: () => false },
  };
  const api = {};
  vm.runInNewContext(code, { exports: api, require: name => modules[name] }, { filename: fileName });
  const render = () => {
    const tree = api.ConfirmationProvider({ children: 'Stack' });
    const dialog = tree.props.children[1];
    return dialog && dialog.type(dialog.props);
  };
  render();
  const show = api.useConfirmation();
  const open = () => show('Add CMPT 120?', 'Burnaby', 'Cancel', { text: 'Add course', onPress: () => { calls++; } });
  return { render, open, blur, calls: () => calls };
}

function button(node, label) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'Pressable' && node.props.children?.props.children === label) return node.props.onPress;
  for (const child of [node.props.children].flat()) {
    const match = button(child, label);
    if (match) return match;
  }
}

test('Back, cancel and screen blur dismiss a private confirmation without committing it', () => {
  for (const method of ['back', 'cancel', 'blur']) {
    const app = harness();
    app.open();
    const modal = app.render();
    assert.equal(modal.props.animationType, 'none');
    assert.equal(modal.props.accessibilityLabel, 'Add CMPT 120?');
    const stale = button(modal, 'Add course');
    if (method === 'back') modal.props.onRequestClose();
    if (method === 'cancel') button(modal, 'Cancel')();
    if (method === 'blur') app.blur();
    assert.ok(!app.render());
    app.open();
    stale();
    assert.ok(app.render());
    assert.equal(app.calls(), 0);
  }
});

test('double taps cannot replace or commit the same confirmation twice', () => {
  const app = harness();
  app.open();
  const submit = button(app.render(), 'Add course');
  app.open();
  submit();
  submit();
  assert.equal(app.calls(), 1);
  assert.ok(!app.render());
});
