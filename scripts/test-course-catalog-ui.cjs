/* global __dirname */
// Run the actual course screens with controlled focus, accounts, timers and network responses.
const courseListFixture = require('./course-list-fixture.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const ts = require(path.join(root, 'node_modules/typescript'));
const A = 'account-a';
const B = 'account-b';
const fall = { id: 'fall', displayName: 'Fall 2026', year: 2026, season: 'fall', status: 'current', startsOn: '2026-09-09' };
const spring = { id: 'spring', displayName: 'Spring 2027', year: 2027, season: 'spring', status: 'upcoming', startsOn: '2027-01-05' };
const course = (id = 'course-1', term = fall, extra = {}) => ({ id, code: 'CMPT 120', title: 'Introduction to Computing',
  term, status: 'active', campusDisplayName: 'Burnaby', units: 3, membershipStatus: 'enrolled', ...extra });
const page = (courses, nextCursor = null) => ({ courses, nextCursor });
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const textOf = node => node == null || typeof node === 'boolean' ? ''
  : typeof node === 'string' || typeof node === 'number' ? String(node)
    : Array.isArray(node) ? node.map(textOf).join('') : textOf(node.props.children);
function nodes(node, result = []) {
  if (!node || typeof node !== 'object') return result;
  if (Array.isArray(node)) { node.forEach(item => nodes(item, result)); return result; }
  result.push(node); nodes(node.props.children, result); return result;
}
function harness(screen = 'add', initial = {}) {
  let slots = [], focusEffects = new Set(), normalEffects = new Set(), effectQueue = [];
  let cursor = 0, dirty = true, focused = true, tree, currentKey;
  let userId = A, timerId = 0;
  const timers = new Map(), calls = [], searches = [], joins = [], leaves = [], navigation = [];
  const memberships = new Map([[A, initial.memberships ?? []], [B, []]]), membershipQueue = [];
  const equal = (left, right) => left?.length === right?.length && left.every((value, index) => Object.is(value, right[index]));
  const react = {
    Fragment: 'Fragment',
    createElement: (type, properties, ...children) => ({ type, props: { ...properties, children:
      type === 'FlatList' ? [properties.ListHeaderComponent, properties.data.length ? properties.data.map((item, index) => properties.renderItem({ item, index }))
        : properties.ListEmptyComponent, properties.ListFooterComponent] : children } }),
    useState(initialValue) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: typeof initialValue === 'function' ? initialValue() : initialValue };
      const slot = slots[index];
      return [slot.value, next => {
        const value = typeof next === 'function' ? next(slot.value) : next;
        if (!Object.is(slot.value, value)) { slot.value = value; dirty = true; }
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
  const api = {
    getAcademicTerms: async () => { calls.push(['terms']); return initial.terms ?? [spring, fall]; },
    getMyCourses: async id => {
      calls.push(['memberships', id]);
      return membershipQueue.length ? membershipQueue.shift().promise : memberships.get(id) ?? [];
    },
    searchCourseCatalog: (...args) => {
      const result = deferred(); searches.push({ args, ...result }); return result.promise;
    },
    joinCourse: (...args) => { const result = deferred(); joins.push({ args, ...result }); return result.promise; },
    leaveCourse: (...args) => { const result = deferred(); leaves.push({ args, ...result }); return result.promise; },
    isCurrentCourse: item => item.term.status === 'current' && item.membershipStatus === 'enrolled' && item.status !== 'archived',
    isUpcomingCourse: item => item.term.status === 'upcoming' && item.membershipStatus === 'enrolled' && item.status !== 'archived',
    isPreviousCourse: item => item.membershipStatus !== 'left' && (item.term.status === 'past' || item.membershipStatus === 'completed'),
    courseDetailsLabel: (item, separator = ", ") => [item.deliveryMode === 'online' ? 'Online' : item.campusDisplayName,
      item.units == null ? null : `${item.units} units`].filter(Boolean).join(separator),
  };
  const modules = {
    '../../lib/serverClock': { serverNow: Date.now },
    '@/components/CoursePage': { default: 'View', __esModule: true },
    '@/components/LoadingState': require('./loading-test-mock.cjs'),
    '@/components/motion': require('./motion-test-mock.cjs'),
    react,
    '@/context/ConfirmationProvider': { useConfirmation: () => initial.confirmAdd ?? ((title, details, cancel, action) => action.onPress()) },
    'react-native': { Platform: { OS: 'android' }, ActivityIndicator: 'ActivityIndicator', Pressable: 'Pressable', View: 'View', Text: 'Text', FlatList: 'FlatList',
      TextInput: 'TextInput', ScrollView: 'ScrollView', StyleSheet: { create: value => value } },
    '@react-navigation/native': { useFocusEffect },
    'expo-router': { useLocalSearchParams: () => initial.params ?? {}, useRouter: () => ({ push: value => navigation.push(value), back: () => blur() }) },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 0 }) },
    '@expo/vector-icons': { Ionicons: 'Ionicons', FontAwesome5: 'FontAwesome5' },
    '@/context/AuthContext': { useAuth: () => ({ user: userId ? { id: userId } : null }) },
    '@/lib/courses': api,
    '@/lib/courseReviews': {
      getMyUnlistedReviews: initial.unlisted ?? (async () => ({ reviews: [], nextId: null })),
      deleteCourseReview: initial.removeReview,
    },
    '@/components/TabRaccoon': { TabRaccoon: 'TabRaccoon' },
    '../../components/ScreenHeader': { default: 'ScreenHeader', __esModule: true },
    '../../components/NotificationBell': { default: 'NotificationBell', __esModule: true },
  };
  const clock = courseListFixture(api, initial.now);
  modules['@/lib/courseList'] = clock.exports;
  const directoryModule = {};
  const directorySource = fs.readFileSync(path.join(root, 'src/lib/courseReviewDirectory.ts'), 'utf8');
  vm.runInNewContext(ts.transpileModule(directorySource, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
  } }).outputText, { exports: directoryModule, require: () => ({ supabase: { rpc: (_name, args) => {
    const gate = deferred(); searches.push({ args, ...gate }); return gate.promise;
  } } }) });
  modules['@/lib/courseReviewDirectory'] = directoryModule;
  const filename = screen === 'add' ? 'src/app/courses/add.tsx' :
    screen === 'directory' ? 'src/app/courses/review-directory.tsx' : 'src/app/(tabs)/courses.tsx';
  const compiled = ts.transpileModule(fs.readFileSync(path.join(root, filename), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, Date, console,
    setTimeout: callback => { const id = ++timerId; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id),
    require: name => { assert.ok(name in modules, 'Unexpected import ' + name); return modules[name]; },
  });
  function reset() {
    for (const effect of [...focusEffects, ...normalEffects]) effect.cleanup?.();
    slots = []; focusEffects = new Set(); normalEffects = new Set(); effectQueue = [];
  }
  function render() {
    let iterations = 0;
    while (dirty) {
      assert.ok(++iterations < 100, 'Render settles'); dirty = false;
      const outer = exports.default();
      if (currentKey !== outer?.props.key) { reset(); currentKey = outer?.props.key; }
      cursor = 0; tree = outer ? outer.type(outer.props) : null;
      while (effectQueue.length) effectQueue.shift()();
    }
  }
  async function settle() { for (let i = 0; i < 6; i++) { render(); await new Promise(setImmediate); } render(); }
  function advance() { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach(run => run()); render(); }
  function blur() { if (!focused) return; focused = false; for (const effect of focusEffects) { effect.cleanup?.(); effect.cleanup = null; } }
  function focus() { if (focused) return; focused = true; for (const effect of focusEffects) effect.cleanup = effect.callback(); render(); }
  function button(label) {
    const found = nodes(tree).find(node => node.type === 'Pressable'
      && (textOf(node) === label || node.props.accessibilityLabel === label || node.props.accessibilityLabel?.startsWith(label + ',')));
    assert.ok(found, 'Missing button ' + label); return found;
  }
  function press(label) { const found = button(label); assert.ok(!found.props.disabled, label + ' is enabled'); found.props.onPress(); render(); }
  function reviewCard(code = 'CMPT 120') {
    const found = nodes(tree).find(node => node.type === 'Pressable'
      && node.props.accessibilityLabel?.startsWith('Read reviews for ' + code + ','));
    assert.ok(found, 'Missing review card ' + code); return found;
  }
  return {
    clock, render, settle, advance, blur, focus, button, press, reviewCard, searches, joins, leaves, navigation, calls, memberships, membershipQueue,
    content: () => textOf(tree), allNodes: () => nodes(tree),
    query: value => { nodes(tree).find(node => node.type === 'TextInput').props.onChangeText(value); render(); },
    switchAccount: id => { userId = id; dirty = true; render(); },
  };
}
let checks = 0;
async function test(name, run) { await run(); checks += 1; console.log('PASS ' + name); }
async function ready(initial) { const app = harness('add', initial); await app.settle(); app.advance(); return app; }
(async () => {
  await test('course confirmation identifies the offering and cancel leaves memberships untouched', async () => {
    let confirm;
    const app = await ready({ confirmAdd(title, details, cancel, action) {
      assert.match(title, /CMPT 120/); assert.match(details, /Fall 2026/);
      assert.equal(cancel, 'Cancel'); assert.equal(action.text, 'Add course'); confirm = action.onPress;
    } });
    app.searches[0].resolve(page([course()])); await app.settle();
    app.press('Add CMPT 120'); assert.equal(app.joins.length, 0);
    app.query('BISC'); confirm(); assert.equal(app.joins.length, 0);
  });
  await test('empty Courses opens the independent review directory', async () => {
    const app = harness('index'); await app.settle();
    app.press('Browse course reviews');
    assert.equal(app.navigation[0], '/courses/review-directory');
  });
  await test('directory searches all terms, opens the shared review page and preserves the query on return', async () => {
    const app = harness('directory'); await app.settle(); app.advance();
    app.query('cmpt'); app.advance();
    app.searches[0].resolve({ data: [{ course_code: 'MATH 100', title: 'Stale result' }] });
    app.searches[1].resolve({ data: [{ course_code: 'CMPT 120', title: 'Computing Science' }] });
    await app.settle(); assert.doesNotMatch(app.content(), /Stale result/);
    app.press('CMPT 120, Computing Science'); app.blur(); app.focus(); await app.settle();
    assert.equal(app.navigation[0].pathname, '/courses/reviews');
    assert.equal(app.navigation[0].params.code, 'CMPT 120');
    assert.match(app.content(), /CMPT 120/);
    assert.equal(app.calls.length, 0); assert.equal(app.joins.length, 0);
  });
  await test('only the author can manage retained reviews, separately from public course search', async () => {
    const saved = { id: 'mine', code: 'ZZXY 223W', term: 'Fall 2020', hidden: false };
    const removals = [];
    const app = harness('directory', {
      unlisted: async id => ({ reviews: id === A ? [saved] : [], nextId: null }),
      removeReview: async (...args) => { removals.push(args); if (removals.length === 1) throw Error('lost'); },
    });
    await app.settle();
    assert.match(app.content(), /Your unlisted reviews/);
    app.query('ZZXY'); app.advance(); app.searches[0].resolve({ data: [] }); await app.settle();
    assert.match(app.content(), /Course not found/);
    assert.doesNotMatch(app.content(), /Your unlisted reviews|Fall 2020/);
    app.query('');
    const label = 'Delete your ZZXY 223W Fall 2020 review';
    app.press(label); app.press('Cancel'); assert.equal(removals.length, 0);
    app.press(label); app.press('Delete review'); await app.settle();
    assert.match(app.content(), /Couldn’t confirm deletion/);
    app.press('Delete review'); await app.settle();
    assert.deepEqual(removals, [['mine', A], ['mine', A]]);
    assert.doesNotMatch(app.content(), /Your unlisted reviews/);
    assert.equal(app.navigation.length, 0);
    app.blur(); app.focus(); await app.settle();
    app.press(label); app.switchAccount(B); await app.settle();
    assert.doesNotMatch(app.content(), /unlisted reviews|Fall 2020|Delete review/);
  });
  await test('a missing owner list offers a retry without exposing private reviews in search', async () => {
    let available = false;
    const app = harness('directory', {
      unlisted: async () => {
        if (!available) throw Error('temporarily unavailable');
        return { reviews: [{ id: 'mine', code: 'ZZXY 223W', term: 'Fall 2020', hidden: false }], nextId: null };
      },
    });
    await app.settle();
    assert.match(app.content(), /Couldn’t load your unlisted reviews/);
    available = true;
    app.press('Retry unlisted reviews'); await app.settle();
    assert.match(app.content(), /Fall 2020/);
    assert.doesNotMatch(app.content(), /Retry unlisted reviews/);
    app.query('ZZXY 223W'); app.advance();
    app.searches[0].resolve({ data: [] }); await app.settle();
    assert.match(app.content(), /Course not found/);
    assert.doesNotMatch(app.content(), /Fall 2020|Your unlisted reviews/);
  });
  await test('refocus waits until the pending deletion settles before listing retained reviews', async () => {
    const removal = deferred();
    let deleted = false, reads = 0;
    const saved = { id: 'mine', code: 'ZZXY 223W', term: 'Fall 2020', hidden: false };
    const app = harness('directory', {
      unlisted: async () => { reads++; return { reviews: deleted ? [] : [saved], nextId: null }; },
      removeReview: async () => { await removal.promise; deleted = true; },
    });
    await app.settle();
    app.press('Delete your ZZXY 223W Fall 2020 review'); app.press('Delete review');
    app.blur(); app.focus(); await app.settle();
    assert.equal(reads, 1, 'A refocus cannot race the still-pending removal');
    removal.resolve(); await app.settle();
    assert.equal(reads, 2);
    assert.doesNotMatch(app.content(), /Your unlisted reviews|Fall 2020/);
  });
  await test('directory distinguishes search failures from misses and never offers an unlisted code', async () => {
    const app = harness('directory'); await app.settle(); app.query(' zzxy223w '); app.advance();
    app.searches[0].resolve({ error: { code: 'offline' } }); await app.settle();
    assert.doesNotMatch(app.content(), /Course not found|Open reviews for/);
    app.press('Try again'); app.searches[1].resolve({ data: [] }); await app.settle();
    assert.match(app.content(), /Course not found/);
    assert.deepEqual(app.allNodes().filter(node => node.type === 'Pressable')
      .map(node => node.props.accessibilityLabel), ['Back', 'Clear search']);
    app.query('missing title'); app.advance();
    assert.doesNotMatch(app.content(), /Course not found/);
    app.searches[2].resolve({ data: [] }); await app.settle();
    assert.match(app.content(), /Course not found/);
    assert.equal(app.navigation.length, 0);
  });
  await test('a partial match allows only the returned catalog course to open', async () => {
    const app = harness('directory'); await app.settle(); app.query('ZZXY 223'); app.advance();
    app.searches[0].resolve({ data: [{ course_code: 'ZZXY 223W', title: 'Archived class' }] });
    await app.settle();
    assert.doesNotMatch(app.content(), /Open reviews for|Course not found/);
    app.press('ZZXY 223W, Archived class');
    assert.equal(app.navigation[0].params.code, 'ZZXY 223W');
  });
  await test('a catalog miss offers no join or review action, even after a late result', async () => {
    const app = await ready(); app.query('ZZXY 223W'); app.advance();
    assert.doesNotMatch(app.content(), /Course not found/);
    app.searches[1].resolve(page([])); await app.settle();
    app.searches[0].resolve(page([course()])); await app.settle();
    assert.match(app.content(), /Course not found/);
    assert.ok(!app.allNodes().some(node => /^(Add |Read reviews for )/.test(node.props.accessibilityLabel)));
    assert.equal(app.joins.length, 0);
    assert.equal(app.navigation.length, 0);
  });
  await test('My Courses scopes a miss to the student’s courses and clearing restores them', async () => {
    const app = harness('index', { memberships: [course()] }); await app.settle();
    app.query('ZZXY 223W');
    assert.match(app.content(), /Course not found in your current courses/);
    app.press('Clear course search');
    assert.match(app.content(), /CMPT 120/);
    assert.doesNotMatch(app.content(), /Course not found/);
  });
  await test('directory paginates distinct course codes and retains earlier results on retry', async () => {
    const app = harness('directory'); await app.settle(); app.advance();
    const rows = Array.from({ length: 26 }, (_, i) => ({ course_code: 'BISC ' + (100 + i), title: 'Biology ' + i }));
    app.searches[0].resolve({ data: rows }); await app.settle();
    assert.doesNotMatch(app.content(), /BISC 125/); app.press('Show more courses');
    assert.equal(app.searches[1].args.p_after_code, 'BISC 124');
    app.searches[1].resolve({ error: { code: 'offline' } }); await app.settle();
    assert.match(app.content(), /BISC 100/); app.press('Try again');
    app.searches[2].resolve({ data: rows.slice(-1) }); await app.settle();
    assert.match(app.content(), /BISC 125/); assert.doesNotMatch(app.content(), /Show more courses/);
  });
  await test('focus loads terms and only this account memberships before starting bounded term search', async () => {
    const app = await ready();
    assert.deepEqual(app.calls, [['terms'], ['memberships', A]]);
    assert.equal(app.searches.length, 1); assert.equal(app.searches[0].args[0].id, fall.id);
    assert.equal(app.allNodes().find(node => node.type === 'LoadingSkeleton')?.props.label, 'Searching courses…');
    assert.doesNotMatch(app.content(), /No active courses/);
    app.searches[0].resolve(page([course()])); await app.settle();
    assert.match(app.content(), /Burnaby\n3 units/);
  });
  await test('typing is debounced and earlier search responses cannot replace a new query', async () => {
    const app = await ready(); app.query('C'); app.query('CM'); app.query('CMPT');
    assert.equal(app.searches.length, 1); app.advance(); assert.equal(app.searches.length, 2);
    assert.equal(app.searches[1].args[1], 'CMPT');
    app.searches[1].resolve(page([course('new', fall, { title: 'Newest result' })])); await app.settle();
    app.searches[0].resolve(page([course('old', fall, { title: 'Stale result' })])); await app.settle();
    assert.match(app.content(), /Newest result/); assert.doesNotMatch(app.content(), /Stale result/);
  });
  await test('changing query immediately clears old cards and blocks stale review and join handlers', async () => {
    const app = await ready(); app.searches[0].resolve(page([course()])); await app.settle();
    const oldRow = app.reviewCard(); const oldAdd = app.button('Add CMPT 120').props.onPress;
    app.query('Math'); oldRow.props.onPress(); oldAdd(); await app.settle();
    assert.equal(app.joins.length, 0); assert.equal(app.navigation.length, 0); assert.equal(app.allNodes().filter(node => node.props.accessibilityLabel?.startsWith('Add CMPT')).length, 0);
  });
  await test('Add opens the closest term from the selected tab and explains unpublished offerings', async () => {
    const summer = { id: 'summer', displayName: 'Summer 2027', year: 2027, season: 'summer', status: 'upcoming', startsOn: '2027-05-10' };
    const terms = [{ ...summer, id: 'later', startsOn: '2027-09-01' }, summer, { ...spring, status: 'current' },
      { ...fall, status: 'past' }, { ...fall, id: 'older', startsOn: '2026-05-11', status: 'past' }];
    for (const [label, expected] of [['Upcoming', 'summer'], ['Previous Terms', 'fall'], ['Current Term', 'spring']]) {
      const mine = harness('mine');
      await mine.settle();
      mine.press(label);
      mine.press('Add a course');
      const route = mine.navigation[0];
      assert.equal(route.pathname, '/courses/add');
      const app = await ready({ terms, params: route.params, now: '2027-02-01T12:00:00Z' });
      assert.equal(app.searches[0].args[0].id, expected);
      app.searches[0].resolve(page([]));
      await app.settle();
      assert.equal(app.content().includes('Summer 2027 courses haven’t been published'), expected === 'summer');
    }
    const stale = await ready({ terms: [fall], params: { period: 'upcoming' } });
    assert.equal(stale.searches[0].args[0].id, fall.id);
  });
  await test('Add from Previous follows My Courses through the Spring break and Vancouver midnight', async () => {
    const summer = { id: 'summer', displayName: 'Summer 2027', startsOn: '2027-05-10', status: 'upcoming' };
    const start = courseListFixture.vancouverMidnight(summer.startsOn);
    for (const [now, status, previous, current] of [
      ['2027-04-26T12:00:00Z', 'current', 'fall', 'spring'],
      ['2027-04-27T12:00:00Z', 'past', 'fall', 'spring'],
      [start - 1, 'past', 'fall', 'spring'],
      [start, 'past', 'spring', 'summer'], // The worker has not rolled statuses forward yet.
    ]) {
      const terms = [summer, { ...spring, startsOn: '2026-12-28', status }, { ...fall, status: 'past' }];
      for (const [period, expected] of [['previous', previous], ['current', current]]) {
        const app = await ready({ terms, params: { period }, now });
        assert.equal(app.searches[0].args[0].id, expected, String(now) + ' ' + period);
      }
    }
  });
  await test('a term break selects the nearest upcoming semester and labels new offerings dynamically', async () => {
    const summer = { id: 'summer', displayName: 'Summer 2028', year: 2028, season: 'summer', status: 'upcoming', startsOn: '2028-05-08' };
    const later = { ...fall, id: 'later', displayName: 'Fall 2028', year: 2028, startsOn: '2028-09-06', status: 'upcoming' };
    const app = await ready({ terms: [later, summer, { ...spring, status: 'past', startsOn: '2028-01-05' }], now: '2028-05-01T12:00:00Z' });
    assert.equal(app.searches[0].args[0].id, summer.id);
    assert.match(app.content(), /Summer 2028 undergraduate courses with 3\+ units/);
    app.press('Fall 2028'); app.advance();
    assert.equal(app.searches[1].args[0].id, later.id);
    assert.match(app.content(), /Fall 2028 undergraduate courses with 3\+ units/);
  });
  await test('term switch clears previous cards, labels Spring coverage and rejects stale responses', async () => {
    const app = await ready(); app.searches[0].resolve(page([course()])); await app.settle();
    const oldAdd = app.button('Add CMPT 120').props.onPress;
    app.press('Spring 2027'); oldAdd(); app.advance();
    assert.equal(app.joins.length, 0); assert.equal(app.searches[1].args[0].id, spring.id);
    app.searches[1].resolve(page([course('spring-course', spring, { campusDisplayName: null, deliveryMode: 'online', units: 4 })]));
    await app.settle();
    assert.match(app.content(), /Spring 2027 undergraduate courses with 3\+ units/);
    assert.match(app.content(), /Online\n4 units/);
  });
  await test('load more serializes taps, appends once and retries the same cursor after a failure', async () => {
    const app = await ready(); const cursor = { code: 'CMPT 120', id: 'course-1' };
    app.searches[0].resolve(page([course()], cursor)); await app.settle();
    const loadMore = app.button('Load more courses').props.onPress; loadMore(); loadMore(); app.render();
    assert.equal(app.searches.length, 2); assert.deepEqual(app.searches[1].args[2], cursor);
    assert.equal(app.allNodes().filter(node => node.type === 'LoadingSkeleton').length, 0);
    assert.equal(app.allNodes().find(node => node.type === 'LoadingNotice')?.props.label, 'Loading more courses…');
    assert.match(app.content(), /Introduction to Computing/);
    app.searches[1].reject(Error('offline')); await app.settle();
    assert.match(app.content(), /Introduction to Computing/);
    app.press('Retry course search'); assert.deepEqual(app.searches[2].args[2], cursor);
    app.searches[2].resolve(page([
      course('course-1', fall, { title: 'Repeated page boundary' }),
      course('course-2', fall, { code: 'MATH 150', title: 'Calculus' }),
      course('course-2', fall, { title: 'Repeated on same page' }),
    ])); await app.settle();
    assert.equal(app.allNodes().filter(node => node.props.accessibilityLabel?.startsWith('Read reviews for ')).length, 2);
    assert.match(app.content(), /Introduction to Computing.*Calculus/s);
    assert.doesNotMatch(app.content(), /Repeated|Load more courses/);
  });
  await test('an unfinished previous-term search cannot overwrite Spring results or cursor', async () => {
    const app = await ready(); app.press('Spring 2027'); app.advance();
    app.searches[1].resolve(page([course('spring-new', spring, { title: 'Spring result' })])); await app.settle();
    app.searches[0].resolve(page([course('fall-old', fall, { title: 'Late fall result' })], { code: 'CMPT 120', id: 'fall-old' }));
    await app.settle();
    assert.match(app.content(), /Spring result/); assert.doesNotMatch(app.content(), /Late fall result|Load more courses/);
  });
  await test('initial search failure is retryable, does not pretend the catalog is empty', async () => {
    const app = await ready(); app.searches[0].reject(Error('private server detail')); await app.settle();
    assert.doesNotMatch(app.content(), /No active courses|private server detail/);
    app.press('Retry course search'); assert.equal(app.searches[1].args[2], null);
    app.searches[1].resolve(page([])); await app.settle();
    assert.match(app.content(), /No active courses are available for Fall 2026/);
  });
  await test('join is serialized, account-pinned and duplicate success disables another addition', async () => {
    const app = await ready(); app.searches[0].resolve(page([course()])); await app.settle();
    const join = app.button('Add CMPT 120').props.onPress; join(); join(); app.render();
    assert.deepEqual(app.joins[0].args, ['course-1', A]); assert.equal(app.joins.length, 1);
    app.query('blocked'); assert.equal(app.searches.length, 1);
    app.joins[0].resolve('already_enrolled'); await app.settle();
    assert.equal(app.button('Already added').props.disabled, true);
    join(); await app.settle(); assert.equal(app.joins.length, 1, 'Captured handler cannot add again after confirmation');
    assert.match(app.content(), /Classmates/);
  });
  await test('failed join keeps the card and query and retries that course', async () => {
    const app = await ready(); app.searches[0].resolve(page([course()])); await app.settle(); app.press('Add CMPT 120');
    app.joins[0].reject(Error('offline')); await app.settle();
    assert.match(app.content(), /Try Add course again/); app.press('Add CMPT 120');
    assert.deepEqual(app.joins[1].args, ['course-1', A]);
    app.joins[1].resolve('joined'); await app.settle(); assert.match(app.content(), /Course added to My Courses/);
  });
  await test('upcoming join points to Upcoming and does not offer classmates before the term starts', async () => {
    const app = await ready(); app.press('Spring 2027'); app.advance();
    app.searches[1].resolve(page([course('spring-course', spring)])); await app.settle(); app.press('Add CMPT 120');
    app.joins[0].resolve('joined'); await app.settle();
    assert.match(app.content(), /under Upcoming/); assert.equal(app.allNodes().filter(node => node.props.accessibilityLabel?.startsWith('Classmates for ')).length, 0);
  });
  for (const transition of ['blur', 'account']) {
    await test(`late catalog and join responses cannot update the screen after ${transition}`, async () => {
      const app = await ready(); app.searches[0].resolve(page([course()])); await app.settle(); app.press('Add CMPT 120');
      if (transition === 'blur') app.blur(); else app.switchAccount(B);
      app.joins[0].resolve('joined'); await app.settle();
      assert.doesNotMatch(app.content(), /Course added to My Courses/);
      if (transition === 'blur') app.focus(); await app.settle(); app.advance();
      assert.equal(app.allNodes().filter(node => node.props.accessibilityLabel?.startsWith('Add CMPT')).length, 0);
      assert.equal(app.calls.filter(call => call[0] === 'memberships').at(-1)[1], transition === 'account' ? B : A);
    });
  }
  await test('a late first-page response is ignored after account switch', async () => {
    const app = await ready(); app.switchAccount(B); await app.settle(); app.advance();
    app.searches[1].resolve(page([course('b', fall, { title: 'Account B result' })])); await app.settle();
    app.searches[0].resolve(page([course('a', fall, { title: 'Old account result' })])); await app.settle();
    assert.match(app.content(), /Account B result/); assert.doesNotMatch(app.content(), /Old account result/);
  });
  await test('My Courses searches code, title and term within the selected list', async () => {
    const app = harness('mine', { memberships: [course(), course('future', spring, { code: 'MATH 150' })] });
    await app.settle();
    for (const query of [' cmpt ', 'COMPUTING', 'Fall 2026']) {
      app.query(query);
      assert.match(app.content(), /CMPT 120/);
      assert.doesNotMatch(app.content(), /MATH 150/);
    }
    app.query('math'); assert.match(app.content(), /Course not found/);
    app.press('Upcoming'); assert.match(app.content(), /MATH 150/);
  });
  await test('My Courses shows persisted Upcoming memberships with metadata and no classmates action', async () => {
    const app = harness('mine', { memberships: [course('future', spring)] }); await app.settle(); app.press('Upcoming');
    assert.match(app.content(), /CMPT 120/); assert.match(app.content(), /Spring 2027/); assert.match(app.content(), /Burnaby\n3 units/);
    assert.equal(app.allNodes().filter(node => node.type === 'Pressable' && textOf(node) === 'Classmates').length, 0);
    app.blur(); app.focus(); await app.settle(); assert.match(app.content(), /CMPT 120/);
    app.switchAccount(B); await app.settle(); assert.doesNotMatch(app.content(), /CMPT 120/);
  });
  await test('upcoming membership removal has explicit confirmation and account-pinned serialized retry', async () => {
    const app = harness('mine', { memberships: [course('future', spring)] }); await app.settle(); app.press('Upcoming');
    const scrolls = [];
    app.allNodes().find(node => node.type === 'ScrollView' && node.props.ref).props.ref.current = { scrollTo: value => scrolls.push(value) };
    app.press('Remove CMPT 120');
    assert.equal(scrolls[0].y, 0); assert.equal(scrolls[0].animated, true);
    assert.equal(app.leaves.length, 0); app.press('Keep course'); assert.equal(app.leaves.length, 0);
    app.press('Remove CMPT 120'); const remove = app.button('Remove course').props.onPress; remove(); remove(); app.render();
    assert.equal(app.leaves.length, 1); assert.deepEqual(app.leaves[0].args, ['future', A]);
    app.leaves[0].reject(Error('offline')); await app.settle(); assert.match(app.content(), /Please try again/);
    app.press('Remove course'); app.memberships.set(A, []); app.leaves[1].resolve('left'); await app.settle();
    assert.match(app.content(), /haven't added any upcoming courses/); assert.doesNotMatch(app.content(), /CMPT 120/);
  });
  await test('My Courses late old-account loads cannot expose previous memberships', async () => {
    const app = harness('mine'); const old = deferred(); app.membershipQueue.push(old); app.render();
    app.switchAccount(B); await app.settle(); old.resolve([course('secret')]); await app.settle();
    assert.doesNotMatch(app.content(), /CMPT 120/);
  });
  await test('My Courses keeps saved cards through pending and failed refresh, then retry replaces them', async () => {
    const app = harness('mine', { memberships: [course()] }); await app.settle();
    const refresh = deferred(); app.membershipQueue.push(refresh);
    app.blur(); app.focus(); await app.settle();
    assert.equal(app.allNodes().filter(node => node.type === 'LoadingSkeleton').length, 0);
    assert.equal(app.allNodes().find(node => node.type === 'LoadingNotice')?.props.label, 'Refreshing your courses…');
    assert.match(app.content(), /CMPT 120/);
    refresh.reject(Error('offline')); await app.settle();
    assert.match(app.content(), /couldn't load your courses/);
    assert.match(app.content(), /CMPT 120/);
    assert.doesNotMatch(app.content(), /haven't added any current courses/);
    const retry = deferred(); app.membershipQueue.push(retry);
    const handler = app.button('Retry loading your courses').props.onPress;
    const before = app.calls.length; handler(); handler(); app.render();
    assert.deepEqual(app.calls.slice(before), [['terms'], ['memberships', A]], 'retry cannot overlap a calendar or membership read');
    assert.match(app.content(), /CMPT 120/);
    retry.resolve([course('replacement', fall, { code: 'MATH 151' })]); await app.settle();
    assert.match(app.content(), /MATH 151/); assert.doesNotMatch(app.content(), /CMPT 120|couldn't load/);
  });
  await test('failed first My Courses load offers retry without claiming there are no courses', async () => {
    const app = harness('mine'); const initial = deferred(); app.membershipQueue.push(initial);
    app.render(); initial.reject(Error('offline')); await app.settle();
    assert.doesNotMatch(app.content(), /haven't added any current courses/);
    app.press('Retry loading your courses'); await app.settle();
    assert.match(app.content(), /haven't added any current courses/);
  });
  await test('course removal supersedes an older refresh so a removed card cannot return', async () => {
    const app = harness('mine', { memberships: [course()] }); await app.settle();
    const oldRefresh = deferred(); app.membershipQueue.push(oldRefresh);
    app.blur(); app.focus(); await app.settle();
    app.press('Remove CMPT 120'); app.press('Remove course');
    app.memberships.set(A, []); app.leaves[0].resolve('left'); await app.settle();
    assert.doesNotMatch(app.content(), /CMPT 120/);
    oldRefresh.resolve([course()]); await app.settle();
    assert.doesNotMatch(app.content(), /CMPT 120/);
    assert.match(app.content(), /haven't added any current courses/);
  });
  await test('confirmed removal stays removed when its follow-up refresh fails', async () => {
    const app = harness('mine', { memberships: [course(), course('remaining', fall, { code: 'MATH 151' })] });
    await app.settle(); app.press('Remove CMPT 120'); app.press('Remove course');
    const refresh = deferred(); app.membershipQueue.push(refresh);
    app.leaves[0].resolve('left'); await app.settle();
    assert.doesNotMatch(app.content(), /CMPT 120/);
    assert.match(app.content(), /MATH 151/);
    refresh.reject(Error('offline')); await app.settle();
    assert.doesNotMatch(app.content(), /CMPT 120|Remove course/);
    assert.match(app.content(), /MATH 151/);
    assert.match(app.content(), /couldn't load your courses/);
  });
  await test('the break shows only the last started semester and rolls saved courses forward on the first day', async () => {
    const summer = { id: 'summer', displayName: 'Summer 2026', startsOn: '2026-05-11', status: 'past' };
    const midnight = courseListFixture.vancouverMidnight(fall.startsOn);
    const app = harness('mine', { now: midnight - 1_000, terms: [fall, summer], memberships: [
      course('end', summer), course('new', fall, { code: 'MATH 151' }),
      course('left', summer, { code: 'LEFT', membershipStatus: 'left' }),
      course('archive', summer, { code: 'ARCHIVED', status: 'archived' }),
      course('done', summer, { code: 'DONE', membershipStatus: 'completed' }),
    ] });
    await app.settle();
    assert.match(app.content(), /CMPT 120/); assert.doesNotMatch(app.content(), /MATH 151|LEFT|ARCHIVED|DONE/);
    app.press('Read reviews for CMPT 120, Summer 2026');
    assert.equal(app.navigation[0].pathname, '/courses/reviews');
    app.press('Find classmates in CMPT 120');
    assert.equal(app.navigation[1].pathname, '/courses/classmates');
    assert.equal(app.navigation[1].params.courseId, 'end');
    app.press('Previous Terms'); assert.doesNotMatch(app.content(), /CMPT 120|LEFT|Classmates/);
    assert.match(app.content(), /ARCHIVED/); assert.match(app.content(), /DONE/);
    app.press('Upcoming'); assert.match(app.content(), /MATH 151/);
    assert.equal(app.allNodes().some(node => node.props.accessibilityLabel?.startsWith('Find classmates in ')), false);
    app.clock.tick(midnight); await app.settle();
    assert.doesNotMatch(app.content(), /MATH 151/);
    app.press('Current Term'); assert.match(app.content(), /MATH 151/); assert.doesNotMatch(app.content(), /CMPT 120/);
    app.press('Previous Terms'); assert.match(app.content(), /CMPT 120/); assert.doesNotMatch(app.content(), /Classmates/);
    app.blur(); assert.equal(app.clock.subscriptions(), 0);
  });
  await test('My Courses refreshes once when clock calibration catches up after sleeping through Vancouver midnight', async () => {
    const midnight = courseListFixture.vancouverMidnight(spring.startsOn);
    const app = harness('mine', { now: midnight - 1_000, memberships: [
      course('old'), course('new', spring, { code: 'MATH 151' }),
    ] });
    await app.settle();
    const reads = () => app.calls.filter(call => call[0] === 'memberships').length;
    app.clock.resume(midnight - 1_000); // The suspended timer has not caught up yet.
    assert.equal(reads(), 1);
    assert.match(app.content(), /CMPT 120/);
    app.clock.calibrate(midnight); await app.settle();
    assert.equal(reads(), 2, 'the new term should load without waiting for the interval');
    assert.match(app.content(), /MATH 151/);
    assert.doesNotMatch(app.content(), /CMPT 120/);
    app.clock.calibrate(midnight + 1_000);
    app.clock.tick(midnight + 60_000);
    assert.equal(reads(), 2);
    app.blur(); assert.equal(app.clock.subscriptions(), 0);
  });
  await test('a skipped term prevents old personal enrollments from reappearing during the next break', async () => {
    const ended = { ...fall, status: 'past' };
    const summer = { id: 'summer', displayName: 'Summer 2026', startsOn: '2026-05-11', status: 'past' };
    const app = harness('mine', { now: '2026-12-24T12:00:00Z', terms: [ended, summer], memberships: [course('old', summer)] });
    await app.settle(); assert.doesNotMatch(app.content(), /CMPT 120/);
    app.press('Previous Terms'); assert.match(app.content(), /CMPT 120/);
  });
  await test('current, upcoming and past cards share one course review route while classmates stays separate', async () => {
    const past = { ...fall, id: 'past', displayName: 'Summer 2026', status: 'past' };
    const app = harness('mine', { memberships: [course(), course('future', spring), course('past', past)] });
    await app.settle(); app.press('Read reviews for CMPT 120, Fall 2026');
    app.press('Upcoming'); app.press('Read reviews for CMPT 120, Spring 2027');
    app.press('Previous Terms'); app.press('Read reviews for CMPT 120, Summer 2026');
    for (const route of app.navigation) assert.deepEqual(JSON.parse(JSON.stringify(route)), { pathname: '/courses/reviews', params: { code: 'CMPT 120' } });
    app.press('Current Term'); let stopped = false;
    app.button('Classmates').props.onPress({ stopPropagation: () => { stopped = true; } });
    assert.equal(stopped, true);
    assert.deepEqual(JSON.parse(JSON.stringify(app.navigation.at(-1))), { pathname: '/courses/classmates', params: { courseId: 'course-1' } });
    app.button('Remove CMPT 120').props.onPress({ stopPropagation() {} }); app.render();
    assert.equal(app.navigation.length, 4); assert.match(app.content(), /Keep course/);
  });
  await test('every catalog card opens reviews without selection or membership, then allows direct addition after returning', async () => {
    const app = await ready(); app.query('CMPT 120'); app.advance();
    app.searches[1].resolve(page([course(), course('surrey', fall, { campusDisplayName: 'Surrey' })])); await app.settle();
    assert.equal(app.allNodes().filter(node => node.props.accessibilityLabel?.startsWith('Read reviews for ')).length, 2);
    app.press('Read reviews for CMPT 120, Fall 2026, Surrey, 3 units');
    assert.deepEqual(JSON.parse(JSON.stringify(app.navigation[0])), { pathname: '/courses/reviews', params: { code: 'CMPT 120' } });
    assert.equal(app.joins.length, 0); assert.doesNotMatch(app.content(), /Already added/);
    app.blur(); app.focus(); await app.settle(); app.advance();
    assert.equal(app.searches.at(-1).args[1], 'CMPT 120', 'Returning keeps the search');
    app.searches.at(-1).resolve(page([course(), course('surrey', fall, { campusDisplayName: 'Surrey' })])); await app.settle();
    app.press('Add CMPT 120, Fall 2026, Surrey, 3 units');
    assert.deepEqual(app.joins[0].args, ['surrey', A], 'Direct Add uses the displayed campus offering');
    assert.equal(app.navigation.length, 1, 'Add does not navigate to reviews');
    app.joins[0].resolve('joined'); await app.settle();
    assert.equal(app.button('Already added: CMPT 120, Fall 2026, Surrey, 3 units').props.disabled, true);
    assert.equal(app.button('Add CMPT 120, Fall 2026, Burnaby, 3 units').props.disabled, false);
    app.press('Classmates for CMPT 120, Fall 2026, Surrey, 3 units');
    assert.deepEqual(JSON.parse(JSON.stringify(app.navigation.at(-1))), { pathname: '/courses/classmates', params: { courseId: 'surrey' } });
  });
  await test('future and already-added catalog cards retain readable all-term reviews without another join', async () => {
    const app = await ready({ memberships: [course()] });
    app.searches[0].resolve(page([course()])); await app.settle();
    assert.equal(app.button('Already added').props.disabled, true);
    app.reviewCard().props.onPress();
    app.press('Spring 2027'); app.advance();
    app.searches[1].resolve(page([course('future', spring)])); await app.settle();
    app.reviewCard().props.onPress();
    assert.equal(app.joins.length, 0);
    for (const route of app.navigation) assert.deepEqual(JSON.parse(JSON.stringify(route)), { pathname: '/courses/reviews', params: { code: 'CMPT 120' } });
    assert.equal(app.button('Add CMPT 120').props.disabled, false);
  });
  await test('adding one card locks other adds and review navigation until it settles', async () => {
    const app = await ready(); app.searches[0].resolve(page([course(), course('math', fall, { code: 'MATH 150' })])); await app.settle();
    const otherReview = app.reviewCard('MATH 150').props.onPress;
    const otherAdd = app.button('Add MATH 150').props.onPress;
    app.press('Add CMPT 120'); otherReview(); otherAdd(); await app.settle();
    assert.equal(app.joins.length, 1); assert.equal(app.navigation.length, 0);
    assert.equal(app.button('Add MATH 150').props.disabled, true);
    app.joins[0].resolve('joined'); await app.settle();
    assert.equal(app.button('Add MATH 150').props.disabled, false);
  });
  for (const transition of ['blur', 'account']) {
    await test(`captured catalog review and add actions are ignored after ${transition}`, async () => {
      const app = await ready(); app.searches[0].resolve(page([course()])); await app.settle();
      const read = app.reviewCard().props.onPress, add = app.button('Add CMPT 120').props.onPress;
      if (transition === 'blur') app.blur(); else app.switchAccount(B);
      read(); add(); await app.settle();
      assert.equal(app.navigation.length, 0); assert.equal(app.joins.length, 0);
    });
  }
  console.log(`Course catalog UI: ${checks} checks passed.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
