/* global __dirname */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Only self-contained regression fixtures belong here. The *-local and browser
// suites need running services and have their own jobs in CI.
const fixtures = (...names) => names.map(name => 'scripts/test-' + name + '.cjs');
const suites = new Map([
  ['auth', [
    ...fixtures('supabase-runtime', 'private-drafts', 'mfa', 'mfa-ui', 'auth-routing',
      'sign-in-screen', 'signup-screen', 'social-sign-in', 'session-recovery',
      'forgot-password-screen', 'password-recovery', 'account-deletion-client',
      'account-deletion-screen', 'deletion-verification'),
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
  ['release', [
    ...fixtures('public-client-security', 'build-dependencies'),
    'scripts/test-edge-request-boundaries.mjs', 'scripts/release/preview.test.cjs',
    'scripts/release/preview-migrations.test.cjs', 'scripts/release/preview-reader-proof.test.cjs',
  ]],
]);

function check(requested) {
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

  let total = 0;
  let failures = 0;
  try {
    for (const group of groups) {
      const files = suites.get(group);
      const before = failures;
      for (const file of files) {
        const result = spawnSync(process.execPath, [file], {
          cwd: root, env, windowsHide: true, timeout: 60000, stdio: 'ignore',
        });
        total++;
        if (result.error || result.status !== 0) {
          failures++;
          // Assertion output can contain private values. Share only the test path.
          console.error('FAIL ' + file + ' (' + (result.error?.code || result.signal || 'exit ' + result.status) + ')');
        }
      }
      console.log(group + '  ' + (files.length - (failures - before)) + '/' + files.length + ' files passed');
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  console.log((total - failures) + '/' + total + ' security test files passed');
  return failures ? 1 : 0;
}

process.exitCode = check(process.argv.slice(2));
