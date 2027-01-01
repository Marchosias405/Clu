/* global __dirname */
// Real typed clients with controlled transport/session boundaries.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const ts = require(path.join(root, 'node_modules/typescript'));
const compile = file => ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const A = 'a0000000-0000-4000-8000-000000000001';
const B = 'b0000000-0000-4000-8000-000000000002';
const C = 'c0000000-0000-4000-8000-000000000003';
const R = 'd0000000-0000-4000-8000-000000000004';
const M = 'e0000000-0000-4000-8000-000000000005';
const row = patch => ({ profile_id: B, display_name: 'Student', major: 'Computing Science', year_of_study: 2, campus_display_name: 'Burnaby', ...patch });
const plain = value => JSON.parse(JSON.stringify(value));
const codeIs = code => error => error.code === code;
const messagesCode = compile('src/lib/messages.ts');
const contactsCode = compile('src/lib/requestContacts.ts');
const assignmentCode = compile('src/lib/requestConversations.ts');
let checks = 0;
async function test(name, run) { await run(); checks++; console.log('PASS ' + name); }
function client(data = row()) {
  const state = { session: { user: { id: A }, access_token: 'original-token' }, sessionCalls: 0,
    data, error: null, calls: [], onRpc: null, onExecute: null, request_point_reservations: [] };
  const supabase = {
    auth: { getSession: async () => { state.sessionCalls++; return { data: { session: state.session }, error: null }; } },
    from(table) {
      const query = [table];
      state.calls.push(query);
      return {
        select(column) { query.push(column); return this; },
        eq(column, value) { query.push(column, value); return this; },
        in(column, values) { query.push(column, plain(values)); return this; },
        order(column, options) { query.push(column, options.ascending); return this; },
        limit(value) { query.push(value); return this; },
        maybeSingle() { query.push('single'); return this; },
        async setHeader(...args) {
          query.push(...args);
          if (state.onRead) return state.onRead(table);
          return { data: state[table] ?? null, error: null };
        },
      };
    },
    rpc: (name, args) => {
      state.calls.push([name, plain(args)]);
      if (state.onRpc) state.onRpc(state);
      return { setHeader: async (...args) => {
        state.calls.push(args);
        if (state.onExecute) return state.onExecute(state);
        return { data: state.data, error: state.error };
      } };
    },
  };
  const messages = {}, contacts = {};
  vm.runInNewContext(messagesCode, { exports: messages, Error, require: name => {
    assert.equal(name, './supabase'); return { supabase };
  } });
  const assignments = {};
  vm.runInNewContext(assignmentCode, { exports: assignments, Error, require: name => {
    if (name === './supabase') return { supabase };
    assert.equal(name, './messages'); return messages;
  } });
  vm.runInNewContext(contactsCode, { exports: contacts, Error, require: name => {
    if (name === './requestConversations') return assignments;
    if (name === './supabase') return { supabase };
    assert.equal(name, './messages'); return messages;
  } });
  return { api: { ...messages, ...contacts }, state };
}
(async () => {
  await test('request identity uses exact context, pins bearer and projects only approved fields', async () => {
    const { api, state } = client(row({ email: 'never expose', bio: 'private', is_discoverable: false, is_sfu_verified: true }));
    state.onRpc = value => { value.session.access_token = 'changed-token'; };
    assert.deepEqual(plain(await api.loadRequestContact(A.toUpperCase(), R.toUpperCase(), B.toUpperCase())), {
      profileId: B, displayName: 'Student', major: 'Computing Science', yearOfStudy: 2, campusDisplayName: 'Burnaby', isSfuVerified: true,
    });
    assert.deepEqual(state.calls, [['get_request_contact_v3', { p_request_id: R, p_other_profile_id: B }], ['Authorization', 'Bearer original-token']]);
    assert.equal(state.sessionCalls, 2);
  });
  await test('only explicit server booleans count as verification status', async () => {
    for (const flag of [true, false, undefined, null, 1, 'false', 'true']) {
      const { api, state } = client(row({ is_sfu_verified: flag }));
      const result = await api.loadRequestContact(A, R, B);
      assert.equal(result.isSfuVerified, typeof flag === 'boolean' ? flag : undefined);
      assert.equal(state.calls.length, 2);
    }
  });
  await test('a missing v3 skips pre-notice v2 and rechecks the session before a badge-free legacy read', async () => {
    const { api, state } = client();
    state.onExecute = () => state.calls.at(-2)[0] === 'get_request_contact_v3'
      ? { error: { code: 'PGRST202' } } : { data: row({ is_sfu_verified: true }), error: null };
    const result = await api.loadRequestContact(A, R, B);
    assert.equal(result.displayName, 'Student');
    assert.equal(result.isSfuVerified, undefined);
    assert.deepEqual(state.calls.map(call => call[0]), ['get_request_contact_v3', 'Authorization', 'get_request_contact', 'Authorization']);
    assert.equal(state.sessionCalls, 4);
    state.calls = [];
    state.onExecute = () => {
      state.session = { user: { id: C }, access_token: 'new-token' };
      return { error: { code: 'PGRST202' } };
    };
    await assert.rejects(api.loadRequestContact(A, R, B), codeIs('ACCOUNT_CHANGED'));
    assert.equal(state.calls.length, 2);
  });
  await test('nullable basic fields remain absent without invented identity', async () => {
    const { api } = client(row({ major: null, year_of_study: null, campus_display_name: null }));
    const result = await api.loadRequestContact(A, R, B);
    assert.equal(result.major, null); assert.equal(result.yearOfStudy, null); assert.equal(result.campusDisplayName, null);
  });
  await test('DM contact resolution bounds and authenticates each lookup, then checks one exact poster or helper context', async () => {
    for (const poster of [true, false]) {
      const { api, state } = client(row({ is_sfu_verified: true }));
      if (poster) state.requests = { id: R };
      else state.request_offers = { request_id: R };
      const profile = await api.loadRequestChatContact(A, B);
      assert.equal(profile.displayName, 'Student');
      assert.equal('isSfuVerified' in profile, false);
      assert.equal(profile.yearOfStudy, 2);
      const options = ['created_at', false, 1, 'single', 'Authorization', 'Bearer original-token'];
      assert.deepEqual(state.calls, [
        ['requests', 'id', 'owner_id', B, ...options],
        ...(poster ? [] : [['request_offers', 'request_id', 'offering_user_id', B, ...options]]),
        ['get_request_contact', { p_request_id: R, p_other_profile_id: B }],
        ['Authorization', 'Bearer original-token'],
      ]);
    }
  });
  await test('a missing or recently expired request never falls through to an unrestricted profile lookup', async () => {
    const { api, state } = client();
    assert.equal(await api.loadRequestChatContact(A, B), null);
    assert.deepEqual(state.calls.map(call => call[0]), ['requests', 'request_offers']);
    state.requests = { id: R }; state.error = { code: '42501' };
    assert.equal(await api.loadRequestChatContact(A, B), null);
    state.error = { code: '50000' };
    await assert.rejects(api.loadRequestChatContact(A, B), codeIs('CONTACT_UNAVAILABLE'));
  });
  await test('DM contact resolution rejects self, account switches, invalid rows and lookup failures', async () => {
    const { api, state } = client();
    await assert.rejects(api.loadRequestChatContact(A, A), codeIs('INVALID_INPUT'));
    assert.equal(state.calls.length, 0);
    state.onRead = () => ({ data: { id: 'invalid' } });
    await assert.rejects(api.loadRequestChatContact(A, B), codeIs('CONTACT_UNAVAILABLE'));
    state.onRead = () => { throw Error('private diagnostic'); };
    await assert.rejects(api.loadRequestChatContact(A, B), codeIs('CONTACT_UNAVAILABLE'));
    state.onRead = () => {
      state.session = { user: { id: C }, access_token: 'new-account-token' };
      return { data: { id: R } };
    };
    await assert.rejects(api.loadRequestChatContact(A, B), codeIs('ACCOUNT_CHANGED'));
    assert.ok(state.calls.every(call => call[0] === 'requests'));
  });
  const reservationLookup = ['request_point_reservations', 'request_id,offer_round,poster_id,helper_id,status',
    'request_id', R, 'offer_round', false, 'status', 'reserved', 'poster_id', [A, B], 'helper_id', [A, B],
    2, 'Authorization', 'Bearer original-token'];
  const hold = { request_id: R, offer_round: 27, poster_id: A, helper_id: B, status: 'reserved' };
  await test('the exact team assignment opens with its own round for poster or helper', async () => {
    for (const assignment of [hold, { ...hold, poster_id: B, helper_id: A }]) {
      const { api, state } = client(M);
      state.request_point_reservations = [assignment];
      assert.equal(await api.startRequestContactConversation(A, R, B), M);
      assert.deepEqual(state.calls, [reservationLookup, ['open_request_conversation', { p_request_id: R, p_offer_round: 27 }],
        ['Authorization', 'Bearer original-token']]);
    }
  });
  await test('wrong peers, duplicate holds and malformed assignment reads never become ordinary chats', async () => {
    for (const rows of [null, [hold, hold], [{ ...hold, helper_id: C }], [{ ...hold, poster_id: C }],
      [{ ...hold, request_id: C }], [{ ...hold, offer_round: '27' }], [{ ...hold, status: 'released' }]]) {
      const { api, state } = client(M);
      state.onRead = () => ({ data: rows, error: null });
      await assert.rejects(api.startRequestContactConversation(A, R, B), codeIs('INVALID_RESPONSE'));
      assert.deepEqual(state.calls, [reservationLookup]);
    }
  });
  await test('assignment errors and account changes never retry as ordinary request contacts', async () => {
    for (const result of ['denied', 'offline', 'changed', 'stale']) {
      const { api, state } = client(M);
      state.onRead = () => {
        if (result === 'offline') throw Error('offline');
        if (result === 'denied') return { data: [], error: { code: '42501' } };
        state.session = { user: { id: C }, access_token: 'new-account-token' };
        return { data: result === 'changed' ? [] : [hold], error: null };
      };
      await assert.rejects(api.startRequestContactConversation(A, R, B),
        codeIs(['denied', 'offline'].includes(result) ? 'ASSIGNMENTS_UNAVAILABLE' : 'ACCOUNT_CHANGED'));
      assert.deepEqual(state.calls, [reservationLookup]);
    }
    const { api, state } = client(M);
    state.request_point_reservations = [hold];
    state.error = { code: '42501' };
    await assert.rejects(api.startRequestContactConversation(A, R, B), codeIs('42501'));
    assert.deepEqual(state.calls.map(([name]) => name), ['request_point_reservations', 'open_request_conversation', 'Authorization']);
  });
  await test('request contact stays limited and independent after leaderboard chat access ends', async () => {
    const { api, state } = client(M);
    assert.equal(await api.startLeaderboardConversation(A, B), M);
    state.error = { code: '42501' };
    await assert.rejects(api.startLeaderboardConversation(A, B), codeIs('42501'));
    state.error = null;
    state.data = row({ email: 'private', bio: 'private', instagram: 'private', is_sfu_verified: true });
    assert.deepEqual(plain(await api.loadRequestContact(A, R, B)), {
      profileId: B, displayName: 'Student', major: 'Computing Science', yearOfStudy: 2, campusDisplayName: 'Burnaby', isSfuVerified: true,
    });
    state.data = M;
    assert.equal(await api.startRequestContactConversation(A, R, B), M);
    state.error = { code: '42501' };
    await assert.rejects(api.startLeaderboardConversation(A, B), codeIs('42501'));
    state.error = null;
    assert.equal(await api.startLeaderboardConversation(A, B), M);
    const board = ['start_leaderboard_conversation', { p_profile_id: B }];
    const contact = { p_request_id: R, p_other_profile_id: B };
    assert.deepEqual(state.calls.filter(([name]) => name !== 'Authorization'), [
      board, board, ['get_request_contact_v3', contact], reservationLookup, ['start_request_contact_conversation', contact], board, board,
    ]);
  });
  await test('request conversation creation returns only a validated conversation UUID', async () => {
    const { api, state } = client(M.toUpperCase());
    assert.equal(await api.startRequestContactConversation(A, R, B), M);
    assert.deepEqual(state.calls[0], reservationLookup);
    assert.deepEqual(state.calls[1], ['start_request_contact_conversation', { p_request_id: R, p_other_profile_id: B }]);
    for (const malformed of [null, '', 'demo', { id: M }, [M]]) {
      state.data = malformed;
      await assert.rejects(api.startRequestContactConversation(A, R, B), codeIs('INVALID_RESPONSE'));
    }
  });
  await test('malformed IDs and self contact never reach the database', async () => {
    const { api, state } = client();
    for (const args of [[A, R, A], [A, 'demo', B], ['demo', R, B], [A, R, 'demo']]) {
      await assert.rejects(api.loadRequestContact(...args), codeIs('INVALID_INPUT'));
      await assert.rejects(api.startRequestContactConversation(...args), codeIs('INVALID_INPUT'));
    }
    assert.equal(state.calls.length, 0);
  });
  await test('identity mismatches and malformed profile responses are rejected', async () => {
    for (const value of [null, [], row({ profile_id: C }), row({ display_name: '' }), row({ display_name: ' ' }),
      row({ major: 1 }), row({ campus_display_name: 3 }), row({ year_of_study: 0 }), row({ year_of_study: 9 }), row({ year_of_study: '2' })]) {
      const { api } = client(value);
      await assert.rejects(api.loadRequestContact(A, R, B), codeIs('INVALID_RESPONSE'));
    }
  });
  await test('missing session and wrong account reject all three services before the request', async () => {
    for (const session of [null, { user: { id: B }, access_token: 'other-token' }]) {
      const { api, state } = client(); state.session = session;
      await assert.rejects(api.loadRequestContact(A, R, B), codeIs('ACCOUNT_CHANGED'));
      await assert.rejects(api.startRequestContactConversation(A, R, B), codeIs('ACCOUNT_CHANGED'));
      await assert.rejects(api.loadUnreadMessageCount(A), codeIs('ACCOUNT_CHANGED'));
      assert.equal(state.calls.length, 0);
    }
  });
  await test('account switches discard both successful and failed request contact responses', async () => {
    for (const method of ['loadRequestContact', 'startRequestContactConversation']) for (const failure of [false, true]) {
      const { api, state } = client(method === 'loadRequestContact' ? row() : M);
      state.onExecute = value => { value.session = { user: { id: C }, access_token: 'new-account-token' };
        if (failure) throw Error('private diagnostic'); return { data: value.data, error: null }; };
      await assert.rejects(api[method](A, R, B), codeIs('ACCOUNT_CHANGED'));
    }
  });
  await test('contact failures are safe and keep permission failures distinguishable', async () => {
    for (const code of ['42501', '22023', '50000']) {
      const { api, state } = client(); state.error = { code, message: 'private diagnostic' };
      await assert.rejects(api.loadRequestContact(A, R, B), error => error.code === (code === '50000' ? 'CONTACT_UNAVAILABLE' : code) && !error.message.includes('private'));
      assert.equal(state.calls.length, 2, 'no retry on authorization, input or server errors');
    }
    const { api, state } = client(); state.onExecute = () => { throw Error('private diagnostic'); };
    await assert.rejects(api.startRequestContactConversation(A, R, B), codeIs('CONTACT_UNAVAILABLE'));
  });
  await test('unread total accepts exact nonnegative counts without paginated inbox calls', async () => {
    const { api, state } = client(0);
    for (const count of [0, 1, 25, 105, Number.MAX_SAFE_INTEGER]) {
      state.data = count; assert.equal(await api.loadUnreadMessageCount(A), count);
    }
    assert.deepEqual(state.calls[0], ['get_my_unread_message_count', {}]);
    assert.ok(state.calls.every(call => ['get_my_unread_message_count', 'Authorization'].includes(call[0])));
  });
  await test('unread total rejects null, strings, fractions, negative and unsafe integers', async () => {
    const { api, state } = client();
    for (const value of [null, '2', -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, [], { count: 2 }]) {
      state.data = value; await assert.rejects(api.loadUnreadMessageCount(A), codeIs('INVALID_RESPONSE'));
    }
  });
  await test('unread count pins credentials and rejects stale success and failure', async () => {
    for (const failure of [false, true]) {
      const { api, state } = client(7);
      state.onRpc = value => { value.session.access_token = 'mutated-token'; };
      state.onExecute = value => { value.session = { user: { id: B }, access_token: 'other-account' };
        if (failure) throw Error('transport'); return { data: 7, error: null }; };
      await assert.rejects(api.loadUnreadMessageCount(A), codeIs('ACCOUNT_CHANGED'));
      assert.deepEqual(state.calls[1], ['Authorization', 'Bearer original-token']);
    }
  });
  console.log('Request contact and total unread client checks passed: ' + checks + '.');
})().catch(error => { console.error(error); process.exitCode = 1; });
