/* global __dirname */
// Exercise the real typed client with deterministic Auth/PostgREST doubles. No network or database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const ts = require(root + '/node_modules/typescript');
const compiled = ts.transpileModule(fs.readFileSync(root + '/src/lib/messages.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const A = 'a0000000-0000-4000-8000-000000000001';
const B = 'b0000000-0000-4000-8000-000000000002';
const CHAT = '30000000-0000-4000-8000-000000000003';
const OTHER_CHAT = '30000000-0000-4000-8000-000000000004';
const REQUEST = '40000000-0000-4000-8000-000000000004';
const CLIENT = '50000000-0000-4000-8000-000000000005';
const MESSAGE = '60000000-0000-4000-8000-000000000006';
const EARLIER_MESSAGE = '60000000-0000-4000-8000-000000000005';
const TIME = '2026-09-26T12:34:56.123456+00:00';
const EARLIER_TIME = '2026-09-26T12:34:56.123455+00:00';
const HUGE = '9007199254740993';
const MAX = '9223372036854775807';
const plain = value => JSON.parse(JSON.stringify(value));
const session = (id = A, token = 'initial-access-token') => ({ user: { id }, access_token: token });
const summary = (overrides = {}) => ({
  id: CHAT, type: 'direct', status: 'active', other_profile_id: B, other_display_name: null,
  last_message_body: null, last_message_at: null, last_activity_at: TIME,
  last_message_sequence: '0', last_read_sequence: '0', unread_count: 0, created_at: TIME,
  ...overrides,
});
const groupSummary = (overrides = {}) => ({
  id: OTHER_CHAT, type: 'group', status: 'active', other_profile_id: null, other_display_name: null,
  group_title: 'CMPT 125 Study Group', group_course_id: REQUEST, group_course_code: 'CMPT 125',
  active_member_count: 3, my_role: 'member', my_membership_status: 'active',
  my_membership_period: 1, management_revision: '0', can_send: true,
  last_message_body: null, last_message_at: null, last_activity_at: TIME,
  last_message_sequence: '0', last_read_sequence: '0', unread_count: 0, created_at: TIME,
  ...overrides,
});
const message = (overrides = {}) => ({
  id: MESSAGE, conversation_id: CHAT, sender_id: A, sender_display_name: 'Student A', client_message_id: CLIENT,
  sequence: HUGE, body: 'Hello', created_at: TIME, ...overrides,
});
let checks = 0;
async function test(name, run) {
  await run();
  checks += 1;
  console.log('PASS ' + name);
}
function client(initialResponse = null) {
  const state = {
    session: session(), authCalls: 0, calls: [], response: initialResponse,
    authError: null, rpcError: null, onSession: null, onRpc: null, onExecute: null,
  };
  const supabase = {
    auth: { getSession: async () => {
      state.authCalls += 1;
      if (state.onSession) await state.onSession(state);
      return { data: { session: state.session }, error: state.authError };
    } },
    from: name => {
      const args = { filters: {} };
      return {
        select(fields) { args.fields = fields; return this; },
        eq(field, value) { args.filters[field] = value; return this; },
        limit(count) { args.limit = count; return this; },
        async setHeader(header, value) {
          const call = { name, args, header, value };
          state.calls.push(call);
          return state.onExecute(call, state);
        },
      };
    },
    rpc: (name, args) => {
      if (state.onRpc) state.onRpc(state);
      return { setHeader: async (header, value) => {
        const call = { name, args: plain(args), header, value };
        state.calls.push(call);
        if (state.onExecute) return state.onExecute(call, state);
        return { data: state.response, error: state.rpcError };
      } };
    },
  };
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, Error,
    require: name => {
      assert.equal(name, './supabase');
      return { supabase };
    },
  }, { filename: 'messages.ts' });
  return { api: exports, state };
}
const codeIs = code => error => error.code === code;

(async () => {
  const pair = { conversation_id: CHAT, user_low_id: A, user_high_id: B };
  const sent = { conversation_id: CHAT, sender_id: A };
  await test('classmate lookup checks only the exact pair and the caller\'s saved outbound, without loading history', async () => {
    const { api, state } = client();
    const find = () => api.findSentClassmateConversation(A.toUpperCase(), B.toUpperCase());
    for (const bad of [A, 'bad']) await assert.rejects(api.findSentClassmateConversation(A, bad), codeIs('INVALID_INPUT'));
    assert.equal(state.calls.length, 0);
    state.onExecute = () => ({ data: [], error: null });
    assert.equal(await find(), null);
    assert.equal(state.calls.length, 1);
    assert.deepEqual(state.calls[0], {
      name: 'direct_conversation_pairs', header: 'Authorization', value: 'Bearer initial-access-token',
      args: { fields: 'conversation_id,user_low_id,user_high_id', filters: { user_low_id: A, user_high_id: B }, limit: 2 },
    });
    const messages = [];
    state.onExecute = ({ name }) => ({ data: name === 'messages' ? messages : [pair], error: null });
    assert.equal(await find(), null);
    assert.deepEqual(state.calls[2], {
      name: 'messages', header: 'Authorization', value: 'Bearer initial-access-token',
      args: { fields: 'conversation_id,sender_id', filters: sent, limit: 1 },
    });
    messages.push(sent);
    assert.equal(await find(), CHAT);
    state.session = session(B);
    messages[0] = { conversation_id: CHAT, sender_id: B };
    assert.equal(await api.findSentClassmateConversation(B, A), CHAT);
    assert.deepEqual(state.calls.at(-2).args.filters, { user_low_id: A, user_high_id: B });
    assert.deepEqual(state.calls.at(-1).args.filters, messages[0]);
  });
  await test('classmate lookup uses the current token for each read after a same-account refresh', async () => {
    for (const clientId of [undefined, CLIENT]) {
      const { api, state } = client();
      state.onExecute = ({ name }) => {
        if (name === 'direct_conversation_pairs') {
          state.session = session(A, 'refreshed-token');
          return { data: [pair], error: null };
        }
        return { data: [{ ...sent, client_message_id: clientId }], error: null };
      };
      assert.equal(await api.findSentClassmateConversation(A, B, clientId), CHAT);
      assert.deepEqual(state.calls.map(call => [call.name, call.value]), [
        ['direct_conversation_pairs', 'Bearer initial-access-token'],
        ['messages', 'Bearer refreshed-token'],
      ]);
    }
  });
  await test('a pending introduction requires its exact outbound message ID in the same conversation', async () => {
    const { api, state } = client();
    const find = () => api.findSentClassmateConversation(A, B, CLIENT);
    for (const bad of ['', null, 'bad']) {
      await assert.rejects(api.findSentClassmateConversation(A, B, bad), codeIs('INVALID_INPUT'));
    }
    assert.equal(state.calls.length, 0);
    const receipt = { ...sent, client_message_id: CLIENT };
    const messages = [];
    state.onExecute = ({ name }) => ({ data: name === 'messages' ? messages : [pair], error: null });
    assert.equal(await find(), null);
    assert.deepEqual(state.calls.at(-1), {
      name: 'messages', header: 'Authorization', value: 'Bearer initial-access-token',
      args: { fields: 'conversation_id,sender_id,client_message_id', filters: receipt, limit: 1 },
    });
    for (const mismatch of [sent, { ...receipt, client_message_id: MESSAGE }, { ...receipt, sender_id: B },
      { ...receipt, conversation_id: OTHER_CHAT }]) {
      messages[0] = mismatch;
      await assert.rejects(find(), codeIs('INVALID_RESPONSE'));
    }
    messages[0] = receipt;
    assert.equal(await find(), CHAT);
  });
  await test('classmate lookup rejects malformed or unrelated results and never treats errors as an empty chat', async () => {
    const { api, state } = client();
    const find = () => api.findSentClassmateConversation(A, B);
    for (const data of [null, [pair, pair], [{ ...pair, user_low_id: CLIENT }], [{ ...pair, conversation_id: 'bad' }]]) {
      state.onExecute = () => ({ data, error: null });
      await assert.rejects(find(), codeIs('INVALID_RESPONSE'));
    }
    for (const data of [null, [sent, sent], [{ ...sent, sender_id: B }], [{ ...sent, conversation_id: OTHER_CHAT }]]) {
      state.onExecute = ({ name }) => ({ data: name === 'messages' ? data : [pair], error: null });
      await assert.rejects(find(), codeIs('INVALID_RESPONSE'));
    }
    for (const table of ['direct_conversation_pairs', 'messages']) {
      state.onExecute = ({ name }) => name === table ? { data: [], error: { code: '42501' } } : { data: [pair], error: null };
      await assert.rejects(find(), codeIs('42501'));
    }
  });
  await test('classmate lookup stops at an account switch on either read, including failed reads', async () => {
    for (const table of ['direct_conversation_pairs', 'messages']) {
      for (const fail of [false, true]) {
        const { api, state } = client();
        state.onExecute = ({ name }) => {
          if (name === table) {
            state.session = session(B);
            if (fail) throw new Error('offline');
          }
          return { data: name === 'messages' ? [sent] : [pair], error: null };
        };
        await assert.rejects(api.findSentClassmateConversation(A, B), codeIs('ACCOUNT_CHANGED'));
        assert.equal(state.calls.length, table === 'messages' ? 2 : 1);
      }
    }
  });
  await test('direct block flags survive summary and inbox parsing, malformed states fail closed', async () => {
    const { api, state } = client(summary({ interaction_blocked: true, blocked_by_me: true, can_open_peer_profile: false, is_request_chat: true }));
    const direct = await api.loadConversationSummary(A, CHAT);
    assert.equal(direct.interaction_blocked, true);
    assert.equal(direct.can_open_peer_profile, false);
    assert.equal(direct.is_request_chat, true);
    state.response = [summary({ interaction_blocked: true, blocked_by_me: false })];
    assert.equal((await api.loadConversationPage(A)).items[0].interaction_blocked, true);
    for (const flags of [{ interaction_blocked: 'true' }, { blocked_by_me: null }, { blocked_by_me: true }, { interaction_blocked: false, blocked_by_me: true }, { can_open_peer_profile: 'true' }, { is_request_chat: 'true' }]) {
      state.response = summary(flags);
      await assert.rejects(api.loadConversationSummary(A, CHAT), codeIs('INVALID_RESPONSE'));
    }
  });
  await test('bounded receipt RPC validates exact IDs, booleans and optional first-read timestamps', async () => {
    const { api, state } = client([{ message_id: MESSAGE, is_read: true, read_at: TIME }]);
    assert.deepEqual(plain(await api.loadMessageReadReceipts(A, CHAT, [MESSAGE])), state.response);
    assert.equal(state.calls[0].name, 'get_message_read_receipts');
    assert.deepEqual(state.calls[0].args, { p_conversation_id: CHAT, p_message_ids: [MESSAGE] });
    state.response[0].read_at = null;
    assert.equal((await api.loadMessageReadReceipts(A, CHAT, [MESSAGE]))[0].is_read, true);
    for (const response of [[], [state.response[0], state.response[0]], [{ message_id: CLIENT, is_read: true, read_at: TIME }],
      [{ message_id: MESSAGE, is_read: false, read_at: TIME }], [{ message_id: MESSAGE, is_read: true, read_at: 'bad' }],
      [{ message_id: MESSAGE, is_read: 'true', read_at: null }]]) {
      state.response = response; await assert.rejects(api.loadMessageReadReceipts(A, CHAT, [MESSAGE]), codeIs('INVALID_RESPONSE'));
    }
    const before = state.calls.length;
    for (const ids of [[], [MESSAGE,MESSAGE], Array(51).fill(MESSAGE), ['bad']]) {
      await assert.rejects(api.loadMessageReadReceipts(A, CHAT, ids), codeIs('INVALID_INPUT'));
    }
    assert.equal(state.calls.length, before);
  });
  await test('receipt batches allow reordered results but require each requested ID exactly once', async () => {
    const first = { message_id: MESSAGE, is_read: true, read_at: TIME };
    const second = { message_id: EARLIER_MESSAGE, is_read: false, read_at: null };
    const { api, state } = client([second, first]);
    const load = () => api.loadMessageReadReceipts(A, CHAT, [MESSAGE, EARLIER_MESSAGE]);
    assert.deepEqual(plain(await load()), [second, first]);
    for (const response of [[first], [first, first], [second, { ...first, message_id: CLIENT }]]) {
      state.response = response;
      await assert.rejects(load(), codeIs('INVALID_RESPONSE'));
    }
  });
  await test('receipt results cannot cross an account switch during the RPC', async () => {
    const { api, state } = client([{ message_id: MESSAGE, is_read: true, read_at: TIME }]);
    state.onExecute = async () => { state.session = session(B); return { data: state.response, error: null }; };
    await assert.rejects(api.loadMessageReadReceipts(A, CHAT, [MESSAGE]), codeIs('ACCOUNT_CHANGED'));
  });
  await test('all RPC names, arguments and explicit authorization headers match the contract', async () => {
    const { api, state } = client(CHAT);
    assert.equal(await api.startDirectConversation(A.toUpperCase(), B.toUpperCase()), CHAT);
    assert.equal(await api.startLeaderboardConversation(A.toUpperCase(), B.toUpperCase()), CHAT);
    assert.equal(await api.openRequestConversation(A, REQUEST, 7), CHAT);
    state.response = summary();
    assert.deepEqual(plain(await api.loadConversationSummary(A, CHAT)), summary());
    state.response = [];
    await api.loadConversationPage(A);
    await api.loadMessagePage(A, CHAT);
    state.response = message();
    assert.deepEqual(plain(await api.sendMessage(A, { conversationId: CHAT, clientMessageId: CLIENT, body: 'Hello' })), message());
    state.response = HUGE;
    assert.equal(await api.markConversationRead(A, CHAT, HUGE), HUGE);
    assert.deepEqual(state.calls.map(({ name, args }) => ({ name, args })), [
      { name: 'start_direct_conversation', args: { p_other_profile_id: B } },
      { name: 'start_leaderboard_conversation', args: { p_profile_id: B } },
      { name: 'open_request_conversation', args: { p_request_id: REQUEST, p_offer_round: 7 } },
      { name: 'get_conversation_summary', args: { p_conversation_id: CHAT } },
      { name: 'get_my_conversation_summaries', args: { p_limit: 20, p_before_activity_at: null, p_before_id: null } },
      { name: 'get_conversation_messages', args: { p_conversation_id: CHAT, p_before_sequence: null, p_limit: 30 } },
      { name: 'send_conversation_message', args: { p_conversation_id: CHAT, p_client_message_id: CLIENT, p_body: 'Hello' } },
      { name: 'mark_conversation_read', args: { p_conversation_id: CHAT, p_through_sequence: HUGE } },
    ]);
    for (const call of state.calls) {
      assert.equal(call.header, 'Authorization');
      assert.equal(call.value, 'Bearer initial-access-token');
    }
    assert.equal(state.authCalls, state.calls.length * 2);
  });

  await test('a revoked leaderboard card cannot fall back to another chat path or navigate across accounts', async () => {
    const { api, state } = client(CHAT);
    state.rpcError = { code: '42501' };
    await assert.rejects(api.startLeaderboardConversation(A, B), codeIs('42501'));
    state.rpcError = { code: 'PGRST202' };
    await assert.rejects(api.startLeaderboardConversation(A, B), codeIs('UNCONFIRMED'));
    state.rpcError = { code: 'PT403', message: 'untrusted backend details' };
    await assert.rejects(api.startLeaderboardConversation(A, B),
      { code: 'PT403', message: 'Your Clu account is temporarily suspended.' });
    assert.deepEqual(state.calls.map(call => call.name), Array(3).fill('start_leaderboard_conversation'));
    state.rpcError = null;
    state.onExecute = async () => { state.session = session(B); return { data: CHAT, error: null }; };
    await assert.rejects(api.startLeaderboardConversation(A, B), codeIs('ACCOUNT_CHANGED'));
  });

  await test('inbox retains profile capabilities and only falls back for a missing RPC', async () => {
    const { api, state } = client([summary({ is_request_chat: true, can_open_peer_profile: false, other_profile_deleted: false })]);
    const [contact] = (await api.loadConversationPage(A)).items;
    assert.equal(contact.is_request_chat, true);
    assert.equal(contact.can_open_peer_profile, false);
    assert.equal(contact.other_profile_deleted, false);
    state.response = [summary({ is_request_chat: 'true' })];
    await assert.rejects(api.loadConversationPage(A), codeIs('INVALID_RESPONSE'));
    state.rpcError = { code: '42501' };
    await assert.rejects(api.loadConversationPage(A), codeIs('42501'));
    assert.equal(state.calls.length, 3);
    state.onExecute = ({ name }) => name === 'get_my_conversation_summaries'
      ? { error: { code: 'PGRST202' } } : { data: [summary()] };
    const [legacy] = (await api.loadConversationPage(A, { limit: 1 })).items;
    assert.equal(legacy.can_open_peer_profile, undefined);
    assert.equal(legacy.is_request_chat, undefined);
    assert.equal(state.calls.length, 5);
    assert.equal(state.calls[4].name, 'get_my_conversations');
    assert.deepEqual(state.calls[4].args, state.calls[3].args);
    assert.equal(state.authCalls, state.calls.length * 2);
  });

  await test('inbox cursor preserves timestamp precision and ID; short and empty pages end pagination', async () => {
    const { api, state } = client([
      summary({ id: OTHER_CHAT }),
      summary({ last_activity_at: EARLIER_TIME }),
    ]);
    const page = await api.loadConversationPage(A, { limit: 2 });
    assert.equal(page.hasMore, true);
    assert.deepEqual(plain(page.nextCursor), { activityAt: EARLIER_TIME, id: CHAT });
    state.response = [summary({ id: REQUEST, last_activity_at: '2026-09-26T12:34:56.123454+00:00' })];
    const last = await api.loadConversationPage(A, { limit: 2, before: page.nextCursor });
    assert.deepEqual(state.calls[1].args, { p_limit: 2, p_before_activity_at: EARLIER_TIME, p_before_id: CHAT });
    assert.equal(last.hasMore, false); assert.equal(last.nextCursor, null);
    state.response = [];
    assert.deepEqual(plain(await api.loadConversationPage(A)), { items: [], hasMore: false, nextCursor: null });
  });

  await test('message cursors above MAX_SAFE_INTEGER and up to bigint maximum stay exact strings', async () => {
    const { api, state } = client([message({ sequence: MAX }), message({ id: EARLIER_MESSAGE })]);
    const page = await api.loadMessagePage(A, CHAT, { limit: 2 });
    assert.equal(page.items[0].sequence, MAX);
    assert.equal(page.items[1].sequence, HUGE);
    assert.equal(page.nextCursor, HUGE); assert.equal(page.hasMore, true);
    state.response = [message({ sequence: '9007199254740992' })];
    const last = await api.loadMessagePage(A, CHAT, { limit: 2, beforeSequence: page.nextCursor });
    assert.equal(state.calls[1].args.p_before_sequence, HUGE);
    assert.equal(last.hasMore, false); assert.equal(last.nextCursor, null);
    state.response = MAX;
    assert.equal(await api.markConversationRead(A, CHAT, HUGE), MAX);
    assert.equal(state.calls[2].args.p_through_sequence, HUGE);
    state.response = [];
    assert.deepEqual(plain(await api.loadMessagePage(A, CHAT)), { items: [], hasMore: false, nextCursor: null });
  });

  await test('invalid identities, self-chat, rounds, page bounds and partial cursors fail before any request', async () => {
    const { api, state } = client();
    const invalidCalls = [
      () => api.startDirectConversation(A, 'legacy-student-slug'),
      () => api.startDirectConversation(A, A.toUpperCase()),
      () => api.startDirectConversation('invalid-user', B),
      () => api.startLeaderboardConversation(A, A.toUpperCase()),
      () => api.startLeaderboardConversation(A, 'anonymous'),
      () => api.openRequestConversation(A, 'invalid', 1),
      ...[0, -1, 1.5, 2147483648, NaN].map(round => () => api.openRequestConversation(A, REQUEST, round)),
      () => api.loadConversationSummary(A, 'new'),
      ...[0, -1, 51, 1.5, NaN].flatMap(limit => [
        () => api.loadConversationPage(A, { limit }), () => api.loadMessagePage(A, CHAT, { limit }),
      ]),
      () => api.loadConversationPage(A, { before: { activityAt: TIME } }),
      () => api.loadConversationPage(A, { before: { id: CHAT } }),
      () => api.loadConversationPage(A, { before: { activityAt: 'invalid', id: CHAT } }),
      () => api.sendMessage(A, { conversationId: CHAT, clientMessageId: 'invalid', body: 'Hello' }),
    ];
    for (const run of invalidCalls) await assert.rejects(run, codeIs('INVALID_INPUT'));
    assert.equal(state.calls.length, 0); assert.equal(state.authCalls, 0);
  });

  await test('sequence inputs reject numbers, overflow, zero, negatives and noncanonical decimal strings', async () => {
    const { api, state } = client();
    for (const invalid of [9007199254740993, 1, '9223372036854775808', '0', '-1', '1.5', '01', '', '1e3', ' 1', '+1']) {
      await assert.rejects(() => api.markConversationRead(A, CHAT, invalid), codeIs('INVALID_INPUT'));
      await assert.rejects(() => api.loadMessagePage(A, CHAT, { beforeSequence: invalid }), codeIs('INVALID_INPUT'));
    }
    assert.equal(state.calls.length, 0); assert.equal(state.authCalls, 0);
  });

  await test('body validation counts Unicode code points, trims once and rejects empty or oversized messages', async () => {
    const { api, state } = client();
    const emojiBody = '😀'.repeat(4000);
    state.response = message({ body: emojiBody });
    assert.equal((await api.sendMessage(A, { conversationId: CHAT, clientMessageId: CLIENT, body: '\t ' + emojiBody + '\n ' })).body, emojiBody);
    assert.equal(state.calls[0].args.p_body, emojiBody);
    for (const body of ['', ' \t\n ', '😀'.repeat(4001), 'a'.repeat(4001), null]) {
      await assert.rejects(() => api.sendMessage(A, { conversationId: CHAT, clientMessageId: CLIENT, body }), codeIs('INVALID_INPUT'));
    }
    assert.equal(state.calls.length, 1);
  });

  await test('signed-out, switched and unavailable sessions never dispatch a message request', async () => {
    const { api, state } = client();
    state.session = null;
    await assert.rejects(() => api.loadConversationSummary(A, CHAT), codeIs('ACCOUNT_CHANGED'));
    state.session = session(B);
    await assert.rejects(() => api.loadConversationSummary(A, CHAT), codeIs('ACCOUNT_CHANGED'));
    state.session = session(); state.authError = { message: 'private-auth-internals' };
    await assert.rejects(() => api.loadConversationSummary(A, CHAT), codeIs('UNCONFIRMED'));
    state.onSession = () => { throw new Error('private-auth-exception'); };
    await assert.rejects(() => api.loadConversationSummary(A, CHAT), error => error.code === 'UNCONFIRMED' && !error.message.includes('private'));
    assert.equal(state.calls.length, 0);
  });

  await test('request pins the original credential even if account changes when its builder is created', async () => {
    const { api, state } = client(summary());
    state.onRpc = () => { state.session = session(B, 'other-account-token'); };
    await assert.rejects(() => api.loadConversationSummary(A, CHAT), codeIs('ACCOUNT_CHANGED'));
    assert.equal(state.calls[0].value, 'Bearer initial-access-token');
  });

  await test('in-flight account changes suppress successful data, returned errors and thrown network errors', async () => {
    for (const outcome of ['success', 'returned-error', 'thrown-error']) {
      const { api, state } = client();
      state.onExecute = async () => {
        await Promise.resolve();
        state.session = session(B);
        if (outcome === 'thrown-error') throw new Error('private-old-account-details');
        return { data: summary(), error: outcome === 'returned-error' ? { code: '42501', message: 'private-old-account-details' } : null };
      };
      await assert.rejects(() => api.loadConversationSummary(A, CHAT), codeIs('ACCOUNT_CHANGED'));
    }
    const { api, state } = client();
    state.onExecute = () => { state.session = null; throw new Error('network'); };
    await assert.rejects(() => api.loadMessagePage(A, CHAT), codeIs('ACCOUNT_CHANGED'));
  });

  await test('refreshing the same account token preserves the response while the outgoing token stays pinned', async () => {
    const { api, state } = client();
    state.onExecute = () => {
      state.session = session(A, 'refreshed-token');
      return { data: summary(), error: null };
    };
    assert.equal((await api.loadConversationSummary(A, CHAT)).id, CHAT);
    assert.equal(state.calls[0].value, 'Bearer initial-access-token');
  });

  await test('ambiguous committed send can retry the unchanged payload and client ID without generating another message', async () => {
    const { api, state } = client();
    const input = Object.freeze({ conversationId: CHAT, clientMessageId: CLIENT, body: '  Hello\n' });
    let committed = null;
    state.onExecute = (call) => {
      if (!committed) {
        committed = { args: call.args, row: message() };
        throw new Error('Response lost after commit');
      }
      assert.deepEqual(call.args, committed.args);
      return { data: committed.row, error: null };
    };
    await assert.rejects(() => api.sendMessage(A, input), codeIs('UNCONFIRMED'));
    const retried = await api.sendMessage(A, input);
    assert.equal(retried.id, MESSAGE);
    assert.deepEqual(state.calls[0].args, state.calls[1].args);
    assert.equal(input.body, '  Hello\n');
    assert.equal(input.clientMessageId, CLIENT);
  });

  await test('RPC errors expose safe actionable messages without raw backend fields or message contents', async () => {
    const { api, state } = client();
    for (const code of ['42501', '22023', '23505', '55000', 'XX000']) {
      state.rpcError = { code, message: 'private-message-body', details: 'private-SQL', hint: 'private-hint' };
      await assert.rejects(() => api.loadConversationSummary(A, CHAT), error => {
        assert.equal(error.code, code === 'XX000' ? 'UNCONFIRMED' : code);
        assert.equal(error.details, undefined); assert.equal(error.hint, undefined);
        assert.doesNotMatch(error.message, /private/);
        assert.equal(api.messagingError(error), error.message);
        if (code === '55000') assert.equal(error.message, 'This conversation is unavailable for new messages. Refresh to check its status.');
        return true;
      });
    }
    assert.doesNotMatch(api.messagingError(new Error('private-network-error')), /private/);
  });

  await test('response projection omits private extras and supports empty, closed and removed summaries', async () => {
    const { api, state } = client();
    for (const status of ['active', 'closed', 'removed']) {
      state.response = summary({ status, peer_last_read_sequence: HUGE, internal_private_value: 'hidden' });
      assert.deepEqual(plain(await api.loadConversationSummary(A, CHAT)), summary({ status }));
    }
    state.response = message({ private_value: 'hidden' });
    assert.deepEqual(plain(await api.sendMessage(A, { conversationId: CHAT, clientMessageId: CLIENT, body: 'Hello' })), message());
  });

  await test('group summaries form a validated discriminated union with null direct counterpart fields', async () => {
    const { api, state } = client(groupSummary({ internal_member_read_state: HUGE }));
    assert.deepEqual(plain(await api.loadConversationSummary(A, OTHER_CHAT)), groupSummary());
    state.response = groupSummary({ active_member_count: 0, my_membership_status: 'left', can_send: false });
    assert.equal((await api.loadConversationSummary(A, OTHER_CHAT)).active_member_count, 0);
    for (const malformed of [
      groupSummary({ group_title: '' }), groupSummary({ group_title: ' Group ' }),
      groupSummary({ group_title: 'x'.repeat(81) }), groupSummary({ group_course_id: 'invalid' }),
      groupSummary({ group_course_code: null }), groupSummary({ active_member_count: 0 }),
      groupSummary({ my_role: 'moderator' }), groupSummary({ my_membership_status: 'invited' }),
      groupSummary({ my_membership_period: 0 }), groupSummary({ my_membership_period: '1' }),
      groupSummary({ management_revision: 0 }), groupSummary({ management_revision: '-1' }),
      groupSummary({ management_revision: '9223372036854775808' }),
      groupSummary({ can_send: 'yes' }), groupSummary({ other_profile_id: B }),
    ]) {
      state.response = malformed;
      await assert.rejects(() => api.loadConversationSummary(A, OTHER_CHAT), codeIs('INVALID_RESPONSE'));
    }
  });

  await test('malformed or mismatched summary/send responses fail closed instead of inventing fallback data', async () => {
    const { api, state } = client();
    for (const bad of [null, [], summary({ id: OTHER_CHAT }), summary({ other_profile_id: A }),
      summary({ last_message_sequence: 1 }), summary({ last_read_sequence: '01' }),
      summary({ unread_count: -1 }), summary({ type: 'channel' }), summary({ created_at: 'invalid' }),
      summary({ other_display_name: undefined })]) {
      state.response = bad;
      await assert.rejects(() => api.loadConversationSummary(A, CHAT), codeIs('INVALID_RESPONSE'));
    }
    for (const bad of [null, message({ sequence: 9007199254740993 }), message({ sequence: '0' }),
      message({ conversation_id: OTHER_CHAT }), message({ sender_id: B }),
      message({ client_message_id: REQUEST }), message({ body: 'Different payload' }),
      message({ sender_display_name: '' }), message({ sender_display_name: 7 })]) {
      state.response = bad;
      await assert.rejects(() => api.sendMessage(A, { conversationId: CHAT, clientMessageId: CLIENT, body: 'Hello' }), codeIs('INVALID_RESPONSE'));
    }
    state.response = 'invalid-id';
    await assert.rejects(() => api.startDirectConversation(A, B), codeIs('INVALID_RESPONSE'));
    await assert.rejects(() => api.startLeaderboardConversation(A, B), codeIs('INVALID_RESPONSE'));
    state.response = 9007199254740993;
    await assert.rejects(() => api.markConversationRead(A, CHAT, HUGE), codeIs('INVALID_RESPONSE'));
  });

  await test('pages reject duplicate rows, excessive results, wrong conversation and nondecreasing sequences', async () => {
    const { api, state } = client();
    for (const bad of [null, {}, [summary(), summary()], [summary(), summary({ id: OTHER_CHAT })]]) {
      state.response = bad;
      await assert.rejects(() => api.loadConversationPage(A, { limit: 1 }), codeIs('INVALID_RESPONSE'));
    }
    state.response = [summary(), summary()];
    await assert.rejects(() => api.loadConversationPage(A, { limit: 2 }), codeIs('INVALID_RESPONSE'));
    for (const bad of [[message(), message()], [message(), message({ id: EARLIER_MESSAGE, sequence: MAX })],
      [message({ conversation_id: OTHER_CHAT })], [message(), message({ id: EARLIER_MESSAGE })]]) {
      state.response = bad;
      await assert.rejects(() => api.loadMessagePage(A, CHAT, { limit: 2 }), codeIs('INVALID_RESPONSE'));
    }
    state.response = [message()];
    await assert.rejects(() => api.loadMessagePage(A, CHAT, { beforeSequence: HUGE }), codeIs('INVALID_RESPONSE'));
  });
  console.log(`Messaging client: ${checks} checks passed.`);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
