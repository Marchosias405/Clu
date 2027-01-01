const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const test = require('node:test');

const expo = createRequire(require.resolve('expo/package.json'));
const cli = createRequire(expo.resolve('@expo/cli/package.json'));
const fixture = path.resolve('vendor/decode-uri-component-0.5.1.tgz');

function output(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clu-unpack-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}

test('Expo CLI awaits the patched tar reader for both pipeline and file extraction', async t => {
  const adapter = createRequire(cli.resolve('tar'));
  const reader = adapter('tar-reader/package.json');
  assert.equal(adapter('./package.json').name, '@clu/expo-cli-tar');
  assert.equal(reader.name, 'tar');
  assert.equal(require('../vendor/expo-cli-tar/package.json').dependencies['tar-reader'], `npm:tar@${reader.version}`);
  const { extractLocalNpmTarballAsync } = cli('./build/src/utils/npm.js');
  const streamDir = output(t);
  const fileDir = output(t);
  const digest = await extractLocalNpmTarballAsync(fixture, {
    cwd: streamDir, strip: 1, fileList: ['package/package.json'], checksumAlgorithm: 'sha256',
  });
  assert.equal(digest, createHash('sha256').update(fs.readFileSync(fixture)).digest('hex'));
  assert.deepEqual(fs.readdirSync(streamDir), ['package.json']);
  await cli('tar').extract({ file: fixture, cwd: fileDir });
  const expected = fs.readFileSync(path.join(fileDir, 'package', 'package.json'), 'utf8');
  assert.equal(JSON.parse(expected).name, 'decode-uri-component');
  assert.equal(fs.readFileSync(path.join(streamDir, 'package.json'), 'utf8'), expected);
});

test('Expo CLI receives input failures instead of reporting a successful extraction', async t => {
  const { extractNpmTarballAsync } = cli('./build/src/utils/npm.js');
  const stream = Readable.from((async function* () {
    yield fs.readFileSync(fixture).subarray(0, 16);
    throw new Error('interrupted fixture');
  })());
  await assert.rejects(extractNpmTarballAsync(stream, { cwd: output(t) }), /interrupted fixture/);
});

test('Expo CLI can stop at the first glob match, finish an empty walk and list every match', async t => {
  const adapter = createRequire(cli.resolve('glob'));
  const reader = adapter('glob-reader/package.json');
  assert.equal(adapter('./package.json').name, '@clu/expo-cli-glob');
  assert.equal(reader.name, 'glob');
  assert.equal(require('../vendor/expo-cli-glob/package.json').dependencies['glob-reader'], `npm:glob@${reader.version}`);

  // Exercise the installed CLI, including the abort it sends after the first match.
  const { anyMatchAsync, everyMatchAsync } = cli('./build/src/utils/glob.js');
  const cwd = output(t);
  const files = ['one.tsx', 'two.tsx'];
  for (const file of files) fs.writeFileSync(path.join(cwd, file), '');
  const first = await anyMatchAsync('*.tsx', { cwd });
  assert.equal(first.length, 1);
  assert.ok(files.includes(first[0]));
  assert.deepEqual(await anyMatchAsync('*.missing', { cwd }), []);
  assert.deepEqual((await everyMatchAsync('*.tsx', { cwd })).sort(), files);
});

test('Expo Metro reads the icon, processes CSS and finds the application routes', () => {
  const { getAssetSize } = expo('@expo/metro/metro/Assets');
  const icon = require('../app.json').expo.icon;
  const { width, height } = getAssetSize('png', fs.readFileSync(icon), icon);
  assert.ok(width > 0 && height === width);
  const metroConfig = createRequire(expo.resolve('@expo/metro-config/package.json'));
  assert.equal(metroConfig('postcss').parse('a { color: red }').first.first.value, 'red');
  const rn = createRequire(require.resolve('react-native/package.json'));
  const routes = rn('glob').sync('src/app/**/*.tsx', { nodir: true });
  assert.ok(routes.some(route => cli('minimatch').minimatch(route.replaceAll('\\', '/'), 'src/app/_layout.tsx')));
});

test('coverage tooling, Edge launcher and Xcode helpers retain their expected APIs', async () => {
  const istanbul = createRequire(require.resolve('babel-plugin-istanbul'));
  const TestExclude = istanbul('test-exclude');
  const exclude = new TestExclude({ cwd: path.resolve('src/context'), extension: ['.tsx'] });
  const files = exclude.globSync().sort();
  assert.ok(files.includes('SfuVerificationContext.tsx'));
  assert.deepEqual((await exclude.glob()).sort(), files);
  const middleware = createRequire(require.resolve('@react-native/dev-middleware'));
  assert.equal(typeof middleware('chromium-edge-launcher').Launcher.getFirstInstallation, 'function');
  const project = require('xcode').project('fixture.pbxproj');
  project.hash = { project: { objects: {} } };
  assert.match(project.generateUuid(), /^[0-9A-F]{24}$/);
});
