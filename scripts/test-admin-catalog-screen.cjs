const assert = require('node:assert/strict');
const { load, client, actor, preview, job, term, dashboard } = require('./test-admin-catalog.cjs');
const text = n => n == null || typeof n === 'boolean' ? '' : typeof n !== 'object' ? String(n)
  : Array.isArray(n) ? n.map(text).join('') : text(n.props?.children);
const nodes = n => !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)];
const failed = code => Object.assign(Error('Private response details'), { code });
const page = patch => ({ ...dashboard, terms: [{ ...term, ...patch }] });
const withJob = patch => page({ job: { ...job, ...patch } });
const pending = status => withJob({ status, finished_at: null });

// Use the real route, admin gate, menu, catalog client and components. Only host elements,
// access checks, timers, and the server response are controlled by the harness.
function harness(role = 'admin', os = 'android') {
  const state = { role, user: { id: actor }, invalidations: 0, paths: [], reply: dashboard,
    elapsed: 0,
    preview: params => preview(params) };
  const { calls, api, moderation } = client((action, params) => {
    const response = action === 'preview' ? state.preview(params) : state.reply;
    if (response instanceof Error) throw response;
    return response;
  });
  const instances = new Map(), effects = [], timers = new Map();
  let current, dirty = true, tree;
  const slot = () => current.slots[current.index++] ??= {};
  const same = (a, b) => a?.length === b.length && b.every((v, i) => Object.is(v, a[i]));
  const react = {
    Fragment: 'Fragment',
    createElement: (type, props, ...args) => ({ type, props: { ...props, children: args.length === 1 ? args[0] : args } }),
    useState(initial) {
      const s = slot();
      if (!('value' in s)) s.value = typeof initial === 'function' ? initial() : initial;
      return [s.value, next => {
        const value = typeof next === 'function' ? next(s.value) : next;
        if (!Object.is(value, s.value)) { s.value = value; dirty = true; }
      }];
    },
    useRef(initial) { const s = slot(); return s.ref ??= { current: initial }; },
    useCallback(fn, deps) {
      const s = slot();
      if (!same(s.deps, deps)) { s.fn = fn; s.deps = deps; }
      return s.fn;
    },
    useEffect(fn, deps) {
      const s = slot();
      if (!same(s.deps, deps)) {
        s.deps = deps;
        effects.push(() => { s.cleanup?.(); s.cleanup = fn(); });
      }
    },
  };
  const invalidate = () => { state.invalidations++; state.role = null; dirty = true; };
  const ui = {
    react, 'react-native': { Platform: { OS: os }, StyleSheet: { create: value => value },
      ...Object.fromEntries(['ActivityIndicator','KeyboardAvoidingView','Pressable','ScrollView','Switch','Text','TextInput','View'].map(k => [k, k])) },
    'expo-router': { useRouter: () => ({ push: path => state.paths.push(path) }) },
    '../lib/useModerationAccess': { useModerationAccess: () => ({ status: state.role ? 'allowed' : 'denied', role: state.role, invalidate }) },
  };
  const shell = load('components/ModerationShell.tsx', { ...ui,
    '@/components/LoadingState': require('./loading-test-mock.cjs'), '@/components/motion': require('./motion-test-mock.cjs'),
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 0 }) },
    './ScreenHeader': 'Header', '../constants/actionStyles': {},
  });
  const menu = load('components/ModerationEntry.tsx', {
    ...ui, '@expo/vector-icons': { Ionicons: 'Icon' }, './ProfileActionRow': 'Row',
  }).default;
  const route = load('app/moderation/catalog.tsx', {
    ...ui, '../../lib/adminCatalog': api, '../../lib/moderation': moderation,
    '../../context/AuthContext': { useAuth: () => ({ user: state.user }) },
    '../../components/ModerationRegion': 'Region', '../../components/ModerationShell': shell,
  }, {
    performance: { now: () => state.elapsed },
    setTimeout: (fn, ms) => { timers.set(fn, ms); return fn; }, clearTimeout: fn => timers.delete(fn),
  }).default;
  function expand(n, key, seen) {
    if (!n || typeof n !== 'object') return n;
    if (Array.isArray(n)) return n.map((child, i) => expand(child, key + '/' + i, seen));
    if (typeof n.type !== 'function') return { ...n, props: { ...n.props, children: expand(n.props.children, key + '/c', seen) } };
    const id = key + '/' + n.type.name + '#' + (n.props.key ?? '');
    seen.add(id);
    if (!instances.has(id)) instances.set(id, { slots: [] });
    current = instances.get(id); current.index = 0;
    return expand(n.type(n.props), id, seen);
  }
  function render() {
    for (let count = 0; dirty; count++) {
      assert.ok(count < 40, 'Render should settle');
      dirty = false;
      const seen = new Set();
      tree = expand(react.createElement(route, {}), 'root', seen);
      for (const [key, instance] of instances) {
        if (seen.has(key)) continue;
        instance.slots.forEach(s => s.cleanup?.());
        instances.delete(key);
      }
      while (effects.length) effects.shift()();
    }
    return tree;
  }
  async function settle() { render(); await new Promise(setImmediate); render(); }
  const find = (kind, label) => nodes(render()).find(n => n.type === kind &&
    (!label || (n.props.accessibilityLabel ?? text(n)) === label))?.props;
  const button = label => find('Pressable', label);
  function press(label) {
    const b = button(label);
    assert.ok(b, 'Missing control ' + label);
    assert.ok(!b.disabled, 'Disabled control ' + label);
    b.onPress(); render();
  }
  render();
  return { state, timers, calls, settle, press, button, find,
    content: () => text(render()),
    menu: () => nodes(menu({ userId: actor })).find(n => n.props.label === 'Course catalog'),
    fill(label, value) { find('TextInput', label).onChangeText(value); render(); },
    toggle(label, value) { find('Switch', label).onValueChange(value); render(); },
    poll() {
      const fn = [...timers].find(([, ms]) => ms === 10000)?.[0];
      assert.ok(fn, 'Worker poll scheduled');
      timers.delete(fn); fn(); render();
    },
    close() { state.user = null; dirty = true; render(); assert.equal(timers.size, 0); },
  };
}

async function main() {
  for (const role of [null, 'moderator']) {
    const h = harness(role);
    assert.equal(h.menu(), undefined);
    assert.equal(h.calls.length, 0);
    assert.match(h.content(), /Only assigned admins/);
    h.close();
  }
  const web = harness('admin', 'web'); await web.settle();
  web.menu().props.onPress();
  assert.deepEqual(web.state.paths, ['/moderation/catalog']);
  assert.equal(web.find('ScrollView').nativeID, 'clu-mod-scroll-catalog');
  assert.match(web.content(), /Simon Fraser University/);
  assert.match(web.content(), /Upcoming/);
  web.close();
  console.log('PASS admin-only navigation and direct route gating on the actual moderation shell');

  let h = harness(); await h.settle();
  h.state.reply = { ...dashboard, server_now: '2098-11-10T18:00:00Z',
    universities: [...dashboard.universities, { code: 'test', name: 'Test University', timezone: 'UTC' }] };
  h.press('Refresh status'); await h.settle();
  h.press('Add semester'); h.press('Test University');
  assert.equal(h.find('TextInput'), undefined);
  h.press('Later year'); h.press('Summer   May – August');
  h.toggle('Weekly refresh for new semester', true);
  const schools = h.state.reply;
  h.state.reply = failed('22023');
  h.press('Save semester'); await h.settle();
  assert.match(h.content(), /overlapping months/);
  h.state.reply = schools;
  h.press('Save semester'); await h.settle();
  assert.deepEqual(h.calls.at(-1), { p_action: 'add_term', p_payload: { university: 'test', year: 2099, season: 'summer',
    starts_on: '2099-05-01', ends_on: '2099-08-31', refresh_enabled: true } });
  h.press('Simon Fraser University');
  assert.equal(h.button('Edit semester'), undefined);
  h.state.reply = { ...page({ year: 2027, season: 'fall', code: '2027-fall', display_name: 'Fall 2027', editable_id: actor,
    job: null, offering_count: 0, starts_on: '2027-05-07', ends_on: '2027-08-31' }), server_now: '2026-12-29T10:00:00Z' };
  h.press('Refresh status'); await h.settle(); h.press('Edit semester');
  h.press('Summer   May – August');
  h.press('Save semester'); await h.settle();
  assert.deepEqual(h.calls.at(-1), { p_action: 'edit_term', p_payload: { university: 'sfu', id: actor, term_code: '2027-fall',
    expected_start: '2027-05-07', expected_end: '2027-08-31', expected_refresh: false,
    year: 2027, season: 'summer', starts_on: '2027-05-10', ends_on: '2027-08-22', refresh_enabled: false } });
  h.state.reply = page({ status: 'past', job: null });
  h.press('Refresh status'); await h.settle(); h.press('Show past semesters (1)');
  assert.match(h.content(), /Past/);
  assert.equal(h.find('Switch'), undefined);
  assert.equal(h.button('Fetch from SFU'), undefined);
  h.close();
  console.log('PASS university selection, month selection and editing, schedule preference and read-only history');

  for (const firstAction of ['toggle', 'save']) {
    h = harness(); await h.settle();
    h.state.reply = { ...dashboard, terms: [], server_now: '2027-04-27T06:59:00Z' }; // 23:59 in Vancouver.
    h.state.elapsed = 5000;
    h.press('Refresh status'); h.state.elapsed = 7000; await h.settle();
    h.press('Add semester');
    h.state.elapsed = 66999; // Just under a minute since the response arrived.
    h.toggle('Weekly refresh for new semester', true);
    assert.match(h.content(), /Spring 2027/);
    assert.ok(!h.button('Save semester').disabled);
    h.state.elapsed = 67000;
    if (firstAction === 'toggle') h.toggle('Weekly refresh for new semester', false);
    else h.press('Save semester');
    assert.match(h.content(), /Choose a semester that has not ended/);
    assert.equal(h.button('Save semester').disabled, true);
    assert.ok(!h.calls.some(c => c.p_action === 'add_term'));
    h.press('Summer   May – August');
    assert.ok(!h.button('Save semester').disabled);
    h.close();
  }
  console.log('PASS the open semester form rechecks Vancouver midnight on render and on Save');

  h = harness(); await h.settle();
  h.state.reply = page({ job: null, refresh_enabled: true, next_refresh_at: job.finished_at });
  h.toggle('Weekly refresh for Spring 2027', true); await h.settle();
  assert.deepEqual(h.calls.at(-1), { p_action: 'set_refresh', p_payload: { university: 'sfu', term_code: term.code, enabled: true } });
  assert.match(h.content(), /Next fetch/);
  h.state.reply = pending('queued');
  const fetch = h.button('Fetch from SFU').onPress;
  fetch(); fetch(); await h.settle();
  assert.equal(h.calls.filter(c => c.p_action === 'fetch').length, 1);
  assert.match(h.content(), /Queued/); assert.equal(h.button('Fetch from SFU'), undefined);
  assert.match(h.content(), /Waiting for the next worker run/);
  assert.match(h.content(), /Refresh status only checks progress/);
  assert.equal(h.find('ActivityIndicator'), undefined);
  h.state.reply = failed('CC_MOD_NETWORK');
  for (let i = 0; i < 2; i++) {
    h.poll(); await h.settle();
    assert.match(h.content(), /Queued/);
    assert.match(h.content(), /retrying automatically/);
    assert.equal(h.button('Reload catalog'), undefined);
    assert.equal(h.timers.size, 1);
  }
  h.state.reply = { ...pending('running'), last_worker_at: job.created_at };
  h.poll(); await h.settle();
  assert.doesNotMatch(h.content(), /retrying automatically/);
  assert.match(h.content(), /Fetching courses/); assert.match(h.content(), /Last worker check/);
  assert.doesNotMatch(h.content(), /Waiting for the next worker run/);
  assert.match(h.content(), /Reading course details from SFU/);
  h.state.reply = withJob({ status: 'failed' });
  h.poll(); await h.settle(); assert.equal(h.timers.size, 0);
  h.state.reply = pending('queued');
  h.press('Retry fetch'); await h.settle();
  assert.equal(h.calls.at(-1).p_action, 'fetch');
  h.press('Discard'); h.press('Cancel'); assert.equal(h.calls.at(-1).p_action, 'fetch');
  let resolvePoll;
  h.state.reply = new Promise(resolve => { resolvePoll = resolve; });
  h.poll();
  h.state.reply = withJob({ status: 'discarded' });
  h.press('Discard'); h.press('Confirm discard'); await h.settle();
  assert.equal(h.calls.at(-1).p_action, 'discard');
  resolvePoll(pending('running')); await h.settle();
  assert.match(h.content(), /Discarded/); assert.equal(h.timers.size, 0);
  h.close();
  console.log('PASS weekly and manual fetches, worker polling, retry, discard and stale poll suppression');

  h = harness(); await h.settle();
  h.state.reply = page({ year: 2027, season: 'summer', display_name: 'Summer 2027', code: '2027-summer',
    starts_on: '2027-05-10', ends_on: '2027-08-22', offering_count: 0, job: { ...job, status: 'failed' } });
  h.press('Refresh status'); await h.settle();
  assert.match(h.content(), /No courses were added\. SFU may list courses before/);
  assert.ok(h.button('Retry fetch'));
  assert.equal(h.button('Review changes'), undefined);
  assert.equal(h.timers.size, 0);
  h.close();
  console.log('PASS empty Summer catalog has retry guidance and no publish action');

  for (const closeGate of [false, true]) {
    h = harness(); await h.settle();
    h.state.reply = pending('running');
    h.press('Refresh status'); await h.settle();
    let deny;
    h.state.reply = new Promise((_, reject) => { deny = reject; });
    h.poll();
    h.press('Add semester');
    assert.ok(h.button('Save semester'));
    if (closeGate) h.close();
    deny(failed('42501')); await h.settle();
    assert.equal(h.state.invalidations, closeGate ? 0 : 1);
    assert.equal(h.button('Save semester'), undefined);
    assert.equal(h.timers.size, 0);
    h.close();
  }
  console.log('PASS delayed poll denials invalidate Add semester only while the originating gate remains mounted');

  h = harness(); await h.settle();
  h.state.reply = withJob({ source_errors: 2, quarantined: 1 });
  h.press('Refresh status'); await h.settle();
  h.press('Review changes');
  assert.equal(h.button('Approve changes').disabled, true);
  await h.settle();
  assert.match(h.content(), /1–30 of 31/); assert.match(h.content(), /Missing offerings stay/);
  h.press('Next'); await h.settle();
  assert.equal(h.calls.at(-1).p_payload.offset, 30);
  assert.match(h.content(), /CMPT 131/); assert.doesNotMatch(h.content(), /CMPT 101/);
  h.press('Previous'); await h.settle();
  h.press('Changed offerings, 1'); await h.settle();
  assert.match(h.content(), /Previous title.*D100.*New title.*D200/);
  h.press('Missing offerings, 1'); await h.settle();
  assert.match(h.content(), /RETAINED.*Previous title/); assert.doesNotMatch(h.content(), /New title/);
  h.press('Approve changes');
  assert.equal(h.button('Confirm approval').disabled, true);
  h.press('I accept the gaps in this fetch'); h.press('Keep reviewing');
  assert.equal(h.calls.filter(c => c.p_action === 'approve').length, 0);
  h.press('Approve changes');
  assert.equal(h.button('Confirm approval').disabled, true);
  h.press('I accept the gaps in this fetch');
  h.state.reply = withJob({ status: 'approved' });
  h.press('Confirm approval'); await h.settle();
  assert.deepEqual(h.calls.at(-1), { p_action: 'approve', p_payload: { job_id: job.id, allow_gaps: true } });
  assert.match(h.content(), /Approved/); h.close();
  console.log('PASS paged preview, before and after sections, retained missing offerings and explicit gap confirmation');

  h = harness(); await h.settle();
  h.state.reply = withJob({ counts: { added: 0, changed: 0, missing: 0, unchanged: 0 } });
  h.press('Refresh status'); await h.settle();
  h.press('Review changes'); await h.settle();
  assert.match(h.content(), /No additions/); assert.equal(h.calls.at(-1).p_action, 'dashboard');
  h.state.reply = failed('40001');
  h.press('Approve changes'); h.press('Confirm approval'); await h.settle();
  assert.equal(h.calls.at(-1).p_payload.allow_gaps, false);
  assert.match(h.content(), /changed.*Reload/); assert.doesNotMatch(h.content(), /Private response/);
  h.state.reply = { ...page({ term_ends_at: '2027-05-01T07:00:00Z',
    job: { ...job, review_expires_at: '2027-04-15T07:00:00Z' } }), server_now: '2027-04-16T07:00:00Z' };
  h.press('Reload catalog'); await h.settle(); h.press('Review changes'); await h.settle();
  assert.match(h.content(), /expired/); assert.equal(h.button('Approve changes'), undefined); h.close();
  console.log('PASS empty previews, conflicts, safe error handling and expiration');

  h = harness(); await h.settle();
  h.state.reply = { ...page({ term_ends_at: '2019-05-01T07:00:00Z',
    job: { ...job, finished_at: '2019-04-30T07:00:00Z', review_expires_at: '2019-05-07T07:00:00Z' } }),
    server_now: '2019-05-01T06:59:55Z' };
  h.press('Refresh status'); await h.settle();
  h.state.elapsed = 2000;
  h.press('Review changes'); await h.settle();
  assert.match(h.content(), /Approve by/);
  h.press('Approve changes');
  assert.ok(h.button('Confirm approval'));
  const [[expire, ms]] = h.timers;
  assert.equal(ms, 3000, 'Remaining eligibility uses server time less elapsed time on the list');
  h.state.elapsed = 5000;
  expire(); await h.settle();
  assert.equal(h.button('Confirm approval'), undefined);
  assert.match(h.content(), /semester has ended.*All semesters/);
  assert.doesNotMatch(h.content(), /fetch again/);
  h.close();
  console.log('PASS approval follows server time and closes at local semester end even during confirmation');

  h = harness(); await h.settle();
  const nearCutoff = { ...page({ term_ends_at: '2027-05-01T07:00:00Z',
    job: { ...job, counts: { added: 0, changed: 0, missing: 0, unchanged: 4 },
      finished_at: '2027-04-30T07:00:00Z', review_expires_at: '2027-05-07T07:00:00Z' } }),
    server_now: '2027-05-01T06:59:58Z' };
  h.state.reply = nearCutoff;
  h.press('Refresh status');
  h.state.elapsed = 3000; // The response outlasted the two seconds remaining in the snapshot.
  await h.settle(); h.press('Review changes'); await h.settle();
  assert.match(h.content(), /deadline may have passed/);
  assert.equal(h.button('Approve changes'), undefined);
  assert.equal(h.button('Confirm approval'), undefined);
  assert.equal(h.calls.length, 2, 'No background reload loop, even with no diff to preview');
  h.state.reply = page({ status: 'past', job: null });
  h.press('Refresh catalog'); await h.settle();
  assert.equal(h.calls.at(-1).p_action, 'dashboard');
  assert.equal(h.button('Review changes'), undefined);
  h.close();

  h = harness(); await h.settle();
  h.state.reply = nearCutoff;
  h.press('Refresh status'); h.state.elapsed = 500; await h.settle();
  h.press('Review changes'); h.press('Approve changes');
  assert.equal([...h.timers.values()][0], 1500, 'Approval window discounts the full round trip');
  h.state.elapsed = 2000;
  h.press('Confirm approval'); // A delayed timer must not let the tap through.
  assert.equal(h.calls.filter(c => c.p_action === 'approve').length, 0);
  assert.match(h.content(), /deadline may have passed/);
  const [[end, wait]] = h.timers;
  assert.equal(wait, 500);
  h.state.elapsed = 2500; end(); await h.settle();
  assert.match(h.content(), /semester has ended/);
  assert.equal(h.button('Refresh catalog'), undefined);
  h.close();
  console.log('PASS delayed dashboards and taps require a fresh check during uncertain approval time');

  for (const transition of ['category', 'list', 'closed']) {
    h = harness(); await h.settle();
    let deny;
    h.state.preview = () => new Promise((_, reject) => { deny = reject; });
    h.press('Review changes');
    h.state.preview = preview;
    if (transition === 'category') h.press('Changed offerings, 1');
    else if (transition === 'list') h.press('All semesters');
    else h.close();
    await h.settle();
    deny(failed('42501')); await h.settle();
    assert.equal(h.state.invalidations, transition === 'closed' ? 0 : 1);
    assert.doesNotMatch(h.content(), /Previous title|Simon Fraser University/);
    h.close();
  }
  console.log('PASS superseded previews invalidate only their original, still-open access gate');

  h = harness(); await h.settle();
  h.state.preview = () => failed('offline');
  h.press('Review changes'); await h.settle();
  assert.equal(h.button('Approve changes').disabled, true);
  let resolvePage;
  h.state.preview = () => new Promise(resolve => { resolvePage = resolve; });
  h.press('Retry preview');
  h.state.preview = preview;
  h.press('Changed offerings, 1'); await h.settle();
  resolvePage(preview({ kind: 'added' })); await h.settle();
  assert.match(h.content(), /Previous title/); assert.doesNotMatch(h.content(), /CMPT 102/);
  h.state.preview = () => failed('42501');
  h.press('Missing offerings, 1'); await h.settle();
  assert.equal(h.state.invalidations, 1); assert.doesNotMatch(h.content(), /Previous title/); h.close();
  h = harness(); await h.settle(); h.state.reply = failed('CC_MOD_SESSION');
  h.press('Refresh status'); await h.settle(); assert.equal(h.state.invalidations, 1); h.close();
  console.log('PASS preview retry, out-of-order pages and lost access clear protected content');
  console.log('Catalog administration screen: 12 groups passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
