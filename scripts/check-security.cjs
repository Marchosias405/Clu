/* global __dirname */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Only self-contained regression fixtures belong here. The *-local and browser
// suites need running services and have their own jobs in CI.
const fixtures = (...names) => names.map(name => 'scripts/test-' + name + '.cjs');
// The reviewer demo is only present on the app branches that ship it.
const authTests = require('../package.json').scripts['test:auth-runtime'] || '';
const suites = new Map([
  ['auth', [
    ...fixtures('supabase-runtime', 'private-drafts', 'mfa', 'mfa-ui', 'auth-routing',
      'sign-in-screen', 'signup-screen', 'social-sign-in', 'session-recovery',
      'forgot-password-screen', 'password-recovery', 'account-deletion-client',
      'account-deletion-screen', 'deletion-verification'),
    ...(authTests.includes('scripts/test-student-demo.cjs') ? fixtures('student-demo') : []),
    'scripts/test-sfu-verification-mail.mjs', 'scripts/test-mfa-recovery-mail.mjs',
  ]],
  ['privacy', fixtures('home-dashboard', 'profile-states', 'student-profile-states',
    'profile-interests', 'course-reviews-client', 'course-reviews-ui', 'loading-gates',
    'student-blocks', 'block-student-control')],
  ['requests', fixtures('create-request-form', 'request-details', 'request-feed',
    'request-offers-lifecycle', 'request-contact-entry', 'request-contacts-client',
    'request-conversations-client')],
  ['messages', [
    ...fixtures('messages-client', 'message-entry-lifecycle', 'classmate-message-entry',
      'conversation-inbox', 'message-thread', 'messages-realtime', 'unread-messages',
      'group-conversations-client', 'group-messaging-ui', 'group-create-screen',
      'group-app-integration', 'notifications-client', 'notifications-provider',
      'notifications-ui', 'notification-inbox'),
    'scripts/test-android-push-worker.mjs',
  ]],
  ['admin', fixtures('safety-reports', 'report-draft', 'moderation', 'moderation-access',
    'moderation-enforcement', 'moderation-appeals', 'direct-moderation',
    'direct-moderation-screen', 'admin-profile-avatar')],
  ['catalog', fixtures('sfu-catalog', 'sfu-catalog-import', 'course-catalog-client',
    'course-catalog-ui', 'catalog-worker', 'admin-catalog', 'admin-catalog-screen')],
  ['interface', fixtures('bottom-navigation', 'confirmation-dialog', 'email-verification-callback',
    'interface-usability', 'legal-documents', 'loading-state', 'message-thread-layout', 'motion')],
  ['release', [
    ...fixtures('public-client-security', 'build-dependencies', 'security-report'),
    'scripts/test-edge-request-boundaries.mjs', 'scripts/release/preview.test.cjs',
    'scripts/release/preview-migrations.test.cjs', 'scripts/release/preview-reader-proof.test.cjs',
  ]],
]);

// A child can exit successfully with an unresolved promise. Require a test
// summary or the fixture's final PASS marker before counting it as complete.
function completion(output, file) {
  if (!/^TAP version /m.test(output)) {
    const lines = output.trimEnd().split(/\r?\n/);
    const last = lines.at(-1);
    const oneCheck = ['scripts/test-account-deletion-client.cjs', 'scripts/test-account-deletion-screen.cjs',
      'scripts/test-deletion-verification.cjs', 'scripts/test-android-push-worker.mjs',
      'scripts/test-email-verification-callback.cjs'].includes(file) && lines.length === 1 && /^PASS .+/.test(last);
    const summary = /^(?:[^:\r\n]+: [1-9]\d* (?:(?:checks|(?:interaction )?groups) )?passed|[^:\r\n]+ checks passed: [1-9]\d*)\.?$/i;
    return oneCheck || summary.test(last) ? { skipped: 0 } : null;
  }
  if (/^(?:not ok\b|Bail out!)/m.test(output)) return null;
  const fields = [...output.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\r?$/gm)];
  if (fields.length !== 6) return null;
  const counts = Object.fromEntries(fields.map(([, key, value]) => [key, Number(value)]));
  if (!counts.pass || counts.fail !== 0 || counts.cancelled !== 0 || counts.todo !== 0
    || counts.pass + counts.skipped !== counts.tests) return null;
  return { skipped: counts.skipped };
}

function check(requested, onSummary) {
  const groups = requested.length ? new Set(requested) : new Set(suites.keys());
  for (const group of groups) {
    if (!suites.has(group)) {
      console.error('Choose one or more of ' + [...suites.keys()].join(', ') + ', or omit for all.');
      return 2;
    }
  }

  const root = path.resolve(__dirname, '..');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'clu-check-'));
  const env = {
    HOME: scratch, USERPROFILE: scratch, TMPDIR: scratch, TMP: scratch, TEMP: scratch,
    CI: '1', EXPO_OFFLINE: '1', EXPO_NO_TELEMETRY: '1', SUPABASE_TELEMETRY_DISABLED: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', npm_config_offline: 'true',
  };
  // Keep developer and Actions credentials out of test processes.
  for (const key of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT']) {
    if (process.env[key]) env[key] = process.env[key];
  }

  const rows = [];
  let total = 0;
  let failures = 0;
  let skipped = 0;
  try {
    for (const group of groups) {
      const files = suites.get(group);
      const before = failures;
      const priorSkips = skipped;
      for (const file of files) {
        const result = spawnSync(process.execPath, ['--test-reporter=tap', file], {
          cwd: root, env, windowsHide: true, timeout: 60000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
        });
        total++;
        const summary = completion(result.stdout || '', file);
        if (result.error || result.status !== 0 || !summary) {
          failures++;
          // Child output can include private values. Only print known labels and counts.
          const reason = result.error?.code || result.signal || (result.status ? 'exit ' + result.status : 'incomplete');
          console.error('FAIL ' + file + ' (' + reason + ')');
        } else if (summary.skipped) {
          skipped += summary.skipped;
          console.log('SKIP ' + file + ' (' + summary.skipped + ' cases)');
          // The two SQL cases require a separate disposable Supabase stack.
          if (file !== 'scripts/test-sfu-catalog-import.cjs' || summary.skipped !== 2) {
            console.error('FAIL ' + file + ' (unexpected skips)');
            failures++;
          }
        }
      }
      const completed = files.length - (failures - before);
      rows.push('| ' + group + ' | ' + completed + '/' + files.length + ' | ' + (skipped - priorSkips) + ' |');
      console.log(group + '  ' + completed + '/' + files.length + ' files completed');
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  console.log((total - failures) + '/' + total + ' security test files completed, ' + skipped + ' TAP cases skipped');
  if (process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
      '### Clu offline regression checks', '',
      '| Group | Files completed | Cases skipped |', '| --- | ---: | ---: |',
      ...rows, '', 'Database, browser and device checks are separate.', '',
    ].join('\n'));
  }
  onSummary?.({ total, failures, skipped });
  return failures ? 1 : 0;
}

module.exports = { completion, check };
if (require.main === module) process.exitCode = check(process.argv.slice(2));
