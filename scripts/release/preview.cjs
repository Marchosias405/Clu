const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const fs = require('node:fs');
const path = require('node:path');

const project = 'udbijakeasbvoycjyghe';
const origin = 'https://' + project + '.supabase.co';
const pilot = 'https://clu--pilot.expo.app';
const expoProject = 'a5524197-aec7-42b0-a8ea-37d5fe714c68';
const workers = ['account-deletion', 'android-push', 'email-verified', 'sfu-verification', 'mfa-recovery'];
const badgeFile = '20261227051922_request_verification_badges.sql';
const noticeFile = '20261227061405_offer_badge_notice.sql';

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

// The original migration has already run on Preview. For fresh installs only,
// withhold its grants in the staged copy. The notice migration grants access
// in the same transaction as the corrected readers. Hash these staged bytes.
function withholdBadgeGrants(sql) {
  const grants = `grant execute on function messaging_private.request_contact_v2(uuid,uuid),
  public.get_request_contact_v2(uuid,uuid), request_private.offer_page_v5(uuid,integer,integer),
  public.get_request_offer_page_v5(uuid,integer,integer) to authenticated;`;
  const normalized = sql.replaceAll('\r\n', '\n');
  assert.ok(normalized.includes(grants), 'Unexpected Preview request badge grants');
  return normalized.replace(grants, '-- Grants deferred to the offer notice migration.');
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
      assert.ok(files.includes(noticeFile), 'Missing Preview offer notice migration');
      fs.writeFileSync(destination, withholdBadgeGrants(fs.readFileSync(source, 'utf8')));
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
async function checkServedTeamClient(send = fetch) {
  async function read(route, type, limit) {
    const response = await send(pilot + route, {
      method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store',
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
      return Buffer.concat(parts).toString('utf8');
    } finally {
      if (!response.bodyUsed) await response.body?.cancel();
    }
  }
  const entries = new Set();
  for (const route of ['/sign-in', '/requests', '/requests/offers', '/requests/00000000-0000-4000-8000-000000000001']) {
    const html = await read(route, /^text\/html(?:\s*;|$)/i, 1024 * 1024);
    const scripts = [...html.matchAll(/<script src="(\/_expo\/static\/js\/web\/entry-[a-f0-9]{32}\.js)" defer>/g)];
    assert.equal(scripts.length, 1, 'Expected one Expo entry on pilot ' + route);
    entries.add(scripts[0][1]);
  }
  assert.equal(entries.size, 1, 'Pilot routes serve different builds');
  const [entry] = entries;
  const bundle = await read(entry, /^(?:application|text)\/javascript(?:\s*;|$)/i, 12 * 1024 * 1024);
  assert.ok(bundle.includes(JSON.stringify(origin)), 'Pilot bundle missing the Clu Preview backend');
  require('./request-team-client.cjs').checkTeamClient({ [entry]: bundle });
  return entry;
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
  } else if (command === 'verify-pilot' || command === 'verify-team-pilot') {
    if (command === 'verify-pilot') {
      await checkServedPilotPermissions();
      console.log('Verified Permissions-Policy on the published pilot authentication pages.');
    }
    console.log('Verified live Preview sign-in, request routes and team controls in', await checkServedTeamClient());
  } else if (command === 'target' || command === 'smoke') {
    target(process.env);
    const response = await fetch(origin + '/auth/v1/settings', {
      headers: { apikey: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY }, redirect: 'error', signal: AbortSignal.timeout(20000),
    });
    assert.ok(response.ok && (await response.json()).external?.email === true, 'Preview email Auth check failed');
    if (command === 'smoke') {
      await checkDeletionPreflight();
      await require('./preview-sfu.cjs').requireReadiness(process.env);
      const callback = await fetch(origin + '/functions/v1/email-verified', { redirect: 'error', signal: AbortSignal.timeout(20000) });
      assert.ok(callback.ok && (await callback.text()).startsWith('Clu\n'), 'Preview email callback check failed');
    }
  } else throw Error('Unknown Preview release command');
}

module.exports = { project, expoProject, eligible, target, prepare, deferred, badgeFile, noticeFile, checkDeletionPreflight,
  assertPilotPermissions, checkServedPilotPermissions, checkServedTeamClient };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
