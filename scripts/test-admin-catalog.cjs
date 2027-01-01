/* global __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, modules, extra = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(code, { exports, require: name => {
    assert.ok(name in modules, name);
    return modules[name];
  }, ...extra }, { filename: file });
  return exports;
}

const actor = 'ddc92340-c865-4cb4-9aab-a70dd90ea168';
const school = { code: 'sfu', name: 'Simon Fraser University', timezone: 'America/Vancouver' };
const semester = { university: 'sfu', year: 2027, season: 'spring', starts_on: '2027-01-05', ends_on: '2027-04-30', refresh_enabled: false };
const job = {
  id: 'dddd4444-1111-4000-a000-123456789abc', status: 'ready', origin: 'manual',
  created_at: new Date(Date.now() - 7200000).toISOString(), finished_at: new Date(Date.now() - 3600000).toISOString(),
  counts: { added: 31, changed: 1, missing: 1, unchanged: 5 }, source_errors: 0, quarantined: 0,
};
const term = { ...semester, display_name: 'Spring 2027', code: '2027-spring', status: 'upcoming', offering_count: 7, next_refresh_at: null, job };
const dashboard = { universities: [school], last_worker_at: null, terms: [term] };
const before = { title: 'Previous title', units: null, delivery_mode: null, status: 'active', section_codes: ['D100'] };
const after = { title: 'New title', units: 3, delivery_mode: 'online', status: 'active', section_codes: ['D200'] };

function preview({ job_id = job.id, kind = 'changed', offset = 0 } = {}) {
  const total = job.counts[kind];
  const rows = Array.from({ length: Math.min(total - offset, 30) }, (_, i) => ({
    code: 'CMPT ' + (101 + i + offset), campus_slug: null,
    before: kind === 'added' ? null : before, after: kind === 'missing' ? null : after,
  }));
  return { job_id, kind, offset, total, rows };
}

function client(respond) {
  const calls = [];
  const reports = load('lib/safetyReports.ts', { './offers': {}, './supabase': {} });
  const moderation = {
    ...load('lib/moderation.ts', { './offers': {}, './safetyReports': reports, './supabase': {} }),
    async moderationRpc(userId, name, args) {
      assert.equal(userId, actor);
      assert.equal(name, 'admin_course_catalog');
      calls.push(structuredClone(args));
      return structuredClone(await respond(args.p_action, args.p_payload));
    },
  };
  const api = load('lib/adminCatalog.ts', { './semesterDates': load('lib/semesterDates.ts', {}), './serverClock': { serverNow: Date.now }, './moderation': moderation, './safetyReports': reports });
  return { api, calls, moderation };
}
module.exports = { load, client, preview, actor, job, school, term, dashboard };

async function main() {
  let reply = dashboard;
  const { api, calls } = client(() => reply);
  // The early Spring pilot is a worker lease exception, not a calendar default.
  const { TERMS } = require('./sfu-catalog-terms.cjs');
  for (const entry of Object.values(TERMS)) {
    assert.deepEqual({ ...api.semesterDates('sfu', entry.year, entry.season) },
      { starts_on: entry.starts, ends_on: entry.ends }, entry.code);
  }
  assert.deepEqual({ ...api.semesterDates('other', 2027, 'spring') },
    { starts_on: '2027-01-01', ends_on: '2027-04-30' });
  console.log('PASS the SFU picker matches reviewed worker dates without applying them to other schools');

  const send = action => api.catalogAction(actor, action);
  const target = { university: 'sfu', term_code: term.code };
  const examples = [
    [{ type: 'dashboard' }, {}],
    [{ type: 'add_term', semester: { ...semester, status: 'current' } }, semester],
    [{ type: 'fetch', term: { ...term, job: null } }, target],
    [{ type: 'set_refresh', term, enabled: true }, { ...target, enabled: true }],
    [{ type: 'discard', term }, { job_id: job.id }],
    [{ type: 'approve', term, acknowledgeGaps: true }, { job_id: job.id, allow_gaps: false }],
  ];
  for (const [action, expected] of examples) {
    assert.deepEqual(await send(action), dashboard);
    assert.deepEqual(calls.at(-1), { p_action: action.type, p_payload: expected });
  }
  console.log('PASS single actor-bound RPC and explicit payloads for each catalog action');

  const issue = (patch, terms = [], time = '2027-05-01T06:59:59Z') =>
    api.semesterIssue({ ...semester, ...patch }, school, terms, new Date(time));
  assert.equal(issue({}), '', 'The last exam day is included in Vancouver');
  assert.match(issue({}, [], '2027-05-01T07:00:00Z'), /ended/);
  assert.match(issue({}, [term]), /already exists/);
  assert.match(issue({ season: 'summer' }, [term]), /overlap/);
  assert.match(issue({ starts_on: '2027-02-29' }), /valid dates/);
  assert.match(issue({ starts_on: semester.ends_on }), /follow/);
  assert.match(issue({ ends_on: '2028-01-01' }), /selected year/);
  assert.match(issue({ year: 2201 }), /2200/);
  console.log('PASS date validation, duplicates, overlaps and campus-local semester boundaries');

  for (const gaps of [{ source_errors: 1 }, { quarantined: 1 }]) {
    const partial = { ...term, job: { ...job, ...gaps } };
    await assert.rejects(send({ type: 'approve', term: partial, acknowledgeGaps: false }));
    await send({ type: 'approve', term: partial, acknowledgeGaps: true });
    assert.equal(calls.at(-1).p_payload.allow_gaps, true);
  }
  const staleClock = { ...job, finished_at: '2019-10-01T00:00:00Z', review_expires_at: '2019-10-08T00:00:00Z' };
  await send({ type: 'approve', term: { ...term, job: staleClock }, acknowledgeGaps: false });
  assert.equal(calls.at(-1).p_action, 'approve', 'Device time never blocks delivery of a valid approval request');
  assert.equal(api.approvalDeadline(term, job), null, 'Legacy dashboards let the server decide');
  const cutoff = api.approvalDeadline({ ...term, term_ends_at: '2019-10-07T07:00:00Z' },
    staleClock, '2019-10-07T06:59:59Z');
  assert.equal(cutoff.remaining, 1000);
  assert.equal(cutoff.expires, cutoff.termEnds);
  const initial = calls.length;
  for (const type of ['approve', 'discard', 'fetch', 'set_refresh']) {
    await assert.rejects(send({ type, term: { ...term, status: 'past' }, enabled: true }));
  }
  for (const patch of [{ status: 'running' }, { status: 'failed' }, { finished_at: null }]) {
    await assert.rejects(send({ type: 'approve', term: { ...term, job: { ...job, ...patch } } }));
  }
  await assert.rejects(send({ type: 'fetch', term }));
  await assert.rejects(send({ type: 'discard', term: { ...term, job: { ...job, status: 'approved' } } }));
  await assert.rejects(api.previewCatalog(actor, job, 'added', 1));
  await assert.rejects(api.previewCatalog(actor, job, 'unchanged', 0));
  assert.equal(calls.length, initial);
  console.log('PASS read-only history, expiry, state transitions and gap acknowledgement before sending');

  reply = { ...dashboard, server_now: 'invalid' };
  await assert.rejects(send({ type: 'dashboard' }), { code: 'CC_MOD_RESPONSE' });
  for (const patch of [{ status: 'unknown' }, { starts_on: '2027-02-30' }, { refresh_enabled: 1 },
    { term_ends_at: false }, { job: { ...job, review_expires_at: 'invalid' } },
    { job: { ...job, counts: {} } }, { job: { ...job, source_errors: -1 } }]) {
    reply = { ...dashboard, terms: [{ ...term, ...patch }] };
    await assert.rejects(send({ type: 'dashboard' }), { code: 'CC_MOD_RESPONSE' });
  }
  reply = preview({ kind: 'added', offset: 30 });
  assert.equal((await api.previewCatalog(actor, job, 'added', 30))[0].code, 'CMPT 131');
  assert.deepEqual(calls.at(-1), { p_action: 'preview', p_payload: { job_id: job.id, kind: 'added', offset: 30 } });
  for (const patch of [{ job_id: actor }, { kind: 'added' }, { offset: 30 }, { total: 2 }, { rows: [] },
    { rows: [{ ...preview().rows[0], before: null }] }, { rows: [{ ...preview().rows[0], after: { ...after, section_codes: [null] } }] }]) {
    reply = { ...preview(), ...patch };
    await assert.rejects(api.previewCatalog(actor, job, 'changed', 0), { code: 'CC_MOD_RESPONSE' });
  }
  console.log('PASS malformed responses, mismatched preview pages and invalid section lists fail closed');

  const sections = Array.from({ length: 101 }, (_, i) => 'D' + (100 + i));
  for (const kind of ['changed', 'missing']) {
    reply = preview({ kind });
    reply.rows[0].before = { ...before, section_codes: sections };
    const [row] = await api.previewCatalog(actor, job, kind, 0);
    assert.deepEqual(row.before.section_codes, sections);
    reply.rows[0].before.section_codes = [...sections, ' '];
    await assert.rejects(api.previewCatalog(actor, job, kind, 0), { code: 'CC_MOD_RESPONSE' });
  }
  reply = preview();
  reply.rows[0].after = { ...after, section_codes: sections };
  await assert.rejects(api.previewCatalog(actor, job, 'changed', 0), { code: 'CC_MOD_RESPONSE' });
  reply.rows[0].after.section_codes = sections.slice(0, 100);
  assert.equal((await api.previewCatalog(actor, job, 'changed', 0))[0].after.section_codes.length, 100);
  console.log('PASS valid legacy sections remain readable and newly staged offerings keep the 100-section cap');
  console.log('Catalog administration: 6 groups passed.');
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
