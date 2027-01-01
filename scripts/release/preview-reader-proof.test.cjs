/* global __dirname */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { badgeFile, noticeFile, project, stagedBadges } = require('./preview.cjs');
const { recoveryQuery, assertRecoveryBackend, readPreviewRows } = require('./preview-reader-proof.cjs');

test('only reviewed notice bodies qualify, including an installation before v3/v6', () => {
  const query = recoveryQuery();
  const source = file => fs.readFileSync(path.join(__dirname, '../../supabase/migrations', file), 'utf8')
    .replaceAll('\r\n', '\n');
  function digest(sql, name) {
    const parts = sql.replaceAll('create or replace function', 'create function').split('create function ' + name + '(');
    assert.equal(parts.length, 2);
    const body = parts[1].split('$$')[1];
    return createHash('sha256').update(body).digest('hex');
  }
  // Reader rollout and the later team lock are independent. During an
  // outage either reader pair could coexist with the original team code.
  const teams = source('20261227021000_request_teams.sql');
  const gate = source('20261231031342_team_deletion_order.sql').split('$guard$')[1];
  assert.match(gate, /retention_write_gate where singleton for share/);
  assert.match(gate, /lock table public.notifications in row exclusive mode/);
  const original = digest(teams, 'request_private.change_team');
  const guarded = digest(teams.replace(/  perform safety_private\.check_account_access\(\);/g,
    line => gate + line), 'request_private.change_team');
  assert.ok(query.includes(guarded) && !query.includes(original));
  for (const interruptedWeb of [false, true]) {
    const linked = recoveryQuery({ linkedRecovery: true, interruptedWeb });
    assert.equal(linked.includes('get_request_contact_v3'), interruptedWeb);
    assert.equal(linked.includes('get_request_offer_page_v6'), interruptedWeb);
    assert.ok(linked.replace(/\s+/g, ' ').includes(
      "case when exists (select from supabase_migrations.schema_migrations where version = '20261231031342') " +
      `then '${guarded}' else '${original}' end`));
    assert.equal(linked.split(original).length, 2, 'only the pre-lock branch may use the original team function');
  }

  for (const name of ['messaging_private.request_contact_v2', 'request_private.offer_page_v5']) {
    assert.ok(query.includes(digest(source(noticeFile), name)));
    assert.ok(!query.includes(digest(source(badgeFile), name)));
    assert.ok(!query.includes(digest(stagedBadges().toString(), name)));
  }
  for (const name of ['public.submit_my_request_offer_with_notice', 'request_private.submit_offer_with_notice']) {
    assert.ok(query.includes(digest(source(noticeFile), name)));
  }
  for (const name of ['public.get_request_contact', 'public.get_request_offer_page_v4',
    'messaging_private.request_contact', 'request_private.offer_page_v4', 'public.change_request_team',
    'request_private.change_team', 'request_private.finish_team', 'public.get_request_contact_v2',
    'public.get_request_offer_page_v5']) assert.ok(query.includes("'" + name + "'"), name);
  assert.doesNotMatch(query, /get_request_contact_v3|get_request_offer_page_v6|schema_migrations/);
  assert.match(query, /n\.action_id = COALESCE\(o\.reoffer_id, o\.id\) AND n\.offer_round = o\.offer_round/);
  for (const check of ['security_invoker=true', 'has_any_column_privilege', 'has_table_privilege',
    "has_function_privilege('authenticated'", "not has_function_privilege('anon'",
    "not has_function_privilege('service_role'", 'pg_get_function_identity_arguments', 'pg_get_viewdef',
    't.relrowsecurity', 'no_client_badge_notices', 'p.prosrc', 'p.prosecdef', 'p.proconfig']) {
    assert.ok(query.includes(check), check);
  }
});

function linkedWorkdir(t, ref = project) {
  const directory = path.resolve('isolated Preview fixture');
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, encoding) =>
    file === path.join(directory, 'supabase/.temp/project-ref') ? ref : read(file, encoding));
  return directory;
}

test('the linked CLI pins the Preview project, Management API and agent JSON format', async t => {
  const directory = linkedWorkdir(t);
  const sql = 'select true as ready';
  const rows = [{ ready: true }];
  const calls = [];
  const result = await readPreviewRows(directory, sql, (args, target) => {
    calls.push({ args, target });
    return args[0] === '--version' ? '2.109.1\n' : JSON.stringify({ boundary: 'fixture', rows, warning: 'fixture' });
  });
  assert.deepEqual(result, rows);
  const target = {
    SUPABASE_PROJECT_ID: project, SUPABASE_PROFILE: 'supabase', SUPABASE_API_URL: 'https://api.supabase.com',
  };
  assert.deepEqual(calls, [
    { args: ['--version'], target },
    { args: ['db', 'query', '--linked', '--workdir', directory, '--output', 'json', '--agent', 'yes', sql], target },
  ]);
});

test('the pinned Preview CLI runs only a single metadata query and needs a definite yes', async t => {
  const directory = linkedWorkdir(t);
  const calls = [];
  const check = (output, interruptedWeb = false) => assertRecoveryBackend(directory, { interruptedWeb, cli: args => {
    calls.push(args);
    return args[0] === '--version' ? '2.109.1\n' : output;
  } });
  await check(JSON.stringify({ rows: [{ ready: true }] }));
  assert.deepEqual(calls, [['--version'], [
    'db', 'query', '--linked', '--workdir', directory, '--output', 'json', '--agent', 'yes', recoveryQuery({ linkedRecovery: true }),
  ]]);
  await check(JSON.stringify({ rows: [{ ready: true }] }), true);
  assert.equal(calls.at(-1).at(-1), recoveryQuery({ linkedRecovery: true, interruptedWeb: true }));
  assert.match(calls.at(-1).at(-1), /and not exists \([^]*'get_request_contact_v3', 'get_request_offer_page_v6'/);
  for (const rows of [[], [{ ready: false }], [{ ready: null }], [{ ready: 'true' }],
    [{ ready: true }, { ready: true }]]) {
    await assert.rejects(check(JSON.stringify({ rows })), /notice-aware/);
  }
  for (const result of [{}, [{ ready: true }], { error: 'failed', rows: [{ ready: true }] }]) {
    await assert.rejects(check(JSON.stringify(result)), { message: 'Invalid Supabase CLI response' });
  }
  await assert.rejects(check('sensitive CLI output'), { message: 'Invalid Supabase CLI response' });
  await assert.rejects(assertRecoveryBackend(directory, { cli: () => { throw new Error('sensitive CLI failure'); } }),
    { message: 'Supabase CLI failed to verify Preview' });
});

test('an unlinked, wrong or unexpected target stops before the query', async t => {
  const directory = linkedWorkdir(t, 'wrong-project');
  await assert.rejects(assertRecoveryBackend('', { cli: assert.fail }), /workdir/);
  await assert.rejects(assertRecoveryBackend(directory, { cli: assert.fail }), /linked to Clu Preview/);
  t.mock.restoreAll();
  linkedWorkdir(t);
  await assert.rejects(assertRecoveryBackend(directory, { cli: args => {
    assert.deepEqual(args, ['--version']);
    return '2.109.2';
  } }), /CLI version/);
});
