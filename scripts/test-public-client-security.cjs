const { Buffer } = require('node:buffer');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { test } = require('node:test');
const { checkPublicConfig, checkGoogleServicesFile } = require('./public-client-config.cjs');

test('the security runner distinguishes a partial TAP run from missing or failed evidence', () => {
  const { completion } = require('./check-security.cjs');
  const tap = 'TAP version 13\n# tests 3\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 2\n# todo 0\n';
  assert.deepEqual(completion(tap), { skipped: 2 });
  assert.equal(completion(tap.replace('# pass 1', '# pass 0').replace('# skipped 2', '# skipped 3')), null);
  assert.equal(completion(tap.replace('# fail 0', '# fail 1')), null);
  assert.equal(completion(tap.split('# cancelled')[0]), null);
  assert.equal(completion(tap + 'not ok 4 - late failure\n'), null);
  assert.equal(completion(tap + tap), null);
  assert.equal(completion('Fixture: 1 check never passed.'), null);
  assert.equal(completion(''), null);
  assert.equal(completion('Starting tests'), null);
  assert.equal(completion('Fixture: 0 checks passed.'), null);
  assert.equal(completion('PASS partial\nPASS also partial'), null);
  assert.deepEqual(completion('Fixture: 4 checks passed.\n'), { skipped: 0 });
});

test('local fixtures require an explicit API and database pair for alternate stacks', () => {
  const { spawnSync } = require('node:child_process');
  function configure(api, db, url = 'http://127.0.0.1:' + (api || '54321')) {
    const result = spawnSync(process.execPath,
      ['-e', "require('./scripts/local-student-fixtures.cjs').localClientConfig()"], {
        env: {
          SystemRoot: process.env.SystemRoot || '', CAMPUSCLUTCH_TEST_API_PORT: api, CAMPUSCLUTCH_TEST_DB_PORT: db,
          EXPO_PUBLIC_SUPABASE_URL: url, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'synthetic',
        },
        windowsHide: true, timeout: 5000, stdio: 'ignore',
      });
    assert.ifError(result.error);
    return result.status;
  }
  assert.equal(configure('', ''), 0);
  assert.equal(configure('57641', '57642'), 0);
  assert.equal(configure('57641', ''), 1);
  assert.equal(configure('', '57642'), 1);
  assert.equal(configure('57641', '57641'), 1);
  assert.equal(configure('57641', '57642', 'https://example.invalid'), 1);
});

// Exercise the actual helper without reading a developer's .env.local or running psql.
function fixtureHelper({ file = '', env = {}, tty = false, argv, platform = 'linux', psql = () => assert.fail('Unexpected SQL') } = {}) {
  const path = require('node:path');
  const filename = path.resolve('scripts/local-student-fixtures.cjs');
  const source = fs.readFileSync(filename, 'utf8');
  const fixture = { exports: {} };
  function fixtureRequire(name) {
    if (name === 'node:fs') return { existsSync: () => !!file, readFileSync: () => file };
    if (name === 'node:child_process') return { execFileSync: psql };
    return require(name);
  }
  if (argv) fixtureRequire.main = fixture;
  require('node:vm').runInNewContext(source, {
    module: fixture, __dirname: path.dirname(filename), URL, require: fixtureRequire,
    process: { env, argv, platform, stdin: { isTTY: tty }, stderr: { isTTY: tty } },
  });
  return fixture.exports;
}

test('standalone catalog, offers and messages prefer a matching local file over stale shell keys', () => {
  const url = 'http://127.0.0.1:54321';
  const env = { EXPO_PUBLIC_SUPABASE_URL: url, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'shell' };
  for (const type of ['PUBLISHABLE', 'ANON']) {
    const file = 'EXPO_PUBLIC_SUPABASE_URL=' + url + '\nEXPO_PUBLIC_SUPABASE_' + type + '_KEY=local';
    const helper = fixtureHelper({ file, env });
    assert.equal(helper.standaloneFixtures().key, 'local');
    assert.equal(helper.localClientConfig().key, 'shell');
    const other = file.replace(url, 'https://example.invalid');
    assert.equal(fixtureHelper({ file: other, env }).standaloneFixtures().key, 'shell');
    for (const staleUrl of ['https://example.invalid', 'http://127.0.0.1:57641']) {
      const stale = { ...env, EXPO_PUBLIC_SUPABASE_URL: staleUrl };
      const pair = fixtureHelper({ file, env: stale });
      const stack = pair.standaloneFixtures();
      assert.equal(stack.url, url);
      assert.equal(stack.key, 'local');
      assert.throws(() => pair.localClientConfig(), /local Supabase API/);
      assert.throws(() => fixtureHelper({ file: other, env: stale }).standaloneFixtures(), /local Supabase API/);
    }
  }
  assert.equal(fixtureHelper({ env }).standaloneFixtures().key, 'shell');
});

test('standalone API, probes, writes and cleanup always use one complete port pair', () => {
  const url = 'http://127.0.0.1:54321';
  const file = 'EXPO_PUBLIC_SUPABASE_URL=' + url + '\nEXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=default';
  const api = { CAMPUSCLUTCH_TEST_API_PORT: '57641' };
  const db = { CAMPUSCLUTCH_TEST_DB_PORT: '57642' };
  const custom = { ...api, ...db, EXPO_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:57641', EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'custom' };
  for (const env of [api, db, custom]) {
    const ports = [];
    const helper = fixtureHelper({ file, env, psql(command, args, options) {
      assert.equal(command, 'psql');
      ports.push(args[args.indexOf('-p') + 1]);
      return options.input.startsWith('select exists') ? 'f|123:456' : 'f';
    } });
    const stack = helper.standaloneFixtures();
    assert.equal(stack.url, env === custom ? custom.EXPO_PUBLIC_SUPABASE_URL : url);
    assert.equal(stack.key, env === custom ? 'custom' : 'default');
    const user = stack.createStudentFixture();
    stack.localSql('select false');
    assert.throws(() => helper.cleanupStudentFixtures([user]), /generated by this test process/);
    stack.cleanupStudentFixtures([user]);
    assert.deepEqual(ports, Array(3).fill(env === custom ? '57642' : '54322'));
    if (env !== custom) {
      assert.throws(() => helper.localClientConfig(), /both local test ports/);
      assert.throws(() => fixtureHelper({ env }).standaloneFixtures(), /both local test ports/);
    }
  }
  assert.throws(() => fixtureHelper({ file, env: { ...custom, CAMPUSCLUTCH_TEST_DB_PORT: '57641' } })
    .standaloneFixtures(), /separate API/);
});

test('unused malformed ports do not stop default, SQL-only or browser-only tests', () => {
  const url = 'http://127.0.0.1:54321';
  const file = 'EXPO_PUBLIC_SUPABASE_URL=' + url + '\nEXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=default';
  const psql = (_, args, options) => {
    assert.equal(args[args.indexOf('-p') + 1], '54322');
    return options.input.startsWith('select exists') ? 'f|123:456' : 'f';
  };
  for (const bad of ['oops', '99999', '1000']) {
    const api = fixtureHelper({ file, psql, env: { CAMPUSCLUTCH_TEST_API_PORT: bad } });
    const db = fixtureHelper({ file, psql, env: { CAMPUSCLUTCH_TEST_DB_PORT: bad } });
    for (const helper of [api, db]) {
      const stack = helper.standaloneFixtures();
      assert.equal(stack.url, url);
      stack.cleanupStudentFixtures([stack.createStudentFixture()]);
      assert.throws(() => helper.localClientConfig(), /local test port/);
    }
    assert.equal(api.localSql('select false'), 'f');
    assert.equal(db.localApiUrl(), url);
    assert.throws(() => api.localApiUrl(), /local test port/);
    assert.throws(() => db.localSql('select false'), /local test port/);
  }
});

test('student fixtures merge local keys by name across port changes and exclude hosted files', () => {
  const url = 'http://127.0.0.1:54321';
  const file = 'EXPO_PUBLIC_SUPABASE_URL=' + url + '\nEXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=local';
  const env = { EXPO_PUBLIC_SUPABASE_URL: url, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'stale' };
  assert.equal(fixtureHelper({ file, env }).localClientConfig().key, 'local');
  const keysOnly = 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=local';
  assert.equal(fixtureHelper({ file: keysOnly, env }).localClientConfig().key, 'local');
  const override = { ...env, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'active' };
  assert.equal(fixtureHelper({ file, env: override }).localClientConfig().key, 'active');
  assert.throws(() => fixtureHelper({ file: keysOnly, env: { ...env, EXPO_PUBLIC_SUPABASE_URL: 'https://example.invalid' } })
    .localClientConfig(), /local Supabase API/);
  const other = file.replace(url, 'http://127.0.0.1:57641');
  assert.equal(fixtureHelper({ file: other, env }).localClientConfig().key, 'local');
  assert.equal(fixtureHelper({ file: other, env: { EXPO_PUBLIC_SUPABASE_URL: url } }).localClientConfig().key, 'local');
  assert.equal(fixtureHelper({ file: other, env: override }).localClientConfig().key, 'active');
  assert.equal(fixtureHelper({ file: other, env }).standaloneFixtures().key, 'local');
  const hosted = file.replace(url, 'https://example.invalid');
  assert.equal(fixtureHelper({ file: hosted, env }).localClientConfig().key, 'stale');
  const noKey = fixtureHelper({ file: hosted, env: { EXPO_PUBLIC_SUPABASE_URL: url } });
  assert.throws(() => noKey.localClientConfig(), /public Supabase key/);
});

test('custom standalone checks require a matching API URL and retain local keys across port changes', () => {
  const file = 'EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321\nEXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=working';
  const ports = { CAMPUSCLUTCH_TEST_API_PORT: '57641', CAMPUSCLUTCH_TEST_DB_PORT: '57642' };
  const env = { ...ports, EXPO_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:57641' };
  const stale = { ...env, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'stale' };
  assert.throws(() => fixtureHelper({ file, env: ports }).standaloneFixtures(), /local Supabase API/);
  assert.throws(() => fixtureHelper({ file, env: ports }).localClientConfig(), /local Supabase API/);
  for (const settings of [env, stale]) {
    const stack = fixtureHelper({ file, env: settings }).standaloneFixtures();
    assert.equal(stack.url, env.EXPO_PUBLIC_SUPABASE_URL);
    assert.equal(stack.key, 'working');
  }
  const hosted = file.replace('http://127.0.0.1:54321', 'https://example.invalid');
  assert.throws(() => fixtureHelper({ file: hosted, env }).standaloneFixtures(), /public Supabase key/);
});

test('the browser recovery mock accepts a lone custom API port but never a hosted URL', () => {
  const url = 'http://127.0.0.1:57641';
  const env = { CAMPUSCLUTCH_TEST_API_PORT: '57641', EXPO_PUBLIC_SUPABASE_URL: url };
  const helper = fixtureHelper({ env });
  assert.equal(helper.localApiUrl(), url);
  assert.throws(() => helper.localClientConfig(), /both local test ports/);
  assert.throws(() => fixtureHelper({ env: { ...env, EXPO_PUBLIC_SUPABASE_URL: 'https://example.invalid' } })
    .localApiUrl(), /local Supabase API/);
});

test('cleanup retains identities and honors explicit waiting even with CI inherited', () => {
  for (const failure of ['transient', 'persistent', 'interactive', 'ci', 'ciOffer', 'redirected', 'bounded']) {
    const attempts = [];
    const tty = ['interactive', 'ci', 'bounded'].includes(failure);
    const env = failure.startsWith('ci') ? { CI: '1' } : {};
    const waits = ['interactive', 'redirected', 'ciOffer'].includes(failure);
    const helper = fixtureHelper({ tty, env, psql(command, args, options) {
      assert.equal(command, 'psql');
      if (options.input.startsWith('select exists')) return 'f|123:456';
      attempts.push(options.input);
      assert.equal(options.timeout, attempts.length === 1 ? 30000 : 60000);
      assert.ok(attempts.length <= 3, 'Unexpected extra retry');
      if (failure === 'transient' && attempts.length === 2) return 'f';
      if (waits && attempts.length === 3) return 'f';
      throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
    } });
    const account = helper.createStudentFixture();
    const options = ['redirected', 'ciOffer'].includes(failure) ? { waitForLocks: true } :
      failure === 'bounded' ? { waitForLocks: false } : {};
    const cleanup = () => helper.cleanupStudentFixtures([account], options);
    if (failure === 'transient' || waits) {
      cleanup();
      assert.throws(cleanup, /generated by this test process/);
    } else assert.throws(cleanup, /timed out twice/);
    assert.equal(attempts.length, waits ? 3 : 2);
    assert.ok(attempts[0].includes(account.email));
    assert.equal(new Set(attempts).size, 1);
  }
});

test('fixture setup rejects a replaced database and an already claimed address', () => {
  const probes = ['f|123:456', 'f|123:457', 't|123:456'];
  const stack = fixtureHelper({ psql: () => probes.shift() });
  stack.createStudentFixture();
  assert.throws(() => stack.createStudentFixture(), /database changed/);
  assert.throws(() => stack.createStudentFixture(), /fresh identity/);
});

for (const failure of ['bounded timeout', 'SQL error']) {
  test(failure + ' allows recovery of exactly the failed cleanup on the same local database', () => {
    checkCleanupRecovery(failure);
  });
}

test('cleanup retry uses the selected default port even with a stale database override', () => {
  for (const platform of ['linux', 'win32']) checkCleanupRecovery('SQL error', platform, true);
});

function checkCleanupRecovery(failure, platform = 'linux', stale = false) {
  const file = 'EXPO_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321\nEXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=default';
  const env = { CI: '1', CAMPUSCLUTCH_TEST_DB_PORT: '57642' };
  if (!stale) Object.assign(env, { CAMPUSCLUTCH_TEST_API_PORT: '57641', EXPO_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:57641' });
  const port = stale ? '54322' : '57642';
  let original;
  const stack = fixtureHelper({ file, env, platform, psql(_, args, options) {
    assert.equal(args[args.indexOf('-p') + 1], port);
    if (options.input.startsWith('select exists')) return 'f|123:456';
    original = options.input;
    if (failure === 'SQL error') throw new Error('statement failed');
    throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
  } }).standaloneFixtures();
  const accounts = [stack.createStudentFixture(), stack.createStudentFixture()];
  const unrelated = stack.createStudentFixture();
  let argv, retryEnv;
  assert.throws(() => stack.cleanupStudentFixtures(accounts), error => {
    const command = error.message.split('\n').at(-1);
    const match = platform === 'win32'
      ? /^cmd \/d \/c "set CAMPUSCLUTCH_TEST_DB_PORT=(\d+)&& (node .+)"$/.exec(command)
      : /^CAMPUSCLUTCH_TEST_DB_PORT=(\d+) (node .+)$/.exec(command);
    assert.ok(match, 'the command must set the selected port for this retry');
    retryEnv = { ...env, CAMPUSCLUTCH_TEST_DB_PORT: match[1] };
    argv = match[2].split(' ');
    assert.deepEqual(argv.slice(0, 3), ['node', 'scripts/local-student-fixtures.cjs', '--retry-cleanup']);
    return failure === 'SQL error' ? error.cause.message === 'statement failed' : /timed out twice/.test(error.message);
  });
  for (const account of accounts) {
    assert.ok(original.includes(account.email));
    assert.ok(!argv.join(' ').includes(account.email) && !argv.join(' ').includes(account.password));
  }
  assert.ok(!original.includes(unrelated.email));
  assert.match(original, /pg_control_system\(\).*is distinct from '123:456'/);
  assert.ok(original.indexOf('pg_control_system()') < original.indexOf('delete from'));
  assert.throws(() => fixtureHelper({ argv, env: stale ? env : {} }), /original disposable database port/);
  const receipt = argv.at(-1);
  const missingAccount = receipt.replace(/-[a-f0-9]{32}/, '');
  const typo = receipt.replace(/-([a-f0-9])(?=[a-f0-9]{31})/, (_, digit) => digit === '0' ? '-1' : '-0');
  for (const bad of [missingAccount, typo, unrelated.email, '57642-' + unrelated.email, '57642-', '57642-' + 'a'.repeat(31)]) {
    assert.throws(() => fixtureHelper({ env, argv: [...argv.slice(0, 3), bad] }), /cleanup receipt/);
  }
  let resumed = 0;
  fixtureHelper({ argv, env: retryEnv, psql(_, args, options) {
    assert.equal(args[args.indexOf('-p') + 1], port);
    assert.equal(options.input, original);
    resumed++;
    return 'f';
  } });
  assert.equal(resumed, 1);
}

test('web routes refuse framing and keep callback URLs out of referrers', () => {
  const { expo } = JSON.parse(fs.readFileSync('app.json', 'utf8'));
  const router = expo.plugins.find(entry => Array.isArray(entry) && entry[0] === 'expo-router');
  const headers = router?.[1]?.headers;
  assert.equal(headers?.['X-Frame-Options'], 'DENY');
  assert.equal(headers['Referrer-Policy'], 'no-referrer');
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.match(headers['Content-Security-Policy'], /(?:^|;)\s*frame-ancestors 'none'\s*(?:;|$)/);
});

test('both public landing exports use Production for the counter, student links and course search', t => {
  const path = require('node:path');
  const { createHash } = require('node:crypto');
  const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'clu-landing-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  for (const entry of ['scripts/release/play-config.cjs', 'scripts/release/landing.cjs', 'web/landing', 'src/assets/images/tab-raccoons']) {
    fs.cpSync(entry, path.join(temp, entry), { recursive: true });
  }
  const endpoint = 'https://ncinkovzwdwkxphkohzl.supabase.co/rest/v1/rpc/ios_launch_count';
  for (const pages of [true, false]) {
    const args = pages ? ['--github-pages'] : [];
    execFileSync(process.execPath, ['scripts/release/landing.cjs', ...args], { cwd: temp });
    const output = path.join(temp, '.expo', pages ? 'clu-pages' : 'clu-landing');
    const read = file => fs.readFileSync(path.join(output, file), 'utf8');
    const html = read(pages ? 'index.html' : 'server/index.html');
    const js = read(pages ? 'landing.js' : 'client/landing.js');
    assert.equal(html.match(/connect-src ([^;"]+)/)?.[1], endpoint);
    const app = 'https://app.joinclu.app';
    assert.equal(html.match(/form-action ([^;"]+)/)?.[1], app);
    assert.doesNotMatch(html, /clu--|\{\{appOrigin\}\}/);
    for (const route of ['/sign-up', '/sign-in', '/courses', '/requests']) {
      assert.ok(html.includes(`href="${app}${route}"`), route);
    }
    assert.ok(html.includes(`action="${app}/courses/reviews" method="get"`));
    for (const { code } of require('../web/landing/courses.json')) {
      const slug = code.toLowerCase().replace(' ', '-');
      const guide = read(pages ? `sfu-course-reviews/${slug}/index.html` : `server/sfu-course-reviews/${slug}.html`);
      assert.ok(guide.includes(`href="${app}/courses/review-directory"`));
      assert.ok(guide.includes(`href="${app}/courses/reviews?${new URLSearchParams({ code })}"`));
      assert.doesNotMatch(guide, /clu--/);
    }
    assert.ok(js.includes(`const endpoint = '${endpoint}'`));
    // Pin the public joinclu.app key alongside its project. Rotate them together.
    const key = js.match(/sb_publishable_[\w-]+/)?.[0];
    assert.ok(key);
    assert.equal(createHash('sha256').update(key).digest('hex'),
      '115748823832954e48a0977ab39c14defbdcdb5da4cb6bca79dd062185b7b282');
    assert.match(js, /credentials: 'omit'/);
    assert.match(js, /redirect: 'error'/);
    assert.match(js, /referrerPolicy: 'no-referrer'/);
    assert.ok(html.includes('Google Play release pending'));
    assert.ok(!html.includes('play.google.com/store/apps/details'));
    execFileSync(process.execPath, ['scripts/release/landing.cjs', ...args, '--play-store'], { cwd: temp });
    const released = read(pages ? 'index.html' : 'server/index.html');
    assert.ok(released.includes('href="https://play.google.com/store/apps/details?id=com.marchosias405.clu"'));
    if (!pages) {
      const { headers } = JSON.parse(read('server/_expo/routes.json'));
      assert.ok(headers['Content-Security-Policy'].includes("frame-ancestors 'none'"));
      assert.equal(headers['Content-Security-Policy'].match(/form-action ([^;]+)/)?.[1], app);
    }
  }
});

test('CI fixes action revisions and does not retain checkout credentials', () => {
  const workflow = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
  const steps = workflow.split(/^\s*- name:/m);
  const checkout = steps.filter(step => /uses:\s*actions\/checkout@/.test(step));
  assert.ok(checkout.length > 0);
  for (const step of checkout) assert.match(step, /^\s*persist-credentials:\s*false\s*$/m);
  for (const [, action] of workflow.matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)) {
    if (!action.startsWith('./')) assert.match(action, /@[a-f0-9]{40}$/);
  }
});

function exampleJwt(role) {
  return ['header', Buffer.from(JSON.stringify({ role })).toString('base64url'), 'fixture'].join('.');
}
const preview = {
  EXPO_PUBLIC_APP_ENV: 'preview',
  EXPO_PUBLIC_SUPABASE_URL: 'https://example.supabase.co/',
  EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
};

test('Expo accepts publishable and legacy anon keys and rejects private settings before bundling', () => {
  checkPublicConfig(preview);
  checkPublicConfig({ ...preview, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: exampleJwt('anon') });
  for (const value of ['sb_secret_fixture', 'unrecognized-fixture', exampleJwt('service_role')]) {
    assert.throws(() => checkPublicConfig({ ...preview, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: value }),
      error => !error.message.includes(value) && error.message.includes('publishable'));
  }
  assert.throws(() => checkPublicConfig({ ...preview, EXPO_PUBLIC_SIGNING_PASSWORD: 'fixture' }));
});

test('release builds require an HTTPS origin; local development can use the emulator bridge', () => {
  const config = { ...preview, EXPO_PUBLIC_APP_ENV: 'development', EXPO_PUBLIC_SUPABASE_URL: 'http://10.0.2.2:54321' };
  checkPublicConfig(config);
  assert.throws(() => checkPublicConfig({ ...config, EAS_BUILD_PROFILE: 'preview' }));
  for (const origin of ['http://localhost.example.org', 'http://10.example.org', 'https://name:pw@example.org', 'https://example.org/?key=fixture']) {
    assert.throws(() => checkPublicConfig({ ...config, EXPO_PUBLIC_SUPABASE_URL: origin }));
  }
});

test('Firebase uses a guarded Production export while the Preview pilot keeps its server routes', () => {
  function web(env) {
    const program = "const config = require('./app.config.js')({ config: require('./app.json').expo });" +
      "process.stdout.write(JSON.stringify(config.web || {}));";
    return JSON.parse(execFileSync(process.execPath, ['-e', program], {
      env: { SystemRoot: process.env.SystemRoot || '', ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    }));
  }
  const production = {
    CLU_WEB_PRODUCTION: '1', EXPO_PUBLIC_APP_ENV: 'production',
    EXPO_PUBLIC_SUPABASE_URL: 'https://ncinkovzwdwkxphkohzl.supabase.co',
    EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
  };
  assert.equal(web(production).output, 'single');
  assert.equal(web({ ...preview, CLU_WEB_PILOT: '1' }).output, 'server');
  for (const conflict of [
    { CLU_WEB_PILOT: '1' }, { EXPO_PUBLIC_APP_ENV: 'preview' },
    { EXPO_PUBLIC_SUPABASE_URL: preview.EXPO_PUBLIC_SUPABASE_URL },
    { EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '' },
  ]) assert.throws(() => web({ ...production, ...conflict }), /requires Clu Production/);
  const { hosting } = require('../web/production/firebase.json');
  assert.equal(hosting.site, 'clu-production-518910');
  assert.equal(hosting.public, 'public');
  assert.deepEqual(hosting.rewrites, [{ source: '**', destination: '/index.html' }]);
  assert.ok(hosting.ignore.includes('**/*.map'));
  const headers = Object.fromEntries(hosting.headers.find(item => item.source === '**').headers
    .map(({ key, value }) => [key, value]));
  const router = require('../app.json').expo.plugins.find(item => item[0] === 'expo-router');
  for (const [name, value] of Object.entries(router[1].headers)) assert.equal(headers[name], value, name);
  assert.equal(headers['Cache-Control'], 'no-store');
  assert.equal(headers['Strict-Transport-Security'], 'max-age=31536000');
});

test('Firebase exports keep icon fonts and navigation images outside ignored dependency folders', () => {
  const path = require('node:path');
  const plugin = require.resolve('./release/web-asset-path.cjs');
  const assetPath = require(plugin);
  for (const prefix of ['/assets', '/assets?export_path=/assets']) {
    for (const source of ['@expo/vector-icons/Fonts/Ionicons.ttf', '@react-navigation/elements/back-icon.png']) {
      const asset = { httpServerLocation: prefix + '/node_modules/' + path.posix.dirname(source), name: path.posix.basename(source) };
      const mapped = assetPath(asset);
      assert.equal(mapped.httpServerLocation + '/' + mapped.name, prefix + '/vendor/' + source);
    }
    const own = { httpServerLocation: prefix + '/src/assets/images' };
    assert.deepEqual(assetPath(own), own);
  }
  const { hosting } = require('../web/production/firebase.json');
  assert.ok(hosting.ignore.includes('**/node_modules/**'));
  function plugins(productionWeb) {
    const program = "const config = require('./metro.config.js');" +
      "process.stdout.write(JSON.stringify(config.transformer.assetPlugins ?? []));";
    return JSON.parse(execFileSync(process.execPath, ['-e', program], {
      env: { ...process.env, CLU_WEB_PRODUCTION: productionWeb, EXPO_NO_DOTENV: '1' },
      windowsHide: true, encoding: 'utf8',
    }));
  }
  assert.ok(plugins('1').includes(plugin));
  assert.ok(!plugins('0').includes(plugin));
});

test('only Production uses the Play package and its matching Firebase client and server', t => {
  const path = require('node:path');
  const folder = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'clu-play-'));
  const file = path.join(folder, 'google-services.json');
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const previewId = require('../app.json').expo.android.package;
  const productionId = 'com.marchosias405.clu';
  assert.notEqual(previewId, productionId);
  function firebase(id) {
    fs.writeFileSync(file, JSON.stringify({ client: [{ client_info: { android_client_info: { package_name: id } } }] }));
  }
  function resolve(env) {
    const program = "const config = require('./app.config.js')({ config: require('./app.json').expo });" +
      "process.stdout.write(JSON.stringify(config.android));";
    return JSON.parse(execFileSync(process.execPath, ['-e', program], {
      env: { SystemRoot: process.env.SystemRoot || '', ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    }));
  }
  const build = {
    ...require('../eas.json').build.production.env,
    EAS_BUILD: 'true', EAS_BUILD_PLATFORM: 'android', EAS_BUILD_PROFILE: 'production',
    EXPO_PUBLIC_SUPABASE_URL: 'https://ncinkovzwdwkxphkohzl.supabase.co',
    EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture', GOOGLE_SERVICES_JSON: file,
  };
  firebase(previewId);
  assert.equal(resolve({ ...preview, EAS_BUILD_PLATFORM: 'android', EAS_BUILD_PROFILE: 'preview',
    GOOGLE_SERVICES_JSON: file }).package, previewId);
  const local = resolve({ EXPO_PUBLIC_APP_ENV: 'production' });
  assert.equal(local.package, productionId);
  assert.equal(local.googleServicesFile, undefined);
  const offline = resolve({ ...build, EAS_BUILD: '', GOOGLE_SERVICES_JSON: '',
    EXPO_PUBLIC_SUPABASE_URL: 'https://clu-android.invalid' });
  assert.equal(offline.package, productionId);
  assert.equal(offline.googleServicesFile, undefined);
  assert.throws(() => resolve(build), /Firebase Android client configuration/);
  firebase(productionId);
  const android = resolve(build);
  assert.equal(android.package, productionId);
  assert.ok(android.blockedPermissions.includes('android.permission.SYSTEM_ALERT_WINDOW'));
  assert.ok(android.blockedPermissions.includes('android.permission.READ_MEDIA_IMAGES'));
  assert.ok(!resolve(preview).blockedPermissions.includes('android.permission.SYSTEM_ALERT_WINDOW'));
  assert.equal(resolve(build).googleServicesFile, file);
  assert.throws(() => resolve({ ...build, EAS_BUILD_PROFILE: 'preview' }), /cannot be mixed/);
  assert.throws(() => resolve({ ...build, EXPO_PUBLIC_APP_ENV: 'preview' }), /cannot be mixed/);
  assert.throws(() => resolve({ ...build, EXPO_PUBLIC_SUPABASE_URL: preview.EXPO_PUBLIC_SUPABASE_URL }), /Clu Production/);
  assert.throws(() => resolve({ ...build, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '' }), /Clu Production/);
  assert.throws(() => resolve({ ...build, GOOGLE_SERVICES_JSON: file + '.missing' }), /Production Firebase/);
});

test('Firebase configuration must identify the Android app rather than a service account', t => {
  const os = require('node:os');
  const path = require('node:path');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'campusclutch-client-'));
  const file = path.join(folder, 'google-services.json');
  t.after(() => { fs.unlinkSync(file); fs.rmdirSync(folder); });
  const packageName = 'com.example.test';
  const client = [{ client_info: { android_client_info: { package_name: packageName } } }];
  fs.writeFileSync(file, JSON.stringify({ client }));
  checkGoogleServicesFile(file, packageName);
  assert.throws(() => checkGoogleServicesFile(file, 'com.example.other'));
  fs.writeFileSync(file, JSON.stringify({ client, type: 'service_account', private_key: 'fixture' }));
  assert.throws(() => checkGoogleServicesFile(file, packageName), /Android client/);
});

test('Git excludes local credentials and packaged apps, including nested copies', () => {
  const paths = ['.env', '.env.production', 'supabase/functions/.env.local', 'secrets/preview.env',
    'Clu-Preview.apk', 'release/app.aab', 'build/android.apks', 'test.ipa',
    'services/google-services.json', 'ios-config/GoogleService-Info.plist', 'client_secret_123.json',
    'downloads/clu-production-123456-a1b2c3d4e5f6.json',
    'credentials.json', 'app.keystore', 'keys/sfu.jks', 'service-account.json', 'firebase/campus-firebase-adminsdk-test.json'];
  for (const file of paths) execFileSync('git', ['check-ignore', '--no-index', '-q', '--', file]);
  const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0');
  // Check the index too, since files can be force-added despite .gitignore.
  const privateName = /(?:^|\/)(?:\.env(?:\..*)?|.*\.env|credentials\.json|clu-production-[^/]+-[a-f0-9]{12}\.json|google-services\.json|GoogleService-Info\.plist|client_secret.*\.json|.*(?:firebase-adminsdk|service[-_]account).*\.json|.*\.(?:jks|keystore|p8|p12|pfx|key|pem|apk|aab|apks|ipa))$/i;
  for (const file of paths) assert.match(file, privateName);
  assert.deepEqual(tracked.filter(file => privateName.test(file) && !/(^|\/)\.env\.example$/.test(file)), []);
});

test('tracked text files contain no server keys or exported private-key material', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0');
  const findings = [];
  for (const file of tracked) {
    if (!/\.(?:json|[cm]?[jt]sx?|sql|toml|ya?ml|md|ps1|py|sh|example|html?|css|svg)$/i.test(file) || !fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (/\bsb_secret_[A-Za-z0-9_-]{25,}/.test(text) ||
        /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\s\\nr]*[A-Za-z0-9+/=]{32,}/.test(text)) {
      findings.push(file);
      continue;
    }
    for (const match of text.matchAll(/\beyJ[\w-]+\.([\w-]+)\.[\w-]{16,}/g)) {
      try {
        if (JSON.parse(Buffer.from(match[1], 'base64url')).role === 'service_role') {
          findings.push(file);
          break;
        }
      } catch { /* Ordinary text is not a JWT. */ }
    }
  }
  assert.deepEqual(findings, [], 'Restricted credential found in: ' + findings.join(', '));
});


test('profile photos use the system picker without a broad storage grant', () => {
  const { expo } = JSON.parse(fs.readFileSync('app.json', 'utf8'));
  assert.equal(expo.android.allowBackup, false);
  const denied = new Set(expo.android.blockedPermissions);
  for (const permission of ['READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO']) {
    assert.ok(denied.has('android.permission.' + permission), permission);
  }
  const [, picker] = expo.plugins.find(plugin => plugin[0] === 'expo-image-picker');
  assert.equal(picker.cameraPermission, false);
  assert.equal(picker.microphonePermission, false);
  for (const name of ['settings', 'onboarding']) {
    const screen = fs.readFileSync('src/app/profile/' + name + '.tsx', 'utf8');
    assert.doesNotMatch(screen, /requestMediaLibraryPermissionsAsync|launchCameraAsync/);
    assert.match(screen, /launchImageLibraryAsync\(\{\s*mediaTypes: \["images"\]/);
    assert.match(screen, /if \(result\.canceled\)/);
  }
});

test('app web responses opt out of unused sensitive browser features', () => {
  const { expo } = JSON.parse(fs.readFileSync('app.json', 'utf8'));
  const [, router] = expo.plugins.find(plugin => plugin[0] === 'expo-router');
  const policies = router.headers['Permissions-Policy'].split(/,\s*/);
  for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'usb']) {
    assert.ok(policies.includes(feature + '=()'), feature);
  }
});
