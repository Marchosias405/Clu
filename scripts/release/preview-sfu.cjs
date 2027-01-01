/* global __dirname */
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Writable } = require('node:stream');
const { createInterface } = require('node:readline/promises');
const { project, target } = require('./preview.cjs');

const origin = 'https://' + project + '.supabase.co';
const day = 24 * 60 * 60 * 1000;
class StaleMfaWorker extends Error {}

// The release operator records the result in the protected Preview environment.
// Scope their attestation to the tested backend sources across OS line endings.
function backendDigest() {
  const root = path.resolve(__dirname, '../../supabase');
  const hash = createHash('sha256').update(origin);
  for (const dir of ['migrations', 'functions/sfu-verification']) {
    for (const file of fs.readdirSync(path.join(root, dir)).sort()) {
      if (!/\.(sql|ts|mjs)$/.test(file)) continue;
      hash.update(dir + '/' + file + '\0');
      hash.update(fs.readFileSync(path.join(root, dir, file), 'utf8').replaceAll('\r\n', '\n'));
    }
  }
  return hash.digest('hex');
}

async function checkHosted(env, send = fetch, { afterDeployment = false, interruptedWeb = false } = {}) {
  target(env);
  const headers = { apikey: env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json' };
  const rpcs = [['is_my_sfu_verified', {}], ['confirm_my_sfu_email', { p_code: '' }]];
  // Operators can collect the SFU receipt before deploying the new recovery
  // code. Only promotion needs the new RPC and the matching worker.
  if (afterDeployment) {
    rpcs.push(['process_backup_email', {
      p_user_id: null, p_session_id: null, p_aal: null, p_email: null,
      p_backup_email: null, p_action: 'backup-status', p_digest: null, p_revision: null,
    }]);
    // Do not promote a partial rollout that still exposes the old badge readers.
    const contact = { p_request_id: null, p_other_profile_id: null };
    const offers = { p_request_id: null, p_limit: 1, p_offset: 0 };
    if (interruptedWeb) {
      rpcs.push(['get_request_contact', contact], ['get_request_offer_page_v4', offers],
        ['get_request_contact_v2', contact], ['get_request_offer_page_v5', offers]);
    }
    rpcs.push(['get_request_contact_v3', contact, interruptedWeb],
      ['get_request_offer_page_v6', offers, interruptedWeb],
      ['submit_my_request_offer_with_notice', {
        p_action: null, p_target_id: null, p_expected_round: null, p_expected_points: null, p_message: null,
      }],
      ['change_request_team', {
        p_request_id: null, p_action: null, p_expected_round: null, p_expected_points: null,
        p_expected_revision: null, p_offer_id: null, p_replace_id: null,
      }]);
  }
  // Only a web recovery export for the known interrupted install expects
  // BOTH new readers to be absent. Any other failure must stop the release.
  for (const [rpc, body, missing] of rpcs) {
    const response = await send(origin + '/rest/v1/rpc/' + rpc, {
      method: 'POST', redirect: 'error', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
    });
    const [status, code] = missing ? [404, 'PGRST202'] : [401, '42501'];
    assert.ok(response.status === status && (await response.json()).code === code,
      'Unexpected availability or access for Preview RPC ' + rpc);
  }
  const worker = await send(origin + '/functions/v1/sfu-verification', {
    method: 'HEAD', redirect: 'error', headers, signal: AbortSignal.timeout(15000),
  });
  assert.ok(worker.status === 204, 'Check the deployed SFU verification worker and its Resend secret');
  if (afterDeployment) {
    const recovery = await send(origin + '/functions/v1/mfa-recovery', {
      method: 'HEAD', redirect: 'error', headers, signal: AbortSignal.timeout(15000),
    });
    const version = recovery.headers.get('X-Clu-Backup-Email');
    if (recovery.status === 204 && version === '1') {
      throw new StaleMfaWorker('Outdated mfa-recovery worker. See docs/preview-deployment.md#restore-the-mfa-worker.');
    }
    assert.ok(recovery.status === 204 && version === '2',
      'Check the deployed mfa-recovery worker for backup email support and its Resend secret');
  }
}

async function requireReadiness(env, send = fetch, clock = Date.now, recoveryWorkdir) {
  const interruptedWeb = recoveryWorkdir !== undefined;
  if (interruptedWeb) await require('./preview-reader-proof.cjs').assertRecoveryBackend(recoveryWorkdir, { interruptedWeb });
  await checkHosted(env, send, { afterDeployment: true, interruptedWeb });
  requireDelivery(env, clock);
}

function requireDelivery(env, clock) {
  const now = clock();
  const match = /^(\d{13})\.([a-f0-9]{64})$/.exec(env.CLU_PREVIEW_SFU_CHECK || '');
  assert.ok(match && match[2] === backendDigest() && Number(match[1]) <= now && now - Number(match[1]) < day,
    'Run the Preview SFU delivery check and record its fresh result before promotion. See docs/preview-deployment.md');
}

// Diagnose an interrupted worker upgrade without opening a path around smoke.
// Only the operator can deploy the one worker after separate release approval.
async function checkMfaRepair(env, send = fetch, clock = Date.now) {
  target(env);
  const { readPreviewRows, assertRecoveryBackend } = require('./preview-reader-proof.cjs');
  const directory = env.CLU_PREVIEW_WORKDIR;
  const rows = await readPreviewRows(directory, `select
    (select count(*) = 7 from supabase_migrations.schema_migrations where (version, name) in (
      ('20261223074500','mfa_recovery'), ('20261223081000','sfu_recovery'),
      ('20261223083000','sfu_recovery_standing'), ('20261224070500','verified_backup_email'),
      ('20261224075501','unify_recovery_mail_limits'), ('20261224094539','protect_backup_mail_capacity'),
      ('20261226071604','backup_email_state_and_retries')
    )) as prerequisites,
    to_regprocedure('public.get_request_contact_v3(uuid,uuid)') is not null as contact,
    to_regprocedure('public.get_request_offer_page_v6(uuid,integer,integer)') is not null as offers`);
  assert.ok(rows.length === 1 && rows[0]?.prerequisites === true && typeof rows[0].contact === 'boolean' &&
    rows[0].contact === rows[0].offers, 'Check the Preview MFA migration history and request reader pair.');
  const interruptedWeb = !rows[0].contact;
  await assertRecoveryBackend(directory, { interruptedWeb });
  try {
    await checkHosted(env, send, { afterDeployment: true, interruptedWeb });
  } catch (error) {
    if (!(error instanceof StaleMfaWorker)) throw error;
    requireDelivery(env, clock);
    return;
  }
  throw new Error('The Preview MFA worker is already current.');
}

async function verifyDelivery(client, email, readCode, repeat) {
  async function status(expected) {
    const { data, error } = await client.rpc('is_my_sfu_verified');
    assert.ok(!error && data === expected, 'Unexpected test account eligibility');
  }
  await status(false);
  const sent = await client.functions.invoke('sfu-verification', { body: { email } });
  assert.ok(!sent.error && sent.data?.accepted === true, 'Preview could not issue the email');
  const code = (await readCode()).trim();
  assert.ok(/^[a-f0-9]{10}$/i.test(code), 'Expected the latest 10-character email code');
  const result = await client.rpc('confirm_my_sfu_email', { p_code: code });
  // Repeat checks prove delivery using a second test login and the same
  // mailbox without granting more points or consuming new SFU addresses.
  assert.ok(repeat ? result.error?.code === 'PT409' : !result.error && result.data === true,
    'Unexpected verification result. Check the test accounts, mailbox and latest code');
  await status(!repeat);
}

async function main() {
  const mode = process.argv[2];
  assert.ok(process.stdin.isTTY && ['enroll', 'repeat'].includes(mode), 'Choose enroll or repeat in a private terminal');
  await checkHosted(process.env);
  const { createClient } = require('@supabase/supabase-js');
  const client = createClient(origin, process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const input = createInterface({ input: process.stdin, terminal: true,
    output: new Writable({ write(_chunk, _encoding, done) { done(); } }) });
  const ask = async label => {
    process.stdout.write(label + ' (hidden) ');
    const value = await input.question('');
    process.stdout.write('\n');
    return value;
  };
  let signedIn = false;
  try {
    const email = (await ask('Dedicated unverified Preview login')).trim();
    const password = await ask('Test password');
    const login = await client.auth.signInWithPassword({ email, password });
    assert.ok(!login.error && login.data.session, 'Check the dedicated Preview login');
    signedIn = true;
    const mailbox = (await ask('Send one code to your controlled SFU test email')).trim();
    await verifyDelivery(client, mailbox, () => ask('Code received in the SFU inbox'), mode === 'repeat');
    console.log('CLU_PREVIEW_SFU_CHECK=' + Date.now() + '.' + backendDigest());
  } finally {
    input.close();
    if (signedIn) await client.auth.signOut({ scope: 'local' });
  }
}

module.exports = { backendDigest, checkHosted, requireReadiness, checkMfaRepair, verifyDelivery };
if (require.main === module) main().catch(error => {
  console.error(error.code === 'ERR_ASSERTION' ? error.message : 'Preview verification check failed');
  process.exitCode = 1;
});
