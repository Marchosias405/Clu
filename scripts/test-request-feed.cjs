/* global __dirname */
// Exercise the request client and the installed Supabase query builder without network access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const { createClient } = require('@supabase/supabase-js');

const now = Date.parse('2026-11-01T08:30:00Z');
class Clock extends Date { static now() { return now; } }
const compile = file => ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/lib', file), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const requestsCode = compile('requests.ts'), offersCode = compile('offers.ts');
const boardCode = compile('leaderboard.ts');
const row = (id, more = {}) => ({ id, category: 'delivery', status: 'open', item_size: 'medium',
  owner_id: 'poster', owner_archived_at: null, deadline_at: '2026-11-02T16:30:00Z', ...more });
const ids = page => Array.from(page.items, item => item.id);

function localStore() {
  const values = new Map();
  return {
    getAllKeys: async () => [...values.keys()],
    getItem: async key => values.get(key) ?? null,
    setItem: async (key, value) => { values.set(key, value); },
    removeItem: async key => { values.delete(key); },
    multiRemove: async keys => { keys.forEach(key => values.delete(key)); },
  };
}

function client(responses, userIds = [], storage = localStore(), timers = {}) {
  const calls = [];
  const rest = createClient('https://fixture.invalid', 'fixture-only', {
    accessToken: async () => null,
    global: { fetch: async (url, init) => {
      calls.push({ url: new URL(url), body: init.body && JSON.parse(init.body), headers: new Headers(init.headers), signal: init.signal });
      const reply = await responses.shift();
      if (reply === undefined) throw Error('Unexpected request to ' + url);
      if (reply instanceof Response) return reply;
      return Response.json(reply);
    } },
  });
  const supabase = {
    from: rest.from.bind(rest), rpc: rest.rpc.bind(rest), storage: rest.storage,
    auth: { getSession: async () => { const id = userIds.shift();
      return { data: { session: id ? { user: { id }, access_token: 'test-token-' + id } : null }, error: null }; } },
  };
  function load(code, modules) {
    const exports = {};
    vm.runInNewContext(code, { Date: Clock, exports, AbortController, setTimeout, clearTimeout, ...timers, require: name => {
      assert.ok(Object.hasOwn(modules, name), name); return modules[name];
    } });
    return exports;
  }
  const offers = load(offersCode, { './supabase': { supabase } });
  return { calls, offerError: offers.offerError, ...load(requestsCode, { './serverClock': { serverNow: Clock.now }, './supabase': { supabase }, './offers': offers, './profiles': {}, './points': {} }),
    ...load(boardCode, { './supabase': { supabase }, './offers': offers, './env': { env: { supabaseUrl: 'https://fixture.invalid' } },
      '@react-native-async-storage/async-storage': { default: storage } }) };
}

const viewer = '00000000-0000-4000-8000-000000000001';
const peer = '00000000-0000-4000-8000-000000000002';
const entrant = { rank: 1, points: 250, major: 'Design', is_self: false, profile_id: peer,
  access_level: 'profile', year_of_study: 3, interests: ['Cooking', 'Hiking'],
  display_name: 'Maya', avatar_path: peer + '/photo.png', is_sfu_verified: true };
const standings = { identity_private: true, revision: viewer, entries: [entrant] };

test('leaderboard settings send only the owner preference and its own revision', async () => {
  const app = client([standings, { ...standings, identity_private: false, revision: peer }], Array(4).fill(viewer));
  const board = await app.readLeaderboard(viewer);
  assert.equal(board.entries[0].profile_id, peer);
  assert.equal(board.entries[0].year_of_study, 3);
  assert.deepEqual(Array.from(board.entries[0].interests), ['Cooking', 'Hiking']);
  const saved = await app.setLeaderboardPrivacy(viewer, false, board.revision);
  assert.equal(saved.identity_private, false);
  assert.deepEqual(app.calls.map(call => call.url.pathname), [
    '/rest/v1/rpc/get_points_leaderboard', '/rest/v1/rpc/set_leaderboard_privacy',
  ]);
  assert.deepEqual(app.calls[1].body, { p_identity_private: false, p_revision: viewer });
  for (const request of app.calls) assert.equal(request.headers.get('authorization'), 'Bearer test-token-' + viewer);
});

test('a resumed leaderboard waits for the interrupted save before reading the current preference', async () => {
  for (const conflict of [false, true]) {
    let release;
    const saving = new Promise(resolve => { release = resolve; });
    const latest = { ...standings, revision: '00000000-0000-4000-8000-000000000003', identity_private: false };
    const app = client([saving, standings, latest], [viewer, peer, peer, ...Array(3).fill(viewer)]);
    const write = app.setLeaderboardPrivacy(viewer, false, viewer);
    const resumed = app.readLeaderboard(viewer);
    await new Promise(setImmediate);
    assert.equal(app.calls.length, 1, 'Resume has not read the old private value');
    assert.equal(app.calls[0].url.pathname, '/rest/v1/rpc/set_leaderboard_privacy');
    await assert.rejects(app.setLeaderboardPrivacy(viewer, true, viewer), /already in progress/);
    assert.equal((await app.readLeaderboard(peer)).identity_private, true, 'Other accounts remain independent');
    if (conflict) {
      release(Response.json({ code: 'PT409', message: 'Conflict' }, { status: 409 }));
      await assert.rejects(write, { code: 'PT409' });
    } else {
      release({ ...standings, identity_private: false, revision: peer });
      await write;
    }
    const fresh = await resumed;
    assert.equal(fresh.revision, latest.revision, 'Use the server reread even if the save returned a board');
    assert.equal(fresh.identity_private, false);
    assert.equal(app.calls.length, 3);
  }
});

test('a lost privacy response keeps the gate until the old revision cannot commit', async () => {
  const lost = () => Response.json({ message: 'Gateway timeout' }, { status: 504 });
  const fresh = { ...standings, revision: peer };
  const app = client([lost(), lost(), standings, fresh], Array(10).fill(viewer));
  await assert.rejects(app.setLeaderboardPrivacy(viewer, false, viewer));
  await assert.rejects(app.readLeaderboard(viewer));
  await assert.rejects(app.setLeaderboardPrivacy(viewer, false, viewer), /Refresh/);
  assert.equal(app.calls.length, 2);
  assert.equal((await app.readLeaderboard(viewer)).revision, peer);
  assert.deepEqual(app.calls[3].body, { p_revision: viewer, p_identity_private: true },
    'Reconcile the observed private value without replaying a request to show the name');
  const committed = client([lost(), fresh], Array(5).fill(viewer));
  await assert.rejects(committed.setLeaderboardPrivacy(viewer, false, viewer));
  assert.equal((await committed.readLeaderboard(viewer)).revision, peer);
  assert.equal(committed.calls.length, 2, 'A changed revision needs no further write');
  const hide = client([lost(), { ...standings, identity_private: false }, fresh], Array(6).fill(viewer));
  await assert.rejects(hide.setLeaderboardPrivacy(viewer, true, viewer));
  assert.equal((await hide.readLeaderboard(viewer)).identity_private, true);
  assert.deepEqual(hide.calls[2].body, { p_revision: viewer, p_identity_private: true },
    'A delayed hide request cannot be cancelled by an older public snapshot');
});

test('an interrupted reveal is fenced after a cold restart, even if fetch ignores abort', async () => {
  const storage = localStore();
  let expire, finish;
  const hung = new Promise(resolve => { finish = resolve; });
  const first = client([hung], [viewer], storage, {
    setTimeout: (callback, ms) => { assert.equal(ms, 30000); expire = callback; return 1; },
    clearTimeout: () => {},
  });
  const writing = first.setLeaderboardPrivacy(viewer, false, viewer);
  await new Promise(setImmediate);
  assert.equal(first.calls.length, 1);
  assert.equal((await storage.getAllKeys()).length, 1);
  // A second VM has the same persistent storage and no shared JS state.
  const next = client([standings, { ...standings, revision: peer }], Array(5).fill(viewer), storage);
  await assert.rejects(next.setLeaderboardPrivacy(viewer, false, viewer), /Refresh/);
  assert.equal((await next.readLeaderboard(viewer)).revision, peer);
  assert.deepEqual(next.calls[1].body, { p_revision: viewer, p_identity_private: true });
  assert.deepEqual(await storage.getAllKeys(), []);
  expire();
  await assert.rejects(writing, /timed out/);
  assert.equal(first.calls[0].signal.aborted, true);
  finish(Response.json({ code: 'PT409' }, { status: 409 }));
});

test('restarted privacy recovery trusts a changed revision, and storage failures prevent dispatch', async () => {
  const storage = localStore();
  const before = client([Response.json({}, { status: 504 })], [viewer], storage);
  await assert.rejects(before.setLeaderboardPrivacy(viewer, false, viewer));
  const after = client([{ ...standings, identity_private: false, revision: peer }], [viewer, viewer], storage);
  assert.equal((await after.readLeaderboard(viewer)).identity_private, false);
  assert.equal(after.calls.length, 1);
  assert.deepEqual(await storage.getAllKeys(), []);
  storage.setItem = async () => { throw Error('storage unavailable'); };
  const failed = client([], [viewer], storage);
  await assert.rejects(failed.setLeaderboardPrivacy(viewer, false, viewer), /storage unavailable/);
  assert.equal(failed.calls.length, 0);
});

test('refresh replaces the viewer preview even when the student is outside the top 50', async () => {
  const before = { display_name: 'Old name', major: 'Math', is_discoverable: false };
  const after = { display_name: 'New name', major: 'Design', is_discoverable: true };
  const app = client([{ ...standings, viewer: before }, { ...standings, viewer: after }], Array(4).fill(viewer));
  assert.deepEqual({ ...(await app.readLeaderboard(viewer)).viewer }, before);
  assert.deepEqual({ ...(await app.readLeaderboard(viewer)).viewer }, after);
});

test('restricted cards never expose profile details or trigger photo lookups, even if the response contains extra fields', async () => {
  const app = client([{ ...standings, entries: [
    { ...entrant, access_level: 'anonymous' },
    { ...entrant, rank: 2, profile_id: viewer, is_self: true, avatar_path: viewer + '/avatar.png' },
    { ...entrant, rank: 3, access_level: 'name', profile_id: null },
    { ...entrant, rank: 4, access_level: 'name' },
    { ...entrant, rank: 5, profile_id: null },
    { ...entrant, rank: 6, access_level: undefined },
  ] }], [viewer, viewer]);
  const { entries } = await app.readLeaderboard(viewer);
  for (const row of entries) {
    assert.equal(row.major, 'Design');
    assert.equal(row.points, 250);
    assert.equal(row.display_name, row.rank === 3 || row.rank === 4 ? 'Maya' : null);
    for (const field of ['profile_id', 'avatar_path', 'is_sfu_verified', 'year_of_study', 'interests']) assert.equal(row[field], null);
  }
  assert.equal(entries[1].is_self, true);
  assert.equal((await app.leaderboardPhotos(viewer, entries)).size, 0);
  assert.equal(app.calls.length, 1);
});

test('leaderboard fails closed on invalid rankings, unconfirmed privacy writes and session changes', async () => {
  const tooMany = { ...standings, entries: Array.from({ length: 51 }, (_, i) => ({ ...entrant, rank: i + 1 })) };
  await assert.rejects(client([tooMany], [viewer, viewer]).readLeaderboard(viewer), /Invalid leaderboard/);
  await assert.rejects(client([standings], [viewer, viewer]).setLeaderboardPrivacy(viewer, false, viewer), /not confirmed/);
  await assert.rejects(client([standings], [viewer, peer]).readLeaderboard(viewer), /account changed/);
  const changed = client([], [peer]);
  await assert.rejects(changed.setLeaderboardPrivacy(viewer, false, viewer), /account changed/);
  assert.equal(changed.calls.length, 0);
});

const categories = { ALL: null, DELIVERY: 'delivery', PICKUP: 'pickup', 'EVENT HELP': 'event_help', 'STUDY HELP': 'study_help', OTHER: 'other' };
test('campus filters use their backend category and an empty page stops before loading details', async () => {
  for (const [filter, backend] of Object.entries(categories)) {
    const api = client([[]]);
    const page = await api.loadRequests(filter, null, 40);
    assert.equal(api.calls.length, 1);
    assert.equal(api.calls[0].url.pathname, '/rest/v1/rpc/get_request_feed');
    assert.deepEqual(api.calls[0].body, { p_category: backend, p_limit: 20, p_offset: 40 });
    assert.deepEqual(ids(page), []);
    assert.equal(page.hasMore, false); assert.equal(page.nextOffset, 40);
  }
});

test('owner history independently filters by account, category and archive state with stable pagination', async () => {
  for (const [filter, backend] of Object.entries(categories)) {
    for (const archived of [true, false]) {
      const count = archived ? 20 : 1;
      const api = client([Array.from({ length: count }, (_, i) => row('r' + i, { status: 'completed' }))]);
      const page = await api.loadRequests(filter, 'poster', 20, archived);
      assert.equal(api.calls.length, 1);
      const { pathname, searchParams } = api.calls[0].url;
      assert.equal(pathname, '/rest/v1/requests');
      assert.equal(searchParams.get('owner_id'), 'eq.poster');
      assert.equal(searchParams.get('owner_archived_at'), archived ? 'not.is.null' : 'is.null');
      assert.equal(searchParams.get('category'), filter === 'DELIVERY' ? 'in.(delivery,pickup)' : backend && 'eq.' + backend);
      assert.equal(searchParams.get('order'), 'created_at.desc,id.desc');
      assert.equal(searchParams.get('offset'), '20'); assert.equal(searchParams.get('limit'), '20');
      assert.equal(page.items[0].status, 'completed');
      assert.equal(page.hasMore, count === 20); assert.equal(page.nextOffset, 20 + count);
    }
  }
});

test('the campus feed keeps server order and advances by every selected ID even when a row disappears', async () => {
  const all = Array.from({ length: 20 }, (_, i) => ({ id: 'r' + i }));
  const api = client([all, [row('r18'), row('r3')], [{ id: 'r20' }], [row('r20')]]);
  const first = await api.loadRequests('ALL', null, 0);
  assert.deepEqual(ids(first), ['r3', 'r18']);
  assert.equal(first.hasMore, true); assert.equal(first.nextOffset, 20);
  assert.equal(api.calls[1].url.searchParams.get('id'), 'in.(' + all.map(item => item.id).join(',') + ')');
  const next = await api.loadRequests('ALL', null, first.nextOffset);
  assert.equal(api.calls[2].body.p_offset, 20);
  assert.deepEqual(ids(next), ['r20']); assert.equal(next.hasMore, false); assert.equal(next.nextOffset, 21);
});

test('rows which stop matching the public feed between selection and detail loading stay out of the results', async () => {
  const data = [row('closed', { status: 'accepted' }), row('cancelled', { status: 'cancelled' }),
    row('expired', { deadline_at: new Date(now).toISOString() }), row('changed', { category: 'study_help' }), row('valid')];
  const api = client([data.map(({ id }) => ({ id })), data]);
  const page = await api.loadRequests('DELIVERY', null, 0);
  assert.deepEqual(ids(page), ['valid']);
  assert.equal(page.nextOffset, 5);
});

test('Delivery keeps legacy pickup routes alongside deliveries in server order', async () => {
  const pickup = row('legacy', {
    category: 'pickup', title: 'Return a textbook',
    pickup_request_details: { pickup_location: 'Bookstore', destination: 'Library' },
  });
  const api = client([[{ id: 'legacy' }, { id: 'recent' }], [row('recent'), pickup]]);
  const page = await api.loadRequests('DELIVERY', null, 0);
  assert.deepEqual(ids(page), ['legacy', 'recent']);
  assert.equal(page.items[0].pickupLocation, 'Bookstore');
  assert.equal(page.items[0].dropoffLocation, 'Library');
  assert.equal(page.nextOffset, 2);
  assert.equal(api.calls.length, 2, 'One paginated feed query and one detail query serve both categories');
});

test('only current team requests stay open for offers after the poster selects someone', async () => {
  const accepted = { status: 'accepted', selected_helper_count: 2 };
  const data = [
    row('legacy', accepted),
    row('old', { ...accepted, team_revision: null }),
    row('active', { ...accepted, team_revision: 2 }),
    row('ended', { ...accepted, team_revision: 1, deadline_at: new Date(now).toISOString() }),
    row('completed', { status: 'completed', team_revision: 2 }),
    row('open'),
  ];
  const api = client([data.map(({ id }) => ({ id })), data]);
  const page = await api.loadRequests('ALL', null, 0);
  assert.deepEqual(ids(page), ['active', 'open']);
  assert.equal(page.items[0].selectedHelperCount, 2);
  assert.equal(page.items[0].pendingOfferCount, undefined);
  assert.equal(page.nextOffset, data.length);
  assert.equal(api.calls.length, 2, 'The public feed never requests poster-only pending counts');
});

test('My requests fetches pending counts once for eligible offers and matches counts by ID', async () => {
  const data = [
    row('r1', { team_revision: null }),
    row('r2', { team_revision: 2, status: 'accepted', selected_helper_count: 2 }),
    row('closed', { team_revision: 3, status: 'completed' }),
    row('timer', { team_revision: null, deadline_at: new Date(now).toISOString() }),
    row('legacy', { status: 'accepted' }),
  ];
  const api = client([data, [
    { request_id: 'r2', pending_count: 3 },
    { request_id: 'r1', pending_count: 0 },
    { request_id: 'closed', pending_count: 5 },
  ]]);
  const page = await api.loadRequests('ALL', 'poster', 0);
  assert.equal(api.calls.length, 2);
  assert.equal(api.calls[1].url.pathname, '/rest/v1/rpc/my_pending_offer_counts');
  assert.deepEqual(api.calls[1].body, { p_ids: ['r1', 'r2'] });
  assert.deepEqual(Array.from(page.items, item => item.pendingOfferCount), [0, 3, undefined, undefined, undefined]);
  assert.equal(page.items[1].selectedHelperCount, 2);
  assert.equal(page.items[4].selectedHelperCount, 1, 'Legacy accepted requests retain their helper');
  assert.equal(page.nextOffset, data.length);
});

test('unavailable counts preserve the owner list without falsely displaying zero offers', async () => {
  const data = [row('r1', { team_revision: null })];
  for (const reply of [
    Response.json({ code: '42501' }, { status: 403 }),
    Response.json({ message: 'Unavailable' }, { status: 503 }),
    null, [], [null], [{ request_id: 'r1', pending_count: -1 }], [{ request_id: 'r1', pending_count: '2' }],
  ]) {
    const api = client([data, reply]);
    const page = await api.loadRequests('ALL', 'poster', 0);
    assert.deepEqual(ids(page), ['r1']);
    assert.equal(page.items[0].pendingOfferCount, undefined);
  }
});

test('owner history expires an open request at its exact deadline and displays the Vancouver deadline', async () => {
  const data = [row('before', { deadline_at: new Date(now - 1).toISOString() }),
    row('equal', { deadline_at: new Date(now).toISOString() }), row('after', { deadline_at: new Date(now + 1).toISOString() }),
    row('accepted', { status: 'accepted', deadline_at: '2026-10-31T03:30:00-07:00' })];
  const page = await client([data]).loadRequests('ALL', 'poster', 0);
  assert.deepEqual(Array.from(page.items, item => item.status), ['expired', 'expired', 'open', 'accepted']);
  const localTime = new Intl.DateTimeFormat(undefined, { timeZone: 'America/Vancouver', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric' });
  for (const item of page.items) assert.equal(item.timeLabel, localTime.format(new Date(item.deadlineAt)));
});

test('an invalid deadline does not break owner history or open a request for offers', async () => {
  const api = client([[row('invalid', { deadline_at: 'not a time' }), row('valid')]]);
  const page = await api.loadRequests('ALL', 'poster', 0);
  assert.deepEqual(ids(page), ['invalid', 'valid']);
  assert.equal(page.items[0].timeLabel, 'Invalid Date');
  assert.equal(api.isTakingOffers(page.items[0]), false);
});

test('a failed public feed, detail read, or owner history rejects instead of reporting an empty page', async () => {
  const denied = () => Response.json({ code: '42501', message: 'Test denial' }, { status: 403 });
  for (const [replies, owner] of [[[denied()], null], [[[{ id: 'r1' }], denied()], null], [[denied()], 'poster']]) {
    await assert.rejects(client(replies).loadRequests('ALL', owner, 0), { code: '42501' });
  }
});

test('owner actions refuse a missing or changed account and pin authorized operations to the initiating session', async () => {
  for (const [method, args, rpc] of [['cancelRequest', [3, 'accepted'], 'cancel_my_request_for_round'],
    ['setRequestArchived', [true], 'set_my_request_archived']]) {
    for (const userId of [null, 'other']) {
      const api = client([], [userId]);
      await assert.rejects(api[method]('poster', 'r1', ...args), /account changed/i);
      assert.equal(api.calls.length, 0);
    }
    const api = client([null], ['poster', 'other']);
    await assert.rejects(api[method]('poster', 'r1', ...args), /account changed/i);
    assert.equal(api.calls.length, 1);
    assert.equal(api.calls[0].url.pathname, '/rest/v1/rpc/' + rpc);
    assert.equal(api.calls[0].headers.get('Authorization'), 'Bearer test-token-poster');
  }
});

const feedFilename = path.resolve(__dirname, '../src/app/(tabs)/requests.tsx');
const feedCode = ts.transpileModule(fs.readFileSync(feedFilename, 'utf8'), {
  fileName: feedFilename,
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText;

function feedNodes(node) {
  if (Array.isArray(node)) return node.flatMap(feedNodes);
  if (!node || typeof node !== 'object') return [];
  return [node, ...feedNodes(node.props.children)];
}

function feedText(node) {
  if (Array.isArray(node)) return node.map(feedText).join('');
  if (node == null || typeof node === 'boolean') return '';
  return typeof node === 'object' ? feedText(node.props.children) : String(node);
}

function feedScreen({ platform = 'android', fontScale = 1, width = 390 } = {}) {
  const { appendRequestPage, isTakingOffers } = client([]);
  const reads = [], routes = [], snapshots = [], timers = new Set(), slots = [];
  const effects = [], cleanups = [], nextEffects = [];
  let user = { id: 'poster' }, tree, cursor, dirty = true, back, keydown;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState(initial) {
      const index = cursor++;
      const slot = slots[index] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [slot.value, next => {
        const value = typeof next === 'function' ? next(slot.value) : next;
        if (!Object.is(slot.value, value)) { slot.value = value; dirty = true; }
      }];
    },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useCallback(callback, deps) {
      const index = cursor++;
      if (!slots[index] || !deps.every((dep, i) => Object.is(dep, slots[index].deps[i]))) slots[index] = { callback, deps };
      return slots[index].callback;
    },
  };
  const modules = {
    '@/components/RequestLayout': { __esModule: true, default: "View" },
    '@/components/LoadingState': require('./loading-test-mock.cjs'),
    react,
    'react-native': {
      ...Object.fromEntries(['ActivityIndicator', 'RefreshControl', 'Pressable', 'ScrollView', 'Text', 'View'].map(name => [name, name])),
      BackHandler: { addEventListener: (event, listener) => {
        assert.equal(event, 'hardwareBackPress');
        back = listener;
        return { remove: () => { back = undefined; } };
      } },
      Platform: { OS: platform },
      useWindowDimensions: () => ({ width, fontScale }),
      StyleSheet: { create: styles => styles },
    },
    '@expo/vector-icons': { Ionicons: 'Ionicons' },
    'expo-router': { useRouter: () => ({ push(route) { routes.push(route); } }), useFocusEffect: callback => nextEffects.push(callback) },
    '../../context/AuthContext': { useAuth: () => ({ user }) },
    '@/components/RequestMascot': 'RequestMascot',
    '@/components/PointsLeaderboard': { PointsLeaderboard: 'PointsLeaderboard' },
    '../../components/ScreenHeader': 'ScreenHeader',
    '../../components/NotificationBell': 'NotificationBell',
    '../../lib/requests': {
      appendRequestPage, isTakingOffers,
      loadRequests: (...args) => new Promise((resolve, reject) => reads.push({ args, resolve, reject })),
      requestError: error => error.message,
    },
  };
  const exports = {};
  vm.runInNewContext(feedCode, {
    document: {
      addEventListener: (event, listener) => { assert.equal(event, 'keydown'); keydown = listener; },
      removeEventListener: (event, listener) => { assert.equal(keydown, listener); keydown = undefined; },
    },
    exports, require(name) { assert.ok(name in modules, 'Unexpected import ' + name); return modules[name]; },
    setInterval: callback => { timers.add(callback); return callback; }, clearInterval: callback => timers.delete(callback),
  });
  function render() {
    let count = 0;
    while (dirty) {
      assert.ok(++count < 50, 'Feed render should settle');
      dirty = false;
      cursor = 0;
      nextEffects.length = 0;
      tree = exports.default();
      snapshots.push(feedText(tree));
      nextEffects.forEach((effect, index) => {
        if (effect === effects[index]) return;
        cleanups[index]?.();
        effects[index] = effect;
        cleanups[index] = effect();
      });
    }
  }
  const button = label => feedNodes(tree).find(node => node.type === 'Pressable' &&
    (node.props.accessibilityLabel ?? feedText(node)) === label);
  const titles = () => feedNodes(tree).filter(node => node.type === 'Pressable' && node.props.accessibilityLabel?.startsWith('View '))
    .map(node => node.props.accessibilityLabel.slice(5));
  function press(label) {
    const control = button(label);
    assert.ok(control && !control.props.disabled, 'Expected enabled control ' + label);
    control.props.onPress();
    render();
  }
  function refresh() {
    feedNodes(tree).find(node => node.type === 'ScrollView' && node.props.refreshControl).props.refreshControl.props.onRefresh();
    render();
  }
  function tick() { for (const callback of timers) callback(); render(); }
  function dismiss() {
    if (platform === 'android') assert.equal(back(), true);
    else keydown({ key: 'Escape' });
    render();
    assert.equal(back, undefined);
    assert.equal(keydown, undefined);
  }
  async function settle() { await new Promise(setImmediate); render(); }
  function switchUser(id) { user = id ? { id } : null; dirty = true; render(); }
  render();
  return { reads, routes, snapshots, button, titles, press, refresh, tick, settle, dismiss, switchUser, loaders: type => feedNodes(tree).filter(node => node.type === type), text: () => feedText(tree) };
}

const feedRow = id => ({ id, title: 'Request ' + id, description: 'A campus request', category: 'DELIVERY', points: 10 });
const feedPage = (ids, nextOffset = ids.length, hasMore = false) => ({ items: ids.map(feedRow), nextOffset, hasMore });

test('one type selector replaces the scrolling tabs and closes on selection or Back and Escape', () => {
  for (const platform of ['android', 'web']) {
    const app = feedScreen({ platform, width: 320, fontScale: 1.8 });
    const trigger = 'Request type, All types';
    assert.equal(app.button(trigger).props.accessibilityState.expanded, false);
    assert.equal(app.button(trigger).props['aria-expanded'], false);
    assert.equal(app.loaders('ScrollView').length, 1);
    assert.doesNotMatch(app.text(), /Event help|Study help|Other|Pickup/);
    app.press(trigger);
    assert.equal(app.button(trigger).props.accessibilityState.expanded, true);
    assert.equal(app.button(trigger).props['aria-expanded'], true);
    const options = app.loaders('Pressable').filter(node => node.props.accessibilityRole === 'radio');
    assert.deepEqual(options.map(feedText), ['All types', 'Delivery', 'Event help', 'Study help', 'Other']);
    assert.deepEqual(options.map(node => node.props['aria-checked']), [true, false, false, false, false]);
    app.dismiss();
    assert.equal(app.button(trigger).props.accessibilityState.expanded, false);
    assert.equal(app.reads.length, 1, 'Opening the menu keeps the active read');
    app.press(trigger);
    app.press('Delivery');
    const selected = 'Request type, Delivery';
    assert.equal(app.button(selected).props.accessibilityState.expanded, false);
    assert.deepEqual(app.reads[1].args, ['DELIVERY', null, 0, false]);
    app.press(selected);
    assert.equal(app.button('Delivery').props.accessibilityState.checked, true);
    app.press('All types');
    assert.deepEqual(app.reads[2].args, ['ALL', null, 0, false]);
  }
});

test('the entire request row opens its route and shows Vancouver time, stops and only the relevant offer counts', async () => {
  const app = feedScreen();
  const delivery = { ...feedRow('r1'), pickupLocation: 'Bookstore', dropoffLocation: 'Convocation Mall',
    status: 'accepted', teamRevision: 1, selectedHelperCount: 2, pendingOfferCount: 3, deadlineAt: '2027-01-06T01:00:00Z' };
  const page = { ...feedPage(['r1']), items: [delivery] };
  app.reads[0].resolve(page);
  await app.settle();
  const row = app.button('View Request r1');
  assert.match(feedText(row), /Bookstore.*Convocation Mall/);
  assert.match(feedText(row), /Offers open.*2 helpers selected/);
  const vancouverDeadline = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Vancouver', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(new Date(delivery.deadlineAt));
  assert.ok(vancouverDeadline.startsWith('Jan 5'));
  assert.ok(feedText(row).includes(`Ends ${vancouverDeadline}`));
  assert.doesNotMatch(feedText(row), /3 offers|View Details|[·•]/);
  assert.equal(feedNodes(row).filter(node => node.type === 'Pressable').length, 1);
  app.press('View Request r1');
  assert.equal(app.routes[0].pathname, '/requests/[id]');
  assert.equal(app.routes[0].params.id, 'r1');
  app.press('My requests');
  app.reads[1].resolve(page);
  await app.settle();
  assert.match(app.text(), /3 offers.*2 helpers selected/);
  app.refresh();
  app.reads[2].resolve({ ...page, items: [{ ...delivery, pendingOfferCount: undefined, selectedHelperCount: undefined }] });
  await app.settle();
  assert.doesNotMatch(app.text(), /0 offers|No helper selected/);
  app.press('My offers');
  assert.equal(app.routes[1], '/requests/offers');
});

test('Other shows the per-person price and team size and keeps full requests open to offers', async () => {
  const api = client([[{ id: 'r1' }], [row('r1', { title: 'Find a book', points: 15, people_needed: 2,
    category: 'other', team_revision: 2, selected_helper_count: 2, status: 'accepted' })]]);
  const page = await api.loadRequests('OTHER', null, 0);
  assert.equal(page.items[0].category, 'OTHER');
  assert.equal(page.items[0].peopleNeeded, 2);
  const app = feedScreen();
  app.reads[0].resolve(feedPage([]));
  await app.settle();
  app.press('Request type, All types');
  app.press('Other');
  assert.deepEqual(app.reads[1].args, ['OTHER', null, 0, false]);
  app.reads[1].resolve(page);
  await app.settle();
  const card = app.button('View Find a book');
  assert.match(feedText(card), /15 pts each.*Offers open.*2 of 2 selected/);
  assert.match(card.props.accessibilityHint, /15 points per helper.*2 of 2 selected/);
});

test('only a failed attempt to add a helper beyond capacity suggests replacing one', () => {
  const api = client([]);
  const error = { code: '23514', message: 'violates check constraint "requests_helper_capacity_check"' };
  for (const action of ['add', 'accepted']) assert.match(api.offerError(error, action), /replace a helper/i);
  assert.doesNotMatch(api.offerError(error, 'withdrawn'), /replace a helper/i);
  assert.doesNotMatch(api.offerError({ ...error, message: 'another constraint' }, 'add'), /replace a helper/i);
});

test('Requests opens the board without a new tab, pauses feed refresh and clears it across accounts', async () => {
  const app = feedScreen();
  app.reads[0].resolve(feedPage(['r1']));
  await app.settle();
  app.press('Leaderboard');
  const [board] = app.loaders('PointsLeaderboard');
  assert.equal(board.props.userId, 'poster');
  app.tick();
  assert.equal(app.reads.length, 1);
  board.props.onBack();
  await app.settle();
  assert.equal(app.reads.length, 2, 'Returning to Requests immediately refreshes the feed');
  assert.ok(app.button('My offers'));
  app.press('Leaderboard');
  app.switchUser('another');
  assert.equal(app.loaders('PointsLeaderboard').length, 0);
  assert.ok(app.button('Leaderboard'));
});

test('background feed refresh keeps visible requests while pending or offline and replaces them after success', async () => {
  const app = feedScreen();
  assert.doesNotMatch(app.text(), /No requests found/);
  assert.equal(app.loaders('LoadingSkeleton')[0]?.props.variant, 'requests');
  app.reads[0].resolve(feedPage(['r1', 'r2']));
  await app.settle();
  app.tick();
  assert.deepEqual(app.titles(), ['Request r1', 'Request r2']);
  assert.equal(app.loaders('LoadingSkeleton').length, 0, 'Refresh preserves cards without placeholders');
  assert.equal(app.loaders('LoadingNotice').length, 0, 'Native pull-to-refresh avoids a jumping banner');
  app.tick();
  assert.equal(app.reads.length, 2, 'A timer cannot interrupt an in-flight refresh');
  app.reads[1].reject(new Error('Connection unavailable'));
  await app.settle();
  assert.deepEqual(app.titles(), ['Request r1', 'Request r2']);
  assert.match(app.text(), /Connection unavailable/);
  assert.equal(app.loaders('LoadingSkeleton').length, 0, 'Failure stays actionable');
  assert.doesNotMatch(app.text(), /No requests found/);
  app.press('Retry requests');
  assert.deepEqual(app.titles(), ['Request r1', 'Request r2']);
  app.reads[2].resolve(feedPage(['r3']));
  await app.settle();
  assert.deepEqual(app.titles(), ['Request r3']);
  assert.doesNotMatch(app.text(), /Connection unavailable/);
});

test('loaded feed pages retain their append offset after errors and timers never collapse expanded history', async () => {
  const app = feedScreen();
  app.reads[0].resolve(feedPage(['r1', 'r2'], 20, true));
  await app.settle();
  const append = app.button('Load more').props.onPress;
  app.press('Load more');
  append();
  app.tick();
  assert.equal(app.reads.length, 2, 'Repeated append and timer calls share the in-flight guard');
  assert.equal(app.reads[1].args[2], 20);
  app.reads[1].reject(new Error('Offline append'));
  await app.settle();
  assert.deepEqual(app.titles(), ['Request r1', 'Request r2']);
  app.press('Load more');
  assert.equal(app.reads[2].args[2], 20);
  app.reads[2].resolve(feedPage(['r2', 'r3'], 40, true));
  await app.settle();
  assert.deepEqual(app.titles(), ['Request r1', 'Request r2', 'Request r3'], 'Overlapping pages display each request once');
  app.tick();
  assert.equal(app.reads.length, 3, 'Older loaded pages wait for an explicit refresh');
  app.refresh();
  assert.equal(app.reads[3].args[2], 0);
  app.reads[3].reject(new Error('Offline refresh'));
  await app.settle();
  assert.deepEqual(app.titles(), ['Request r1', 'Request r2', 'Request r3']);
  app.press('Load more');
  assert.equal(app.reads[4].args[2], 40, 'A failed refresh must keep the expanded-page offset');
  app.reads[4].resolve(feedPage(['r4'], 41));
  await app.settle();
  app.refresh();
  app.reads[5].resolve(feedPage(['r5'], 20, true));
  await app.settle();
  assert.deepEqual(app.titles(), ['Request r5']);
  app.press('Load more');
  assert.equal(app.reads[6].args[2], 20, 'A successful explicit refresh restarts pagination');
});

test('changing feed scope immediately hides previous rows and ignores older refreshes across filters and accounts', async () => {
  const app = feedScreen();
  app.reads[0].resolve(feedPage(['campus'], 20, true));
  await app.settle();
  app.tick();
  app.press('Request type, All types');
  const beforeFilter = app.snapshots.length;
  app.press('Delivery');
  assert.ok(app.snapshots.slice(beforeFilter).every(text => !text.includes('Request campus')));
  assert.deepEqual(app.reads[2].args, ['DELIVERY', null, 0, false]);
  app.reads[1].resolve(feedPage(['stale-campus']));
  await app.settle();
  assert.deepEqual(app.titles(), []);
  app.reads[2].reject(new Error('Delivery offline'));
  await app.settle();
  assert.deepEqual(app.titles(), []);
  assert.match(app.text(), /Delivery offline/);
  assert.doesNotMatch(app.text(), /No requests found/);
  app.press('My requests');
  assert.deepEqual(app.reads[3].args, ['DELIVERY', 'poster', 0, false]);
  app.reads[3].resolve(feedPage(['mine']));
  await app.settle();
  app.press('View archive');
  assert.deepEqual(app.titles(), []);
  assert.deepEqual(app.reads[4].args, ['DELIVERY', 'poster', 0, true]);
  app.reads[4].resolve(feedPage(['archived']));
  await app.settle();
  assert.ok(app.button('Back to my requests'));
  app.tick();
  const beforeSwitch = app.snapshots.length;
  app.switchUser('helper');
  assert.ok(app.snapshots.slice(beforeSwitch).every(text => !text.includes('Request archived')));
  assert.deepEqual(app.reads[6].args, ['DELIVERY', 'helper', 0, true]);
  app.reads[5].reject(new Error('Stale account error'));
  await app.settle();
  assert.doesNotMatch(app.text(), /Stale account error/);
  app.reads[6].resolve(feedPage(['helper']));
  await app.settle();
  assert.deepEqual(app.titles(), ['Request helper']);
  app.switchUser(null);
  assert.deepEqual(app.titles(), []);
});
