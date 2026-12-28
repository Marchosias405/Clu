/* global __dirname */
// Disposable identities for tests against the project's local Supabase stack.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');

const defaultUrl = 'http://127.0.0.1:54321';
const defaultDatabasePort = '54322';
// Alternate ports support an isolated local stack when Windows reserves the
// usual range. The host and protocol remain fixed: never permit a hosted target.
const apiOverride = process.env.CAMPUSCLUTCH_TEST_API_PORT;
const dbOverride = process.env.CAMPUSCLUTCH_TEST_DB_PORT;
function testPort(value) {
  assert.match(value, /^\d{4,5}$/, 'Use a numeric local test port');
  const port = Number(value);
  assert.ok(port >= 1024 && port <= 65535, 'Use an unprivileged local test port');
  return String(port);
}
// Read the settings once, but only validate ports used by this test.
const localUrl = () => 'http://127.0.0.1:' + testPort(apiOverride || '54321');
const databasePort = () => testPort(dbOverride || defaultDatabasePort);

function projectSettings() {
  const filename = path.resolve(__dirname, '..', '.env.local');
  return fs.existsSync(filename) ? parseEnv(fs.readFileSync(filename, 'utf8')) : {};
}

// A mocked browser request only needs its exact loopback interception target.
function localApiUrl(file = projectSettings()) {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? file.EXPO_PUBLIC_SUPABASE_URL;
  assert.equal(url, localUrl(), 'Use the local Supabase API for the student journey');
  return url;
}

function localClientConfig(file = projectSettings()) {
  const port = databasePort();
  if (localUrl() !== defaultUrl || port !== defaultDatabasePort) {
    assert.ok(apiOverride && dbOverride,
      'Set both local test ports when selecting a custom Supabase stack');
  }
  const url = localApiUrl(file);
  assert.notEqual(new URL(url).port, port, 'Use separate API and database ports');
  // Local CLI stacks can change ports without changing public keys. Merge by
  // name (including empty overrides), but never import keys from a hosted file.
  const local = !file.EXPO_PUBLIC_SUPABASE_URL || /^http:\/\/127\.0\.0\.1:\d{4,5}$/.test(file.EXPO_PUBLIC_SUPABASE_URL);
  const keys = local ? file : {};
  const key = (process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? keys.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY)
    || (process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? keys.EXPO_PUBLIC_SUPABASE_ANON_KEY);
  assert.ok(key, 'Set the local public Supabase key');
  return { url, key };
}

// The standalone scripts historically used the complete project pair. Never
// combine its default API with one inherited port from a different stack.
function standaloneFixtures() {
  const file = projectSettings();
  const key = file.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY || file.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  const bothPorts = apiOverride && dbOverride;
  if (key && file.EXPO_PUBLIC_SUPABASE_URL === defaultUrl && !bothPorts) {
    return { url: defaultUrl, key, ...fixtureDatabase(defaultDatabasePort) };
  }
  const url = localUrl();
  const port = databasePort();
  if (key && bothPorts && file.EXPO_PUBLIC_SUPABASE_URL === url) {
    assert.notEqual(new URL(url).port, port, 'Use separate API and database ports');
    return { url, key, ...fixtureDatabase(port) };
  }
  // The standalone suites use a complete matching pair or the shell config.
  const settings = file.EXPO_PUBLIC_SUPABASE_URL && file.EXPO_PUBLIC_SUPABASE_URL !== url ? {} : file;
  return { ...localClientConfig(settings), ...fixtureDatabase(port) };
}

function fixtureScope(port) {
  return { port, issued: new Map(), sql: sql.bind(null, port) };
}

function fixtureDatabase(port) {
  const scope = fixtureScope(port);
  return {
    localSql: scope.sql,
    createStudentFixture: createStudentFixture.bind(null, scope),
    countStudentFixtureReports: countStudentFixtureReports.bind(null, scope),
    cleanupStudentFixtures: cleanupStudentFixtures.bind(null, scope),
  };
}

function sql(port = databasePort(), statement, timeout = 30000) {
  return execFileSync('psql', ['-X', '-qAt', '-w', '-h', '127.0.0.1', '-p', port,
    '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
    input: statement, encoding: 'utf8', timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
    env: { ...process.env, PGHOSTADDR: '127.0.0.1', PGPASSWORD: 'postgres', PGCONNECT_TIMEOUT: '5' },
  }).trim();
}

// A cleanup receipt can reproduce just these random addresses, never a caller's
// choice of email. The password is independent and is not part of the receipt.
function fixtureEmail(port, seed) {
  const id = createHash('sha256').update('clu-fixture:' + port + ':' + seed).digest('hex').slice(0, 36);
  return 'journey-' + id + '@sfu.ca';
}

function createStudentFixture({ issued, sql, port = databasePort() }) {
  const seed = randomBytes(16).toString('hex');
  const email = fixtureEmail(port, seed);
  assert.equal(sql(`select exists (select from auth.users where email = '${email}')
    or exists (select from points_private.starter_grant_claims
               where email_fingerprint = points_private.email_fingerprint('${email}'));`), 'f');
  issued.set(email, seed);
  return { email, password: randomBytes(24).toString('hex') };
}

function countStudentFixtureReports({ issued, sql }, { email }, targetType) {
  assert.ok(issued.has(email), 'Inspect only identities generated by this test process');
  assert.match(email, /^journey-[0-9a-f-]{36}@sfu\.ca$/);
  assert.ok(['student', 'request', 'message', 'course_review'].includes(targetType));
  return Number(sql(`select count(*) from safety_private.reports r
    join auth.users u on u.id = r.reporter_id
    where u.email = '${email}' and r.target_type = '${targetType}';`));
}

function cleanupStudentFixtures({ issued, sql, port = databasePort() }, fixtures, { waitForLocks = process.stdin?.isTTY && process.stderr?.isTTY } = {}) {
  if (fixtures.length === 0) return;
  const emails = fixtures.map(({ email }) => {
    assert.ok(issued.has(email), 'Cleanup only accepts identities generated by this test process');
    assert.match(email, /^journey-[0-9a-f-]{36}@sfu\.ca$/);
    return "'" + email + "'";
  }).join(',');
  const receipts = `select points_private.email_fingerprint(email)
    from unnest(array[${emails}]::text[]) addresses(email)`;
  const cleanup = `begin;
    create temporary table fixture_users on commit drop as
      select id from auth.users where email in (${emails});
    create temporary table fixture_chats on commit drop as
      select id from public.conversations where created_by in (select id from fixture_users);
    do $cleanup$ begin
      if to_regclass('safety_private.reports') is not null then
        delete from safety_private.reports
        where reporter_id in (select id from fixture_users)
           or reported_profile_id in (select id from fixture_users)
           or request_id in (select id from public.requests where owner_id in (select id from fixture_users));
      end if;
    end $cleanup$;
    delete from public.notifications where recipient_id in (select id from fixture_users);
    delete from public.request_conversations where conversation_id in (select id from fixture_chats);
    delete from public.messages where conversation_id in (select id from fixture_chats);
    delete from public.group_membership_periods where conversation_id in (select id from fixture_chats);
    delete from public.conversation_members where conversation_id in (select id from fixture_chats);
    delete from public.direct_conversation_pairs where conversation_id in (select id from fixture_chats);
    delete from public.conversations where id in (select id from fixture_chats);
    delete from public.requests where owner_id in (select id from fixture_users);
    delete from auth.users where id in (select id from fixture_users);
    delete from realtime.messages where topic in (
      select 'messages:' || id from fixture_users union all select 'notifications:' || id from fixture_users);
    do $cleanup$ begin
      if to_regclass('points_private.returning_balances') is not null then
        delete from points_private.returning_balances where email_fingerprint in (${receipts});
      end if;
    end $cleanup$;
    delete from points_private.starter_grant_claims where email_fingerprint in (${receipts});
    select exists (select from auth.users where email in (${emails}))
        or exists (select from public.profiles where id in (select id from fixture_users))
        or exists (select from public.conversations where id in (select id from fixture_chats))
        or exists (select from points_private.starter_grant_claims where email_fingerprint in (${receipts}));
    commit;`;
  let remaining;
  for (let attempt = 1; ; attempt++) {
    try {
      remaining = sql(cleanup, attempt === 1 ? 30000 : 60000);
      break;
    } catch (error) {
      if (error.code !== 'ETIMEDOUT') throw error;
      // Keep the same scoped identities while a local lock clears. CI always
      // has a finite deadline, even when the caller requests a longer wait.
      if (attempt === 1) continue;
      if (process.env.CI || !waitForLocks) {
        const receipt = [port, ...fixtures.map(({ email }) => issued.get(email))].join('-');
        throw new Error('Cleanup timed out twice. Release the lock and retry on the same disposable stack:\n' +
          'node scripts/local-student-fixtures.cjs --retry-cleanup ' + receipt, { cause: error });
      }
      if (attempt === 2) console.warn('Fixture cleanup is still waiting. Release local locks to finish, or press Ctrl+C and discard this disposable stack.');
    }
  }
  assert.equal(remaining, 'f', 'Disposable identities and their data were removed');
  for (const { email } of fixtures) issued.delete(email);
}

module.exports = { ...fixtureDatabase(), localApiUrl, localClientConfig, standaloneFixtures };

if (require.main === module) {
  const [, , command, receipt, ...extra] = process.argv;
  assert.ok(command === '--retry-cleanup' && !extra.length &&
    /^\d{4,5}(-[a-f0-9]{32}){1,64}$/.test(receipt), 'Expected a local test cleanup receipt');
  const [port, ...seeds] = receipt.split('-');
  assert.equal(port, databasePort(), 'Use the original disposable database port for cleanup');
  const scope = fixtureScope(port);
  for (const seed of seeds) scope.issued.set(fixtureEmail(port, seed), seed);
  cleanupStudentFixtures(scope, Array.from(scope.issued.keys(), email => ({ email })), { waitForLocks: false });
  console.log('Verified local fixture cleanup.');
}
