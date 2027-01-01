/* global __dirname */
// Runs the actual RequestOffers component with deterministic hooks and mocked navigation/network events.
// No emulator, database, network access, or additional testing dependency is required.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const ts = require(path.join(root, 'node_modules/typescript'));
const compile = file => ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { fileName: file, compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true,
} }).outputText;
const compiled = compile('src/components/RequestOffers.tsx');

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function offer(userId) {
  return {
    id: 'offer-' + userId, request_id: 'request-' + userId, offering_user_id: userId,
    status: 'pending', message: null, created_at: '2026-01-01T00:00:00Z',
    offer_round: 1, request_offer_round: 1, request_points: 10,
    request_title: 'Request for ' + userId, request_status: 'open',
    request_deadline_at: '2099-01-01T00:00:00Z', has_assignment_history: false,
  };
}

function harness(detailProps = {}) {
  const slots = [], effectUpdates = [], effects = new Set();
  const rows = new Map([['helper-a', [offer('helper-a')]], ['helper-b', [offer('helper-b')]]]);
  const calls = [], mutations = [], alerts = [];
  let cursor = 0, dirty = true, focused = true, tree, userId = 'helper-a', readOffline = false;
  let invalidations = 0, changed = 0;
  const props = { onChanged: async () => { changed += 1; }, ...detailProps };
  if (props.request) {
    userId = props.request.ownerId;
    rows.set(userId, [{ ...offer('helper-a'), request_id: props.requestId, status: 'accepted',
      request_status: 'accepted', offer_round: props.request.offerRound, request_offer_round: props.request.offerRound }]);
  }
  const equalDeps = (left, right) => left?.length === right?.length && left.every((value, i) => Object.is(value, right[i]));
  const react = {
    createElement: (type, properties, ...children) => ({ type, props: { ...properties, children } }),
    useState(initial) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: typeof initial === 'function' ? initial() : initial };
      const slot = slots[index];
      return [slot.value, next => {
        const value = typeof next === 'function' ? next(slot.value) : next;
        if (!Object.is(value, slot.value)) { slot.value = value; dirty = true; }
      }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { current: initial };
      return slots[index];
    },
    useCallback(callback, deps) {
      const index = cursor++;
      if (!slots[index] || !equalDeps(slots[index].deps, deps)) slots[index] = { callback, deps };
      return slots[index].callback;
    },
  };
  const api = {
    async loadOfferPage(expectedUser, requestId, offset) {
      calls.push({ kind: 'read', userId: expectedUser, requestId, offset });
      if (readOffline) throw Error('Network request failed');
      const items = rows.get(expectedUser).slice(offset, offset + 20).map(row => ({ ...row }));
      return { items, hasMore: items.length === 20, nextOffset: offset + items.length };
    },
    changeRequestTeam(expectedUser, request, action) {
      const pending = deferred();
      mutations.push({ ...pending, userId: expectedUser, request, action });
      return pending.promise;
    },
    decideOffer(expectedUser, offerId, action, round, points) {
      const pending = deferred();
      mutations.push({ ...pending, userId: expectedUser, offerId, action, round, points });
      calls.push({ kind: 'write', userId: expectedUser, offerId, action });
      return pending.promise.then(() => { rows.get(expectedUser).find(row => row.id === offerId).status = action; });
    },
    async renewOffer(expectedUser, offerId, round, message, points, sameRoundWithdrawal) {
      calls.push({ kind: 'renew', userId: expectedUser, offerId, round, points, sameRoundWithdrawal });
      const row = rows.get(expectedUser).find(item => item.id === offerId);
      Object.assign(row, { status: 'pending', message: message.trim() || null, offer_round: round });
      if (sameRoundWithdrawal) row.id = 'replacement';
      return row.id;
    },
    submitOffer() { throw Error('Unexpected creation in withdrawal regression'); },
    offerError: error => error.message,
  };
  function useFocusEffect(callback) {
    const index = cursor++;
    if (!slots[index]) slots[index] = { callback: null, cleanup: null };
    const slot = slots[index];
    if (slot.callback !== callback) effectUpdates.push(() => {
      slot.cleanup?.();
      slot.callback = callback;
      slot.cleanup = focused ? callback() : null;
    });
    effects.add(slot);
  }
  const exports = {};
  const modules = {
    '../lib/serverClock': { serverNow: Date.now },
    '@/context/ConfirmationProvider': { useConfirmation: () => (title, message, cancel, action) =>
      alerts.push({ title, message, cancel, action }) },
    '@/components/RequestLayout': { __esModule: true, default: "View" },
    react,
    'react-native': { Platform: { OS: 'android' }, ActivityIndicator: 'ActivityIndicator', Pressable: 'Pressable', Text: 'Text', TextInput: 'TextInput', View: 'View',
      StyleSheet: { create: value => value } },
    'expo-router': { useFocusEffect, useRouter: () => ({ push: () => blur() }) },
    '../context/AuthContext': { useAuth: () => ({ user: { id: userId } }) },
    '../context/RequestsContext': { useRequests: () => ({ invalidate: () => { invalidations += 1; } }) },
    '../lib/offers': api,
    './RequestOfferPanel': { default: 'RequestOfferPanel', __esModule: true },
  };
  vm.runInNewContext(compiled, { exports, require: name => {
    if (!(name in modules)) throw Error('Unexpected import ' + name);
    return modules[name];
  }, setInterval: () => 1, clearInterval: () => {} });
  const Component = exports.default;
  function render() {
    let renders = 0;
    while (dirty) {
      assert.ok(++renders < 100, 'Render loop should settle');
      dirty = false;
      cursor = 0;
      const wrapper = Component(props);
      tree = wrapper.type(wrapper.props);
      while (effectUpdates.length) effectUpdates.shift()();
    }
  }
  async function settle() {
    // Flush promise continuations, renders, and focus effects without any real timers/network.
    for (let i = 0; i < 4; i++) { render(); await new Promise(setImmediate); }
    render();
  }
  function blur() {
    if (!focused) return;
    focused = false;
    for (const slot of effects) { slot.cleanup?.(); slot.cleanup = null; }
  }
  function focus() {
    if (focused) return;
    focused = true;
    for (const slot of effects) slot.cleanup = slot.callback();
    render();
  }
  const textOf = node => node == null || typeof node === 'boolean' ? ''
    : typeof node === 'string' || typeof node === 'number' ? String(node)
      : Array.isArray(node) ? node.map(textOf).join('') : textOf(node.props.children);
  function allNodes(node, result = []) {
    if (!node || typeof node !== 'object') return result;
    if (Array.isArray(node)) { node.forEach(child => allNodes(child, result)); return result; }
    result.push(node);
    allNodes(node.props.children, result);
    return result;
  }
  function button(label) {
    const result = allNodes(tree).find(node => node.type === 'Pressable' && textOf(node) === label);
    assert.ok(result, 'Expected button: ' + label);
    return result;
  }
  function press(label) {
    const control = button(label);
    assert.ok(!control.props.disabled, label + ' should be enabled');
    control.props.onPress();
    render();
  }
  function confirmWithdrawal() {
    press('Withdraw offer');
    const confirmation = alerts.at(-1).action;
    assert.equal(confirmation.text, 'Withdraw');
    confirmation.onPress();
    render();
    assert.equal(button('Refresh offers').props.disabled, true);
  }
  render();
  return { settle, blur, focus, press, button, confirmWithdrawal, mutations, calls, rows, alerts,
    panel: () => allNodes(tree).find(node => node.type === 'RequestOfferPanel')?.props,
    message: () => allNodes(tree).find(node => node.type === 'TextInput')?.props,
    updateProps: next => { Object.assign(props, next); dirty = true; render(); },
    content: () => textOf(tree), invalidations: () => invalidations, changed: () => changed,
    setOffline: value => { readOffline = value; },
    switchAccount: value => { userId = value; dirty = true; render(); },
  };
}

let checks = 0;
function pass(message) { checks++; console.log('PASS ' + message); }

module.exports = { harness };
if (require.main === module) (async () => {
  {
    // Exercise the real transport separately from the hook fixtures below.
    const js = compile('src/lib/offers.ts');
    const methods = {}, calls = [];
    let actor = 'poster', visible = true;
    let pageError, changeAccount = false;
    const item = { ...offer('helper-a'), request_status: 'accepted' };
    const rpc = (name, args) => ({
      setHeader(header, token) {
        assert.equal(header, 'Authorization'); assert.equal(token, 'Bearer fixture');
        calls.push({ name, ...args });
        if (name === 'get_request_offer_page_v6') {
          if (changeAccount) actor = 'helper-b';
          return pageError ? { error: pageError } : { data: [{ ...item }] };
        }
        // During a split rollout, v5 succeeds even for offers without notice.
        if (name === 'get_request_offer_page_v5') return { data: [{ ...item, helper_is_sfu_verified: true }] };
        if (name === 'get_request_offer_page_v4') return { data: [{ ...item }] };
        return {};
      },
    });
    const lookup = {
      select() { return this; },
      in(key, ids) { assert.equal(key, 'id'); assert.deepEqual([...ids], [item.request_id]); return this; },
      eq(key, state) { assert.deepEqual([key, state], ['status', 'accepted']); return this; },
      not(key, op, value) { assert.deepEqual([key, op, value], ['team_revision', 'is', null]); return this; },
      setHeader(key, token) {
        assert.deepEqual([key, token], ['Authorization', 'Bearer fixture']);
        return { data: visible ? [{ id: item.request_id, offer_round: 1, points: 10 }] : [] };
      },
    };
    const supabase = { auth: { getSession: async () => ({ data: { session: { user: { id: actor }, access_token: 'fixture' } } }) },
      rpc, from: table => { assert.equal(table, 'requests'); return lookup; } };
    vm.runInNewContext(js, { exports: methods, require(name) { assert.equal(name, './supabase'); return { supabase }; } });
    const request = { id: 'r1', offerRound: 3, points: 30, teamRevision: 4 };
    await methods.changeRequestTeam('poster', request, 'replace', 'sam', 'leo');
    assert.deepEqual(calls, [{ name: 'change_request_team', p_request_id: 'r1', p_action: 'replace',
      p_expected_round: 3, p_expected_points: 30, p_expected_revision: 4, p_offer_id: 'sam', p_replace_id: 'leo' }]);
    await methods.changeRequestTeam('poster', { ...request, teamRevision: null }, 'add', 'sam');
    assert.equal(calls[1].p_expected_revision, 0);
    assert.equal(calls[1].p_replace_id, null);
    await assert.rejects(methods.changeRequestTeam('poster', { ...request, teamRevision: undefined }, 'add', 'sam'), /Refresh/);
    actor = 'helper-a';
    await assert.rejects(methods.changeRequestTeam('poster', request, 'complete'), /account changed/);
    assert.equal(calls.length, 2);
    assert.equal((await methods.loadOfferPage(actor, null)).items[0].accepting_more, true);
    visible = false;
    assert.equal((await methods.loadOfferPage(actor, null)).items[0].accepting_more, false);
    pass('team decisions pin version, price, both offer IDs and user, and offer history respects parent visibility');
    for (const value of [true, false, null, undefined, 1, 'true']) {
      item.helper_is_sfu_verified = value;
      const page = await methods.loadOfferPage(actor, 'r1');
      assert.equal(page.items[0].helper_is_sfu_verified, typeof value === 'boolean' ? value : null);
    }
    pageError = { code: '42501' };
    await assert.rejects(methods.loadOfferPage(actor, 'r1'), { code: '42501' });
    assert.ok(!calls.some(call => call.name === 'get_request_offer_page_v4'));
    pageError = { code: 'PGRST202' };
    item.helper_is_sfu_verified = true;
    const legacy = await methods.loadOfferPage(actor, 'r1', 20);
    assert.equal(legacy.items[0].helper_is_sfu_verified, null);
    assert.ok(!calls.some(call => call.name === 'get_request_offer_page_v5'));
    assert.deepEqual(calls.slice(-2), ['get_request_offer_page_v6', 'get_request_offer_page_v4']
      .map(name => ({ name, p_request_id: 'r1', p_limit: 20, p_offset: 20 })));
    changeAccount = true;
    await assert.rejects(methods.loadOfferPage(actor, 'r1'), /account changed/);
    assert.equal(calls.at(-1).name, 'get_request_offer_page_v6');
    pass('helper verification requires v6 and only a missing RPC falls back to v4 with the same account and page');

    const notice = 'submit_my_request_offer_with_notice';
    const missing = { code: 'PGRST202', message: `Could not find the function public.${notice}(p_action, p_expected_points, p_expected_round, p_message, p_target_id) in the schema cache` };
    const absent = { status: 404, error: missing };
    const saved = { status: 200, data: 'saved-offer', error: null };
    let result = saved;
    actor = 'helper-a';
    changeAccount = false;
    supabase.rpc = (name, args) => ({
      setHeader(header, token) {
        assert.deepEqual([header, token], ['Authorization', 'Bearer fixture']);
        calls.push({ name, ...args });
        if (changeAccount) actor = 'helper-b';
        if (name !== notice) return saved;
        if (result instanceof Error) throw result;
        return result;
      },
    });
    for (const [action, legacyName] of [
      ['create', 'create_my_request_offer_for_terms'],
      ['renew', 'renew_my_request_offer_for_terms'],
      ['reoffer', 'reoffer_my_withdrawn_offer_for_terms'],
    ]) {
      const create = action === 'create';
      const target = create ? 'r1' : 'current-offer-id';
      const terms = { p_expected_round: 3, p_expected_points: 30, p_message: create ? null : 'After class' };
      const submit = () => create ? methods.submitOffer(actor, target, '  ', 3, 30)
        : methods.renewOffer(actor, target, 3, '  After class  ', 30, action === 'reoffer');
      const expected = { name: notice, p_action: action, p_target_id: target, ...terms };
      calls.length = 0;
      result = saved;
      assert.equal(await submit(), saved.data);
      assert.deepEqual(calls, [expected]);
      calls.length = 0;
      result = absent;
      assert.equal(await submit(), saved.data);
      assert.deepEqual(calls, [expected, { name: legacyName, [create ? 'p_request_id' : 'p_offer_id']: target, ...terms }]);
    }
    pass('create, renew and re-offer disclose status once and preserve terms and targets on older servers');

    for (result of [
      { status: 403, error: { code: '42501' } },
      { status: 404, error: { ...missing, message: missing.message.replace(notice, notice + '_other') } },
      { status: 404, error: { code: 'PGRST202' } },
      { status: 503, error: missing },
      new Error('Lost response'),
    ]) {
      calls.length = 0;
      await assert.rejects(methods.submitOffer(actor, 'r1', '', 3, 30), error => error === (result.error ?? result));
      assert.equal(calls.length, 1);
      assert.equal(calls[0].name, notice);
    }
    changeAccount = true;
    for (result of [absent, saved]) {
      actor = 'helper-a';
      calls.length = 0;
      await assert.rejects(methods.renewOffer(actor, 'current-offer-id', 3, '', 30, true), /account changed/);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].name, notice);
    }
    pass('uncertain writes, unrelated errors and session changes never retry through a legacy mutation');
  }
  {
    const app = harness();
    await app.settle();
    const rows = app.rows.get('helper-a');
    for (let i = 1; i <= 20; i++) rows.push({ ...offer('helper-a'), id: 'offer-' + i, request_id: 'request-' + i, request_title: 'Post #' + i });
    app.press('Refresh offers'); await app.settle();
    rows.unshift(offer('latest'));
    app.press('Load more offers'); await app.settle();
    assert.equal(app.calls.at(-1).offset, 20);
    assert.deepEqual(app.content().match(/Post #\d+/g), Array.from({ length: 20 }, (_, i) => 'Post #' + (i + 1)));
    pass('overlapping offer pages retain the original order and show each offer only once');
  }
  {
    const request = { id: 'job', ownerId: 'owner', offerRound: 1, points: 10 };
    const app = harness({ requestId: request.id, request });
    const rows = Array.from({ length: 21 }, (_, i) => ({ ...offer('helper-' + i), request_id: request.id }));
    rows[18].status = 'withdrawn';
    app.rows.set(request.ownerId, rows);
    app.blur(); app.focus(); await app.settle();
    assert.equal(app.panel().rows.length, 20);
    // Two new offers push the last two helpers onto the next page.
    Object.assign(rows[18], { id: 'new-action', status: 'pending', message: 'Available again' });
    rows[19].message = 'Updated';
    rows.unshift(...['new-a', 'new-b'].map(id => ({ ...offer(id), request_id: request.id })));
    app.press('Load more offers'); await app.settle();
    const panel = app.panel();
    assert.deepEqual(Array.from(panel.rows, row => row.id), rows.slice(2).map(row => row.id));
    assert.equal(panel.rows[18].message, 'Available again');
    assert.equal(panel.rows[19].message, 'Updated');
    panel.decide('rejected', panel.rows[18]);
    app.alerts.at(-1).action.onPress();
    assert.equal(app.mutations[0].offerId, 'new-action');
    app.mutations[0].resolve(); await app.settle();
    pass('overlapping offers replace old action IDs in place while preserving other helpers');
  }
  for (const fails of [false, true]) {
    const app = harness();
    await app.settle();
    app.confirmWithdrawal();
    app.press('View request');
    if (fails) app.mutations[0].reject(Error('Network request failed'));
    else app.mutations[0].resolve();
    await app.settle();
    app.focus(); await app.settle();
    assert.equal(app.button('Refresh offers').props.disabled, false);
    assert.ok(!app.content().includes('Saving…'));
    if (fails) assert.equal(app.button('Withdraw offer').props.disabled, false);
    else assert.ok(app.content().includes('Withdrawn'));
    pass((fails ? 'failed' : 'successful') + ' withdrawal finishing behind request details releases saving state on return');
  }

  for (const fails of [false, true]) {
    const app = harness();
    await app.settle(); app.confirmWithdrawal(); app.press('View request');
    app.focus(); await app.settle();
    assert.equal(app.mutations.length, 1);
    if (fails) app.mutations[0].reject(Error('Network request failed'));
    else app.mutations[0].resolve();
    await app.settle();
    assert.equal(app.button('Refresh offers').props.disabled, false);
    assert.ok(app.content().includes('Request for helper-a'));
    assert.ok(!app.content().includes('Saving…'));
    if (fails) assert.equal(app.button('Withdraw offer').props.disabled, false);
    else assert.ok(app.content().includes('Withdrawn'));
    pass('returning before ' + (fails ? 'failure' : 'success') + ' reconciles the read skipped during saving');
  }

  {
    const app = harness();
    await app.settle(); app.confirmWithdrawal(); app.press('View request');
    app.setOffline(true); app.mutations[0].reject(Error('Network request failed'));
    await app.settle(); app.focus(); await app.settle();
    assert.ok(app.content().includes('Network request failed'));
    assert.equal(app.button('Refresh offers').props.disabled, false);
    app.setOffline(false); app.press('Refresh offers'); await app.settle();
    assert.equal(app.button('Withdraw offer').props.disabled, false);
    assert.ok(!app.content().includes('Network request failed'));
    pass('offline failure on return leaves retry enabled and reconnect restores offer actions');
  }

  for (const fails of [false, true]) {
    const app = harness();
    await app.settle(); app.confirmWithdrawal();
    app.switchAccount('helper-b'); await app.settle();
    assert.equal(app.button('Withdraw offer').props.disabled, false);
    assert.ok(!app.content().includes('Request for helper-a'));
    app.confirmWithdrawal();
    if (fails) app.mutations[0].reject(Error('Old account failure'));
    else app.mutations[0].resolve();
    await app.settle();
    assert.equal(app.button('Refresh offers').props.disabled, true, 'Old completion must not release new account mutation');
    assert.ok(!app.content().includes('Old account failure'));
    assert.ok(!app.content().includes('Your decision was saved.'));
    assert.ok(!app.content().includes('Request for helper-a'));
    app.mutations[1].resolve(); await app.settle();
    assert.equal(app.button('Refresh offers').props.disabled, false);
    assert.ok(app.content().includes('Withdrawn'));
    assert.deepEqual(app.calls.filter(call => call.kind === 'write').map(call => call.userId), ['helper-a', 'helper-b']);
    pass('old account ' + (fails ? 'failure' : 'success') + ' cannot unlock or overwrite the new account mutation');
  }

  {
    const app = harness();
    await app.settle(); app.confirmWithdrawal();
    app.switchAccount('helper-b'); await app.settle(); app.confirmWithdrawal();
    app.switchAccount('helper-a'); await app.settle(); app.confirmWithdrawal();
    app.mutations[0].resolve(); await app.settle();
    assert.equal(app.button('Refresh offers').props.disabled, true, 'An earlier operation for the same account must not release a newer one');
    app.mutations[1].resolve(); await app.settle();
    assert.equal(app.button('Refresh offers').props.disabled, true);
    app.mutations[2].resolve(); await app.settle();
    assert.equal(app.button('Refresh offers').props.disabled, false);
    pass('returning to the original account keeps a newer mutation locked when an older one finishes');
  }

  {
    const app = harness();
    await app.settle(); app.press('Withdraw offer');
    const staleConfirmation = app.alerts.at(-1).action;
    assert.equal(staleConfirmation.text, 'Withdraw');
    app.blur(); app.focus(); await app.settle();
    staleConfirmation.onPress(); await app.settle();
    assert.equal(app.mutations.length, 0);
    assert.equal(app.button('Withdraw offer').props.disabled, false);
    pass('a confirmation from an earlier focus session cannot submit after returning');
  }
  {
    const app = harness();
    await app.settle(); app.confirmWithdrawal();
    app.mutations[0].resolve(); await app.settle();
    assert.match(app.content(), /verified your SFU email, even if your profile is hidden/);
    app.press('Offer again');
    const confirmation = app.alerts.at(-1).action;
    assert.equal(confirmation.text, 'Confirm offer');
    confirmation.onPress(); confirmation.onPress();
    await app.settle();
    assert.deepEqual(app.calls.filter(c => c.kind === 'renew'), [{
      kind: 'renew', userId: 'helper-a', offerId: 'offer-helper-a', round: 1, points: 10, sameRoundWithdrawal: true,
    }]);
    assert.ok(!app.content().includes('Offer again'));
    app.confirmWithdrawal();
    assert.equal(app.mutations[1].offerId, 'replacement');
    app.mutations[1].resolve(); await app.settle();
    pass('same-round withdrawal allows one confirmed replacement and subsequent actions use the new ID');
  }
  for (const status of ['rejected', 'withdrawn']) {
    const app = harness();
    const row = app.rows.get('helper-a')[0];
    row.status = status;
    if (status === 'rejected') row.request_offer_round = 2;
    await app.settle(); app.press('Refresh offers'); await app.settle();
    app.message().onChangeText('After class'); await app.settle();
    app.press('Offer again'); app.setOffline(true);
    app.alerts.at(-1).action.onPress(); await app.settle();
    assert.ok(!app.content().includes('Your new offer was saved'));
    assert.equal(app.message().value, 'After class');
    app.message().onChangeText(''); await app.settle();
    app.message().onChangeText('After class'); await app.settle();
    app.setOffline(false); app.press('Refresh offers'); await app.settle();
    assert.match(app.content(), /Your new offer was saved/);
    app.confirmWithdrawal(); app.mutations[0].resolve(); await app.settle();
    assert.equal(app.message().value, 'After class');
    assert.equal(app.mutations[0].offerId, status === 'withdrawn' ? 'replacement' : 'offer-helper-a');
    pass('confirming a ' + status + ' offer after a failed refresh preserves newer history edits');
  }
  for (const field of ['request_offer_round', 'request_points']) {
    const app = harness();
    const row = app.rows.get('helper-a')[0];
    row.status = 'withdrawn';
    await app.settle(); app.press('Refresh offers'); await app.settle();
    app.message().onChangeText('Available for these terms'); await app.settle();
    row[field]++;
    app.press('Refresh offers'); await app.settle();
    assert.equal(app.message().value, '');
    app.press('Offer again'); app.alerts.at(-1).action.onPress(); await app.settle();
    assert.equal(row.message, null);
    pass('a history draft is never carried over to a different ' + field);
  }
  {
    const app = harness();
    const row = app.rows.get('helper-a')[0];
    row.status = 'rejected';
    await app.settle(); app.press('Refresh offers'); await app.settle();
    assert.ok(!app.content().includes('Offer again'));
    row.request_offer_round = 2;
    app.press('Refresh offers'); await app.settle();
    app.press('Offer again'); app.alerts.at(-1).action.onPress(); await app.settle();
    assert.equal(app.calls.find(c => c.kind === 'renew').sameRoundWithdrawal, false);
    row.status = 'withdrawn'; row.request_status = 'cancelled';
    app.press('Refresh offers'); await app.settle();
    assert.ok(!app.content().includes('Offer again'));
    pass('poster declines still require a new round and closed requests stay closed');
  }
  {
    const app = harness();
    const row = app.rows.get('helper-a')[0];
    row.request_status = 'accepted';
    await app.settle(); app.press('Refresh offers'); await app.settle();
    assert.doesNotMatch(app.content(), /View request|Withdraw offer/);
    row.accepting_more = true;
    app.press('Refresh offers'); await app.settle();
    assert.match(app.content(), /View request/);
    assert.equal(app.button('Withdraw offer').props.disabled, false);
    row.status = 'withdrawn';
    app.press('Refresh offers'); await app.settle();
    assert.match(app.content(), /Offer again/);
    row.request_deadline_at = '2020-01-01T00:00:00Z';
    app.press('Refresh offers'); await app.settle();
    assert.doesNotMatch(app.content(), /View request|Offer again/);
    pass('only visible teams still accepting offers allow withdrawal or renewal from history');
  }
  {
    // Request detail reads must not retry an access error through a legacy reader.
    const js = compile('src/lib/ratings.ts');
    const methods = {}, calls = [];
    const current = 'get_my_request_rating_contexts_v2', previous = 'get_my_request_rating_contexts';
    const missing = { status: 404, error: { code: 'PGRST202', message: 'Could not find the function public.' + current + '(...)' } };
    let result = { data: [{ received_score: 5 }] };
    const supabase = { rpc: (name, args) => ({ setHeader(header, token) {
      assert.deepEqual([header, token], ['Authorization', 'Bearer fixture']);
      assert.deepEqual({ ...args }, { p_request_id: 'job', p_limit: 20, p_offset: 20 });
      calls.push(name);
      return name === current ? result : { data: [{ received_score: null }] };
    } }) };
    vm.runInNewContext(js, { exports: methods, require(name) {
      if (name === './supabase') return { supabase };
      assert.equal(name, './offers');
      return { assertOfferSession: async () => ({ access_token: 'fixture' }) };
    } });
    const load = () => methods.loadRequestRatingPage('recipient', 'job', 20);
    assert.equal((await load()).items[0].received_score, 5);
    assert.deepEqual(calls.splice(0), [current]);
    result = missing;
    assert.equal((await load()).items[0].received_score, null);
    assert.deepEqual(calls.splice(0), [current, previous]);
    result = { status: 403, error: { code: '42501' } };
    await assert.rejects(load(), { code: '42501' });
    assert.deepEqual(calls, [current]);
    pass('individual scores use the current reader and only a missing endpoint permits fallback');
  }
  console.log('Offer lifecycle checks passed: ' + checks + '.');
})().catch(error => { console.error(error); process.exitCode = 1; });
