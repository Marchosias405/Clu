/* global __dirname */
// Run the real contact card and offer integration through account/focus/network transitions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const ts = require(path.join(root, 'node_modules/typescript'));
const A = 'a0000000-0000-4000-8000-000000000001';
const B = 'b0000000-0000-4000-8000-000000000002';
const C = 'c0000000-0000-4000-8000-000000000003';
const REQUEST = 'd0000000-0000-4000-8000-000000000004';
const CHAT = 'e0000000-0000-4000-8000-000000000005';
const SAM_OFFER = 'f0000000-0000-4000-8000-000000000006';
const KAI_OFFER = 'f0000000-0000-4000-8000-000000000007';
const files = { details: 'src/app/requests/[id].tsx', contact: 'src/components/RequestContact.tsx', offers: 'src/components/RequestOffers.tsx', rating: 'src/components/RatingSummary.tsx',
  ratingForm: 'src/components/RequestRating.tsx', panel: 'src/components/RequestOfferPanel.tsx', requests: 'src/lib/requests.ts',
  report: 'src/app/safety/report.tsx', profile: 'src/app/messages/profile/[id].tsx', ui: 'src/lib/groupMessagingUi.ts' };
const compiled = Object.fromEntries(Object.entries(files).map(([kind, file]) => [kind, ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText]));
const ui = {};
vm.runInNewContext(compiled.ui, { exports: ui });
const clock = { serverNow: () => Date.parse('2027-01-05T20:00:00Z') };
const requests = {};
vm.runInNewContext(compiled.requests, { exports: requests, require: name => {
  if (name === './serverClock') return clock;
  assert.ok(['./supabase', './profiles', './points', './offers'].includes(name), 'Unexpected requests import: ' + name);
  return {};
} });
const team = { id: REQUEST, ownerId: B, offerRound: 1, status: 'accepted', selectedHelperCount: 1,
  teamRevision: 1, points: 30, deadlineAt: '2027-01-06T20:00:00Z' };
const sam = { id: SAM_OFFER, request_id: REQUEST, offering_user_id: A, status: 'pending',
  offer_round: 1, request_offer_round: 1, request_status: 'accepted', request_points: 30, request_deadline_at: team.deadlineAt,
  helper_display_name: 'Sam Lee', helper_major: 'Computing', helper_year: 2, message: 'I can make it at noon' };
const kai = { ...sam, id: KAI_OFFER, offering_user_id: C, status: 'accepted', helper_display_name: 'Kai Wu', message: null };
const identity = id => ({ profileId: id, displayName: 'Student ' + id[0], major: 'Computing', yearOfStudy: 2, campusDisplayName: 'Burnaby' });
const textOf = node => node == null || typeof node === 'boolean' ? ''
  : typeof node === 'string' || typeof node === 'number' ? String(node)
    : Array.isArray(node) ? node.map(textOf).join('') : textOf(node.props.children);
function nodes(node, output = []) {
  if (!node || typeof node !== 'object') return output;
  if (Array.isArray(node)) { node.forEach(item => nodes(item, output)); return output; }
  output.push(node); nodes(node.props.children, output); return output;
}
function harness(kind = 'contact', options = {}) {
  let slots = [], focusEffects = new Set(), normalEffects = new Set(), effectQueue = [];
  let cursor = 0, dirty = true, focused = true, tree, currentKey, userId = options.userId ?? A;
  const events = new Set(), reads = [], opens = [], navigation = [], prompts = [], writes = [];
  const props = kind === 'contact' ? { requestId: REQUEST, profileId: B, role: 'poster', revision: '1:open', ...options.props }
    : { requestId: REQUEST, request: { id: REQUEST, ownerId: B, offerRound: 1, status: 'open', points: 10, deadlineAt: '2099-01-01T00:00:00Z' }, ...options.props };
  const rows = options.rows ?? [];
  const equal = (left, right) => left?.length === right?.length && left.every((item, index) => Object.is(item, right[index]));
  const react = {
    createElement(type, properties, ...children) {
      // Remount the revision-keyed list without resetting the outer draft.
      if (kind === 'offers' && type?.name === 'OfferList' && currentKey !== properties.key) {
        for (const slot of slots.splice(cursor)) {
          if (focusEffects.delete(slot) || normalEffects.delete(slot)) slot.cleanup?.();
        }
        currentKey = properties.key;
      }
      const element = { type, props: { ...properties, children } };
      // Execute the real panel, sheet and buttons. Contact and rating props are checked separately.
      return kind === 'offers' && typeof type === 'function' ? type(element.props) : element;
    },
    useState(initial) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: typeof initial === 'function' ? initial() : initial };
      const slot = slots[index];
      return [slot.value, next => {
        const value = typeof next === 'function' ? next(slot.value) : next;
        if (!Object.is(value, slot.value)) { slot.value = value; dirty = true; }
      }];
    },
    useRef(initial) { const index = cursor++; if (!slots[index]) slots[index] = { current: initial }; return slots[index]; },
    useMemo(make, deps) {
      const index = cursor++;
      if (!slots[index] || !equal(slots[index].deps, deps)) slots[index] = { value: make(), deps };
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
  const pending = (list, args) => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    list.push({ args, resolve, reject }); return promise;
  };
  const modules = {
    '../lib/serverClock': clock,
    '../lib/requests': requests,
    '@/context/ConfirmationProvider': { useConfirmation: () => (title, message, cancel, action) =>
      prompts.push({ title, message, cancel, action }) },
    '@/components/RequestLayout': { __esModule: true, default: "View" },
    react,
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 16 }) },
    'react-native': { AppState, ActivityIndicator: 'ActivityIndicator', Pressable: 'Pressable', View: 'View', Text: 'Text', TextInput: 'TextInput',
      Platform: { OS: options.platform ?? 'android' }, Modal: 'Modal', KeyboardAvoidingView: 'KeyboardAvoidingView', ScrollView: 'ScrollView',
      useWindowDimensions: () => ({ width: 390, fontScale: 1 }),
      StyleSheet: { create: value => value } },
    'expo-router': { useFocusEffect, useRouter: () => ({ push: value => { navigation.push(value); blur(); } }),
      useLocalSearchParams: () => options.params ?? { id: CHAT }, Redirect: 'Redirect' },
    '@expo/vector-icons': { Ionicons: 'Ionicons' },
    '../../../components/ScreenHeader': { default: 'ScreenHeader', __esModule: true },
    '../../../constants/actionStyles': { actionButton: {}, actionButtonText: {} },
    '../../../context/AuthContext': { useAuth: () => ({ user: { id: userId } }) },
    '../../../context/SfuVerificationContext': { useSfuVerification: () => ({ isVerified: !!options.verified }) },
    '../../../lib/groupMessagingUi': ui,
    '../../../lib/messageThread': { isConversationId: id => id === CHAT },
    '../../../lib/messages': { loadConversationSummary: (...args) => pending(opens, args) },
    '../../../lib/requestContacts': { loadRequestChatContact: (...args) => pending(reads, args) },
    '../context/AuthContext': { useAuth: () => ({ user: userId ? { id: userId } : null }) },
    '../context/RequestsContext': { useRequests: () => ({ invalidate() {} }) },
    '../lib/requestContacts': { loadRequestContact: (...args) => pending(reads, args), startRequestContactConversation: (...args) => pending(opens, args) },
    '../lib/offers': {
      loadOfferPage: options.loadOffers ?? (async () => ({ items: [...rows], hasMore: false, nextOffset: rows.length })),
      offerError: () => 'Unable to load offers',
      changeRequestTeam: (...args) => pending(writes, ['team', ...args]),
      submitOffer: (...args) => pending(writes, ['submit', ...args]),
      decideOffer: (...args) => pending(writes, ['decide', ...args]),
      renewOffer: (...args) => pending(writes, ['renew', ...args]),
    },
    './RequestContact': { default: 'RequestContact', __esModule: true },
    './SfuVerificationBadge': { SfuVerificationBadge: 'SfuVerificationBadge' },
    './RatingSummary': { default: 'RatingSummary', __esModule: true },
    '@/components/LoadingState': { LoadingSkeleton: 'LoadingSkeleton', LoadingNotice: 'LoadingNotice' },
    '../lib/ratings': {
      loadProfileRatingSummary: (...args) => pending(reads, args),
      loadRequestRatingPage: (...args) => pending(reads, args),
      submitRequestRating: (...args) => pending(writes, args),
      ratingError: error => error.message,
    },
  };
  if (kind === 'details') {
    for (const name of ['ScreenHeader', 'RequestOffers', 'ReopenRequest', 'RequestCompletion', 'RequestRating', 'RequestConversation', 'RequestMascot', 'RequestLandscape']) {
      modules['../../components/' + name] = name;
    }
    modules['../../context/AuthContext'] = modules['../context/AuthContext'];
    modules['../../context/RequestsContext'] = modules['../context/RequestsContext'];
    modules['../../lib/useDirectAdmin'] = { useDirectAdmin: () => ({ allowed: false }) };
    modules['../../lib/serverClock'] = clock;
    modules['../../lib/offers'] = modules['../lib/offers'];
    modules['../../lib/requests'] = { loadRequest: (...args) => pending(reads, args), requestError: error => error.message };
  }
  if (kind === 'report') {
    for (const name of ['components/ScreenHeader', 'constants/actionStyles', 'context/AuthContext', 'lib/groupMessagingUi', 'lib/messages']) {
      modules['../../' + name] = modules['../../../' + name];
    }
    modules['react-native'].Keyboard = { dismiss() {} };
    modules['../../components/ModerationRegion'] = { default: 'View', __esModule: true };
    modules['../../lib/profiles'] = { getProfileById: (...args) => pending(reads, args) };
    modules['../../lib/requests'] = requests;
    modules['../../lib/studentBlocks'] = {};
    modules['../../lib/safetyReports'] = { REPORT_REASONS: [], isReportTargetType: value => value === 'student', validateReportFields: () => null };
    modules['../../lib/reportDraft'] = { createReportDraftModel: args => {
      const state = { restored: true, reason: 'spam', details: '' };
      return { getState: () => state, subscribe: () => () => {}, restore() {}, setActive() {}, dispose() {}, submit: () => writes.push(args) };
    } };
  }
  function load(source) {
    const exports = {};
    vm.runInNewContext(compiled[source], { exports, require: name => {
      if (!(name in modules)) throw Error('Unexpected import: ' + name); return modules[name];
    }, setInterval: options.setInterval ?? (() => 1), clearInterval() {} });
    return exports;
  }
  if (kind === 'offers') modules['./RequestOfferPanel'] = load('panel');
  const exports = load(kind);
  function reset() {
    for (const effect of [...focusEffects, ...normalEffects]) effect.cleanup?.();
    slots = []; focusEffects = new Set(); normalEffects = new Set(); effectQueue = [];
  }
  function render() {
    let iterations = 0;
    while (dirty) {
      assert.ok(++iterations < 100, 'Render should settle'); dirty = false;
      if (kind === 'offers' || kind === 'rating' || kind === 'ratingForm') { cursor = 0; tree = exports.default(props); }
      else {
        const outer = exports.default(props);
        if (!outer) { reset(); currentKey = undefined; tree = null; continue; }
        if (currentKey !== outer.props.key) { reset(); currentKey = outer.props.key; }
        cursor = 0; tree = outer.type(outer.props);
      }
      while (effectQueue.length) effectQueue.shift()();
    }
  }
  async function settle() { for (let i = 0; i < 5; i++) { render(); await new Promise(setImmediate); } render(); }
  function blur() { if (!focused) return; focused = false; for (const effect of focusEffects) { effect.cleanup?.(); effect.cleanup = null; } }
  function focus() { if (focused) return; focused = true; for (const effect of focusEffects) effect.cleanup = effect.callback(); render(); }
  function appState(value) { AppState.currentState = value; for (const listener of events) listener(value); render(); }
  function button(label) {
    const found = nodes(tree).find(node => node.type === 'Pressable' && textOf(node) === label);
    assert.ok(found, 'Missing button ' + label); return found;
  }
  function press(label) { const found = button(label); assert.ok(!found.props.disabled, label + ' must be enabled'); found.props.onPress(); render(); }
  function choose(name) {
    const found = nodes(tree).find(node => node.type === 'Pressable' && textOf(node).includes(name));
    assert.ok(found && !found.props.disabled, 'Expected an available offer from ' + name);
    found.props.onPress(); render();
    assert.ok(nodes(tree).some(node => node.type === 'Modal' && node.props.accessibilityLabel === name));
  }
  function confirm(label) {
    const prompt = prompts.at(-1);
    assert.ok(prompt, 'Expected confirmation for ' + label);
    if (label === prompt.cancel) return;
    assert.equal(prompt.action.text, label);
    prompt.action.onPress(); render();
  }
  render();
  return { settle, press, button, choose, confirm, prompts, writes, blur, focus, appState, reads, opens, navigation,
    content: () => textOf(tree), nodes: () => nodes(tree), unmount: reset,
    switchAccount: id => { userId = id; dirty = true; render(); },
    updateProps: value => { Object.assign(props, value); dirty = true; render(); },
  };
}
let checks = 0;
const pass = name => { checks++; console.log('PASS ' + name); };
async function ready(app) { app.reads.at(-1).resolve(identity(app.reads.at(-1).args[2])); await app.settle(); }
(async () => {
  const chat = { id: CHAT, type: 'direct', other_profile_id: B, other_display_name: 'Chat contact',
    status: 'active', is_request_chat: true, can_open_peer_profile: false, created_at: '2026-12-10T00:00:00Z' };
  {
    const app = harness('profile');
    assert.deepEqual(app.opens[0].args, [A, CHAT]);
    assert.equal(app.reads.length, 0);
    app.opens[0].resolve({ ...chat, other_display_name: null }); await app.settle();
    assert.deepEqual(app.reads[0].args, [A, B]);
    app.reads[0].resolve(identity(B)); await app.settle();
    assert.match(app.content(), /Student b/);
    assert.match(app.content(), /ComputingYear 2/);
    assert.doesNotMatch(app.content(), /Burnaby|Block/);
    const original = app.button('Report student');
    app.appState('background'); await app.settle();
    original.props.onPress();
    assert.equal(app.navigation.length, 0);
    assert.doesNotMatch(app.content(), /Student b|Computing|Report student/);
    app.appState('active'); app.opens[1].resolve(chat); await app.settle();
    app.reads[1].resolve(null); await app.settle();
    assert.match(app.content(), /Chat contact/);
    assert.match(app.content(), /Chat started/);
    assert.doesNotMatch(app.content(), /Student b|Computing/);
    app.press('Report student');
    assert.equal(app.navigation[0].pathname, '/safety/report');
    const params = app.navigation[0].params;
    assert.deepEqual({ ...params }, { targetType: 'student', targetId: B, conversationId: CHAT });
    pass('a fresh and reopened request chat only shows permitted fields, with a history fallback for expired posts');
    const form = harness('report', { params });
    assert.deepEqual(form.opens[0].args, [A, CHAT]);
    assert.equal(form.button('Submit report').props.disabled, true);
    form.opens[0].resolve({ ...chat, other_display_name: null }); await form.settle();
    assert.equal(form.reads.length, 0);
    form.press('Submit report');
    assert.deepEqual({ ...form.writes[0] }, { userId: A, targetType: 'student', targetId: B });
    pass('a limited request contact can be reported without loading their private profile');
    for (const change of [{ other_profile_id: C }, { type: 'group' }, { status: 'removed' }, { other_profile_deleted: true },
      { id: REQUEST }, { is_request_chat: false, last_message_sequence: '0' }]) {
      const denied = harness('report', { params });
      denied.opens[0].resolve({ ...chat, ...change }); await denied.settle();
      assert.equal(denied.button('Submit report').props.disabled, true);
      assert.doesNotMatch(denied.content(), /Chat contact/);
      assert.equal(denied.reads.length, 0);
    }
    pass('DM reports reject mismatched peers, groups, removed or deleted contacts, and empty classmate chats');
  }
  {
    const app = harness('profile', { verified: true });
    app.opens[0].resolve({ ...chat, can_open_peer_profile: true }); await app.settle();
    const target = app.nodes().find(node => node.type === 'Redirect').props.href;
    assert.equal(target.pathname, '/students/[id]'); assert.equal(target.params.id, B);
    assert.equal(app.reads.length, 0);
    for (const change of [{ type: 'group' }, { is_request_chat: false }, { interaction_blocked: true },
      { other_profile_deleted: true }, { status: 'removed' }]) {
      const gated = harness('profile');
      gated.opens[0].resolve({ ...chat, ...change }); await gated.settle();
      assert.equal(gated.reads.length, 0); assert.doesNotMatch(gated.content(), /Chat contact|Report student/);
    }
    pass('inbox profile taps recheck current visibility and reject group, non-request, blocked and removed targets');
  }
  {
    const app = harness('profile');
    app.opens[0].resolve(chat); await app.settle();
    app.switchAccount(C); app.reads[0].resolve(identity(B)); await app.settle();
    assert.doesNotMatch(app.content(), /Computing|Student b/);
    assert.deepEqual(app.opens[1].args, [C, CHAT]);
    app.opens[1].reject(Error('private diagnostic')); await app.settle();
    assert.doesNotMatch(app.content(), /private diagnostic/);
    app.press('Retry'); await app.settle();
    app.blur(); app.opens[2].resolve(chat); await app.settle();
    assert.equal(app.reads.length, 1);
    pass('a DM profile retry rejects stale reads across account changes and screen blur');
  }
  {
    const app = harness('offers'); await app.settle();
    const contacts = app.nodes().filter(node => node.type === 'RequestContact');
    assert.deepEqual(contacts.map(node => node.props.variant), ['poster', 'message']);
    for (const { props } of contacts) {
      assert.equal(props.profileId, B); assert.equal(props.role, 'poster'); assert.equal(props.requestId, REQUEST);
    }
    assert.match(app.content(), /Offers openNo helper selected/);
    assert.ok(!app.button('Offer help').props.disabled);
    pass('students can see and message the poster before offering help');
  }
  {
    const app = harness('offers', { userId: B, props: { request: team }, rows: [
      { ...kai, request_id: C }, { ...sam, offer_round: 2 }, { ...sam, request_points: 40 },
      { ...sam, status: 'withdrawn' }, sam, kai,
    ] });
    await app.settle();
    const contacts = app.nodes().filter(node => node.type === 'RequestContact');
    assert.deepEqual(contacts.map(node => node.props.profileId), [C, A]);
    for (const { props } of contacts) {
      assert.equal(props.variant, 'icon'); assert.equal(props.role, 'helper'); assert.equal(props.requestId, REQUEST);
      assert.equal(props.displayName, props.profileId === C ? 'Kai Wu' : 'Sam Lee');
    }
    const summaries = app.nodes().filter(node => node.type === 'RatingSummary');
    assert.deepEqual(summaries.map(node => node.props.profileId), [C, A]);
    assert.ok(summaries.every(node => node.props.compact && node.props.requestId === REQUEST));
    assert.match(app.content(), /Selected.*Kai Wu.*Offering help.*Sam LeeComputingYear 2/);
    assert.doesNotMatch(app.content(), /I can make it at noon|Add Sam|Replace Kai/);
    app.choose('Sam Lee');
    assert.ok(app.content().includes(sam.message));
    app.press('Cancel');
    assert.equal(app.writes.length, 0);
    app.choose('Sam Lee');
    const add = app.button('Add Sam for 30 pts');
    assert.ok(!add.props.disabled);
    add.props.onPress(); add.props.onPress();
    assert.deepEqual(app.writes.map(write => write.args), [['team', B, team, 'add', SAM_OFFER, undefined]]);
    app.writes[0].resolve(); await app.settle();
    assert.doesNotMatch(app.content(), /Add Sam|Replace Kai/);
    pass('compact helper rows open a contact and action sheet, and adding Sam reserves the current price only once');
  }
  {
    const app = harness('offers', { userId: B, props: { request: team },
      rows: [{ ...kai, helper_is_sfu_verified: false }, { ...sam, helper_is_sfu_verified: true }] });
    const badges = () => app.nodes().filter(node => node.type === 'SfuVerificationBadge')
      .map(({ props }) => [props.verified, props.compact]);
    await app.settle();
    assert.deepEqual(badges(), [[false, true], [true, true]]);
    for (const [name, status] of [['Sam Lee', true], ['Kai Wu', false]]) {
      app.choose(name);
      assert.deepEqual(badges().at(-1), [status, false]);
      app.press('Cancel');
    }
    assert.equal(app.writes.length, 0);
    const unknown = harness('offers', { userId: B, props: { request: team },
      rows: [{ ...kai, helper_is_sfu_verified: null }, { ...sam, helper_is_sfu_verified: 'true' }] });
    await unknown.settle();
    unknown.choose('Sam Lee');
    assert.ok(!unknown.nodes().some(node => node.type === 'SfuVerificationBadge'));
    pass('selected and pending helpers keep their own SFU status in the sheet, with no badge for unknown values');
  }
  {
    const app = harness('offers', { userId: B, props: { request: team }, rows: [kai, sam] });
    await app.settle();
    app.choose('Sam Lee'); app.press('Replace Kai');
    assert.match(app.prompts.at(-1).title, /Kai Wu/);
    assert.match(app.prompts.at(-1).message, /Sam Lee.*30 points stay reserved/);
    app.confirm('Keep helper');
    assert.equal(app.writes.length, 0);
    app.choose('Sam Lee'); app.press('Replace Kai'); app.confirm('Replace helper');
    assert.deepEqual(app.writes.map(write => write.args), [['team', B, team, 'replace', SAM_OFFER, KAI_OFFER]]);
    app.writes[0].resolve(); await app.settle();
    pass('replacement confirms both students and sends the incoming and outgoing offers in order');
  }
  for (const [helper, button, action] of [
    ['Sam Lee', 'Replace Kai', 'Replace helper'],
    ['Kai Wu', 'Remove helper', 'Remove helper'],
    ['Sam Lee', 'Decline offer', 'Decline'],
  ]) {
    const app = harness('offers', { platform: 'ios', userId: B, props: { request: team }, rows: [kai, sam] });
    await app.settle();
    app.choose(helper);
    app.press(button);
    assert.equal(app.prompts.length, 0, 'no second native modal during sheet dismissal');
    const sheet = app.nodes().find(n => n.type === 'Modal');
    assert.equal(sheet.props.visible, false);
    sheet.props.onDismiss();
    sheet.props.onDismiss();
    assert.equal(app.prompts.length, 1);
    assert.equal(app.writes.length, 0);
    app.confirm(action);
    assert.equal(app.writes.length, 1);
    app.writes[0].resolve();
    await app.settle();
  }
  pass('iOS waits for the helper sheet to finish dismissing before asking for confirmation');
  {
    const app = harness('offers', { platform: 'ios', userId: B, props: { request: team }, rows: [kai, sam] });
    await app.settle();
    app.choose('Kai Wu');
    app.press('Remove helper');
    const sheet = app.nodes().find(n => n.type === 'Modal');
    app.blur();
    sheet.props.onDismiss();
    assert.equal(app.prompts.length, 0);
    assert.equal(app.writes.length, 0);
    app.focus();
    await app.settle();
    app.press('Confirm completion');
    assert.equal(app.prompts.length, 1);
    pass('leaving during dismissal prevents a stale prompt and completion still opens directly');
  }
  {
    const request = { ...team, peopleNeeded: 1 };
    const student = harness('offers', { props: { request }, rows: [] });
    await student.settle();
    assert.match(student.content(), /Offers open1 of 1 selected/);
    student.press('Offer help');
    assert.match(student.content(), /verified your SFU email, even if your profile is hidden/);
    student.press('Confirm offer');
    assert.deepEqual(student.writes[0].args, ['submit', A, REQUEST, '', 1, 30]);
    const owner = harness('offers', { userId: B, props: { request }, rows: [kai, sam] });
    await owner.settle();
    assert.match(owner.content(), /1 of 1 selected.*Kai Wu.*Offering help.*Sam Lee/);
    owner.choose('Sam Lee');
    assert.doesNotMatch(owner.content(), /Add Sam/);
    owner.press('Replace Kai'); owner.confirm('Replace helper');
    assert.deepEqual(owner.writes[0].args, ['team', B, request, 'replace', SAM_OFFER, KAI_OFFER]);
    const room = harness('offers', { userId: B, props: { request: { ...team, peopleNeeded: 2 } }, rows: [kai, sam] });
    await room.settle();
    assert.match(room.content(), /1 of 2 selected/);
    room.choose('Sam Lee');
    assert.ok(!room.button('Add Sam for 30 pts').props.disabled);
    pass('full teams still accept offers and replacements but only teams with a vacancy can add another helper');
  }
  {
    const app = harness('offers', { userId: B, props: { request: team }, rows: [kai, sam] });
    await app.settle();
    app.press('Confirm completion');
    assert.match(app.prompts.at(-1).title, /Transfer 30 points to Kai Wu/);
    assert.doesNotMatch(app.prompts.at(-1).message, /Sam Lee/);
    app.blur(); app.focus(); await app.settle();
    app.confirm('Confirm and transfer');
    assert.equal(app.writes.length, 0, 'a confirmation from a previous visit must expire');
    app.press('Confirm completion'); app.confirm('Confirm and transfer');
    assert.deepEqual(app.writes.map(write => write.args), [['team', B, team, 'complete', undefined, undefined]]);
    app.writes[0].resolve(); await app.settle();
    const stale = harness('offers', { userId: B, props: { request: team }, rows: [sam] });
    await stale.settle();
    assert.doesNotMatch(stale.content(), /Confirm completion/);
    stale.choose('Sam Lee'); assert.equal(stale.button('Add Sam for 30 pts').props.disabled, true);
    pass('completion identifies the selected helper, expires on blur and stays hidden for an incomplete roster');
  }
  {
    for (const [platform, behavior] of [['android', 'height'], ['ios', 'padding'], ['web', undefined]]) {
      for (const renew of [false, true]) {
        const rows = renew ? [{ ...sam, status: 'withdrawn' }] : [];
        const app = harness('offers', { platform, props: { request: team }, rows });
        await app.settle();
        app.press(renew ? 'Offer again' : 'Offer help');
        const props = type => app.nodes().find(node => node.type === type).props;
        assert.equal(props('KeyboardAvoidingView').behavior, behavior);
        const scroll = props('ScrollView');
        assert.equal(scroll.keyboardShouldPersistTaps, 'handled');
        assert.ok(!scroll.automaticallyAdjustKeyboardInsets, 'avoid double keyboard insets');
        const offsets = [];
        scroll.ref.current = { scrollTo: ({ y }) => offsets.push(y) };
        const input = props('TextInput');
        assert.ok(input.multiline && input.style.maxHeight >= input.style.minHeight);
        input.onLayout({ nativeEvent: { layout: { y: 200 } } });
        scroll.onLayout();
        assert.equal(offsets.length, 0);
        input.onFocus();
        input.onChangeText('Ready after class');
        await app.settle();
        props('ScrollView').onLayout(); // delayed resize after the keyboard opens
        props('TextInput').onBlur();
        props('ScrollView').onLayout();
        assert.deepEqual(offsets, platform === 'web' ? [] : [192, 192]);
        assert.equal(props('TextInput').value, 'Ready after class');
        app.press('Confirm offer');
        assert.equal(app.writes.length, 1);
        assert.ok(app.writes[0].args.includes('Ready after class'));
      }
    }
    pass('new and repeat offers keep the focused field visible on keyboard resize and submit the draft once');
  }
  {
    for (const platform of ['android', 'web']) {
      const page = harness('details', { platform, params: { id: REQUEST } });
      const request = { ...team, category: 'DELIVERY', title: 'Parcel' };
      page.reads[0].resolve(request); await page.settle();
      const props = () => page.nodes().find(node => node.type === 'RequestOffers').props;
      const original = props();
      let loads = 0;
      const app = harness('offers', { platform, props: original, loadOffers: async () => {
        loads++;
        return { items: [], hasMore: false, nextOffset: 0 };
      } });
      await app.settle();
      app.press('Offer help');
      const note = () => app.nodes().find(node => node.type === 'TextInput').props;
      note().onChangeText('After my lab'); await app.settle();
      app.press('Confirm offer');
      app.writes[0].reject(new Error('offline')); await app.settle();
      const refresh = () => platform === 'android'
        ? page.nodes().find(node => node.type === 'ScrollView').props.refreshControl.props.onRefresh()
        : page.nodes().find(node => node.props.accessibilityLabel === 'Refresh request and offers').props.onPress();
      refresh();
      if (platform === 'android') page.reads[1].reject(new Error('offline'));
      else page.reads[1].resolve({ ...request });
      await page.settle();
      assert.equal(props().key, original.key, 'refresh must not remount the offer composer');
      app.updateProps(props()); await app.settle();
      assert.equal(loads, 2);
      app.press('Offer help');
      assert.equal(note().value, 'After my lab');
      assert.equal(app.writes.length, 1);
      refresh(); page.reads[2].resolve({ ...request, teamRevision: 2, selectedHelperCount: 2 }); await page.settle();
      assert.equal(props().key, original.key, 'a team update must preserve the draft');
      app.updateProps(props()); await app.settle();
      assert.equal(loads, 3);
      app.press('Offer help');
      assert.equal(note().value, 'After my lab');
      assert.equal(app.writes.length, 1, 'refresh must never retry an offer automatically');
    }
    pass('Android and web refresh preserve a failed offer note even when another helper joins');
  }
  {
    const app = harness('offers', { props: { request: team } });
    await app.settle();
    const note = () => app.nodes().find(node => node.type === 'TextInput').props;
    app.press('Offer help');
    note().onChangeText('Meet at the doors'); await app.settle();
    app.updateProps({ request: { ...team, teamRevision: 2, selectedHelperCount: 2 } }); await app.settle();
    app.press('Offer help');
    assert.equal(note().value, 'Meet at the doors');
    app.press('Confirm offer');
    app.updateProps({ request: { ...team, teamRevision: 3 } }); await app.settle();
    app.press('Offer help');
    note().onChangeText('Actually, at the bus stop'); await app.settle();
    app.writes[0].resolve(); await app.settle();
    assert.equal(note().value, 'Actually, at the bus stop');
    const helper = harness('offers', { props: { request: team }, rows: [sam] });
    await helper.settle();
    helper.press('Withdraw offer');
    helper.updateProps({ request: { ...team, teamRevision: 2, selectedHelperCount: 2 } }); await helper.settle();
    helper.confirm('Withdraw');
    assert.equal(helper.writes.length, 0);
    pass('team changes keep unsent edits while invalidating previous confirmations and stale save callbacks');
  }
  for (const retyped of [false, true]) {
    const rows = [];
    const app = harness('offers', { props: { request: team }, rows });
    const note = () => app.nodes().find(node => node.type === 'TextInput').props;
    await app.settle();
    app.press('Offer help');
    note().onChangeText(sam.message); await app.settle();
    app.press('Confirm offer');
    assert.deepEqual(app.writes[0].args, ['submit', A, REQUEST, sam.message, 1, 30]);

    // The replacement list sees the committed offer before the submit response arrives.
    rows.push(sam);
    app.updateProps({ request: { ...team, teamRevision: 2, selectedHelperCount: 2 } }); await app.settle();
    app.press('Withdraw offer'); app.confirm('Withdraw');
    rows[0] = { ...sam, status: 'withdrawn' };
    app.writes[1].resolve(); await app.settle();
    app.press('Offer again');
    assert.equal(note().value, sam.message);
    if (retyped) {
      note().onChangeText(''); await app.settle();
      note().onChangeText(sam.message); await app.settle();
    }
    app.writes[0].resolve(SAM_OFFER); await app.settle();
    assert.equal(note().value, retyped ? sam.message : '');
    assert.equal(app.writes.length, 2);
  }
  pass('a late offer response clears only the submitted draft, even when a new note repeats its text');
  {
    const rows = [];
    const app = harness('offers', { props: { request: team }, rows });
    const note = () => app.nodes().find(node => node.type === 'TextInput').props;
    await app.settle();
    app.press('Offer help');
    const draft = '  Free after my lab  ';
    note().onChangeText(draft); await app.settle();
    // Another device offered and withdrew while this composer was open.
    rows.push({ ...sam, status: 'withdrawn' });
    app.press('Confirm offer');
    app.writes[0].resolve(SAM_OFFER); await app.settle();
    assert.equal(app.writes.length, 1, 'never submit again automatically');
    app.press('Offer again');
    assert.equal(note().value, draft, 'an existing offer ID does not confirm the new note');
    app.press('Confirm offer');
    assert.deepEqual(app.writes[1].args, ['renew', A, SAM_OFFER, 1, draft, 30, true]);
    rows[0] = { ...sam, id: 'replacement', message: draft.trim() };
    app.writes[1].resolve('replacement'); await app.settle();
    app.press('Withdraw offer'); app.confirm('Withdraw');
    rows[0] = { ...rows[0], status: 'withdrawn' };
    app.writes[2].resolve(); await app.settle();
    app.press('Offer again');
    assert.equal(note().value, '', 'the confirmed re-offer cleared the submitted note');
    pass('a stale create preserves the unsent note until an explicit re-offer saves it');
  }
  for (const mismatch of [
    { status: 'withdrawn' }, { message: 'A different note' }, { id: 'another-action' },
    { offer_round: 2 }, { request_offer_round: 2 }, { request_points: 50 },
    { offering_user_id: C }, { request_id: C },
  ]) {
    const rows = [];
    const app = harness('offers', { props: { request: team }, rows });
    const note = () => app.nodes().find(node => node.type === 'TextInput').props;
    await app.settle();
    app.press('Offer help');
    note().onChangeText(sam.message); await app.settle();
    app.press('Confirm offer');
    rows.push({ ...sam, ...mismatch });
    app.writes[0].resolve(SAM_OFFER); await app.settle();
    rows[0] = { ...sam, status: 'withdrawn' };
    app.updateProps({ manualRefresh: 1 }); await app.settle();
    app.press('Offer again');
    assert.equal(note().value, sam.message, 'unexpected confirmation for ' + JSON.stringify(mismatch));
    assert.equal(app.writes.length, 1);
  }
  pass('withdrawn or mismatched offer rows cannot acknowledge the current draft');
  for (const [action, name, button, confirm, offer, outgoing] of [
    ['complete', null, 'Confirm completion', 'Confirm and transfer'],
    ['replace', 'Sam Lee', 'Replace Kai', 'Replace helper', SAM_OFFER, KAI_OFFER],
    ['remove', 'Kai Wu', 'Remove helper', 'Remove helper', KAI_OFFER],
    ['leave', null, 'Leave request', 'Leave request', KAI_OFFER],
  ]) {
    const reads = [];
    let poll;
    const userId = action === 'leave' ? C : B;
    const app = harness('offers', { userId, props: { request: team },
      setInterval(callback, delay) { if (delay === 60000) poll = callback; return 1; },
      loadOffers: () => new Promise((resolve, reject) => reads.push({ resolve, reject })) });
    const before = { items: userId === B ? [kai, sam] : [kai], hasMore: false, nextOffset: userId === B ? 2 : 1 };
    reads[0].resolve(before); await app.settle();
    if (name) app.choose(name);
    app.press(button);
    poll(); await app.settle();
    assert.equal(reads.length, 2);
    app.confirm(confirm);
    assert.deepEqual(app.writes.map(write => write.args), [['team', userId, team, action, offer, outgoing]]);
    if (action === 'leave') {
      app.writes[0].reject(new Error('offline')); await app.settle();
      reads[1].resolve(before); await app.settle();
      app.press('Refresh offers');
      assert.equal(reads.length, 3, 'failed actions must allow a retry even after a late poll');
    } else {
      app.writes[0].resolve(); await app.settle();
      assert.equal(reads.length, 3, 'refresh must start without waiting for the earlier poll');
      reads[2].resolve({ items: [sam], hasMore: false, nextOffset: 1 }); await app.settle();
      reads[1].resolve(before); await app.settle();
      assert.match(app.content(), /Sam Lee/);
      assert.doesNotMatch(app.content(), /Kai Wu/);
    }
    pass('a pending poll cannot swallow a confirmed team action or overwrite its result: ' + action);
  }
  {
    const reads = [];
    const app = harness('offers', { userId: B, props: { request: team },
      loadOffers: () => new Promise((resolve, reject) => reads.push({ resolve, reject })) });
    app.updateProps({ manualRefresh: 1 });
    assert.equal(reads.length, 2, 'manual refresh must supersede an older offer lookup');
    reads[1].resolve({ items: [kai], hasMore: false, nextOffset: 1 }); await app.settle();
    reads[0].resolve({ items: [sam], hasMore: false, nextOffset: 1 }); await app.settle();
    assert.match(app.content(), /Kai Wu/);
    assert.doesNotMatch(app.content(), /Sam Lee/);
    app.updateProps({ manualRefresh: 2 });
    reads[2].reject(new Error('offline')); await app.settle();
    assert.doesNotMatch(app.content(), /Kai Wu/);
    pass('an outer refresh supersedes stale offer reads and hides old cards on failure');
  }
  {
    const app = harness('offers', { props: { request: team }, rows: [] });
    await app.settle();
    app.press('Offer help');
    const input = () => app.nodes().find(node => node.type === 'TextInput').props;
    input().onChangeText('I can pick up at noon');
    await app.settle();
    app.press('Confirm offer');
    app.writes[0].reject(new Error('offline'));
    await app.settle();
    app.press('Refresh offers'); await app.settle();
    app.press('Offer help');
    assert.equal(input().value, 'I can pick up at noon');
    app.blur(); app.focus(); await app.settle();
    app.press('Offer help');
    assert.equal(input().value, '');
    pass('a failed offer preserves the note for a retry during the same visit only');
  }
  {
    const rows = [];
    const app = harness('offers', { props: { request: team }, rows });
    await app.settle();
    assert.match(app.content(), /Offers open1 helper selected/);
    app.press('Offer help');
    assert.match(app.content(), /Offer help for 30 pts/);
    app.nodes().find(node => node.type === 'TextInput').props.onChangeText(sam.message);
    await app.settle();
    app.press('Confirm offer');
    assert.deepEqual(app.writes[0].args, ['submit', A, REQUEST, sam.message, 1, 30]);
    rows.push(sam);
    app.writes[0].resolve(SAM_OFFER); await app.settle();
    assert.match(app.content(), /Your offer is pending/);
    assert.doesNotMatch(app.content(), /Offer help|Offer again/);
    app.press('Withdraw offer'); app.confirm('Keep as is');
    assert.equal(app.writes.length, 1);
    app.press('Withdraw offer'); app.confirm('Withdraw');
    assert.deepEqual(app.writes[1].args, ['decide', A, SAM_OFFER, 'withdrawn', 1, 30]);
    rows[0] = { ...sam, status: 'withdrawn' };
    app.writes[1].resolve(); await app.settle();
    app.press('Offer again'); app.press('Confirm offer');
    assert.deepEqual(app.writes[2].args, ['renew', A, SAM_OFFER, 1, '', 30, true]);
    app.writes[2].resolve(); await app.settle();
    pass('while another helper is selected a student can offer once, withdraw, then renew the same offer');
  }
  {
    for (const request of [{ ...team, teamRevision: null }, { ...team, deadlineAt: '2027-01-05T20:00:00Z' }]) {
      const app = harness('offers', { props: { request } }); await app.settle();
      assert.match(app.content(), /Offers closed/);
      assert.doesNotMatch(app.content(), /Offer help|Offer again/);
    }
    pass('legacy accepted and deadline-reached requests have no offer action');
  }
  {
    const app = harness(); assert.deepEqual(app.reads[0].args, [A, REQUEST, B]);
    assert.equal(app.opens.length, 0); assert.equal(app.button('Message poster').props.disabled, true);
    await ready(app); assert.ok(app.content().includes('Student b')); assert.ok(app.content().includes('Computing')); assert.ok(app.content().includes('Year 2'));
    assert.ok(!app.content().includes('Burnaby'), 'contact identity does not assign a personal campus');
    assert.equal(app.opens.length, 0, 'Loading identity must not create a chat');
    const handler = app.button('Message poster').props.onPress; handler(); handler(); await app.settle();
    assert.equal(app.opens.length, 1); assert.deepEqual(app.opens[0].args, [A, REQUEST, B]);
    app.opens[0].resolve(CHAT); await app.settle();
    assert.equal(app.navigation.length, 1); assert.equal(app.navigation[0].pathname, '/messages/[id]'); assert.equal(app.navigation[0].params.id, CHAT);
    pass('contact identity loads without creating a chat, then double taps open one server conversation');
  }
  {
    const app = harness(); app.reads[0].reject(Error('private database diagnostic')); await app.settle();
    assert.equal(app.button('Message poster').props.disabled, true); assert.ok(!app.content().includes('private database'));
    app.press('Retry contact'); await ready(app); app.press('Message poster');
    app.opens[0].reject(Error('private database diagnostic')); await app.settle();
    assert.ok(!app.content().includes('private database')); assert.ok(app.content().includes('Unable to open this chat'));
    app.press('Message poster'); app.opens[1].resolve(CHAT); await app.settle(); assert.equal(app.navigation.length, 1);
    pass('read and open failures retain safe, usable retries');
  }
  for (const transition of ['account', 'request', 'target', 'revision', 'blur', 'background']) {
    for (const operation of ['read', 'open']) {
      const app = harness();
      if (operation === 'open') { await ready(app); app.press('Message poster'); }
      const stale = operation === 'read' ? app.reads[0] : app.opens[0];
      if (transition === 'account') app.switchAccount(C);
      if (transition === 'request') app.updateProps({ requestId: C });
      if (transition === 'target') app.updateProps({ profileId: C });
      if (transition === 'revision') app.updateProps({ revision: '2:accepted' });
      if (transition === 'blur') { app.blur(); app.focus(); }
      if (transition === 'background') { app.appState('background'); app.appState('active'); }
      assert.ok(app.reads.length > 1, 'Return must recheck contact eligibility');
      await ready(app);
      if (operation === 'open') {
        // A hung request from a previous screen must not block a fresh attempt.
        app.press('Message poster'); assert.equal(app.opens.length, 2);
        stale.resolve(CHAT); await app.settle(); assert.equal(app.navigation.length, 0);
        assert.equal(app.button('Opening chat…').props.disabled, true, 'Old completion must not unlock the new operation');
        app.opens[1].resolve(CHAT); await app.settle(); assert.equal(app.navigation.length, 1);
      } else {
        stale.resolve({ ...identity(B), displayName: 'Stale identity' }); await app.settle();
        assert.ok(!app.content().includes('Stale identity')); assert.equal(app.opens.length, 0);
      }
    }
    pass('request contact discards stale identity/open results and remains usable after ' + transition);
  }
  {
    const app = harness(); app.switchAccount(B); await app.settle(); assert.equal(app.content(), '');
    app.reads[0].resolve(identity(B)); await app.settle(); assert.equal(app.content(), ''); assert.equal(app.opens.length, 0);
    app.switchAccount(null); await app.settle(); assert.equal(app.content(), '');
    pass('self and signed-out contact cards stay hidden even after a prior read finishes');
  }
  {
    const app = harness('contact', { props: { variant: 'poster' } });
    assert.equal(app.content().includes('Student b'), false);
    await ready(app);
    assert.match(app.content(), /Student bComputingYear 2/);
    assert.doesNotMatch(app.content(), /Burnaby|Message poster/);
    const summary = app.nodes().find(node => node.type === 'RatingSummary');
    assert.equal(summary.props.compact, true);
    assert.equal(summary.props.requestId, REQUEST); assert.equal(summary.props.profileId, B);
    app.appState('background'); await app.settle();
    assert.doesNotMatch(app.content(), /Computing|Student b/);
    app.appState('active'); app.reads[1].reject(Error('private diagnostic')); await app.settle();
    assert.doesNotMatch(app.content(), /private diagnostic|Computing|Student b/);
    app.press('Retry poster details'); await ready(app);
    assert.equal(app.opens.length, 0);
    pass('poster summary is scoped to the current contact and hidden until reauthorized');
  }
  for (const verified of [true, false, undefined, null, 'false']) {
    const app = harness('contact', { props: { variant: 'poster' } });
    const badges = () => app.nodes().filter(node => node.type === 'SfuVerificationBadge');
    assert.equal(badges().length, 0);
    app.reads[0].resolve({ ...identity(B), isSfuVerified: verified });
    await app.settle();
    assert.equal(badges().length, typeof verified === 'boolean' ? 1 : 0);
    if (typeof verified === 'boolean') {
      assert.equal(badges()[0].props.verified, verified);
      assert.equal(badges()[0].props.compact, true);
      const row = app.nodes().find(node => node.type === 'View' && node.props.children.includes(badges()[0]));
      assert.equal(textOf(row), 'Student b');
    }
    app.appState('background'); await app.settle();
    assert.equal(badges().length, 0);
  }
  pass('poster status appears beside the name for explicit booleans and clears on background');
  {
    const owner = harness('offers', { platform: 'ios', userId: B, props: { request: team }, rows: [sam, kai] });
    await owner.settle();
    owner.choose('Sam Lee');
    const sheet = owner.nodes().find(node => node.type === 'Modal');
    const contact = nodes(sheet).find(node => node.type === 'RequestContact');
    const app = harness('contact', { platform: 'ios', userId: B, props: contact.props });
    app.nodes().find(n => n.props.accessibilityLabel === 'Message Sam Lee').props.onPress();
    app.opens[0].reject(Error('private server diagnostic'));
    await app.settle();
    assert.equal(app.prompts.length, 0);
    assert.ok(owner.nodes().includes(sheet));
    assert.ok(app.nodes().some(n => n.props.accessibilityRole === 'alert' && textOf(n).includes('Unable to open this chat')));
    assert.doesNotMatch(app.content(), /private server diagnostic/);
    const retry = app.button('Try again');
    retry.props.onPress(); retry.props.onPress();
    await app.settle();
    assert.equal(app.opens.length, 2);
    assert.deepEqual(app.opens[1].args, [B, REQUEST, A]);
    assert.doesNotMatch(app.content(), /Try again/);
    app.opens[1].resolve(CHAT);
    await app.settle();
    await owner.settle();
    assert.equal(app.navigation.length, 1);
    assert.equal(app.navigation[0].params.id, CHAT);
    assert.ok(!owner.nodes().some(n => n.type === 'Modal'));
    pass('an iOS helper sheet keeps chat failure and retry inline without registering a second modal');
  }
  for (const variant of ['icon', 'message']) {
    let navigations = 0;
    const app = harness('contact', { props: { variant, displayName: 'Student B', onOpen: () => navigations++ } });
    const tap = () => app.nodes().find(n => n.type === 'Pressable' && n.props.accessibilityLabel === 'Message Student B').props.onPress();
    assert.equal(app.reads.length, 0); assert.equal(app.opens.length, 0);
    tap(); tap(); await app.settle();
    assert.equal(app.opens.length, 1); assert.deepEqual(app.opens[0].args, [A, REQUEST, B]);
    app.appState('background'); app.appState('active'); await app.settle();
    app.opens[0].resolve(CHAT); await app.settle();
    assert.equal(navigations, 0); assert.equal(app.navigation.length, 0);
    tap(); app.opens[1].resolve(CHAT); await app.settle();
    assert.equal(navigations, 1); assert.equal(app.navigation[0].params.id, CHAT);
    pass(variant + ' chat action authorizes on tap only and rejects stale results');
  }
  for (const result of ['unmounted', 'reconciled', 'failed', 'account', 'request', 'lost-account', 'lost-request']) {
    let revision = 0;
    const app = harness('ratingForm', { props: { onChanged: async () => { revision++; } } });
    const page = score => ({ items: [{ offer_round: 1, counterparty_id: B, counterparty_display_name: 'Sam Lee',
      outcome: 'completed', my_score: score, received_score: 4, published: score !== null }], hasMore: false, nextOffset: 1 });
    app.reads[0].resolve(page(null)); await app.settle();
    app.nodes().find(node => node.props.accessibilityLabel === 'Round 1: 5 out of 5 stars').props.onPress();
    await app.settle();
    app.press('Submit rating'); app.confirm('Submit rating');
    assert.deepEqual(app.writes.map(write => write.args), [[A, REQUEST, 1, 5]]);
    if (result.endsWith('account')) app.switchAccount(C);
    if (result.endsWith('request')) app.updateProps({ requestId: 'other-request' });
    if (result === 'unmounted') app.unmount();
    if (result === 'reconciled' || result === 'failed') {
      app.writes[0].reject(new Error('lost response')); await app.settle();
      app.reads[1].resolve(page(result === 'reconciled' ? 5 : null));
    } else if (result.startsWith('lost-')) {
      app.unmount();
      app.writes[0].reject(new Error('lost response'));
    } else app.writes[0].resolve();
    await app.settle();
    assert.equal(revision, result === 'unmounted' || result === 'reconciled' ? 1 : 0);
    if (result === 'unmounted') assert.equal(app.reads.length, 1, 'no history reload on the old tab');
    pass('rating refresh respects the account, request and reconciliation result: ' + result);
  }
  for (const tab of ['Offers', 'Details']) {
    const screen = harness('details', { platform: 'web', userId: B, params: { id: REQUEST } });
    screen.reads[0].resolve({ ...team, status: 'open', offerRound: 2, selectedHelperCount: 0 });
    await screen.settle();
    const props = name => screen.nodes().find(node => node.type === name).props;
    const revision = props('RequestOffers').ratingsRevision;
    const page = score => ({ items: [{ offer_round: 1, counterparty_id: A, counterparty_display_name: 'Sam Lee',
      outcome: 'cancelled', my_score: score, received_score: null, published: score !== null }], hasMore: false, nextOffset: 1 });
    async function openHistory() {
      screen.press('Details');
      const form = harness('ratingForm', { userId: B, props: props('RequestRating') });
      form.reads[0].resolve(page(null)); await form.settle();
      return form;
    }
    const original = await openHistory();
    original.nodes().find(node => node.props.accessibilityLabel === 'Round 1: 5 out of 5 stars').props.onPress();
    await original.settle();
    original.press('Submit rating'); original.confirm('Submit rating');
    screen.press('Offers'); original.unmount();
    const replacement = tab === 'Details' ? await openHistory() : null;
    original.writes[0].reject(new Error('lost response')); await screen.settle();
    assert.equal(original.reads.length, 1, 'the inactive form must not read history');
    assert.equal(original.writes.length, 1, 'never retry a rating automatically');
    if (replacement) {
      replacement.updateProps(props('RequestRating')); await replacement.settle();
      assert.equal(replacement.reads.length, 2);
      assert.doesNotMatch(replacement.content(), /Your rating: 5/);
      replacement.reads[1].resolve(page(5)); await replacement.settle();
      assert.match(replacement.content(), /Your rating: 5/);
      assert.doesNotMatch(replacement.content(), /Submit rating/);
      screen.press('Offers');
    }
    assert.equal(props('RequestOffers').ratingsRevision, revision + 1);
    pass('a lost rating response invalidates the current ' + tab + ' tab without resubmitting');
  }
  for (const result of ['saved', 'already rated', 'replaced', 'failed', 'failed before tap', 'disabled', 'blur', 'account', 'request', 'dismiss', 'newer read']) {
    const form = harness('ratingForm');
    const page = (score = null, id = B) => ({ items: [{ offer_round: 1, counterparty_id: id, counterparty_display_name: 'Sam',
      outcome: 'cancelled', my_score: score, received_score: null, published: score !== null }], hasMore: false, nextOffset: 1 });
    form.reads[0].resolve(page()); await form.settle();
    form.nodes().find(node => node.props.accessibilityLabel === 'Round 1: 5 out of 5 stars').props.onPress();
    await form.settle();
    form.press('Submit rating');
    form.updateProps({ historyRevision: 1 }); await form.settle();
    if (result === 'failed before tap') {
      form.reads[1].reject(Error('Cannot refresh ratings')); await form.settle();
    }
    form.confirm(result === 'dismiss' ? 'Keep editing' : 'Submit rating');
    assert.equal(form.writes.length, 0, 'must wait for a successful read');
    if (result === 'blur') { form.blur(); form.focus(); }
    if (result === 'account') form.switchAccount(C);
    if (result === 'request') form.updateProps({ requestId: 'other-request' });
    if (result === 'newer read') form.updateProps({ historyRevision: 2 });
    if (result === 'disabled') form.updateProps({ disabled: true });
    if (result === 'failed') form.reads[1].reject(Error('Cannot refresh ratings'));
    else if (result !== 'failed before tap') form.reads[1].resolve(page(result === 'already rated' ? 4 : null, result === 'replaced' ? C : B));
    await form.settle();
    if (result === 'disabled') assert.match(form.content(), /submit your rating again/i);
    if (result.startsWith('failed')) {
      assert.match(form.content(), /Cannot refresh ratings/);
      form.press('Retry rating history');
    }
    if (form.reads.length > 2) {
      assert.equal(form.writes.length, 0, 'a superseded read cannot release the write');
      form.reads[2].resolve(page()); await form.settle();
    }
    const expected = result === 'saved' || result === 'newer read' ? [[A, REQUEST, 1, 5]] : [];
    assert.deepEqual(form.writes.map(write => write.args), expected, result);
    pass('a rating confirmed during a history refresh rechecks the assignment: ' + result);
  }
  for (const stage of ['confirming', 'saving']) {
    const form = harness('ratingForm', { props: { historyRevision: 0 } });
    const page = score => ({ items: [2, 1].map(round => ({
      offer_round: round, counterparty_id: round === 1 ? B : C, counterparty_display_name: round === 1 ? 'Sam' : 'Kai',
      outcome: 'cancelled', my_score: round === 1 ? score : null, received_score: null, published: round === 1 && score !== null,
    })), hasMore: false, nextOffset: 2 });
    form.reads[0].resolve(page(null)); await form.settle();
    form.nodes().find(node => node.props.accessibilityLabel === 'Round 2: 5 out of 5 stars').props.onPress();
    await form.settle();
    form.press('Submit rating');
    if (stage === 'saving') form.confirm('Submit rating');
    // The previous Details form just finished saving round 1.
    form.updateProps({ historyRevision: 1 }); await form.settle();
    if (stage === 'confirming') {
      form.reads[1].resolve(page(5)); await form.settle();
      form.confirm('Submit rating');
    }
    assert.deepEqual(form.writes.map(write => write.args), [[A, REQUEST, 2, 5]]);
    form.writes[0].reject(new Error('Second rating failed')); await form.settle();
    form.reads.at(-1).resolve(page(5)); await form.settle();
    assert.match(form.content(), /Second rating failed/);
    assert.match(form.content(), /Your rating: 5/);
    assert.match(form.content(), /Selected: 5/);
    pass('an old history refresh preserves the current rating while ' + stage);
  }
  {
    const summary = { profile_id: B, average_score: 4.87, rating_count: 30, rater_count: 24 };
    const full = harness('rating', { props: { profileId: B } });
    full.reads[0].resolve(summary); await full.settle();
    assert.match(full.content(), /Published ratings count right away\. Private ratings count once both people have rated\./);
    assert.doesNotMatch(full.content(), /earlier rules|previous rules/);
    const rating = harness('rating', { props: { compact: true, profileId: B } });
    assert.deepEqual(rating.reads[0].args, [A, B, REQUEST]);
    rating.reads[0].resolve(summary); await rating.settle();
    assert.equal(rating.content(), '4.9(24)');
    assert.ok(rating.nodes().some(node => /from 24 students/.test(node.props.accessibilityLabel)));
    rating.blur(); rating.focus();
    assert.doesNotMatch(rating.content(), /4.9/);
    rating.reads[1].resolve({ ...summary, rater_count: undefined }); await rating.settle();
    assert.equal(rating.content(), '4.9');
    rating.switchAccount(C); rating.reads[2].resolve({ ...summary, rating_count: 0, rater_count: 0, average_score: null });
    await rating.settle(); assert.equal(rating.content(), 'Not rated');
    pass('compact summaries show distinct raters, hide stale scores and never infer people from assignment counts');
  }
  console.log('Request contact entry checks passed: ' + checks + '.');
})().catch(error => { console.error(error); process.exitCode = 1; });
