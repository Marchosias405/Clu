/* global __dirname */
// Deferred API/storage promises exercise the actual thread controller, without native dependencies.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const ts = require(root + '/node_modules/typescript');
const compiled = ts.transpileModule(fs.readFileSync(root + '/src/lib/messageThread.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const exportsObject = {};
vm.runInNewContext(compiled, { exports: exportsObject, Error });
const { createMessageThread, isConversationId } = exportsObject;
const A = 'a0000000-0000-4000-8000-000000000001';
const B = 'b0000000-0000-4000-8000-000000000002';
const C = 'c0000000-0000-4000-8000-000000000003';
const OTHER = 'd0000000-0000-4000-8000-000000000004';
const TIME = '2026-09-26T10:00:00Z';
const plain = value => JSON.parse(JSON.stringify(value));
const defer = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(test) { for (let i = 0; i < 100; i++) { if (test()) return; await tick(); } assert.fail('Timed out waiting for controller state'); }
const row = (sequence, extra = {}) => ({
  id: `60000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`, conversation_id: C,
  sender_id: B, client_message_id: `50000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
  sequence: String(sequence), body: 'Message ' + sequence, created_at: TIME, ...extra,
});
const summary = { id: C, type: 'direct', status: 'active', other_profile_id: B, other_display_name: 'Student B',
  last_message_body: null, last_message_at: null, last_activity_at: TIME, last_message_sequence: '0', last_read_sequence: '0', unread_count: 0, created_at: TIME };
let fixtureId = 0, count = 0;
function fixture() {
  const data = new Map();
  const state = { page: { items: [], hasMore: false, nextCursor: null }, summary: { ...summary }, calls: [], reads: [], uuids: 0, failStorage: false };
  const storage = {
    getItem: async key => data.get(key) ?? null,
    setItem: async (key, value) => { if (state.failStorage) throw Error('storage offline'); data.set(key, value); },
  };
  const deps = {
    namespace: 'local-test-' + (++fixtureId), storage,
    randomUUID: () => `70000000-0000-4000-8000-${String(++state.uuids).padStart(12, '0')}`,
    loadSummary: async () => state.summary,
    loadPage: async () => state.page,
    loadReadReceipts: async () => [],
    send: async (user, input) => { state.calls.push(plain(input)); return row(1, { sender_id: user, client_message_id: input.clientMessageId, body: input.body }); },
    markRead: async (_user, _chat, sequence) => { state.reads.push(sequence); return sequence; },
    errorText: () => 'Unable to confirm. Retry the same message.',
  };
  const create = (user = A, chat = C) => createMessageThread(user, chat, deps);
  return { state, deps, data, create };
}
async function ready(model) { model.setActive(true); await until(() => model.getSnapshot().restored && !model.getSnapshot().loading); }
async function test(name, run) { await run(); count++; console.log('PASS ' + name); }

(async () => {
  await test('a confirmed first DM loads the peer name without a realtime event', async () => {
    const f = fixture();
    f.state.summary = { ...summary, other_display_name: null, can_open_peer_profile: false };
    const send = f.deps.send;
    f.deps.send = async (...args) => {
      const receipt = await send(...args);
      f.state.page.items = [receipt];
      f.state.summary = { ...summary, can_open_peer_profile: false, last_message_sequence: '1' };
      return receipt;
    };
    const model = f.create();
    await ready(model);
    model.setDraft('Hello');
    assert.equal(model.getSnapshot().summary.other_display_name, null);
    await model.send();
    await until(() => model.getSnapshot().summary.other_display_name === 'Student B');
    assert.equal(model.getSnapshot().summary.can_open_peer_profile, false);
    assert.equal(model.getSnapshot().messages.length, 1);
    model.setActive(false);
  });
  await test('live block invalidation preserves history and draft, stops new sends, and unblock restores composing', async () => {
    const f = fixture(); f.state.page.items = [row(1)];
    const model = f.create(); await ready(model); model.setDraft('Keep my unsent text');
    f.state.summary = { ...summary, interaction_blocked: true, blocked_by_me: false };
    model.invalidate(); await until(() => model.getSnapshot().summary.interaction_blocked);
    await model.send(); assert.equal(f.state.calls.length, 0);
    assert.equal(model.getSnapshot().draft, 'Keep my unsent text');
    assert.equal(model.getSnapshot().messages.length, 1);
    f.state.summary = { ...summary, interaction_blocked: false, blocked_by_me: false };
    await model.refresh(); await model.send(); assert.equal(f.state.calls.length, 1);
    model.setActive(false);
  });
  await test('a saved ambiguous send may reconcile after blocking without creating a fresh attempt', async () => {
    const f = fixture(); let first = true;
    const send = f.deps.send;
    f.deps.send = async (...args) => { if (first) { first = false; throw Error('response lost'); } return send(...args); };
    const model = f.create(); await ready(model); model.setDraft('Possibly committed'); await model.send();
    const attempt = plain(model.getSnapshot().pending); assert.ok(attempt);
    f.state.summary = { ...summary, interaction_blocked: true, blocked_by_me: true };
    await model.refresh(); await model.send();
    assert.equal(f.state.calls.length, 1); assert.equal(f.state.calls[0].clientMessageId, attempt.clientMessageId);
    assert.equal(f.state.uuids, 1); assert.equal(model.getSnapshot().pending, null);
    model.setActive(false);
  });
  await test('live receipt refresh updates outgoing rows without changing messages or drafts', async () => {
    const f = fixture(); let read = false; let calls = 0;
    const own = row(1, { sender_id: A });
    f.state.page = { items: [row(2), own], hasMore: false, nextCursor: null };
    f.deps.loadReadReceipts = async (actor, chat, ids) => {
      assert.equal(actor, A); assert.equal(chat, C); assert.deepEqual(plain(ids), [own.id]); calls++;
      return [{ message_id: own.id, is_read: read, read_at: read ? TIME : null }];
    };
    const model = f.create(), empty = model.getSnapshot().readReceipts;
    await ready(model); model.setDraft('Keep this draft');
    assert.deepEqual(plain(model.getSnapshot().readReceipts), {});
    assert.equal(model.getSnapshot().readReceipts, empty, 'an unread batch keeps the same list extraData');
    read = true; model.invalidate(); await until(() => !!model.getSnapshot().readReceipts[own.id]);
    assert.equal(model.getSnapshot().readReceipts[own.id].read_at, TIME);
    assert.equal(model.getSnapshot().draft, 'Keep this draft');
    assert.equal(model.getSnapshot().messages.length, 2);
    await until(() => !model.getSnapshot().loading);
    await model.refresh(); assert.equal(calls, 2, 'confirmed immutable receipts need no further query');
    model.setActive(false);
  });
  await test('receipt refresh batches all loaded outgoing history, including pages older than newest fetch', async () => {
    const f = fixture(); const all = Array.from({ length: 65 }, (_, i) => row(65-i, { sender_id: A }));
    f.state.page = { items: all.slice(0,30), hasMore: true, nextCursor: '36' };
    const batches = []; let read = false;
    f.deps.loadReadReceipts = async (_a, _c, ids) => { batches.push(plain(ids)); return ids.map(id => ({ message_id: id, is_read: read, read_at: read ? TIME : null })); };
    const model = f.create(); await ready(model);
    f.state.page = { items: all.slice(30), hasMore: false, nextCursor: null }; await model.loadOlder();
    assert.ok(batches.every(ids => ids.length <= 50));
    read = true; f.state.page = { items: all.slice(0,30), hasMore: true, nextCursor: '36' }; await model.refresh();
    assert.equal(Object.keys(model.getSnapshot().readReceipts).length, 65);
    assert.equal(model.getSnapshot().messages.length, 65); model.setActive(false);
  });
  await test('receipt failures preserve history and known receipts; reconnect retries without inventing reads', async () => {
    const f = fixture(); const first = row(1, { sender_id: A }), second = row(2, { sender_id: A }); let fail = false;
    f.state.page = { items: [first], hasMore: false, nextCursor: null };
    f.deps.loadReadReceipts = async (_a, _c, ids) => {
      if (fail) throw Error('offline');
      return ids.map(id => ({ message_id: id, is_read: true, read_at: id === first.id ? null : TIME }));
    };
    const model = f.create(); await ready(model);
    fail = true; f.state.page.items = [second, first]; await model.refresh();
    assert.equal(model.getSnapshot().messages.length, 2);
    assert.equal(model.getSnapshot().readReceipts[first.id].read_at, null);
    assert.equal(model.getSnapshot().readReceipts[second.id], undefined);
    assert.ok(model.getSnapshot().receiptError);
    fail = false; await model.refresh();
    assert.equal(model.getSnapshot().readReceipts[second.id].read_at, TIME);
    assert.equal(model.getSnapshot().receiptError, ''); model.setActive(false);
  });
  await test('a late receipt response after blur cannot populate another account or focus', async () => {
    const f = fixture(), delayed = defer(), own = row(1, { sender_id: A });
    f.state.page.items = [own]; f.deps.loadReadReceipts = () => delayed.promise;
    const old = f.create(); old.setActive(true); await until(() => old.getSnapshot().messages.length === 1);
    old.setActive(false);
    f.deps.loadReadReceipts = async () => []; const next = f.create(B); await ready(next);
    delayed.resolve([{ message_id: own.id, is_read: true, read_at: TIME }]); await tick();
    assert.deepEqual(plain(old.getSnapshot().readReceipts), {});
    assert.deepEqual(plain(next.getSnapshot().readReceipts), {}); next.setActive(false);
  });
  await test('immediate send confirmation queries the new row even if the peer read before refresh', async () => {
    const f = fixture();
    f.deps.loadReadReceipts = async (_a, _c, ids) => ids.map(id => ({ message_id: id, is_read: true, read_at: TIME }));
    const model = f.create(); await ready(model); model.setDraft('Already read'); await model.send();
    await until(() => !!model.getSnapshot().readReceipts[model.getSnapshot().messages[0].id]);
    assert.equal(model.getSnapshot().readReceipts[model.getSnapshot().messages[0].id].read_at, TIME);
    assert.equal(model.getSnapshot().pending, null); model.setActive(false);
  });
  await test('loads real rows but marks only an observed incoming message while active', async () => {
    const { create, state } = fixture();
    state.page = { items: [row(3, { sender_id: A }), row(2), row(1)], hasMore: false, nextCursor: null };
    const model = create(); await ready(model);
    assert.equal(model.getSnapshot().messages.length, 3); assert.equal(state.reads.length, 0);
    await model.observe('999'); await model.observe('3'); assert.equal(state.reads.length, 0);
    await model.observe('2'); assert.deepEqual(state.reads, ['2']);
    model.setActive(false); await model.observe('1'); assert.deepEqual(state.reads, ['2']);
  });

  await test('late loads and errors from a blurred thread cannot replace the next account/thread snapshot', async () => {
    const f = fixture(), pending = defer();
    f.deps.loadPage = () => pending.promise;
    const old = f.create(); old.setActive(true); await tick(); old.setActive(false);
    f.deps.loadPage = async () => ({ items: [row(5, { conversation_id: OTHER, sender_id: A })], hasMore: false, nextCursor: null });
    const next = f.create(B, OTHER); await ready(next);
    pending.resolve({ items: [row(9)], hasMore: false, nextCursor: null }); await tick();
    assert.equal(old.getSnapshot().messages.length, 0);
    assert.equal(next.getSnapshot().messages[0].conversation_id, OTHER);
    assert.equal(f.state.reads.length, 0);
    next.setActive(false);
  });

  await test('delayed initial draft restoration retries after a fast blur/refocus instead of staying disabled', async () => {
    const f = fixture(), pending = defer(); let first = true;
    f.deps.storage.getItem = async () => {
      if (first) { first = false; return pending.promise; }
      return JSON.stringify({ version: 1, draft: 'Recovered draft', pending: null });
    };
    const model = f.create(); model.setActive(true); await tick(); model.setActive(false); model.setActive(true); await tick();
    pending.resolve(JSON.stringify({ version: 1, draft: 'Recovered draft', pending: null }));
    await until(() => model.getSnapshot().restored && !model.getSnapshot().loading);
    assert.equal(model.getSnapshot().draft, 'Recovered draft'); model.setActive(false);
  });

  await test('a draft edit publishes once, and storage failures and recovery still surface', async () => {
    const f = fixture(), model = f.create(); await ready(model);
    let updates = 0;
    model.subscribe(() => ++updates);
    model.setDraft('Hello'); await tick();
    assert.equal(updates, 1);
    assert.equal(JSON.parse([...f.data.values()][0]).draft, 'Hello');
    f.state.failStorage = true; model.setDraft('Hello!'); await tick();
    assert.ok(model.getSnapshot().storageError);
    f.state.failStorage = false; model.setDraft('Hello!!'); await tick();
    assert.equal(model.getSnapshot().storageError, '');
    model.setActive(false);
  });

  await test('draft writes survive immediate navigation and remain scoped to backend, account and conversation', async () => {
    const f = fixture(), old = f.create(); await ready(old);
    old.setDraft('Unfinished text'); old.setActive(false);
    const same = f.create(); await ready(same); assert.equal(same.getSnapshot().draft, 'Unfinished text');
    const account = f.create(B), chat = f.create(A, OTHER); await ready(account); await ready(chat);
    assert.equal(account.getSnapshot().draft, ''); assert.equal(chat.getSnapshot().draft, '');
    f.deps.namespace = 'different-backend'; const backend = f.create(); await ready(backend); assert.equal(backend.getSnapshot().draft, '');
    [same, account, chat, backend].forEach(model => model.setActive(false));
  });

  await test('refresh never overwrites an edited draft with its older persisted copy', async () => {
    const f = fixture(), pending = defer(), model = f.create(); await ready(model);
    f.deps.storage.setItem = async (key, value) => { await pending.promise; f.data.set(key, value); };
    model.setDraft('Latest edit'); await model.refresh();
    assert.equal(model.getSnapshot().draft, 'Latest edit'); pending.resolve(); await tick(); model.setActive(false);
  });

  await test('ambiguous send freezes durable body/UUID, blocks double taps and retries after navigation with the same identity', async () => {
    const f = fixture(), response = defer();
    f.deps.send = async (_user, input) => {
      f.state.calls.push(plain(input));
      assert.equal(JSON.parse([...f.data.values()][0]).pending.clientMessageId, input.clientMessageId);
      return response.promise;
    };
    const model = f.create(); await ready(model); model.setDraft('  My message\n');
    const sending = model.send(); void model.send(); await until(() => f.state.calls.length === 1);
    model.setDraft('Changed text'); assert.equal(model.getSnapshot().pending.body, 'My message');
    model.setActive(false); response.reject(Error('Lost response')); await sending;
    assert.equal(model.getSnapshot().sending, false);
    const original = f.state.calls[0], next = f.create(); await ready(next);
    assert.equal(next.getSnapshot().pending.clientMessageId, original.clientMessageId);
    assert.equal(f.state.uuids, 1);
    f.deps.send = async (user, input) => { f.state.calls.push(plain(input)); return row(7, { sender_id: user, client_message_id: input.clientMessageId, body: input.body }); };
    await next.send(); assert.deepEqual(f.state.calls[1], original);
    assert.equal(next.getSnapshot().messages[0].sequence, '7'); assert.equal(next.getSnapshot().pending, null);
    assert.equal(JSON.parse([...f.data.values()][0]).pending, null); next.setActive(false);
  });

  await test('storage failure prevents dispatch and keeps the same retry ID for recovery', async () => {
    const f = fixture(), model = f.create(); await ready(model); model.setDraft('Keep me');
    f.state.failStorage = true; await model.send();
    assert.equal(f.state.calls.length, 0); assert.ok(model.getSnapshot().storageError);
    const id = model.getSnapshot().pending.clientMessageId;
    f.state.failStorage = false; await model.send();
    assert.equal(f.state.calls[0].clientMessageId, id); assert.equal(f.state.uuids, 1); model.setActive(false);
  });

  await test('leaving while durable submission is being saved prevents a new offscreen dispatch', async () => {
    const f = fixture(), pending = defer(), model = f.create(); await ready(model); model.setDraft('Wait');
    let saving = false;
    f.deps.storage.setItem = async (key, value) => { if (JSON.parse(value).pending) { saving = true; await pending.promise; } f.data.set(key, value); };
    const sending = model.send(); await until(() => saving); model.setActive(false); pending.resolve(); await sending;
    assert.equal(f.state.calls.length, 0); assert.equal(model.getSnapshot().sending, false);
    const id = model.getSnapshot().pending.clientMessageId;
    await ready(model); await model.send(); assert.equal(f.state.calls[0].clientMessageId, id); model.setActive(false);
  });

  await test('late confirmation from an old screen cannot erase the newer screen draft', async () => {
    const f = fixture(), pending = defer(), old = f.create(); await ready(old); old.setDraft('First');
    let firstInput;
    f.deps.send = async (_user, input) => { firstInput = input; return pending.promise; };
    const sending = old.send(); await until(() => firstInput); old.setActive(false);
    const next = f.create(); await ready(next);
    const confirmed = row(1, { sender_id: A, client_message_id: firstInput.clientMessageId, body: firstInput.body });
    f.deps.send = async () => confirmed; await next.send(); next.setDraft('New unsent draft'); await tick();
    pending.resolve(confirmed); await sending;
    assert.equal(next.getSnapshot().draft, 'New unsent draft');
    assert.equal(JSON.parse([...f.data.values()][0]).draft, 'New unsent draft'); next.setActive(false);
  });

  await test('refresh reconciles a persisted send whose response was lost without resending', async () => {
    const f = fixture(), model = f.create(); await ready(model); model.setDraft('Persisted');
    f.deps.send = async (_user, input) => { f.state.calls.push(input); throw Error('Lost response'); };
    await model.send(); const submitted = f.state.calls[0];
    f.state.page = { items: [row(1, { sender_id: A, client_message_id: submitted.clientMessageId, body: submitted.body })], hasMore: false, nextCursor: null };
    await model.refresh(); assert.equal(model.getSnapshot().pending, null); assert.equal(model.getSnapshot().draft, '');
    assert.equal(f.state.calls.length, 1); model.setActive(false);
  });

  await test('refresh fills incoming history gaps even after a much newer own send', async () => {
    const f = fixture(), model = f.create();
    f.state.page = { items: Array.from({ length: 10 }, (_, i) => row(10 - i)), hasMore: false, nextCursor: null };
    await ready(model);
    f.deps.send = async (user, input) => row(60, { sender_id: user, client_message_id: input.clientMessageId, body: input.body });
    model.setDraft('My reply'); await model.send();
    const pages = [];
    f.deps.loadPage = async (_user, _chat, options) => {
      pages.push(options?.beforeSequence ?? null);
      if (!options?.beforeSequence) return { items: [model.getSnapshot().messages[0], ...Array.from({ length: 29 }, (_, i) => row(59 - i))], hasMore: true, nextCursor: '31' };
      return { items: Array.from({ length: 30 }, (_, i) => row(30 - i)), hasMore: true, nextCursor: '1' };
    };
    await model.refresh(); assert.deepEqual(pages, [null, '31']);
    assert.equal(model.getSnapshot().messages.length, 60);
    assert.equal(model.getSnapshot().messages[59].sequence, '1');
    assert.equal(model.getSnapshot().hasMore, false); model.setActive(false);
  });

  await test('older pagination survives refresh, deduplicates overlap and retries without losing its cursor', async () => {
    const f = fixture(), model = f.create();
    f.state.page = { items: [row(4), row(3)], hasMore: true, nextCursor: '3' }; await ready(model);
    f.deps.loadPage = async (_user, _chat, options) => options?.beforeSequence
      ? { items: [row(2)], hasMore: true, nextCursor: '2' } : { items: [row(5), row(4)], hasMore: true, nextCursor: '4' };
    await model.loadOlder(); await model.refresh();
    assert.deepEqual(plain(model.getSnapshot().messages.map(item => item.sequence)), ['5', '4', '3', '2']);
    f.deps.loadPage = async (_user, _chat, options) => { assert.equal(options.beforeSequence, '2'); throw Error('offline'); };
    await model.loadOlder(); assert.equal(model.getSnapshot().messages.length, 4); assert.equal(model.getSnapshot().hasMore, true);
    f.deps.loadPage = async (_user, _chat, options) => { assert.equal(options.beforeSequence, '2'); return { items: [row(1)], hasMore: false, nextCursor: null }; };
    await model.loadOlder(); assert.equal(model.getSnapshot().messages.length, 5); assert.equal(model.getSnapshot().hasMore, false); model.setActive(false);
  });

  await test('new visible read cursor queues behind an in-flight read and same-row failures retry after resume', async () => {
    const f = fixture(), pending = defer(), model = f.create();
    f.state.page = { items: [row(2), row(1)], hasMore: false, nextCursor: null }; await ready(model);
    f.deps.markRead = async (_user, _chat, sequence) => { f.state.reads.push(sequence); return sequence === '1' ? pending.promise : sequence; };
    const first = model.observe('1'); await model.observe('2'); assert.deepEqual(f.state.reads, ['1']);
    pending.resolve('1'); await first; await until(() => f.state.reads.length === 2); assert.deepEqual(f.state.reads, ['1', '2']);
    const fresh = f.create(); await ready(fresh); f.deps.markRead = async () => { throw Error('offline'); };
    await fresh.observe('2'); assert.ok(fresh.getSnapshot().readError); fresh.setActive(false);
    f.deps.markRead = async (_user, _chat, sequence) => { f.state.reads.push(sequence); return sequence; };
    await ready(fresh); await fresh.observe('2'); assert.equal(fresh.getSnapshot().readError, '');
    [model, fresh].forEach(item => item.setActive(false));
  });

  await test('closed conversations prohibit new sends, permit exact retries, and invalid legacy routes are rejected', async () => {
    const f = fixture(), model = f.create(); await ready(model); model.setDraft('Saved');
    f.deps.send = async () => { throw Error('offline'); }; await model.send();
    f.state.summary = { ...summary, status: 'closed' }; await model.refresh();
    const pending = model.getSnapshot().pending;
    f.deps.send = async (_user, input) => { f.state.calls.push(input); return row(1, { sender_id: A, client_message_id: input.clientMessageId, body: input.body }); };
    await model.send(); assert.equal(f.state.calls[0].clientMessageId, pending.clientMessageId);
    model.setDraft('New closed message'); await model.send(); assert.equal(f.state.calls.length, 1);
    assert.equal(isConversationId('marcus'), false); assert.equal(isConversationId('new'), false); assert.equal(isConversationId(C), true);
    model.setActive(false);
  });

  await test('authorization loss clears previously loaded conversation data', async () => {
    const f = fixture(), model = f.create(); f.state.page = { items: [row(1)], hasMore: false, nextCursor: null }; await ready(model);
    f.deps.loadSummary = async () => { throw Object.assign(Error('denied'), { code: '42501' }); };
    await model.refresh(); assert.equal(model.getSnapshot().summary, null); assert.equal(model.getSnapshot().messages.length, 0); model.setActive(false);
  });

  await test('realtime invalidation ignores inactive threads and queues one catch-up after initial loading', async () => {
    const f = fixture(), calls = [];
    f.deps.loadPage = () => { const pending = defer(); calls.push(pending); return pending.promise; };
    const model = f.create(); model.invalidate();
    assert.equal(calls.length, 0);
    model.setActive(true);
    model.invalidate(); model.invalidate(); model.invalidate();
    assert.equal(calls.length, 1);
    calls[0].resolve({ items: [row(1)], hasMore: false, nextCursor: null });
    await until(() => calls.length === 2);
    assert.equal(model.getSnapshot().loading, true);
    calls[1].resolve({ items: [row(2), row(1)], hasMore: false, nextCursor: null });
    await until(() => !model.getSnapshot().loading);
    await tick();
    assert.deepEqual(plain(model.getSnapshot().messages.map(item => item.sequence)), ['2', '1']);
    assert.equal(calls.length, 2, 'A completed refresh must not invalidate itself');
    model.setActive(false);
  });

  await test('idle realtime refresh preserves drafts and manual taps do not queue follow-up work', async () => {
    const f = fixture(), model = f.create(); await ready(model);
    model.setDraft('Still composing');
    const pending = defer(); let loads = 0;
    f.deps.loadPage = () => { loads++; return pending.promise; };
    model.invalidate();
    await model.refresh(); await model.loadOlder();
    assert.equal(loads, 1);
    pending.resolve({ items: [row(1)], hasMore: false, nextCursor: null });
    await until(() => !model.getSnapshot().loading);
    assert.equal(loads, 1);
    assert.equal(model.getSnapshot().draft, 'Still composing');
    assert.equal(model.getSnapshot().pending, null);
    model.setActive(false);
  });

  await test('events during pagination catch up missing incoming pages while preserving loaded history and pending sends', async () => {
    const f = fixture(), model = f.create();
    f.state.page = { items: [row(4), row(3)], hasMore: true, nextCursor: '3' };
    await ready(model); model.setDraft('Keep this retry');
    f.deps.send = async () => { throw Error('Lost reply'); };
    await model.send();
    const saved = plain(model.getSnapshot().pending), calls = [];
    f.deps.loadPage = (_user, _chat, options) => {
      const pending = defer(); calls.push({ before: options?.beforeSequence ?? null, ...pending }); return pending.promise;
    };
    const older = model.loadOlder(); model.invalidate(); model.invalidate();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].before, '3');
    calls[0].resolve({ items: [row(2), row(1)], hasMore: false, nextCursor: null });
    await older;
    assert.equal(calls.length, 2);
    assert.equal(calls[1].before, null);
    calls[1].resolve({ items: [row(8), row(7)], hasMore: true, nextCursor: '7' });
    await until(() => calls.length === 3);
    assert.equal(calls[2].before, '7');
    calls[2].resolve({ items: [row(6), row(5), row(4)], hasMore: true, nextCursor: '4' });
    await until(() => !model.getSnapshot().loading);
    assert.deepEqual(plain(model.getSnapshot().messages.map(item => item.sequence)), ['8', '7', '6', '5', '4', '3', '2', '1']);
    assert.equal(model.getSnapshot().hasMore, false);
    assert.equal(model.getSnapshot().draft, 'Keep this retry');
    assert.deepEqual(plain(model.getSnapshot().pending), saved);
    assert.equal(calls.length, 3);
    model.setActive(false);
  });

  await test('a queued realtime catch-up runs after failed pagination once and keeps its retry boundary', async () => {
    const f = fixture(), model = f.create();
    f.state.page = { items: [row(3)], hasMore: true, nextCursor: '3' }; await ready(model);
    const calls = [];
    f.deps.loadPage = (_user, _chat, options) => {
      const pending = defer(); calls.push({ before: options?.beforeSequence ?? null, ...pending }); return pending.promise;
    };
    const older = model.loadOlder(); model.invalidate(); model.invalidate();
    calls[0].reject(Error('Offline page'));
    await older;
    assert.equal(calls.length, 2);
    assert.equal(calls[1].before, null);
    calls[1].reject(Error('Still offline'));
    await until(() => !model.getSnapshot().loading);
    await tick();
    assert.equal(calls.length, 2, 'Errors cannot create an unbounded automatic retry loop');
    assert.equal(model.getSnapshot().messages[0].sequence, '3');
    assert.equal(model.getSnapshot().hasMore, true);
    assert.ok(model.getSnapshot().error);
    const retry = model.loadOlder(); assert.equal(calls[2].before, '3');
    calls[2].resolve({ items: [row(2), row(1)], hasMore: false, nextCursor: null });
    await retry; assert.equal(model.getSnapshot().messages.length, 3);
    model.setActive(false);
  });

  await test('blur clears queued invalidations and stale responses cannot consume current-focus catch-up', async () => {
    const f = fixture(), calls = [];
    f.deps.loadPage = () => { const pending = defer(); calls.push(pending); return pending.promise; };
    const model = f.create(); model.setActive(true); model.invalidate();
    model.setActive(false); model.invalidate();
    calls[0].resolve({ items: [row(1)], hasMore: false, nextCursor: null });
    await tick(); assert.equal(calls.length, 1);
    assert.equal(model.getSnapshot().messages.length, 0);
    model.setActive(true); model.invalidate();
    model.setActive(false); model.setActive(true); model.invalidate();
    calls[1].reject(Error('Stale visit'));
    await tick(); assert.equal(calls.length, 3); assert.equal(model.getSnapshot().loading, true);
    calls[2].resolve({ items: [row(2)], hasMore: false, nextCursor: null });
    await until(() => calls.length === 4);
    calls[3].resolve({ items: [row(3), row(2)], hasMore: false, nextCursor: null });
    await until(() => !model.getSnapshot().loading);
    assert.deepEqual(plain(model.getSnapshot().messages.map(item => item.sequence)), ['3', '2']);
    assert.equal(model.getSnapshot().error, '');
    assert.equal(calls.length, 4);
    model.setActive(false);
  });

  await test('repeated event refreshes deduplicate messages and reconcile a confirmed pending send once', async () => {
    const f = fixture(), model = f.create(); await ready(model); model.setDraft('Already saved remotely');
    f.deps.send = async (_user, input) => { f.state.calls.push(input); throw Error('Lost response'); };
    await model.send();
    const pending = model.getSnapshot().pending;
    const confirmed = row(1, { sender_id: A, client_message_id: pending.clientMessageId, body: pending.body });
    f.state.page = { items: [row(2), confirmed], hasMore: false, nextCursor: null };
    model.invalidate(); model.invalidate(); model.invalidate();
    await until(() => !model.getSnapshot().loading);
    assert.equal(model.getSnapshot().messages.length, 2);
    assert.equal(model.getSnapshot().pending, null);
    assert.equal(model.getSnapshot().draft, '');
    assert.equal(f.state.calls.length, 1, 'Invalidation only reconciles and cannot dispatch another send');
    model.invalidate();
    await until(() => !model.getSnapshot().loading);
    assert.equal(model.getSnapshot().messages.length, 2);
    assert.equal(JSON.parse([...f.data.values()][0]).pending, null);
    model.setActive(false);
  });
  console.log(`Message thread: ${count} checks passed.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
