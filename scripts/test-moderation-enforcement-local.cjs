/* global __dirname */
// Privileged API checks use disposable local accounts only. Never accepts hosted URLs.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { createClient } = require('@supabase/supabase-js');
const { createStudentFixture, cleanupStudentFixtures, localClientConfig, localSql: sql } = require('./local-student-fixtures.cjs');

process.chdir(path.resolve(__dirname, '..'));
const { url, key } = localClientConfig();
const fixtures = [];
let checks = 0;
const pass = label => { checks++; console.log('PASS ' + label); };
function fingerprint() {
  const tables = sql(`select schemaname||'.'||tablename from pg_tables
    where schemaname='public' or schemaname like '%\\_private' escape '\\'
      or (schemaname='auth' and tablename in ('users','identities')) order by schemaname,tablename`).split(/\r?\n/).filter(Boolean);
  assert.ok(tables.every(table => /^[a-z_]+\.[a-z_]+$/.test(table)));
  return sql(tables.map(table => `select '${table}:'||count(*)::text||':'||md5(coalesce(string_agg(row_to_json(t)::text,chr(10) order by row_to_json(t)::text),'')) from ${table} t`).join(' union all ')).split(/\r?\n/).sort().join('\n');
}
function client() { return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }); }
async function student() {
  const credentials = createStudentFixture(); fixtures.push(credentials);
  const auth = client(); const signup = await auth.auth.signUp(credentials); assert.ifError(signup.error);
  const id = signup.data.user?.id; assert.match(id, /^[0-9a-f-]{36}$/);
  sql(`update auth.users set email_confirmed_at=now() where id='${id}';
    update public.profiles set display_name='Moderation API fixture',is_discoverable=true,onboarding_completed_at=now() where id='${id}';`);
  const login = await auth.auth.signInWithPassword(credentials); assert.ifError(login.error);
  return { id, client: auth, token: login.data.session.access_token };
}
async function api(user, name, args = {}) {
  const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
    method: 'POST', headers: { apikey: key, Authorization: `Bearer ${user.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args), signal: AbortSignal.timeout(15000),
  });
  const body = await response.text();
  return { status: response.status, data: body ? JSON.parse(body) : null };
}
async function rpc(user, name, args = {}) {
  const result = await api(user, name, args); assert.ok([200,204].includes(result.status), JSON.stringify(result)); return result.data;
}
async function concurrentResponses(calls) {
  // Drain both requests even on transport failure before cleaning up fixtures.
  const results = await Promise.allSettled(calls.map(call => api(...call)));
  return results.map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}
async function denied(user, name, args = {}) {
  const result = await api(user, name, args); assert.equal(result.status, 403); assert.equal(result.data.code, '42501');
}
function grant(user, role, enabled = true) {
  assert.ok(['moderator', 'admin'].includes(role));
  sql(`select safety_private.assign_staff_role('${user.id}','${role}',${enabled},'Disposable local API test assignment')`);
}
function escalatedReports(reporter, target, count) {
  const reports = Array.from({ length: count }, () => randomUUID());
  reports.forEach(id => sql(`insert into safety_private.reports(id,reporter_id,reported_profile_id,operation_id,target_type,reason,details,payload_hash,evidence,triage_status)
    values('${id}','${reporter.id}','${target.id}',gen_random_uuid(),'student','spam','',extensions.digest('${id}','sha256'),'{}','escalated')`));
  return reports;
}
async function reportWarning(actor, reportId) {
  const context = await rpc(actor, 'get_moderation_enforcement', { p_report_id: reportId });
  assert.equal(context.can_act, true);
  return { p_report_id: reportId, p_operation_id: randomUUID(), p_expected_version: context.version,
    p_kind: 'warn', p_reason: 'Please follow the community rules.', p_review_updated_at: null,
    p_expected_warning_count: context.warning_count };
}
async function checkSecondWarning(target, winner, loser, receipt, conflict) {
  assert.equal(receipt.status, 200);
  assert.equal(receipt.data.warning_count, 2);
  assert.equal(receipt.data.automatic_suspension, false);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.code, 'PT409');
  assert.deepEqual(await rpc(...winner), receipt.data);
  assert.equal((await api(...loser)).status, 409);
  const standing = await rpc(target, 'get_my_account_standing');
  assert.equal(standing.warning_count, 2);
  assert.equal(standing.suspended, false);
  assert.equal((await rpc(target, 'get_my_notifications_v2')).length, 2);
}
async function checkMixedWarnings(reporter, admin, colleague, directFirst) {
  const target = await student();
  const [first, second] = escalatedReports(reporter, target, 2);
  await rpc(admin, 'enforce_moderation_report', await reportWarning(admin, first));
  // Both admins load one warning before either confirms. Exercise each commit
  // order explicitly so scheduler timing cannot hide an unprotected path.
  const report = await reportWarning(admin, second);
  const profile = await rpc(colleague, 'get_admin_student_profile', { p_profile_id: target.id });
  assert.equal(report.p_expected_warning_count, 1);
  assert.equal(profile.warning_count, 1);
  const reportCall = [admin, 'enforce_moderation_report', report];
  const directCall = [colleague, 'take_direct_moderation_action', {
    p_target_type: 'student', p_target_id: target.id, p_operation_id: randomUUID(), p_kind: 'warn',
    p_reason: 'Please correct your profile.', p_updated_at: profile.updated_at,
    p_expected_warning_count: profile.warning_count,
  }];
  const [winner, loser] = directFirst ? [directCall, reportCall] : [reportCall, directCall];
  const receipt = await api(...winner);
  const conflict = await api(...loser);
  await checkSecondWarning(target, winner, loser, receipt, conflict);
}

async function main() {
  const before = fingerprint();
  try {
    const reporter = await student(), target = await student(), mod = await student(), admin = await student(), colleague = await student();
    grant(mod,'moderator'); grant(admin,'admin'); grant(colleague,'admin');
    const reports = escalatedReports(reporter, target, 10);
    const action = (index, kind='warn') => ({ p_report_id: reports[index], p_operation_id: randomUUID(), p_expected_version: 0,
      p_kind: kind, p_reason: 'Please follow the community rules.', p_review_updated_at: null });
    const confirmed = { ...action(0), p_expected_warning_count: 0 };
    await denied(reporter,'enforce_moderation_report',confirmed);
    await denied(mod,'enforce_moderation_report',confirmed);
    assert.ifError((await target.client.auth.updateUser({ data: { role: 'admin', warning_count: 0, suspended_until: null } })).error);
    await denied(target,'enforce_moderation_report',confirmed);
    pass('ordinary accounts, editable metadata and moderator roles cannot enforce');

    const first = action(0);
    await denied(mod,'enforce_moderation_report',first);
    const receipts = await concurrentResponses([[admin,'enforce_moderation_report',first],
      [admin,'enforce_moderation_report',{...first,p_expected_warning_count:0}]]);
    assert.equal(receipts[0].status,200);assert.deepEqual(receipts[0],receipts[1]);assert.equal(receipts[0].data.warning_count,1);
    assert.equal((await api(admin,'enforce_moderation_report',{ ...first,p_kind:'suspend_7_days' })).status,400);
    assert.equal((await api(colleague,'enforce_moderation_report',{ ...action(0),p_expected_version:1,p_expected_warning_count:1 })).status,409);
    assert.equal((await api(colleague,'enforce_moderation_report',action(1))).status,409);
    pass('simultaneous exact retries count one warning and changed/repeated actions are rejected');

    assert.deepEqual((await rpc(target,'get_my_account_standing')).notices,[]);
    assert.ok(Array.isArray(await rpc(target,'get_request_feed')));
    const warnings=await rpc(target,'get_my_notifications_v2');
    assert.equal(warnings.length,1);assert.equal(warnings[0].event_type,'account_warning');
    assert.equal(warnings[0].navigation_key,'account_notice');
    assert.ok(warnings[0].body.includes(first.p_reason));
    for(const field of ['actor_id','request_id','offer_id','conversation_id','message_id'])assert.equal(warnings[0][field],null);
    assert.equal(await rpc(target,'get_my_notification_unread_count_v2'),1);
    assert.deepEqual(await rpc(reporter,'get_my_notifications_v2'),[]);
    assert.deepEqual(await rpc(target,'get_my_notifications'),[]);
    assert.equal(await rpc(target,'mark_all_my_notifications_read'),0);
    assert.equal(await rpc(target,'get_my_notification_unread_count_v2'),1);
    await rpc(target,'mark_my_notification_read',{p_notification_id:warnings[0].id});
    assert.equal(await rpc(target,'get_my_notification_unread_count_v2'),0);
    assert.equal((await rpc(target,'get_my_notifications_v2')).length,1);
    pass('warnings deliver once to the private bell inbox without gating access, leaking identities or breaking older clients');

    const calls = [
      [admin, 'enforce_moderation_report', await reportWarning(admin, reports[1])],
      [colleague, 'enforce_moderation_report', await reportWarning(colleague, reports[2])],
    ];
    for (const call of calls) assert.equal(call[2].p_expected_warning_count, 1);
    const responses = await concurrentResponses(calls);
    const winner = responses.findIndex(response => response.status === 200);
    assert.notEqual(winner, -1);
    const loser = 1 - winner;
    await checkSecondWarning(target, calls[winner], calls[loser], responses[winner], responses[loser]);
    const [actor, endpoint, stale] = calls[loser];
    const fresh = await reportWarning(actor, stale.p_report_id);
    assert.equal(fresh.p_expected_version, stale.p_expected_version);
    assert.equal(fresh.p_expected_warning_count, 2);
    assert.equal((await rpc(actor, endpoint, fresh)).automatic_suspension, true);
    let standing = await rpc(target,'get_my_account_standing'); assert.equal(standing.suspended,true);
    assert.equal(standing.warning_count,3); assert.equal(standing.notices.length,3);
    pass('distinct report warnings require fresh confirmation before a third warning suspends');
    await checkMixedWarnings(reporter, admin, colleague, true);
    await checkMixedWarnings(reporter, admin, colleague, false);
    pass('direct and report warnings reject the stale confirmation in both commit orders');

    for (const [name,args] of [['get_request_feed',{}],['get_my_conversations',{}],['start_direct_conversation',{p_other_profile_id:reporter.id}],['get_my_moderation_access',{}]]) {
      const result=await api(target,name,args); assert.equal(result.status,403,JSON.stringify(result.data)); assert.equal(result.data.code,'PT403');
    }
    const direct = await target.client.from('profiles').select('id'); assert.ifError(direct.error); assert.deepEqual(direct.data,[]);
    const directCourses = await target.client.from('courses').select('id'); assert.ifError(directCourses.error); assert.deepEqual(directCourses.data,[]);
    const own = await target.client.auth.getUser(); assert.ifError(own.error);
    assert.equal(own.data.user.id,target.id,'JWT is still valid; live DB enforcement denies access');
    assert.equal((await rpc(reporter,'get_my_account_standing')).warning_count,0);
    assert.ok(standing.notices.every(n => !('actor_id' in n) && !('reporter_id' in n)));
    pass('old valid JWTs cannot access RPCs or direct tables, while own notices and other accounts remain available');

    await rpc(target,'acknowledge_account_notice',{p_through:standing.notices[0].created_at});
    assert.equal((await rpc(target,'get_my_account_standing')).notices.length,0);
    sql(`update safety_private.account_standing set suspended_until=now()-interval '1 second' where profile_id='${target.id}'`);
    assert.equal((await rpc(target,'get_my_account_standing')).suspended,false);
    assert.ok(Array.isArray(await rpc(target,'get_request_feed')));
    for(let i=3;i<6;i++) await rpc(admin,'enforce_moderation_report',await reportWarning(admin,reports[i]));
    standing=await rpc(target,'get_my_account_standing'); assert.equal(standing.warning_count,6); assert.equal(standing.suspended,true);
    pass('notice acknowledgement is private, expiry restores access and the next three warnings start another suspension');

    const manual = await rpc(admin,'enforce_moderation_report',action(6,'suspend_7_days'));
    assert.equal(manual.warning_count,6); assert.equal(manual.automatic_suspension,false);
    const reviewId = randomUUID();
    sql(`insert into course_reviews_private.reviews(id,course_code,term_id,author_id,difficulty,workload,recommend,comment)
      select '${reviewId}',code,term_id,'${target.id}',3,4,true,'Disposable review for incident deduplication.' from public.courses limit 1;
      update safety_private.reports set target_type='course_review',course_review_id='${reviewId}' where id in ('${reports[8]}','${reports[9]}')`);
    const viewBefore = Number(sql(`select count(*) from safety_private.report_views where report_id='${reports[8]}'`));
    const reviewWarning = await reportWarning(admin,reports[8]);
    assert.equal(Number(sql(`select count(*) from safety_private.report_views where report_id='${reports[8]}'`)),viewBefore+1);
    assert.equal((await rpc(admin,'enforce_moderation_report',reviewWarning)).warning_count,7);
    assert.equal((await api(colleague,'enforce_moderation_report',await reportWarning(colleague,reports[9]))).status,409);
    grant(admin,'admin',false);
    await denied(admin,'enforce_moderation_report',reviewWarning);
    pass('manual suspension preserves totals, duplicate incident reports cannot double-warn, evidence reads audit, and revoked admins cannot act');
  } finally {
    if (fixtures.length) {
      const emails = fixtures.map(({ email }) => { assert.match(email, /^journey-[0-9a-f-]{36}@sfu\.ca$/); return `'${email}'`; }).join(',');
      sql(`begin;
        create temporary table moderation_fixture_users on commit drop as select id from auth.users where email in (${emails});
        create temporary table moderation_fixture_reports on commit drop as select id from safety_private.reports
          where reporter_id in (select id from moderation_fixture_users) or reported_profile_id in (select id from moderation_fixture_users);
        delete from safety_private.direct_action_receipts where actor_id in (select id from moderation_fixture_users);
        delete from safety_private.enforcement_actions where report_id in (select id from moderation_fixture_reports);
        delete from safety_private.account_standing where profile_id in (select id from moderation_fixture_users);
        delete from safety_private.report_views where report_id in (select id from moderation_fixture_reports);
        delete from safety_private.report_decisions where report_id in (select id from moderation_fixture_reports);
        delete from safety_private.staff_role_events where profile_id in (select id from moderation_fixture_users);
        delete from safety_private.staff_roles where profile_id in (select id from moderation_fixture_users);
        commit;`);
      cleanupStudentFixtures(fixtures);
    }
    assert.equal(fingerprint(), before, 'Preserve all existing Auth, public and private data');
    pass('temporary staff assignments and fixtures removed; original data fingerprints match');
  }
  console.log(`Moderation enforcement API checks passed: ${checks}`);
}
main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
