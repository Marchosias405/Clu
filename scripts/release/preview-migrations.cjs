const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const { project } = require('./preview.cjs');

const version = '2.109.1'; // Its dry-run stdout and stderr contracts are tested below.
const filename = /^\d{14}_[A-Za-z0-9_-]+\.sql$/;
const dryNotice = 'DRY RUN: migrations will *not* be pushed to the database.';
const listHeading = 'Would push these migrations:';
const stopSql = "DO $$ BEGIN RAISE EXCEPTION 'Unapproved migration became pending. Review a fresh Preview migration plan.'; END $$;\n";
const sha256 = input => createHash('sha256').update(input).digest('hex');

function parsePlan(stdout, stderr) {
  const status = stripVTControlCharacters(stdout).trim();
  const lines = stripVTControlCharacters(stderr).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  assert.equal(lines.filter(line => line === dryNotice).length, 1, 'Missing or ambiguous Supabase dry-run notice');
  // The pinned CLI sends progress/version notices to stderr around its migration list.
  const noise = /^(?:Using workdir .+|Initialising login role\.\.\.|Connecting to remote database\.\.\.|A new version of Supabase CLI is available: v[\w.+-]+ \(currently installed v2\.109\.1\)|We recommend updating regularly for new features and bug fixes: https:\/\/supabase\.com\/docs\/guides\/cli\/getting-started#updating-the-supabase-cli)$/;
  const plan = lines.filter(line => line !== dryNotice && !noise.test(line));
  if (status === 'Remote database is up to date.') {
    assert.equal(plan.length, 0, 'Unexpected output in empty Supabase migration plan');
    return [];
  }
  assert.equal(status, 'Finished supabase db push.', 'Unrecognized Supabase dry-run result');
  assert.ok(plan.length > 1 && plan.shift() === listHeading, 'Missing Supabase migration list');
  const names = plan.map(line => {
    assert.ok(line.startsWith('• ') && filename.test(line.slice(2)), 'Unrecognized Supabase migration list entry');
    return line.slice(2);
  });
  assert.equal(new Set(names.map(name => name.slice(0, 14))).size, names.length, 'Repeated migration version in Supabase plan');
  return names;
}

function snapshotPlan(projectRef, workdir, names) {
  const config = fs.readFileSync(path.join(workdir, 'supabase', 'config.toml'));
  const configHash = sha256(config);
  const files = names.map(name => {
    const file = path.join(workdir, 'supabase', 'migrations', name);
    assert.ok(fs.lstatSync(file).isFile(), 'Expected a regular migration file: ' + name);
    const sql = fs.readFileSync(file);
    return { name, sql, hash: sha256(sql) };
  });
  const manifest = ['clu-preview-migrations-v1', projectRef, configHash, files.map(({ name, hash }) => [name, hash])];
  return { config, configHash, files, digest: sha256(JSON.stringify(manifest)) };
}

// Query the tested commit directly. The owner and author IDs below come from
// GitHub; configuration variables and mutable account names cannot grant approval.
const approvalQuery = `query($owner: String!, $repo: String!, $sha: GitObjectID!, $endCursor: String) {
  repository(owner: $owner, name: $repo) {
    owner { __typename id }
    object(oid: $sha) { ... on Commit {
      oid
      comments(first: 100, after: $endCursor) {
        nodes { author { ... on User { id } } body path lastEditedAt isMinimized }
        pageInfo { hasNextPage endCursor }
      }
    } }
  }
}`;

function hasOwnerApproval(pages, sha, digest) {
  assert.ok(Array.isArray(pages) && pages.length, 'Missing GitHub approval response');
  const expected = 'approve-preview-migration ' + digest;
  let approved = false;
  for (const [index, page] of pages.entries()) {
    assert.ok(!page.errors && page.data?.repository, 'Incomplete GitHub approval response');
    const { owner, object } = page.data.repository;
    assert.ok(owner?.__typename === 'User' && typeof owner.id === 'string' && owner.id, 'Expected a user-owned Preview repository');
    assert.equal(object?.oid, sha, 'Unexpected commit in GitHub approval response');
    assert.equal(object.comments.pageInfo?.hasNextPage, index < pages.length - 1, 'Incomplete GitHub comment pagination');
    if (object.comments.nodes.some(comment => comment?.author?.id === owner.id &&
      comment.path === null && comment.lastEditedAt === null && comment.isMinimized === false && comment.body === expected)) approved = true;
  }
  return approved;
}

function readOwnerApproval(digest) {
  const sha = process.env.TESTED_SHA;
  assert.match(sha, /^[0-9a-f]{40}$/);
  const [owner, repo] = process.env.GITHUB_REPOSITORY.split('/');
  const args = ['api', 'graphql', '--paginate', '--slurp', '-f', 'query=' + approvalQuery,
    '-f', 'owner=' + owner, '-f', 'repo=' + repo, '-f', 'sha=' + sha];
  const result = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw Error('Could not verify the Preview approval with GitHub.');
  return hasOwnerApproval(JSON.parse(result.stdout), sha, digest);
}

function guardMigrations(mode, workdir, isApproved, cli, report) {
  assert.ok(['check', 'apply'].includes(mode), 'Expected check or apply');
  const db = path.join(workdir, 'supabase');
  const linked = fs.readFileSync(path.join(db, '.temp', 'project-ref'), 'utf8').trim();
  assert.equal(linked, project, 'Unexpected linked Supabase Preview project');
  assert.equal(cli(['--version']).stdout.trim(), version, 'Review the migration gate before changing the Supabase CLI version');
  const args = ['db', 'push', '--linked', '--include-all'];
  const dry = cli([...args, '--dry-run', '--workdir', workdir]);
  const names = parsePlan(dry.stdout, dry.stderr);
  // The first release used a different SFU quota key. Never enable its
  // writer on its own, or assume an interrupted rollout has no old keys.
  const setup = names.findIndex(name => name.startsWith('20261224070500_'));
  const limits = names.findIndex(name => name.startsWith('20261224075501_'));
  assert.ok((setup === -1 && limits === -1) || (setup >= 0 && limits > setup),
    'Split backup email rollout. Check existing records before continuing. See docs/account-security.md#split-upgrades.');
  if (!names.length) {
    report('No pending migrations for Preview ' + linked + '.');
    return;
  }
  const { config, configHash, files, digest } = snapshotPlan(linked, workdir, names);
  report(['Preview migration plan for ' + linked, 'supabase/config.toml  ' + configHash, ...files.map(file => file.name + '  ' + file.hash), 'Plan SHA-256: ' + digest].join('\n'));
  const requireApproval = () => assert.ok(isApproved(digest) === true,
    'After reviewing the SQL, the repository owner must comment on the tested commit: approve-preview-migration ' + digest);
  if (mode === 'check') return requireApproval();

  // The CLI recomputes its own plan when it pushes. Preserve the migration names
  // it needs for history checks, but only give it the approved SQL bytes.
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'clu-approved-migrations-'));
  try {
    const dest = path.join(copy, 'supabase');
    const destFiles = path.join(dest, 'migrations');
    fs.mkdirSync(destFiles, { recursive: true });
    fs.writeFileSync(path.join(dest, 'config.toml'), config);
    fs.cpSync(path.join(db, '.temp'), path.join(dest, '.temp'), { recursive: true });
    assert.equal(fs.readFileSync(path.join(dest, '.temp/project-ref'), 'utf8').trim(), linked);
    const reviewed = new Map(files.map(({ name, sql }) => [name, sql]));
    for (const name of fs.readdirSync(path.join(db, 'migrations'))) {
      assert.match(name, filename, 'Unexpected file in prepared Preview migrations');
      fs.writeFileSync(path.join(destFiles, name), reviewed.get(name) ?? stopSql);
    }
    for (const { name } of files) assert.ok(fs.existsSync(path.join(destFiles, name)), 'Approved migration is missing: ' + name);
    requireApproval();
    cli([...args, '--yes', '--workdir', copy]);
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}

module.exports = { parsePlan, snapshotPlan, guardMigrations, hasOwnerApproval };
if (require.main === module) {
  try {
    const cli = args => {
      const result = spawnSync('./node_modules/.bin/supabase', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
      if (result.error) throw result.error;
      if (result.status !== 0) throw Error('Supabase CLI failed: ' + (result.stderr || result.stdout).trim());
      return result;
    };
    guardMigrations(process.argv[2], process.argv[3], readOwnerApproval, cli, console.log);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
