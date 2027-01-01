/* global __dirname */
const test = require('node:test');
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { eligible, target, prepare, project, expoProject, deferred, checkDeletionPreflight,
  assertPilotPermissions, checkServedPilotPermissions, checkServedTeamClient, checkTeamRecovery,
  verifyPilotRestore, verifyStandby, recordStandby, assertBadgeFreeReads } = require('./preview.cjs');
const { checkVersions, submitOrResume, waitForApk } = require('./preview-apk.cjs');
const { checkTeamClient, checkTeamSource } = require('./request-team-client.cjs');

const panelFixture = "function panel(t) { return [() => t('complete'), () => t('leave', offer)]; }";
const dispatchFixture = "function select(a){if(!r||'add'!==a&&'complete'!==a&&'leave'!==a)return;(0,m.changeRequestTeam)(u,r,a,id)}";
const teamFixture = `
    function map(r) { return [r.team_revision, r.selected_helper_count]; }
    function save(r, a) {
      return db.rpc('change_request_team', {
        p_request_id:r.id, p_action:a, p_expected_round:r.round, p_expected_points:r.points,
        p_expected_revision:r.rev, p_offer_id:r.offer, p_replace_id:null
      });
    }
    function poster() { (0,m.changeRequestTeam)(u,r,'cancel'); }
    ${panelFixture}
    ${dispatchFixture}
  `;

test('Preview requires team settlement on the actual source and the exported web client', () => {
  checkTeamSource();
  const entry = teamFixture;
  const verify = source => checkTeamClient({ 'entry-minified.js': source });
  verify(entry);
  // Metro can shorten the offer variable while preserving the optional ID read.
  verify(entry.replace('u,r,a,id', 'u,r,a,o?.id,x').replace("'leave', offer", "'leave', e"));
  for (const missing of ['', ',undefined', ',null', ',void 0']) {
    assert.throws(() => verify(entry.replace('u,r,a,id', 'u,r,a' + missing)), /team support/);
    assert.throws(() => verify(entry.replace("'leave', offer", "'leave'" + missing)), /team support/);
  }
  for (const token of ['change_request_team', 'p_expected_revision', 'team_revision', 'selected_helper_count',
    "'cancel'", "'complete'", "'leave'", 'changeRequestTeam)(u,r,a,id']) {
    // Comments, inactive UI copy and older single-helper calls are insufficient.
    assert.throws(() => verify(entry.replace(token, token.replace(/[a-z]/, 'X')) + '//' + token), /team support/);
  }
  assert.throws(() => verify(entry.replace("t('leave'", "other('leave'")), /team support/);
  assert.throws(() => verify("db.rpc('complete_my_request');"), /team support/);
  assert.throws(() => verify(entry + '{'), /Cannot verify/);
});

test('both team selectors must guard the dynamic dispatch in source and Metro output', () => {
  const file = 'src/components/RequestOffers.tsx';
  const source = fs.readFileSync(file, 'utf8');
  const rest = teamFixture.replace(dispatchFixture, '');
  const checkSource = code => checkTeamClient({ [file]: code, 'fixture.js': rest });
  const checkBundle = dispatch => checkTeamClient({ 'entry-minified.js': rest + dispatch });
  checkSource(source);
  checkBundle(dispatchFixture);
  for (const action of ['complete', 'leave']) {
    assert.throws(() => checkSource(source.replace(" || action === '" + action + "'", '')), /team support/);
    assert.throws(() => checkBundle(dispatchFixture.replace("&&'" + action + "'!==a", '')), /team support/);
  }
  assert.throws(() => checkBundle(dispatchFixture.replace("'leave'!==a", "'leave'!==b")), /team support/);
  assert.throws(() => checkBundle(dispatchFixture.replace('a,id', 'b,id')), /team support/);
  assert.throws(() => checkBundle('function select(a) { (0,m.changeRequestTeam)(u,r,a,id); }'), /team support/);
});

test('Android Metro dispatch must yield the guarded team call with the selected offer ID', () => {
  const dispatch = "function* select(e,o){if(!n||'add'!==e&&'replace'!==e&&'remove'!==e&&'complete'!==e&&'leave'!==e)return;yield(0,y.changeRequestTeam)(H,n,e,o?.id,u)}";
  const verify = body => checkTeamClient({ 'entry-android.js': teamFixture.replace(dispatchFixture, body) });
  verify(dispatch);
  for (const [old, next] of [
    ["&&'complete'!==e", ''], ["&&'leave'!==e", ''], ["'leave'!==e", "'leave'!==o"],
    ['n,e,o?.id', 'n,o,o?.id'], ['o?.id', 'undefined'], ['o?.id', 'o?.name'],
    ['yield', 'yield*'], ['yield', 'const untrusted=yield'], ['yield', 'return yield'],
  ]) assert.throws(() => verify(dispatch.replace(old, next)), /team support/);
});

test('team actions share a callback binding across nested panel handlers', () => {
  const verify = panel => checkTeamClient({ 'entry-minified.js': teamFixture.replace(panelFixture, panel) });
  verify("function panel({team:t}) { return [() => t('complete'), () => () => t('leave', offer)]; }");
  assert.throws(() => verify("function panel(t) { return () => t('complete'); } " +
    "function unrelated(t, offer) { return t('leave', offer); }"), /team support/);
  assert.throws(() => verify("function panel(t) { return [() => t('complete'), t => t('leave', offer)]; }"), /team support/);
  assert.throws(() => verify("function panel() { return [() => t('complete'), () => t('leave', offer)]; }"), /team support/);
});

test('the live fallback serves the same Preview team client on sign-in and all request routes', async () => {
  const host = 'https://clu--pilot.expo.app';
  const path = '/_expo/static/js/web/entry-' + 'a'.repeat(32) + '.js';
  const tag = '<script src="' + path + '" defer></script>';
  const bundle = 'const backend=' + JSON.stringify(env.EXPO_PUBLIC_SUPABASE_URL) + ';' + teamFixture;
  const seen = [];
  const serve = (overrides = {}) => async (url, options) => {
    assert.equal(new URL(url).origin, host);
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.cache, 'no-store');
    const route = new URL(url).pathname;
    seen.push(route);
    const script = route === path;
    const { body, status, type } = overrides[route] ?? {};
    return new Response(body ?? (script ? bundle : tag), {
      status: status ?? 200, headers: { 'Content-Type': type ?? (script ? 'application/javascript' : 'text/html') },
    });
  };
  assert.equal(await checkServedTeamClient(serve()), path);
  assert.deepEqual(seen, ['/sign-in', '/requests', '/requests/offers', '/requests/00000000-0000-4000-8000-000000000001', path]);
  assert.equal(await checkTeamRecovery(serve()), path);
  const androidOnly = overrides => (url, options) =>
    serve(options.headers['User-Agent'].includes('Android') ? overrides : {})(url, options);
  await assert.rejects(checkTeamRecovery(androidOnly({ '/requests/offers': { status: 503 } })), /Unavailable/);
  await assert.rejects(checkTeamRecovery(androidOnly({ [path]: { body: bundle.replace("'leave'", "'quit'") } })), /team support/);
  for (const [override, error] of [
    [{ '/sign-in': { status: 503 } }, /Unavailable/],
    [{ '/requests': { body: tag.replace(path, 'https://outside.invalid' + path) } }, /Expo entry/],
    [{ '/requests/offers': { body: tag.replace('aaaa', 'bbbb') } }, /different builds/],
    [{ [path]: { status: 404 } }, /Unavailable/],
    [{ [path]: { type: 'text/html' } }, /content/],
    [{ [path]: { body: teamFixture } }, /backend/],
    [{ [path]: { body: bundle.replace("'leave'", "'quit'") } }, /team support/],
  ]) await assert.rejects(checkServedTeamClient(serve(override)), error);
});

test('pilot restoration verifies the approved entry on both clients without backend or alias changes', async t => {
  const digest = body => require('node:crypto').createHash('sha256').update(body).digest('hex');
  const entry = '/_expo/static/js/web/entry-' + 'a'.repeat(32) + '.js';
  const bundle = 'const backend=' + JSON.stringify(env.EXPO_PUBLIC_SUPABASE_URL) + ';' + teamFixture +
    "db.rpc('get_request_offer_page_v4'); contact('get_request_contact');";
  const seen = new Set();
  const serve = (mobile = bundle, permissions = true) => async (url, options) => {
    const { origin, pathname } = new URL(url);
    assert.ok(['https://clu--or1170q9ix.expo.app', 'https://clu--pilot.expo.app'].includes(origin));
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    const android = options.headers['User-Agent']?.includes('Android');
    if (pathname === entry) {
      seen.add(origin + (android ? '/android' : '/desktop'));
      return new Response(android ? mobile : bundle, { headers: { 'Content-Type': 'application/javascript' } });
    }
    return new Response(`<script src="${entry}" defer></script>`, { headers: {
      'Content-Type': 'text/html',
      'Permissions-Policy': permissions ? 'camera=(), geolocation=(), microphone=(), payment=(), usb=()' : '',
    } });
  };
  for (const id of ['or1170q9ix', 'pilot']) {
    assert.equal(await verifyPilotRestore(id, digest(bundle), serve()), entry);
  }
  assert.equal(seen.size, 4);
  const record = 'or1170q9ix.' + digest(bundle);
  assert.equal(await verifyStandby(record, serve()), 'https://clu--or1170q9ix.expo.app/sign-in');
  const now = Date.now();
  const checks = [];
  const tested = await recordStandby('or1170q9ix', digest(bundle), question => {
    checks.push(question);
    return 'yes';
  }, serve(), () => now);
  assert.match(checks[0], /Android Chrome.*both roles.*wallets/);
  assert.match(checks[1], /desktop.*both roles.*wallets/);
  assert.equal(tested, record + '.' + now);
  await assert.rejects(recordStandby('or1170q9ix', digest(bundle),
    question => question.includes('desktop') ? 'no' : 'yes', serve()), /Both signed-in/);
  const release = (value, at = now) => verifyStandby(value, serve(), { requireTest: true, clock: () => at });
  await release(tested);
  await assert.rejects(release(undefined), /independently tested/);
  await assert.rejects(release(record), /signed-in/);
  await assert.rejects(release(tested, now - 1), /signed-in/);
  await assert.rejects(release(tested, now + 86400000), /signed-in/);
  await assert.rejects(release('or1170q9ix.' + digest(bundle + ' ') + '.' + now), /digest/);
  for (const value of ['', 'pilot', 'account', 'external.test', 'bad/path']) {
    await assert.rejects(verifyStandby(value + '.' + digest(bundle), assert.fail), /independently tested/);
  }
  await assert.rejects(verifyStandby(record, serve(bundle + ' ')), /digest/);
  await assert.rejects(verifyStandby(record, (url, options) =>
    url.endsWith('/auth/social-callback') && options.headers['User-Agent']?.includes('Android')
      ? new Response(null, { status: 503 }) : serve()(url, options)), /Unavailable/);
  await assert.rejects(verifyPilotRestore('bad.example', digest(bundle), assert.fail), /deployment ID/);
  await assert.rejects(verifyPilotRestore('pilot', undefined, assert.fail), /SHA-256/);
  await assert.rejects(verifyPilotRestore('pilot', digest(bundle), serve(bundle, false)), /Permissions-Policy/);
  await assert.rejects(verifyPilotRestore('pilot', digest(bundle), serve(bundle + ' ')), /digest/);
  const legacy = bundle.replace('get_request_offer_page_v4', 'get_request_offer_page_v5')
    .replace("'get_request_contact'", "'get_request_contact_v2'");
  const oldClient = async (url, options) =>
    url.endsWith('.js') ? new Response(legacy, { headers: { 'Content-Type': 'application/javascript' } })
      : serve()(url, options);
  assert.throws(() => assertBadgeFreeReads(legacy), /badge-free/);
  assert.throws(() => assertBadgeFreeReads(bundle + "contact('get_request_contact_v2');"), /badge-free/);
  await assert.rejects(verifyPilotRestore('pilot', digest(legacy), oldClient), /badge-free/);
  const proof = t.mock.method(require('./preview-reader-proof.cjs'), 'assertRecoveryBackend', async dir => {
    assert.equal(dir, 'verified-workdir', 'Unsafe reader definitions');
  });
  await assert.rejects(verifyPilotRestore('pilot', digest(bundle), oldClient, 'verified-workdir'), /digest/);
  assert.equal(proof.mock.callCount(), 0);
  for (const id of ['or1170q9ix', 'pilot']) {
    assert.equal(await verifyPilotRestore(id, digest(legacy), oldClient, 'verified-workdir'), entry);
  }
  assert.equal(proof.mock.callCount(), 2, 'Recheck the installed functions after an alias switch');
  await assert.rejects(verifyPilotRestore('pilot', digest(legacy), oldClient, 'pre-notice'), /Unsafe reader/);
});

test('the EAS Preview hook refuses a source tree missing team support', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-old-client-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => execFileSync(process.execPath, [require.resolve('./preview.cjs'), 'verify-build'], {
    cwd: dir, env: { ...process.env, ...env, EAS_BUILD_PROFILE: 'preview' }, stdio: 'pipe',
  }), /Cannot verify request team support.*requests\.ts/);
});

test('Android never substitutes a newer checkout if the tested commit is unavailable', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-no-history-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const command of ['submit', 'wait', 'verify']) {
    // An empty GIT_DIR makes the SHA unreadable, despite the compatible working tree.
    assert.throws(() => execFileSync(process.execPath, [require.resolve('./preview-apk.cjs'), command, dir], {
      env: { ...process.env, GIT_DIR: dir, TESTED_SHA: sha }, stdio: 'pipe',
    }), /Cannot verify request team support.*requests\.ts/);
  }
});

test('Auth keeps existing authenticators usable while new enrollment waits for rollout', () => {
  const config = fs.readFileSync(path.resolve(__dirname, '../../supabase/config.toml'), 'utf8');
  const totp = config.split('[auth.mfa.totp]')[1]?.split(/^\s*\[/m)[0];
  assert.ok(totp);
  assert.match(totp, /^enroll_enabled\s*=\s*false\s*$/m);
  assert.match(totp, /^verify_enabled\s*=\s*true\s*$/m);
});

const policy = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()';

test('pilot export requires each permission to be denied exactly once', () => {
  const router = require('../../app.json').expo.plugins.find(entry => entry[0] === 'expo-router');
  assertPilotPermissions(router[1].headers['Permissions-Policy'], 'app config');
  assertPilotPermissions(policy.split(', ').reverse().join(','), 'reordered manifest');
  for (const directive of policy.split(', ')) {
    const weakened = directive.replace('()', '*');
    for (const value of [policy.split(', ').filter(x => x !== directive).join(', '),
      policy.replace(directive, weakened), policy + ', ' + weakened]) {
      assert.throws(() => assertPilotPermissions(value, 'manifest'), /Permissions-Policy/);
    }
  }
  assert.throws(() => assertPilotPermissions(undefined, 'manifest'), /Permissions-Policy/);
});

test('post-publish verification checks the public pilot HTML without credentials or redirects', async () => {
  const seen = [];
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Permissions-Policy': policy };
  await checkServedPilotPermissions(async (url, options) => {
    const { origin, pathname, search } = new URL(url);
    assert.equal(origin, 'https://clu--pilot.expo.app');
    assert.equal(search, '');
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.deepEqual(options.headers, { Accept: 'text/html' });
    seen.push(pathname);
    return new Response('Clu', { headers });
  });
  assert.deepEqual(seen, ['/sign-in', '/sign-up', '/auth/callback', '/auth/social-callback', '/auth/reset-password']);

  for (const [invalid, reason] of [
    [{ status: 404, headers }, /HTTP 200/],
    [{ headers: { ...headers, 'Content-Type': 'application/json' } }, /HTML/],
    [{ headers: { 'Content-Type': 'text/html' } }, /Permissions-Policy/],
    [{ headers: { ...headers, 'Permissions-Policy': policy.replace('usb=()', 'usb=*') } }, /Permissions-Policy/],
  ]) {
    await assert.rejects(checkServedPilotPermissions(async url =>
      new Response(null, url.endsWith('/auth/social-callback') ? invalid : { headers })), reason);
  }
});

test('Preview checks deletion status from the exact pilot origin without claiming a receipt', async () => {
  const { deletionHandler } = await import('../../supabase/functions/account-deletion/worker.mjs');
  const pilot = 'https://clu--pilot.expo.app';
  const send = config => async (url, options) => {
    assert.equal(url, 'https://' + project + '.supabase.co/functions/v1/account-deletion');
    assert.equal(options.method, 'OPTIONS');
    assert.equal(options.redirect, 'error');
    assert.equal(options.body, undefined);
    assert.equal(options.headers.Origin, pilot);
    return deletionHandler({}, undefined, config)(new Request(url, options));
  };
  await checkDeletionPreflight(send(pilot));
  for (const config of [undefined, '', 'https://other.example.test']) {
    await assert.rejects(checkDeletionPreflight(send(config)), /DELETION_ALLOWED_WEB_ORIGINS/);
  }
  for (const missing of ['allow-origin', 'allow-headers', 'allow-methods']) {
    await assert.rejects(checkDeletionPreflight(async (...args) => {
      const response = await send(pilot)(...args);
      response.headers.delete('access-control-' + missing);
      return response;
    }), /DELETION_ALLOWED_WEB_ORIGINS/);
  }
});

test('Clu builds use the existing Expo project and its permanent slug', () => {
  const { expo } = require('../../app.json');
  assert.equal(expo.name, 'Clu');
  assert.equal(expo.slug, 'CampusClutch');
  assert.equal(expo.extra.eas.projectId, expoProject);
});

const sha = 'a'.repeat(40);
const repository = 'Marchosias405/Clu';
const run = { head_sha:sha, head_branch:'main', head_repository:{full_name:repository}, conclusion:'success', event:'push', run_attempt:1 };
const jobs = ['Lint and typecheck','Database migrations and pgTAP'].map(name=>({name,conclusion:'success',run_attempt:1}));
const env = { EXPO_PUBLIC_APP_ENV:'preview', EXPO_PUBLIC_SUPABASE_URL:'https://' + project + '.supabase.co',
  EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture' };

test('only the current successful main push with passing app and database jobs is eligible', () => {
  assert.ok(eligible(run,repository,sha,jobs));
  for (const changes of [{event:'pull_request'}, {event:'workflow_dispatch'}, {head_branch:'test'},
    {head_repository:{full_name:'someone/other'}}, {conclusion:'cancelled'}, {conclusion:'failure'}, {head_sha:'b'.repeat(40)}]) {
    assert.equal(eligible({...run,...changes},repository,sha,jobs),false);
  }
  assert.equal(eligible(run,repository,sha,jobs.slice(0,1)),false);
  assert.equal(eligible(run,repository,sha,[jobs[0],{...jobs[1],conclusion:'skipped'}]),false);
});

test('a partial rerun retains earlier passing jobs and uses the latest result for each job', () => {
  const rerun = { ...run, run_attempt: 2 };
  const failed = { ...jobs[1], conclusion: 'failure' };
  const fixed = { ...jobs[1], run_attempt: 2 };
  assert.ok(eligible(rerun, repository, sha, [fixed, jobs[0], failed]));
  assert.equal(eligible(run, repository, sha, [jobs[0], failed, fixed]), false);
  assert.equal(eligible(rerun, repository, sha, [...jobs, { ...failed, run_attempt: 2 }]), false);
});

test('release command reads required jobs from separate GitHub API pages', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-gate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const eventPath = path.join(dir, 'event.json');
  const jobsPath = path.join(dir, 'jobs.json');
  fs.writeFileSync(eventPath, JSON.stringify({ workflow_run: run }));
  const pages = jobs.map(job => ({ total_count: jobs.length, jobs: [job] }));
  function check(pagesToRead) {
    fs.writeFileSync(jobsPath, JSON.stringify(pagesToRead));
    return execFileSync(process.execPath, [
      require.resolve('./preview.cjs'), 'gate', eventPath, repository, sha, jobsPath,
    ], { encoding: 'utf8' }).trim();
  }
  assert.equal(check(pages), 'eligible=true');
  assert.equal(check(pages.slice(0, 1)), 'eligible=false');
});

test('Preview rejects a missing key, private key, wrong project, or wrong app environment', () => {
  target(env);
  for (const changes of [{EXPO_PUBLIC_APP_ENV:'production'}, {EXPO_PUBLIC_SUPABASE_URL:'https://other.supabase.co'},
    {EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY:''}, {EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'sb_secret_fixture'}]) {
    assert.throws(()=>target({...env,...changes}));
  }
  const jwt = claims => 'header.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.sig';
  target({...env, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY:jwt({role:'anon',ref:project})});
  for (const claims of [{role:'service_role',ref:project},{role:'anon',ref:'other'}]) {
    assert.throws(()=>target({...env, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY:jwt(claims)}));
  }
});

test('the isolated workdir excludes deferred versions, credentials and seeds and refuses stale source', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'preview-cd-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  function file(name, value='fixture') {
    const dest=path.join(dir,name);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.writeFileSync(dest,value);
  }
  file('app.json',JSON.stringify({expo:{extra:{eas:{projectId:expoProject}},android:{package:'com.marchosias405.campusclutch'}}}));
  file('eas.json',JSON.stringify({build:{preview:{environment:'preview',distribution:'internal'}}}));
  file('app.config.js');
  for (const fn of ['account-deletion','android-push','email-verified','sfu-verification','mfa-recovery']) file('supabase/functions/'+fn+'/index.ts');
  for (const skipped of deferred) file('supabase/migrations/'+skipped);
  file('supabase/config.toml'); file('supabase/.temp/project-ref','other'); file('supabase/seed.sql');
  const stage=path.join(dir,'stage');
  assert.throws(()=>prepare(dir,stage), /predates/);
  const migration='20261124064748_avatar_storage_budget.sql';
  file('supabase/migrations/'+migration);
  file('supabase/migrations/20261125000000_next.sql','select 1;');
  prepare(dir,stage);
  assert.deepEqual(fs.readdirSync(path.join(stage,'supabase')).sort(),['config.toml','migrations']);
  assert.deepEqual(fs.readdirSync(path.join(stage,'supabase/migrations')).sort(),[migration,'20261125000000_next.sql']);
  assert.throws(()=>prepare(dir,stage),{code:'EEXIST'});
});

test('the Preview bundle includes the pilot, backup email and request migrations once', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-history-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  prepare(path.resolve(__dirname, '../..'), dir);
  const versions = fs.readdirSync(path.join(dir, 'supabase/migrations')).map(file => file.slice(0, 14));
  for (const version of [
    '20261207055311', '20261207063017', '20261207063044', '20261207071758',
    '20261207072715', '20261210093000', '20261210094651', '20261211025931',
    '20261214052151', '20261214052152',
    '20261223064000', '20261223074500', '20261223081000', '20261224070500', '20261224075501', '20261224094539',
    '20261226071604', '20261227014659', '20261227014718',
    '20261227021000', '20261227021100', '20261227021200', '20261227041943',
    '20261227051922', '20261227061400', '20261227061405', '20261227064831', '20261227085244',
    '20261230180500', '20261231031342',
  ]) {
    assert.equal(versions.filter(v => v === version).length, 1, 'Missing or duplicate Preview migration ' + version);
  }
});

test('Android Preview increments the remote version code automatically', () => {
  const config = require('../../eas.json');
  assert.equal(config.cli.appVersionSource, 'remote');
  assert.equal(config.build.preview.android.autoIncrement, true);
});

const built = { appBuildVersion:'51', appIdentifier:'com.marchosias405.campusclutch', app:{id:expoProject},
  platform:'ANDROID',distribution:'INTERNAL',buildProfile:'preview',
  gitCommitHash:sha,message:'Preview CI '+sha,id:'12345678-1234-1234-1234-123456789012',
  status:'FINISHED',artifacts:{buildUrl:'https://example.invalid/preview.apk'} };
const earlier = { ...built, id:'23456789-1234-1234-1234-123456789012', appBuildVersion:'1' };
const receipt = { id: built.id, sha };
const replacement = { id: '34567890-1234-1234-1234-123456789012', sha };
function expoFixture(results, counter = { versionCode: '50' }, history = [earlier]) {
  const commands = [];
  return { commands, eas(args) {
    commands.push(args);
    if (args[0] === 'build:list') {
      const offset = Number(args[args.indexOf('--offset') + 1]);
      assert.ok(Number.isInteger(offset) && offset >= 0);
      assert.equal(args[args.indexOf('--limit') + 1], '50');
      assert.equal(args[args.indexOf('--app-identifier') + 1], built.appIdentifier);
      assert.equal(args[args.indexOf('--platform') + 1], 'android');
      assert.equal(args[args.indexOf('--status') + 1], 'finished');
      assert.ok(args.includes('--non-interactive') && args.includes('--json'));
      return Array.isArray(history) ? history.slice(offset, offset + 50) : history;
    }
    if (args[0] === 'build:version:get') {
      assert.deepEqual(args.slice(1), ['--platform', 'android', '--profile', 'preview', '--non-interactive', '--json']);
      return counter;
    }
    if (args[0] === 'build') return [{ id: replacement.id }];
    assert.equal(args[0], 'build:view');
    assert.equal(args[1], receipt.id);
    return results.shift();
  } };
}

test('only this workflow receipt can resume a Preview APK', async () => {
  const fresh = expoFixture([]);
  assert.deepEqual(submitOrResume(sha, null, fresh.eas), replacement);
  assert.deepEqual(fresh.commands.map(args => args[0]), ['build:list', 'build:version:get', 'build']);
  for (const status of ['FINISHED', 'IN_QUEUE']) {
    const previous = expoFixture([{ ...built, status }, built], { versionCode:'51' }, [built, earlier]);
    assert.deepEqual(submitOrResume(sha, receipt, previous.eas), receipt);
    assert.deepEqual(previous.commands.map(args => args[0]),
      status === 'FINISHED' ? ['build:view', 'build:list'] : ['build:view']);
    assert.ok((await waitForApk(receipt, previous.eas)).endsWith(built.id));
    assert.deepEqual(previous.commands.slice(-2).map(args => args[0]), ['build:view', 'build:list']);
  }
  assert.throws(() => submitOrResume('b'.repeat(40), receipt, fresh.eas));
});

test('a reset, missing or exhausted counter stops submission before using a build', () => {
  for (const versionCode of ['1', '44', '49', undefined, '50x', '2100000000']) {
    const fixture = expoFixture([], { versionCode });
    assert.throws(() => submitOrResume(sha, null, fixture.eas), /versionCode/);
    assert.deepEqual(fixture.commands.map(args => args[0]), ['build:list', 'build:version:get']);
  }
});

test('a rejected APK can be replaced on retry but never delivered from a receipt', async () => {
  for (const appBuildVersion of ['1', '26', '44', '50', undefined, '51.5', '51x', '2100000001']) {
    const old = { ...built, appBuildVersion };
    const retry = expoFixture([old], undefined, [old, earlier]);
    assert.deepEqual(submitOrResume(sha, receipt, retry.eas), replacement);
    assert.deepEqual(retry.commands.map(args => args[0]), ['build:view', 'build:list', 'build:version:get', 'build']);
    const reuse = expoFixture([old], undefined, [old, earlier]);
    await assert.rejects(waitForApk(receipt, reuse.eas), /versionCode/);
    assert.deepEqual(reuse.commands.map(args => args[0]), ['build:view', 'build:list']);
  }
  const queued = { ...built, status: 'IN_QUEUE', appBuildVersion: undefined };
  const fixture = expoFixture([queued, { ...built, appBuildVersion: '52' }]);
  assert.ok((await waitForApk(receipt, fixture.eas, async () => {})).endsWith(built.id));
});

test('expired builds beyond the first page still protect against a reset counter', () => {
  const history = Array.from({ length:50 }, (_, index) => ({
    ...earlier, id:'11111111-1234-1234-1234-' + String(index).padStart(12, '0'),
  }));
  history.push({ ...earlier, appBuildVersion:'52', expirationDate:'2020-01-01' });
  for (const previous of [null, receipt]) {
    const fixture = expoFixture([built], { versionCode:'50' }, history);
    assert.throws(() => submitOrResume(sha, previous, fixture.eas), /versionCode/);
    const pages = fixture.commands.filter(args => args[0] === 'build:list');
    assert.deepEqual(pages.map(args => args[args.indexOf('--offset') + 1]), ['0', '50']);
    assert.equal(fixture.commands.at(-1)[0], 'build:version:get');
  }
});

test('expiry during the history scan withholds the APK and protects its version on retry', async t => {
  const expiry = Date.parse('2030-01-01T00:00:00Z');
  const apk = { ...built, expirationDate:new Date(expiry).toISOString() };
  let now;
  t.mock.method(Date, 'now', () => now);
  function expiringScan(versionCode) {
    const fixture = expoFixture([apk], { versionCode }, [apk, earlier]);
    now = expiry - 1;
    return args => {
      if (args[0] === 'build:list') now = expiry;
      return fixture.eas(args);
    };
  }
  await assert.rejects(waitForApk(receipt, expiringScan('51')), /expired during the history check/);
  assert.throws(() => submitOrResume(sha, receipt, expiringScan('50')), /at least 51/);
  assert.deepEqual(submitOrResume(sha, receipt, expiringScan('51')), replacement);
});

test('the same or a higher version on another build invalidates a previously eligible APK', async () => {
  for (const appBuildVersion of ['51', '52']) {
    const history = [built];
    const fixture = expoFixture([built, built, built], { versionCode:appBuildVersion }, history);
    assert.deepEqual(submitOrResume(sha, receipt, fixture.eas), receipt);
    history.push({ ...earlier, appBuildVersion });
    await assert.rejects(waitForApk(receipt, fixture.eas), /versionCode/);
    assert.deepEqual(fixture.commands.map(args => args[0]), ['build:view', 'build:list', 'build:view', 'build:list']);
    assert.deepEqual(submitOrResume(sha, receipt, fixture.eas), replacement);
  }
});

test('Preview requires retained history even with a valid local floor and remote counter', async () => {
  const fixture = expoFixture([built], { versionCode:'50' }, []);
  assert.throws(() => submitOrResume(sha, null, fixture.eas), /Empty Expo Android build history/);
  await assert.rejects(waitForApk(receipt, fixture.eas), /Empty Expo Android build history/);
  assert.deepEqual(fixture.commands.map(args => args[0]), ['build:list', 'build:view', 'build:list']);
});

test('unusable history blocks all release paths until a trusted version is restored', async () => {
  const history = [{ ...earlier, appBuildVersion:undefined }, { ...built, appBuildVersion:'51x' }];
  const fixture = expoFixture([built, built], { versionCode:'52' }, history);
  const missing = /no valid versionCode in 2 finished builds/;
  assert.throws(() => checkVersions(fixture.eas), missing);
  assert.throws(() => submitOrResume(sha, null, fixture.eas), missing);
  assert.throws(() => submitOrResume(sha, receipt, fixture.eas), missing);
  await assert.rejects(waitForApk(receipt, fixture.eas), missing);
  assert.ok(fixture.commands.every(args => ['build:list', 'build:view'].includes(args[0])));

  history[0].appBuildVersion = '52';
  const reset = expoFixture([built], { versionCode:'50' }, history);
  assert.throws(() => checkVersions(reset.eas), /at least 52/);
  assert.throws(() => submitOrResume(sha, null, reset.eas), /at least 52/);
  await assert.rejects(waitForApk(receipt, reset.eas), /above 52/);
  assert.deepEqual(checkVersions(fixture.eas), { floor:52, counter:52 });
  assert.deepEqual(fixture.commands.slice(-2).map(args => args[0]), ['build:list', 'build:version:get']);
  assert.deepEqual(submitOrResume(sha, null, fixture.eas), replacement);
});

test('a full page followed by an empty page retains the highest finished code', () => {
  const history = Array.from({ length:50 }, (_, i) => ({
    ...earlier, id:'22222222-1234-1234-1234-' + String(i).padStart(12, '0'),
  }));
  history[49].appBuildVersion = '52';
  const reset = expoFixture([], { versionCode:'50' }, history);
  assert.throws(() => submitOrResume(sha, null, reset.eas), /versionCode/);
  const current = expoFixture([], { versionCode:'52' }, history);
  assert.deepEqual(submitOrResume(sha, null, current.eas), replacement);
  assert.deepEqual(current.commands.map(args => args[0]), ['build:list', 'build:list', 'build:version:get', 'build']);
});

test('malformed Expo history stops submission and delivery', async () => {
  for (const history of [{ builds:[earlier] }, [earlier, earlier], [{ ...earlier, appIdentifier:'other' }]]) {
    const fixture = expoFixture([built], undefined, history);
    assert.throws(() => submitOrResume(sha, null, fixture.eas), /build history/);
    await assert.rejects(waitForApk(receipt, fixture.eas), /build history/);
    assert.deepEqual(fixture.commands.map(args => args[0]), ['build:list', 'build:view', 'build:list']);
  }
});

test('Preview requires successful smoke and APK verification before sharing the link', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/deploy-preview.yml'), 'utf8')
    .replaceAll('\r\n', '\n');
  const steps = workflow.split(/^      - name: /m);
  const publish = steps.find(step => step.startsWith('Verify Preview and publish the install link\n'));
  assert.ok(publish);
  assert.doesNotMatch(publish, /continue-on-error/);
  assert.match(publish, /^        shell: bash$/m);
  assert.match(publish, /^          APK_SHA: \$\{\{ steps\.source\.outputs\.sha \}\}$/m);
  // GitHub runs explicit Bash steps with -e. Check the whole block so a
  // commented-out command, set +e, or a trailing || true cannot pass.
  const commands = publish.split('\n        run: |\n')[1].trimEnd().split('\n').map(line => line.trim());
  assert.deepEqual(commands, [
    "eas env:exec preview 'node scripts/release/preview.cjs smoke' --non-interactive",
    'TESTED_SHA="$APK_SHA" node scripts/release/preview-apk.cjs verify "$RUNNER_TEMP/apk-receipt/build.json"',
    "printf 'Preview deployed at `%s`. [Install the Android APK](%s) built from `%s`.\\n' \"$TESTED_SHA\" \"$APK_PAGE\" \"$APK_SHA\" >> \"$GITHUB_STEP_SUMMARY\"",
  ]);
  // A missing fallback must stop normal deployment without blocking the
  // approved badge repair needed to restore the pilot itself.
  const recovery = steps.find(step => step.includes('id: recovery'));
  const standby = steps.find(step => step.startsWith('Recheck the independently tested team client'));
  assert.ok(standby.includes("if: steps.recovery.outputs.available == 'yes'"));
  assert.ok(standby.includes('CLU_PREVIEW_TEAM_STANDBY: ${{ vars.CLU_PREVIEW_TEAM_STANDBY }}'));
  assert.ok(standby.trimEnd().endsWith('run: node scripts/release/preview.cjs require-standby'));
  assert.ok(steps.indexOf(standby) > steps.indexOf(recovery));
  assert.ok(steps.indexOf(standby) < steps.findIndex(step => step.includes('id: backend')));
  assert.doesNotMatch(standby, /secrets\.|continue-on-error/);
  const lines = step => step.split('        run: |\n')[1].trim().split('\n').map(line => line.trim());
  assert.deepEqual(lines(recovery), [
    'if node scripts/release/preview.cjs verify-team-pilot; then',
    "echo 'available=yes' >> \"$GITHUB_OUTPUT\"", 'else', "echo 'available=no' >> \"$GITHUB_OUTPUT\"", 'fi',
  ]);
  assert.doesNotMatch(recovery, /secrets\.|continue-on-error/);
  const backend = steps.find(step => step.includes('id: backend'));
  assert.ok(backend.includes('TEAM_RECOVERY: ${{ steps.recovery.outputs.available }}'));
  const deploy = lines(backend);
  assert.deepEqual(deploy.slice(deploy.indexOf('if [[ "$TEAM_RECOVERY" == no ]]; then'), -1)
    .filter(line => !line.startsWith('echo ')), [
    'if [[ "$TEAM_RECOVERY" == no ]]; then',
    'node scripts/release/preview-migrations.cjs repair-only "$RUNNER_TEMP/preview-db"',
    'exit 1', 'fi', 'test "$TEAM_RECOVERY" = yes',
    'node scripts/release/preview-migrations.cjs apply "$RUNNER_TEMP/preview-db"',
  ]);
  assert.match(deploy.at(-1), /^"\$cli" functions deploy /);
  const main = 'test "$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha)" = "$TESTED_SHA"';
  const live = 'run: node scripts/release/preview.cjs verify-team-pilot && node scripts/release/preview.cjs require-standby';
  const hosted = 'run: ' + commands[0];
  const order = [
    'preview-migrations.cjs check', 'request-team-client.cjs "$APK_SHA"', 'id: recovery', main,
    'preview-migrations.cjs apply', '"$cli" functions deploy', hosted, live,
    'preview-apk.cjs submit', 'preview-apk.cjs wait', main, live, 'id: publish',
  ];
  let previous = -1;
  for (const command of order) {
    const position = workflow.indexOf(command, previous + 1);
    assert.ok(position > previous, 'Missing or out of order: ' + command);
    previous = position;
  }
  for (const step of steps.filter(step => step.includes(live) || step.includes(hosted))) {
    assert.doesNotMatch(step, /continue-on-error|^        if:/m);
    assert.ok(step.trimEnd().endsWith(live) || step.trimEnd().endsWith(hosted));
  }
  assert.match(workflow, /if: failure\(\) && \(steps\.backend\.outcome == 'failure' \|\| steps\.backend\.outcome == 'success'\)/);
  assert.match(workflow.slice(workflow.indexOf('id: publish')),
    /if node scripts\/release\/preview\.cjs verify-team-pilot; then/);
  assert.match(workflow.slice(workflow.indexOf('id: publish')),
    /standby=\$\(node scripts\/release\/preview\.cjs verify-standby\); then/);
});

test('terminal receipts can be replaced and mismatched builds fail closed', async () => {
  for (const changes of [{ status:'ERRORED' }, { status:'CANCELED' }, { expirationDate:'2020-01-01' }]) {
    const fixture = expoFixture([{ ...built, ...changes }], { versionCode:'51' });
    assert.deepEqual(submitOrResume(sha, receipt, fixture.eas), replacement);
    assert.deepEqual(fixture.commands.map(args => args[0]), ['build:view', 'build:list', 'build:version:get', 'build']);
  }
  for (const changes of [{ id:'other' }, { app:{id:'other'} }, { gitCommitHash:'b'.repeat(40) }, { distribution:'STORE' },
    { message:'other' }, { appIdentifier:'other' }, { appIdentifier:undefined }, { status:'UNKNOWN' }]) {
    const fixture = expoFixture([{ ...built, ...changes }, { ...built, ...changes }]);
    assert.throws(() => submitOrResume(sha, receipt, fixture.eas));
    await assert.rejects(waitForApk(receipt, fixture.eas));
    assert.deepEqual(fixture.commands.map(args => args[0]), ['build:view', 'build:view']);
  }
  await assert.rejects(waitForApk(receipt, expoFixture([{ ...built, status:'ERRORED' }]).eas));
});

const { checkHosted, requireReadiness, backendDigest, checkMfaRepair, verifyDelivery } = require('./preview-sfu.cjs');

test('the pre-deployment SFU receipt check works before backup email is deployed', async () => {
  const calls = [];
  await checkHosted(env, async (url, options) => {
    calls.push(options.method + ' ' + new URL(url).pathname);
    if (options.method === 'HEAD') return new Response(null, { status: 204 });
    return Response.json({ code: '42501' }, { status: 401 });
  });
  assert.deepEqual(calls, [
    'POST /rest/v1/rpc/is_my_sfu_verified', 'POST /rest/v1/rpc/confirm_my_sfu_email', 'HEAD /functions/v1/sfu-verification',
  ]);
});

test('Android and web promotion both check the hosted Preview gates', async t => {
  const { handleMfaRecoveryRequest } = await import('../../supabase/functions/mfa-recovery/worker.mjs');
  const now = Date.now();
  const env = { EXPO_PUBLIC_APP_ENV: 'preview', EXPO_PUBLIC_SUPABASE_URL: 'https://' + project + '.supabase.co',
    EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture', CLU_PREVIEW_SFU_CHECK: now + '.' + backendDigest() };
  const send = (bad = '') => async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.ok(url.startsWith(env.EXPO_PUBLIC_SUPABASE_URL + '/'));
    assert.equal(options.headers.apikey, env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
    if (url.endsWith('/functions/v1/mfa-recovery')) {
      assert.equal(options.method, 'HEAD');
      assert.equal(options.body, undefined);
      if (bad === 'old-worker') return new Response(null, { status: 204, headers: { 'X-Clu-Backup-Email': '1' } });
      if (bad === 'missing-worker') return new Response(null, { status: 404 });
      return handleMfaRecoveryRequest(new Request(url, options), {
        backend: env.EXPO_PUBLIC_SUPABASE_URL, publicKey: 'public', serviceKey: 'private',
        mailKey: bad === 'no-mail' ? '' : 'configured',
      }, () => assert.fail('A readiness check cannot issue a code'));
    }
    if (url.endsWith('/rest/v1/rpc/process_backup_email')) {
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), {
        p_user_id: null, p_session_id: null, p_aal: null, p_email: null,
        p_backup_email: null, p_action: 'backup-status', p_digest: null, p_revision: null,
      });
      if (bad === 'exposed') return Response.json({ status: 'denied' });
    }
    if (options.method === 'HEAD') return new Response(null, { status: bad === 'worker' ? 503 : 204 });
    if (url.endsWith('/' + bad)) return Response.json({ code: 'PGRST202' }, { status: 404 });
    return Response.json({ code: '42501' }, { status: 401 });
  };
  await requireReadiness(env, send(), () => now);
  await t.test('the read-only MFA repair check isolates a stale worker before or after the reader repair', async t => {
    const settings = { ...env, CLU_PREVIEW_WORKDIR: 'linked' };
    const proof = require('./preview-reader-proof.cjs');
    let state = { prerequisites: true, contact: true, offers: true };
    t.mock.method(proof, 'readPreviewRows', async (directory, query) => {
      assert.equal(directory, 'linked');
      assert.match(query, /^select/);
      assert.match(query, /supabase_migrations\.schema_migrations/);
      assert.match(query, /20261226071604/);
      return [state];
    });
    t.mock.method(proof, 'assertRecoveryBackend', async (directory, { interruptedWeb }) => {
      assert.equal(directory, 'linked');
      assert.equal(interruptedWeb, !state.contact);
    });
    const inspect = (bad, config = settings) => checkMfaRepair(config, send(bad), () => now);
    await inspect('old-worker');
    await assert.rejects(inspect('old-worker', { ...settings, CLU_PREVIEW_SFU_CHECK: '' }), /delivery check/);
    await assert.rejects(inspect(''), /already current/);
    for (const bad of ['missing-worker', 'no-mail', 'worker', 'exposed', 'get_request_contact_v3']) {
      await assert.rejects(inspect(bad), /worker|RPC/);
    }
    state = { prerequisites: false, contact: true, offers: true };
    await assert.rejects(inspect('old-worker'), /migration history/);
    state = { prerequisites: true, contact: true, offers: false };
    await assert.rejects(inspect('old-worker'), /reader pair/);
    state = { prerequisites: true, contact: false, offers: false };
    await assert.rejects(inspect('old-worker'), /RPC/);
    await checkMfaRepair(settings, (url, options) =>
      /\/(get_request_contact_v3|get_request_offer_page_v6)$/.test(url)
        ? Response.json({ code: 'PGRST202' }, { status: 404 }) : send('old-worker')(url, options), () => now);
    assert.doesNotMatch(JSON.stringify(require('../../package.json').scripts), /check-mfa-repair/);
  });
  await t.test('only a verified interrupted install can stage web recovery without changing an alias', async t => {
    const readers = ['get_request_contact_v3', 'get_request_offer_page_v6'];
    const interrupted = (fail, status = 404, code = 'PGRST202') => (url, options) => {
      if (readers.includes(url.split('/').pop())) return Response.json({ code }, { status });
      return send(fail)(url, options);
    };
    const proof = t.mock.method(require('./preview-reader-proof.cjs'), 'assertRecoveryBackend', async (dir, options) => {
      assert.deepEqual(options, { interruptedWeb: true });
      assert.equal(dir, 'linked', 'Wrong Preview database');
    });
    const stage = (client, workdir = 'linked', settings = env) => requireReadiness(settings, client, () => now, workdir);
    await assert.rejects(requireReadiness(env, interrupted(), () => now), /RPC/);
    assert.equal(proof.mock.callCount(), 0);
    await stage(interrupted());
    assert.equal(proof.mock.callCount(), 1);
    await assert.rejects(stage(interrupted(), ''), /Wrong Preview/);
    await assert.rejects(stage(interrupted(), 'linked', { ...env, CLU_PREVIEW_SFU_CHECK: '' }), /delivery check/);
    for (const rpc of ['get_request_contact', 'get_request_offer_page_v4', 'get_request_contact_v2',
      'get_request_offer_page_v5', 'submit_my_request_offer_with_notice', 'change_request_team',
      'worker', 'old-worker', 'exposed']) {
      await assert.rejects(stage(interrupted(rpc)), /worker|RPC/);
    }
    for (const client of [send(), send(readers[0]), send(readers[1]), interrupted('', 404, '42501'),
      interrupted('', 503), interrupted('', 200)]) await assert.rejects(stage(client), /RPC/);
    const recovery = require('../../package.json').scripts['web:stage-recovery'];
    assert.equal(recovery, 'node scripts/release/web-pilot.cjs --recovery && node scripts/release/preview.cjs recovery-smoke && eas deploy --export-dir .expo/clu-web-recovery --environment preview');
  });
  for (const bad of ['worker', 'is_my_sfu_verified', 'confirm_my_sfu_email', 'process_backup_email',
    'get_request_contact_v3', 'get_request_offer_page_v6', 'submit_my_request_offer_with_notice', 'change_request_team',
    'exposed', 'old-worker', 'missing-worker', 'no-mail']) {
    await assert.rejects(requireReadiness(env, send(bad), () => now), /worker|RPC/);
  }
  for (const stamp of [undefined, now + '.' + '0'.repeat(64), (now + 1) + '.' + backendDigest(),
    (now - 86400000) + '.' + backendDigest()]) {
    await assert.rejects(requireReadiness({ ...env, CLU_PREVIEW_SFU_CHECK: stamp }, send(), () => now), /delivery check/);
  }
  const publish = require('../../package.json').scripts['web:publish-pilot'];
  assert.match(publish, /^npm run web:pilot && node scripts\/release\/preview\.cjs smoke && node scripts\/release\/preview\.cjs require-standby && eas deploy .*--alias pilot && npm run web:verify-pilot$/);
  assert.equal(require('../../package.json').scripts['web:stage-pilot'],
    'npm run web:pilot && node scripts/release/preview.cjs smoke && eas deploy --export-dir .expo/clu-web-pilot --environment preview');
  assert.equal(require('../../package.json').scripts['web:verify-pilot'], 'node scripts/release/preview.cjs verify-pilot');
  const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/deploy-preview.yml'), 'utf8');
  assert.match(workflow, /functions deploy[^]*CLU_PREVIEW_SFU_CHECK[^]*preview\.cjs smoke[^]*Install the Android APK/);
});

test('promotion rejects an SFU receipt that turns 24 hours old during the hosted checks', async () => {
  const issuedAt = Date.now();
  const receipt = issuedAt + '.' + backendDigest();
  let now = issuedAt + 24 * 60 * 60 * 1000 - 1;
  const send = async (url, options) => {
    if (options.method === 'HEAD') {
      if (url.endsWith('/mfa-recovery')) {
        now += 1;
        return new Response(null, { status: 204, headers: { 'X-Clu-Backup-Email': '2' } });
      }
      return new Response(null, { status: 204 });
    }
    return Response.json({ code: '42501' }, { status: 401 });
  };
  await assert.rejects(requireReadiness({ ...env, CLU_PREVIEW_SFU_CHECK: receipt }, send, () => now), /delivery check/);
});

test('a Preview receipt requires delivered proof and the expected before/after eligibility', async () => {
  async function run({ repeat = false, delivered = true, conflict = false, after = true }) {
    const statuses = [false, after];
    const client = {
      functions: { invoke: async () => ({ data: { accepted: true } }) },
      rpc: async (rpc, args) => {
        if (rpc === 'is_my_sfu_verified') return { data: statuses.shift() };
        assert.equal(rpc, 'confirm_my_sfu_email');
        assert.equal(args.p_code, 'AABBCCDDEE');
        return conflict ? { error: { code: 'PT409' } } : { data: true };
      },
    };
    await verifyDelivery(client, 'fixture@sfu.ca', async () => delivered ? 'AABBCCDDEE' : '', repeat);
    assert.equal(statuses.length, 0);
  }
  await run({});
  await run({ repeat: true, conflict: true, after: false });
  await assert.rejects(run({ delivered: false }), /code/);
  await assert.rejects(run({ after: false }), /eligibility/);
  await assert.rejects(run({ conflict: true }), /result/);
  await assert.rejects(run({ repeat: true }), /result/);
});
