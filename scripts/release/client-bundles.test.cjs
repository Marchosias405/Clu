/* global __dirname */
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { isLocalHost } = require('../public-client-config.cjs');
const { assertPilotPermissions } = require('./preview.cjs');
const { checkTeamClient } = require('./request-team-client.cjs');

const root = path.resolve(__dirname, '../..');
const serverNames = ['OPENAI_API_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_DB_PASSWORD',
  'SUPABASE_ACCESS_TOKEN', 'RESEND_API_KEY'];

// A fresh key also checks that Metro didn't reuse a different release's bundle.
// Never pass the caller's cloud credentials, signing settings or dotenv files.
function fixture(platform, scratch) {
  const env = {
    HOME: scratch, USERPROFILE: scratch, TMPDIR: scratch, TMP: scratch, TEMP: scratch,
    CI: '1', NODE_ENV: 'production', EXPO_OFFLINE: '1', EXPO_NO_TELEMETRY: '1', EXPO_NO_DOTENV: '1',
    EXPO_PUBLIC_APP_ENV: platform === 'android' ? 'production' : 'preview',
    EXPO_PUBLIC_SUPABASE_URL: 'https://clu-' + platform + '.invalid',
    EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture_' + randomUUID(),
  };
  for (const name of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  for (const name of serverNames) env[name] = 'fixture_' + randomUUID();
  if (platform === 'web') env.CLU_WEB_PILOT = '1';
  else Object.assign(env, { EAS_BUILD_PROFILE: 'production', EAS_BUILD_PLATFORM: 'android' });
  return env;
}

function checkOrigins(text, env, allowedLocalUrls) {
  // Keep userinfo and bracketed IPv6 intact so URL.parse sees the actual host.
  const urls = /https?:\/\/(?:[^\s/?#"'<>`\\]*@)?(?:\[[\da-f:.]+\]|[\w.-]+)(?::\d+)?(?:\/[\w./-]*)?/gi;
  for (const [literal] of text.matchAll(urls)) {
    const url = URL.parse(literal);
    if (!url) continue;
    if (isLocalHost(url.hostname)) {
      assert.ok(allowedLocalUrls.delete(literal), 'Unexpected local origin in test export');
    } else if (/^clu-(android|web)\.invalid$/.test(url.hostname)) {
      assert.ok(url.origin === env.EXPO_PUBLIC_SUPABASE_URL, 'Unexpected platform origin in test export');
    }
  }
}

function checkFiles(folder, env) {
  // One literal per export for Supabase Auth, local password recovery and Android's Metro fallback.
  const allowedLocalUrls = new Set(['http://localhost:9999', 'http://127.0.0.1:54731/reset-password.html']);
  if (env.EAS_BUILD_PLATFORM === 'android') allowedLocalUrls.add('http://localhost:8081/');
  const files = fs.readdirSync(folder, { recursive: true, withFileTypes: true });
  for (const file of files) {
    assert.ok(!file.isSymbolicLink(), 'Unexpected link in client export');
    if (!file.isFile()) continue;
    assert.ok(!/\.map$/i.test(file.name), 'Client export contains a source map');
    const bytes = fs.readFileSync(path.join(file.parentPath, file.name));
    if (/\.(?:[cm]?js|css|html|json)$/i.test(file.name)) {
      const text = bytes.toString('utf8');
      // Both line and block directives can carry a map without a separate file.
      const inlineMap = /\/[/*]\s*[#@]\s*sourceMappingURL\s*=\s*data:/i;
      assert.ok(!inlineMap.test(text), 'Client export contains an inline source map');
      assert.ok(!/https:\/\/[a-z0-9]{20}\.supabase\.co\b/i.test(text), 'Unexpected live Supabase origin in test export');
      checkOrigins(text, env, allowedLocalUrls);
      for (const [key] of text.matchAll(/sb_publishable_[A-Za-z0-9_-]+/g)) {
        assert.ok(key === env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY, 'Unexpected extra publishable key');
      }
    }
    for (const name of serverNames) {
      assert.ok(!bytes.includes(env[name]), 'Client export contains the test value of ' + name);
    }
  }
}

function checkEntry(source, env) {
  for (const name of ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY']) {
    assert.ok(source.includes(JSON.stringify(env[name])), 'Wrong or missing client setting ' + name);
  }
}

function checkRoutes(manifest) {
  const headers = manifest.headers;
  const policy = headers?.['Content-Security-Policy']?.split(';').map(s => s.trim()) ?? [];
  for (const rule of ["frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'"]) {
    const name = rule.split(' ')[0];
    assert.deepEqual(policy.filter(s => s.split(/\s/)[0].toLowerCase() === name), [rule]);
  }
  assert.equal(headers['X-Frame-Options'], 'DENY');
  assert.equal(headers['Referrer-Policy'], 'no-referrer');
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assertPilotPermissions(headers['Permissions-Policy'], 'local web export');
  for (const page of ['/sign-in', '/sign-up', '/forgot-password', '/auth/callback', '/auth/social-callback',
    '/auth/reset-password', '/messages/[id]', '/requests/[id]']) {
    // Expo preserves the optional (auth) group in page names. Verify the public path too.
    const route = manifest.htmlRoutes.find(item => item.page.replace(/^\/\(auth\)\//, '/') === page);
    assert.ok(route?.namedRegex && new RegExp(route.namedRegex).test(page.replace('[id]', 'example')),
      'Missing web route ' + page);
  }
}

function workspace(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'clu-bundle-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

test('reject leaks outside the entry file without printing the private value', t => {
  const folder = workspace(t);
  const env = fixture('web', folder);
  const chunk = path.join(folder, 'assets', 'lazy.js');
  fs.mkdirSync(path.dirname(chunk));
  for (const name of serverNames) {
    fs.writeFileSync(chunk, env[name]);
    assert.throws(() => checkFiles(folder, env), error =>
      error.message.includes(name) && !error.message.includes(env[name]));
  }
  fs.writeFileSync(chunk, 'https://abcdefghijklmnopqrst.supabase.co');
  assert.throws(() => checkFiles(folder, env), /live Supabase/);
  for (const extra of ['sb_publishable_stale_test_key', 'sb_publishable_short1', 'sb_publishable_x']) {
    fs.writeFileSync(chunk, JSON.stringify([env.EXPO_PUBLIC_SUPABASE_URL, env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY, extra]));
    assert.throws(() => checkFiles(folder, env), /extra publishable key/);
  }
  fs.renameSync(chunk, chunk + '.map');
  assert.throws(() => checkFiles(folder, env), /source map/);
});

test('reject inline source maps in scripts and styles without logging their contents', t => {
  const folder = workspace(t);
  const env = fixture('web', folder);
  const map = 'data:application/json;base64,eyJ2ZXJzaW9uIjozfQ==';
  for (const [file, source] of [
    ['lazy.js', 'run();\n//# sourceMappingURL=' + map],
    ['entry.mjs', 'run();//@ sourceMappingURL = ' + map],
    ['theme.css', '/*# sourceMappingURL=' + map + ' */'],
  ]) {
    const asset = path.join(folder, file);
    fs.writeFileSync(asset, source);
    assert.throws(() => checkFiles(folder, env), error =>
      error.message.includes('inline source map') && !error.message.includes(map));
    fs.writeFileSync(asset, '/* unrelated data URI ' + map + ' */');
    checkFiles(folder, env);
  }
});

test('reject extra settings even when the entry contains the correct URL and key', t => {
  const folder = workspace(t);
  for (const platform of ['android', 'web']) {
    const env = fixture(platform, folder);
    const other = fixture(platform === 'android' ? 'web' : 'android', folder);
    const writeEntry = extra => {
      const source = JSON.stringify([env.EXPO_PUBLIC_SUPABASE_URL, env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY, extra]);
      checkEntry(source, env);
      fs.writeFileSync(path.join(folder, 'entry.js'), source);
    };
    const defaults = ['https://localhost.example.org', 'https://[2001:db8::1]', 'http://localhost:9999',
      'http://127.0.0.1:54731/reset-password.html'];
    const metro = 'http://localhost:8081/';
    if (platform === 'android') defaults.push(metro);
    writeEntry(defaults);
    checkFiles(folder, env);
    writeEntry([...defaults, metro]);
    assert.throws(() => checkFiles(folder, env), /Unexpected local origin/);
    for (const stale of ['http://127.0.0.1:54421', 'http://localhost:54321', 'http://[::1]:54321',
      'http://[0:0:0:0:0:0:0:1]:54321', 'http://[::01]:54321',
      'http://x:y@127.0.0.1:54421', 'http://user@localhost:9999', 'http://user:p%40ss@[::1]:54321',
      'http://10.0.2.2:54321', 'http://192.168.0.3:57641', 'http://172.16.0.1:54321',
      'http://127.0.0.1:54731', other.EXPO_PUBLIC_SUPABASE_URL]) {
      writeEntry(stale);
      assert.throws(() => checkFiles(folder, env), /Unexpected .*origin/);
    }
  }
});

test('reject mixed environments and cached keys', () => {
  const env = fixture('android', 'unused');
  const entry = JSON.stringify([env.EXPO_PUBLIC_SUPABASE_URL, env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY]);
  checkEntry(entry, env);
  assert.throws(() => checkEntry(entry, fixture('web', 'unused')), /SUPABASE_URL/);
  assert.throws(() => checkEntry(entry, fixture('android', 'unused')), /PUBLISHABLE_KEY/);
});

for (const platform of ['android', 'web']) {
  test(platform + ' export isolates settings and retains request team support', t => {
    assert.ok(!fs.existsSync(path.join(root, 'google-services.json')),
      'Use a clean checkout without a local Firebase configuration');
    const scratch = workspace(t);
    const env = fixture(platform, scratch);
    const output = path.join(scratch, 'output');
    const args = [require.resolve('expo/bin/cli'), 'export', '--platform', platform,
      '--output-dir', output, '--max-workers', '2'];
    // Inspect JavaScript before Hermes compilation. This does not require an Android SDK or signing key.
    if (platform === 'android') args.push('--no-bytecode');
    execFileSync(process.execPath, args, { cwd: root, env, stdio: 'inherit', timeout: 240000, windowsHide: true });

    const readJson = file => JSON.parse(fs.readFileSync(path.join(output, file), 'utf8'));
    const client = platform === 'web' ? path.join(output, 'client') : output;
    checkFiles(output, env);
    let entry;
    if (platform === 'web') {
      checkRoutes(readJson('server/_expo/routes.json'));
      const folder = path.join(client, '_expo/static/js/web');
      const entries = fs.readdirSync(folder).filter(name => /^entry-.*\.js$/.test(name));
      assert.equal(entries.length, 1, 'Expected one web entry');
      entry = path.join(folder, entries[0]);
    } else {
      const bundle = readJson('metadata.json').fileMetadata.android.bundle;
      assert.match(bundle, /^_expo\/static\/js\/android\/[\w.-]+\.js$/);
      entry = path.join(client, bundle);
    }
    const source = fs.readFileSync(entry, 'utf8');
    checkEntry(source, env);
    checkTeamClient({ [path.basename(entry)]: source });
  });
}
