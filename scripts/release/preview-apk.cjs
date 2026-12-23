const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { expoProject } = require('./preview.cjs');
const { owner, slug } = require('../../app.json').expo;

// The signed Pixel 7 release was built locally and reserved on EAS.
const lastLocalVersionCode = 27;
function requireVersionCode(value, minimum) {
  const code = Number(value);
  assert.ok((typeof value === 'string' || typeof value === 'number') &&
    Number.isSafeInteger(code) && String(code) === String(value) && code >= minimum && code <= 2100000000,
    'Expected Android versionCode ' + minimum + ' or higher. Check the Expo Android counter before retrying.');
}

const unfinished = new Set(['NEW', 'PENDING_UPLOAD', 'IN_QUEUE', 'IN_PROGRESS']);
function usable(build) {
  const ready = build.status === 'FINISHED' && !!build.artifacts?.buildUrl &&
    (!build.expirationDate || Date.parse(build.expirationDate) > Date.now());
  // Also validate an APK reused from a receipt, which skips submission.
  if (ready) requireVersionCode(build.appBuildVersion, lastLocalVersionCode + 1);
  return ready;
}
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function checkBuild(build, id, sha) {
  assert.ok(build?.id === id && build.app?.id === expoProject && build.gitCommitHash === sha &&
    build.platform === 'ANDROID' && build.distribution === 'INTERNAL' &&
    build.buildProfile === 'preview' && build.message === 'Preview CI ' + sha,
    'Expo returned a different build or release');
}

function submitOrResume(sha, receipt, eas) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  if (receipt) {
    assert.ok(receipt.sha === sha && uuid.test(receipt.id), 'Invalid GitHub build receipt');
    const build = eas(['build:view', receipt.id, '--json']);
    checkBuild(build, receipt.id, sha);
    if (usable(build) || unfinished.has(build.status)) return receipt;
    assert.ok(['ERRORED', 'CANCELED', 'FINISHED'].includes(build.status), 'Unknown Expo build status');
  }
  // A reset remote counter would spend a build on an Android downgrade.
  const remote = eas(['build:version:get', '--platform', 'android', '--profile', 'preview', '--non-interactive', '--json']);
  requireVersionCode(remote?.versionCode, lastLocalVersionCode);
  const [build] = eas(['build','--platform','android','--profile','preview','--message','Preview CI ' + sha,
    '--no-wait','--non-interactive','--json']);
  assert.ok(build && uuid.test(build.id), 'Missing Expo build ID');
  return { sha, id: build.id };
}

async function waitForApk({ sha, id }, eas, pause = delay) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert.match(id, uuid);
  for (let attempt = 0; attempt < 180; attempt++) {
    const build = eas(['build:view', id, '--json']);
    checkBuild(build, id, sha);
    if (usable(build)) return `https://expo.dev/accounts/${owner}/projects/${slug}/builds/${id}`;
    assert.ok(unfinished.has(build.status), 'Preview APK did not finish successfully: ' + build.status);
    await pause(30000);
  }
  throw Error('Timed out waiting for the Preview APK. Retrying this workflow will resume its recorded build.');
}
module.exports = { submitOrResume, waitForApk };
if (require.main === module) {
  const eas = args => JSON.parse(execFileSync('eas', args, { encoding:'utf8', stdio:['ignore','pipe','inherit'] }));
  const [command, file] = process.argv.slice(2);
  async function run() {
    if (command === 'submit') {
      const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
      const receipt = submitOrResume(process.env.TESTED_SHA, previous, eas);
      fs.writeFileSync(file, JSON.stringify(receipt));
    } else {
      assert.equal(command, 'wait');
      const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.equal(receipt.sha, process.env.TESTED_SHA);
      const url = await waitForApk(receipt, eas);
      fs.appendFileSync(process.env.GITHUB_OUTPUT, 'url=' + url + '\n');
    }
  }
  run().catch(error => { console.error(error.message); process.exitCode = 1; });
}
