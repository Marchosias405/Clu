/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const { FunctionsHttpError } = require('@supabase/supabase-js');

function compile(file) {
  const filename = path.join(__dirname, '../src', file);
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  return new vm.Script(outputText, { filename });
}
const provider = compile('context/ProfileContext.tsx');
const tab = compile('app/(tabs)/profile.tsx');
const layout = compile('app/_layout.tsx');
const alice = { id: 'a', displayName: 'Alice Park', onboardingCompletedAt: '2026-11-01', isDiscoverable: false };
const bo = { id: 'b', displayName: 'Bo Hill', onboardingCompletedAt: '2026-11-01', isDiscoverable: true };
const tick = () => new Promise(setImmediate);
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { resolve, reject, promise };
}

// Render the real providers and screens with controllable storage and network timing.
function mount(script, mocks, draw, timers = {}) {
  const slots = [], effects = [];
  let cursor = 0;
  function memo(factory, deps) {
    const i = cursor++;
    if (!slots[i] || deps.some((dep, index) => !Object.is(dep, slots[i].deps[index]))) {
      slots[i] = { value: factory(), deps };
    }
    return slots[i].value;
  }
  const react = {
    createContext: () => ({ Provider: 'Provider' }),
    useCallback: (fn, deps) => memo(() => fn, deps),
    useMemo: memo,
    useRef: value => memo(() => ({ current: value }), []),
    useState(initial) {
      const box = memo(() => ({ value: typeof initial === 'function' ? initial() : initial }), []);
      return [box.value, next => { box.value = typeof next === 'function' ? next(box.value) : next; }];
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const previous = slots[i];
      if (previous && deps.every((dep, index) => Object.is(dep, previous.deps[index]))) return;
      slots[i] = { deps };
      effects.push(() => { previous?.cleanup?.(); slots[i].cleanup = fn(); });
    },
  };
  const renderedComponents = new Set();
  const element = (type, props) => renderedComponents.has(type) ? type(props) : ({ type, props });
  const modules = { '@/context/AccountDeletionProvider': { DeleteAccountButton: 'DeleteAccountButton', AccountDeletionProvider: 'AccountDeletionProvider' }, ...mocks, react, 'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: 'Fragment' } };
  function requireModule(name) {
    if (name === '@/hooks/useProfileAvatar' && !(name in modules)) {
      modules[name] = {};
      compile('hooks/useProfileAvatar.ts').runInNewContext({ exports: modules[name], require: requireModule });
    }
    if (name.endsWith('/ProfileActionRow') && !(name in modules)) {
      const row = {};
      compile('components/ProfileActionRow.tsx').runInNewContext({ exports: row, require: requireModule });
      modules[name] = row;
      renderedComponents.add(row.default);
    }
    assert.ok(name in modules, 'Unexpected dependency ' + name);
    return modules[name];
  }
  const exports = {};
  script.runInNewContext({ exports, require: requireModule, Error, ...timers });
  function render() {
    cursor = 0;
    const tree = draw(exports);
    while (effects.length) effects.shift()();
    return tree;
  }
  render.unmount = () => slots.forEach(slot => slot?.cleanup?.());
  return render;
}
async function visibilityTimer(remaining) {
  const deadline = Date.parse('2026-12-27T20:00:00Z');
  let now = deadline - remaining, focus;
  const listeners = new Set();
  const pending = new Map();
  const render = mount(compile('hooks/useProfileVisibility.ts'), {
    '../lib/serverClock': {
      serverNow: () => now,
      subscribeServerClock(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    },
    'expo-router': { useFocusEffect: fn => { focus = fn; } },
    'react-native': { AppState: { addEventListener: () => ({ remove() {} }) } },
    '@/lib/profiles': { getOwnProfileVisibility: async () => ({
      revision: 'saved', isDiscoverable: true, hideAvailableAt: new Date(deadline).toISOString(),
    }) },
  }, api => api.useProfileVisibility(bo), {
    setTimeout(fn, delay) { const handle = { fn }; pending.set(handle, delay); return handle; },
    clearTimeout(handle) { pending.delete(handle); },
  });
  function fire(delay, time) {
    assert.deepEqual([...pending.values()], [delay]);
    const [handle] = pending.keys();
    pending.delete(handle);
    now = time;
    handle.fn();
    return render();
  }
  function calibrate(time) {
    now = time;
    listeners.forEach(listener => listener());
    return render();
  }
  render();
  const blur = focus();
  await tick();
  assert.equal(render().disabled, true);
  function cleanup() {
    blur();
    render.unmount();
    assert.equal(listeners.size, 0);
    assert.equal(pending.size, 0);
  }
  return { fire, calibrate, deadline, pending, render, cleanup };
}

test('a server sample corrects a slow device and re-arms the profile deadline while focused', async () => {
  const minute = 60_000;
  const { fire, calibrate, deadline, pending, cleanup } = await visibilityTimer(70 * minute);
  assert.deepEqual([...pending.values()], [70 * minute]);
  assert.equal(calibrate(deadline - 10 * minute).disabled, true);
  assert.equal(fire(10 * minute, deadline).disabled, false);
  assert.equal(calibrate(deadline - 1000).disabled, true);
  assert.equal(calibrate(deadline + 1000).disabled, false);
  assert.equal(pending.size, 0);
  assert.equal(calibrate(deadline - 1000).disabled, true);
  cleanup();
});

test('profile hiding waits out a backwards clock correction and unlocks without refocusing', async () => {
  const { fire, deadline, pending, render, cleanup } = await visibilityTimer(1000);
  assert.equal(fire(1000, deadline - 1500.25).disabled, true);
  assert.equal(fire(1501, deadline - 0.25).disabled, true);
  const unlocked = fire(1, deadline);
  assert.equal(unlocked.disabled, false);
  assert.equal(pending.size, 0);
  unlocked.change(false);
  assert.equal(render().update, false);
  cleanup();
});

test('a slow device more than a month behind does not overflow the profile timer', async () => {
  const { calibrate, deadline, pending, cleanup } = await visibilityTimer(40 * 86_400_000);
  assert.deepEqual([...pending.values()], [2_147_483_647]);
  assert.equal(calibrate(deadline).disabled, false);
  cleanup();
});

function account(id = 'a', restoring = false) {
  const auth = { user: id ? { id } : null, isRestoringSession: restoring };
  const reads = [], saves = [];
  const render = mount(provider, {
    '@/context/AuthContext': { useAuth: () => auth },
    '@/lib/profiles': {
      getProfileById(id) {
        const job = { ...deferred(), id };
        reads.push(job);
        return job.promise;
      },
      updateProfile(id, input) {
        const job = { ...deferred(), id, input };
        saves.push(job);
        return job.promise;
      },
    },
  }, module => module.ProfileProvider({ children: null }).props.value);
  return { render, auth, reads, saves };
}

test('restoring and signed-out accounts make no reads and cannot save a profile', async () => {
  const app = account(null, true);
  app.render();
  app.auth.isRestoringSession = false;
  const state = app.render();
  assert.equal(state.profile, null);
  assert.equal(state.isLoadingProfile, false);
  assert.equal(state.isProfileComplete, false);
  await assert.rejects(state.saveProfile({ displayName: 'Edited' }));
  assert.equal(app.saves.length, 0);
  assert.equal(app.reads.length, 0);
});

test('an offline profile can be retried, a missing profile stays distinct, and completion requires a name', async () => {
  const app = account();
  assert.equal(app.render().isLoadingProfile, true);
  app.reads[0].reject(Error('unavailable'));
  await tick();
  const failed = app.render();
  assert.ok(failed.profileError);
  assert.equal(failed.isLoadingProfile, false);
  const firstRetry = failed.refreshProfile();
  assert.equal(app.render().profileError, null);
  app.reads[1].resolve(null);
  await firstRetry;
  const missing = app.render();
  assert.equal(missing.profile, null);
  assert.equal(missing.profileError, null);
  assert.equal(missing.isLoadingProfile, false);
  const retry = missing.refreshProfile();
  app.reads[2].resolve({ ...alice, displayName: null });
  await retry;
  assert.equal(app.render().isProfileComplete, false);
  const save = app.render().saveProfile({ displayName: alice.displayName });
  assert.deepEqual(app.saves[0].input, { displayName: alice.displayName });
  app.saves[0].resolve(alice);
  assert.equal(await save, alice);
  assert.equal(app.render().isProfileComplete, true);
});

test('switching accounts immediately hides the previous profile and ignores its pending refresh', async () => {
  const app = account();
  app.render();
  app.reads[0].resolve(alice);
  await tick();
  const old = app.render();
  const late = old.refreshProfile();
  app.auth.user = { id: bo.id };
  const switching = app.render();
  assert.equal(switching.profile, null);
  assert.equal(switching.isProfileComplete, false);
  assert.equal(switching.isLoadingProfile, true);
  assert.equal(app.reads[2].id, bo.id);
  app.reads[2].resolve(bo);
  await tick();
  app.reads[1].reject(Error('old account offline'));
  await late;
  const current = app.render();
  assert.equal(current.profile, bo);
  assert.equal(current.profileError, null);
  assert.equal(current.isLoadingProfile, false);
});

test('a delayed save after sign-out never replaces the next account profile', async () => {
  const app = account();
  app.render();
  app.reads[0].resolve(alice);
  await tick();
  const save = app.render().saveProfile({ displayName: 'Updated' });
  app.auth.user = null;
  app.render();
  app.auth.user = { id: bo.id };
  app.render();
  app.reads[1].resolve(bo);
  await tick();
  const updated = { ...alice, displayName: 'Updated' };
  app.saves[0].resolve(updated);
  assert.equal(await save, updated);
  assert.equal(app.render().profile, bo);
});

test('late reads cannot undo a newer refresh or a confirmed edit to the same account', async () => {
  const app = account();
  const first = app.render();
  const retry = first.refreshProfile();
  app.reads[1].resolve(alice);
  await retry;
  app.reads[0].reject(Error('old request'));
  await tick();
  assert.equal(app.render().profile, alice);
  const late = app.render().refreshProfile();
  const updated = { ...alice, displayName: 'Changed' };
  const save = app.render().saveProfile({ displayName: updated.displayName });
  app.saves[0].resolve(updated);
  await save;
  app.reads[2].resolve(alice);
  await late;
  assert.equal(app.render().profile, updated);
  assert.equal(app.render().isLoadingProfile, false);
});

function nodes(element) {
  if (Array.isArray(element)) return element.flatMap(nodes);
  if (!element || typeof element !== 'object') return [];
  return [element, ...nodes(element.props.children)];
}
function textOf(element) {
  if (Array.isArray(element)) return element.map(textOf).join('');
  if (typeof element === 'string') return element;
  return element?.props ? textOf(element.props.children) : '';
}
function button(element, label) {
  const target = nodes(element).find(n => n.type === 'Pressable' && textOf(n) === label);
  assert.ok(target, 'Missing button ' + label);
  return target.props;
}
const native = { StyleSheet: { create: styles => styles }, ActivityIndicator: 'Spinner', Pressable: 'Pressable',
  ScrollView: 'ScrollView', Text: 'Text', View: 'View' };

function sfuForm(invoke, status = 'unverified') {
  const routes = [];
  const confirmations = [];
  const api = {};
  const deps = {
    '@supabase/supabase-js': { FunctionsHttpError },
    './offers': { assertOfferSession: async () => ({ access_token: 'fixture' }) },
    './supabase': { supabase: {
      functions: { invoke },
      rpc: (name, args) => {
        assert.equal(name, 'confirm_my_sfu_email');
        confirmations.push(args.p_code);
        const result = args.p_code === '12345ABCDE' ? { error: { code: 'PT409' } } : { data: false };
        return { setHeader: async () => result };
      },
    } },
  };
  compile('lib/sfuVerification.ts').runInNewContext({ exports: api, require: name => deps[name], Error });
  const render = mount(compile('app/profile/verify-sfu.tsx'), {
    '@expo/vector-icons': { Ionicons: 'Icon' }, 'expo-router': { useRouter: () => ({ push: path => routes.push(path) }) },
    'react-native': { ...native, Platform: { OS: 'web' }, TextInput: 'Input', KeyboardAvoidingView: 'View' },
    '../../components/ScreenHeader': { __esModule: true, default: 'Header' },
    '../../context/AuthContext': { useAuth: () => ({ user: alice }) },
    '../../context/SfuVerificationContext': { useSfuVerification: () => ({ status }) },
    '../../lib/sfuVerification': api,
  }, screen => { const form = screen.default(); return form.type(form.props); });
  function field(label) {
    const inputs = nodes(render()).filter(n => n.type === 'Input');
    assert.equal(inputs.length, 1);
    assert.equal(inputs[0].props.accessibilityLabel, label);
    return inputs[0].props;
  }
  async function press(label) {
    button(render(), label).onPress();
    await tick();
  }
  return { render, field, press, confirmations, routes };
}

test('confirmed SFU students can open independent two-step verification settings', async () => {
  const form = sfuForm(undefined, 'verified');
  await form.press('Manage two-step verification');
  assert.deepEqual(form.routes, ['/profile/security']);
});

test('SFU verification reveals a claimed address only after proof of mailbox control', async () => {
  let reply = { response: { status: 409 }, error: Error('Conflict') };
  const { render } = sfuForm(async () => reply);
  async function request(email) {
    nodes(render()).find(n => n.props.accessibilityLabel === 'SFU email address').props.onChangeText(email);
    button(render(), 'Send verification code').onPress();
    await tick();
    assert.match(textOf(render()), /Check your SFU inbox/);
    assert.ok(textOf(render()).includes(email));
    assert.doesNotMatch(textOf(render()), /already in use/);
  }
  await request('legacy@sfu.ca');
  button(render(), 'Request a new code').onPress();
  reply = { response: { status: 202 }, data: { accepted: true } };
  await request('claimed@sfu.ca');
  async function verify(code) {
    nodes(render()).find(n => n.props.accessibilityLabel === 'Verification code').props.onChangeText(code);
    button(render(), 'Verify email').onPress();
    await tick();
  }
  await verify('0000000000');
  assert.match(textOf(render()), /incorrect or has expired/);
  assert.doesNotMatch(textOf(render()), /already in use/);
  await verify('12345ABCDE');
  assert.match(textOf(render()), /already in use by another Clu account/);
  assert.match(textOf(render()), /support@joinclu\.app/);
});

function limitedResponse(body, contextOnly = false) {
  const response = new Response(body, { status: 429, headers: { 'Content-Type': 'application/json' } });
  return { data: null, error: new FunctionsHttpError(response), response: contextOnly ? undefined : response };
}

test('only a mailbox limit offers an Inbox key, and a fresh code still needs explicit confirmation', async () => {
  const requests = [];
  const limited = JSON.stringify({ mailboxLimited: true, error: 'Do not display worker details' });
  const replies = [limitedResponse(limited), limitedResponse(limited, true), { data: { accepted: true }, response: { status: 202 } }];
  const { render, field, press, confirmations } = sfuForm(async (name, options) => {
    assert.equal(name, 'sfu-verification');
    requests.push({ ...options.body });
    return replies.shift();
  });
  const email = 'student@sfu.ca';
  const key = '1234567890abcdef1234567890ABCDEF';
  field('SFU email address').onChangeText(' Student@SFU.ca ');
  await press('Send verification code');
  assert.deepEqual(requests, [{ email }]);
  assert.match(textOf(render()), /32-character Inbox key.*student@sfu\.ca.*last hour/);
  assert.doesNotMatch(textOf(render()), /worker details/);
  for (const invalid of ['', '12345ABCDE', key + '1', 'x'.repeat(32)]) {
    field('Inbox key').onChangeText(invalid);
    await press('Send verification code');
    assert.equal(field('Inbox key').value, '');
    assert.match(textOf(render()), /Enter the 32-character Inbox key/);
    assert.equal(requests.length, 1);
  }
  field('Inbox key').onChangeText(' ' + key + ' ');
  await press('Send verification code');
  assert.equal(field('Inbox key').value, '');
  assert.match(textOf(render()), /invalid or expired/);
  assert.ok(!textOf(render()).includes(key));
  const fresh = 'b'.repeat(32);
  field('Inbox key').onChangeText(fresh);
  await press('Send verification code');
  assert.deepEqual(requests, [{ email }, { email, inboxKey: key }, { email, inboxKey: fresh }]);
  assert.match(textOf(render()), /10-character code in student@sfu\.ca/);
  assert.match(textOf(render()), /Junk or Spam/);
  assert.match(textOf(render()), /10 minutes after you first requested it/);
  assert.equal(field('Verification code').value, '');
  assert.equal(confirmations.length, 0);
  field('Verification code').onChangeText(fresh);
  await press('Verify email');
  assert.equal(confirmations.length, 0, 'Pasting an Inbox key must never submit it as a code');
  field('Verification code').onChangeText('12345abcde');
  await press('Verify email');
  assert.deepEqual(confirmations, ['12345ABCDE']);
  assert.match(textOf(render()), /already in use by another Clu account/);
});

test('actor cooldowns and unreadable rate-limit responses keep the address step', async () => {
  const consumed = limitedResponse('{"mailboxLimited":true}');
  await consumed.response.text();
  const replies = [limitedResponse('{"error":"Wait"}'), limitedResponse('{"mailboxLimited":"true"}'),
    limitedResponse('upstream unavailable'), consumed];
  const { render, field, press } = sfuForm(async () => replies.shift());
  field('SFU email address').onChangeText('student@sfu.ca');
  for (let n = replies.length; n > 0; n--) {
    await press('Send verification code');
    assert.match(textOf(render()), /Please wait before asking for another code/);
    assert.equal(field('SFU email address').value, 'student@sfu.ca');
  }
});

test('an uncertain send points to manual entry without leaking provider text or resending', async () => {
  let requests = 0;
  const { render, field, press, confirmations } = sfuForm(async () => {
    requests++;
    const response = Response.json({ deliveryUncertain: true, error: 'private provider details' }, { status: 503 });
    return { data: null, error: new FunctionsHttpError(response) };
  });
  field('SFU email address').onChangeText('student@sfu.ca');
  await press('Send verification code');
  assert.match(textOf(render()), /couldn’t confirm delivery.*I already have a code/);
  assert.doesNotMatch(textOf(render()), /private provider details/);
  await press('I already have a code');
  field('Verification code').onChangeText('12345abcde');
  await press('Verify email');
  assert.deepEqual(confirmations, ['12345ABCDE']);
  assert.equal(requests, 1);
});

test('changing an address or using an existing code clears any Inbox key', async () => {
  const requests = [];
  const { field, press, confirmations } = sfuForm(async (_name, options) => {
    requests.push({ ...options.body });
    return limitedResponse('{"mailboxLimited":true}');
  });
  field('SFU email address').onChangeText('first@sfu.ca');
  await press('Send verification code');
  field('Inbox key').onChangeText('f'.repeat(32));
  await press('Change email address');
  field('SFU email address').onChangeText('second@sfu.ca');
  await press('Send verification code');
  assert.equal(field('Inbox key').value, '');
  assert.deepEqual(requests, [{ email: 'first@sfu.ca' }, { email: 'second@sfu.ca' }]);
  field('Inbox key').onChangeText('b'.repeat(32));
  await press('I already have a code');
  assert.equal(field('Verification code').value, '');
  assert.equal(confirmations.length, 0);
  assert.equal(requests.length, 2);
});

function ownTab(profile, auth, signAvatar = async () => null, verification = 'unverified') {
  const navigation = [];
  const render = mount(tab, {
    '@/context/AuthContext': { useAuth: () => auth },
    '@/context/ProfileContext': { useProfile: () => ({ profile }) },
    '@/context/SfuVerificationContext': { useSfuVerification: () => ({ status: verification }) },
    '@/components/SfuVerificationBadge': { SfuVerificationBadge: 'SfuVerificationBadge' },
    '@/lib/avatars': { getProfileAvatarSignedUrl: signAvatar },
    '@expo/vector-icons': { Ionicons: 'Icon' }, 'expo-image': { Image: 'Image' },
    'expo-router': { useRouter: () => ({ push: route => navigation.push(route) }) },
    'react-native': native,
    '@/components/TabRaccoon': { TabRaccoon: 'TabRaccoon' },
    '../../components/ScreenHeader': 'Header', '../../components/ProfileInterests': 'Interests',
    '@/components/ProfileRegion': 'ProfileRegion',
    '../../components/PointsBalance': 'Points', '../../components/RatingSummary': 'Rating',
    '../../components/ModerationEntry': 'ModerationEntry',
    '@/demo/StudentDemo': { useStudentDemo: () => undefined, DemoButton: 'DemoButton' },
    '@/components/LegalLinks': { default: 'LegalLinks', __esModule: true },
  }, module => module.default());
  return { render, navigation };
}

test('own profile shows a badge only for a known SFU verification result, even when private', () => {
  for (const status of ['verified', 'unverified', 'loading', 'error']) {
    const { render } = ownTab(alice, { user: { id: alice.id } }, undefined, status);
    const badge = nodes(render()).find(n => n.type === 'SfuVerificationBadge');
    if (status === 'verified' || status === 'unverified') {
      assert.equal(badge.props.verified, status === 'verified');
    } else {
      assert.equal(badge, undefined);
    }
  }
});

function profileApi() {
  const calls = [], results = [];
  const api = {};
  const supabase = {
    from(table) {
      assert.equal(table, 'profiles');
      const call = {};
      calls.push(call);
      return {
        update(values) { call.values = values; return this; },
        eq(key, id) { assert.equal(key, 'id'); assert.equal(id, 'a'); return this; },
        select(columns) { call.withBio = /\bbio\b/.test(columns); return this; },
        maybeSingle() { return results.shift(); },
        single() { return results.shift(); },
      };
    },
  };
  compile('lib/profiles.ts').runInNewContext({ exports: api, require(name) {
    assert.equal(name, '@/lib/supabase');
    return { supabase };
  } });
  return { api, calls, results };
}

test('bios round-trip, clear to null and survive unrelated profile writes', async () => {
  const { api, calls, results } = profileApi();
  const saved = { data: { id: 'a', bio: 'Art\n🦝' }, error: null };
  results.push(saved, saved, saved, { data: { id: 'a', bio: null }, error: null });
  assert.equal((await api.updateProfile('a', { bio: ' Art\n🦝 ' })).bio, 'Art\n🦝');
  assert.equal(calls[0].values.bio, 'Art\n🦝');
  assert.equal((await api.getProfileById('a')).bio, 'Art\n🦝');
  await api.updateProfile('a', { major: 'Computing' });
  assert.equal('bio' in calls[2].values, false);
  assert.equal((await api.updateProfile('a', { bio: ' \n ' })).bio, null);
  assert.equal(calls[3].values.bio, null);
  assert.ok(calls.every(call => call.withBio));
});

test('only missing bio columns permit legacy profile reads and unrelated saves', async () => {
  const { api, calls, results } = profileApi();
  const missing = { error: { code: '42703', message: 'column profiles.bio does not exist' } };
  const old = { data: { id: 'a', display_name: 'Alex' }, error: null };
  results.push(missing, old, missing, old, missing, { error: { code: '42501', message: 'bio denied' } });
  assert.equal((await api.getProfileById('a')).bio, undefined);
  assert.equal((await api.updateProfile('a', { displayName: 'Alex' })).displayName, 'Alex');
  await assert.rejects(api.updateProfile('a', { bio: 'Art' }), { code: '42703' });
  await assert.rejects(api.getProfileById('a'), { code: '42501' });
  assert.deepEqual(calls.map(call => call.withBio), [true, false, true, false, true, true]);
});

test('the owner sees their own bio even when the profile is hidden', () => {
  const app = ownTab({ ...alice, bio: 'Hiking and ceramics' }, { user: { id: alice.id } });
  assert.match(textOf(app.render()), /Hiking and ceramics/);
});

test('Profile shows the student name, visibility, own interests and rating, and opens Edit Profile', () => {
  for (const profile of [alice, bo]) {
    const app = ownTab(profile, { user: { id: profile.id } });
    const page = app.render();
    assert.ok(textOf(page).includes(profile.displayName));
    assert.ok(textOf(page).includes(profile.isDiscoverable ? 'Visible to other students' : 'Profile is private'));
    for (const type of ['Interests', 'Rating']) {
      assert.equal(nodes(page).find(n => n.type === type).props.profileId, profile.id);
    }
    const settings = nodes(page).find(n => n.type === 'Pressable' && nodes(n).some(c => c.props.name === 'settings-sharp'));
    settings.props.onPress();
    assert.deepEqual(app.navigation, ['/profile/settings']);
  }
});

test('a late photo response cannot replace a newer photo or restore a removed one', async () => {
  const profile = { ...alice, avatarPath: 'a/first' };
  const first = deferred(), last = deferred();
  const calls = [];
  const app = ownTab(profile, { user: { id: alice.id } }, async path => {
    calls.push(path);
    if (path === 'a/first') return first.promise;
    if (path === 'a/last') return last.promise;
    return 'second-url';
  });
  const image = () => nodes(app.render()).find(n => n.type === 'Image')?.props.source.uri;
  assert.equal(image(), undefined);
  profile.avatarPath = 'a/second';
  assert.equal(image(), undefined);
  await tick();
  assert.equal(image(), 'second-url');
  first.resolve('first-url');
  await tick();
  assert.equal(image(), 'second-url');
  profile.avatarPath = 'a/last';
  assert.equal(image(), undefined);
  profile.avatarPath = null;
  assert.equal(image(), undefined);
  last.resolve('last-url');
  await tick();
  assert.equal(image(), undefined);
  assert.deepEqual(calls, ['a/first', 'a/second', 'a/last']);
});

test('a failed avatar request falls back from the spinner to the student’s initials', async () => {
  const photo = deferred();
  const app = ownTab({ ...alice, avatarPath: 'a/photo' }, { user: { id: alice.id } }, () => photo.promise);
  assert.ok(nodes(app.render()).some(n => n.type === 'Spinner'));
  photo.reject(Error('offline'));
  await tick();
  const page = app.render();
  assert.ok(textOf(page).includes('AP'));
  assert.ok(!nodes(page).some(n => n.type === 'Spinner' || n.type === 'Image'));
});

function rootProfile(profile, auth) {
  const Stack = { Screen: 'Screen', Protected: 'Protected' };
  return mount(layout, {
    '@/components/LoadingState': require('./loading-test-mock.cjs'),
    '@/demo/StudentDemo': { useStudentDemo: () => undefined, DemoButton: 'DemoButton' },
    '@/components/LegalLinks': { default: 'LegalLinks', __esModule: true },
    '@/context/ConfirmationProvider': { ConfirmationProvider: 'ConfirmationProvider' },
    '@/context/LegalDocumentsProvider': { LegalDocumentsProvider: 'LegalDocumentsProvider' },
    '@react-navigation/native': { ThemeProvider: 'Theme' }, 'expo-router': { Stack },
    'expo-status-bar': { StatusBar: 'StatusBar' }, 'react-native': native, 'react-native-reanimated': {},
    'react-native-safe-area-context': { SafeAreaProvider: 'SafeArea' },
    '@/context/AuthContext': { useAuth: () => auth, AuthProvider: 'Auth' },
    '@/context/ProfileContext': { useProfile: () => profile, ProfileProvider: 'Profile' },
    '@/context/SfuVerificationContext': { SfuVerificationProvider: 'SfuVerificationProvider' },
    '@/context/RequestsContext': { RequestsProvider: 'Requests' },
    '@/context/NotificationsContext': { NotificationsProvider: 'Notifications' },
    '@/context/UnreadMessagesContext': { UnreadMessagesProvider: 'Unread' },
    '@/lib/useAndroidPush': { useAndroidPush() {} }, '@/lib/messagingFeatures': { GROUP_MESSAGING_ENABLED: false },
    '@/components/CommunityRulesGate': { default: 'CommunityRulesGate', __esModule: true },
    '@/components/AccountStandingGate': { default: 'AccountStandingGate', __esModule: true },
    '@/components/MfaGate': { default: 'MfaGate', __esModule: true },
    '@/components/SharedWebLink': { default: 'SharedWebLink', __esModule: true },
  }, module => {
    const boundary = nodes(module.default()).find(n => typeof n.type === 'function');
    assert.ok(boundary);
    return boundary.type(boundary.props);
  });
}
test('the profile loading, offline and missing screens hide private routes and offer the correct retry', () => {
  let attempts = 0;
  const profile = { isLoadingProfile: true, profile: null, refreshProfile: () => { attempts++; } };
  const render = rootProfile(profile, { session: { user: { id: alice.id } } });
  assert.equal(nodes(render()).find(n => n.type === 'LoadingState')?.props.title, 'Loading your profile');
  profile.isLoadingProfile = false;
  profile.profileError = 'internal network error';
  const offline = render();
  assert.match(textOf(offline), /Unable to load your profile/);
  assert.ok(!nodes(offline).some(n => n.type === 'LoadingState'), 'Error recovery replaces the waiting panel');
  assert.doesNotMatch(textOf(offline), /internal network error/);
  button(offline, 'Retry').onPress();
  profile.profileError = null;
  const missing = render();
  assert.match(textOf(missing), /Profile unavailable/);
  button(missing, 'Retry').onPress();
  assert.ok(button(missing, 'Sign Out'));
  assert.equal(attempts, 2);
  for (const page of [offline, missing]) assert.ok(!nodes(page).some(n => n.type === 'Screen'));
});

for (const location of ['Profile', 'missing profile']) {
  test(location + ' lets the user retry sign-out after returned or rejected failures', async () => {
    for (const rejects of [false, true]) {
      const result = deferred();
      let attempts = 0;
      const auth = { user: { id: alice.id }, session: { user: { id: alice.id } },
        signOut: () => { attempts++; return attempts === 1 ? result.promise : Promise.resolve(null); } };
      const render = location === 'Profile' ? ownTab(alice, auth).render : rootProfile({ profile: null }, auth);
      const label = location === 'Profile' ? 'Log Out' : 'Sign Out';
      button(render(), label).onPress();
      assert.ok(nodes(render()).some(n => n.type === 'Pressable' && n.props.disabled));
      if (rejects) result.reject(Error('transport failed'));
      else result.resolve({ message: 'transport failed' });
      await tick();
      const failed = render();
      assert.match(textOf(failed), /Unable to sign out/);
      assert.ok(!button(failed, label).disabled);
      button(failed, label).onPress();
      await tick();
      assert.equal(attempts, 2);
    }
  });
}


test('rapid Profile Log Out taps share one pending operation and allow retry after failure', async () => {
  const result = deferred();
  let attempts = 0;
  const app = ownTab(alice, { user: { id: alice.id }, signOut: () => {
    attempts++;
    return attempts === 1 ? result.promise : Promise.resolve(null);
  } });
  const action = button(app.render(), 'Log Out');
  action.onPress(); action.onPress();
  assert.equal(attempts, 1);
  assert.ok(nodes(app.render()).some(n => n.props.accessibilityState?.busy));
  result.resolve({ message: 'offline' });
  await tick();
  button(app.render(), 'Log Out').onPress();
  await tick();
  assert.equal(attempts, 2);
});
