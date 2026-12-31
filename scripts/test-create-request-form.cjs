/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require.main === module ? require('node:test') : () => {};
const vm = require('node:vm');
const ts = require('typescript');

// Exercise the Android screen's actual input, picker and submission handlers without a device.
const filename = path.resolve(__dirname, '../src/app/requests/create.tsx');
function compile(fileName) {
  return ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;
}
const campusTime = {};
vm.runInNewContext(compile(path.resolve(__dirname, '../src/lib/campusTime.ts')), { exports: campusTime, Date });
const source = compile(filename);
const draftSource = compile(path.resolve(__dirname, '../src/lib/requestFormDraft.ts'));
const expirySource = compile(path.resolve(__dirname, '../src/components/RequestExpiry.tsx'));

test('Vancouver deadlines and day boundaries work away from campus and over DST', () => {
  const before = campusTime.campusPickerDay(Date.parse('2025-03-09T07:59:59.999Z'));
  const after = campusTime.campusPickerDay(Date.parse('2025-03-09T08:00:00.000Z'));
  assert.equal(before.getDate(), 8);
  assert.equal(after.getDate(), 9);
  assert.equal(campusTime.campusEndOfDay(before).toISOString(), '2025-03-09T07:59:59.999Z');
  assert.equal(campusTime.campusEndOfDay(after).toISOString(), '2025-03-10T06:59:59.999Z');
  assert.equal(campusTime.campusEndOfDay(new Date(2025, 10, 2)).toISOString(), '2025-11-03T07:59:59.999Z');
});

function loadDraftStore(storage) {
  const exports = {};
  vm.runInNewContext(draftSource, {
    exports, require: name => {
      if (name === '../demo/storage') return { sessionDataStore: () => storage };
      if (name === './campusTime') return campusTime;
      if (name === './env') return { env: { supabaseUrl: 'http://127.0.0.1:54321' } };
      assert.fail(`Unexpected draft dependency ${name}`);
    },
  });
  return exports;
}

function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node || typeof node !== 'object') return [];
  return [node, ...nodes(node.props.children)];
}

function textOf(node) {
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node == null || typeof node === 'boolean') return '';
  return typeof node === 'object' ? textOf(node.props.children) : String(node);
}

function memoryStorage() {
  const entries = new Map();
  return {
    getItem: async key => entries.get(key) ?? null,
    setItem: async (key, value) => { entries.set(key, value); },
    removeItem: async key => { entries.delete(key); },
  };
}

function makeForm(save = async () => 'created-id', {
  editId, loadRequest, now = Date.now, fontScale = 1, storage = memoryStorage(), userId = 'poster', canGoBack = true,
} = {}) {
  const slots = [], calls = [], routes = [], timers = [];
  const effects = [];
  const removeListeners = new Set();
  let hardware;
  const navigation = {
    addListener(event, listener) {
      assert.equal(event, 'beforeRemove');
      removeListeners.add(listener);
      return () => removeListeners.delete(listener);
    },
  };
  let cursor, tree;
  const react = {
    useCallback: callback => callback,
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
    },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useEffect(effect, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (previous && deps && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return;
      effects.push(() => {
        previous?.cleanup?.();
        slots[index] = { deps, cleanup: effect() };
      });
    },
  };
  const mocks = {
    '../../lib/serverClock': { serverNow: now },
    '../../lib/campusTime': campusTime,
    '../../components/RequestExpiry': 'RequestExpiry',
    '../../components/RequestLandscape': 'RequestLandscape',
    '../../components/RequestMascot': 'RequestMascot',
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 10 }) },
    '@/components/motion': require('./motion-test-mock.cjs'),
    react,
    'react-native': {
      ...Object.fromEntries(['Pressable', 'Text', 'TextInput', 'View', 'KeyboardAvoidingView', 'ScrollView'].map(name => [name, name])),
      BackHandler: { addEventListener(event, listener) {
        assert.equal(event, 'hardwareBackPress');
        hardware = listener;
        return { remove() { hardware = undefined; } };
      } },
      Keyboard: { dismiss() {} }, Platform: { OS: 'android' }, StyleSheet: { create: styles => styles },
      useWindowDimensions: () => ({ width: 393, height: 850, scale: 2.75, fontScale }),
    },
    '@expo/vector-icons': { FontAwesome5: 'FontAwesome5', Ionicons: 'Ionicons' },
    '../../lib/requestFormDraft': loadDraftStore(storage),
    'expo-router': {
      useFocusEffect: effect => react.useEffect(effect, [effect]),
      useLocalSearchParams: () => ({ edit: editId }), useNavigation: () => navigation,
      useRouter: () => ({ canGoBack: () => canGoBack, replace: route => routes.push(route), back: removeRoute }),
    },
    '../../components/ScreenHeader': 'ScreenHeader',
    '../../context/AuthContext': { useAuth: () => ({ user: { id: userId } }) },
    '../../context/RequestsContext': { useRequests: () => ({ addRequest: (...args) => { calls.push(args); return save(...args); } }) },
    '../../lib/requests': { loadRequest, requestError: error => error.message },
  };
  const exports = {};
  vm.runInNewContext(source, {
    exports, require: name => { assert.ok(name in mocks, `Unexpected dependency ${name}`); return mocks[name]; },
    setTimeout: callback => timers.push(callback), clearTimeout: id => { delete timers[id - 1]; },
  });
  function render() {
    cursor = 0;
    tree = exports.default();
    if (typeof tree.type === 'function') tree = tree.type(tree.props);
    effects.splice(0).forEach(effect => effect());
  }
  function find(parent, predicate, description) {
    const item = nodes(parent).find(predicate);
    assert.ok(item, `Missing ${description}`);
    return item;
  }
  function group(label) {
    return find(tree, n => n.type === 'View' && n.props.children.some(child =>
      child?.type === 'Text' && textOf(child) === label), label);
  }
  function field(label, type = 'TextInput') {
    return find(tree, n => n.type === type && n.props.accessibilityLabel === label, `${label} ${type}`);
  }
  function button(label) {
    return find(tree, n => n.type === 'Pressable' && (n.props.accessibilityLabel === label || textOf(n) === label), label);
  }
  function fill(label, value) { field(label).props.onChangeText(value); render(); }
  function press(label) {
    const control = button(label);
    assert.ok(!control.props.disabled, `${label} is disabled`);
    const result = control.props.onPress();
    render();
    return result;
  }
  function date(value) {
    const toggle = find(tree, n => n.props.accessibilityLabel?.startsWith('Posting expires,'), 'date selector');
    assert.equal(toggle.props['aria-expanded'], false);
    toggle.props.onPress();
    render();
    assert.equal(button(toggle.props.accessibilityLabel).props['aria-expanded'], true);
    const picker = find(tree, n => n.type === 'RequestExpiry', 'date picker');
    const expiry = {};
    vm.runInNewContext(expirySource, {
      exports: expiry, require: name => {
        if (name === 'react') return { ...react, useState: initial => [initial(), () => {}] };
        if (name === '../lib/campusTime') return campusTime;
        if (name === '../lib/serverClock') return { serverNow: now };
        return mocks[name];
      },
    });
    const selectedDays = nodes(expiry.default(picker.props)).filter(n => n.props.accessibilityState?.selected).map(textOf);
    if (value) picker.props.onSelect(campusTime.campusEndOfDay(value).toISOString());
    else removeRoute();
    render();
    return selectedDays;
  }
  async function submit() { await press(editId ? 'Save changes' : 'Post request'); render(); }
  async function settle() {
    await new Promise(resolve => setImmediate(resolve));
    render();
  }
  function removeRoute() {
    let prevented = false;
    for (const listener of removeListeners) listener({ data: { action: { type: 'GO_BACK' } }, preventDefault() { prevented = true; } });
    if (!prevented) routes.push('back');
    render();
  }
  function unmount() {
    for (const slot of slots) slot?.cleanup?.();
  }
  async function rejects(message) {
    await submit();
    assert.equal(calls.length, 0, 'invalid submission reached the save API');
    assert.match(textOf(tree), message);
  }
  render();
  return { calls, routes, timers, render, button, field, group, fill, press, date, submit, rejects,
    settle, removeRoute, hardwareBack: () => { if (!hardware()) removeRoute(); render(); },
    unmount, text: () => textOf(tree), nodes: () => nodes(tree) };
}

async function openForm(...args) {
  const form = makeForm(...args);
  await form.settle();
  return form;
}

module.exports = { openForm };

const categories = ['Delivery', 'Event help', 'Study help', 'Other'];
function relativeDay(offset) {
  const date = campusTime.campusPickerDay(Date.now());
  date.setDate(date.getDate() + offset);
  return date;
}
function fillTask(form, type = 'Delivery') {
  if (type !== 'Delivery') {
    form.press('Request type, Delivery');
    form.press(type);
  }
  form.fill('Title', '  Help needed  ');
  if (type === 'Delivery') {
    form.fill('From', '  Library  ');
    form.fill('To', '  Gym  ');
  } else form.fill('Location', '  AQ 3000  ');
  form.fill('Description', '  Help with my project  ');
}
function ready(form) {
  fillTask(form);
  form.press('Next');
  form.fill('Points per person', '20');
  form.date(relativeDay(2));
}

test('reopening after Android background recreation restores the right student’s unsent request', async () => {
  const storage = memoryStorage();
  const first = await openForm(undefined, { storage });
  fillTask(first, 'Study help');
  first.press('Next');
  first.fill('Points per person', '20');
  first.press('Increase people');
  const due = relativeDay(3);
  first.date(due);
  await first.settle();
  first.unmount();
  const other = await openForm(undefined, { storage, userId: 'someone-else' });
  assert.equal(other.field('Title').props.value, '');
  const reopened = await openForm(undefined, { storage });
  assert.ok(reopened.button('Request type, Study help'));
  assert.equal(reopened.field('Title').props.value, '  Help needed  ');
  assert.equal(reopened.field('Location').props.value, '  AQ 3000  ');
  assert.equal(reopened.field('Description').props.value, '  Help with my project  ');
  reopened.press('Next');
  assert.equal(reopened.field('People needed').props.value, '2');
  assert.equal(reopened.field('Points per person').props.value, '20');
  assert.equal(reopened.calls.length, 0);
  await reopened.submit();
  assert.equal(reopened.calls[0][0].deadlineAt, campusTime.campusEndOfDay(due).toISOString());
  const afterPost = await openForm(undefined, { storage });
  assert.equal(afterPost.field('Title').props.value, '');
});

test('an old Android pickup draft becomes Delivery without dropping its route', async () => {
  const storage = memoryStorage();
  const store = loadDraftStore(storage);
  const old = { ...store.emptyRequestForm };
  delete old.peopleNeeded;
  await store.saveRequestDraft(store.requestDraftKey('poster'), JSON.stringify(old), {
    ...old, selectedRequestType: 'Pickup', pickupLocation: 'Library', dropoffLocation: 'Mall',
  });
  const form = await openForm(undefined, { storage });
  assert.ok(form.button('Request type, Delivery'));
  assert.equal(form.field('From').props.value, 'Library');
  assert.equal(form.field('To').props.value, 'Mall');
});

for (const [type, details, expected] of [
  ['Event Help', { eventName: 'Open house', eventTask: 'Set up chairs', studyTopic: 'Unused' }, 'Open house\n\nSet up chairs'],
  ['Study Help', { courseOrSubject: 'CMPT 120', studyTopic: 'Recursion', eventTask: 'Unused' }, 'CMPT 120\n\nRecursion'],
]) {
  test('Android restores ' + type + ' details once into the editable new request description', async () => {
    const storage = memoryStorage();
    const store = loadDraftStore(storage);
    const old = { ...store.emptyRequestForm };
    delete old.peopleNeeded;
    const key = store.requestDraftKey('poster');
    await store.saveRequestDraft(key, JSON.stringify(old), {
      ...old, ...details, selectedRequestType: type, requestTitle: 'Help needed', roomLocation: 'AQ',
      description: 'Meet by the doors', pointsOffered: '15',
    });
    const form = await openForm(undefined, { storage });
    const description = expected + '\n\nMeet by the doors';
    assert.equal(form.field('Description').props.value, description);
    form.fill('Description', description + ' at noon');
    await form.settle();
    form.unmount();
    const reopened = await openForm(undefined, { storage });
    assert.equal(reopened.field('Description').props.value, description + ' at noon');
    reopened.press('Next');
    await reopened.submit();
    assert.equal(reopened.calls[0][0].description, description + ' at noon');
    assert.equal(await storage.getItem(key), null);
  });
}

for (const [category, details, field, replacement] of [
  ['EVENT HELP', { eventName: 'Open house', eventTask: 'Set up chairs' }, 'eventTask', 'Take photos instead'],
  ['STUDY HELP', { courseOrSubject: 'CMPT 120', studyTopic: 'Recursion' }, 'courseOrSubject', 'CMPT 125'],
]) {
  test('Android restores only unsaved ' + category + ' details when editing an existing request', async () => {
    const storage = memoryStorage();
    const store = loadDraftStore(storage);
    const row = {
      id: 'job', ownerId: 'poster', status: 'open', category, ...details, title: 'Help needed',
      description: 'Meet at the door', campus: 'Burnaby', roomLocation: 'AQ', points: 10,
      deadlineAt: relativeDay(3).toISOString(),
    };
    const key = store.requestDraftKey('poster', row.id);
    const initial = store.formFromRequest(row);
    const legacy = { ...initial };
    delete legacy.peopleNeeded;
    await store.saveRequestDraft(key, JSON.stringify(legacy), {
      ...legacy, [field]: replacement, description: 'Meet in the lobby',
    });
    const options = { storage, editId: row.id, loadRequest: async () => row };
    const form = await openForm(undefined, options);
    const description = replacement + '\n\nMeet in the lobby';
    assert.equal(form.field('Description').props.value, description);
    const migrated = JSON.parse(await storage.getItem(key));
    assert.equal(migrated.baseline, JSON.stringify(initial));
    assert.deepEqual(migrated.values, { ...initial, [field]: '', description });
    form.unmount();
    const reopened = await openForm(undefined, options);
    assert.equal(reopened.field('Description').props.value, description);
    reopened.fill('Description', description + ' at noon');
    reopened.press('Next');
    await reopened.submit();
    const [[request, id]] = reopened.calls;
    assert.equal(id, row.id);
    assert.equal(request.description, description + ' at noon');
    assert.equal(await storage.getItem(key), null);
  });
}

test('a previously upgraded draft keeps all text for editing when combined details exceed the limit', async () => {
  const storage = memoryStorage();
  const store = loadDraftStore(storage);
  const initial = store.emptyRequestForm;
  const description = 'x'.repeat(4000);
  await store.saveRequestDraft(store.requestDraftKey('poster'), JSON.stringify(initial), {
    ...initial, selectedRequestType: 'Study Help', courseOrSubject: '  ', studyTopic: 'Recursion',
    requestTitle: 'Tutor needed', roomLocation: 'AQ', description,
  });
  const form = await openForm(undefined, { storage });
  assert.equal(form.field('Description').props.value, 'Recursion\n\n' + description);
  form.press('Next');
  assert.match(form.text(), /Description must/);
  assert.equal(form.calls.length, 0);
});

test('Android keeps exact deadlines and asks before replacing an ambiguous legacy picker day', async t => {
  const previousZone = process.env.TZ;
  process.env.TZ = 'Asia/Tokyo';
  t.after(() => {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  });
  const savedInVancouver = '2027-01-03T20:00:00.000Z';
  assert.equal(new Date(savedInVancouver).getDate(), 4);
  const savedInTokyo = new Date(2027, 0, 3, 12).toISOString();
  assert.equal(savedInTokyo, '2027-01-03T03:00:00.000Z');
  const jan3 = campusTime.campusEndOfDay(new Date(2027, 0, 3)).toISOString();
  const row = {
    id: 'request-1', ownerId: 'poster', status: 'open', category: 'DELIVERY', title: 'Original',
    description: 'Deliver some books', pickupLocation: 'Library', dropoffLocation: 'Gym',
    campus: 'Burnaby', points: 10, deadlineAt: '2027-01-02T03:00:00+00:00',
  };
  for (const { edit, current, saved, knownDay } of [
    { saved: savedInVancouver },
    { edit: true, saved: savedInVancouver },
    { saved: savedInTokyo },
    { edit: true, saved: savedInTokyo },
    { current: true, saved: savedInTokyo }, // Upgraded after a title or points change.
    { edit: true, saved: row.deadlineAt, knownDay: 1 },
    { edit: true, saved: new Date(row.deadlineAt).toISOString(), knownDay: 1 },
    { saved: jan3, knownDay: 3 },
    { edit: true, saved: jan3, knownDay: 3 },
    { current: true, saved: jan3, knownDay: 3 },
  ]) {
    const storage = memoryStorage();
    const store = loadDraftStore(storage);
    const editId = edit ? row.id : undefined;
    const key = store.requestDraftKey('poster', editId);
    const initial = edit ? store.formFromRequest(row) : { ...store.emptyRequestForm };
    if (!current) {
      delete initial.peopleNeeded;
      if (edit) initial.description = row.description; // Pre-team drafts stored the unmodified description.
    }
    await storage.setItem(key, JSON.stringify({
      baseline: JSON.stringify(initial),
      values: { ...initial, requestTitle: 'Book delivery', description: row.description,
        pickupLocation: 'Library', dropoffLocation: 'Gym', pointsOffered: '10', deadlineAt: saved },
    }));
    const options = {
      storage, editId, loadRequest: async () => row, now: () => Date.parse('2026-12-30T12:00:00Z'),
    };
    let form = await openForm(undefined, options);
    assert.equal(form.field('Title').props.value, 'Book delivery');
    form.press('Next');
    const migrated = JSON.parse(await storage.getItem(key));
    assert.equal(migrated.values.deadlineAt, saved);
    assert.equal(migrated.values.peopleNeeded, '1');
    if (!knownDay) {
      assert.match(form.text(), /Choose date/);
      assert.match(form.text(), /didn’t save a time zone/);
      assert.doesNotMatch(form.text(), /Jan [234], 2027/);
      assert.deepEqual(form.date(null), [], 'The calendar must not select a guessed day');
      await form.rejects(/Choose an expiry date in Vancouver/);
      form.fill('Points per person', '12');
      await form.settle();
      form.unmount();
      assert.equal(JSON.parse(await storage.getItem(key)).values.deadlineAt, saved);
      form = await openForm(undefined, options);
      form.press('Next');
      assert.equal(form.field('Points per person').props.value, '12');
      await form.rejects(/Choose an expiry date in Vancouver/);
      form.date(new Date(2027, 0, 3));
      await form.settle();
      form.unmount();
      form = await openForm(undefined, options);
      form.press('Next');
    }
    assert.doesNotMatch(form.text(), /didn’t save a time zone/);
    assert.ok(form.text().includes(`Jan ${knownDay ?? 3}, 2027`), `Unexpected date for ${saved}`);
    assert.deepEqual(form.date(null), [String(knownDay ?? 3)]);
    await form.submit();
    assert.equal(form.calls[0][0].deadlineAt, knownDay ? saved : jan3);
    assert.equal(form.calls[0][1], editId);
    assert.equal(await storage.getItem(key), null);
    form.unmount();
  }
});

test('Android back closes the picker then returns to Task with the draft intact', async () => {
  const form = await openForm();
  ready(form);
  form.date(null);
  assert.match(form.text(), /Post request/);
  form.hardwareBack();
  assert.equal(form.field('Title').props.value, '  Help needed  ');
  form.press('Request type, Delivery');
  form.removeRoute();
  assert.equal(form.nodes().filter(n => n.props.accessibilityRole === 'radio').length, 0);
  form.press('People & points');
  assert.equal(form.field('Points per person').props.value, '20');
  form.press('Back');
  assert.equal(form.field('To').props.value, '  Gym  ');
  assert.equal(form.routes.length, 0);
});

test('leaving the form with Back discards a previously captured draft', async () => {
  for (const goBack of [
    form => form.nodes().find(node => node.props.accessibilityLabel === 'Back').props.onPress(),
    form => form.removeRoute(),
  ]) {
    const storage = memoryStorage();
    const form = await openForm(undefined, { storage });
    form.fill('Title', 'Old request');
    await form.settle();
    goBack(form);
    form.unmount();
    const reopened = await openForm(undefined, { storage });
    assert.equal(reopened.field('Title').props.value, '');
  }
});

test('Back without navigation history returns to Requests and discards the unsent draft', async () => {
  const storage = memoryStorage();
  const form = await openForm(undefined, { storage, canGoBack: false });
  form.fill('Title', 'Old request');
  await form.settle();
  form.nodes().find(node => node.props.accessibilityLabel === 'Back').props.onPress();
  assert.deepEqual(form.routes, ['/(tabs)/requests']);
  form.unmount();
  const reopened = await openForm(undefined, { storage });
  assert.equal(reopened.field('Title').props.value, '');
});

test('Back from a directly opened editor returns to an editable request or the Requests tab', async () => {
  const row = { id: 'request-1', ownerId: 'poster', category: 'DELIVERY', status: 'open' };
  for (const request of [row, null]) {
    const form = await openForm(undefined, { canGoBack: false, editId: row.id, loadRequest: async () => request });
    form.nodes().find(node => node.props.accessibilityLabel === 'Back').props.onPress();
    const [destination] = form.routes;
    if (request) {
      assert.equal(destination.pathname, '/requests/[id]');
      assert.equal(destination.params.id, row.id);
    } else {
      assert.equal(destination, '/(tabs)/requests');
    }
    form.unmount();
  }
});

test('an edit draft belongs to its request and is ignored if the saved request has changed', async () => {
  const storage = memoryStorage();
  const row = {
    id: 'request-1', ownerId: 'poster', status: 'open', category: 'DELIVERY',
    title: 'Pickup for lab', description: 'Meet me by the lab',
    campus: 'Surrey', roomLocation: 'Lab 3000', pickupLocation: 'Library',
    dropoffLocation: 'Lab 3000', points: 10, deadlineAt: relativeDay(3).toISOString(),
  };
  const options = { storage, editId: row.id, loadRequest: async () => row };
  const edit = await openForm(undefined, options);
  edit.fill('Title', 'New meeting spot');
  await edit.settle();
  edit.unmount();

  const newRequest = await openForm(undefined, { storage });
  assert.equal(newRequest.field('Title').props.value, '');
  newRequest.unmount();
  const anotherEdit = await openForm(undefined, { ...options, editId: 'request-2',
    loadRequest: async () => ({ ...row, id: 'request-2' }) });
  assert.equal(anotherEdit.field('Title').props.value, row.title);
  anotherEdit.unmount();

  const sameEdit = await openForm(undefined, options);
  assert.equal(sameEdit.field('Title').props.value, 'New meeting spot');
  sameEdit.unmount();
  row.points = 12;
  const refreshed = await openForm(undefined, options);
  assert.equal(refreshed.field('Title').props.value, row.title);
  refreshed.press('Next');
  assert.equal(refreshed.field('Points per person').props.value, '12');
});

for (const type of ['Delivery', 'Pickup', 'Event Help', 'Study Help']) {
  test('Android preserves hidden ' + type + ' location edits through draft restore, reopen and submission', async () => {
    const route = type === 'Delivery' || type === 'Pickup';
    for (const edit of [true, false]) {
      const storage = memoryStorage();
      const store = loadDraftStore(storage);
      const row = {
        id: 'job', ownerId: 'poster', status: 'open', category: type.toUpperCase(), title: 'Help needed',
        campus: 'Burnaby', roomLocation: 'Library lobby', description: 'Meet by the door', points: 10,
        deadlineAt: campusTime.campusEndOfDay(relativeDay(2)).toISOString(),
        ...(route && { pickupLocation: 'Bookstore', dropoffLocation: 'Gym', itemSize: 'Large' }),
      };
      const options = { storage, editId: edit ? row.id : undefined, loadRequest: async () => row };
      const key = store.requestDraftKey('poster', options.editId);
      const initial = edit ? { ...store.formFromRequest(row), description: row.description } : { ...store.emptyRequestForm };
      delete initial.peopleNeeded;
      await store.saveRequestDraft(key, JSON.stringify(initial), {
        ...initial, selectedRequestType: type, requestTitle: row.title, description: row.description, pointsOffered: '10',
        campus: 'Surrey', roomLocation: 'Station entrance', pickupLocation: 'Bookstore', dropoffLocation: 'Gym',
      });
      const location = route ? 'Surrey, Station entrance' : 'Surrey';
      const description = location + (edit && type === 'Delivery' ? ', Large item' : '') + '\n\nMeet by the door';
      const form = await openForm(undefined, options);
      assert.equal(form.field('Description').props.value, description);
      if (!route) assert.equal(form.field('Location').props.value, 'Station entrance');
      form.unmount();
      const reopened = await openForm(undefined, options);
      assert.equal(reopened.field('Description').props.value, description);
      reopened.fill('Description', description + ' at noon');
      reopened.press('Next');
      await reopened.submit();
      assert.equal(reopened.calls.length, 1, reopened.text());
      assert.equal(reopened.calls[0][0].description, description + ' at noon');
      assert.equal(await storage.getItem(key), null);
      reopened.unmount();
    }
  });
}

test('Android keeps a new legacy room without the default campus and ignores rooms from switching categories', async () => {
  const storage = memoryStorage();
  const store = loadDraftStore(storage);
  const old = { ...store.emptyRequestForm };
  delete old.peopleNeeded;
  await store.saveRequestDraft(store.requestDraftKey('poster'), JSON.stringify(old), {
    ...old, roomLocation: 'Loading bay', description: 'Bring the parcel',
  });
  const delivery = await openForm(undefined, { storage });
  assert.equal(delivery.field('Description').props.value, 'Loading bay\n\nBring the parcel');
  delivery.unmount();

  const current = await openForm(undefined, { storage });
  fillTask(current, 'Study help');
  current.press('Request type, Study help');
  current.press('Delivery');
  current.fill('Description', 'Deliver the posters');
  await current.settle();
  current.unmount();
  const restored = await openForm(undefined, { storage });
  assert.equal(restored.field('Description').props.value, 'Deliver the posters');
  restored.press('Request type, Delivery');
  restored.press('Study help');
  assert.equal(restored.field('Location').props.value, '  AQ 3000  ');
  restored.unmount();
});

test('Android replaces a previously restored delivery prefix once, ignoring rooms that repeat either stop', async () => {
  for (const roomLocation of [' Library ', 'GYM']) {
    const storage = memoryStorage();
    const store = loadDraftStore(storage);
    const row = {
      id: 'job', ownerId: 'poster', status: 'open', category: 'DELIVERY', title: 'Help needed',
      campus: 'Burnaby', roomLocation: 'Lobby', description: 'Bring the parcel', points: 10,
      pickupLocation: 'Library', dropoffLocation: 'Gym', itemSize: 'Large',
    };
    const initial = store.formFromRequest(row);
    const key = store.requestDraftKey('poster', row.id);
    await store.saveRequestDraft(key, JSON.stringify(initial), {
      ...initial, campus: 'Surrey', roomLocation, description: initial.description + ' at noon',
    });
    const options = { storage, editId: row.id, loadRequest: async () => row };
    const form = await openForm(undefined, options);
    assert.equal(form.field('Description').props.value, 'Surrey, Large item\n\nBring the parcel at noon');
    form.fill('Description', 'Only my edited instructions');
    await form.settle();
    form.unmount();
    const reopened = await openForm(undefined, options);
    assert.equal(reopened.field('Description').props.value, 'Only my edited instructions');
    reopened.unmount();
  }
});

test('an older delivery draft keeps all editable text when the added context exceeds 4000 characters', async () => {
  for (const preTeam of [true, false]) {
    const storage = memoryStorage();
    const store = loadDraftStore(storage);
    const row = {
      id: 'route', ownerId: 'poster', status: 'open', category: 'DELIVERY',
      title: 'Bring parcel', description: 'Meet me outside the lab',
      campus: 'Surrey', itemSize: 'Small', roomLocation: 'Library', pickupLocation: 'Library',
      dropoffLocation: 'Lab', points: 10, deadlineAt: relativeDay(3).toISOString(),
    };
    const before = { ...store.formFromRequest(row), description: row.description };
    if (preTeam) delete before.peopleNeeded;
    const oldText = 'x'.repeat(4000);
    await store.saveRequestDraft(store.requestDraftKey('poster', row.id), JSON.stringify(before), {
      ...before, description: oldText,
    });
    const options = { storage, editId: row.id, loadRequest: async () => row };
    const form = await openForm(undefined, options);
    assert.equal(form.field('Description').props.value, 'Surrey, Small item\n\n' + oldText);
    form.press('Next');
    assert.match(form.text(), /4000 characters/);
    form.fill('Description', 'Surrey, Small item at noon');
    await form.settle();
    form.unmount();
    const restored = await openForm(undefined, options);
    assert.equal(restored.field('Description').props.value, 'Surrey, Small item at noon');
    restored.unmount();
  }
});

test('a two-step delivery with no profile campus keeps its unsaved route on Android', async () => {
  const storage = memoryStorage();
  const row = {
    id: 'route', ownerId: 'poster', status: 'open', category: 'DELIVERY',
    title: 'Pick up lab notes', description: 'Meet me outside the lab',
    roomLocation: 'Library', pickupLocation: 'Library', dropoffLocation: 'Lab',
    peopleNeeded: 1, points: 10, deadlineAt: relativeDay(3).toISOString(),
  };
  const options = { storage, editId: row.id, loadRequest: async () => row };
  const edit = await openForm(undefined, options);
  edit.fill('To', 'Lab 3100');
  await edit.settle();
  edit.unmount();
  const restored = await openForm(undefined, options);
  assert.equal(restored.field('To').props.value, 'Lab 3100');
  restored.press('Next');
  await restored.submit();
  const [[post]] = restored.calls;
  assert.equal(post.campus, undefined);
  assert.equal(post.campusId, undefined);
  assert.equal(post.dropoffLocation, 'Lab 3100');
});

test('a failed submission still reopens with the unsaved values', async () => {
  const storage = memoryStorage();
  const form = await openForm(async () => { throw new Error('Offline'); }, { storage });
  ready(form);
  await form.submit();
  assert.match(form.text(), /Offline/);
  await form.settle();
  form.unmount();
  const retry = await openForm(undefined, { storage });
  assert.equal(retry.field('Title').props.value, '  Help needed  ');
  retry.press('Next');
  assert.equal(retry.field('Points per person').props.value, '20');
  assert.equal(retry.calls.length, 0);
});

test('a late success after unmount clears the posted draft but preserves subsequent changes', async () => {
  for (const newTitle of [null, 'A newer request']) {
    const storage = memoryStorage();
    let acknowledge;
    const sending = await openForm(() => new Promise(resolve => { acknowledge = resolve; }), { storage });
    ready(sending);
    await sending.settle();
    const sent = sending.press('Post request');
    sending.unmount();
    if (newTitle !== null) {
      const reopening = await openForm(undefined, { storage });
      reopening.fill('Title', newTitle);
      await reopening.settle();
      reopening.unmount();
    }
    acknowledge('posted-id');
    await sent;
    const afterAck = await openForm(undefined, { storage });
    assert.equal(afterAck.field('Title').props.value, newTitle ?? '');
    assert.equal(sending.routes.length, 0, 'an unmounted form cannot navigate a new session');
  }
});

test('clearing a request draft wins over earlier delayed writes, even after a storage error', async () => {
  const storage = memoryStorage();
  const write = storage.setItem;
  let release, writes = 0;
  storage.setItem = async (...args) => {
    if (++writes === 1) await new Promise(resolve => { release = resolve; });
    if (writes === 2) throw new Error('Write failed');
    await write(...args);
  };
  const store = loadDraftStore(storage);
  const key = store.requestDraftKey('poster');
  const save = title => store.saveRequestDraft(key, '', { ...store.emptyRequestForm, requestTitle: title });
  const first = save('First');
  const failed = assert.rejects(save('Second'), /Write failed/);
  const third = save('Third');
  const clear = store.clearRequestDraft(key);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 1, 'the second write must wait for the first');
  release();
  await Promise.all([first, failed, third, clear]);
  assert.equal(await store.readRequestDraft(key, ''), null);
});

test('an unreadable draft opens a blank usable request form', async () => {
  const storage = memoryStorage();
  const key = loadDraftStore(storage).requestDraftKey('poster');
  await storage.setItem(key, '{"incomplete');
  const form = await openForm(undefined, { storage });
  assert.equal(form.field('Title').props.value, '');
  form.fill('Title', 'Fresh draft');
  await form.settle();
  form.unmount();
  const reopened = await openForm(undefined, { storage });
  assert.equal(reopened.field('Title').props.value, 'Fresh draft');
});

test('Android names the controls and announces the selected type, step and error', async () => {
  const form = await openForm();
  const back = form.button('Back').props;
  assert.equal(back.accessibilityRole, 'button');
  assert.ok(back.style.width >= 48 && back.style.height >= 48);
  const selector = () => form.button('Request type, Delivery').props;
  assert.equal(selector().accessibilityState.expanded, false);
  assert.equal(selector()['aria-expanded'], false);
  form.press('Request type, Delivery');
  assert.equal(selector().accessibilityState.expanded, true);
  assert.equal(selector()['aria-expanded'], true);
  const options = form.nodes().filter(n => n.props.accessibilityRole === 'radio');
  assert.deepEqual(options.map(textOf), categories);
  assert.deepEqual(options.map(n => n.props['aria-checked']), [true, false, false, false]);
  form.press('Other');
  form.press('People & points');
  assert.match(form.text(), /Enter a title/);
  const alerts = form.nodes().filter(n => n.props.accessibilityRole === 'alert');
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].props.accessibilityLiveRegion, 'assertive');
  assert.equal(form.button('Task').props.accessibilityState.selected, true);
  assert.match(form.field('Title').props.accessibilityHint, /Enter a title/);
});

test('large text stacks numeric controls below their labels', async () => {
  for (const fontScale of [1, 2]) {
    const form = await openForm(undefined, { fontScale });
    ready(form);
    for (const label of ['People needed', 'Points per person']) {
      assert.equal(Object.assign({}, ...form.group(label).props.style).flexDirection, fontScale === 1 ? 'row' : 'column');
      assert.equal(form.field(label).props.inputMode, 'numeric');
      assert.equal(form.field(label).props.keyboardType, 'number-pad');
    }
  }
});

test('edit loading allows retry on failure and preserves legacy Pickup, exact expiry and size', async () => {
  let attempts = 0;
  const deadlineAt = relativeDay(5).toISOString();
  const form = makeForm(undefined, { editId: 'job', loadRequest: async () => {
    if (++attempts === 1) throw new Error('Could not load request');
    return {
      id: 'job', ownerId: 'poster', status: 'open', category: 'PICKUP', title: 'Pick up a book',
      description: 'Bring it to the atrium', pickupLocation: 'Library', dropoffLocation: 'Atrium',
      campus: 'Surrey', itemSize: 'Large', isUrgent: true, points: 10, deadlineAt,
    };
  } });
  assert.match(form.text(), /Loading request/);
  assert.doesNotMatch(form.text(), /Retry|Next/);
  await form.settle();
  assert.match(form.text(), /Could not load request/);
  form.press('Retry loading request');
  await form.settle();
  assert.equal(form.button('Request type, Delivery').props.disabled, true);
  form.press('Next');
  assert.equal(form.field('People needed').props.value, '1');
  await form.submit();
  const [[request, id]] = form.calls;
  assert.equal(id, 'job');
  assert.equal(request.category, 'PICKUP');
  assert.equal(request.deadlineAt, deadlineAt);
  assert.equal(request.itemSize, 'Large');
  assert.equal(request.isUrgent, true);
  assert.equal(request.dropoffLocation, 'Atrium');
});

for (const type of categories) {
  test(`${type} submits just the selected type's fields, with a per-person quote`, async () => {
    const form = await openForm();
    form.fill('From', 'Hidden');
    fillTask(form, type);
    form.press('Next');
    assert.equal(form.field('People needed').props.value, '1');
    assert.match(form.text(), /Students who see your post can see your SFU verification status/);
    assert.equal(form.button('Decrease people').props.disabled, true);
    form.fill('Points per person', '30');
    assert.match(form.text(), /30 ptsTotal for 1 person/);
    form.press('Increase people');
    form.press('Increase people');
    form.press('Decrease people');
    assert.match(form.text(), /60 ptsTotal for 2 people/);
    await form.submit();
    const [[request]] = form.calls;
    assert.equal(request.ownerId, 'poster');
    assert.equal(request.category, type.toUpperCase());
    assert.equal(request.peopleNeeded, 2);
    assert.equal(request.points, 30);
    assert.equal(request.title, 'Help needed');
    assert.equal(request.description, 'Help with my project');
    assert.equal(request.deadlineAt, campusTime.campusEndOfDay(relativeDay(1)).toISOString());
    assert.equal(request.roomLocation, type === 'Delivery' ? 'Library' : 'AQ 3000');
    assert.equal(request.pickupLocation, type === 'Delivery' ? 'Library' : undefined);
    assert.equal(request.dropoffLocation, type === 'Delivery' ? 'Gym' : undefined);
    for (const key of ['campus', 'eventName', 'eventTask', 'courseOrSubject', 'studyTopic']) assert.equal(request[key], undefined);
  });
}

test('both Next and the second tab require trimmed, bounded task details', async () => {
  for (const [label, values, pattern] of [
    ['Title', [' ', 'a'.repeat(121)], /title of 1/],
    ['Description', [' '.repeat(10), '123456789', 'x'.repeat(4001)], /Description must/],
    ['From', ['', 'a'.repeat(241)], /pickup location/],
    ['To', [' ', 'a'.repeat(241)], /destination/],
    ['Location', [' ', 'a'.repeat(241)], /Enter a location/],
  ]) {
    const form = await openForm();
    fillTask(form, label === 'Location' ? 'Other' : 'Delivery');
    for (const value of values) {
      form.fill(label, value);
      for (const step of ['Next', 'People & points']) {
        form.press(step);
        assert.match(form.text(), pattern);
        assert.doesNotMatch(form.text(), /Post request/);
      }
    }
  }
  for (const [title, description] of [['T', '1234567890'], ['T'.repeat(120), 'x'.repeat(4000)]]) {
    const form = await openForm();
    fillTask(form);
    form.fill('Title', title);
    form.fill('Description', description);
    form.press('Next');
    form.fill('Points per person', '10');
    await form.submit();
    assert.equal(form.calls[0][0].title, title);
    assert.equal(form.calls[0][0].description, description);
  }
});

test('the default day follows the server in Vancouver and an open draft can expire', async () => {
  let server = Date.parse('2027-01-01T06:00:00Z');
  const form = await openForm(undefined, { now: () => server });
  fillTask(form);
  form.press('Next');
  form.fill('Points per person', '25');
  assert.match(form.text(), /Jan 1, 2027/);
  server = Date.parse('2027-01-02T08:00:00Z');
  await form.rejects(/date that hasn/);
  form.date(campusTime.campusPickerDay(server));
  await form.submit();
  // Check Vancouver wall time independently of the host's January UTC offset.
  const deadline = new Date(form.calls[0][0].deadlineAt);
  const local = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Vancouver', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
  }).formatToParts(deadline);
  assert.deepEqual(Object.fromEntries(local.filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)])),
    { year: 2027, month: 1, day: 2, hour: 23, minute: 59, second: 59 });
  assert.equal(deadline.getUTCMilliseconds(), 999);
});

test('pasted quantities must be positive whole decimal digits and totals must fit the wallet', async () => {
  for (const field of ['People needed', 'Points per person']) {
    const form = await openForm();
    ready(form);
    for (const value of [' ', '0', '-1', '3.5', '1e2', '0x10', '1.00000000000000001', 'abc', '2147483648']) {
      form.fill(field, value);
      await form.rejects(/whole/);
    }
  }
  const form = await openForm();
  ready(form);
  form.fill('Points per person', '2147483647');
  form.press('Increase people');
  await form.rejects(/whole/);
  form.press('Decrease people');
  await form.submit();
  assert.equal(form.calls[0][0].points, 2147483647);
});

test('the poster can correct an unaffordable reward without re-entering the request', async () => {
  const form = await openForm(async payload => {
    if (payload.points > 10) {
      throw Object.assign(new Error('You have 10 available points. Offer no more than this amount.'), { code: 'P0002' });
    }
    return 'affordable-id';
  });
  ready(form);
  await form.submit();
  assert.match(form.text(), /10 available points/);
  assert.equal(form.routes.length, 0);
  form.fill('Points per person', '10');
  await form.submit();
  assert.deepEqual(form.calls.map(([payload]) => payload.points), [20, 10]);
  assert.match(form.text(), /Request posted/i);
});

test('the save service binds the quote to the original student even if the account switches', async () => {
  const service = {};
  let active = 'poster', switchDuringRead = false, writes = 0;
  const supabase = {
    auth: { getSession: async () => ({ data: { session: { user: { id: active }, access_token: 'fixture' } } }) },
    rpc(name, { p_payload: payload }) {
      writes++;
      assert.equal(name, 'save_my_request');
      assert.equal(payload.category, 'other');
      assert.equal(payload.people_needed, 3);
      assert.equal(payload.points, 20);
      assert.equal(payload.campus_id, undefined);
      assert.deepEqual(Object.keys(payload.details), []);
      return { setHeader: (name, value) => {
        assert.equal(name, 'Authorization');
        assert.equal(value, 'Bearer fixture');
        return { data: 'saved' };
      } };
    },
  };
  const mocks = {
    './supabase': { supabase }, './offers': {}, './serverClock': { serverNow: Date.now },
    './profiles': { getCampuses: () => assert.fail('Two-step requests use the profile campus') },
    './points': { readWallet: async id => {
      assert.equal(id, 'poster');
      if (switchDuringRead) active = 'other';
      return { available: 60 };
    } },
  };
  vm.runInNewContext(compile(path.resolve(__dirname, '../src/lib/requests.ts')), {
    exports: service, require: name => mocks[name],
  });
  const input = { ownerId: 'poster', category: 'OTHER', peopleNeeded: 3, points: 20 };
  await assert.rejects(service.saveRequest({ ...input, points: 21 }), { code: 'P0002' });
  await assert.rejects(service.saveRequest({ ...input, peopleNeeded: 0 }), /number of people/);
  switchDuringRead = true;
  await assert.rejects(service.saveRequest(input), /account changed/);
  await assert.rejects(service.saveRequest(input), /account changed/);
  assert.equal(writes, 0);
  switchDuringRead = false;
  active = 'poster';
  assert.equal(await service.saveRequest(input), 'saved');
  assert.equal(writes, 1);
});

test('failed saves preserve the draft and retry is protected against duplicate taps', async () => {
  let resolveRetry, attempts = 0;
  const form = await openForm(async () => {
    if (++attempts === 1) throw new Error('Unable to reach requests');
    return new Promise(resolve => { resolveRetry = resolve; });
  });
  ready(form);
  await form.submit();
  assert.match(form.text(), /Unable to reach requests/);
  const fingerprint = ({ createdAt, ...draft }) => draft;
  form.press('Task');
  assert.equal(form.field('Title').props.value, '  Help needed  ');
  form.press('Next');
  assert.equal(form.field('Points per person').props.value, '20');
  const onPress = form.button('Post request').props.onPress;
  const retry = onPress();
  await onPress(); // A second tap before React can redraw the disabled button.
  form.render();
  assert.equal(form.button('Posting…').props.disabled, true);
  assert.equal(form.calls.length, 2);
  assert.deepEqual(fingerprint(form.calls[0][0]), fingerprint(form.calls[1][0]));
  resolveRetry('retry-id');
  await retry;
  form.render();
  assert.equal(form.button('Request posted').props.disabled, true);
  assert.equal(form.timers.length, 1);
  form.timers[0]();
  assert.equal(form.routes[0].pathname, '/requests/[id]');
  assert.equal(form.routes[0].params.id, 'retry-id');
});
