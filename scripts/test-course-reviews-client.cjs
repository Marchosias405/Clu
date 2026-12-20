/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const ts = require(path.join(root, 'node_modules/typescript'));
const compile = file => ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const types = {};
vm.runInNewContext(compile('src/types/courseReview.ts'), { exports: types });
const source = compile('src/lib/courseReviews.ts');
const directorySource = compile('src/lib/courseReviewDirectory.ts');
const plain = value => JSON.parse(JSON.stringify(value));
const input = () => ({ termId: 'fall', difficulty: 3, workload: 4, recommend: true, grade: 'B+',
  comment: ' Useful lectures and projects. ', tips: ' Practise weekly. ', instructor: ' An instructor ', tags: ['Useful'] });
const row = index => ({ id: `review-${index}`, term_id: 'fall', term_name: 'Fall 2026', difficulty: 3, workload: 4,
  recommend: true, grade: 'B+', comment: 'Useful lectures', tips: null, instructor: null, tags: ['Useful'],
  created_at: '2026-10-30T01:00:00.000001Z', updated_at: '2026-10-30T01:00:00.000001Z', is_mine: index === 0 });
function client(response) {
  const state = { response, account: 'a', calls: [], error: null, execute: null };
  const supabase = {
    auth: { getSession: async () => ({ data: { session: state.account
      ? { user: { id: state.account }, access_token: `token-${state.account}` } : null }, error: null }) },
    rpc: (name, args) => ({ setHeader: async (header, token) => {
      state.calls.push({ name, args: plain(args), header, token });
      await state.execute?.(); return { data: state.response, error: state.error };
    } }),
  };
  const api = {};
  vm.runInNewContext(source, { exports: api, require: name => {
    if (name === '@/lib/supabase') return { supabase };
    if (name === '@/types/courseReview') return types;
    throw Error(name);
  } });
  return { api, state };
}
function directoryClient(...responses) {
  const api = {}, calls = [];
  const supabase = { rpc: async (name, args) => {
    calls.push({ name, args: plain(args) });
    assert.ok(responses.length, 'Unexpected directory RPC');
    return responses.shift();
  } };
  vm.runInNewContext(directorySource, { exports: api, require: () => ({ supabase }) });
  return { api, calls };
}
let checks = 0;
async function test(name, run) { await run(); console.log('PASS ' + name); checks++; }
(async () => {
  await test('the review directory uses catalog search and never retries permission or response errors', async () => {
    const course = { course_code: 'CMPT 276', title: 'Software Engineering' };
    const { api, calls } = directoryClient({ data: [course] }, { error: { code: '42501' } }, { data: null });
    assert.deepEqual(plain(await api.searchReviewCourses(' cmpt ', null)), { courses: [course], nextCode: null });
    assert.deepEqual(calls[0], { name: 'search_catalog_review_courses',
      args: { p_query: 'cmpt', p_after_code: null, p_limit: 26 } });
    await assert.rejects(api.searchReviewCourses('', null), /search is unavailable/);
    await assert.rejects(api.searchReviewCourses('', null), /search is unavailable/);
    assert.equal(calls.length, 3);
    assert.ok(calls.every(call => call.name === 'search_catalog_review_courses'));
  });
  await test('only a missing catalog RPC falls back and owner rows never become course links or stall the cursor', async () => {
    const missing = { error: { code: 'PGRST202' } };
    const owner = { course_code: 'ZZQA 124', title: 'Your unlisted reviews · Delete only' };
    const listed = Array.from({ length: 24 }, (_, i) => ({ course_code: 'ZZQA ' + (100 + i), title: 'Test course' }));
    const last = { course_code: 'ZZQA 125', title: 'Last course' };
    const { api, calls } = directoryClient(missing, { data: [...listed, owner, last] }, missing, { data: [last] },
      missing, { data: [owner] }, missing, missing);
    const first = await api.searchReviewCourses(' zzqa ', 'ZZQA 099');
    assert.deepEqual(plain(first), { courses: listed, nextCode: owner.course_code });
    assert.deepEqual(calls[1], { name: 'search_review_courses',
      args: { p_query: 'zzqa', p_after_code: 'ZZQA 099', p_limit: 26 } });
    assert.deepEqual(calls[1].args, calls[0].args);
    assert.deepEqual(plain(await api.searchReviewCourses('zzqa', first.nextCode)), { courses: [last], nextCode: null });
    assert.equal(calls[3].args.p_after_code, owner.course_code);
    assert.deepEqual(plain(await api.searchReviewCourses('zzqa124', null)), { courses: [], nextCode: null });
    await assert.rejects(api.searchReviewCourses('', null), /search is unavailable/);
    assert.equal(calls.length, 8);
  });
  await test('an old private deletion link cannot open a course editor on current clients', async () => {
    const { api } = client({ is_unlisted: true, my_reviews: [row(0)] });
    await assert.rejects(api.getCourseReviewSummary('ZZQA 124', 'a'), /Course not found.*Browse course reviews/);
  });
  await test('retained reviews use a private, session-pinned cursor and exclude unrelated fields', async () => {
    const { api, state } = client(Array.from({ length: 21 }, (_, i) => ({
      id: String(i), course_code: 'ZZXY 223W', term_name: 'Fall 2020', is_hidden: true, author_id: 'private',
    })));
    const first = await api.getMyUnlistedReviews('a');
    assert.deepEqual(state.calls[0], { name: 'list_my_unlisted_course_reviews', header: 'Authorization',
      token: 'Bearer token-a', args: { p_after_id: null } });
    assert.equal(first.reviews.length, 20);
    assert.equal(first.nextId, '19');
    assert.deepEqual(plain(first.reviews[0]), { id: '0', code: 'ZZXY 223W', term: 'Fall 2020', hidden: true });
    state.response = [];
    assert.equal((await api.getMyUnlistedReviews('a', first.nextId)).nextId, null);
    assert.equal(state.calls[1].args.p_after_id, '19');
    state.execute = () => { state.account = 'b'; };
    await assert.rejects(api.getMyUnlistedReviews('a'), /account changed/);
  });
  await test('an interrupted owner-list rollout cannot look like an empty list', async () => {
    const { api, state } = client([]);
    state.error = { code: 'PGRST202' };
    await assert.rejects(api.getMyUnlistedReviews('a'), /temporarily unavailable/);
    assert.deepEqual(state.calls.map(call => call.name), ['list_my_unlisted_course_reviews']);
    state.error = null;
    assert.deepEqual(plain(await api.getMyUnlistedReviews('a')), { reviews: [], nextId: null });
  });
  await test('save pins the user, canonicalizes course, trims input and omits author identifiers', async () => {
    const { api, state } = client('review-id');
    assert.equal(await api.saveCourseReview(' cmpt   276 ', 'a', input()), 'review-id');
    assert.deepEqual(state.calls[0], { name: 'save_my_course_review', header: 'Authorization', token: 'Bearer token-a', args: {
      p_course_code: 'CMPT 276', p_term_id: 'fall', p_difficulty: 3, p_workload: 4, p_recommend: true,
      p_grade: 'B+', p_comment: 'Useful lectures and projects.', p_tips: 'Practise weekly.', p_instructor: 'An instructor', p_tags: ['Useful'],
    } });
  });
  await test('invalid form inputs never dispatch network writes', async () => {
    const { api, state } = client('id');
    for (const patch of [{ termId: '' }, { difficulty: 0 }, { workload: 6 }, { difficulty: 1.5 }, { recommend: null },
      { grade: 'Z' }, { comment: 'short' }, { comment: 'x'.repeat(2001) }, { tips: 'x'.repeat(1001) },
      { instructor: 'x'.repeat(121) }, { tags: ['Fake'] }, { tags: ['Useful', 'Useful'] }, { tags: types.COURSE_REVIEW_TAGS.slice(0, 4) }]) {
      await assert.rejects(api.saveCourseReview('CMPT 276', 'a', { ...input(), ...patch }));
    }
    assert.equal(state.calls.length, 0);
    assert.equal(api.validateCourseReview({ ...input(), comment: '🙂'.repeat(2000), grade: null }), null);
  });
  await test('changed or signed-out account blocks dispatch and late results', async () => {
    const { api, state } = client('id');
    state.account = 'b'; await assert.rejects(api.saveCourseReview('CMPT 276', 'a', input()), /account changed/);
    state.account = null; await assert.rejects(api.deleteCourseReview('id', 'a'), /account changed/);
    assert.equal(state.calls.length, 0);
    state.account = 'a'; state.execute = () => { state.account = 'b'; };
    await assert.rejects(api.saveCourseReview('CMPT 276', 'a', input()), /account changed/);
  });
  await test('page lookahead preserves precise timestamp cursor and never exposes raw author fields', async () => {
    const { api, state } = client(Array.from({ length: 21 }, (_, i) => ({
      ...row(i), author_id: 'private-user', email: 'private', major: i === 1 ? ' Computing Science ' : null,
    })));
    const page = await api.getCourseReviews('CMPT 276', 'a');
    assert.equal(state.calls[0].name, 'list_course_reviews_with_major');
    assert.equal(page.reviews[0].major, null);
    assert.equal(page.reviews[1].major, 'Computing Science');
    assert.equal(page.reviews.length, 20);
    assert.deepEqual(plain(page.nextCursor), { id: 'review-19', createdAt: row(0).created_at });
    assert.ok(page.reviews.every(item => !('author_id' in item) && !('email' in item)));
    state.response = [row(21)]; await api.getCourseReviews('CMPT 276', 'a', page.nextCursor);
    assert.equal(state.calls[1].args.p_before_created_at, row(0).created_at);
    assert.equal(state.calls[1].args.p_before_id, 'review-19');
    assert.equal((await api.getCourseReviews('CMPT 276', 'a')).nextCursor, null);
  });
  await test('only a missing major-aware RPC retries the same page against the older server', async () => {
    const { api, state } = client([row(1)]);
    state.execute = () => { state.error = state.calls.length === 1 ? { code: 'PGRST202' } : null; };
    const page = await api.getCourseReviews('CMPT 276', 'a', { id: 'review-0', createdAt: row(0).created_at });
    assert.equal(page.reviews[0].major, null);
    assert.deepEqual(state.calls[1], { ...state.calls[0], name: 'list_course_reviews' });
    state.execute = null;
    state.error = { code: '42501', message: 'Access denied' };
    await assert.rejects(api.getCourseReviews('CMPT 276', 'a'), /Access denied/);
    assert.equal(state.calls.length, 3);
  });
  await test('summary retains zeros, excludes identities and fills every grade in fixed order', async () => {
    const { api, state } = client({ course_code: 'CMPT 276', title: 'Engineering', review_count: 1, average_difficulty: 3,
      average_workload: 4, recommend_percent: 0, grade_counts: [{ grade: 'B+', count: 1 }], top_tags: [{ tag: 'Useful', count: 1 }],
      eligible_terms: [{ id: 'fall', display_name: 'Fall 2026' }], my_reviews: [{ ...row(0), is_hidden: true, author_id: 'secret' }] });
    const summary = await api.getCourseReviewSummary('CMPT 276', 'a');
    assert.equal(summary.recommendPercent, 0); assert.equal(summary.gradeCounts.length, 11);
    assert.equal(summary.gradeCounts.reduce((n, grade) => n + grade.count, 0), 1);
    assert.deepEqual(plain(summary.eligibleTerms), [{ id: 'fall', displayName: 'Fall 2026' }]);
    assert.deepEqual(plain(summary.pastTerms), [], 'An older server can still serve membership reviews');
    state.response.past_terms = [{ id: 'old-term', display_name: 'Spring 2021', year: 2021, season: 'spring' }];
    const updated = await api.getCourseReviewSummary('CMPT 276', 'a');
    assert.deepEqual(plain(updated.pastTerms), [{ id: 'old-term', displayName: 'Spring 2021', year: 2021, season: 'spring' }]);
    assert.ok(!('author_id' in summary.myReviews[0]));
    assert.equal(summary.myReviews[0].isHidden, true);
  });
  await test('network and malformed success responses are errors; retry uses the same logical review key', async () => {
    const { api, state } = client(null); state.error = { code: 'fetch', message: 'internal detail' };
    await assert.rejects(api.saveCourseReview('CMPT 276', 'a', input()), /couldn't confirm/);
    state.error = null; await assert.rejects(api.saveCourseReview('CMPT 276', 'a', input()), /couldn't confirm/);
    state.response = 'id'; await api.saveCourseReview('CMPT 276', 'a', input());
    assert.deepEqual(state.calls[0].args, state.calls[2].args);
    state.response = null; await assert.rejects(api.getCourseReviewSummary('CMPT 276', 'a'));
    await assert.rejects(api.getCourseReviews('CMPT 276', 'a'));
    await assert.rejects(api.deleteCourseReview('id', 'a'));
    state.response = false; await api.deleteCourseReview('id', 'a');
    state.response = true; await api.deleteCourseReview('id', 'a');
  });
  console.log(`Course review client: ${checks} groups passed.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
