/* global __dirname */
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const project = 'udbijakeasbvoycjyghe';
// The CLI resolves an inherited project ID ahead of the linked workdir.
const previewCliTarget = Object.freeze({
  SUPABASE_PROJECT_ID: project, SUPABASE_PROFILE: 'supabase', SUPABASE_API_URL: 'https://api.supabase.com',
});
const origin = 'https://' + project + '.supabase.co';
const pilot = 'https://clu--pilot.expo.app';
const expoProject = 'a5524197-aec7-42b0-a8ea-37d5fe714c68';
const workers = ['account-deletion', 'android-push', 'email-verified', 'sfu-verification', 'mfa-recovery'];
const badgeFile = '20261227051922_request_verification_badges.sql';
const noticeFile = '20261227061405_offer_badge_notice.sql';
const endpointFile = '20261227085244_request_badge_endpoints.sql';

// These local migrations have separate rollout checkpoints. Keep their SQL
// under CI coverage, but outside the workdir used by Preview db push.
const deferred = new Set([
  '20261123045834_admin_retention_holds.sql',
  '20261123050800_held_deletion_evidence.sql',
  '20261123052259_released_evidence_cleanup.sql',
  '20261123054206_sfu_signup_eligibility.sql',
  '20261123060001_ordinary_dm_retention.sql',
  '20261123061511_shared_job_retention.sql',
  '20261123063122_closed_case_retention.sql',
  '20261123064954_ordinary_bell_retention.sql',
  '20261123070407_deletion_receipt_retention.sql',
  '20261123081024_unclaimed_request_retention.sql',
]);

function eligible(run, repository, main, jobs) {
  const latest = new Map();
  for (const job of jobs) {
    if (Number.isInteger(job.run_attempt) && job.run_attempt >= 1 && job.run_attempt <= run.run_attempt &&
        job.run_attempt > (latest.get(job.name)?.run_attempt ?? 0)) {
      latest.set(job.name, job);
    }
  }
  return run.event === 'push' && run.conclusion === 'success' &&
    run.head_repository?.full_name === repository && run.head_branch === 'main' &&
    /^[a-f0-9]{40}$/.test(main) && run.head_sha === main &&
    ['Lint and typecheck', 'Database migrations and pgTAP'].every(name =>
      latest.get(name)?.conclusion === 'success');
}

function target(env) {
  assert.ok(env.EXPO_PUBLIC_APP_ENV === 'preview' && env.EXPO_PUBLIC_SUPABASE_URL === origin,
    'Preview must use the pinned Clu Preview origin and environment');
  const key = env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || '';
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return;
  let claims;
  try { claims = JSON.parse(Buffer.from(key.split('.')[1], 'base64url')); } catch { /* Report only the setting name. */ }
  assert.ok(key.split('.').length === 3 && claims?.role === 'anon' && claims.ref === project,
    'Preview requires its own public Supabase key');
}

// Preview already recorded the original badge migration. Stage a safe bridge
// for new installs only. Older clients still get the same authorized rows,
// with an unknown badge until the notice-aware readers replace these bodies.
function stagedBadges() {
  const sql = fs.readFileSync(path.join(__dirname, '../../supabase/migrations', badgeFile), 'utf8')
    .replaceAll('\r\n', '\n');
  const contact = `return contact || jsonb_build_object('is_sfu_verified', (
    select p.is_sfu_verified from public.profiles p
    where p.id = (contact->>'profile_id')::uuid and p.deleted_at is null
  ));`;
  const join = '  left join public.profiles p on p.id = o.offering_user_id and p.deleted_at is null\n';
  assert.ok(sql.includes(contact) && sql.includes(join) && sql.includes('o.has_assignment_history, p.is_sfu_verified'),
    'Unexpected Preview badge reader definitions');
  const bridge = sql.replace(contact, "return contact || jsonb_build_object('is_sfu_verified', null::boolean);")
    .replace('o.has_assignment_history, p.is_sfu_verified', 'o.has_assignment_history, null::boolean')
    .replace(join, '');
  assert.doesNotMatch(bridge, /public\.profiles|\.is_sfu_verified/);
  return Buffer.from(bridge);
}

function prepare(root, directory) {
  const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
  const app = read('app.json').expo;
  const profile = read('eas.json').build.preview;
  assert.ok(app.extra?.eas?.projectId === expoProject && app.android?.package === 'com.marchosias405.campusclutch',
    'Unexpected Expo project or Android application');
  assert.ok(profile.environment === 'preview' && profile.distribution === 'internal' &&
    !profile.developmentClient && (!profile.android?.buildType || profile.android.buildType === 'apk'),
    'Use an internal standalone Android Preview profile');
  for (const name of ['app.config.js', ...workers.map(worker => 'supabase/functions/' + worker + '/index.ts')]) {
    assert.ok(fs.existsSync(path.join(root, name)), 'Tested app source missing: ' + name);
  }
  const migrations = path.join(root, 'supabase/migrations');
  const files = fs.readdirSync(migrations).filter(file => file.endsWith('.sql'));
  assert.ok(files.includes('20261124064748_avatar_storage_budget.sql'), 'Commit predates the verified Preview database');
  const output = path.join(directory, 'supabase');
  fs.mkdirSync(directory, { recursive: true });
  fs.mkdirSync(output); // Refuse to mix the plan with a previous link or project.
  fs.mkdirSync(path.join(output, 'migrations'));
  fs.copyFileSync(path.join(root, 'supabase/config.toml'), path.join(output, 'config.toml'));
  for (const file of files.filter(name => !deferred.has(name))) {
    const source = path.join(migrations, file);
    const destination = path.join(output, 'migrations', file);
    if (file === badgeFile) {
      assert.ok(files.includes(noticeFile) && files.includes(endpointFile), 'Incomplete Preview badge migrations');
      fs.writeFileSync(destination, stagedBadges());
    } else fs.copyFileSync(source, destination);
  }
}

function assertPilotPermissions(policy, source) {
  // Compare the entire policy so a second, conflicting directive cannot pass.
  const directives = (policy ?? '').split(',').map(value => value.trim()).sort();
  assert.deepEqual(directives, ['camera=()', 'geolocation=()', 'microphone=()', 'payment=()', 'usb=()'],
    'Missing or unexpected Permissions-Policy in ' + source);
}

async function checkServedPilotPermissions(send = fetch) {
  for (const route of ['/sign-in', '/sign-up', '/auth/callback', '/auth/social-callback', '/auth/reset-password']) {
    const response = await send(pilot + route, {
      method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store',
      headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(20000),
    });
    try {
      assert.equal(response.status, 200, 'Expected HTTP 200 for pilot ' + route);
      assert.match(response.headers.get('content-type') ?? '', /^text\/html(?:\s*;|$)/i,
        'Expected an HTML document for pilot ' + route);
      assertPilotPermissions(response.headers.get('permissions-policy'), 'pilot response for ' + route);
    } finally {
      await response.body?.cancel();
    }
  }
}

// A local export or an old APK receipt says nothing about what students can
// still open. Check the live alias, including a direct request link. Never
// execute remote JavaScript or follow an asset URL to a different host.
async function checkServedTeamClient(send = fetch, mobile = false, expectedDigest, verifyNotice) {
  async function read(route, type, limit) {
    const response = await send(pilot + route, {
      method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store',
      headers: { 'User-Agent': mobile ? 'Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile' : 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0' },
      signal: AbortSignal.timeout(30000),
    });
    try {
      assert.equal(response.status, 200, 'Unavailable pilot route ' + route);
      assert.match(response.headers.get('content-type') ?? '', type, 'Unexpected pilot content at ' + route);
      const parts = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        assert.ok(size <= limit, 'Oversized pilot response at ' + route);
        parts.push(chunk);
      }
      return Buffer.concat(parts);
    } finally {
      if (!response.bodyUsed) await response.body?.cancel();
    }
  }
  const entries = new Set();
  const routes = ['/sign-in', '/requests', '/requests/offers', '/requests/00000000-0000-4000-8000-000000000001'];
  if (expectedDigest) routes.push('/auth/social-callback');
  for (const route of routes) {
    const html = (await read(route, /^text\/html(?:\s*;|$)/i, 1024 * 1024)).toString('utf8');
    const scripts = [...html.matchAll(/<script src="(\/_expo\/static\/js\/web\/entry-[a-f0-9]{32}\.js)" defer>/g)];
    assert.equal(scripts.length, 1, 'Expected one Expo entry on pilot ' + route);
    entries.add(scripts[0][1]);
  }
  assert.equal(entries.size, 1, 'Pilot routes serve different builds');
  const [entry] = entries;
  const bytes = await read(entry, /^(?:application|text)\/javascript(?:\s*;|$)/i, 12 * 1024 * 1024);
  const bundle = bytes.toString('utf8');
  if (expectedDigest) {
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expectedDigest, 'Unapproved pilot entry digest');
    if (/['"](?:get_request_offer_page_v5|get_request_contact_v2)['"]/.test(bundle)) {
      assert.ok(verifyNotice && /['"]get_request_offer_page_v[45]['"]/.test(bundle) &&
        /['"]get_request_contact(?:_v2)?['"]/.test(bundle),
      'Use a badge-free client or verify the installed notice-aware readers with a linked Preview workdir');
      await verifyNotice();
    } else assertBadgeFreeReads(bundle);
  }
  assert.ok(bundle.includes(JSON.stringify(origin)), 'Pilot bundle missing the Clu Preview backend');
  require('./request-team-client.cjs').checkTeamClient({ [entry]: bundle });
  return entry;
}

// A desktop-only fallback leaves Android users stranded if an update fails.
async function checkTeamRecovery(send = fetch, expectedDigest, verifyNotice) {
  const desktop = await checkServedTeamClient(send, false, expectedDigest, verifyNotice);
  const android = await checkServedTeamClient(send, true, expectedDigest, verifyNotice);
  assert.equal(android, desktop, 'Android and desktop received different team clients');
  return desktop;
}

// Read only. A reviewer supplies an existing deployment ID and the entry hash
// saved at approval. No publication, alias change or relaxed promotion check.
async function verifyPilotRestore(id, digest, send = fetch, workdir) {
  assert.ok(typeof id === 'string' && /^[a-z0-9]{1,58}$/.test(id) && id !== 'account',
    'Expected a Clu deployment ID or pilot');
  assert.ok(typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest), 'Expected the approved entry SHA-256');
  const read = (url, options) => {
    assert.equal(new URL(url).origin, pilot);
    return send('https://clu--' + id + '.expo.app' + new URL(url).pathname, options);
  };
  await checkServedPilotPermissions(read);
  // Both device checks are pinned to the same approved bytes. Never infer
  // that a v2/v5 reader respects offer notices from its name or migration ID.
  let proof;
  const verifyNotice = workdir && (() => proof ??= require('./preview-reader-proof.cjs').assertRecoveryBackend(workdir));
  return checkTeamRecovery(read, digest, verifyNotice);
}

function assertBadgeFreeReads(bundle) {
  assert.ok(/['"]get_request_offer_page_v4['"]/.test(bundle) && /['"]get_request_contact['"]/.test(bundle) &&
    !/['"](?:get_request_offer_page_v5|get_request_contact_v2)['"]/.test(bundle),
  'Restore a reviewed client with badge-free reads on older servers');
}

// The release owner records this pair only after both participants have
// signed in and exercised the team actions at the independent deployment.
// The fallback must also work if the database is unavailable for inspection.
async function verifyStandby(record, send = fetch, { requireTest = false, clock = Date.now } = {}) {
  const match = /^([a-z0-9]{1,58})\.([a-f0-9]{64})(?:\.(\d{13}))?$/.exec(record ?? '');
  assert.ok(match && !['pilot', 'account'].includes(match[1]),
    'Expected an independently tested Clu deployment ID and approved SHA-256');
  await verifyPilotRestore(match[1], match[2], send);
  // An old record can still locate a recovery candidate during an outage.
  // Only the maintainer's fresh signed-in test record qualifies for release.
  if (requireTest) {
    const age = clock() - Number(match[3]);
    assert.ok(age >= 0 && age < 86400000,
      'Confirm both signed-in team roles on this standby within the last 24 hours. See docs/preview-deployment.md.');
  }
  return 'https://clu--' + match[1] + '.expo.app/sign-in';
}

async function recordStandby(id, digest, ask, send = fetch, clock = Date.now) {
  const record = id + '.' + digest;
  assert.match(digest, /^[a-f0-9]{64}$/);
  const url = await verifyStandby(record, send);
  for (const device of ['Android Chrome', 'desktop']) {
    const answer = await ask(`On ${device} at ${url}, did you sign in as both roles, complete and cancel as poster, leave as helper and verify both wallets? Type yes to confirm. `);
    assert.ok(answer.trim() === 'yes', 'Both signed-in tests must pass before recording this standby.');
  }
  return record + '.' + clock();
}

// An Android check or a healthy scheduled worker won't catch a blocked browser.
// OPTIONS exercises the real pilot origin without sending any student's receipt.
async function checkDeletionPreflight(send = fetch) {
  const response = await send(origin + '/functions/v1/account-deletion', {
    method: 'OPTIONS', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { Origin: pilot, 'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'apikey,content-type' },
  });
  const allowed = header => (response.headers.get(header) || '').split(',').map(value => value.trim().toLowerCase());
  const headers = allowed('access-control-allow-headers');
  assert.ok(response.status === 204 && response.headers.get('access-control-allow-origin') === pilot &&
    allowed('access-control-allow-methods').includes('post') && headers.includes('apikey') && headers.includes('content-type'),
  'Preview deletion status blocked. Check DELETION_ALLOWED_WEB_ORIGINS for the Clu pilot.');
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'gate') {
    const [eventFile, repository, mainSha, jobsFile] = args;
    const run = JSON.parse(fs.readFileSync(eventFile)).workflow_run;
    const jobs = JSON.parse(fs.readFileSync(jobsFile)).flatMap(page => page.jobs);
    console.log('eligible=' + eligible(run, repository, mainSha, jobs));
  } else if (command === 'prepare') {
    prepare(process.cwd(), args[0]);
  } else if (command === 'verify-build') {
    if (process.env.EAS_BUILD_PROFILE === 'preview') {
      target(process.env);
      require('./request-team-client.cjs').checkTeamSource();
    }
  } else if (command === 'record-standby') {
    assert.ok(process.stdin.isTTY && args.length === 2, 'Run interactively with deployment ID and approved entry SHA-256');
    const input = require('node:readline/promises').createInterface({ input: process.stdin, output: process.stdout });
    try {
      const record = await recordStandby(args[0], args[1], prompt => input.question(prompt));
      console.log('CLU_PREVIEW_TEAM_STANDBY=' + record);
    } finally { input.close(); }
  } else if (command === 'verify-standby' || command === 'require-standby') {
    console.log(await verifyStandby(process.env.CLU_PREVIEW_TEAM_STANDBY, fetch, { requireTest: command === 'require-standby' }));
  } else if (command === 'verify-restore') {
    assert.ok(args.length === 2 || args.length === 3, 'Expected deployment ID, approved entry SHA-256 and optional linked Preview workdir');
    console.log('Verified team recovery entry', await verifyPilotRestore(args[0], args[1], fetch, args[2]));
  } else if (command === 'verify-pilot' || command === 'verify-team-pilot') {
    if (command === 'verify-pilot') {
      await checkServedPilotPermissions();
      console.log('Verified Permissions-Policy on the published pilot authentication pages.');
    }
    console.log('Verified Preview sign-in, request routes and team controls for Android browsers and desktop in', await checkTeamRecovery());
  } else if (['target', 'smoke', 'recovery-smoke', 'check-mfa-repair'].includes(command)) {
    target(process.env);
    const response = await fetch(origin + '/auth/v1/settings', {
      headers: { apikey: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY }, redirect: 'error', signal: AbortSignal.timeout(20000),
    });
    assert.ok(response.ok && (await response.json()).external?.email === true, 'Preview email Auth check failed');
    if (command !== 'target') {
      await checkDeletionPreflight();
      const callback = await fetch(origin + '/functions/v1/email-verified', { redirect: 'error', signal: AbortSignal.timeout(20000) });
      assert.ok(callback.ok && (await callback.text()).startsWith('Clu\n'), 'Preview email callback check failed');
      const sfu = require('./preview-sfu.cjs');
      if (command === 'check-mfa-repair') {
        await sfu.checkMfaRepair(process.env);
        console.log('Stale mfa-recovery worker confirmed on ' + project + '. No changes made. See docs/preview-deployment.md#restore-the-mfa-worker.');
        return;
      }
      const workdir = command === 'recovery-smoke' ? process.env.CLU_PREVIEW_WORKDIR ?? '' : undefined;
      await sfu.requireReadiness(process.env, fetch, Date.now, workdir);
    }
  } else throw Error('Unknown Preview release command');
}

module.exports = { project, previewCliTarget, expoProject, eligible, target, prepare, deferred, badgeFile, noticeFile, endpointFile, stagedBadges,
  checkDeletionPreflight, checkTeamRecovery, verifyPilotRestore, verifyStandby, recordStandby, assertBadgeFreeReads,
  assertPilotPermissions, checkServedPilotPermissions, checkServedTeamClient };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
