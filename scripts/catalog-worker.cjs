#!/usr/bin/env node
"use strict";

// Server-side only. Both manual requests and scheduled checks use the same
// leased queue. The worker may stage a review but never approve or apply it.
const fs = require("node:fs/promises");
const { Buffer } = require("node:buffer");
const os = require("node:os");
const path = require("node:path");
const timers = require("node:timers/promises");
const { collect } = require("./sfu-catalog.cjs");
const { validateSnapshot } = require("./import-sfu-catalog.cjs");

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HEARTBEAT_MS = 60_000;
const JOB_TIMEOUT_MS = 2 * 60 * 60_000;
const RPC_TIMEOUT_MS = 30_000;
const POLL_MS = 30_000;
const MAX_SECTIONS = 100;

class RpcRejected extends Error {}

class MissingSectionDetails extends Error {
  constructor() { super("SFU listed sections without the required degree, units or location details. No courses staged."); }
}

class StageUnconfirmed extends Error {
  constructor() { super("Catalog staging could not be confirmed."); }
}

async function collectSfu({ term, output, signal, fetchImpl }) {
  const snapshot = await collect({
    term, output, signal, fetchImpl, refresh: true, quiet: true, maxRequests: 10_000, failOnRequestLimit: true,
  });
  // An inventory failure can hide departments or courses even when every
  // discovered section was read. Only diagnose missing details on a clean fetch.
  const { enrollment_sections_discovered: sections, section_details_read: read, quarantine_by_reason: gaps } = snapshot.coverage;
  const incomplete = (gaps.unknown_degree_level ?? 0) + (gaps.unknown_or_variable_units ?? 0)
    + (gaps.missing_campus_or_delivery ?? 0);
  if (snapshot.coverage.inventory_complete === true && snapshot.coverage.errors_count === 0 && !snapshot.rows.length
    && sections > 0 && read === sections && incomplete === sections) {
    signal.throwIfAborted();
    throw new MissingSectionDetails();
  }
  // SFU sometimes lists unpublished sections. Stage the verified subset
  // and gap counts for human review. Absence is never evidence of removal.
  const { rows, complete, sourceErrors, quarantined } = validateSnapshot(snapshot, { term, allowSourceGaps: true });
  // SQL caps sections per offering. Truncating a group can change its minimum units.
  const accepted = rows.filter(row => row.source_sections.length <= MAX_SECTIONS);
  if (!accepted.length) throw new Error("No offerings eligible for staging.");
  return {
    rows: accepted,
    source_errors: complete ? 0 : Math.max(1, sourceErrors),
    quarantined: quarantined + (rows.length - accepted.length),
  };
}

// Add a trusted collector and its validation here for each new university.
// The queue cannot supply module names, request URLs or collector settings.
const adapters = new Map([["sfu", collectSfu]]);

function workerRpc(env, fetchImpl) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key || /\s/.test(key)) throw new Error("Set SUPABASE_SERVICE_ROLE_KEY in the worker environment.");
  const url = URL.canParse(env.SUPABASE_URL) ? new URL(env.SUPABASE_URL) : null;
  const hosted = /^[a-z0-9-]+\.supabase\.co$/.test(url?.hostname) && !url.port;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url?.hostname);
  if (url?.protocol !== "https:" || (!hosted && !local) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("SUPABASE_URL must be an HTTPS Supabase project or HTTPS loopback origin.");
  }
  const endpoint = `${url.origin}/rest/v1/rpc/catalog_worker`;
  const headers = { "Content-Type": "application/json", apikey: key };
  if (!key.startsWith("sb_secret_")) headers.Authorization = `Bearer ${key}`;
  return async (action, payload = {}, signal = AbortSignal.timeout(RPC_TIMEOUT_MS)) => {
    const body = JSON.stringify({ p_action: action, p_payload: payload });
    if (Buffer.byteLength(body) > 16 * 1024 * 1024) throw new RpcRejected("Catalog payload exceeded the size limit.");
    const response = await fetchImpl(endpoint, {
      method: "POST", headers, body, redirect: "error", signal,
    });
    if (!response.ok) {
      try { await response.body?.cancel(); } catch { /* preserve the HTTP outcome */ }
      // An upstream timeout or gateway error can arrive after the write committed.
      if (response.status >= 400 && response.status < 500 && response.status !== 408) {
        throw new RpcRejected("Catalog RPC rejected.");
      }
      throw new Error("Catalog RPC failed.");
    }
    const result = await response.json();
    if (action !== "claim" && result?.ok === false) throw new RpcRejected("Catalog lease rejected.");
    if (action !== "claim" && result?.ok !== true) throw new Error("Invalid catalog acknowledgement.");
    return result;
  };
}

async function collectWithLease(job, lease, rpc, { fetchImpl, signal, tempRoot }) {
  const adapter = adapters.get(job.university);
  if (!adapter || !job.term || typeof job.term !== "object") throw new Error("Unsupported catalog job.");
  const lost = new AbortController();
  const active = AbortSignal.any([signal, lost.signal, AbortSignal.timeout(JOB_TIMEOUT_MS)]);
  const output = await fs.mkdtemp(path.join(tempRoot, "clu-catalog-"));
  let pending;
  const timer = setInterval(() => {
    if (active.aborted || pending) return;
    pending = rpc("heartbeat", lease).catch(() => lost.abort()).finally(() => { pending = undefined; });
  }, HEARTBEAT_MS);
  let result;
  try {
    result = await adapter({ term: job.term, output, signal: active, fetchImpl });
  } finally {
    clearInterval(timer);
    // A late heartbeat failure must prevent staging even after collection.
    await pending;
    await fs.rm(output, { recursive: true, force: true, maxRetries: 3 });
  }
  return { result, active };
}

async function poll(rpc, options) {
  const job = await rpc("claim");
  if (job === null) return false;
  const lease = { job_id: job.job_id, lease_id: job.lease_id };
  if (![lease.job_id, lease.lease_id].every((id) => typeof id === "string" && UUID.test(id))) {
    throw new Error("Invalid catalog lease.");
  }
  let stageSignal;
  try {
    const { result: { rows, source_errors, quarantined }, active } = await collectWithLease(job, lease, rpc, options);
    active.throwIfAborted();
    stageSignal = AbortSignal.any([active, AbortSignal.timeout(RPC_TIMEOUT_MS)]);
    await rpc("stage", { ...lease, rows, source_errors, quarantined }, stageSignal);
    stageSignal.throwIfAborted();
    return true;
  } catch (error) {
    // A lost or unreadable acknowledgement cannot tell us if the stage committed. Leave the lease to
    // the server rather than sending a competing failure or replaying the write.
    if (stageSignal && !(error instanceof RpcRejected)) throw new StageUnconfirmed();
    // A disconnected worker may also fail to report. The lease then expires.
    await rpc("fail", lease);
    if (error instanceof MissingSectionDetails) throw error;
    throw new Error("Catalog job failed.");
  }
}

async function runWorker(args, {
  env = process.env, fetchImpl = fetch, signal = new AbortController().signal, tempRoot = os.tmpdir(),
} = {}) {
  if (args.length > 1 || (args.length && !["--once", "--loop"].includes(args[0]))) {
    throw new Error("Usage: node scripts/catalog-worker.cjs [--once | --loop]");
  }
  const loop = args[0] === "--loop";
  const rpc = workerRpc(env, fetchImpl);
  while (!signal.aborted) {
    try {
      const staged = await poll(rpc, { fetchImpl, signal, tempRoot });
      if (staged) console.log("Catalog staged for review.");
      if (!loop) return;
    } catch (error) {
      // Never print a response body, API error, key, lease or source data.
      const safe = error instanceof StageUnconfirmed || error instanceof MissingSectionDetails
        ? error : new Error("Catalog check failed.");
      if (!loop) throw safe;
      const notice = safe.message;
      console.error(signal.aborted ? notice : notice + " Resuming polling after the delay.");
      if (signal.aborted) return;
    }
    if (!signal.aborted) {
      try { await timers.setTimeout(POLL_MS, undefined, { signal }); }
      catch { if (!signal.aborted) throw new Error("Catalog polling timer failed."); }
    }
  }
}

module.exports = { runWorker };
if (require.main === module) {
  const shutdown = new AbortController();
  process.once("SIGINT", () => shutdown.abort());
  process.once("SIGTERM", () => shutdown.abort());
  runWorker(process.argv.slice(2), { signal: shutdown.signal }).catch((error) => {
    console.error(error.message);
    // A one-shot scheduler can distinguish incomplete SFU data from a worker failure.
    process.exitCode = error instanceof MissingSectionDetails ? 2 : 1;
  });
}
