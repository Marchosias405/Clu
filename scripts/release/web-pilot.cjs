const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { target, assertPilotPermissions, assertBadgeFreeReads } = require('./preview.cjs');
const { checkTeamClient } = require('./request-team-client.cjs');

const recovery = process.argv.includes('--recovery');
const output = recovery ? '.expo/clu-web-recovery' : '.expo/clu-web-pilot';
target(process.env);
execFileSync(process.execPath, [
  require.resolve('expo/bin/cli'), 'export', '--platform', 'web', '--max-workers', '2', '--output-dir', output,
], { stdio: 'inherit', env: { ...process.env, CLU_WEB_PILOT: '1' } });

const scripts = path.join(output, 'client/_expo/static/js/web');
const entries = fs.readdirSync(scripts).filter(file => /^entry-.*\.js$/.test(file));
assert.equal(entries.length, 1, 'Expected one web entry bundle');
const bundle = fs.readFileSync(path.join(scripts, entries[0]), 'utf8');
checkTeamClient({ [entries[0]]: bundle });
if (recovery) assertBadgeFreeReads(bundle);
for (const name of ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY']) {
  assert.ok(bundle.includes(JSON.stringify(process.env[name])), 'Export must contain the Preview value for ' + name);
}
const routes = JSON.parse(fs.readFileSync(path.join(output, 'server/_expo/routes.json'), 'utf8'));
// Check the exported manifest as well as the source config. Every sign-in and
// callback route must have these protections even after an Expo upgrade.
assert.match(routes.headers?.['Content-Security-Policy'] ?? '', /(?:^|;)\s*frame-ancestors 'none'\s*(?:;|$)/);
assert.equal(routes.headers['X-Frame-Options'], 'DENY');
assert.equal(routes.headers['Referrer-Policy'], 'no-referrer');
assert.equal(routes.headers['X-Content-Type-Options'], 'nosniff');
assertPilotPermissions(routes.headers['Permissions-Policy'], 'exported pilot manifest');
for (const section of ['requests', 'students', 'messages']) {
  assert.ok(routes.htmlRoutes.some(route => route.page === '/' + section + '/[id]'), 'Missing shared route for ' + section);
}
console.log('Verified Preview backend, publishable key and shared links in the export.');
console.log('Pilot entry SHA-256:', createHash('sha256').update(bundle).digest('hex'));
