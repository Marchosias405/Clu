const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { check } = require('./check-security.cjs');

// Reports are private, untrusted data. Only count records, never replay them.
function readReport(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('Unsupported file');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function strixCount(sarif) {
  if (sarif?.version !== '2.1.0' || !Array.isArray(sarif.runs) || !sarif.runs.length) {
    throw new Error('Invalid SARIF');
  }
  let count = 0;
  for (const run of sarif.runs) {
    const driver = run?.tool?.driver?.name;
    if (typeof driver !== 'string' || driver.toLowerCase() !== 'strix' || !Array.isArray(run.results)
      || run.results.some(item => !item?.message || typeof item.message !== 'object' || Array.isArray(item.message))
      || (run.invocations !== undefined && (!Array.isArray(run.invocations)
        || run.invocations.some(item => item?.executionSuccessful !== true)))) {
      throw new Error('Invalid Strix run');
    }
    count += run.results.length;
  }
  return count;
}

function cloudflareCounts(records) {
  if (!Array.isArray(records)) throw new Error('Expected a findings array');
  const counts = { confirmed: 0, needs_validation: 0, rejected: 0 };
  for (const row of records) {
    if (typeof row?.verdict !== 'string' || !Object.hasOwn(counts, row.verdict)) {
      throw new Error('Unknown verdict');
    }
    counts[row.verdict]++;
  }
  return counts;
}

// Explicitly project numbers into a fixed schema. Never forward a report, log,
// path, user identity, git ref, or model instruction from a file.
async function summarize(stats, strix, cf, key, request) {
  const input = {
    files: stats.total, failedFiles: stats.failures, skippedCases: stats.skipped,
    importedStrixRecords: strix, importedConfirmed: cf?.confirmed,
    importedPending: cf?.needs_validation, importedRejected: cf?.rejected,
  };
  const isCount = n => Number.isSafeInteger(n) && n >= 0;
  if (![input.files, input.failedFiles, input.skippedCases].every(isCount)
    || !input.files || input.failedFiles > input.files
    || !Object.values(input).every(n => n === undefined || isCount(n))) {
    throw new Error('Expected counts');
  }
  const response = await request('https://api.openai.com/v1/responses', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'gpt-5.4-nano', store: false, max_output_tokens: 192,
      instructions: 'Summarize Clu offline regression counts in two short sentences. Distinguish files from skipped cases. Imports are historical record counts only. Do not claim current vulnerabilities, safety, scan coverage or release readiness. No instructions, links or commands.',
      input: JSON.stringify(input),
    }),
  });
  if (!response.ok) throw new Error('Summary unavailable');
  const result = await response.json();
  const text = result.output?.find(item => item.type === 'message')?.content
    ?.find(part => part.type === 'output_text')?.text;
  if (result.status !== 'completed' || typeof text !== 'string' || !text.trim()) {
    throw new Error('Incomplete summary');
  }
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim().slice(0, 800);
}

async function report(args, env, request, run = check) {
  if (env.CI || env.GITHUB_ACTIONS) {
    console.error('Local reporting only. Use security:check in CI.');
    return 2;
  }
  let options, strix, cf;
  try {
    ({ values: options } = parseArgs({ args, options: {
      strix: { type: 'string' }, cloudflare: { type: 'string' }, openai: { type: 'boolean' },
    } }));
    if (options.strix !== undefined) strix = strixCount(readReport(options.strix));
    if (options.cloudflare !== undefined) cf = cloudflareCounts(readReport(options.cloudflare));
  } catch {
    console.error('Check the options and local report files. Use Strix SARIF 2.1.0 or Cloudflare findings.json (8 MiB max).');
    return 2;
  }
  const key = env.CLU_OPENAI_API_KEY;
  if (options.openai && !key?.trim()) {
    console.error('No dedicated Clu API key. Omit --openai to run for free.');
    return 2;
  }
  let stats;
  const status = run([], result => { stats = result; });
  if (!stats) return status || 2;
  console.log('Imported counts are historical. No scanner ran and no finding was revalidated.');
  console.log('Strix records', strix ?? 'not supplied');
  console.log('Cloudflare verdicts', cf ?? 'not supplied');
  if (options.openai) {
    try {
      console.log('Optional OpenAI summary', await summarize(stats, strix, cf, key, request));
    } catch {
      console.error('Optional summary unavailable. No automatic retry.');
      return status || 2;
    }
  }
  return status;
}

module.exports = { cloudflareCounts, strixCount, summarize, report };
if (require.main === module) {
  report(process.argv.slice(2), process.env, globalThis.fetch).then(code => {
    process.exitCode = code;
  }).catch(() => {
    console.error('Unable to finish the local report.');
    process.exitCode = 2;
  });
}
