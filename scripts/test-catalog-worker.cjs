"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const timers = require("node:timers/promises");
const { runWorker } = require("./catalog-worker.cjs");
const { catalogTerm } = require("./sfu-catalog-terms.cjs");
const { ApiCache } = require("./sfu-catalog.cjs");

const env = { SUPABASE_URL: "https://fixture.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "worker-fixture" };
const lease = {
  job_id: "00000000-0000-4000-8000-000000000001",
  lease_id: "00000000-0000-4000-8000-000000000002",
};
const term = {
  code: "2031-summer", year: 2031, season: "summer", display_name: "Summer 2031",
  starts: "2031-05-01", ends: "2031-08-20",
};
const job = { ...lease, university: "sfu", term, url: "https://untrusted.invalid/" };
const base = "https://www.sfu.ca/bin/wcm/course-outlines?";
const queries = ["2031/summer", "2031/summer/cmpt", "2031/summer/cmpt/120", "2031/summer/cmpt/120/d100"];
const inventory = [
  [{ value: "CMPT" }],
  [{ value: "120" }],
  [{ value: "D100", classType: "e", sectionCode: "LEC" }, { value: "D101", classType: "n" }],
  {
    info: {
      dept: "CMPT", number: "120", section: "D100", type: "e", term: "Summer 2031",
      outlinePath: queries[3], title: "Introduction to Computing", degreeLevel: "UGRD", units: "3",
      instructorEmail: "private@example.test",
    },
    courseSchedule: [{ campus: "Burnaby", isExam: false }],
  },
];

// No request leaves this process. Exercise the real collector, cache, validator
// and RPC serialization, substituting only the network transport.
async function fixture(t, { claim = job, source, rpc } = {}) {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "catalog-worker-test-"));
  t.after(() => fs.rmdir(tempRoot)); // Also fails the test on leaked cache directories.
  const calls = [];
  const api = [];
  const fetchImpl = async (url, options) => {
    if (url === env.SUPABASE_URL + "/rest/v1/rpc/catalog_worker") {
      const { p_action, p_payload } = JSON.parse(options.body);
      calls.push({ action: p_action, payload: p_payload });
      return rpc?.(p_action, p_payload, options) ?? Response.json(p_action === "claim" ? claim : { ok: true });
    }
    api.push({ url, options });
    const index = queries.findIndex((query) => url === base + query);
    return source?.(index, options, tempRoot, url) ??
      (index < 0 ? new Response(null, { status: 404 }) : Response.json(inventory[index]));
  };
  return { calls, api, tempRoot, run: (args = ["--once"], signal) => runWorker(args, { env, fetchImpl, tempRoot, signal }) };
}

function mockHeartbeat(t) {
  let tick;
  const original = setInterval;
  t.mock.method(global, "setInterval", (callback, interval) => {
    assert.equal(interval, 60_000);
    tick = callback;
    return original(callback, interval);
  });
  return () => tick();
}

test("worker calendars require an exact identity and real ordered dates in the supplied year", () => {
  assert.deepEqual(catalogTerm({ ...term, extra: "ignored" }), term);
  assert.throws(() => catalogTerm(term.code), /Supported catalog terms/);
  for (const fields of [
    { code: "2031-fall" }, { year: "2031" }, { display_name: "Spring 2031" }, { season: "../spring" },
    { starts: null }, { starts: "2031-02-29" }, { starts: "2031-05-01T00:00:00Z" },
    { ends: "2032-01-01" }, { ends: term.starts }, { ends: "2031-04-30" }, { ends: undefined },
  ]) assert.throws(() => catalogTerm({ ...term, ...fields }), /Invalid SFU term/);
});

test("only the SFU Spring 2027 worker lease accepts the December 28 pilot start", () => {
  const official = catalogTerm("2027-spring");
  const early = { ...official, starts: "2026-12-28" };
  assert.deepEqual(catalogTerm(early), early);
  assert.equal(catalogTerm("2027-spring").starts, "2027-01-05");
  for (const fields of [
    { starts: "2026-12-27" }, { starts: "2026-12-29" }, { ends: "2027-04-25" },
    { code: "2027-summer", season: "summer", display_name: "Summer 2027", ends: "2027-08-31" },
  ]) assert.throws(() => catalogTerm({ ...early, ...fields }), /Invalid SFU term dates/);
});

test("credentials require an HTTPS project or HTTPS loopback origin, redirects disabled", async () => {
  for (const origin of ["https://127.0.0.1:54321", "https://localhost:54321", "https://[::1]:54321", env.SUPABASE_URL]) {
    const calls = [];
    await runWorker([], {
      env: { ...env, SUPABASE_URL: origin + "/" },
      fetchImpl: async (url, options) => { calls.push({ url, options }); return Response.json(null); },
    });
    assert.equal(calls.length, 1);
    const [{ url, options }] = calls;
    assert.equal(url, origin + "/rest/v1/rpc/catalog_worker");
    assert.equal(options.redirect, "error");
    assert.equal(options.method, "POST");
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.headers.apikey, env.SUPABASE_SERVICE_ROLE_KEY);
    assert.equal(options.headers.Authorization, "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY);
    assert.deepEqual(JSON.parse(options.body), { p_action: "claim", p_payload: {} });
  }
});

test("unsafe settings and command-line credentials fail before any request", async () => {
  const fetchImpl = () => assert.fail("Unexpected request");
  for (const SUPABASE_URL of [
    "http://localhost:54321", "http://127.0.0.1:54321", "http://[::1]:54321",
    undefined, "invalid", "https://localhost.example.org", "http://fixture.supabase.co",
    "https://fixture.supabase.co.evil.test", "https://user:pw@fixture.supabase.co", "https://fixture.supabase.co?p=abc",
    "https://fixture.supabase.co/path", "https://fixture.supabase.co#secret", "file:///tmp/rpc",
  ]) await assert.rejects(runWorker([], { env: { ...env, SUPABASE_URL }, fetchImpl }), /SUPABASE_URL/);
  await assert.rejects(runWorker([], { env: { SUPABASE_URL: env.SUPABASE_URL }, fetchImpl }), /SERVICE_ROLE_KEY/);
  await assert.rejects(runWorker(["--key", "hidden"], { env, fetchImpl }), /Usage/);
  await assert.rejects(runWorker(["--once", "--loop"], { env, fetchImpl }), /Usage/);
});

test("a future SFU term stages only audited fields and credentials never reach SFU", async (t) => {
  const heartbeat = mockHeartbeat(t);
  const { run, api, calls } = await fixture(t, {
    source(index) { if (index === 0) heartbeat(); },
  });
  await run();
  assert.deepEqual(api.map((entry) => entry.url), queries.map((query) => base + query));
  for (const { options } of api) {
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    assert.ok(!JSON.stringify(options).includes(env.SUPABASE_SERVICE_ROLE_KEY));
  }
  assert.deepEqual(calls.map(({ action }) => action), ["claim", "heartbeat", "stage"]);
  assert.deepEqual(calls[1].payload, lease);
  const staged = calls[2].payload;
  const fetched = staged.rows[0].source_fetched_at;
  assert.equal(new Date(fetched).toISOString(), fetched);
  assert.deepEqual(staged, {
    ...lease, source_errors: 0, quarantined: 0,
    rows: [{
      code: "CMPT 120", title: "Introduction to Computing", campus_slug: "burnaby",
      degree_level: "undergraduate", units: 3, delivery_mode: "in_person", source_fetched_at: fetched,
      source_sections: [{ section: "D100", section_code: "LEC", units: 3, source_url: base + queries[3], source_fetched_at: fetched }],
    }],
  });
});

test("invalid identifiers cannot redirect collection or falsely mark incomplete data as complete", async (t) => {
  const { run, api, calls } = await fixture(t, {
    source(index) {
      if (index === 0) return Response.json([...inventory[0], { value: "//attacker.invalid" }]);
    },
  });
  await run();
  assert.deepEqual(api.map(({ url }) => url), queries.map((query) => base + query));
  assert.equal(calls[1].payload.source_errors, 1);
  assert.equal(calls[1].payload.quarantined, 1);
  assert.equal(calls[1].payload.rows.length, 1);
});

test("one unavailable department and a malformed section leave other verified rows for review", async (t) => {
  const { run, api, calls } = await fixture(t, {
    source(index, options, root, url) {
      if (index === 0) return Response.json([...inventory[0], { value: "math" }]);
      if (index === 2) return Response.json([...inventory[2], { value: "d200", classType: "e", sectionCode: "bad@identifier" }]);
      if (url.endsWith("/d200")) return Response.json({
        ...inventory[3], info: { ...inventory[3].info, outlinePath: queries[2] + "/d200", section: "D200" },
      });
    },
  });
  await run();
  assert.equal(api.length, 6);
  const staged = calls[1].payload;
  assert.equal(staged.source_errors, 1);
  assert.equal(staged.quarantined, 1);
  assert.equal(staged.rows.length, 1);
  assert.equal(staged.rows[0].source_sections.length, 1);
});

test("a group with 101 sections is quarantined whole while a 100-section offering stages", async (t) => {
  // Advance the collector's rate-limit clock instead of waiting 30 seconds for mock requests.
  let now = Date.now();
  t.mock.method(Date, "now", () => (now += 301));
  const { run, calls } = await fixture(t, {
    source(index, _options, _root, url) {
      if (index === 2) return Response.json(Array.from({ length: 101 }, (_, i) => (
        { value: "D" + (100 + i), classType: "e", sectionCode: "LEC" }
      )));
      if (!url.startsWith(base + queries[2] + "/")) return;
      const section = url.split("/").at(-1).toUpperCase();
      const extra = section === "D200";
      return Response.json({
        info: { ...inventory[3].info, outlinePath: url.slice(base.length), section, units: extra ? "3" : "4" },
        courseSchedule: extra ? [{ campus: "Burnaby" }] : [{ campus: "Burnaby" }, { campus: "Surrey" }],
      });
    },
  });
  await run();
  assert.deepEqual(calls.map(({ action }) => action), ["claim", "stage"]);
  const staged = calls[1].payload;
  assert.equal(staged.source_errors, 0);
  assert.equal(staged.quarantined, 1);
  assert.equal(staged.rows.length, 1);
  assert.equal(staged.rows[0].campus_slug, "surrey");
  assert.equal(staged.rows[0].source_sections.length, 100);
  assert.equal(staged.rows[0].units, 4);
});

test("preliminary summer sections report missing details without staging or logging source data", async (t) => {
  for (const fields of [{ degreeLevel: "", units: null }, { units: null }, {}]) {
    const { run, calls } = await fixture(t, {
      source(index) {
        if (index === 3) return Response.json({ info: { ...inventory[3].info, ...fields }, courseSchedule: [] });
      },
    });
    await assert.rejects(run(), {
      message: "SFU listed sections without the required degree, units or location details. No courses staged.",
    });
    assert.deepEqual(calls, [{ action: "claim", payload: {} }, { action: "fail", payload: lease }]);
  }
});

test("missing units cannot mask a failed department or course lookup", async (t) => {
  for (const [parent, value, missing] of [[0, "MATH", "math"], [1, "125", "cmpt/125"]]) {
    const { run, api, calls } = await fixture(t, {
      source(index) {
        if (index === parent) return Response.json([...inventory[parent], { value }]);
        if (index === 3) return Response.json({ ...inventory[3], info: { ...inventory[3].info, units: null } });
      },
    });
    await assert.rejects(run(), { message: "Catalog check failed." });
    assert.ok(api.some(({ url }) => url === base + queries[0] + "/" + missing));
    assert.deepEqual(calls, [{ action: "claim", payload: {} }, { action: "fail", payload: lease }]);
  }
});

test("missing units cannot mask a quarantined department identifier", async (t) => {
  const { run, api, calls } = await fixture(t, {
    source(index) {
      if (index === 0) return Response.json([...inventory[0], { value: "bad@department" }]);
      if (index === 3) return Response.json({ ...inventory[3], info: { ...inventory[3].info, units: null } });
    },
  });
  await assert.rejects(run(), { message: "Catalog check failed." });
  assert.deepEqual(api.map(({ url }) => url), queries.map((query) => base + query));
  assert.deepEqual(calls, [{ action: "claim", payload: {} }, { action: "fail", payload: lease }]);
});

test("unavailable section details are not mistaken for a preliminary semester", async (t) => {
  const { run, calls } = await fixture(t, {
    source(index) { if (index === 3) return new Response(null, { status: 404 }); },
  });
  await assert.rejects(run(), { message: "Catalog check failed." });
  assert.deepEqual(calls.map(({ action }) => action), ["claim", "fail"]);
});

test("a job deadline reached during staging is unconfirmed even if a late success arrives", async (t) => {
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", ms => ms === 2 * 60 * 60_000 ? deadline.signal : timeout(ms));
  let stageSignal;
  const { run, calls } = await fixture(t, {
    rpc(action, _payload, options) {
      if (action === "stage") {
        stageSignal = options.signal;
        deadline.abort();
        return Response.json({ ok: true });
      }
    },
  });
  await assert.rejects(run(), /staging could not be confirmed/);
  assert.equal(stageSignal.aborted, true);
  assert.deepEqual(calls.map(({ action }) => action), ["claim", "stage"]);
});

test("lost, incomplete and unreadable stage responses leave the lease to the server", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => (now += 301));
  for (const reply of [
    () => { throw new Error("connection reset"); },
    () => new Response("unreadable JSON"),
    () => Response.json({}),
    () => new Response(null, { status: 504 }),
  ]) {
    const { run, calls } = await fixture(t, {
      rpc(action) { if (action === "stage") return reply(); },
    });
    await assert.rejects(run(), { message: "Catalog staging could not be confirmed." });
    assert.deepEqual(calls.map(({ action }) => action), ["claim", "stage"]);
  }
});

test("the worker reports an explicit stage rejection with only its lease and never retries publication", async (t) => {
  for (const response of [new Response("private RPC response", { status: 409 }), Response.json({ ok: false })]) {
    const { run, calls } = await fixture(t, {
      rpc(action) { if (action === "stage") return response; },
    });
    await assert.rejects(run(), { message: "Catalog check failed." });
    assert.deepEqual(calls.map(({ action }) => action), ["claim", "stage", "fail"]);
    assert.deepEqual(calls[2].payload, lease);
  }
});

test("unknown universities, missing calendars and malformed terms fail without contacting SFU", async (t) => {
  for (const invalid of [
    { university: "__proto__" }, { university: "ubc" }, { term: null }, { term: "2027-spring" },
    { term: { ...term, ends: undefined } }, { term: { ...term, code: "2031-spring" } },
  ]) {
    const { run, api, calls } = await fixture(t, { claim: { ...job, ...invalid } });
    await assert.rejects(run(), /Catalog check failed/);
    assert.deepEqual(calls, [{ action: "claim", payload: {} }, { action: "fail", payload: lease }]);
    assert.equal(api.length, 0);
  }
});

test("each check uses a fresh directory and failed collections leave no cache or raw exceptions", async (t) => {
  const directories = [];
  const { run, calls, tempRoot } = await fixture(t, {
    async source(index, options, root) {
      directories.push(...await fs.readdir(root));
      return Response.json({ errorMessage: "private@example.test" });
    },
  });
  for (let i = 0; i < 2; i++) {
    await assert.rejects(run(), { message: "Catalog check failed." });
    assert.deepEqual(await fs.readdir(tempRoot), []);
  }
  assert.equal(new Set(directories).size, 2);
  assert.deepEqual(calls.map(({ action }) => action), ["claim", "fail", "claim", "fail"]);
  assert.ok(!JSON.stringify(calls).includes("private@example.test"));
});

test("a refused heartbeat cancels collection and prevents staging", async (t) => {
  const heartbeat = mockHeartbeat(t);
  const { run, calls, api } = await fixture(t, {
    rpc(action) { if (action === "heartbeat") return Response.json({ ok: false }); },
    source() { heartbeat(); return Response.json(inventory[0]); },
  });
  await assert.rejects(run(), /Catalog check failed/);
  assert.equal(api.length, 1);
  assert.equal(api[0].options.signal.aborted, true);
  assert.deepEqual(calls.map(({ action }) => action), ["claim", "heartbeat", "fail"]);
});

test("the collector enforces a finite request budget even with retries", async (t) => {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), "catalog-limit-test-"));
  t.after(() => fs.rmdir(output));
  let attempts = 0;
  const cache = new ApiCache(output, {
    term, refresh: true, maxRequests: 1, intervalMs: 0,
    fetchImpl: async () => { attempts++; throw new Error("Unavailable"); },
  });
  await assert.rejects(cache.get(queries[0], "departments"), /Request safety limit/);
  assert.equal(attempts, 1);
});

test("an oversized response is stopped before parsing and is never retried", async (t) => {
  const { run, api, calls } = await fixture(t, {
    source() { return new Response(new Uint8Array(4 * 1024 * 1024 + 1)); },
  });
  await assert.rejects(run(), /Catalog check failed/);
  assert.equal(api.length, 1);
  assert.deepEqual(calls.map(({ action }) => action), ["claim", "fail"]);
});

test("loop recovers from an RPC outage, waits between polls and exits on shutdown", async (t) => {
  const stop = new AbortController();
  const wait = t.mock.method(timers, "setTimeout", async () => {});
  const log = t.mock.method(console, "error", () => {});
  let attempts = 0;
  const fetchImpl = async () => {
    if (++attempts === 1) throw new Error("private RPC response");
    stop.abort();
    return Response.json(null);
  };
  await runWorker(["--loop"], { env, fetchImpl, signal: stop.signal });
  assert.equal(attempts, 2);
  assert.equal(wait.mock.callCount(), 1);
  assert.equal(wait.mock.calls[0].arguments[0], 30_000);
  assert.equal(log.mock.callCount(), 1);
  assert.doesNotMatch(log.mock.calls[0].arguments[0], /private/);
});
