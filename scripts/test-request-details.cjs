/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const { openForm } = require('./test-create-request-form.cjs');
const { harness: mountOffers } = require('./test-request-offers-lifecycle.cjs');

function compile(file) {
  const fileName = path.resolve(__dirname, '../src', file);
  return ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;
}
const code = compile('app/requests/[id].tsx');

function row(overrides = {}) {
  return { id: 'r1', ownerId: 'owner', status: 'open', category: 'DELIVERY', offerRound: 3,
    title: 'Test request', description: 'Bring the parcel', location: 'Burnaby Campus, AQ 3000',
    campus: 'Burnaby', roomLocation: 'AQ 3000',
    createdAt: '2027-01-04T16:00:00Z', deadlineAt: '2027-01-06T20:00:00Z',
    timeLabel: 'Fallback deadline', points: 20, ...overrides };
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

function screen({ userId = 'owner', requestId = 'r1', control } = {}) {
  const reads = [], writes = [], alerts = [], routes = [];
  const timers = new Set(), backHandlers = new Set();
  const router = { canGoBack: () => true, back: () => routes.push('back'), push: route => routes.push(route) };
  let slots = [], cursor, tree, dirty = true, focused = true, innerKey;
  let invalidations = 0;
  let user = userId ? { id: userId } : null;

  const react = {
    createElement(type, props, ...children) {
      if (typeof type === 'function' && type.name === 'CampusRoute') return type(props);
      return { type, props: { ...props, children } };
    },
    useState(initial) {
      const i = cursor++;
      const slot = slots[i] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [slot.value, next => {
        const value = typeof next === 'function' ? next(slot.value) : next;
        if (!Object.is(slot.value, value)) { slot.value = value; dirty = true; }
      }];
    },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useCallback(callback, deps) {
      const i = cursor++;
      if (!slots[i] || !deps.every((dep, index) => Object.is(dep, slots[i].deps[index]))) slots[i] = { callback, deps };
      return slots[i].callback;
    },
  };
  function pending(list, kind, args) {
    return new Promise((resolve, reject) => { list.push({ kind, args, resolve, reject }); });
  }
  const modules = {
    '@/context/ConfirmationProvider': { useConfirmation: () => (title, message, cancel, action) =>
      alerts.push({ title, message, cancel, action }) },
    '@/components/RequestLayout': { __esModule: true, default: "View" },
    '@/components/LoadingState': require('./loading-test-mock.cjs'),
    '../../lib/useDirectAdmin': { useDirectAdmin: () => ({ allowed: false, open() {} }) },
    react,
    'react-native': {
      ...Object.fromEntries(['Pressable', 'Text', 'View', 'ScrollView', 'RefreshControl'].map(name => [name, name])),
      Platform: { OS: 'android' },
      BackHandler: { addEventListener(name, handler) {
        assert.equal(name, 'hardwareBackPress');
        backHandlers.add(handler);
        return { remove: () => backHandlers.delete(handler) };
      } },
      StyleSheet: { create: styles => styles },
      useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
    },
    '@expo/vector-icons': { Ionicons: 'Ionicons' },
    'expo-router': {
      useFocusEffect: callback => {
        const slot = slots[cursor++] ??= { focus: true };
        slot.next = callback;
      },
      useLocalSearchParams: () => ({ id: requestId }),
      useRouter: () => router,
    },
    '../../context/AuthContext': { useAuth: () => ({ user }) },
    '../../context/RequestsContext': { useRequests: () => ({ invalidate: () => { invalidations++; } }) },
    '../../lib/serverClock': { serverNow: () => Date.parse('2027-01-05T20:00:00Z') },
    '../../lib/offers': { changeRequestTeam: (...args) => pending(writes, 'team', args) },
    '../../lib/requests': {
      loadRequest: (...args) => pending(reads, 'load', args),
      cancelRequest: (...args) => pending(writes, 'cancel', args),
      setRequestArchived: (...args) => pending(writes, 'archive', args),
      requestError: error => error.message,
    },
  };
  for (const name of ['ScreenHeader', 'RequestOffers', 'ReopenRequest', 'RequestCompletion', 'RequestRating', 'RequestConversation', 'RequestMascot', 'RequestLandscape']) {
    modules['../../components/' + name] = name;
  }
  if (control) {
    const calendar = {};
    vm.runInNewContext(compile('lib/campusTime.ts'), { exports: calendar });
    modules['../lib/campusTime'] = calendar;
    modules['../lib/serverClock'] = modules['../../lib/serverClock'];
    modules['../context/AuthContext'] = modules['../../context/AuthContext'];
    modules['../context/RequestsContext'] = modules['../../context/RequestsContext'];
    modules['@react-native-community/datetimepicker'] = 'DateTimePicker';
    modules['../lib/offers'] = { reopenRequest: (...args) => pending(writes, 'reopen', args) };
    modules['../lib/points'] = {
      loadRequestReservation: (...args) => pending(reads, 'reservation', args),
      completeRequest: (...args) => pending(writes, 'complete', args),
    };
  }
  const exports = {};
  const source = control ? compile('components/' + control.type + '.tsx') : code;
  vm.runInNewContext(source, { exports, require(name) { assert.ok(name in modules, 'Unexpected import ' + name); return modules[name]; },
    setInterval: callback => { timers.add(callback); return callback; }, clearInterval: callback => timers.delete(callback) });

  function render() {
    let count = 0;
    while (dirty) {
      assert.ok(++count < 50, 'Render loop should settle');
      dirty = false;
      cursor = 0;
      tree = exports.default(control?.props);
      if (typeof tree.type === 'function') {
        if (tree.props.key !== innerKey) {
          for (const slot of slots) slot.cleanup?.();
          slots = [];
          innerKey = tree.props.key;
        }
        cursor = 0;
        tree = tree.type(tree.props);
      }
      for (const slot of slots) {
        if (!slot.focus || slot.next === slot.effect) continue;
        slot.cleanup?.();
        slot.effect = slot.next;
        slot.cleanup = focused ? slot.effect() : undefined;
      }
    }
  }
  async function settle() { render(); await new Promise(setImmediate); render(); }
  function blur() {
    focused = false;
    for (const slot of slots) if (slot.focus) { slot.cleanup?.(); slot.cleanup = undefined; }
    render();
  }
  function focus() {
    focused = true;
    for (const slot of slots) if (slot.focus) slot.cleanup = slot.effect();
    render();
  }
  function hardwareBack() {
    const handled = [...backHandlers].reverse().some(listener => listener());
    render();
    return handled;
  }
  function switchTo(id, routeId) { user = id ? { id } : null; requestId = routeId; dirty = true; render(); }
  const button = label => nodes(tree).find(n => n.type === 'Pressable' && (textOf(n) === label || n.props.accessibilityLabel === label));
  const component = type => nodes(tree).find(n => n.type === type);
  function press(label) {
    const found = button(label);
    assert.ok(found && !found.props.disabled, 'Expected enabled button ' + label);
    found.props.onPress(); render();
  }
  function confirm(label) {
    const prompt = alerts.at(-1);
    if (prompt.cancel === label) return;
    assert.equal(prompt.action.text, label);
    prompt.action.onPress(); render();
  }
  function pull() { component('ScrollView').props.refreshControl.props.onRefresh(); render(); }
  function tick() { for (const callback of timers) callback(); render(); }
  render();
  return { reads, writes, alerts, routes, settle, blur, focus, switchTo, button, component, press, confirm, pull, tick, hardwareBack,
    text: () => textOf(tree), invalidations: () => invalidations };
}

async function show(app, data) { app.reads.at(-1).resolve(data); await app.settle(); }

test('load errors can be retried and unavailable requests retain the offers entry point', async () => {
  const app = screen({ requestId: ['r1'] });
  assert.deepEqual(app.reads[0].args, ['r1']);
  assert.equal(app.component('LoadingSkeleton')?.props.label, 'Loading request…');
  assert.equal(app.button('Retry'), undefined);
  app.reads[0].reject(Error('Connection lost'));
  await app.settle();
  assert.match(app.text(), /Unable to load request.*Connection lost/);
  assert.equal(app.component('LoadingSkeleton'), undefined, 'Errors must replace the initial placeholder');
  assert.equal(app.component('RequestOffers'), undefined);
  app.press('Retry');
  await show(app, null);
  assert.match(app.text(), /Request unavailable/);
  assert.equal(app.component('RequestOffers').props.requestId, 'r1');
  app.press('Retry');
  await show(app, row());
  assert.match(app.text(), /Test request/);
  assert.equal(app.button('Retry'), undefined);
});

function vancouverTime(value) {
  return new Date(value).toLocaleTimeString('en-US', {
    timeZone: 'America/Vancouver', hour: 'numeric', minute: '2-digit',
  });
}

test('students see category details, campus route, Vancouver times and per-helper points', async () => {
  const cases = [
    ['DELIVERY', { pickupLocation: 'Library', dropoffLocation: 'Dining Hall' }, ['Delivery', 'PickupLibrary', 'Drop-offDining Hall']],
    ['PICKUP', { pickupLocation: 'Gym', dropoffLocation: 'Bus loop' }, ['Delivery', 'PickupGym', 'Drop-offBus loop']],
    ['EVENT HELP', { eventName: 'Open house', eventTask: 'Set up chairs' }, ['Event help', 'Open house', 'Set up chairs']],
    ['STUDY HELP', { courseOrSubject: 'CMPT 120', studyTopic: 'Recursion' }, ['Study help', 'CMPT 120', 'Recursion']],
    ['OTHER', { peopleNeeded: 1 }, ['Other']],
  ];
  for (const [category, details, expected] of cases) {
    const app = screen({ userId: 'viewer' });
    const request = row({ category, ...details, isUrgent: true });
    await show(app, request);
    for (const part of ['Urgent', request.title, request.description, request.campus, request.roomLocation,
      '20 pts per helper', ...expected]) assert.ok(app.text().includes(part), part);
    assert.ok(app.text().includes(`PostedJan 4, ${vancouverTime(request.createdAt)}`));
    assert.ok(app.text().includes(`ExpiresJan 6, ${vancouverTime(request.deadlineAt)}`));
    assert.equal(app.component('RequestOffers').props.request, request);
    assert.equal(app.button('Details'), undefined);
    assert.doesNotMatch(app.text(), /Item\/Task Size|Fallback deadline/);
  }
});

test('delivery details show each stop once and hide legacy size and campus fields only on new posts', async () => {
  const delivery = { roomLocation: 'Bookstore', pickupLocation: 'Bookstore', dropoffLocation: 'Library', itemSize: 'Medium' };
  const owner = screen();
  await show(owner, row({ ...delivery, status: 'accepted', peopleNeeded: 2, selectedHelperCount: 1 }));
  owner.press('Details');
  assert.ok(owner.component('RequestLandscape'));
  assert.match(owner.text(), /PickupBookstoreDrop-offLibrary.*1 of 2 selected/);
  assert.equal(owner.text().split('Bookstore').length, 2);
  assert.doesNotMatch(owner.text(), /Medium item|Burnaby/);
  const legacy = screen({ userId: 'viewer' });
  await show(legacy, row(delivery));
  assert.match(legacy.text(), /Burnaby.*Medium item/);
  const edited = screen({ userId: 'viewer' });
  await show(edited, row({ ...delivery, category: 'PICKUP', peopleNeeded: 1, roomLocation: 'AQ 3000' }));
  assert.match(edited.text(), /PickupBookstoreDrop-offLibrary.*Burnaby, AQ 3000.*Medium item/);
});

test('editing a delivery keeps legacy details visible once without inventing new delivery details', async () => {
  for (const legacy of [true, false]) {
    const request = row({
      pickupLocation: 'Bookstore', dropoffLocation: 'Library',
      roomLocation: legacy ? 'AQ 3000' : 'Bookstore', itemSize: legacy ? 'Large' : 'Small',
      peopleNeeded: legacy ? undefined : 1,
    });
    const options = { userId: request.ownerId, editId: request.id, loadRequest: async () => request,
      now: () => Date.parse('2027-01-05T20:00:00Z') };
    const form = await openForm(undefined, options);
    const description = (legacy ? 'Burnaby, AQ 3000, Large item\n\n' : '') + request.description;
    assert.equal(form.field('Description').props.value, description);
    form.fill('Title', 'Pick up the parcel');
    form.press('Next');
    await form.submit();
    const [[changes, id]] = form.calls;
    assert.equal(id, request.id);
    assert.equal(changes.peopleNeeded, 1);
    form.unmount();
    // The server retains the campus and size but sets room_location to the pickup stop.
    const edited = { ...request, ...changes, campus: request.campus, roomLocation: changes.pickupLocation };
    const viewer = screen({ userId: 'viewer' });
    await show(viewer, edited);
    assert.ok(viewer.text().includes(description));
    assert.equal(viewer.text().split('Burnaby').length, legacy ? 2 : 1);
    assert.doesNotMatch(viewer.text(), /Small item/);
    const reopened = await openForm(undefined, { ...options, loadRequest: async () => edited });
    assert.equal(reopened.field('Description').props.value, description);
    reopened.unmount();
  }
});

test('active owners start in Offers and return there using either back control', async () => {
  for (const status of ['open', 'accepted']) {
    const app = screen();
    const request = row({ status, deadlineAt: '2027-01-06T04:00:00Z' });
    await show(app, request);
    assert.ok(app.text().includes(`20 pts per helperEnds today at ${vancouverTime(request.deadlineAt)}`));
    assert.equal(app.component('RequestOffers').props.request, request);
    assert.equal(app.button('Cancel Request'), undefined);
    assert.equal(app.hardwareBack(), false);
    app.press('Details');
    assert.equal(app.component('RequestOffers'), undefined);
    assert.ok(app.button('Cancel Request'));
    app.press('Back');
    assert.equal(app.component('RequestOffers').props.request, request);
    app.press('Details');
    assert.equal(app.hardwareBack(), true);
    assert.equal(app.component('RequestOffers').props.request, request);
    assert.equal(app.hardwareBack(), false);
    assert.deepEqual(app.routes, []);
    assert.equal(app.reads.length, 1, 'switching views should keep the same request');
    app.press('Back');
    assert.deepEqual(app.routes, ['back']);
  }
});

test('the offer draft survives a team poll but resets on changed terms, account or request', async () => {
  const app = screen({ userId: 'viewer' });
  const request = row({ status: 'accepted', teamRevision: 1, selectedHelperCount: 1 });
  await show(app, request);
  const key = () => app.component('RequestOffers').props.key;
  const original = key();
  app.tick();
  await show(app, { ...request, teamRevision: 2, selectedHelperCount: 2 });
  assert.equal(key(), original);
  for (const terms of [{ points: 40 }, { offerRound: 4 }]) {
    app.tick();
    await show(app, { ...request, ...terms });
    assert.notEqual(key(), original);
  }
  app.switchTo('another', request.id);
  await show(app, request);
  assert.notEqual(key(), original);
  app.switchTo('viewer', 'r2');
  await show(app, { ...request, id: 'r2' });
  assert.notEqual(key(), original);
});

test('a delayed or lost completion response refreshes only the current Details screen', async () => {
  for (const outcome of ['confirmed', 'lost', 'blur', 'other user', 'other request']) {
    const app = screen();
    const accepted = row({ status: 'accepted', teamRevision: 4, peopleNeeded: 1, selectedHelperCount: 1 });
    await show(app, accepted);
    const offers = mountOffers(app.component('RequestOffers').props);
    await offers.settle();
    assert.ok(offers.panel().ready);
    offers.panel().team('complete');
    assert.equal(offers.mutations[0].action, 'complete');
    assert.equal(offers.mutations[0].request, accepted);

    app.press('Details');
    assert.equal(app.component('RequestOffers'), undefined);
    offers.blur(); // Run RequestOffers focus cleanup on unmount.
    assert.match(app.text(), /Status1 of 1 selected/);
    assert.equal(app.reads.length, 1);
    if (outcome === 'blur') app.blur();
    if (outcome === 'other user') app.switchTo('viewer', 'r1');
    if (outcome === 'other request') app.switchTo('owner', 'r2');
    const before = app.reads.length;
    if (outcome === 'confirmed') offers.mutations[0].resolve();
    else offers.mutations[0].reject(Error('Network request failed'));
    await app.settle();
    assert.equal(offers.mutations.length, 1, 'never repeat the transfer');
    assert.equal(offers.invalidations(), outcome === 'confirmed' ? 1 : 0);
    assert.equal(offers.calls.length, 1, 'the unmounted list must not reload');
    if (outcome !== 'lost' && outcome !== 'confirmed') {
      assert.equal(app.reads.length, before, 'an unfocused or replaced parent must not reload');
      continue;
    }
    assert.equal(app.reads.length, 2, 'completion must immediately reload the focused request');
    assert.doesNotMatch(app.text(), /StatusCompleted/, 'wait for the server to confirm completion');
    await show(app, { ...accepted, status: 'completed', teamRevision: 5 });
    assert.match(app.text(), /StatusCompleted/);
    assert.ok(app.button('Archive Request'));
    assert.equal(app.button('Cancel Request'), undefined);
  }
});

test('legacy completion refreshes the parent after switching to Details, but never a different screen', async () => {
  for (const outcome of ['confirmed', 'lost', 'blur', 'other user', 'other request']) {
    const app = screen();
    await show(app, row({ status: 'accepted' }));
    const action = screen({ control: app.component('RequestCompletion') });
    await show(action, { status: 'reserved', amount: 20, helper_id: 'helper' });
    action.press('Confirm completion');
    action.confirm('Confirm and transfer');
    assert.deepEqual(action.writes[0].args, ['owner', 'r1', 3]);
    app.press('Details');
    assert.equal(app.component('RequestCompletion'), undefined);
    action.blur();
    if (outcome === 'blur') app.blur();
    if (outcome === 'other user') app.switchTo('viewer', 'r1');
    if (outcome === 'other request') app.switchTo('owner', 'r2');
    const before = app.reads.length;
    if (outcome === 'confirmed') action.writes[0].resolve();
    else action.writes[0].reject(Error('Network request failed'));
    await app.settle();
    assert.equal(action.writes.length, 1, 'never repeat the transfer');
    assert.equal(action.invalidations(), outcome === 'confirmed' ? 1 : 0);
    assert.equal(action.reads.length, 1, 'no reservation refresh after unmount');
    if (outcome !== 'confirmed' && outcome !== 'lost') {
      assert.equal(app.reads.length, before, 'only the focused parent may refresh');
      continue;
    }
    assert.deepEqual(app.reads.map(call => call.args[0]), ['r1', 'r1']);
    assert.doesNotMatch(app.text(), /StatusCompleted/);
    await show(app, row({ status: 'completed' }));
    assert.match(app.text(), /StatusCompleted/);
    assert.equal(app.button('Cancel Request'), undefined);
  }
});

for (const outcome of ['confirmed', 'lost']) {
  test('legacy reopening refreshes the replacement Offers list after a ' + outcome + ' response', async () => {
    const app = screen();
    await show(app, row({ status: 'accepted' }));
    app.press('Details');
    const action = screen({ control: app.component('ReopenRequest') });
    action.press('Reopen for new offers');
    action.confirm('Reopen request');
    assert.deepEqual(action.writes[0].args.slice(0, 3), ['owner', 'r1', 3]);
    app.press('Offers');
    assert.equal(app.component('ReopenRequest'), undefined);
    action.blur();
    const props = () => app.component('RequestOffers').props;
    const list = mountOffers(props());
    await list.settle();
    assert.equal(list.panel().rows.length, 1);
    list.rows.set('owner', []);
    if (outcome === 'confirmed') action.writes[0].resolve();
    else action.writes[0].reject(Error('Network request failed'));
    await app.settle();
    assert.equal(action.writes.length, 1, 'never repeat the reopen');
    assert.equal(action.invalidations(), outcome === 'confirmed' ? 1 : 0);
    assert.equal(app.reads.length, 2);
    list.updateProps(props());
    await list.settle();
    assert.equal(list.panel().rows.length, 0, 'the previous round must not linger after reopening');
    await show(app, row({ offerRound: 4 }));
    assert.equal(props().request.offerRound, 4);
    assert.equal(app.component('RequestCompletion'), undefined);
  });
}

test('returning to Offers before a decline commits reloads the replacement list', async () => {
  const app = screen();
  const request = row({ teamRevision: 1, points: 10 });
  await show(app, request);
  const props = () => app.component('RequestOffers').props;
  const initial = mountOffers(props());
  const rows = initial.rows.get('owner');
  Object.assign(rows[0], { status: 'pending', request_status: 'open' });
  initial.blur(); initial.focus();
  await initial.settle();
  initial.panel().decide('rejected', initial.panel().rows[0]);
  initial.alerts.at(-1).action.onPress();
  app.press('Details');
  initial.blur();
  app.press('Offers');
  const reopened = mountOffers(props());
  reopened.rows.set('owner', rows);
  reopened.blur(); reopened.focus();
  await reopened.settle();
  assert.equal(reopened.panel().rows[0].status, 'pending');

  initial.mutations[0].resolve();
  await app.settle();
  await show(app, request); // Declining an offer leaves the request revision unchanged.
  reopened.updateProps(props());
  await reopened.settle();
  assert.equal(reopened.panel().rows[0].status, 'rejected');
});

test('owner controls follow request status and other students cannot edit or cancel', async () => {
  const actions = ['Edit Request', 'Cancel Request', 'Archive Request', 'Restore Request'];
  const cases = [
    ['open', false, actions.slice(0, 2)], ['accepted', false, ['Cancel Request']],
    ['completed', false, ['Archive Request']], ['expired', false, ['Archive Request']],
    ['cancelled', false, ['Archive Request']], ['cancelled', true, ['Restore Request']],
  ];
  for (const [status, archived, expected] of cases) {
    for (const userId of ['owner', 'viewer']) {
      const app = screen({ userId });
      await show(app, row({ status, ownerArchivedAt: archived ? '2026-10-01' : null }));
      assert.equal(Boolean(app.component('RequestCompletion')), ['accepted', 'completed'].includes(status));
      if (userId === 'owner' && ['open', 'accepted'].includes(status)) app.press('Details');
      else assert.equal(app.button('Details'), undefined);
      assert.doesNotMatch(app.text(), /90 days/, 'Reopened requests keep their history');
      assert.deepEqual(actions.filter(label => app.button(label)), userId === 'owner' ? expected : [], userId + '/' + status);
      if (app.button('Edit Request')) {
        app.press('Edit Request');
        assert.equal(app.routes[0].pathname, '/requests/create');
        assert.equal(app.routes[0].params.edit, 'r1');
      }
    }
  }
});

test('details connect past job messages and ratings to the displayed request revision', async () => {
  const app = screen();
  const request = row({ status: 'accepted' });
  await show(app, request);
  assert.equal(app.component('RequestCompletion').props.request, request);
  assert.equal(app.component('RequestOffers').props.request, request);
  const before = app.component('RequestOffers').props.ratingsRevision;
  app.press('Details');
  assert.equal(app.component('ReopenRequest').props.request, request);
  assert.equal(app.component('RequestConversation').props.requestId, 'r1');
  assert.equal(app.component('RequestConversation').props.requestRevision, '3:accepted:');
  assert.equal(app.component('RequestRating').props.requestId, 'r1');
  assert.equal(app.component('RequestRating').props.requestRevision, '3:accepted:');
  await app.component('RequestRating').props.onChanged();
  await app.settle();
  app.press('Offers');
  assert.equal(app.component('RequestOffers').props.ratingsRevision, before + 1);
});

for (const status of ['open', 'accepted']) {
  test('cancelling an ' + status + ' request requires confirmation and sends its exact round and status once', async () => {
    const app = screen();
    await show(app, row({ status }));
    app.press('Details');
    app.press('Cancel Request');
    if (status === 'accepted') assert.match(app.alerts[0].message, /releases reserved points/i);
    app.confirm('Keep request');
    assert.equal(app.writes.length, 0);
    app.press('Cancel Request');
    app.confirm('Cancel request');
    app.confirm('Cancel request');
    assert.deepEqual(app.writes.map(write => [write.kind, ...write.args]), [['cancel', 'owner', 'r1', 3, status]]);
    assert.equal(app.button('Cancelling…').props.disabled, true);
    app.writes[0].resolve();
    await app.settle();
    assert.equal(app.invalidations(), 1);
    await show(app, row({ status: 'cancelled' }));
    assert.ok(app.button('Archive Request'));
    assert.equal(app.button('Cancel Request'), undefined);
  });
}

test('cancelling a selected team confirms all helpers and sends the displayed revision once', async () => {
  const app = screen();
  const request = row({ status: 'accepted', teamRevision: 7, selectedHelperCount: 2 });
  await show(app, request);
  assert.equal(app.component('RequestOffers').props.request, request);
  assert.equal(app.component('RequestCompletion'), undefined);
  app.press('Details');
  assert.match(app.text(), /Status2 helpers selected/);
  assert.equal(app.component('RequestConversation').props.requestId, 'r1');
  assert.equal(app.component('RequestConversation').props.requestRevision, '3:accepted:7');
  assert.equal(app.component('RequestRating').props.requestRevision, '3:accepted:7');
  assert.equal(app.component('ReopenRequest'), undefined);
  app.press('Cancel Request');
  assert.match(app.alerts.at(-1).message, /all helpers.*reserved points.*returned/i);
  app.confirm('Keep request');
  assert.equal(app.writes.length, 0);
  app.press('Cancel Request');
  app.confirm('Cancel request');
  app.confirm('Cancel request');
  assert.deepEqual(app.writes.map(write => [write.kind, ...write.args]), [['team', 'owner', request, 'cancel']]);
  assert.equal(app.button('Cancelling…').props.disabled, true);
  app.writes[0].resolve();
  await app.settle();
  assert.equal(app.invalidations(), 1);
  await show(app, row({ status: 'cancelled', teamRevision: 8, selectedHelperCount: 0 }));
  assert.ok(app.button('Archive Request'));
  assert.equal(app.button('Cancel Request'), undefined);
  assert.equal(app.hardwareBack(), false);
});

test('a lost team cancellation response rechecks the current request without cancelling twice', async () => {
  for (const result of ['cancelled', 'unchanged', 'offline', 'blur', 'other account', 'other request']) {
    const app = screen();
    const accepted = row({ status: 'accepted', teamRevision: 7, selectedHelperCount: 2 });
    await show(app, accepted);
    app.press('Details');
    app.press('Cancel Request'); app.confirm('Cancel request');
    if (result === 'blur') app.blur();
    if (result === 'other account') app.switchTo('viewer', 'r1');
    if (result === 'other request') app.switchTo('owner', 'r2');
    const before = app.reads.length;
    const committed = row({ status: 'cancelled', teamRevision: 8, selectedHelperCount: 0 });
    app.writes[0].reject(Error('Connection lost'));
    await app.settle();
    assert.equal(app.invalidations(), 0, 'no cancellation assumed');
    if (['blur', 'other account', 'other request'].includes(result)) {
      assert.equal(app.reads.length, before, 'only the focused original screen can reload');
      continue;
    }
    assert.equal(app.reads.length, before + 1);
    assert.equal(app.reads.at(-1).args[0], 'r1');
    assert.equal(app.button('Cancelling…').props.disabled, true);
    if (result === 'offline') {
      app.reads.at(-1).reject(Error('Still offline'));
      await app.settle();
    } else await show(app, result === 'cancelled' ? committed : accepted);
    assert.equal(app.writes.length, 1);
    if (result === 'cancelled') {
      assert.match(app.text(), /StatusCancelled/);
      assert.doesNotMatch(app.text(), /Connection lost/);
      assert.equal(app.button('Cancel Request'), undefined);
      assert.ok(app.button('Archive Request'));
      assert.equal(app.invalidations(), 1);
    } else {
      assert.match(app.text(), result === 'offline' ? /Still offline/ : /Connection lost/);
      assert.equal(app.button('Cancel Request').props.disabled, false);
      assert.equal(app.invalidations(), 0);
    }
  }
});

test('archive and restore update the owner’s history while the request stays closed', async () => {
  const app = screen();
  await show(app, row({ status: 'expired', offerRound: 1 }));
  assert.match(app.text(), /no offers.*90 days/i);
  for (const [choice, archive] of [['Archive', true], ['Restore', false]]) {
    app.press(choice + ' Request');
    if (!archive) assert.match(app.alerts.at(-1).message, /90-day window starts again/);
    const count = app.writes.length;
    app.confirm('Keep as is');
    assert.equal(app.writes.length, count);
    app.press(choice + ' Request');
    app.confirm(choice);
    const write = app.writes.at(-1);
    assert.equal(write.kind, 'archive');
    assert.deepEqual(write.args, ['owner', 'r1', archive]);
    write.resolve();
    await app.settle();
    assert.equal(app.invalidations(), count + 1);
    await show(app, row({ status: 'expired', offerRound: 1, ownerArchivedAt: archive ? '2026-10-01' : null }));
    assert.match(app.text(), /StatusExpired/);
    assert.ok(app.button(archive ? 'Restore Request' : 'Archive Request'));
  }
});

test('failed owner actions retain details, surface the error and allow a retry', async () => {
  const app = screen();
  await show(app, row());
  app.press('Details');
  app.press('Cancel Request'); app.confirm('Cancel request');
  app.writes[0].reject(Error('Connection lost'));
  await app.settle();
  assert.match(app.text(), /Test request/);
  assert.match(app.text(), /Connection lost/);
  assert.equal(app.invalidations(), 0);
  app.press('Cancel Request'); app.confirm('Cancel request');
  assert.equal(app.writes.length, 2);
  app.writes[1].resolve();
  await app.settle();
  await show(app, row({ status: 'cancelled' }));
  assert.doesNotMatch(app.text(), /Connection lost/);
});

test('the newest refresh wins and an offline refresh keeps the last visible details', async () => {
  const app = screen();
  await show(app, row());
  app.tick();
  const slowRead = app.reads.at(-1);
  assert.equal(app.component('LoadingSkeleton'), undefined);
  assert.match(app.text(), /Test request/);
  assert.equal(app.component('ScrollView').props.refreshControl.props.refreshing, true);
  app.pull();
  await show(app, row({ title: 'Updated title', status: 'accepted' }));
  slowRead.resolve(row({ title: 'Stale title' }));
  await app.settle();
  assert.match(app.text(), /Updated title/);
  assert.equal(app.button('Edit Request'), undefined);
  app.pull();
  app.reads.at(-1).reject(Error('Offline'));
  await app.settle();
  assert.match(app.text(), /Offline/);
  assert.match(app.text(), /Updated title/);
  app.pull();
  await show(app, row({ title: 'Reconnected' }));
  assert.match(app.text(), /Reconnected/);
  assert.doesNotMatch(app.text(), /Offline/);
});

test('leaving and returning invalidates old owner dialogs, including archive and restore', async () => {
  for (const [label, choice, data] of [
    ['Cancel Request', 'Cancel request', row({ status: 'accepted' })],
    ['Archive Request', 'Archive', row({ status: 'completed' })],
    ['Restore Request', 'Restore', row({ status: 'completed', ownerArchivedAt: '2026-10-01' })],
  ]) {
    const app = screen();
    await show(app, data);
    if (data.status === 'accepted') app.press('Details');
    app.press(label);
    app.blur();
    assert.equal(app.hardwareBack(), false);
    app.tick();
    assert.equal(app.reads.length, 1, 'polling must stop on blur');
    app.focus();
    await show(app, data);
    app.confirm(choice);
    assert.equal(app.writes.length, 0, label + ' from a previous visit must be ignored');
    app.press(label);
    app.confirm(choice);
    assert.equal(app.writes.length, 1, 'a fresh confirmation still works');
  }
});

test('a pending cancellation on one request cannot block or unlock actions on the next request', async () => {
  const app = screen();
  await show(app, row());
  app.press('Details');
  app.press('Cancel Request');
  app.confirm('Cancel request');
  app.switchTo('owner', 'r2');
  await show(app, row({ id: 'r2', title: 'Second request' }));
  app.press('Details');
  app.press('Cancel Request');
  app.confirm('Cancel request');
  assert.deepEqual(app.writes.map(write => write.args[1]), ['r1', 'r2']);
  app.writes[0].reject(Error('First request failed'));
  await app.settle();
  assert.equal(app.button('Cancelling…').props.disabled, true);
  assert.doesNotMatch(app.text(), /First request failed/);
  app.writes[1].resolve();
  await app.settle();
  await show(app, row({ id: 'r2', title: 'Second request', status: 'cancelled' }));
  assert.ok(app.button('Archive Request'));
});

test('old reads and owner confirmations cannot leak across account changes or sign-out', async () => {
  const app = screen();
  await show(app, row({ title: 'Owner only details' }));
  app.press('Details');
  app.press('Cancel Request');
  app.pull();
  const oldRead = app.reads.at(-1);
  app.switchTo('viewer', 'r1');
  oldRead.resolve(row({ title: 'Stale owner details' }));
  await app.settle();
  assert.equal(app.component('LoadingSkeleton')?.props.label, 'Loading request…');
  assert.doesNotMatch(app.text(), /Owner only details|Stale owner details/);
  assert.equal(app.button('Cancel Request'), undefined);
  await show(app, null);
  app.confirm('Cancel request');
  assert.equal(app.writes.length, 0);
  app.press('Retry');
  const viewerRead = app.reads.at(-1);
  const count = app.reads.length;
  app.switchTo(null, 'r1');
  viewerRead.resolve(row());
  await app.settle();
  assert.equal(app.reads.length, count);
  assert.equal(app.component('RequestOffers'), undefined);
  assert.doesNotMatch(app.text(), /Test request/);
});
