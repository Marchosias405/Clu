/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

// Intercept before loading the SDK. Some SDK methods turn fetch errors into
// result objects, so count calls independently of the response assertions.
const fetch = globalThis.fetch;
let attempts = 0;
globalThis.fetch = async () => { attempts++; throw new Error('Unexpected network request'); };
test.after(() => {
  globalThis.fetch = fetch;
  assert.equal(attempts, 0, 'Demo operations must never reach global fetch');
});

function load(file, mocks = {}) {
  const filename = file + '.ts';
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.compileFunction(code, ['exports', 'require'], { filename })(exports, name => {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    if (name === '@supabase/supabase-js' || name === 'base64-js') return require(name);
    assert.ok(name.startsWith('.'), 'Unexpected dependency ' + name);
    return load(path.resolve(path.dirname(file), name));
  });
  return exports;
}

const { createStudentDemo } = load(path.resolve(__dirname, '../src/demo/backend'));
function demo() {
  const { client, session } = createStudentDemo(() => Date.parse('2027-01-15T17:00:00Z'));
  return { client, session, me: session.user.id, rpc: (name, args) => data(client.rpc(name, args)) };
}
async function data(call) {
  const result = await call;
  assert.equal(result.error, null, result.error?.message);
  return result.data;
}

test('only a confirmed signed-out state can enter, and late work cannot switch back to a hosted client', async () => {
  const mode = load(path.resolve(__dirname, '../src/demo/mode'));
  let session = { user: { id: 'already-signed-in' } };
  let error = null;
  let stops = 0;
  const live = { auth: {
    getSession: async () => ({ data: { session }, error }),
    stopAutoRefresh() { stops++; },
  } };
  const runtime = load(path.resolve(__dirname, '../src/lib/supabase'), {
    '@/lib/crypto': {}, 'react-native-url-polyfill/auto': {},
    'react-native': { Platform: { OS: 'android' } },
    '@supabase/supabase-js': { createClient: () => live },
    '@/lib/env': { env: { supabaseUrl: 'https://existing.invalid' } },
    './credentialStorage': { sessionStorageForProject: () => null },
    './serverClock': { serverNow: Date.now, startSampleClock() {} },
    '../demo/mode': mode, '../demo/backend': { createStudentDemo },
  });
  await assert.rejects(runtime.startStudentDemo(), /Sign out first/);
  session = null;
  error = new Error('Restore failed');
  await assert.rejects(runtime.startStudentDemo(), /Sign out first/);
  assert.equal(runtime.supabase, live);
  assert.equal(stops, 0);
  assert.equal(mode.isDemo(), false);
  error = null;
  await mode.enterWhenIdle(async () => {
    await runtime.startStudentDemo();
    assert.equal(runtime.supabase, live, 'pending authentication prevents switching clients');
  });
  const opening = runtime.startStudentDemo();
  assert.equal(mode.entryBusy(), true, 'startup locks before importing the sample client');
  await mode.enterWhenIdle(() => assert.fail('email authentication raced demo startup'));
  await opening;
  await mode.enterWhenIdle(() => assert.fail('stale callback reached auth after demo startup'));
  const sample = runtime.supabase;
  assert.notEqual(sample, live);
  assert.equal(stops, 1);
  assert.equal((await sample.auth.getSession()).data.session, mode.demoSession());
  await assert.rejects(runtime.startStudentDemo(), /Sign out first/);
  assert.equal(runtime.supabase, sample);
});

test('the local student is verified without admin or hosted access, even for unsupported operations', async () => {
  const { client, session, rpc } = demo();
  assert.equal(session.user.email, 'alex@students.invalid');
  assert.equal(session.refresh_token, '');
  assert.equal((await client.auth.getUser()).data.user.id, session.user.id);
  assert.equal((await client.auth.getSession()).data.session.access_token, session.access_token);
  assert.equal(await rpc('is_my_sfu_verified'), true);
  assert.equal((await rpc('get_my_moderation_access')).role, null);
  const stranger = 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa';
  assert.equal(await data(client.from('profiles').select().eq('id', stranger).maybeSingle()), null);
  assert.ok((await client.rpc('start_direct_conversation', { p_other_profile_id: stranger })).error);
  assert.equal((await client.rpc('unsupported_demo_call')).status, 403);
  assert.equal((await client.from('unsupported_table').select()).status, 403);
  assert.ok((await client.functions.invoke('unsupported')).error);
  assert.ok((await client.storage.from('avatars').list()).error);
});

test('demo drafts never touch signed-in storage and a reload discards them', async () => {
  function boot() {
    const mode = load(path.resolve(__dirname, '../src/demo/mode'));
    const live = { getItem: async () => 'existing data' };
    const { sessionDataStore } = load(path.resolve(__dirname, '../src/demo/storage'), {
      './mode': mode, '@react-native-async-storage/async-storage': { default: live },
    });
    assert.equal(sessionDataStore(), live);
    mode.activateDemo(demo().session, () => false);
    return sessionDataStore();
  }
  const sample = boot();
  assert.equal(await sample.getItem('draft'), null);
  await sample.setItem('draft', 'Fictional reply');
  assert.equal(await sample.getItem('draft'), 'Fictional reply');
  assert.equal(await boot().getItem('draft'), null);
});

test('the invite simulation awards 50 points once in the sample wallet only', async () => {
  const { client, invite } = createStudentDemo(Date.now);
  assert.equal(invite(), true);
  assert.equal(invite(), false);
  const wallet = await data(client.rpc('get_my_points'));
  assert.equal(wallet.balance, 200);
  assert.equal(wallet.history[0].kind, 'referral_reward');
  assert.equal((await demo().rpc('get_my_points')).balance, 150);
});

test('profile and leaderboard changes are independent and disappear in a fresh demo', async () => {
  const { client, me, rpc } = demo();
  const board = await rpc('get_points_leaderboard');
  const hide = { p_identity_private: true, p_revision: board.revision };
  const hidden = await rpc('set_leaderboard_privacy', hide);
  assert.equal(hidden.entries.find(e => e.is_self).display_name, null);
  assert.ok((await client.rpc('set_leaderboard_privacy', hide)).error);
  const edited = await data(client.from('profiles').update({ bio: 'Demo edit' }).eq('id', me).select().single());
  assert.equal(edited.bio, 'Demo edit');
  assert.equal(edited.is_discoverable, true);
  const other = demo();
  assert.equal((await other.rpc('get_points_leaderboard')).identity_private, false);
  assert.notEqual((await data(other.client.from('profiles').select().eq('id', other.me).single())).bio, edited.bio);
});

test('hidden classmates have academic cards but no profile identifier, interests or group invite', async () => {
  const { client } = demo();
  const rows = await data(client.from('course_memberships').select());
  const course = rows.find(r => r.courses.academic_terms.status === 'current').courses;
  const { getCourseClassmates } = load(path.resolve(__dirname, '../src/lib/courses'), { '@/lib/supabase': { supabase: client } });
  const cards = await getCourseClassmates(course.id, true);
  assert.equal(cards.length, 3);
  const hidden = cards.find(row => row.profileId === null);
  assert.deepEqual(JSON.parse(JSON.stringify(hidden)), {
    profileId: null, displayName: 'Classmate', major: 'Economics', yearOfStudy: 1,
    avatarPath: null, canViewProfile: false, isSfuVerified: null,
    campusId: null, campusDisplayName: null, sameCampus: false,
    interests: [], sharedInterests: [], sharedInterestCount: 0,
  });
  const invitees = await getCourseClassmates(course.id);
  assert.equal(invitees.length, 2);
  assert.ok(invitees.every(row => row.profileId));
});

test('roster uses the old version only if v2 is missing, never after an authorization error', async () => {
  const calls = [];
  let error = { code: 'PGRST202' };
  const supabase = {
    async rpc(name) {
      calls.push(name);
      return name === 'get_course_classmates_v2' ? { error } : { data: [] };
    },
  };
  const { getCourseClassmates } = load(path.resolve(__dirname, '../src/lib/courses'), { '@/lib/supabase': { supabase } });
  assert.equal((await getCourseClassmates('course', true)).length, 0);
  assert.deepEqual(calls, ['get_course_classmates_v2', 'get_course_classmates']);
  error = { code: '42501' };
  calls.length = 0;
  await assert.rejects(getCourseClassmates('course', true), error);
  assert.deepEqual(calls, ['get_course_classmates_v2']);
});

test('the pilot and summer use Vancouver rollover dates for all three lists', async () => {
  // Vancouver's winter offset differs across installed time-zone databases.
  // Check both sides of local midnight, down to the last millisecond.
  const { campusEndOfDay } = load(path.resolve(__dirname, '../src/lib/campusTime'));
  const beforePilot = campusEndOfDay(new Date(2026, 11, 27, 12)).getTime();
  const beforeSummer = campusEndOfDay(new Date(2027, 4, 9, 12)).getTime();
  for (const [at, codes] of [
    [beforePilot, ['2026-summer', '2026-fall', '2027-spring']],
    [beforePilot + 1, ['2026-fall', '2027-spring', '2027-summer']],
    [beforeSummer, ['2026-fall', '2027-spring', '2027-summer']],
    [beforeSummer + 1, ['2027-spring', '2027-summer', '2027-fall']],
  ]) {
    const { client } = createStudentDemo(() => at);
    const rows = await data(client.from('course_memberships').select());
    assert.deepEqual(['past','current','upcoming'].map(s => rows.find(r => r.courses.academic_terms.status === s).courses.academic_terms.code), codes);
  }
});

test('one demo switches rosters and review eligibility at Vancouver midnight without replacing enrollments', async () => {
  const courseListFixture = require('./course-list-fixture.cjs');
  const midnight = courseListFixture.vancouverMidnight('2027-05-10');
  let now = midnight - 1;
  const { client, session } = createStudentDemo(() => now);
  const api = load(path.resolve(__dirname, '../src/lib/courses'), { '@/lib/supabase': { supabase: client } });
  const clock = courseListFixture(api, now);
  const list = () => clock.exports.getCourseList(session.user.id);
  const summary = course => data(client.rpc('get_course_review_summary', { p_course_code: course.code }));
  const before = await list();
  const spring = before.find(c => c.list === 'current');
  const summer = before.find(c => c.list === 'upcoming');
  assert.equal(spring.term.code, '2027-spring');
  assert.equal(summer.term.code, '2027-summer');
  assert.ok((await api.getCourseClassmates(spring.id, true)).length);
  await assert.rejects(api.getCourseClassmates(summer.id, true), { message: /current course/ });
  assert.equal((await summary(summer)).eligible_terms.length, 0);

  now = midnight;
  clock.tick(now);
  const after = await list();
  const current = after.find(c => c.list === 'current');
  assert.equal(current.id, summer.id);
  assert.equal(current.term.id, summer.term.id);
  assert.equal(current.joinedAt, summer.joinedAt);
  assert.ok((await api.getCourseClassmates(current.id, true)).length);
  assert.ok((await api.getCourseClassmates(current.id)).length);
  await assert.rejects(api.getCourseClassmates(spring.id, true), { message: /current course/ });
  assert.equal(current.term.status, 'current');
  assert.equal(after.find(c => c.id === spring.id).term.status, 'past');
  assert.equal((await summary(summer)).eligible_terms[0].id, summer.term.id);
  assert.ok((await summary(spring)).past_terms.some(t => t.id === spring.term.id));
});

test('the demo catalog lists courses in each term without granting past or future roster access', async () => {
  const { client, rpc } = demo();
  const terms = await data(client.from('academic_terms').select());
  for (const term of terms) {
    const matches = await rpc('search_course_catalog', { p_term_id: term.id, p_query: 'CMPT', p_limit: 30 });
    assert.ok(matches.length > 0);
    assert.ok(matches.every(c => c.academic_terms.id === term.id));
    if (term.status !== 'current') {
      await assert.rejects(rpc('get_course_classmates_v2', { p_course_id: matches[0].id }), /current course/);
    }
  }
});

test('current classmates, anonymous course reviews and enrollment changes work offline', async () => {
  const { client, rpc } = demo();
  const rows = await data(client.from('course_memberships').select());
  const course = rows.find(r => r.courses.academic_terms.status === 'current').courses;
  const enrollment = { p_course_id: course.id };
  const classmates = await rpc('get_course_classmates', enrollment);
  assert.ok(classmates.some(row => row.can_view_profile && row.is_sfu_verified));
  const query = { p_course_code: course.code };
  const reviews = await rpc('list_course_reviews_with_major', { ...query, p_limit: 20 });
  assert.ok(reviews.length && reviews.every(r => r.major && !r.display_name && !r.profile_id));
  const review = await rpc('save_my_course_review', { ...query, p_term_id: course.academic_terms.id,
    p_tags: ['Useful'], p_comment: 'Labs made the examples clear.', p_difficulty: 3, p_workload: 2, p_recommend: true });
  assert.equal((await rpc('get_course_review_summary', query)).my_reviews[0].id, review);
  assert.equal(await rpc('delete_my_course_review', { p_review_id: review }), true);
  assert.equal(await rpc('leave_my_course', enrollment), 'left');
  assert.ok((await client.rpc('get_course_classmates', enrollment)).error);
  assert.equal(await rpc('join_my_course', enrollment), 'rejoined');
});

test('a new posting gets an offer and an in-app alert without a push token', async () => {
  const { rpc } = demo();
  const request = await rpc('save_my_request', { p_request_id: null, p_payload: {
    title: 'Set up a display', category: 'other', room_location: 'Study room',
    description: 'Help set up the display before class', points: 10, people_needed: 1,
    deadline_at: '2027-01-16T07:59:59Z',
  } });
  const [notice] = await rpc('get_my_notifications_v3');
  assert.equal(notice.event_type, 'offer_created');
  assert.equal(notice.request_id, request);
  assert.equal((await rpc('get_my_push_settings')).registered, false);
});

test('the demo feed prioritizes older urgent requests before paging without reordering My requests', async () => {
  const { client, me, rpc } = demo();
  const myPosts = () => data(client.from('requests').select().eq('owner_id', me));
  const [older] = await myPosts();
  const save = (title, urgent, key = null) => rpc('save_my_request', { p_request_id: key, p_payload: {
    title, category: older.category, room_location: older.room_location, description: older.description,
    points: older.points, people_needed: 1, deadline_at: older.deadline_at, is_urgent: urgent,
  } });
  await save(older.title, true, older.id);
  // The two regular posts share the demo clock's timestamp, so descending ID breaks the tie.
  const first = await save('Set up a display', false);
  const second = await save('Check the sound system', false);
  const before = await myPosts();
  assert.ok(before.find(row => row.id === first).created_at > older.created_at);
  const ids = [];
  for (let offset = 0; offset < 3; offset++) {
    const [post] = await rpc('get_request_feed', { p_category: older.category, p_limit: 1, p_offset: offset });
    ids.push(post.id);
  }
  assert.deepEqual(ids, [older.id, second, first]);
  assert.deepEqual(await myPosts(), before);
});

test('a withdrawn offer can be renewed without duplicating it', async () => {
  const { rpc } = demo();
  const [post] = await rpc('get_request_feed', { p_category: 'delivery' });
  const terms = { p_expected_points: post.points, p_expected_round: post.offer_round, p_message: 'After class' };
  const submit = 'submit_my_request_offer_with_notice';
  const first = await rpc(submit, { ...terms, p_action: 'create', p_target_id: post.id });
  await rpc('decide_request_offer_for_round', { ...terms, p_offer_id: first, p_action: 'withdrawn' });
  const again = await rpc(submit, { ...terms, p_action: 'reoffer', p_target_id: first });
  const offers = await rpc('get_request_offer_page_v6', { p_request_id: post.id });
  assert.equal(offers.length, 1);
  assert.equal(offers[0].id, again);
  assert.equal(offers[0].status, 'pending');
});

test('team completion transfers points once and unlocks an individual rating', async () => {
  const { client, me, rpc } = demo();
  const post = await data(client.from('requests').select().eq('owner_id', me).eq('status', 'open').single());
  const target = { p_request_id: post.id };
  const offers = await rpc('get_request_offer_page_v6', target);
  const terms = { ...target, p_expected_points: post.points, p_expected_round: post.offer_round };
  const helperBalance = async () => (await rpc('get_points_leaderboard')).entries
    .find(e => e.profile_id === offers[0].offering_user_id).points;
  const prior = await helperBalance();
  const before = await rpc('get_my_points');
  const change = 'change_request_team';
  await rpc(change, { ...terms, p_expected_revision: 0, p_action: 'add', p_offer_id: offers[0].id });
  assert.equal((await rpc('get_my_points')).reserved, post.points);
  const complete = { ...terms, p_expected_revision: 1, p_action: 'complete' };
  await rpc(change, complete);
  assert.ok((await client.rpc(change, complete)).error);
  const after = await rpc('get_my_points');
  assert.equal(after.available, before.balance - post.points);
  assert.equal(after.reserved, 0);
  assert.equal(await helperBalance(), prior + post.points);
  const [rating] = await rpc('get_my_request_rating_contexts_v2', target);
  await rpc('submit_individual_request_rating', { ...target, p_expected_round: rating.offer_round, p_score: 5 });
  assert.equal((await rpc('get_my_request_rating_contexts_v2', target))[0].published, true);
  assert.equal((await demo().rpc('get_my_points')).balance, before.balance);
});

test('classmate lookup distinguishes a sent message from an incoming-only request without creating any chats', async () => {
  const { client, me, rpc } = demo();
  const { findSentClassmateConversation, sendMessage } = load(path.resolve(__dirname, '../src/lib/messages'), {
    './supabase': { supabase: client },
  });
  const chats = await rpc('get_my_conversation_summaries');
  const incoming = chats.find(chat => chat.is_request_chat);
  const study = chats.find(chat => !chat.is_request_chat);
  assert.equal(await findSentClassmateConversation(me, 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa'), null);
  assert.equal(await findSentClassmateConversation(me, incoming.other_profile_id), null);
  assert.equal(await findSentClassmateConversation(me, study.other_profile_id), study.id);
  assert.deepEqual(await rpc('get_my_conversation_summaries'), chats);
  await sendMessage(me, {
    conversationId: incoming.id, clientMessageId: 'bbbbbbbb-bbbb-4000-8000-bbbbbbbbbbbb', body: 'I can help.',
  });
  assert.equal(await findSentClassmateConversation(me, incoming.other_profile_id), incoming.id);
  assert.equal(await findSentClassmateConversation(me, study.other_profile_id), study.id);

  const introId = 'cccccccc-cccc-4000-8000-cccccccccccc';
  const [reply] = await rpc('get_conversation_messages', { p_conversation_id: study.id });
  assert.equal(await findSentClassmateConversation(me, study.other_profile_id, introId), null);
  assert.equal(await findSentClassmateConversation(me, study.other_profile_id, reply.client_message_id), null);
  await sendMessage(me, { conversationId: study.id, clientMessageId: introId, body: 'See you there!' });
  assert.equal(await findSentClassmateConversation(me, study.other_profile_id, introId), study.id);
  assert.equal(await findSentClassmateConversation(me, incoming.other_profile_id, introId), null);
});

test('messages and report retries are idempotent, and blocking stops sends and profile reads', async () => {
  const { client, rpc } = demo();
  const [chat] = await rpc('get_my_conversation_summaries');
  const thread = { p_conversation_id: chat.id };
  const [incoming] = await rpc('get_conversation_messages', thread);
  const message = { ...thread, p_client_message_id: 'bbbbbbbb-bbbb-4000-8000-bbbbbbbbbbbb', p_body: 'I can help.' };
  const sent = await rpc('send_conversation_message', message);
  assert.equal((await rpc('send_conversation_message', message)).id, sent.id);
  const report = { p_target_type: 'message', p_target_id: incoming.id, p_operation_id: sent.id, p_reason: 'spam' };
  const receipt = await rpc('submit_safety_report', report);
  assert.equal((await rpc('submit_safety_report', report)).report_id, receipt.report_id);
  const peer = { p_profile_id: chat.other_profile_id };
  const block = await rpc('get_student_block_state', peer);
  await rpc('set_student_block', { ...peer, p_blocked: true, p_expected_revision: block.revision });
  assert.ok((await client.rpc('send_conversation_message', { ...message, p_client_message_id: sent.id })).error);
  assert.equal(await data(client.from('profiles').select().eq('id', peer.p_profile_id).maybeSingle()), null);
  assert.equal((await demo().rpc('get_my_blocked_students')).length, 0);
});
