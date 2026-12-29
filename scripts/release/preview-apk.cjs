const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { expoProject } = require('./preview.cjs');
const { owner, slug, android } = require('../../app.json').expo;

// The signed Pixel 7 release was built locally and reserved on EAS.
const lastLocalVersionCode = 44;
const maxVersionCode = 2100000000;
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function versionCode(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return 0;
  const code = Number(value);
  return Number.isSafeInteger(code) && String(code) === String(value) && code > 0 && code <= maxVersionCode ? code : 0;
}

// Expired links can still have installations. Count every finished build for this
// package, even if it never reached the release summary. Only the exact same
// build can be retried without advancing past its own version.
function versionFloor(eas, candidate) {
  let floor = lastLocalVersionCode;
  let hasRecordedVersion = false;
  const seen = new Set();
  const limit = 50;
  for (let offset = 0; ; offset += limit) {
    const page = eas(['build:list', '--platform', 'android', '--app-identifier', android.package,
      '--status', 'finished', '--limit', String(limit), '--offset', String(offset), '--non-interactive', '--json']);
    assert.ok(Array.isArray(page) && page.length <= limit, 'Invalid Expo Android build history');
    // This project already has finished builds. An empty first page could hide
    // an installed version. An empty page after a full page is normal.
    assert.ok(offset > 0 || page.length > 0,
      'Empty Expo Android build history. Check the project, package and retained builds before retrying.');
    for (const entry of page) {
      assert.ok(uuid.test(entry?.id) && !seen.has(entry.id) && entry.app?.id === expoProject &&
        entry.appIdentifier === android.package && entry.platform === 'ANDROID' && entry.status === 'FINISHED',
        'Unexpected or changing Expo Android build history. Retry after builds settle.');
      seen.add(entry.id);
      const code = versionCode(entry.appBuildVersion);
      // A rejected APK with missing metadata must not poison its replacement.
      if (!code) continue;
      hasRecordedVersion = true;
      if (candidate && entry.id === candidate.id && code === versionCode(candidate.appBuildVersion)) continue;
      floor = Math.max(floor, code);
    }
    if (page.length < limit) {
      assert.ok(hasRecordedVersion, 'Expo Android build history has no valid versionCode in ' + seen.size +
        ' finished builds. Restore the highest distributed code or establish a reviewed baseline. ' +
        'See docs/preview-deployment.md before retrying.');
      return floor;
    }
  }
}

// A reset remote counter would spend a build on an Android downgrade.
function checkCounter(eas, floor) {
  const remote = eas(['build:version:get', '--platform', 'android', '--profile', 'preview', '--non-interactive', '--json']);
  const counter = versionCode(remote?.versionCode);
  assert.ok(counter >= floor && counter < maxVersionCode,
    'Expected Android versionCode counter of at least ' + floor + ' with room to increment. Check Expo before retrying.');
  return counter;
}

function checkVersions(eas) {
  const floor = versionFloor(eas);
  return { floor, counter: checkCounter(eas, floor) };
}

const unfinished = new Set(['NEW', 'PENDING_UPLOAD', 'IN_QUEUE', 'IN_PROGRESS']);
function ready(build) {
  return build.status === 'FINISHED' && !!build.artifacts?.buildUrl &&
    (!build.expirationDate || Date.parse(build.expirationDate) > Date.now());
}
function checkBuild(build, id, sha) {
  assert.ok(build?.id === id && build.app?.id === expoProject && build.gitCommitHash === sha &&
    build.platform === 'ANDROID' && build.appIdentifier === android.package && build.distribution === 'INTERNAL' &&
    build.buildProfile === 'preview' && build.message === 'Preview CI ' + sha,
    'Expo returned a different build or release');
}

function submitOrResume(sha, receipt, eas) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  let previous;
  if (receipt) {
    assert.ok(receipt.sha === sha && uuid.test(receipt.id), 'Invalid GitHub build receipt');
    previous = eas(['build:view', receipt.id, '--json']);
    checkBuild(previous, receipt.id, sha);
    if (unfinished.has(previous.status)) return receipt;
    assert.ok(['ERRORED', 'CANCELED', 'FINISHED'].includes(previous.status), 'Unknown Expo build status');
  }
  const finished = previous?.status === 'FINISHED' ? previous : null;
  const floor = versionFloor(eas, finished);
  const code = versionCode(finished?.appBuildVersion);
  if (finished && ready(finished) && code > floor) return receipt;
  // If the receipt expired during pagination, its version still counts for a replacement.
  checkCounter(eas, Math.max(floor, code));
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
    if (ready(build)) {
      const floor = versionFloor(eas, build);
      assert.ok(ready(build), 'Preview APK expired during the history check. Retry the regular build or choose an unexpired APK.');
      assert.ok(versionCode(build.appBuildVersion) > floor,
        'Expected Android versionCode above ' + floor + '. Retry the regular build or select an eligible signed APK.');
      return `https://expo.dev/accounts/${owner}/projects/${slug}/builds/${id}`;
    }
    assert.ok(unfinished.has(build.status), 'Preview APK did not finish successfully: ' + build.status);
    await pause(30000);
  }
  throw Error('Timed out waiting for the Preview APK. Retrying this workflow will resume its recorded build.');
}
module.exports = { checkVersions, submitOrResume, waitForApk };
if (require.main === module) {
  const eas = args => JSON.parse(execFileSync('eas', args, {
    encoding:'utf8', stdio:['ignore','pipe','inherit'], maxBuffer: 8 * 1024 * 1024,
  }));
  const [command, file] = process.argv.slice(2);
  async function run() {
    if (['submit', 'wait', 'verify'].includes(command)) {
      assert.match(process.env.TESTED_SHA, /^[a-f0-9]{40}$/);
      require('./request-team-client.cjs').checkTeamSource(process.env.TESTED_SHA);
    }
    if (command === 'check-versions') {
      const { floor, counter } = checkVersions(eas);
      console.log('Android versionCode floor: ' + floor + ', Expo counter: ' + counter);
    } else if (command === 'submit') {
      const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
      const receipt = submitOrResume(process.env.TESTED_SHA, previous, eas);
      fs.writeFileSync(file, JSON.stringify(receipt));
    } else {
      assert.ok(command === 'wait' || command === 'verify');
      const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.equal(receipt.sha, process.env.TESTED_SHA);
      if (command === 'verify') {
        await waitForApk(receipt, eas, () => { throw Error('The selected Preview APK is still building.'); });
        console.log('Verified the signed Preview build metadata and Android version.');
      } else {
        const url = await waitForApk(receipt, eas);
        fs.appendFileSync(process.env.GITHUB_OUTPUT, 'url=' + url + '\n');
      }
    }
  }
  run().catch(error => { console.error(error.message); process.exitCode = 1; });
}
