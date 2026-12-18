/* global __dirname */
// Privileged API checks use disposable local accounts only. Never accepts hosted URLs.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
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
async function denied(user, name, args = {}) {
  const result = await api(user, name, args); assert.equal(result.status, 403); assert.equal(result.data.code, '42501');
}
function grant(user, role, enabled = true) {
  assert.ok(['moderator', 'admin'].includes(role));
  sql(`select safety_private.assign_staff_role('${user.id}','${role}',${enabled},'Disposable local API test assignment')`);
}
async function checkConcurrentLinks(target, admin) {
  const lookup = { p_profile_id: target.id };
  const links = {
    p_linkedin_value: 'https://www.linkedin.com/in/clu-fixture', p_linkedin_visible: true,
    p_instagram_value: 'clu_original', p_instagram_visible: true,
  };
  await rpc(target, 'replace_my_profile_social_links', links);
  const parentTime = () => sql(`select updated_at from public.profiles where id='${target.id}'`);
  const originalTime = parentTime();
  const before = await rpc(admin, 'get_admin_student_profile', lookup);
  // Both requests are time-bounded. Wait for both even on a failure so the
  // fixture cleanup never races the other request.
  const [direct, replacement] = await Promise.allSettled([
    target.client.from('profile_social_links').update({ value: 'clu_direct' })
      .eq('profile_id', target.id).eq('platform', 'instagram').select('value').abortSignal(AbortSignal.timeout(15000)),
    rpc(target, 'replace_my_profile_social_links', {
      ...links, p_linkedin_value: 'https://www.linkedin.com/in/clu-replaced', p_instagram_value: 'clu_replaced',
    }),
  ]);
  if (direct.status === 'rejected') throw direct.reason;
  if (replacement.status === 'rejected') throw replacement.reason;
  assert.ifError(direct.value.error);
  assert.deepEqual(direct.value.data, [{ value: 'clu_direct' }]);
  const after = await rpc(admin, 'get_admin_student_profile', lookup);
  assert.equal(after.evidence.linkedin, 'https://www.linkedin.com/in/clu-replaced');
  assert.ok(['clu_direct', 'clu_replaced'].includes(after.evidence.instagram));
  assert.notEqual(after.updated_at, before.updated_at);
  assert.equal(parentTime(), originalTime);
  pass('concurrent direct Instagram and replacement edits both succeed without writing the parent profile');
}

// Use only sessions created by this fixture on the fixed loopback stack.
function asStudent(user) {
  const session = sql(`select id from auth.sessions where user_id='${user.id}' order by created_at desc limit 1`);
  assert.match(session, /^[0-9a-f-]{36}$/);
  return `set local "request.jwt.claim.sub" = '${user.id}';
    set local "request.jwt.claims" = '{"sub":"${user.id}","role":"authenticated","session_id":"${session}"}';
    set local role authenticated;`;
}
async function holdTransaction(setup, check) {
  const child = spawn('psql', ['-X', '-qAt', '-w', '-h', '127.0.0.1', '-p', process.env.CAMPUSCLUTCH_TEST_DB_PORT || '54322',
    '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
    timeout: 25000, windowsHide: true,
    env: { ...process.env, PGHOSTADDR:'127.0.0.1', PGPASSWORD:'postgres', PGCONNECT_TIMEOUT:'5' },
  });
  const done = once(child, 'close');
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  try {
    // The first row appears only once the database actually holds the lock.
    const ready = once(child.stdout, 'data');
    child.stdin.write(`begin; set local statement_timeout='5s'; set local idle_in_transaction_session_timeout='20s';
      ${setup}
      select 'ready';\n`);
    const [line] = await Promise.race([ready, done]);
    assert.equal(String(line).trim(), 'ready', errors);
    await check();
  } finally {
    if (child.stdin.writable) child.stdin.end('rollback;\n');
    const [code] = await done;
    assert.equal(code, 0, errors);
  }
}
async function checkReviewLocks(target, admin) {
  const reviewer = asStudent(admin), owner = asStudent(target);
  const blockedEdit = () => sql(`begin; ${owner} set local lock_timeout='200ms';
    do $$begin
      update public.profile_social_links set value='must_wait' where profile_id='${target.id}' and platform='instagram';
      raise exception 'Expected the concurrent edit to wait';
    exception when lock_not_available then null; end$$; rollback;`);
  await holdTransaction(`update public.profiles set display_name='Pending rename' where id='${target.id}';`, async () => {
    blockedEdit();
    const result = await api(admin, 'get_direct_moderation_context', {p_target_type:'student',p_target_id:target.id});
    assert.equal(result.data.code, 'PT409');
  });
  await holdTransaction(`${reviewer} do $$begin perform public.get_admin_student_profile('${target.id}'); end$$;`, async () => {
    await rpc(admin, 'get_admin_student_profile', {p_profile_id:target.id});
    blockedEdit();
  });
  await holdTransaction(`${reviewer} do $$begin perform public.get_direct_moderation_context('student','${target.id}'); end$$;`, () => {
    assert.equal(sql(`select is_sfu_verified from public.profiles where id='${target.id}'`), 't');
    // Clearing a badge outside account deletion must still respect the review lock.
    sql(`begin; set local "request.jwt.claims" = '{}';
      do $$begin
        update public.profiles set is_sfu_verified=false where id='${target.id}';
        raise exception 'Expected badge update to conflict with the review';
      exception when lock_not_available then null; end$$; rollback;`);
    assert.equal(sql(`begin; ${owner}
      do $$begin
        if public.begin_my_account_deletion('${randomUUID()}',repeat('d',64),'DELETE')->>'accepted' is distinct from 'true' then
          raise exception 'Expected account deletion to succeed';
        end if;
      end$$;
      reset role;
      select deleted_at is not null and not is_sfu_verified from public.profiles where id='${target.id}';
      rollback;`), 't');
  });
  pass('pending renames exclude edits, reviewers share stable reads and legacy reads permit deletion');
}
async function checkConcurrentWarnings(target, admin, mod, action) {
  const name = 'take_direct_moderation_action';
  const lookup = { p_profile_id: target.id };
  const attempt = { ...action, p_operation_id: randomUUID(), p_expected_warning_count: 1 };
  await denied(target, name, attempt);
  await denied(mod, name, attempt);
  grant(mod, 'admin');
  const admins = [admin, mod];
  const contexts = await Promise.all(admins.map(actor => rpc(actor, 'get_admin_student_profile', lookup)));
  const actions = contexts.map(context => {
    assert.equal(context.warning_count, 1);
    return { ...action, p_operation_id: randomUUID(), p_updated_at: context.updated_at,
      p_expected_warning_count: context.warning_count };
  });
  // Both confirmations describe a second warning. Only one may commit.
  const results = await Promise.allSettled(admins.map((actor, index) => api(actor, name, actions[index])));
  const responses = results.map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const winner = responses.findIndex(response => response.status === 200);
  assert.equal(responses[1 - winner].data.code, 'PT409');
  const receipt = responses[winner].data;
  assert.equal(receipt.warning_count, 2);
  assert.equal(receipt.automatic_suspension, false);
  assert.deepEqual(await rpc(admins[winner], name, actions[winner]), receipt);
  const after = await rpc(admin, 'get_admin_student_profile', lookup);
  assert.equal(after.warning_count, 2);
  assert.equal(after.suspended_until, null);
  assert.equal((await rpc(target, 'get_my_notifications_v3')).length, 2);
  pass('concurrent second warnings yield one replayable decision, one stale confirmation and no suspension');
}
async function main() {
  const before=fingerprint();
  try {
    const target=await student(), admin=await student(), mod=await student();
    grant(admin,'admin');grant(mod,'moderator');
    const args={p_target_type:'student',p_target_id:target.id};
    await denied(target,'get_direct_moderation_context',args);await denied(mod,'get_direct_moderation_context',args);
    const name = 'Hidden fixture ' + target.id.slice(0, 8);
    sql(`update public.profiles set display_name='${name}', is_discoverable=false where id='${target.id}'`);
    const lookup = { p_profile_id: target.id };
    for (const actor of [target, mod]) {
      await denied(actor, 'list_admin_student_profiles');
      await denied(actor, 'get_admin_student_profile', lookup);
    }
    const directory = await rpc(admin, 'list_admin_student_profiles', { p_search: name });
    assert.deepEqual(directory.map(row => row.profile_id), [target.id]);
    await checkConcurrentLinks(target, admin);
    await checkReviewLocks(target, admin);
    const context = await rpc(admin, 'get_admin_student_profile', lookup);
    assert.equal(context.label, name);
    assert.equal(context.is_discoverable, false);
    assert.equal(context.updated_at, (await rpc(admin,'get_direct_moderation_context',args)).updated_at);
    pass('only the admin can find and inspect a hidden profile and load its action version');
    const action={...args,p_operation_id:randomUUID(),p_kind:'warn',p_reason:'Please follow the community rules.',p_updated_at:context.updated_at};
    await denied(target,'take_direct_moderation_action',action);await denied(mod,'take_direct_moderation_action',action);
    pass('real student and moderator JWTs cannot inspect or execute direct actions');
    const receipts=await Promise.all([rpc(admin,'take_direct_moderation_action',action),rpc(admin,'take_direct_moderation_action',action)]);
    assert.deepEqual(receipts[0],receipts[1]);assert.equal(receipts[0].warning_count,1);
    const notices=await rpc(target,'get_my_notifications_v3');assert.equal(notices.length,1);assert.ok(notices[0].body.includes(action.p_reason));
    assert.equal((await api(admin,'take_direct_moderation_action',{...action,p_reason:'A different explanation for this operation.'})).status,400);
    pass('simultaneous identical submissions produce one warning and one explained notification');
    await checkConcurrentWarnings(target, admin, mod, action);
    const reviewId=randomUUID();
    sql(`insert into course_reviews_private.reviews(id,course_code,term_id,author_id,difficulty,workload,recommend,comment)
      select '${reviewId}',code,term_id,'${target.id}',4,5,true,'Disposable direct moderation review.' from public.courses limit 1;`);
    const reviewContext=await rpc(admin,'get_direct_moderation_context',{p_target_type:'course_review',p_target_id:reviewId});
    assert.equal(reviewContext.evidence.difficulty,4);assert.equal(reviewContext.evidence.workload,5);assert.equal(JSON.stringify(reviewContext).includes(target.id),false);
    const remove={p_target_type:'course_review',p_target_id:reviewId,p_operation_id:randomUUID(),p_kind:'remove_review',p_reason:'Please revise the misleading claims in this review.',p_updated_at:reviewContext.updated_at};
    const removed=await rpc(admin,'take_direct_moderation_action',remove);assert.deepEqual(await rpc(admin,'take_direct_moderation_action',remove),removed);
    assert.equal(sql(`select removed_at is not null from course_reviews_private.reviews where id='${reviewId}'`),'t');
    assert.ok((await rpc(target,'get_my_notifications_v3')).some(item=>item.title==='Course review removed'&&item.body.includes(remove.p_reason)));
    pass('review author stays anonymous; removal retry reconciles and author receives explanation');
    const requestId=await rpc(target,'save_my_request',{p_request_id:null,p_payload:{category:'delivery',title:'Direct API fixture',description:'A disposable testing request.',
      campus_id:sql('select id from public.campuses limit 1'),room_location:'Library',deadline_at:new Date(Date.now()+86400000).toISOString(),points:10,item_size:'medium',
      details:{pickup_location:'Cafe',dropoff_location:'Library'}}});
    const requestContext=await rpc(admin,'get_direct_moderation_context',{p_target_type:'request',p_target_id:requestId});
    const requestAction={p_target_type:'request',p_target_id:requestId,p_operation_id:randomUUID(),p_kind:'remove_request',p_reason:'This request does not meet the community rules.',p_updated_at:requestContext.updated_at};
    const r=await rpc(admin,'take_direct_moderation_action',requestAction);assert.equal(r.kind,'remove_request');
    assert.deepEqual(await rpc(admin,'take_direct_moderation_action',requestAction),r);
    assert.ok((await rpc(target,'get_my_notifications_v3')).some(item=>item.title==='Request removed'&&item.body.includes(requestAction.p_reason)));
    pass('request removal REST action and receipt retry both succeed with explained notification');
    grant(admin,'admin',false);await denied(admin,'take_direct_moderation_action',action);
    await denied(admin, 'list_admin_student_profiles');
    await denied(admin, 'get_admin_student_profile', lookup);
    pass('revoked admin cannot even replay a privileged receipt');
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
  console.log(`Direct moderation API checks passed: ${checks}`);
}
main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
