const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { cloudflareCounts, strixCount, report, summarize } = require('./security-report.cjs');

const stats = { total: 4, failures: 1, skipped: 2 };
const env = { CLU_OPENAI_API_KEY: 'synthetic' };
const offline = (_, emit) => { emit(stats); return 1; };
const success = { ok: true, json: async () => ({
  status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'One\nfailure' }] }],
}) };
const sarifRun = { tool: { driver: { name: 'Strix' } }, results: [{ message: { text: 'private' } }] };
const sarif = { version: '2.1.0', runs: [sarifRun, sarifRun] };

test('imports count records, distinguish Cloudflare verdicts and reject unknown formats', () => {
  assert.equal(strixCount(sarif), 2);
  for (const value of [null, {}, { ...sarif, runs: [] }, { ...sarif, runs: [{}] },
    { ...sarif, runs: [{ ...sarifRun, tool: { driver: { name: ['Strix'] } } }] },
    { ...sarif, runs: [{ ...sarifRun, results: [{ message: [] }] }] },
    { ...sarif, runs: [{ ...sarifRun, invocations: [{}] }] },
    { ...sarif, runs: [{ ...sarifRun, invocations: [{ executionSuccessful: false }] }] }]) {
    assert.throws(() => strixCount(value));
  }
  assert.deepEqual(cloudflareCounts(['confirmed', 'needs_validation', 'rejected', 'confirmed']
    .map(verdict => ({ verdict, evidence: 'private' }))), { confirmed: 2, needs_validation: 1, rejected: 1 });
  for (const value of [{}, [null], [{ verdict: '__proto__' }], [{ verdict: 'unknown' }]]) {
    assert.throws(() => cloudflareCounts(value));
  }
});

test('the default run, CI, missing key and invalid options never make a request', async () => {
  let calls = 0;
  const send = () => { calls++; return success; };
  assert.equal(await report([], env, send, offline), 1);
  for (const options of [{ ...env, CI: '1' }, { ...env, GITHUB_ACTIONS: 'true' }, {}, { OPENAI_API_KEY: 'other' }]) {
    assert.equal(await report(['--openai'], options, send, offline), 2);
  }
  assert.equal(await report(['--unknown'], env, send, offline), 2);
  assert.equal(await report(['--openai'], env, send, () => 0), 2);
  assert.equal(calls, 0);
});

test('the opt-in request gets counts only and cannot mask a failing check', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clu-report-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cf = path.join(dir, 'private.json');
  const strix = path.join(dir, 'private.sarif');
  fs.writeFileSync(cf, JSON.stringify([{ verdict: 'needs_validation', evidence: 'private' }]));
  fs.writeFileSync(strix, JSON.stringify(sarif));
  const args = ['--openai', '--cloudflare', cf, '--strix', strix];
  const calls = [];
  const send = (...params) => { calls.push(params); return success; };
  assert.equal(await report(args, env, send, offline), 1);
  fs.writeFileSync(cf, 'private invalid input');
  assert.equal(await report(args, env, send, offline), 2);
  assert.equal(calls.length, 1);
  const [url, options] = calls[0];
  assert.equal(url, 'https://api.openai.com/v1/responses');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers.Authorization, 'Bearer synthetic');
  const body = JSON.parse(options.body);
  assert.equal(body.store, false);
  assert.equal(body.max_output_tokens, 192);
  assert.equal(body.tools, undefined);
  assert.doesNotMatch(options.body, /private|synthetic/);
  assert.deepEqual(JSON.parse(body.input), { files: 4, failedFiles: 1, skippedCases: 2,
    importedStrixRecords: 2, importedConfirmed: 0, importedPending: 1, importedRejected: 0 });
});

test('bad counts fail closed and API failures never retry or emit provider error details', async t => {
  const lines = [];
  t.mock.method(console, 'error', (...parts) => lines.push(parts.join(' ')));
  let calls = 0;
  const send = async () => { calls++; throw new Error('private'); };
  await assert.rejects(summarize(stats, 'private', undefined, 'synthetic', send));
  await assert.rejects(summarize({}, undefined, undefined, 'synthetic', send));
  await assert.rejects(summarize({ ...stats, failures: 5 }, undefined, undefined, 'synthetic', send));
  assert.equal(calls, 0);
  assert.equal(await report(['--openai'], env, send, offline), 1);
  assert.equal(calls, 1);
  const passing = (_, emit) => { emit({ ...stats, failures: 0 }); return 0; };
  assert.equal(await report(['--openai'], env, send, passing), 2);
  assert.equal(calls, 2);
  assert.doesNotMatch(lines.join(' '), /private|synthetic/);
  assert.equal(await summarize(stats, undefined, undefined, 'synthetic', () => success), 'One failure');
});
