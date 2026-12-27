const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { project, prepare, badgeFile, noticeFile, endpointFile } = require('./preview.cjs');
const { parsePlan, snapshotPlan, guardMigrations, hasOwnerApproval } = require('./preview-migrations.cjs');

const current = '20261123112233_current.sql';
const earlier = '20261121112233_earlier.sql';
const notice = 'DRY RUN: migrations will *not* be pushed to the database.\nConnecting to remote database...\n';
const done = 'Finished supabase db push.\n';
const empty = 'Remote database is up to date.\n';
const list = (...names) => notice + 'Would push these migrations:\n' + names.map(name => ' • ' + name + '\n').join('');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clu-test-migration-plan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const db = path.join(root, 'supabase');
  fs.mkdirSync(path.join(db, 'migrations'), { recursive: true });
  fs.mkdirSync(path.join(db, '.temp'));
  fs.writeFileSync(path.join(db, '.temp/project-ref'), project);
  fs.writeFileSync(path.join(db, 'config.toml'), '');
  const migration = name => path.join(db, 'migrations', name);
  fs.writeFileSync(migration(current), 'SELECT 1;\n');
  fs.writeFileSync(migration(earlier), 'SELECT 2;\n');
  const calls = [];
  const result = { stdout: done, stderr: list(current) };
  const cli = args => {
    calls.push(args);
    if (args[0] === '--version') return { stdout: '2.109.1\n' };
    if (args.includes('--dry-run')) return result;
    assert.fail('Unexpected mutating CLI call');
  };
  const guard = (mode, approved, run = cli) => guardMigrations(mode, root, digest => digest === approved, run, () => {});
  return { root, db, migration, calls, result, cli, guard };
}

test('an interrupted rollout preserves legacy reads without disclosing badges and supports both notice histories', t => {
  const { root, migration, result, guard, cli } = setup(t);
  const dir = path.join(root, 'prepared');
  prepare(process.cwd(), dir);
  const raw = path.join(process.cwd(), 'supabase/migrations', badgeFile);
  const rollout = [badgeFile, noticeFile, endpointFile];
  for (const file of rollout) fs.copyFileSync(path.join(dir, 'supabase/migrations', file), migration(file));
  const plan = snapshotPlan(project, root, rollout);
  assert.match(fs.readFileSync(raw, 'utf8'), /grant execute on function messaging_private\.request_contact_v2/);
  const bridge = plan.files[0].sql.toString();
  assert.doesNotMatch(bridge, /public\.profiles|\.is_sfu_verified/);
  assert.match(bridge, /'is_sfu_verified', null::boolean/);
  assert.match(bridge, /o\.has_assignment_history, null::boolean/);
  assert.match(bridge, /grant execute on function messaging_private\.request_contact_v2/);
  assert.match(bridge, /public\.get_request_offer_page_v5\(uuid,integer,integer\) to authenticated/);
  // Stopping after the notice commit must still allow a team-capable web
  // client to pass the badge checks. A recorded older install needs the repair.
  const readers = plan.files.slice(1).map(file => {
    const sql = file.sql.toString().replace(/\s+/g, ' ').trim();
    const start = sql.indexOf('create or replace function public.get_request_contact_v3(');
    assert.ok(start > 0 && sql.indexOf('create or replace function public.get_request_offer_page_v6(') > start);
    return sql.slice(start);
  });
  assert.equal(readers[0], readers[1], 'Both installation histories must expose identical readers and grants');
  for (const file of plan.files.slice(1)) {
    const sql = file.sql.toString().replace(/\s+/g, ' ').trim();
    const grant = sql.lastIndexOf('grant execute on function ');
    const revoke = sql.lastIndexOf('revoke all on function ');
    assert.ok(revoke > sql.lastIndexOf('create or replace function ') && grant > revoke);
    assert.match(sql.slice(grant), / to authenticated; notify pgrst, 'reload schema'; commit;$/);
    assert.match(sql.slice(revoke, grant), / from public, anon, authenticated, service_role; $/);
    assert.doesNotMatch(sql.slice(0, grant), /commit;/);
    for (const signature of ['messaging_private.request_contact_v2(uuid,uuid)', 'public.get_request_contact_v2(uuid,uuid)',
      'request_private.offer_page_v5(uuid,integer,integer)', 'public.get_request_offer_page_v5(uuid,integer,integer)',
      'public.get_request_contact_v3(uuid,uuid)', 'public.get_request_offer_page_v6(uuid,integer,integer)']) {
      assert.ok(sql.slice(revoke, grant).includes(signature) && sql.slice(grant).includes(signature), signature);
    }
  }
  for (const names of [[badgeFile], [noticeFile, badgeFile], [badgeFile, noticeFile], [endpointFile, noticeFile]]) {
    result.stderr = list(...names);
    assert.throws(() => guard('apply', plan.digest), /badge readers/);
  }
  result.stderr = list(...rollout);
  let pushed = false;
  guard('apply', plan.digest, args => {
    if (!args.includes('--yes')) return cli(args);
    for (const item of plan.files) {
      assert.deepEqual(fs.readFileSync(path.join(args.at(-1), 'supabase/migrations', item.name)), item.sql);
    }
    pushed = true;
  });
  assert.ok(pushed);
  fs.copyFileSync(raw, migration(badgeFile));
  assert.throws(() => guard('apply', plan.digest), /badge readers/);
  for (const remaining of [[noticeFile, endpointFile], [endpointFile]]) {
    result.stderr = list(...remaining);
    guard('check', snapshotPlan(project, root, remaining).digest);
  }
});

test('a pilot outage allows only approved request repairs, never a mixed or expanded rollout', t => {
  const { root, result, migration, guard, cli } = setup(t);
  const team = '20261227021000_request_teams.sql';
  const repairs = [noticeFile, '20261227064831_legacy_request_compatibility.sql', endpointFile];
  for (const name of [team, ...repairs]) fs.copyFileSync(path.join('supabase/migrations', name), migration(name));
  result.stderr = list(...repairs);
  const { digest } = snapshotPlan(project, root, repairs);
  assert.throws(() => guard('repair-only'), /approve-preview-migration/);
  let pushes = 0;
  guard('repair-only', digest, args => {
    if (!args.includes('--yes')) return cli(args);
    const dir = path.join(args.at(-1), 'supabase/migrations');
    for (const file of repairs) assert.deepEqual(fs.readFileSync(path.join(dir, file)), fs.readFileSync(migration(file)));
    assert.notDeepEqual(fs.readFileSync(path.join(dir, team)), fs.readFileSync(migration(team)));
    pushes++;
  });
  assert.equal(pushes, 1);
  for (const extra of [team, current]) {
    const mixed = [extra, ...repairs];
    result.stderr = list(...mixed);
    assert.throws(() => guard('repair-only', snapshotPlan(project, root, mixed).digest), /Restore the team-capable pilot/);
  }
  result.stderr = list(endpointFile);
  assert.throws(() => guard('repair-only', digest), /approve-preview-migration/);
});

test('backup email setup and the shared mail limits must roll out in order together', t => {
  const { root, migration, calls, result, guard } = setup(t);
  const first = '20261224070500_verified_backup_email.sql';
  const second = '20261224075501_unify_recovery_mail_limits.sql';
  for (const name of [first, second]) fs.copyFileSync(path.join(process.cwd(), 'supabase/migrations', name), migration(name));
  for (const names of [[first], [second, first]]) {
    result.stderr = list(...names);
    const approval = snapshotPlan(project, root, names).digest;
    for (const mode of ['check', 'apply']) {
      assert.throws(() => guard(mode, approval), /Split backup email rollout/);
    }
  }
  result.stderr = list(first, second);
  guard('check', snapshotPlan(project, root, [first, second]).digest);
  result.stdout = empty;
  result.stderr = notice;
  guard('apply');
  assert.ok(calls.every(args => !args.includes('--yes')));
});

test('a paired rollout also rechecks under lock even if the first migration committed after the dry run', t => {
  const { root, migration, guard, result, cli } = setup(t);
  const first = '20261224070500_verified_backup_email.sql';
  const second = '20261224075501_unify_recovery_mail_limits.sql';
  for (const file of [first, second]) fs.copyFileSync(path.join(process.cwd(), 'supabase/migrations', file), migration(file));
  result.stderr = list(first, second);
  const plan = snapshotPlan(project, root, [first, second]);
  let pushed = false;
  guard('check', plan.digest);
  guard('apply', plan.digest, args => {
    if (!args.includes('--yes')) return cli(args);
    const folder = path.join(args.at(-1), 'supabase/migrations');
    const staged = fs.readFileSync(path.join(folder, second));
    assert.deepEqual(fs.readFileSync(path.join(folder, first)), fs.readFileSync(migration(first)));
    assert.deepEqual(staged, plan.files[1].sql);
    assert.match(staged.toString(), /lock table mfa_private\.backup_emails, mfa_private\.backup_email_attempts in share mode/);
    assert.ok(staged.toString().includes('not exists (select from mfa_private.backup_email_attempts)'));
    pushed = true;
  });
  assert.ok(pushed);
});

test('only a verified, empty partial rollout can resume with fresh owner approval and a locked recheck', t => {
  const { root, migration, result, guard, cli } = setup(t);
  const first = '20261224070500_verified_backup_email.sql';
  const second = '20261224075501_unify_recovery_mail_limits.sql';
  const next = '20261224094539_protect_backup_mail_capacity.sql';
  const names = [second, next];
  result.stderr = list(...names);
  for (const file of names) fs.copyFileSync(path.join(process.cwd(), 'supabase/migrations', file), migration(file));
  assert.throws(() => guard('apply'), /Split backup email rollout/);
  fs.writeFileSync(migration(first), 'SELECT 1;');
  const original = fs.readFileSync(migration(second));
  const fresh = snapshotPlan(project, root, names);
  const old = snapshotPlan(project, root, [first, ...names]);
  const sha256 = input => createHash('sha256').update(input).digest('hex');
  const unguardedDigest = sha256(JSON.stringify(['clu-preview-migrations-v1', project, fresh.configHash,
    names.map(name => [name, sha256(fs.readFileSync(migration(name)))])]));
  const safe = { rows: [{ safe_to_resume: true }] };
  let pushes = 0;
  let inspections = 0;
  function run(reply) {
    return args => {
      if (args[1] === 'query') {
        inspections++;
        assert.deepEqual(args.slice(0, -1), ['db', 'query', '--linked', '--workdir', root, '--output', 'json', '--agent', 'yes']);
        assert.match(args.at(-1), /schema_migrations[\s\S]*verified_backup_email/);
        assert.match(args.at(-1), /not exists \(select from mfa_private.backup_emails\)/);
        assert.match(args.at(-1), /not exists \(select from mfa_private.backup_email_attempts\)/);
        return { stdout: JSON.stringify(reply) };
      }
      if (!args.includes('--yes')) return cli(args);
      pushes++;
      const dest = path.join(args.at(-1), 'supabase/migrations');
      assert.deepEqual(fs.readFileSync(path.join(dest, second)), fresh.files[0].sql);
      assert.match(fresh.files[0].sql.toString(), /begin;[\s\S]*lock table[\s\S]*raise exception[\s\S]*create function/);
      assert.deepEqual(fs.readFileSync(path.join(dest, next)), fs.readFileSync(migration(next)));
      assert.match(fs.readFileSync(path.join(dest, first), 'utf8'), /RAISE EXCEPTION/);
    };
  }
  for (const mode of ['check', 'apply']) {
    for (const answer of [{}, safe.rows, { ...safe, error: 'failed' }, { rows: [] }, { rows: [{ safe_to_resume: false }] },
      { rows: [{ safe_to_resume: 'true' }] }, { rows: [...safe.rows, ...safe.rows] }]) {
      assert.throws(() => guard(mode, fresh.digest, run(answer)), /Split backup email rollout/);
    }
    for (const digest of [undefined, old.digest, unguardedDigest]) {
      assert.throws(() => guard(mode, digest, run(safe)), /approve-preview-migration/);
    }
  }
  const before = inspections;
  guard('check', fresh.digest, run(safe));
  assert.equal(pushes, 0);
  assert.throws(() => guard('apply', fresh.digest, run({ rows: [] })), /Split backup email rollout/);
  guard('apply', fresh.digest, run(safe));
  assert.equal(inspections, before + 3);
  assert.equal(pushes, 1);
  assert.deepEqual(fs.readFileSync(migration(second)), original);
});

test('reads the pinned remote dry-run contract and rejects ambiguous or unknown output', () => {
  assert.deepEqual(parsePlan(empty, notice), []);
  assert.deepEqual(parsePlan(done, 'Using workdir /tmp/preview-db\n' + list(earlier, current)), [earlier, current]);
  for (const [out, err] of [
    ['', ''], ['Local database is up to date.', notice], [empty, list(current)], [empty, notice + 'Unexpected!'],
    [done, notice], [done, list()], [done, list(current, current)], [done, list('../' + current)],
    [done, list(current) + 'Would seed these files:'], [empty, notice + 'Skipping migrations because it is disabled'],
  ]) assert.throws(() => parsePlan(out, err));
});

test('approval covers the linked project, config, filenames, order and exact file bytes', t => {
  const { root, db, migration } = setup(t);
  const digest = snapshotPlan(project, root, [earlier, current]).digest;
  assert.match(digest, /^[0-9a-f]{64}$/);
  for (const [ref, names] of [['another-project', [earlier, current]], [project, [current, earlier]], [project, [current]]]) {
    assert.notEqual(snapshotPlan(ref, root, names).digest, digest);
  }
  fs.writeFileSync(path.join(db, 'config.toml'), '# changed configuration\n');
  assert.notEqual(snapshotPlan(project, root, [earlier, current]).digest, digest);
  fs.writeFileSync(path.join(db, 'config.toml'), '');
  fs.writeFileSync(migration(earlier), 'SELECT 2;\r\n');
  assert.notEqual(snapshotPlan(project, root, [earlier, current]).digest, digest);
  fs.unlinkSync(migration(earlier));
  assert.throws(() => snapshotPlan(project, root, [earlier, current]));
});

test('empty remote plan skips db push, new or changed plans are denied before mutations', t => {
  const { root, migration, calls, result, guard, db } = setup(t);
  const approval = snapshotPlan(project, root, [current]).digest;
  assert.throws(() => guard('check'), /approve-preview-migration/);
  guard('check', approval);
  fs.appendFileSync(migration(current), 'SELECT 3;');
  assert.throws(() => guard('apply', approval), /approve-preview-migration/);
  result.stderr = list(current, earlier);
  assert.throws(() => guard('apply', approval), /approve-preview-migration/);
  result.stderr = notice; result.stdout = empty;
  guard('apply');
  assert.ok(calls.every(args => args[0] === '--version' || args.includes('--dry-run')));
  fs.writeFileSync(path.join(db, '.temp/project-ref'), 'unexpected-project');
  assert.throws(() => guard('apply', approval), /Unexpected linked/);
});

test('real push can execute only the reviewed bytes even if migration history changes', t => {
  const { root, migration, guard, cli } = setup(t);
  const approval = snapshotPlan(project, root, [current]).digest;
  let pushed = false;
  guard('apply', approval, args => {
    if (!args.includes('--yes')) return cli(args);
    const reviewed = args.at(-1);
    assert.notEqual(reviewed, root);
    assert.deepEqual(args.slice(0, -1), ['db', 'push', '--linked', '--include-all', '--yes', '--workdir']);
    assert.equal(fs.readFileSync(path.join(reviewed, 'supabase/.temp/project-ref'), 'utf8'), project);
    assert.equal(fs.readFileSync(path.join(reviewed, 'supabase/migrations', current), 'utf8'), 'SELECT 1;\n');
    assert.match(fs.readFileSync(path.join(reviewed, 'supabase/migrations', earlier), 'utf8'), /RAISE EXCEPTION/);
    pushed = true;
  });
  assert.equal(pushed, true);
  assert.equal(fs.readFileSync(migration(earlier), 'utf8'), 'SELECT 2;\n');
});

test('Preview gate runs before the APK and repeats immediately at deployment', () => {
  const workflow = fs.readFileSync(path.join(path.dirname(require.resolve('./preview.cjs')), '../../.github/workflows/deploy-preview.yml'), 'utf8').replaceAll('\r\n', '\n');
  for (const [step, action] of [
    ['Check the linked Preview migration plan', 'check'],
    ['Deploy Preview migrations and Edge Functions', 'apply'],
  ]) {
    const body = workflow.split('      - name: ' + step + '\n')[1]?.split('      - name: ')[0];
    assert.ok(body?.includes('GH_TOKEN: ${{ github.token }}'));
    assert.ok(body.includes('node scripts/release/preview-migrations.cjs ' + action + ' "$RUNNER_TEMP/preview-db"'));
  }
  assert.doesNotMatch(workflow, /db push .*--yes|CLU_APPROVED_MIGRATION_PLAN/);
  assert.ok(workflow.indexOf('preview-migrations.cjs check') < workflow.indexOf("Submit or resume this workflow's signed Preview APK"));
  assert.ok(workflow.indexOf('preview-migrations.cjs apply') < workflow.indexOf('"$cli" functions deploy'));
});

test('only an unedited owner comment on the tested commit approves the exact Preview plan', () => {
  const sha = 'a'.repeat(40);
  const digest = 'b'.repeat(64);
  const owner = { __typename: 'User', id: 'owner123' };
  const comment = { author: { id: owner.id }, body: 'approve-preview-migration ' + digest,
    path: null, lastEditedAt: null, isMinimized: false };
  const page = (nodes, hasNextPage = false, oid = sha) => ({
    data: { repository: { owner, object: { oid, comments: { nodes, pageInfo: { hasNextPage } } } } },
  });
  assert.ok(hasOwnerApproval([page([], true), page([comment])], sha, digest));
  assert.equal(hasOwnerApproval([page([])], sha, digest), false, 'deleted approval');
  for (const change of [{ author: { id: 'someone-else' } }, { author: null }, { isMinimized: true },
    { path: 'README.md' }, { lastEditedAt: '2026-11-01T00:00:00Z' }, { body: 'approve-preview-migration ' + 'c'.repeat(64) },
    { body: 'approve-production-migration ' + digest }]) {
    assert.equal(hasOwnerApproval([page([{ ...comment, ...change }])], sha, digest), false);
  }
  assert.throws(() => hasOwnerApproval([page([comment], false, 'c'.repeat(40))], sha, digest));
  assert.throws(() => hasOwnerApproval([page([comment], true)], sha, digest));
  assert.throws(() => hasOwnerApproval([{ ...page([comment]), errors: [{ message: 'partial data' }] }], sha, digest));
});

test('an empty plan skips the approval lookup and applying a pending plan rereads its approval', t => {
  const { root, result, cli } = setup(t);
  let reads = 0;
  const approveOnce = () => ++reads === 1;
  guardMigrations('check', root, approveOnce, cli, () => {});
  assert.throws(() => guardMigrations('apply', root, approveOnce, cli, () => {}), /approve-preview-migration/);
  result.stderr = notice; result.stdout = empty;
  guardMigrations('apply', root, approveOnce, cli, () => {});
  assert.equal(reads, 2);
});
