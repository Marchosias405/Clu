/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const nodes = n => n == null || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)];
const text = n => n == null || typeof n === 'boolean' ? '' : Array.isArray(n) ? n.map(text).join('') : typeof n === 'object' ? text(n.props?.children) : String(n);

function harness(screen = 'sign-up', params = {}, { privacyEmail, mailAppAvailable = true, appEnvironment = 'preview' } = {}) {
  const modules = new Map(), instances = new Map(), calls = [], scrolls = [];
  let current, tree, dismissals = 0, allowed = false;
  const element = (type, props, key) => ({ type, key, props: props ?? {} });
  const slot = initial => { const index = current.cursor++; return current.slots[index] ??= { value: typeof initial === 'function' ? initial() : initial }; };
  const react = {
    createElement: (type, props, ...children) => element(type, { ...props, children }),
    createContext: initial => { const context = { current: initial }; context.Provider = { context }; return context; },
    useContext: context => context.current,
    useState: initial => { const box = slot(initial); return [box.value, next => { box.value = typeof next === 'function' ? next(box.value) : next; }]; },
    useRef: initial => slot(() => ({ current: initial })).value,
    useCallback: fn => slot(() => fn).value,
    useMemo: fn => slot(fn).value,
  };
  const native = Object.fromEntries(['ActivityIndicator', 'KeyboardAvoidingView', 'Modal', 'Pressable', 'ScrollView', 'Text', 'TextInput', 'View'].map(name => [name, name]));
  Object.assign(native, { Platform: { OS: 'android' }, Keyboard: { dismiss() { dismissals++; } }, StyleSheet: { create: value => value } });
  native.Linking = { async openURL(url) {
    calls.push(['openURL', url]);
    if (!mailAppAvailable) throw new Error('No mail app');
  } };
  const stubs = {
    '@/demo/StudentDemo': { ...require('./auth-entry-fixture.cjs')(), DemoButton: () => null },
    '@/components/SocialSignInButtons': { __esModule: true, default: () => null },
    '@/assets/images/splash-icon.png': 1,
    react, 'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: 'Fragment' }, 'react-native': native,
    '@expo/vector-icons': { Ionicons: 'Icon' }, 'expo-status-bar': { StatusBar: 'StatusBar' },
    '@react-navigation/bottom-tabs': { BottomTabBar: () => assert.fail('The offline reader should not mount the tab bar') },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 24 }) },
    '@/lib/motionPreference': { useMotionAllowed: () => allowed },
    '@/components/motion': { MotionPressable: 'Pressable' },
    'expo-router': { useLocalSearchParams: () => params, useRouter: () => ({ push: value => calls.push(['push', value]), replace: value => calls.push(['replace', value]) }) },
    '@/lib/env': { env: { appEnvironment } },
    '@/context/AuthContext': { useAuth: () => ({
      signIn: async (...args) => { calls.push(['signIn', ...args]); return null; },
      signUp: async (...args) => { calls.push(['signUp', ...args]); return { verificationRequired: true }; },
      resendVerification: async (...args) => { calls.push(['resend', ...args]); return null; },
    }) },
  };
  function load(file) {
    if (modules.has(file)) return modules.get(file);
    const output = {}; modules.set(file, output);
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    vm.runInNewContext(code, { exports: output, process: { env: { EXPO_PUBLIC_PRIVACY_EMAIL: privacyEmail } }, require(name) {
      if (name in stubs) return stubs[name];
      const resolved = name.startsWith('@/') ? path.join(root, 'src', name.slice(2)) : path.resolve(path.dirname(file), name);
      const source = ['.tsx', '.ts'].map(ext => resolved + ext).find(value => fs.existsSync(value));
      assert.ok(source, 'Unexpected dependency (reader must not need network or storage): ' + name);
      return load(source);
    } }, { filename: file });
    return output;
  }
  const Provider = load(path.join(root, 'src/context/LegalDocumentsProvider.tsx')).LegalDocumentsProvider;
  const Screen = screen === 'links' ? load(path.join(root, 'src/components/LegalLinks.tsx')).default
    : load(path.join(root, 'src/app/(auth)/' + screen + '.tsx')).default;
  function expand(node, location = 'root') {
    if (node == null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((child, index) => expand(child, location + '/' + (child?.key ?? index)));
    if (node.type?.context) { node.type.context.current = node.props.value; return expand(node.props.children, location + '/context'); }
    if (typeof node.type === 'function') {
      let instance = instances.get(location);
      if (!instance || instance.type !== node.type) { instance = { type: node.type, slots: [], cursor: 0 }; instances.set(location, instance); }
      const previous = current; current = instance; instance.cursor = 0;
      const rendered = node.type(node.props); current = previous;
      return expand(rendered, location + '/render');
    }
    if (node.type === 'ScrollView' && node.props.ref) node.props.ref.current = { scrollTo: value => scrolls.push(value) };
    return { ...node, props: { ...node.props, children: expand(node.props.children, location + '/children') } };
  }
  const child = element(Screen, screen === 'links' ? params : {});
  function render() { tree = expand(element(Provider, { children: child })); }
  const find = predicate => { const found = nodes(tree).find(predicate); assert.ok(found, 'Expected control'); return found; };
  const input = placeholder => find(n => n.type === 'TextInput' && n.props.placeholder === placeholder).props;
  function fill(placeholder, value) { input(placeholder).onChangeText(value); render(); }
  function button(label) { return find(n => n.type === 'Pressable' && (n.props.accessibilityLabel === label || text(n) === label)).props; }
  function press(label) { const control = button(label); if (!control.disabled) control.onPress(); render(); }
  render();
  return { calls, scrolls, input, fill, button, press, render, tree: () => tree, text: () => text(tree),
    modal: () => nodes(tree).find(n => n.type === 'Modal'), dismissals: () => dismissals,
    back() { find(n => n.type === 'Modal').props.onRequestClose(); render(); },
    motion(value) { allowed = value; render(); },
  };
}

test('signup drafts survive both documents and Android Back without an auth request or acceptance', () => {
  const h = harness();
  h.fill('student@example.com', 'student@example.test');
  h.fill('At least 8 characters', 'only-a-local-fixture');
  h.fill('Enter your password again', 'only-a-local-fixture');
  h.press('Privacy Policy');
  assert.ok(h.modal()); assert.equal(h.dismissals(), 1);
  assert.match(text(h.modal()), /Deleting your account/); assert.match(text(h.modal()), /Preview draft/);
  assert.match(text(h.modal()), /even when you hide it from other students/);
  assert.match(text(h.modal()), /excludes your sign-in email, private social links and messages/);
  assert.match(text(h.modal()), /confirm an @sfu\.ca sign-in email/);
  h.press('Read Terms'); assert.match(text(h.modal()), /Moderation and appeals/);
  assert.match(text(h.modal()), /parent or guardian/);
  assert.doesNotMatch(text(h.modal()), /join at any age/);
  assert.doesNotMatch(text(h.modal()), /only-a-local-fixture|student@example.test/);
  assert.equal(h.modal().props.animationType, 'none');
  h.back(); assert.equal(h.modal(), undefined);
  assert.equal(h.input('student@example.com').value, 'student@example.test');
  assert.equal(h.input('At least 8 characters').value, 'only-a-local-fixture');
  assert.equal(h.input('Enter your password again').value, 'only-a-local-fixture');
  assert.deepEqual(h.calls, []);
});

test('sign-in and verification recovery expose offline reading without submitting credentials or resending email', () => {
  const signIn = harness('sign-in');
  signIn.fill('student@example.com', 'existing@example.test');
  signIn.fill('Enter your password', 'local-fixture');
  signIn.press('Terms'); signIn.press('Close Terms');
  assert.equal(signIn.input('Enter your password').value, 'local-fixture'); assert.deepEqual(signIn.calls, []);
  const verify = harness('sign-up', { verify: '1', email: 'unverified@example.test' });
  verify.press('Privacy Policy'); verify.back();
  assert.equal(verify.input('student@example.com').value, 'unverified@example.test');
  assert.deepEqual(verify.calls, []);
});

test('profile links, document switching and Back to top respect Reduce Motion', () => {
  const h = harness('links', { variant: 'profile' });
  h.press('Privacy Policy'); h.press('Back to top');
  assert.deepEqual(JSON.parse(JSON.stringify(h.scrolls.at(-1))), { y: 0, animated: false });
  h.motion(true); assert.equal(h.modal().props.animationType, 'fade');
  h.press('Back to top'); assert.equal(h.scrolls.at(-1).animated, true);
  h.press('Read Terms'); assert.ok(h.button('Close Terms'));
  h.press('Read Privacy Policy'); assert.ok(h.button('Close Privacy Policy'));
  h.press('Close Privacy Policy'); assert.equal(h.modal(), undefined);
});

test('disabled entry links cannot interrupt a pending form action', () => {
  for (const variant of ['footer', 'profile']) {
    const h = harness('links', { variant, disabled: true });
    h.press('Privacy Policy'); h.press('Terms');
    assert.equal(h.modal(), undefined); assert.equal(h.dismissals(), 0);
  }
});

test('privacy contact opens a draft from sign-in or Profile with only the configured recipient and subject', async () => {
  for (const screen of ['sign-in', 'links']) {
    const h = harness(screen, { variant: 'profile' }, { privacyEmail: ' privacy+preview@example.test ' });
    if (screen === 'sign-in') h.fill('student@example.com', 'former-student@example.test');
    h.press('Privacy Policy');
    assert.match(text(h.modal()), /even after deleting your account/);
    assert.ok(nodes(h.modal()).some(n => n.props?.selectable && text(n) === 'privacy+preview@example.test'));
    assert.deepEqual(h.calls, []);
    await h.button('Email the privacy team').onPress();
    assert.deepEqual(h.calls, [['openURL', 'mailto:privacy%2Bpreview@example.test?subject=Clu%20privacy%20request']]);
    h.press('Read Terms');
    assert.doesNotMatch(text(h.modal()), /Email the privacy team/);
  }
});

test('Production privacy opens only published links on request from signup, sign-in and Profile', async () => {
  for (const screen of ['sign-up', 'sign-in', 'links']) {
    const h = harness(screen, { variant: 'profile' }, { appEnvironment: 'production', privacyEmail: 'preview@example.test' });
    if (screen !== 'links') h.fill('student@example.com', 'private@example.test');
    h.press('Privacy Policy');
    assert.doesNotMatch(text(h.modal()), /draft|preview|web pilot|For testing only|private@example/i);
    assert.ok(nodes(h.modal()).some(n => n.props?.selectable && text(n) === 'support@joinclu.app'));
    assert.deepEqual(h.calls, []);
    await h.button('Open Clu privacy policy').onPress();
    await h.button('Account deletion instructions').onPress();
    await h.button('Email the privacy team').onPress();
    assert.deepEqual(h.calls, [
      ['openURL', 'https://joinclu.app/privacy/'],
      ['openURL', 'https://joinclu.app/delete-account/'],
      ['openURL', 'mailto:support@joinclu.app?subject=Clu%20privacy%20request'],
    ]);
    h.press('Read Terms');
    assert.doesNotMatch(text(h.modal()), /draft|For testing only|Preview/i);
    assert.match(text(h.modal()), /public nudity and non-newsworthy graphic violence/);
    assert.match(text(h.modal()), /child sexual abuse and exploitation/);
    assert.match(text(h.modal()), /support@joinclu\.app/);
    assert.match(text(h.modal()), /Moderation and appeals/);
    h.press('Read Privacy Policy');
    h.button('Open Clu privacy policy');
    h.back();
    assert.equal(h.modal(), undefined);
    if (screen !== 'links') assert.equal(h.input('student@example.com').value, 'private@example.test');
  }
});

test('Production privacy keeps a selectable fallback for the last requested page when a browser cannot open', async () => {
  const h = harness('sign-in', {}, { appEnvironment: 'production', mailAppAvailable: false });
  h.press('Privacy Policy');
  for (const [label, url] of [
    ['Open Clu privacy policy', 'https://joinclu.app/privacy/'],
    ['Account deletion instructions', 'https://joinclu.app/delete-account/'],
  ]) {
    await h.button(label).onPress();
    h.render();
    assert.match(text(h.modal()), /Copy the link below/);
    const links = nodes(h.modal()).filter(n => n.props?.selectable && text(n).startsWith('https://'));
    assert.deepEqual(links.map(text), [url]);
  }
});

test('missing or malformed settings cannot redirect privacy requests away from published support', async () => {
  for (const privacyEmail of [undefined, ' ', 'not-an-address', 'a@example.test,b@example.test', 'a@example.test?bcc=b@example.test']) {
    const h = harness('sign-in', {}, { privacyEmail });
    h.press('Privacy Policy');
    const notice = text(h.modal());
    assert.match(notice, /support@joinclu\.app/);
    assert.deepEqual(h.calls, []);
    await h.button('Email the privacy team').onPress();
    assert.deepEqual(h.calls, [['openURL', 'mailto:support@joinclu.app?subject=Clu%20privacy%20request']]);
    if (privacyEmail?.trim()) assert.ok(!notice.includes(privacyEmail.trim()));
  }
});

test('when the system cannot open email, the reader keeps a selectable address and explains how to use it', async () => {
  const h = harness('sign-in', {}, { privacyEmail: 'help@example.test', mailAppAvailable: false });
  h.press('Privacy Policy');
  await h.button('Email the privacy team').onPress();
  h.render();
  assert.match(text(h.modal()), /Copy the address above/);
  assert.ok(nodes(h.modal()).some(n => n.props?.selectable && text(n) === 'help@example.test'));
});

test('privacy covers actual Preview disclosures without promising deferred cleanup', () => {
  const h = harness('links', { variant: 'profile' });
  h.press('Privacy Policy');
  const body = text(h.modal());
  for (const phrase of [
    'optional bio appears on your full profile',
    'at least four hours', 'top 50', 'even if your profile is hidden', 'current major', 'not end-to-end encrypted',
    'Temporary recovery access', 'protected email fingerprints', 'no confirmed deletion date',
    'No badge means the status is unavailable',
    'one year after use', 'withdraw consent', 'verified sign-in email', 'outside Canada',
  ]) assert.ok(body.includes(phrase), phrase);
  assert.doesNotMatch(body, /At launch|expire 30 days|expire 180 days|90 days after/);
  assert.deepEqual(h.calls, []);
});

test('terms cover the financial and moderation decisions, with a separate support route', async () => {
  const h = harness('links', { variant: 'profile' }, { privacyEmail: 'privacy@example.test' });
  h.press('Terms');
  const terms = text(h.modal());
  for (const phrase of [
    'one active offer', 'offer again', 'full team', 'immediately reserves', '100 welcome points', 'earns 50 points',
    'pays all selected helpers', 'without paying helpers', 'even without a reply', 'different students',
    'child sexual abuse and exploitation', 'one in-app appeal', 'original admin', 'support@joinclu.app',
  ]) assert.ok(terms.includes(phrase), phrase);
  assert.deepEqual(h.calls, []);
  await h.button('Email Clu support').onPress();
  assert.deepEqual(h.calls, [['openURL', 'mailto:support@joinclu.app?subject=Clu%20support']]);
});

test('reader shortcuts follow measured headings and respect reduced motion', () => {
  const h = harness('links', { variant: 'profile' });
  h.press('Privacy Policy');
  const section = nodes(h.modal()).find(n => n.props?.onLayout && text(n).startsWith('Deleting your account'));
  assert.ok(section);
  section.props.onLayout({ nativeEvent: { layout: { y: 204 } } });
  h.press('Jump to Deleting your account');
  assert.deepEqual(JSON.parse(JSON.stringify(h.scrolls.at(-1))), { y: 192, animated: false });
  h.press('Read Terms');
  h.button('Jump to Moderation and appeals');
  h.button('Jump to Points and payment');
  assert.deepEqual(h.calls, []);
});

test('the regulator link only opens on request and has a readable fallback', async () => {
  const h = harness('sign-in', {}, { mailAppAvailable: false });
  h.fill('student@example.com', 'private@example.test');
  h.press('Privacy Policy');
  assert.deepEqual(h.calls, []);
  await h.button('BC privacy complaint guide').onPress();
  h.render();
  const url = 'https://www.oipc.bc.ca/for-the-public/how-do-i-make-a-complaint/';
  assert.deepEqual(h.calls, [['openURL', url]]);
  const fallback = nodes(h.modal()).find(node =>
    node.type === 'Text' && node.props.selectable && node.props.accessibilityLiveRegion === 'polite');
  assert.ok(fallback, 'The fallback address must be selectable');
  assert.equal(text(fallback), `Couldn’t open your browser. Copy this address to read the guide. ${url}`);
  assert.doesNotMatch(text(h.modal()), /private@example\.test/);
  await h.button('BC records review guide').onPress();
  h.render();
  assert.deepEqual(h.calls.at(-1), ['openURL', 'https://www.oipc.bc.ca/for-the-public/how-do-i-request-a-review/']);
  assert.doesNotMatch(text(h.modal()), /make-a-complaint/);
});

function agreementHarness() {
  const data = new Map(), writes = [], reads = [];
  const env = { appEnvironment: 'production', supabaseUrl: 'https://owned.example' };
  const auth = { session: { user: { id: 'A' } }, signOut: async () => null };
  const storage = {
    async getItem(k) { reads.push(k); return data.get(k) ?? null; },
    async setItem(k, v) { writes.push([k, v]); data.set(k, v); },
  };
  let owner, slots, index;
  const jsx = (type, props, key) => ({ type, props, key });
  const hooks = {
    useState(value) { const s = slots[index++] ??= { value }; return [s.value, next => { s.value = next; }]; },
    useRef(value) { return slots[index++] ??= { current: value }; },
    useEffect(fn) { slots[index++] ??= { cleanup: fn() }; },
  };
  const mocks = {
    react: hooks, 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'expo-status-bar': { StatusBar: 'StatusBar' }, 'react-native': { ScrollView: 'ScrollView', Text: 'Text', View: 'View' },
    '@react-native-async-storage/async-storage': { default: storage }, '@/lib/env': { env },
    '@/content/legalDocuments': { COMMUNITY_RULES_VERSION: '2' },
    '@/context/AccountDeletionProvider': { DeleteAccountButton: 'Delete' }, '@/context/AuthContext': { useAuth: () => auth },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
    './LegalLinks': { default: 'Legal' }, './LoadingState': { LoadingState: 'Loading' },
    './ModerationShell': { moderationStyles: {}, ModerationButton: 'Button' },
  };
  const file = path.join(root, 'src/components/CommunityRulesGate.tsx');
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, { exports, require(name) { assert.ok(name in mocks, name); return mocks[name]; } });
  function render() {
    const node = exports.default({ children: 'Private content' });
    if (node.key !== owner) {
      slots?.forEach(s => s.cleanup?.());
      slots = [];
      owner = node.key;
    }
    index = 0;
    return typeof node.type === 'function' ? node.type(node.props) : node;
  }
  const press = label => nodes(render()).find(n => n.props?.title === label).props.onPress();
  const settle = async () => { await new Promise(setImmediate); return render(); };
  return { env, auth, data, storage, reads, writes, render, press, settle };
}

test('the agreement applies only to signed-in Production sessions outside recovery', () => {
  const h = agreementHarness();
  for (const mode of ['development', 'preview']) {
    h.env.appEnvironment = mode;
    assert.equal(text(h.render()), 'Private content');
  }
  h.env.appEnvironment = 'production';
  for (const flag of ['isPasswordRecovery', 'isRestoringSession', 'restorationError']) {
    h.auth[flag] = true;
    assert.equal(text(h.render()), 'Private content');
    h.auth[flag] = false;
  }
  h.auth.session = null;
  assert.equal(text(h.render()), 'Private content');
  assert.deepEqual(h.reads, []);
});

test('the exact version is required per account, including when switching mid-read', async () => {
  const h = agreementHarness();
  assert.equal(h.render().type, 'Loading');
  const first = await h.settle();
  assert.ok(nodes(first).some(n => n.type === 'Legal'));
  assert.ok(nodes(first).some(n => n.type === 'Delete'));
  h.press('Agree and continue');
  assert.equal(text(await h.settle()), 'Private content');
  assert.deepEqual(h.writes, [['campusclutch:https://owned.example:a:community-rules', '2']]);
  const read = h.storage.getItem;
  let release;
  h.storage.getItem = () => new Promise(resolve => { release = resolve; });
  h.auth.session.user.id = 'B';
  assert.equal(h.render().type, 'Loading');
  h.storage.getItem = read;
  h.data.set('campusclutch:https://owned.example:c:community-rules', '1');
  h.auth.session.user.id = 'C';
  assert.equal(h.render().type, 'Loading');
  release('2');
  assert.match(text(await h.settle()), /community rules/);
  h.auth.session.user.id = 'A';
  assert.equal(h.render().type, 'Loading');
  assert.equal(text(await h.settle()), 'Private content');
});

test('storage errors leave content gated, decline signs out without granting consent', async () => {
  const h = agreementHarness();
  h.storage.getItem = h.storage.setItem = async () => { throw Error('private error'); };
  let calls = 0;
  h.auth.signOut = async () => ++calls === 1 ? Error('private error') : null;
  h.render(); await h.settle();
  h.press('Agree and continue');
  assert.match(text(await h.settle()), /Couldn’t save/);
  h.press('Decline and sign out');
  assert.match(text(await h.settle()), /Couldn’t sign out/);
  h.press('Decline and sign out');
  await h.settle();
  assert.equal(calls, 2);
  assert.doesNotMatch(text(h.render()), /private error|Private content/);
  assert.deepEqual(h.writes, []);
});

test('acceptance in flight cannot authorize another account or write twice', async () => {
  const h = agreementHarness();
  let finish, writes = 0;
  h.storage.setItem = () => new Promise(resolve => { writes++; finish = resolve; });
  h.render(); await h.settle();
  h.press('Agree and continue');
  h.press('Agree and continue');
  assert.equal(writes, 1);
  assert.doesNotMatch(text(h.render()), /Private content/);
  h.auth.session.user.id = 'new-account';
  h.render();
  finish();
  assert.match(text(await h.settle()), /community rules/);
});
