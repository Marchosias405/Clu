/* global __dirname */
// Run the actual classmate component with controlled auth, focus and async responses.
const courseListFixture = require('./course-list-fixture.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const ts = require(path.join(root, 'node_modules/typescript'));
const A = 'a0000000-0000-4000-8000-000000000001';
const B = 'b0000000-0000-4000-8000-000000000002';
const C = 'c0000000-0000-4000-8000-000000000003';
const COURSE = 'd0000000-0000-4000-8000-000000000004';
const COURSE2 = 'd0000000-0000-4000-8000-000000000006';
const CHAT = 'e0000000-0000-4000-8000-000000000005';
const fall = { id: 'fall', startsOn: '2026-09-09', status: 'current' };
const ended = { ...fall, status: 'past' };
const spring = { id: 'spring', startsOn: '2027-01-05', status: 'upcoming' };
const springStart = courseListFixture.vancouverMidnight(spring.startsOn);
const compiled = ts.transpileModule(fs.readFileSync(path.join(root, 'src/app/courses/classmates.tsx'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText;
const classmate = (id, overrides = {}) => ({ profileId: id, displayName: 'Student ' + id[0], yearOfStudy: 2,
  major: 'Computing', campusDisplayName: 'Burnaby', sameCampus: true, sharedInterestCount: 1,
  sharedInterests: ['Music'], interests: ['Music', 'Astronomy'], canViewProfile: true, avatarPath: null, ...overrides });
const textOf = node => node == null || typeof node === 'boolean' ? ''
  : typeof node === 'string' || typeof node === 'number' ? String(node)
    : Array.isArray(node) ? node.map(textOf).join('') : textOf(node.props.children);
function nodes(node, output = []) {
  if (!node || typeof node !== 'object') return output;
  if (Array.isArray(node)) { node.forEach(item => nodes(item, output)); return output; }
  output.push(node); nodes(node.props.children, output); return output;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function harness(initial = {}) {
  let slots = [], focusEffects = new Set(), normalEffects = new Set(), effectQueue = [];
  let cursor = 0, dirty = true, focused = true, tree, currentKey;
  let userId = initial.userId === undefined ? A : initial.userId, routeId = initial.routeId ?? COURSE;
  const events = new Set(), calls = [], opens = [], sends = [], navigation = [], courseQueue = [], classmateQueue = [], avatarQueue = [];
  const state = { rows: [classmate(B)], completedProfile: true, currentCourse: true, isDiscoverable: true, ...initial };
  const equal = (left, right) => left?.length === right?.length && left.every((item, index) => Object.is(item, right[index]));
  const react = {
    Fragment: 'Fragment',
    createElement: (type, properties, ...children) => ({ type, props: { ...properties, children } }),
    useState(initialValue) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: typeof initialValue === 'function' ? initialValue() : initialValue };
      const slot = slots[index];
      return [slot.value, next => {
        const value = typeof next === 'function' ? next(slot.value) : next;
        if (!Object.is(value, slot.value)) { slot.value = value; dirty = true; }
      }];
    },
    useRef(value) { const index = cursor++; if (!slots[index]) slots[index] = { current: value }; return slots[index]; },
    useMemo(callback, deps) {
      const index = cursor++;
      if (!slots[index] || !equal(slots[index].deps, deps)) slots[index] = { value: callback(), deps };
      return slots[index].value;
    },
    useCallback(callback, deps) {
      const index = cursor++;
      if (!slots[index] || !equal(slots[index].deps, deps)) slots[index] = { callback, deps };
      return slots[index].callback;
    },
    useEffect(callback, deps) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { deps: null, cleanup: null };
      const slot = slots[index]; normalEffects.add(slot);
      if (!equal(slot.deps, deps)) effectQueue.push(() => { slot.cleanup?.(); slot.deps = deps; slot.cleanup = callback(); });
    },
  };
  function useFocusEffect(callback) {
    const index = cursor++;
    if (!slots[index]) slots[index] = { callback: null, cleanup: null };
    const slot = slots[index]; focusEffects.add(slot);
    if (slot.callback !== callback) effectQueue.push(() => { slot.cleanup?.(); slot.callback = callback; slot.cleanup = focused ? callback() : null; });
  }
  const AppState = { currentState: 'active', addEventListener: (_event, listener) => { events.add(listener); return { remove: () => events.delete(listener) }; } };
  // Simulate the signed-in session outside the route's React lifecycle.
  const introductions = new Map();
  const modules = {
    '@/lib/privateDrafts': { privateDrafts: { introductionsFor(owner, course) {
      const key = owner + ':' + course;
      if (!introductions.has(key)) introductions.set(key, new Map());
      return introductions.get(key);
    } } },
    '@/components/CoursePage': { default: 'View', __esModule: true },
    '@/components/SfuVerificationBadge': { SfuVerificationBadge: 'SfuVerificationBadge' },
    '@/components/LoadingState': require('./loading-test-mock.cjs'),
    react,
    'react-native': { AppState, KeyboardAvoidingView: 'KeyboardAvoidingView', Modal: 'Modal', Platform: { OS: 'android' }, TextInput: 'TextInput', ActivityIndicator: 'ActivityIndicator', Pressable: 'Pressable', View: 'View', Text: 'Text',
      Image: 'Image', ScrollView: 'ScrollView', StyleSheet: { create: value => value } },
    'expo-router': { useFocusEffect, useRouter: () => ({ push: value => { navigation.push(value); blur(); }, back: () => blur() }),
      useLocalSearchParams: () => ({ courseId: routeId }) },
    '@expo/vector-icons': { Ionicons: 'Ionicons', FontAwesome5: 'FontAwesome5' },
    '@/context/AuthContext': { useAuth: () => ({ user: userId ? { id: userId } : null }) },
    '@/context/SfuVerificationContext': { useSfuVerification: () => {
      const status = state.verificationStatus ?? (state.isVerified === false ? 'unverified' : 'verified');
      return { status, isVerified: status === 'verified' };
    } },
    '@/context/ProfileContext': { useProfile: () => ({ profile: userId ? { id: state.profileId ?? userId, isDiscoverable: state.isDiscoverable,
      onboardingCompletedAt: state.completedProfile ? '2026-01-01T00:00:00Z' : null } : null }) },
    '@/lib/messages': {
      findSentClassmateConversation: async (...args) => {
        calls.push(['sent', ...args]);
        if (state.lookupError) throw Error('unavailable');
        if (args.length === 3 && args[2] !== state.sentClientMessageId) return null;
        return state.sentChat ?? null;
      },
      startDirectConversation: (...args) => { const operation = deferred(); opens.push({ args, ...operation }); return operation.promise; },
      sendMessage: (...args) => { const operation = deferred(); sends.push({ args, ...operation }); return operation.promise; },
    },
    '@/lib/avatars': { getProfileAvatarSignedUrl: async avatarPath => { calls.push(['avatar', avatarPath]); return avatarQueue.length ? avatarQueue.shift().promise : null; } },
    '@/lib/courses': {
      getAcademicTerms: async () => [spring, state.break ? ended : fall],
      getMyCourses: async viewerId => { calls.push(['courses', viewerId]); return courseQueue.length ? courseQueue.shift().promise
        : [COURSE, COURSE2].map(id => ({ id, code: id === COURSE ? 'CMPT 125' : 'CMPT 225', title: 'Computing',
          membershipStatus: 'enrolled', status: 'active', term: !state.currentCourse ? spring : state.break ? ended : fall })); },
      getCourseClassmates: async id => { calls.push(['classmates', id, userId]); return classmateQueue.length ? classmateQueue.shift().promise : state.rows; },
    },
    '../../components/ScreenHeader': { default: 'ScreenHeader', __esModule: true },
  };
  const clock = courseListFixture(modules['@/lib/courses'], state.break ? springStart - 1_000 : undefined);
  modules['@/lib/courseList'] = clock.exports;
  const exports = {};
  vm.runInNewContext(compiled, { exports, crypto: require('node:crypto'), require: name => {
    if (!(name in modules)) throw Error('Unexpected import: ' + name); return modules[name];
  } });
  function reset() {
    for (const effect of [...focusEffects, ...normalEffects]) effect.cleanup?.();
    slots = []; focusEffects = new Set(); normalEffects = new Set(); effectQueue = [];
  }
  function render() {
    let iterations = 0;
    while (dirty) {
      assert.ok(++iterations < 100, 'Render should settle'); dirty = false;
      const outer = exports.default();
      if (currentKey !== outer.props.key) { reset(); currentKey = outer.props.key; }
      cursor = 0; tree = outer.type(outer.props);
      while (effectQueue.length) effectQueue.shift()();
    }
  }
  async function settle() { for (let i = 0; i < 6; i++) { render(); await new Promise(setImmediate); } render(); }
  function blur() { if (!focused) return; focused = false; for (const effect of focusEffects) { effect.cleanup?.(); effect.cleanup = null; } }
  function focus() { if (focused) return; focused = true; for (const effect of focusEffects) effect.cleanup = effect.callback(); render(); }
  function appState(value) { AppState.currentState = value; for (const listener of events) listener(value); render(); }
  function button(label) {
    const found = nodes(tree).find(node => node.type === 'Pressable' && textOf(node) === label);
    assert.ok(found, 'Missing button ' + label); return found;
  }
  function press(label) { const found = button(label); assert.ok(!found.props.disabled); found.props.onPress(); render(); }
  return { clock, settle, render, press, button, blur, focus, appState, state, calls, opens, sends, navigation, courseQueue, classmateQueue, avatarQueue,
    content: () => textOf(tree), allNodes: () => nodes(tree),
    reopenCourse() { reset(); focused = true; dirty = true; render(); },
    switchVerification: status => { state.verificationStatus = status; dirty = true; render(); },
    switchAccount: id => { userId = id; dirty = true; render(); },
    switchCourse: id => { routeId = id; dirty = true; render(); },
  };
}
let checks = 0;
const pass = name => { checks++; console.log('PASS ' + name); };
(async () => {
  {
    const app = harness({ rows: [classmate(B, { isSfuVerified: true }), classmate(C, { isSfuVerified: false }), classmate(A)] });
    await app.settle();
    const badges = app.allNodes().filter(node => node.type === 'SfuVerificationBadge');
    assert.deepEqual(badges.map(node => node.props.verified), [true, false]);
    assert.ok(badges.every(node => node.props.compact));
    app.press('View Profile');
    assert.equal(app.navigation[0].pathname, '/students/[id]');
    pass('Identified classmates display their own verification status and unknown status has no badge');
  }
  {
    const app = harness({ rows: [
      classmate(C), classmate(B, { avatarPath: 'missing-avatar' }), classmate(A, { sharedInterestCount: 2 }),
    ] });
    const pending = deferred();
    app.avatarQueue.push(pending); await app.settle();
    pending.reject(Error('Photo unavailable')); await app.settle();
    assert.match(app.content(), /Student a.*Student b.*Student c/s);
    assert.equal(app.allNodes().some(node => node.type === 'Image'), false);
    pass('A missing photo keeps classmates ordered by shared interests and then name');
  }
  for (const [isDiscoverable, canViewProfile, isVerified] of [[false, true, true], [true, false, true], [true, true, false]]) {
    const app = harness({ isDiscoverable, isVerified, rows: [classmate(B, { canViewProfile, isSfuVerified: true, avatarPath: 'private/face.jpg' })] });
    await app.settle();
    for (const field of ['Computing', '2nd year', 'Music', 'Astronomy']) assert.ok(app.content().includes(field), field);
    assert.doesNotMatch(app.content(), /Student b|View Profile|Burnaby/);
    assert.equal(app.allNodes().some(node => node.props.accessibilityLabel?.includes('Student b')), false);
    assert.equal(app.calls.some(call => call[0] === 'avatar'), false);
    assert.equal(app.allNodes().some(node => node.type === 'Image'), false);
    assert.equal(app.allNodes().some(node => node.type === 'SfuVerificationBadge'), false);
    assert.doesNotMatch(app.content(), /Safety options|Block student|Report student/i);
    assert.equal(app.allNodes().some(node => /safety options/i.test(node.props.accessibilityLabel)), false);
    if (isVerified) {
      assert.equal(app.button('Message').props.accessibilityLabel, 'Message classmate');
      app.press('Message'); await app.settle();
      assert.deepEqual(app.calls.at(-1), ['sent', A, B]);
      assert.equal(app.opens.length + app.navigation.length, 0);
      assert.match(app.content(), /Once you send a message/);
      assert.doesNotMatch(app.content(), /Student b|View Profile/);
    } else {
      assert.equal(app.allNodes().some(node => node.props.accessibilityLabel === 'Message classmate'), false);
      app.press('Check SFU verification');
      assert.equal(app.navigation[0], '/profile/verify-sfu');
      assert.equal(app.opens.length, 0);
    }
  }
  pass('Verified anonymous introductions stay private, and unverified classmates see verification');
  {
    const app = harness({ isDiscoverable: false, sentChat: CHAT });
    await app.settle(); app.press('Message'); await app.settle();
    assert.equal(app.opens.length, 0);
    assert.equal(app.navigation.length, 1);
    assert.equal(app.navigation[0].params.id, CHAT);
    pass('A previous outgoing message to this classmate reopens that exact DM without a second introduction');
  }
  {
    const app = harness({ isDiscoverable: false, lookupError: true });
    await app.settle(); app.press('Message'); await app.settle();
    assert.match(app.content(), /Unable to open this chat/);
    assert.equal(app.navigation.length + app.opens.length, 0);
    pass('A failed outbound check cannot fall back to opening an existing request thread');
  }
  async function introduction() {
    const app = harness({ isDiscoverable: false });
    await app.settle(); app.press('Message'); await app.settle();
    const input = () => app.allNodes().find(node => node.type === 'TextInput');
    const type = text => { input().props.onChangeText(text); app.render(); };
    return { app, input, type };
  }
  {
    const { app, type, input } = await introduction();
    for (const body of ['', '  \t\n', '\u200b\u200d', 'x'.repeat(4001)]) {
      type(body);
      const button = app.button('Send');
      assert.equal(button.props.disabled, true); button.props.onPress(); await app.settle();
      assert.equal(app.opens.length, 0);
    }
    type('Hi 👋');
    const stale = app.button('Send').props.onPress;
    app.press('Cancel'); stale(); await app.settle();
    assert.equal(input(), undefined);
    assert.equal(app.opens.length + app.navigation.length + app.sends.length, 0);
    app.press('Message'); await app.settle();
    assert.equal(input().props.value, '');
    assert.equal(input().props.editable, true);
    pass('Empty, invisible, oversized and cancelled introductions never open or create a thread');
  }
  {
    const { app, type, input } = await introduction();
    type('Hello\u0000');
    const send = app.button('Send');
    assert.equal(send.props.disabled, true);
    send.props.onPress(); await app.settle();
    assert.equal(app.opens.length + app.sends.length, 0);
    assert.equal(input().props.editable, true);
    assert.match(app.content(), /unsupported character/);
    type('Hello');
    assert.doesNotMatch(app.content(), /unsupported character/);
    app.press('Send'); await app.settle();
    app.opens[0].resolve(CHAT); await app.settle();
    assert.equal(app.sends.length, 1);
    assert.equal(app.sends[0].args[1].body, 'Hello');
    app.sends[0].resolve({}); await app.settle();
    assert.equal(app.navigation[0].params.id, CHAT);
    pass('A NUL in a first message stays editable until corrected and sends only the corrected text');
  }
  {
    const { app, type } = await introduction();
    type('Hi');
    app.state.rows = [classmate(B, { profileId: null, displayName: 'Classmate', canViewProfile: false })];
    app.press('Send'); await app.settle();
    assert.equal(app.opens.length + app.navigation.length + app.sends.length, 0);
    assert.match(app.content(), /no longer available/);
    pass('A recipient who stopped sharing before Send cannot be contacted from a stale card');
  }
  {
    const { app, type, input } = await introduction();
    type('  Hi 👋  ');
    const send = app.button('Send').props.onPress;
    send(); send(); await app.settle();
    assert.equal(app.opens.length, 1);
    assert.deepEqual(app.opens[0].args, [A, B]);
    app.opens[0].resolve(CHAT); await app.settle();
    assert.equal(app.navigation.length, 0);
    assert.equal(app.sends.length, 1);
    const [actor, saved] = app.sends[0].args;
    assert.equal(actor, A); assert.equal(saved.conversationId, CHAT); assert.equal(saved.body, 'Hi 👋');
    app.sends[0].reject(Error('Student b')); await app.settle();
    assert.equal(app.navigation.length, 0);
    assert.doesNotMatch(app.content(), /Student b|View Profile/);
    assert.equal(input().props.editable, false);
    app.press('Retry'); await app.settle();
    app.opens[1].resolve(CHAT); await app.settle();
    assert.deepEqual(app.sends[1].args, app.sends[0].args);
    app.sends[1].resolve({}); await app.settle();
    assert.equal(app.navigation.length, 1); assert.equal(app.navigation[0].params.id, CHAT);
    pass('A hidden viewer enters a reused DM only after a confirmed text, even across retry or double tap');
  }
  async function dispatchedIntroduction() {
    const draft = await introduction();
    const { app, type } = draft;
    type('  Hello  '); app.press('Send'); await app.settle();
    app.opens[0].resolve(CHAT); await app.settle();
    assert.equal(app.sends.length, 1);
    return draft;
  }
  for (const delivered of [true, false]) {
    const { app } = await dispatchedIntroduction();
    const { clientMessageId } = app.sends[0].args[1];
    app.sends[0].reject(Error('lost acknowledgement')); await app.settle();
    app.state.rows = [];
    app.state.sentChat = CHAT;
    app.state.sentClientMessageId = delivered ? clientMessageId : 'different-message';
    const prior = app.calls.length;
    app.press('Retry'); await app.settle();
    assert.deepEqual(app.calls[prior], ['sent', A, B, clientMessageId]);
    assert.equal(app.opens.length, 1);
    assert.equal(app.sends.length, 1);
    if (delivered) {
      assert.equal(app.calls.length, prior + 1);
      assert.equal(app.navigation[0].params.id, CHAT);
      app.state.rows = [classmate(B)];
      app.reopenCourse(); await app.settle();
      app.press('Message'); await app.settle();
      assert.deepEqual(app.calls.at(-1), ['sent', A, B]);
    } else {
      assert.deepEqual(app.calls[prior + 1], ['classmates', COURSE, A]);
      assert.equal(app.navigation.length, 0);
      assert.match(app.content(), /no longer available/);
    }
    pass(delivered
      ? 'Retry confirms the exact delivery and clears the attempt after the recipient leaves'
      : 'An unrelated receipt cannot resend or open a chat after the recipient leaves');
  }
  {
    const { app } = await dispatchedIntroduction();
    app.sends[0].reject(Error('lost acknowledgement')); await app.settle();
    const lookup = deferred();
    app.state.sentClientMessageId = app.sends[0].args[1].clientMessageId;
    app.state.sentChat = lookup.promise;
    app.press('Retry'); await app.settle();
    app.switchAccount(C); await app.settle();
    lookup.resolve(CHAT); await app.settle();
    assert.equal(app.navigation.length, 0);
    assert.equal(app.opens.length, 1);
    assert.equal(app.sends.length, 1);
    pass('A late Retry receipt never opens a chat in another account');
  }
  async function backgroundSend() {
    const draft = await dispatchedIntroduction();
    const { app, input } = draft;
    app.appState('background'); await app.settle();
    assert.equal(input(), undefined);
    return draft;
  }
  for (const receipt of ['unrelated', 'matching']) {
    const { app, input } = await dispatchedIntroduction();
    const { clientMessageId } = app.sends[0].args[1];
    assert.ok(clientMessageId);
    app.blur();
    if (receipt === 'matching') {
      app.sends[0].reject(Error('lost acknowledgement')); await app.settle();
    }
    app.state.isDiscoverable = true;
    app.state.sentChat = CHAT;
    app.state.sentClientMessageId = receipt === 'matching' ? clientMessageId : 'another-outbound-id';
    app.reopenCourse(); await app.settle();
    assert.match(app.content(), /Student b/);
    app.press('Message'); await app.settle();
    assert.deepEqual(app.calls.at(-1), ['sent', A, B, clientMessageId]);
    assert.equal(app.opens.length, 1);
    assert.equal(app.sends.length, 1);
    if (receipt === 'unrelated') {
      app.sends[0].reject(Error('late failure')); await app.settle();
      assert.equal(app.navigation.length, 0);
      assert.equal(input().props.value, 'Hello');
      assert.equal(input().props.editable, false);
      app.press('Retry'); await app.settle();
      app.opens[1].resolve(CHAT); await app.settle();
      assert.deepEqual(app.sends[1].args, app.sends[0].args);
      assert.equal(app.navigation.length, 0);
      app.sends[1].resolve({}); await app.settle();
    }
    assert.equal(app.navigation.length, 1);
    assert.equal(app.navigation[0].params.id, CHAT);
    const previousOpens = app.opens.length;
    app.reopenCourse(); await app.settle();
    app.press('Message'); await app.settle();
    assert.equal(app.opens.length, previousOpens + 1);
    app.opens[previousOpens].resolve(CHAT); await app.settle();
    assert.equal(app.navigation.length, 2);
    assert.equal(app.sends.length, receipt === 'matching' ? 1 : 2);
    pass(receipt === 'matching'
      ? 'Enabling sharing confirms the exact introduction after a lost acknowledgement without resending'
      : 'Enabling sharing keeps the original introduction retry despite a different outgoing message');
  }
  for (const transition of ['verification recovery', 'course re-entry']) {
    const { app, input } = await dispatchedIntroduction();
    if (transition === 'verification recovery') {
      app.switchVerification('error'); await app.settle();
      assert.equal(input(), undefined);
      assert.doesNotMatch(app.content(), /Hello|Student b|View Profile/);
      app.switchVerification('verified'); await app.settle();
    } else {
      app.appState('background'); await app.settle();
      app.appState('active'); await app.settle();
      app.reopenCourse(); await app.settle();
    }
    assert.equal(input(), undefined);
    assert.doesNotMatch(app.content(), /Hello|Student b|View Profile/);
    app.press('Message'); await app.settle();
    assert.equal(input().props.value, 'Hello');
    assert.equal(input().props.editable, false);
    app.press('Retry'); await app.settle();
    app.opens[1].resolve(CHAT); await app.settle();
    assert.deepEqual(app.sends[1].args, app.sends[0].args);
    app.sends[0].resolve({}); await app.settle();
    assert.equal(app.navigation.length, 0);
    app.sends[1].resolve({}); await app.settle();
    assert.equal(app.navigation.length, 1);
    assert.equal(app.navigation[0].params.id, CHAT);
    pass('A dispatched retry keeps its ID and ignores stale navigation across ' + transition);
  }
  {
    const { app, type, input } = await introduction();
    type('Never sent');
    app.reopenCourse(); await app.settle();
    app.press('Message'); await app.settle();
    assert.equal(input().props.value, '');
    assert.equal(input().props.editable, true);
    pass('Reopening a course discards text that was never sent');
  }
  for (const cancelAndReopen of [false, true]) {
    const { app, input } = await backgroundSend();
    app.appState('active'); await app.settle();
    assert.equal(input(), undefined);
    app.press('Message'); await app.settle();
    if (cancelAndReopen) {
      app.press('Cancel'); await app.settle();
      assert.equal(input(), undefined);
      assert.equal(app.navigation.length, 0);
      app.press('Message'); await app.settle();
    }
    assert.equal(input().props.value, 'Hello');
    assert.equal(input().props.editable, false);
    app.press('Retry'); await app.settle();
    app.opens[1].resolve(CHAT); await app.settle();
    assert.deepEqual(app.sends[1].args, app.sends[0].args);
    app.sends[0].resolve({}); await app.settle();
    assert.equal(app.navigation.length, 0);
    assert.equal(app.button('Sending…').props.disabled, true);
    app.sends[1].resolve({}); await app.settle();
    assert.equal(app.navigation.length, 1);
    assert.equal(app.navigation[0].params.id, CHAT);
    pass(cancelAndReopen
      ? 'Closing and reopening a pending introduction preserves the original outbound ID and text'
      : 'A foreground retry uses the same outbound ID and text even if the original send finishes late');
  }
  {
    const { app, input } = await backgroundSend();
    app.sends[0].reject(Error('lost acknowledgement')); await app.settle();
    app.state.sentChat = CHAT;
    app.state.sentClientMessageId = app.sends[0].args[1].clientMessageId;
    app.appState('active'); await app.settle();
    assert.equal(app.navigation.length, 0);
    app.press('Message'); await app.settle();
    assert.deepEqual(app.calls.at(-1), ['sent', A, B, app.state.sentClientMessageId]);
    assert.equal(app.navigation[0].params.id, CHAT);
    assert.equal(app.sends.length, 1);
    assert.equal(input(), undefined);
    pass('An already committed introduction reopens the chat without a repeat send after resume');
  }
  for (const change of ['peer', 'account', 'course']) {
    const { app, input } = await backgroundSend();
    if (change === 'peer') app.state.rows = [classmate(C)];
    if (change === 'account') app.switchAccount(C);
    if (change === 'course') app.switchCourse(COURSE2);
    app.appState('active'); await app.settle();
    app.press('Message'); await app.settle();
    app.sends[0].reject(Error('old send')); await app.settle();
    assert.equal(input().props.value, '');
    assert.equal(input().props.editable, true);
    assert.equal(app.navigation.length, 0);
    pass('No unconfirmed message crosses a change of ' + change);
  }
  for (const transition of ['blur', 'background', 'account', 'course', 'verification']) {
    const { app, type, input } = await introduction();
    type('Hello'); app.press('Send'); await app.settle();
    if (transition === 'blur') app.blur();
    if (transition === 'background') app.appState('background');
    if (transition === 'account') app.switchAccount(C);
    if (transition === 'course') app.switchCourse(COURSE2);
    if (transition === 'verification') {
      app.switchVerification('error'); await app.settle();
      app.switchVerification('verified'); await app.settle();
      app.press('Message'); await app.settle();
      assert.equal(input().props.value, '');
      assert.equal(input().props.editable, true);
    }
    app.opens[0].resolve(CHAT); await app.settle();
    assert.equal(app.sends.length + app.navigation.length, 0);
    pass('A pending classmate introduction is invalidated after ' + transition);
  }

  for (const isVerified of [true, false]) {
    const app = harness({ isVerified, rows: [classmate(B, {
      profileId: null, canViewProfile: false, interests: [], sharedInterests: [], sharedInterestCount: 0,
    })] });
    await app.settle();
    assert.match(app.content(), /Classmate.*Computing, 2nd year.*Enrolled in this course with you/s);
    assert.doesNotMatch(app.content(), /Student b|No interests|View Profile|Your profile is hidden|Burnaby/);
    assert.equal(app.allNodes().some(node => node.props.accessibilityLabel === 'Message classmate'), false);
    const note = app.allNodes().find(node => node.type === 'View' && textOf(node) === 'Enrolled in this course with you');
    assert.ok(note.props.style.some(style => style.marginBottom === 18));
  }
  pass('Hidden student cards show major and year with room below the enrollment note and no contact actions');
  for (const [isDiscoverable, canViewProfile, isVerified] of [[false, true, true], [true, false, true], [true, true, false]]) {
    const app = harness({ break: true, isDiscoverable, isVerified, rows: [classmate(B, { canViewProfile, avatarPath: 'private/face.jpg' })] });
    await app.settle();
    assert.match(app.content(), /Computing/);
    assert.doesNotMatch(app.content(), /Student b|View Profile|Message|Block student|Report student/);
    assert.equal(app.calls.some(call => call[0] === 'avatar'), false);
  }
  pass('Anonymous previews during the break cannot open profiles or initiate messages');
  {
    const app = harness({ break: true });
    await app.settle();
    assert.match(app.content(), /Student b/);
    assert.deepEqual(app.calls[0], ['courses', A]);
    app.press('Message');
    const refetch = deferred();
    app.courseQueue.push(refetch);
    app.clock.tick(springStart); await app.settle();
    assert.doesNotMatch(app.content(), /Student b|View Profile/);
    app.opens[0].resolve(CHAT);
    refetch.resolve([{ id: COURSE, code: 'CMPT 125', term: ended, status: 'active', membershipStatus: 'enrolled' }]);
    await app.settle();
    assert.match(app.content(), /not available/);
    assert.equal(app.navigation.length, 0);
    assert.equal(app.calls.filter(call => call[0] === 'classmates').length, 1);
    app.blur(); assert.equal(app.clock.subscriptions(), 0);
    pass('A shared roster works through the break and clears at Vancouver midnight before the next response');
  }
  {
    const app = harness({ break: true }); await app.settle();
    app.appState('background'); await app.settle();
    assert.equal(app.clock.subscriptions(), 0);
    assert.doesNotMatch(app.content(), /Student b|View Profile/);
    const reads = app.calls.length;
    app.clock.tick(springStart); await app.settle();
    assert.equal(app.calls.length, reads);
    app.appState('active'); await app.settle();
    assert.match(app.content(), /not available/);
    assert.equal(app.calls.filter(call => call[0] === 'classmates').length, 1);
    pass('After sleeping across the term boundary, a stale roster never reappears');
  }
  {
    const app = harness({ break: true }), pending = deferred();
    app.classmateQueue.push(pending); await app.settle();
    pending.reject({ message: 'Classmate discovery is unavailable for this course.' }); await app.settle();
    assert.match(app.content(), /final exam day/);
    assert.match(app.content(), /rejoining/);
    assert.doesNotMatch(app.content(), /Try Again|Student b|View Profile|Message/);
    pass('Late membership denials explain the cutoff without suggesting a retry');
  }
  {
    const app = harness({ break: true }), pending = deferred();
    app.classmateQueue.push(pending); await app.settle();
    pending.reject(Error('private network detail')); await app.settle();
    assert.doesNotMatch(app.content(), /private network detail|final exam day/);
    app.press('Try Again'); await app.settle();
    assert.match(app.content(), /Student b/);
    pass('Network failures during the break can still be retried');
  }
  {
    const app = harness(); app.render();
    assert.equal(app.allNodes().find(node => node.type === 'LoadingSkeleton')?.props.variant, 'people');
    await app.settle();
    assert.equal(app.allNodes().filter(node => node.type === 'LoadingSkeleton').length, 0);
    const handler = app.button('Message').props.onPress;
    handler(); handler(); await app.settle();
    assert.equal(app.opens.length, 1); assert.deepEqual(app.opens[0].args, [A, B]);
    assert.equal(app.navigation.length, 0);
    app.opens[0].resolve(CHAT); await app.settle();
    assert.equal(app.navigation.length, 1);
    assert.equal(app.navigation[0].pathname, '/messages/[id]'); assert.equal(app.navigation[0].params.id, CHAT);
    pass('Message starts one direct conversation and navigates directly to its server ID');
  }
  {
    const app = harness(); await app.settle();
    for (const node of app.allNodes().filter(item => item.type === 'Pressable')) {
      assert.ok(!nodes(node.props.children).some(item => item.type === 'Pressable'), 'No nested Pressable may trigger a second route');
    }
    app.press('View Profile'); await app.settle();
    assert.equal(app.navigation.length, 1); assert.equal(app.navigation[0].pathname, '/students/[id]');
    assert.equal(app.navigation[0].params.id, B); assert.equal(app.opens.length, 0);
    pass('View Profile has its own action and neither action is nested in another press target');
  }
  {
    const app = harness(); await app.settle(); app.press('Message');
    app.opens[0].reject(Error('private server detail')); await app.settle();
    assert.ok(!app.content().includes('private server detail')); assert.ok(app.content().includes('Unable to open this chat'));
    app.press('Retry Message'); assert.equal(app.opens.length, 2);
    app.opens[1].resolve(CHAT); await app.settle(); assert.equal(app.navigation.length, 1);
    pass('A failed chat start exposes safe retry without losing the classmate card');
  }
  for (const transition of ['blur', 'background', 'account', 'course']) {
    const app = harness(); await app.settle(); app.press('Message');
    if (transition === 'blur') app.blur();
    if (transition === 'background') app.appState('background');
    if (transition === 'account') app.switchAccount(C);
    if (transition === 'course') app.switchCourse(COURSE2);
    app.opens[0].resolve(CHAT); await app.settle(); assert.equal(app.navigation.length, 0);
    if (transition === 'blur') { app.focus(); await app.settle(); assert.equal(app.button('Message').props.disabled, false); }
    if (transition === 'background') { const count = app.calls.length; app.appState('active'); await app.settle();
      assert.ok(app.calls.length > count); assert.equal(app.button('Message').props.disabled, false); }
    pass('Pending chat navigation is discarded after ' + transition);
  }
  for (const transition of ['blur', 'background']) {
    const app = harness(); await app.settle(); app.press('Message');
    if (transition === 'blur') { app.blur(); app.focus(); }
    else { app.appState('background'); app.appState('active'); }
    await app.settle(); app.press('Message'); assert.equal(app.opens.length, 2);
    app.opens[0].resolve(CHAT); await app.settle(); assert.equal(app.navigation.length, 0);
    const openingButton = app.button('Opening chat…'); assert.equal(openingButton.props.disabled, true);
    openingButton.props.onPress(); await app.settle(); assert.equal(app.opens.length, 2);
    app.opens[1].resolve(CHAT); await app.settle(); assert.equal(app.navigation.length, 1);
    pass('A hung chat start is released after ' + transition + ' and cannot release the next operation lock');
  }
  {
    const app = harness(); await app.settle(); const handler = app.button('Message').props.onPress;
    app.blur(); handler(); app.focus(); await app.settle(); app.appState('background'); handler();
    assert.equal(app.opens.length, 0); pass('Handlers cannot start chats while the screen is blurred or backgrounded');
  }
  {
    const app = harness({ rows: [classmate(A)] }); await app.settle();
    assert.ok(!app.content().includes('Message')); app.press('View Profile');
    assert.equal(app.navigation[0].params.id, A); assert.equal(app.opens.length, 0);
    pass('Self cards retain View Profile but omit Message');
  }
  for (const initial of [{ completedProfile: false }, { profileId: C }]) {
    const app = harness(initial); await app.settle();
    assert.equal(app.button('Message').props.disabled, true); app.button('Message').props.onPress(); await app.settle();
    assert.equal(app.opens.length, 0);
  }
  pass('Incomplete or mismatched viewer profiles cannot start a chat');
  {
    const app = harness({ userId: null }); await app.settle();
    assert.equal(app.calls.length, 0); assert.ok(app.content().includes('Sign in'));
    const oldCourse = harness({ currentCourse: false }); await oldCourse.settle();
    assert.ok(oldCourse.content().includes('not available')); assert.ok(!oldCourse.calls.some(item => item[0] === 'classmates'));
    pass('Signed-out and unavailable-course screens cannot expose classmate actions');
  }
  for (const transition of ['account', 'course', 'blur', 'background']) {
    const app = harness(), pending = deferred(); app.classmateQueue.push(pending); await app.settle();
    app.state.rows = [classmate(C)];
    if (transition === 'account') app.switchAccount(C);
    if (transition === 'course') app.switchCourse(COURSE2);
    if (transition === 'blur') { app.blur(); app.focus(); }
    if (transition === 'background') { app.appState('background'); app.appState('active'); }
    await app.settle(); pending.resolve([classmate(B, { displayName: 'Stale private card' })]); await app.settle();
    assert.ok(!app.content().includes('Stale private card')); assert.ok(app.content().includes('Student c'));
    pass('Old classmate loads cannot replace current data after ' + transition);
  }
  {
    const app = harness(), pending = deferred(); app.courseQueue.push(pending); await app.settle();
    app.switchAccount(C); await app.settle();
    const reads = app.calls.filter(item => item[0] === 'classmates').length;
    pending.resolve([{ id: COURSE, code: 'OLD', title: 'Old account course', term: fall, status: 'active', membershipStatus: 'enrolled' }]); await app.settle();
    assert.equal(app.calls.filter(item => item[0] === 'classmates').length, reads);
    assert.ok(!app.content().includes('Old account')); pass('Stale course loads stop before launching classmate requests');
  }
  {
    const app = harness({ rows: [classmate(B, { avatarPath: 'old-private-avatar' })] }), pending = deferred();
    app.avatarQueue.push(pending); await app.settle();
    app.state.rows = [classmate(C)]; app.switchAccount(C); await app.settle();
    pending.resolve('https://example.invalid/old-private-avatar'); await app.settle();
    assert.ok(!app.content().includes('Student b'));
    assert.ok(!app.allNodes().some(node => node.type === 'Image'));
    pass('Late signed-avatar loads cannot restore a previous account card');
  }
  {
    const app = harness(), pending = deferred(); app.classmateQueue.push(pending); await app.settle();
    app.switchCourse(COURSE2); await app.settle(); pending.reject(Error('private old load error')); await app.settle();
    assert.ok(app.content().includes('CMPT 225')); assert.ok(!app.content().includes('Unable to load classmates'));
    pass('Stale failures cannot replace a new course with an error screen');
  }
  {
    const app = harness(); await app.settle();
    const pending = deferred(); app.classmateQueue.push(pending); app.blur(); app.focus(); await app.settle();
    assert.doesNotMatch(app.content(), /Student b|View Profile/);
    assert.equal(app.allNodes().find(node => node.type === 'LoadingSkeleton')?.props.variant, 'people');
    pending.resolve([]); await app.settle();
    assert.ok(app.content().includes('No classmates found'));
    assert.equal(app.allNodes().filter(node => node.type === 'LoadingSkeleton' || node.type === 'LoadingNotice').length, 0);
    pass('Returning to the roster clears previously visible identities while permissions are rechecked');
  }
  console.log('Classmate messaging entry checks passed: ' + checks + '.');
})().catch(error => { console.error(error); process.exitCode = 1; });
