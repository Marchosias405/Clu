/* global __dirname */
// Exercise the production notification screen's navigation and lifecycle boundaries.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const ts = require(path.join(root, 'node_modules/typescript'));
const A = '10000000-0000-4000-8000-000000000001';
const B = '10000000-0000-4000-8000-000000000002';
const ID = '20000000-0000-4000-8000-000000000001';
const REQUEST = '30000000-0000-4000-8000-000000000001';
const item = { id: ID, title: 'New help offer', body: 'Someone offered to help.', navigation_key: 'request_details',
  request_id: REQUEST, conversation_id: null, read_at: null, created_at: '2026-10-22T12:00:00Z' };
const createElement = (type, props, ...children) => ({ type, props: { ...props, children } });
const textOf = node => node == null || typeof node === 'boolean' ? '' : typeof node === 'string' || typeof node === 'number' ? String(node)
  : Array.isArray(node) ? node.map(textOf).join('') : textOf(node.props?.children);
function nodes(node, output = []) {
  if (!node || typeof node !== 'object') return output;
  if (Array.isArray(node)) { node.forEach(value => nodes(value, output)); return output; }
  output.push(node); nodes(node.props?.children, output); return output;
}
function production(file, modules) {
  modules = { '@/components/LoadingState': require('./loading-test-mock.cjs'), ...modules };
  modules = { '@/components/motion': require('./motion-test-mock.cjs'), ...modules };
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, Error, require: name => {
    if (!(name in modules)) throw Error('Unexpected import: ' + name);
    return modules[name];
  } }, { filename: file });
  return exports;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

function harness(options = {}) {
  let userId = options.userId === undefined ? A : options.userId;
  let changed, background;
  const focus = [], effects = [], calls = [], pushes = [];
  const state = { items: [item], unreadCount: 1, loaded: true, loading: false, refreshing: false,
    loadingMore: false, hasMore: false, error: null, mutatingIds: [], markingAllRead: false, ...options.state };
  const model = { getSnapshot: () => state, subscribe: () => () => {}, setActive: value => calls.push(['active', value]),
    refresh: async () => { calls.push(['refresh']); }, invalidate: async () => { calls.push(['invalidate']); },
    loadMore: async () => { calls.push(['more']); },
    markRead: async id => { calls.push(['read', id]); return options.read ? options.read.promise : options.confirmed !== false; },
    markAllRead: async () => { calls.push(['all']); return true; } };
  const react = { Fragment: 'Fragment', createElement, useMemo: callback => callback(), useCallback: callback => callback,
    useRef: current => ({ current }), useState: initial => [initial, value => calls.push(['state', value])],
    useEffect: callback => effects.push(callback), useSyncExternalStore: (_sub, snapshot) => snapshot() };
  const modules = { react,
    '@expo/vector-icons': { Ionicons: 'Ionicons' },
    'expo-router': { useRouter: () => ({ push: route => pushes.push(route), canGoBack: () => true, back() {}, replace() {} }),
      useFocusEffect: callback => focus.push(callback) },
    'react-native': { Platform: {OS: options.os ?? 'web'}, ActivityIndicator: 'ActivityIndicator', AppState: { currentState: 'active', addEventListener: (_name, cb) => { background = cb; return { remove() {} }; } },
      FlatList: 'FlatList', Pressable: 'Pressable', RefreshControl: 'RefreshControl', StyleSheet: { create: value => value }, Text: 'Text', View: 'View' },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 24 }) },
    '../components/ScreenHeader': { __esModule: true, default: 'ScreenHeader' },
    '../components/NotificationLayout': { NotificationPage: 'View' },
    '../context/AuthContext': { useAuth: () => ({ isDemo:options.demo, user: userId ? { id: userId } : null }) },
    '../context/NotificationsContext': { useNotifications: () => ({ refreshUnread: async () => { calls.push(['badge']); },
      subscribeNotifications: listener => { changed = listener; return () => {}; } }) },
    '../lib/notificationInbox': { createNotificationInbox: id => { calls.push(['model', id]); return model; } },
    '../lib/androidPush': {onAndroidPushReconnect: options.onReconnect ?? (() => () => {})},
    '../lib/notifications': { loadPushSettings: async () => {calls.push(['push-settings']);return options.readPushSettings?.() ?? options.settings;}, getNotificationTarget: row => row.navigation_key === 'account_notice' ? { pathname: '/profile/appeals' } : row.request_id ? { pathname: '/requests/[id]', params: { id: row.request_id } }
      : row.conversation_id ? { pathname: '/messages/[id]', params: { id: row.conversation_id } } : null },
  };
  const component = production('src/app/notifications.tsx', modules).default;
  const outer = component();
  const tree = outer ? outer.type(outer.props) : null;
  effects.forEach(callback => callback());
  const cleanupFocus = focus.map(callback => callback());
  const list = nodes(tree).find(node => node.type === 'FlatList');
  return { state, calls, pushes, tree, list, outer, account: id => { userId = id; return component(); },
    row: (value = item) => list.props.renderItem({ item: value }), blur: () => cleanupFocus.forEach(cleanup => cleanup?.()),
    background: () => background?.('background'), changed: () => changed?.(null) };
}

let checks = 0;
async function test(label, run) { await run(); ++checks; console.log('PASS ' + label); }
(async () => {
  await test('initial notification loading uses placeholders, refresh keeps rows, and errors replace placeholders', () => {
    const first = harness({ state: { items: [], loaded: false, loading: true } });
    const skeleton = nodes(first.list.props.ListHeaderComponent).find(node => node.type === 'LoadingSkeleton');
    assert.equal(skeleton?.props.label, 'Loading notifications');
    assert.equal(first.list.props.ListEmptyComponent, null);
    const refreshing = harness({ state: { refreshing: true } });
    assert.equal(refreshing.list.props.data.length, 1);
    assert.equal(nodes(refreshing.list.props.ListHeaderComponent).some(node => node.type === 'LoadingSkeleton'), false);
    const failed = harness({ state: { items: [], loaded: false, loading: true, error: 'Offline. Retry.' } });
    assert.match(textOf(failed.list.props.ListHeaderComponent), /Offline/);
    assert.equal(nodes(failed.list.props.ListHeaderComponent).some(node => node.type === 'LoadingSkeleton'), false);
  });
  await test('screen is keyed by authenticated account and hides when signed out', () => {
    const h = harness(); assert.equal(h.outer.props.key, A); assert.equal(h.account(B).props.key, B); assert.equal(h.account(null), null);
  });
  await test('focus activates loading and private events invalidate the loaded inbox', () => {
    const h = harness(); assert.ok(h.calls.some(call => call[0] === 'active' && call[1])); h.changed(); assert.ok(h.calls.some(call => call[0] === 'invalidate'));
    h.blur(); assert.deepEqual(h.calls.at(-1), ['active', false]);
  });
  await test('request notification opens the exact request only after confirmed read', async () => {
    const read = deferred(); const h = harness({ read }); h.row().props.onPress(); await flush(); assert.equal(h.pushes.length, 0);
    read.resolve(true); await flush(); assert.equal(h.pushes[0].params.id, REQUEST); assert.equal(h.pushes[0].pathname, '/requests/[id]');
  });
  await test('message notification opens the exact conversation', async () => {
    const h = harness(); h.row({ ...item, request_id: null, conversation_id: REQUEST, navigation_key: 'conversation' }).props.onPress();
    await flush(); assert.equal(h.pushes[0].pathname, '/messages/[id]'); assert.equal(h.pushes[0].params.id, REQUEST);
  });
  await test('failed read stays on notification screen for retry', async () => {
    const h = harness({ confirmed: false }); h.row().props.onPress(); await flush(); assert.equal(h.pushes.length, 0);
  });
  await test('rapid double tap cannot duplicate mutation or navigation', async () => {
    const read = deferred(); const h = harness({ read }); const row = h.row(); row.props.onPress(); row.props.onPress();
    await flush(); assert.equal(h.calls.filter(call => call[0] === 'read').length, 1); read.resolve(true); await flush(); assert.equal(h.pushes.length, 1);
  });
  for (const lifecycle of ['blur', 'background']) {
    await test(`late read after ${lifecycle} cannot navigate`, async () => {
      const read = deferred(); const h = harness({ read }); h.row().props.onPress(); h[lifecycle](); read.resolve(true); await flush(); assert.equal(h.pushes.length, 0);
    });
  }
  await test('missing destination can be acknowledged without fabricated navigation', async () => {
    const h = harness(); h.row({ ...item, request_id: null }).props.onPress(); await flush();
    assert.equal(h.calls.filter(call => call[0] === 'read').length, 1); assert.equal(h.pushes.length, 0);
    assert.match(textOf(h.row({ ...item, request_id: null })), /No longer available/);
  });
  await test('mark all read uses the scoped operation and refreshes the bell', async () => {
    const h = harness(); const button = nodes(h.list.props.ListHeaderComponent).find(node => node.props.accessibilityLabel === 'Mark all notifications read');
    button.props.onPress(); await flush(); assert.equal(h.calls.filter(call => call[0] === 'all').length, 1); assert.ok(h.calls.filter(call => call[0] === 'badge').length >= 2);
  });
  await test('warning shows its complete explanation and opens current account decisions after marking read', async () => {
    const h = harness(); const warning = { ...item, title: 'Formal warning', body: 'Long reason ' + 'x'.repeat(2000),
      event_type: 'account_warning', navigation_key: 'account_notice', request_id: null };
    const view = h.row(warning);
    assert.ok(textOf(view).includes(warning.body)); assert.match(textOf(view), /View decision & warning count/);
    assert.doesNotMatch(textOf(view), /No longer available/);
    view.props.onPress(); await flush();
    assert.equal(h.calls.filter(call => call[0] === 'read').length, 1); assert.equal(h.pushes[0].pathname, '/profile/appeals');
    assert.ok(!h.calls.some(call => call[0] === 'state' && typeof call[1] === 'string' && call[1].includes('no longer available')));
    assert.match(textOf(h.row({ ...warning, read_at: item.created_at })), /View decision & warning count/);
  });
  await test('offline failure retains rows, exposes Retry and never shows empty success', () => {
    const h = harness({ state: { error: 'Check your connection.' } }); assert.equal(h.list.props.data.length, 1);
    assert.match(textOf(h.list.props.ListHeaderComponent), /Check your connection/); assert.match(textOf(h.list.props.ListHeaderComponent), /Retry/);
    assert.equal(h.list.props.ListEmptyComponent, null);
  });
  await test('history footer loads older notifications with a bounded action', async () => {
    const h = harness({ state: { hasMore: true } }); h.list.props.ListFooterComponent.props.onPress(); await flush(); assert.ok(h.calls.some(call => call[0] === 'more'));
  });
  await test('empty inbox has no mock people or rewards', () => {
    const h = harness({ state: { items: [], unreadCount: 0 } }); assert.match(textOf(h.list.props.ListEmptyComponent), /caught up/);
    assert.equal(h.list.props.data.length, 0);
  });
  for (const count of [0, 4, 120]) {
    await test(`bell shows correct accessible count ${count} and routes to inbox`, () => {
      const routes = [];
      const bell = production('src/components/NotificationBell.tsx', {
        react: { createElement }, '@expo/vector-icons': { Ionicons: 'Ionicons' },
        'expo-router': { useRouter: () => ({ push: route => routes.push(route) }) },
        'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View', StyleSheet: { create: value => value } },
        '../context/NotificationsContext': { useNotifications: () => ({ unreadCount: count }) },
      }).default();
      assert.equal(bell.props.accessibilityLabel, `Notifications, ${count} unread`);
      assert.equal(textOf(bell), count === 0 ? '' : count > 99 ? '99+' : String(count));
      bell.props.onPress(); assert.equal(routes[0], '/notifications');
    });
  }
  await test('bell distinguishes disconnected phones, disabled accounts and the isolated demo', async () => {
    const pending = harness({ os: 'android', settings: { push_enabled: true, registered: false } });
    const off = harness({ os: 'android', settings: { push_enabled: false, registered: true } });
    const connected = harness({ os: 'android', settings: { push_enabled: true, registered: true } });
    const demo = harness({ os: 'android', demo: true });
    await flush();
    assert.ok(pending.calls.some(call => call[1] === 'Connect this phone for background alerts'));
    assert.ok(off.calls.some(call => call[1] === 'Turn on background alerts'));
    assert.equal(connected.calls.some(call => String(call[1]).includes('background alerts')), false);
    assert.equal(demo.calls.some(call => call[0] === 'push-settings'), false);
  });

  await test('a reconnect clears the inbox prompt and ignores earlier reads and late answers after blur', async () => {
    const slow = deferred(), late = deferred();
    let reconnect, reads = 0;
    const h = harness({os:'android',
      onReconnect: (id, reload) => { assert.equal(id,A); reconnect = reload; return () => { reconnect = null; }; },
      readPushSettings: () => [slow.promise, {push_enabled:true, registered:false},
        {push_enabled:true, registered:true}, late.promise][reads++],
    });
    reconnect();
    await flush();
    assert.deepEqual(h.calls.at(-1), ['state', 'Connect this phone for background alerts']);
    reconnect();
    await flush();
    slow.resolve({push_enabled:true, registered:false});
    await flush();
    assert.deepEqual(h.calls.findLast(call => call[0] === 'state'), ['state', '']);
    reconnect();
    h.blur();
    assert.equal(reconnect, null);
    const count = h.calls.length;
    late.resolve({push_enabled:true, registered:false});
    await flush();
    assert.equal(h.calls.length,count);
  });

  function preferenceState(values, index, initial) {
    if (!(index in values)) values[index] = typeof initial === 'function' ? initial() : initial;
    return [values[index], next => {
      values[index] = typeof next === 'function' ? next(values[index]) : next;
    }];
  }

  function markerStorage() {
    const data = new Map();
    return {
      getItem: async key => data.get(key) ?? null,
      setItem: async (key, value) => { data.set(key, value); },
      removeItem: async key => { data.delete(key); },
    };
  }

  function mountPreferences(notifications, androidPush = {}) {
    const effects = [], values = [], refs = [];
    let reconnect, onState, stateIndex = 0, refIndex = 0;
    const screen = production('src/app/notification-preferences.tsx', {
      react: { createElement, useCallback: fn => fn, useEffect: fn => effects.push(fn),
        useRef(value) { const i = refIndex++; return refs[i] ??= {current:value}; },
        useState: initial => preferenceState(values, stateIndex++, initial) },
      'expo-router': {useRouter: () => ({})},
      'react-native': {Platform:{OS:'android',select:() => undefined}, StyleSheet:{create:value=>value},
        AppState:{addEventListener:(name, handler) => {
          assert.equal(name, 'change'); onState = handler; return { remove() { onState = null; } };
        }}},
      '../components/ScreenHeader': {}, '../components/NotificationLayout': {}, '../constants/actionStyles': {},
      '../context/AuthContext': {useAuth: () => ({user:{id:A}})},
      '../lib/androidPush': { androidAlertWarning: async () => '', PushUnavailable: class extends Error {},
        onAndroidPushReconnect: (id,reload) => {assert.equal(id,A); reconnect=reload; return () => { reconnect=null; };},
        isAndroidDisconnectPending: async () => false, ...androidPush,
      },
      '../lib/notifications': notifications,
    }).default();
    function render() { stateIndex = refIndex = 0; return screen.type(screen.props); }
    render();
    const cleanup = effects[0]();
    function unmount() {
      cleanup();
      assert.equal(reconnect, null);
      assert.equal(onState, null);
    }
    return { render, values, unmount, reconnect, foreground: () => onState('active') };
  }

  async function preferencesRace(event, outcome = 'success') {
    const initial = deferred(), disconnect = deferred(), late = deferred();
    const connected = {push_enabled:true, registered:true};
    const disconnected = {push_enabled:true, registered:false};
    const afterDisconnect = outcome === 'still registered' ? connected : disconnected;
    let reads = 0, disconnects = 0;
    const { render, values, unmount, reconnect, foreground } = mountPreferences({
      loadPushSettings: async id => {
        assert.equal(id,A);
        return [initial.promise,connected,afterDisconnect,late.promise][reads++];
      },
    }, {
      connectAndroidPush: async (id, token) => {
        assert.equal(id,A); assert.equal(token,null);
        return ++disconnects === 1 ? disconnect.promise : disconnected;
      },
    });
    const refresh = event === 'reconnect' ? reconnect : foreground;
    refresh();
    refresh();
    assert.equal(reads, 1, 'refreshes wait for the initial read');
    initial.resolve(disconnected);
    await flush();
    assert.equal(reads, 2, 'overlapping refreshes should cause one follow-up read');
    assert.match(textOf(render()), /Connected for push notifications/);
    const button = nodes(render()).find(n => n.props.onPress && textOf(n) === 'Disconnect this device');
    const attempt = button.props.onPress();
    refresh();
    assert.equal(reads, 2, 'refresh must wait for the disconnect');
    if (outcome === 'logout') {
      unmount();
      const before = values.slice();
      disconnect.reject(new Error('private disconnect error'));
      await attempt;
      await flush();
      assert.equal(reads, 2);
      assert.deepEqual(values, before, 'stale disconnect must not change another session');
      return;
    }
    if (outcome === 'success') disconnect.resolve(disconnected);
    else disconnect.reject(new Error('private disconnect error'));
    await attempt;
    await flush();
    assert.equal(reads, 3, 'refresh should recheck after the disconnect');
    assert.equal(disconnects, 1, 'never replay disconnect automatically');
    if (outcome === 'still registered') {
      const view = render();
      assert.match(textOf(view), /Could not confirm disconnection/);
      assert.doesNotMatch(textOf(view), /Connected for push notifications|private disconnect error|Retry connection/);
      const retry = nodes(view).find(n => n.props.onPress && textOf(n) === 'Disconnect this device');
      assert.equal(retry.props.disabled, false);
      await retry.props.onPress();
      assert.equal(disconnects, 2);
    }
    assert.match(textOf(render()), /Connect this device/);
    assert.doesNotMatch(textOf(render()), /Could not confirm|private disconnect error|Connected for push notifications/);
    refresh();
    refresh();
    unmount();
    late.resolve(connected);
    await flush();
    assert.match(textOf(render()), /Connect this device/);
    assert.equal(reads,4);
  }
  for (const event of ['reconnect', 'foreground']) {
    await test(`${event} during a preferences read or disconnect queues a refresh, and stops on logout`,
      () => preferencesRace(event));
  }

  for (const outcome of ['still registered', 'confirmed disconnected', 'logout']) {
    await test('foreground during rejected disconnect handles ' + outcome,
      () => preferencesRace('foreground', outcome));
  }

  await test('failed consent cleanup survives a foreground read and can be retried without reconnecting', async () => {
    const calls = [];
    const settings = () => ({ registered: !calls.length, push_enabled: true });
    const { render, foreground, unmount } = mountPreferences({ loadPushSettings: async () => settings() }, {
      isAndroidDisconnectPending: async () => calls.length === 1,
      connectAndroidPush: async (id, token) => {
        calls.push([id, token]);
        return calls.length === 1 ? { ...settings(), consentStorageFailed: true } : settings();
      },
    });
    const button = label => nodes(render()).find(n => n.props.onPress && textOf(n) === label).props;
    await flush();
    await button('Disconnect this device').onPress();
    assert.match(textOf(render()), /couldn’t clear/i);
    foreground(); await flush();
    assert.match(textOf(render()), /couldn’t clear/i);
    assert.deepEqual(calls, [[A, null]]);
    await button('Retry disconnect').onPress();
    assert.deepEqual(calls, [[A, null], [A, null]]);
    assert.doesNotMatch(textOf(render()), /couldn’t clear|Retry disconnect/i);
    assert.equal(button('Connect this device').disabled, false);
    unmount();
  });

  for (const outcome of ['storage failure', 'unregistered', 'connected']) {
    await test('explicit reconnect after a recovered disconnect marker handles ' + outcome, async () => {
      let attempts = 0, registered = false, pending = true;
      const settings = () => ({ push_enabled: true, registered });
      const { render, foreground, unmount } = mountPreferences({ loadPushSettings: async () => settings() }, {
        androidPushToken: async () => 'fixture-token',
        isAndroidDisconnectPending: async () => {
          if (!attempts) throw Error('storage unavailable');
          return pending;
        },
        connectAndroidPush: async (id, token) => {
          assert.equal(id, A);
          assert.equal(token, 'fixture-token');
          registered = ++attempts === 1 || outcome !== 'unregistered';
          if (!registered) return settings();
          if (attempts === 1 || outcome === 'storage failure') return { ...settings(), consentStorageFailed: true };
          pending = false;
          return settings();
        },
      });
      const press = label => nodes(render()).find(n => n.props.onPress && textOf(n) === label).props.onPress();
      await flush();
      await press('Connect this device'); await flush();
      assert.match(textOf(render()), /couldn’t remember this phone/);
      foreground(); await flush();
      assert.match(textOf(render()), /Could not confirm disconnection/);
      await press('Retry connection'); await flush();
      assert.equal(attempts, 2);
      if (outcome === 'connected') {
        assert.match(textOf(render()), /Connected for push notifications/);
        foreground(); await flush();
        assert.doesNotMatch(textOf(render()), /Could not confirm disconnection|Retry connection/);
      } else if (outcome === 'storage failure') {
        assert.match(textOf(render()), /Could not confirm disconnection/);
        assert.match(textOf(render()), /Retry connection/);
      } else {
        assert.match(textOf(render()), /Retry disconnect/);
      }
      unmount();
    });
  }

  for (const confirmation of ['foreground read', 'explicit retry']) {
    await test('an unconfirmed message preference survives refresh and unrelated edits until ' + confirmation, async () => {
      const save = deferred(), reload = deferred(), writes = [];
      const initial = { push_enabled: true, registered: true, messages: true, offers: true };
      const other = { ...initial, offers: false };
      const confirmed = { ...other, messages: false };
      let reads = 0;
      const { render, foreground, unmount } = mountPreferences({
        loadPushSettings: async () => [initial, reload.promise, confirmed][reads++],
        savePushPreference: async (...args) => {
          writes.push(args);
          return writes.length === 1 ? save.promise : args[1] === 'offers' ? other : confirmed;
        },
      });
      const toggle = label => nodes(render()).find(n => n.props.accessibilityLabel === label).props;
      const error = /Could not confirm your push settings/;
      const unconfirmed = () => {
        const alert = nodes(render()).find(n => n.props.accessibilityRole === 'alert' && error.test(textOf(n)));
        assert.match(textOf(alert), /Direct messages/);
        assert.doesNotMatch(textOf(render()), /private save error/);
        assert.equal(toggle('Direct messages').value, true);
      };
      await flush();
      toggle('Direct messages').onValueChange(false);
      foreground();
      assert.equal(reads, 1);
      save.reject(new Error('private save error')); await flush();
      assert.equal(reads, 2);
      unconfirmed();
      reload.resolve(initial); await flush();
      unconfirmed();
      toggle('Offers and decisions').onValueChange(false); await flush();
      assert.equal(toggle('Offers and decisions').value, false);
      unconfirmed();
      const expected = [[A, 'messages', false], [A, 'offers', false]];
      assert.deepEqual(writes, expected);
      if (confirmation === 'foreground read') foreground();
      else {
        toggle('Direct messages').onValueChange(false);
        expected.push([A, 'messages', false]);
      }
      await flush();
      assert.equal(toggle('Direct messages').value, false);
      assert.doesNotMatch(textOf(render()), error);
      assert.doesNotMatch(textOf(render()), /private save error/);
      assert.deepEqual(writes, expected);
      unmount();
    });
  }

  await test('a failed foreground reload preserves the confirmed Direct messages edit', async () => {
    const save = deferred(), reload = deferred(), writes = [];
    const initial = { push_enabled: true, registered: true, messages: true };
    let reads = 0;
    const { render, foreground, unmount } = mountPreferences({
      loadPushSettings: async () => ++reads === 1 ? initial : reload.promise,
      savePushPreference: (...args) => { writes.push(args); return save.promise; },
    });
    await flush();
    const messages = () => nodes(render()).find(n => n.props.accessibilityLabel === 'Direct messages').props;
    assert.equal(messages().value, true);
    messages().onValueChange(false);
    foreground();
    assert.equal(reads, 1);
    save.resolve({ ...initial, messages: false });
    await flush();
    assert.equal(reads, 2);
    assert.equal(messages().value, false, 'confirmed edit is visible while the reload is pending');
    reload.reject(new Error('private reload error'));
    await flush();
    assert.equal(messages().value, false);
    assert.equal(messages().disabled, false);
    assert.deepEqual(writes, [[A, 'messages', false]]);
    assert.match(textOf(render()), /Could not refresh your push settings/);
    assert.doesNotMatch(textOf(render()), /Could not confirm your push settings|private reload error/);
    unmount();
  });

  await test('foreground during Android opt-in keeps permission guidance until permission is confirmed', async () => {
    const prompt = deferred(), reload = deferred(), granted = deferred();
    const saved = { push_enabled: true, registered: false, messages: true };
    let reads = 0, prompts = 0, checkingGrant = false, grantChecks = 0;
    const { render, foreground, unmount } = mountPreferences({
      loadPushSettings: async () => [{ ...saved, push_enabled: false }, reload.promise, saved][reads++],
      savePushPreference: async () => saved,
    }, {
      androidPushToken: async () => { ++prompts; return prompt.promise; },
      androidAlertWarning: async () => {
        if (!checkingGrant) return 'Allow notifications in Android settings.';
        ++grantChecks;
        return granted.promise;
      },
    });
    const checkGuidance = () => {
      const view = render();
      assert.match(textOf(view), /Allow notifications in Android settings/);
      assert.ok(nodes(view).some(n => n.props.onPress && textOf(n) === 'Open Android settings'));
    };
    await flush();
    nodes(render()).find(n => n.props.accessibilityLabel === 'Allow push notifications').props.onValueChange(true);
    await flush();
    assert.equal(prompts, 1);
    foreground();
    assert.equal(reads, 1);
    prompt.resolve(null);
    await flush();
    assert.equal(reads, 2);
    checkGuidance();
    reload.resolve(saved);
    await flush();
    checkGuidance();
    checkingGrant = true;
    foreground();
    await flush();
    assert.equal(grantChecks, 1);
    checkGuidance();
    granted.resolve('');
    await flush();
    assert.doesNotMatch(textOf(render()), /Allow notifications in Android settings|Open Android settings|Connected for push/);
    assert.match(textOf(render()), /Connect this device/);
    assert.equal(prompts, 1, 'foreground checks must not request permission again');
    unmount();
  });

  await test('leaving settings preserves a queued disconnect and cancels a queued connection', async () => {
    const pendingRefresh = deferred(), calls = [], secure = new Map();
    let mounted = true;
    const settings = { push_enabled: true, registered: true };
    const api = production('src/lib/androidPush.ts', {
      'expo-constants': { easConfig: { projectId: 'test' } }, 'react-native': { Platform: { OS: 'android' } },
      './env': { env: { appEnvironment: 'preview', supabaseUrl: 'https://preview.invalid' } },
      '@react-native-async-storage/async-storage': markerStorage(),
      'expo-secure-store': {
        getItemAsync: async key => secure.get(key) ?? null,
        setItemAsync: async (key, value) => secure.set(key, value),
        deleteItemAsync: async key => secure.delete(key),
      },
      'expo-notifications': {
        AndroidImportance: { HIGH: 6 }, setNotificationChannelAsync: async () => {},
        getPermissionsAsync: async () => ({ granted: true }), getExpoPushTokenAsync: async () => ({ data: 'rotated' }),
      },
      './notifications': {
        loadPushSettings: async () => settings,
        refreshPushDevice: async id => { calls.push([id, 'refresh']); return pendingRefresh.promise; },
        savePushDevice: async (id, token) => {
          calls.push([id, token]);
          assert.equal(await api.isAndroidDisconnectPending(id), true);
          return { ...settings, registered: !!token };
        },
      },
    });
    const refresh = api.refreshAndroidPush(A, () => true);
    await flush();
    assert.deepEqual(calls, [[A, 'refresh']]);
    const disconnect = api.connectAndroidPush(A, null, () => mounted);
    const staleConnect = assert.rejects(api.connectAndroidPush(A, 'stale', () => mounted), /Screen closed/);
    mounted = false;
    pendingRefresh.resolve(settings);
    await refresh;
    assert.equal((await disconnect).registered, false);
    await staleConnect;
    assert.deepEqual(calls, [[A, 'refresh'], [A, null]]);
    assert.equal(secure.size, 0);
    assert.equal(await api.isAndroidDisconnectPending(A), false);
  });

  for (const failure of ['consent deletion', 'server disconnect', 'both local writes']) {
    await test('Android blocks stale push refresh when disconnect fails at ' + failure, async () => {
      const secure = new Map(), markers = markerStorage(), calls = [], late = deferred();
      const active = () => true;
      const serverFailure = failure === 'server disconnect';
      const storageOutage = failure === 'both local writes';
      let fail = true, registered = false, tokens = 0;
      const writeMarker = markers.setItem;
      markers.setItem = async (key, value) => {
        if (fail && storageOutage) throw Error('private marker error');
        await writeMarker(key, value);
      };
      const settings = () => ({ push_enabled: true, registered });
      const boot = () => production('src/lib/androidPush.ts', {
        'expo-constants': { easConfig: { projectId: 'test' } }, 'react-native': { Platform: { OS: 'android' } },
        './env': { env: { appEnvironment: 'preview', supabaseUrl: 'https://preview.invalid' } },
        '@react-native-async-storage/async-storage': markers,
        'expo-secure-store': {
          getItemAsync: async key => secure.get(key) ?? null,
          setItemAsync: async (key, value) => { secure.set(key, value); },
          deleteItemAsync: async key => {
            if (fail && !serverFailure) throw Error('private storage error');
            secure.delete(key);
          },
        },
        'expo-notifications': {
          AndroidImportance: { HIGH: 6 }, setNotificationChannelAsync: async () => {},
          getPermissionsAsync: async () => ({ granted: true }),
          getExpoPushTokenAsync: async () => ++tokens === 1 ? late.promise : { data: 'rotated' },
        },
        './notifications': {
          loadPushSettings: async () => settings(),
          refreshPushDevice: async id => { calls.push([id, 'refresh']); return settings(); },
          savePushDevice: async (id, token) => {
            calls.push([id, token]);
            if (!token && fail && serverFailure) throw Error('private server error');
            registered = !!token;
            return settings();
          },
        },
      });
      const api = boot();
      await api.connectAndroidPush(A, 'initial', active);
      registered = serverFailure;
      const stale = api.refreshAndroidPush(A, active);
      await flush();
      assert.equal(tokens, 1);
      const disconnect = api.connectAndroidPush(A, null, active);
      if (!serverFailure) {
        const result = await disconnect;
        assert.equal(result.registered, false);
        assert.equal(result.consentStorageFailed, true);
      } else await assert.rejects(disconnect);
      late.resolve({ data: 'stale' }); await stale;
      // Without either storage backend, the in-process block is the only one available.
      const next = storageOutage ? api : boot();
      assert.equal(await next.isAndroidDisconnectPending(A), true);
      assert.equal(await next.isAndroidDisconnectPending(B), false);
      for (registered of [false, true]) await next.refreshAndroidPush(A, active);
      assert.equal(secure.size, serverFailure ? 0 : 1);
      assert.deepEqual(calls, [[A, 'initial'], [A, null]]);
      fail = false;
      await next.connectAndroidPush(A, null, active);
      assert.equal(await next.isAndroidDisconnectPending(A), false);
      await next.connectAndroidPush(A, 'explicit', active);
      registered = false;
      await next.refreshAndroidPush(A, active);
      assert.deepEqual(calls.slice(2), [[A, null], [A, 'explicit'], [A, 'rotated']]);
    });
  }

  for (const logout of [false, true]) {
    await test('foreground consent repair updates only the active Android account, logout=' + logout, async () => {
      const settings = { registered: false, push_enabled: true };
      const repair = deferred();
      let active = true, writable = false, consent = null, updates = 0;
      const notifications = {
        loadPushSettings: async () => ({ ...settings }),
        savePushDevice: async () => { settings.registered = true; return { ...settings }; },
        refreshPushDevice: async () => ({ ...settings }),
      };
      const api = production('src/lib/androidPush.ts', {
        'expo-constants': { easConfig: { projectId: 'test' } }, 'react-native': { Platform: { OS: 'android' } },
        './env': { env: { appEnvironment: 'preview', supabaseUrl: 'https://preview.invalid' } },
        '@react-native-async-storage/async-storage': markerStorage(),
        'expo-secure-store': {
          getItemAsync: async () => consent,
          setItemAsync: async (_, value) => {
            if (!writable) throw Error('storage unavailable');
            await repair.promise;
            consent = value;
          },
        },
        'expo-notifications': {
          AndroidImportance: { HIGH: 6 }, setNotificationChannelAsync: async () => {},
          getPermissionsAsync: async () => ({ granted: true }), getExpoPushTokenAsync: async () => ({ data: 'token' }),
        },
        './notifications': notifications,
      });
      const screen = mountPreferences(notifications, { connectAndroidPush: api.connectAndroidPush, androidPushToken: api.androidPushToken });
      const stop = api.onAndroidPushReconnect(A, () => { updates++; screen.reconnect(); });
      api.onAndroidPushReconnect(B, () => assert.fail('another account was notified'));
      const refresh = () => api.refreshAndroidPush(A, () => active);
      await flush();
      await nodes(screen.render()).find(n => n.props.onPress && textOf(n) === 'Connect this device').props.onPress();
      await flush();
      assert.match(textOf(screen.render()), /remember this phone/);
      screen.foreground(); await flush();
      await assert.rejects(refresh(), /storage unavailable/);
      assert.equal(updates, 0);
      assert.match(textOf(screen.render()), /Retry connection/);

      writable = true;
      const pending = refresh();
      await flush();
      assert.equal(updates, 0);
      if (logout) active = false;
      repair.resolve(); await pending; await flush();
      assert.equal(consent, 'https://preview.invalid');
      assert.equal(updates, logout ? 0 : 1);
      if (!logout) {
        assert.match(textOf(screen.render()), /Connected for push notifications/);
        assert.doesNotMatch(textOf(screen.render()), /remember this phone|Retry connection/);
        await refresh();
        assert.equal(updates, 1, 'intact consent needs no further notification');
      }
      stop();
      screen.unmount();
    });
  }

  await test('Android reconnects only a previously connected account on this phone and backend', async () => {
    const storage = new Map(), calls = [];
    const settings = { registered: false, push_enabled: true, messages: true };
    const env = { appEnvironment: 'preview', supabaseUrl: 'https://preview.invalid' };
    let permission = true, failure, delayed, prompting = false;
    const active = () => true;
    const api = production('src/lib/androidPush.ts', {
      'expo-constants': { easConfig: {projectId:'test'} }, './env': {env},
      '@react-native-async-storage/async-storage': markerStorage(),
      'react-native': { Platform: {OS:'android'} },
      'expo-secure-store': {
        setItemAsync: async (k,v) => storage.set(k,v), getItemAsync: async k => storage.get(k),
        deleteItemAsync: async k => storage.delete(k),
      },
      'expo-notifications': {
        AndroidImportance: {HIGH:6, NONE:2}, setNotificationChannelAsync: async () => {},
        getNotificationChannelAsync: async id => ({importance:id === 'messages' ? 2 : 6}),
        getPermissionsAsync: async () => ({ granted:permission,canAskAgain:true }),
        requestPermissionsAsync: async () => { prompting = true; return {granted:false}; },
        getExpoPushTokenAsync: async () => {
          if (failure) throw failure;
          return delayed ? delayed.promise : {data:'rotated-token'};
        },
      },
      './notifications': {
        loadPushSettings: async () => ({...settings}),
        savePushDevice: async (id,token) => {calls.push([id,token]);return {...settings, registered:!!token};},
        refreshPushDevice: async id => {calls.push([id,'refresh']);return {...settings};},
      },
    });
    let recovered = 0;
    const stop = api.onAndroidPushReconnect(A, () => { ++recovered; });
    api.onAndroidPushReconnect(B, () => assert.fail('leaked registration change to another account'));
    await api.refreshAndroidPush(A, active);
    assert.deepEqual(calls, [], 'account switch alone is not permission to connect a new phone');
    await api.connectAndroidPush(A,'initial-token',active);
    assert.deepEqual([...storage.values()], [env.supabaseUrl]);
    await api.refreshAndroidPush(B, active);
    env.supabaseUrl = 'https://production.invalid';
    await api.refreshAndroidPush(A, active);
    env.supabaseUrl = 'https://preview.invalid';
    settings.push_enabled = false;
    await api.refreshAndroidPush(A, active);
    settings.push_enabled = true;
    permission = false;
    await api.refreshAndroidPush(A, active);
    assert.match(await api.androidAlertWarning(settings), /Allow notifications/);
    assert.equal(prompting, false);
    permission = true;
    assert.match(await api.androidAlertWarning(settings), /Direct messages/);
    assert.equal(calls.length, 1);
    await api.refreshAndroidPush(A, active);
    assert.deepEqual(calls.at(-1), [A,'rotated-token']);
    assert.equal(recovered,1);
    settings.registered = true;
    await api.refreshAndroidPush(A,active);
    assert.deepEqual(calls.at(-1), [A,'refresh']);
    settings.registered = false;
    delayed = deferred();
    const stale = api.refreshAndroidPush(A,active);
    await flush();
    await api.connectAndroidPush(A,null,active);
    delayed.resolve({data:'late-token'});
    await stale;
    await api.refreshAndroidPush(A,active);
    assert.equal(storage.size, 0);
    assert.deepEqual(calls.slice(3), [[A,null]], 'disconnect wins over stale reconnect');
    assert.equal(recovered,1,'stale reconnect must not announce a restored device');
    stop();
    failure = new Error('Default FirebaseApp is not initialized');
    await assert.rejects(api.androidPushToken(true), api.PushUnavailable);
  });
  for (const { os, permission, isDemo = false, registered = false, failure } of [
    { os: 'android', permission: true }, { os: 'android', permission: false },
    { os: 'web', permission: false }, { os: 'android', permission: true, isDemo: true },
    { os: 'android', permission: true, registered: true },
    { os: 'android', permission: true, failure: 'consent' },
    { os: 'android', permission: true, registered: true, failure: 'token' },
    { os: 'android', permission: true, registered: true, failure: 'preference' },
  ]) {
    await test(`push opt-in on ${os}, permission=${permission}, demo=${isDemo}, registered=${registered}, failure=${failure ?? 'none'}`, async () => {
      let settings = { registered, push_enabled: false, messages: true };
      let rejectToken = failure === 'token';
      const calls = [], effects = [], values = [], refs = [];
      let writes = 0;
      const device = production('src/lib/androidPush.ts', {
        'expo-constants': {}, 'react-native': { Platform: { OS: os } },
        '@react-native-async-storage/async-storage': markerStorage(),
        './env': { env: { appEnvironment: 'preview', supabaseUrl: 'https://preview.invalid' } },
        'expo-secure-store': { setItemAsync: async () => {
          if (++writes === 1 && failure === 'consent') throw new Error('private storage error');
        } },
        './notifications': { savePushDevice: async (_, token) => {
          calls.push(['register', token]);
          return settings = {...settings, registered: !!token};
        } },
      });
      let stateIndex = 0, refIndex = 0;
      const screen = production('src/app/notification-preferences.tsx', {
        react: { createElement, useCallback: fn => fn, useEffect: fn => effects.push(fn),
          useRef(value) { const i = refIndex++; return refs[i] ??= { current: value }; },
          useState: initial => preferenceState(values, stateIndex++, initial) },
        'expo-router': { useRouter: () => ({}) },
        'react-native': { Platform: { OS: os, select: choices => choices[os] ?? choices.default },
          AppState:{addEventListener:()=>({remove(){}})}, Switch: 'Switch', StyleSheet: { create: value => value } },
        '../components/ScreenHeader': {}, '../components/NotificationLayout': {}, '../constants/actionStyles': {},
        '../context/AuthContext': { useAuth: () => ({user: {id: A}, isDemo}) },
        '../lib/androidPush': { onAndroidPushReconnect: () => () => {}, PushUnavailable: class extends Error {},
          androidAlertWarning: async () => permission ? '' : 'Allow notifications in Android settings.',
          isAndroidDisconnectPending: async () => false, connectAndroidPush: device.connectAndroidPush,
          androidPushToken: async prompt => {
            calls.push(['permission', prompt]);
            if (rejectToken) { rejectToken = false; throw new Error('private token error'); }
            return permission ? 'fixture-token' : null;
          } },
        '../lib/notifications': { loadPushSettings: async () => settings,
          savePushPreference: async (_, key, enabled) => {
            calls.push([key, enabled]);
            if (failure === 'preference') throw new Error('private save error');
            return settings = {...settings, [key]: enabled};
          },
        },
      }).default();
      function render() { stateIndex = refIndex = 0; return screen.type(screen.props); }
      render(); effects[0](); await flush();
      const toggle = nodes(render()).find(n => n.props.accessibilityLabel === 'Allow push notifications');
      toggle.props.onValueChange(true); await flush();
      if (failure === 'preference') {
        assert.deepEqual(calls, [['push_enabled', true]]);
        const alert = nodes(render()).find(n => n.props.accessibilityRole === 'alert' && /Could not confirm your push settings/.test(textOf(n)));
        assert.match(textOf(alert), /Allow push notifications/);
        assert.doesNotMatch(textOf(render()), /saved|Retry connection|private save error/);
        return;
      }
      if (failure === 'consent') {
        const view = render();
        assert.equal(writes, 1);
        assert.equal(settings.registered, true);
        assert.match(textOf(view), /Disconnect this device/);
        assert.match(textOf(view), /This phone is registered/);
        assert.match(textOf(view), /remember this phone/);
        assert.doesNotMatch(textOf(view), /Connect this device|couldn’t connect|private storage error/);
        nodes(view).find(n => n.props.onPress && textOf(n) === 'Retry connection').props.onPress();
        await flush();
        assert.equal(writes, 2);
        assert.equal(calls.filter(([action]) => action === 'push_enabled').length, 1);
        assert.match(textOf(render()), /Connected for push notifications/);
        assert.doesNotMatch(textOf(render()), /remember this phone|Retry connection/);
        return;
      }
      if (failure === 'token') {
        const view = render();
        assert.equal(nodes(view).find(n => n.props.accessibilityLabel === 'Allow push notifications').props.value, true);
        assert.deepEqual(calls, [['push_enabled', true], ['permission', true]]);
        assert.match(textOf(view), /This phone is registered/);
        assert.match(textOf(view), /saved.*reconnect/i);
        assert.doesNotMatch(textOf(view), /Could not confirm your push settings|private token error|Connected for push/);
        nodes(view).find(n => n.props.onPress && textOf(n) === 'Retry connection').props.onPress();
        await flush();
        assert.deepEqual(calls, [['push_enabled', true], ['permission', true], ['permission', true], ['register', 'fixture-token']]);
        assert.match(textOf(render()), /Connected for push notifications/);
        assert.doesNotMatch(textOf(render()), /Retry connection/);
        return;
      }
      if (isDemo) {
        assert.deepEqual(calls, [['push_enabled', true]]);
        assert.equal(settings.registered, false);
        assert.doesNotMatch(textOf(render()), /Connect this device|Open Android settings/);
        return;
      }
      assert.deepEqual(calls, [['push_enabled', true], ...(os === 'android' ? [['permission', true]] : []),
        ...(permission ? [['register', 'fixture-token']] : [])]);
      assert.equal(settings.registered, permission);
      if (os === 'android' && !permission) assert.match(textOf(render()), /Allow notifications in Android settings/);
    });
  }
  console.log(`Notifications UI: ${checks} checks passed.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
