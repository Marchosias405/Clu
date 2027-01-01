#!/usr/bin/env node
"use strict";

// Read-only collector for SFU's documented Course Outlines API. No database credentials
// or writes are involved. Cached section responses retain catalog fields only.
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { Buffer } = require("node:buffer");
const { setTimeout: delay } = require("node:timers/promises");
const { catalogTerm } = require("./sfu-catalog-terms.cjs");

const BASE_URL = "https://www.sfu.ca/bin/wcm/course-outlines";
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const TERM = catalogTerm();
// SFU Student Services identifies Goldcorp and the DT Visual Art Studio as Vancouver sites:
// https://www.sfu.ca/students/enrolment-services/exams/study-spaces/building-and-locations.html
const CAMPUS_SLUGS = new Map([["burnaby", "burnaby"], ["surrey", "surrey"], ["vancouver", "vancouver"],
  ["goldcorp", "vancouver"], ["dt vsar", "vancouver"]]);
const ONLINE = /^(online|distance education|remote|online asynchronous|online synchronous)$/i;

function text(value) { return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : ""; }
function apiUrl(query) { return `${BASE_URL}?${query}`; }
function issue(sourcePath, reason, extra = {}) { return { path: sourcePath, source_url: apiUrl(sourcePath), reason, ...extra }; }
function safePart(value) { return typeof value === "string" && /^[a-z0-9]{1,32}$/i.test(value) ? value.toLowerCase() : null; }
function unitsValue(value) {
  const normalized = typeof value === "number" ? String(value) : text(value);
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const result = Number(normalized);
  return Number.isFinite(result) && result >= 0 && result <= 100 ? result : null;
}

function sanitizeResponse(data, kind) {
  if (kind !== "detail") return data;
  if (!data || !data.info) return { errorMessage: data?.errorMessage ?? "Missing section info" };
  const info = {};
  for (const key of ["title", "dept", "number", "section", "units", "degreeLevel", "type", "outlinePath", "term", "deliveryMethod", "status", "classStatus", "cancelled", "canceled"]) {
    if (Object.prototype.hasOwnProperty.call(data.info, key)) info[key] = data.info[key];
  }
  return {
    info,
    courseSchedule: Array.isArray(data.courseSchedule) ? data.courseSchedule.map((entry) => ({
      campus: entry.campus,
      sectionCode: entry.sectionCode,
      isExam: entry.isExam,
    })) : null,
  };
}

function classifySection(detail, context) {
  const { sourcePath, section, fetched_at } = context;
  const term = catalogTerm(context.term ?? context.termCode);
  const info = detail?.info;
  if (!info) return { quarantine: issue(sourcePath, "missing_section_info") };
  const expected = sourcePath.split("/");
  if (!sourcePath.startsWith(`${term.year}/${term.season}/`) ||
      text(info.outlinePath).toLowerCase() !== sourcePath || text(info.term) !== term.display_name ||
      text(info.dept).toLowerCase() !== expected[2] || text(info.number).toLowerCase() !== expected[3] ||
      text(info.section).toLowerCase() !== expected[4]) {
    return { quarantine: issue(sourcePath, "source_identity_mismatch") };
  }
  const status = text(info.status || info.classStatus).toLowerCase();
  if (/cancelled|canceled/.test(status) || info.cancelled === true || info.canceled === true) {
    return { exclusion: issue(sourcePath, "cancelled_section") };
  }
  if (text(info.type).toLowerCase() !== "e" || text(section.classType).toLowerCase() !== "e") {
    return { exclusion: issue(sourcePath, "non_enrollment_section") };
  }
  const level = text(info.degreeLevel).toUpperCase();
  if (level === "GRAD" || level === "GRADUATE") return { exclusion: issue(sourcePath, "graduate") };
  if (level !== "UGRD" && level !== "UNDERGRADUATE") return { quarantine: issue(sourcePath, "unknown_degree_level", { value: level }) };
  const units = unitsValue(info.units);
  if (units === null || Number(units.toFixed(2)) !== units) return { quarantine: issue(sourcePath, "unknown_or_variable_units", { value: info.units ?? null }) };
  if (units < 3) return { exclusion: issue(sourcePath, "below_three_units", { units }) };
  const title = text(info.title);
  if (!title || [...title].length > 160 || /\p{Cc}/u.test(title)) return { quarantine: issue(sourcePath, "invalid_title") };
  const sectionCode = text(section.sectionCode).toUpperCase();
  if (!/^[a-z]+$/.test(expected[2]) || expected[2].length + expected[3].length + 1 > 32 ||
      !/^[a-z0-9]{1,12}$/.test(expected[4]) || !/^[A-Z0-9 -]{0,24}$/.test(sectionCode)) {
    return { quarantine: issue(sourcePath, "invalid_section_identifier") };
  }
  // classType/type are SFU's documented enrollment indicators. Component names
  // vary (CAP, OLC, COP, STD, etc.) and must not be mistaken for degree level.
  const delivery = text(info.deliveryMethod);
  const schedule = Array.isArray(detail.courseSchedule) ? detail.courseSchedule.filter((entry) => entry.isExam !== true) : [];
  const campusNames = [...new Set(schedule.map((entry) => text(entry.campus)).filter(Boolean))];
  const physical = campusNames.map((name) => CAMPUS_SLUGS.get(name.toLowerCase())).filter(Boolean);
  const unknown = campusNames.filter((name) => !CAMPUS_SLUGS.has(name.toLowerCase()) && !ONLINE.test(name));
  const online = ONLINE.test(delivery) || campusNames.some((name) => ONLINE.test(name));
  if (unknown.length) return { quarantine: issue(sourcePath, "unknown_campus", { values: unknown }) };
  if (!physical.length && !online) return { quarantine: issue(sourcePath, "missing_campus_or_delivery", { delivery_method: delivery }) };
  const campuses = physical.length ? [...new Set(physical)] : [null];
  return { candidates: campuses.map((campus_slug) => ({
    code: `${expected[2].toUpperCase()} ${expected[3].toUpperCase()}`,
    title,
    term_code: term.code,
    campus_slug,
    units,
    degree_level: "undergraduate",
    delivery_mode: campus_slug === null ? "online" : online ? "mixed" : "in_person",
    source_fetched_at: fetched_at,
    source_url: apiUrl(sourcePath),
    section: { section: text(info.section).toUpperCase(), section_code: sectionCode, units, source_url: apiUrl(sourcePath), source_fetched_at: fetched_at, delivery_method: delivery, campuses: campusNames },
  })) };
}

function aggregateCandidates(candidates) {
  const grouped = new Map();
  const quarantine = [];
  for (const candidate of candidates) {
    const key = `${candidate.term_code}:${candidate.code.toLowerCase().replace(/ /g, "-")}:${candidate.campus_slug ?? "online"}`;
    const group = grouped.get(key) ?? [];
    group.push(candidate);
    grouped.set(key, group);
  }
  const rows = [];
  for (const [source_key, group] of grouped) {
    const titles = [...new Set(group.map((row) => row.title))];
    if (titles.length > 1) {
      quarantine.push({ source_key, reason: "conflicting_course_titles", titles, source_urls: group.map((row) => row.source_url) });
      continue;
    }
    const units = [...new Set(group.map((row) => row.units))].sort((a, b) => a - b);
    const sections = new Map(group.map((row) => [row.section.source_url, row.section]));
    const modes = [...new Set(group.map((row) => row.delivery_mode))];
    const first = group[0];
    rows.push({
      source_key, code: first.code, title: first.title, term_code: first.term_code, campus_slug: first.campus_slug,
      units: Math.min(...units), units_values: units, units_vary: units.length > 1, degree_level: first.degree_level,
      delivery_mode: modes.length > 1 ? "mixed" : modes[0],
      source_fetched_at: group.map((row) => row.source_fetched_at).sort()[0],
      source_urls: [...sections.keys()].sort(),
      sections: [...sections.values()].sort((a, b) => a.section.localeCompare(b.section)),
    });
  }
  rows.sort((a, b) => a.source_key.localeCompare(b.source_key));
  return { rows, quarantine };
}

// Limit decoded bytes, including compressed or chunked responses without
// a reliable Content-Length. Leaving the loop closes an oversized stream.
async function readSourceJson(response) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_RESPONSE_BYTES) {
      throw Object.assign(new Error("SFU response exceeded the size limit."), { permanent: true });
    }
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks, bytes)));
}

class ApiCache {
  constructor(directory, { refresh = false, intervalMs = 300, maxRequests = 10000, termCode, term, signal, fetchImpl = fetch } = {}) {
    this.term = catalogTerm(term ?? termCode);
    this.signal = signal;
    this.fetchImpl = fetchImpl;
    this.queryPattern = new RegExp(`^${this.term.year}/${this.term.season}(?:/[a-z0-9]+){0,3}$`);
    this.directory = directory; this.refresh = refresh; this.intervalMs = intervalMs; this.maxRequests = maxRequests;
    this.nextStart = 0; this.networkRequests = 0; this.cacheHits = 0; this.sources = new Map();
  }
  requireCapacity(count) {
    if (count > this.maxRequests - this.networkRequests) {
      throw Object.assign(new Error(`Request safety limit (${this.maxRequests}) reached`), { code: "REQUEST_LIMIT" });
    }
  }
  async get(query, kind) {
    this.signal?.throwIfAborted();
    if (!this.queryPattern.test(query)) throw new Error(`Refused query outside ${this.term.display_name}: ${query}`);
    const filename = path.join(this.directory, `${query.replace(/\//g, "_")}.json`);
    let cached;
    if (!this.refresh) {
      try { cached = JSON.parse(await fs.readFile(filename, "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    if (cached && cached.source_url === apiUrl(query) && cached.kind === kind && cached.schema_version === 1) {
      this.cacheHits += 1; this.sources.set(query, { source_url: cached.source_url, fetched_at: cached.fetched_at }); return cached;
    }
    let lastError;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const start = Math.max(Date.now(), this.nextStart); this.nextStart = start + this.intervalMs;
      if (this.networkRequests < this.maxRequests) await delay(Math.max(0, start - Date.now()), undefined, { signal: this.signal });
      this.requireCapacity(1);
      this.networkRequests += 1;
      try {
        const timeout = AbortSignal.timeout(20000);
        const response = await this.fetchImpl(apiUrl(query), {
          headers: { Accept: "application/json", "User-Agent": "Clu-CourseCatalog/1.0 (public academic catalog, low-rate cached GET)" },
          redirect: "error",
          signal: this.signal ? AbortSignal.any([this.signal, timeout]) : timeout,
        });
        if (!response.ok) {
          // An already errored stream may reject cancellation. Retry only by HTTP status.
          try { await response.body?.cancel(); } catch { /* best-effort cleanup */ }
          if (response.status === 429 || response.status >= 500) {
            const retryAfter = Number(response.headers.get("retry-after"));
            await delay(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 30000) : 1500 * (attempt + 1),
              undefined, { signal: this.signal });
            throw new Error(`HTTP ${response.status}`);
          }
          throw Object.assign(new Error(`HTTP ${response.status}`), { permanent: true });
        }
        const original = await readSourceJson(response);
        if (original?.errorMessage) throw Object.assign(new Error(String(original.errorMessage)), { permanent: true });
        if (kind !== "detail" && !Array.isArray(original)) throw Object.assign(new Error("Expected an array from inventory endpoint"), { permanent: true });
        const result = { schema_version: 1, kind, source_url: apiUrl(query), fetched_at: new Date().toISOString(), data: sanitizeResponse(original, kind) };
        await fs.writeFile(filename, `${JSON.stringify(result, null, 2)}\n`);
        this.sources.set(query, { source_url: result.source_url, fetched_at: result.fetched_at });
        return result;
      } catch (error) { this.signal?.throwIfAborted(); lastError = error; if (error.permanent) break; }
    }
    throw lastError;
  }
}

async function boundedMap(items, worker, concurrency = 4) {
  let cursor = 0;
  // Drain outstanding cache writes before the worker removes its temporary directory.
  let failed = false;
  let failure;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!failed && cursor < items.length) {
      const index = cursor++;
      try { await worker(items[index], index); } catch (error) {
        if (!failed) { failed = true; failure = error; }
      }
    }
  }));
  if (failed) throw failure;
}

async function collect(options) {
  const output = path.resolve(options.output);
  const cache = new ApiCache(path.join(output, "cache"), options);
  const term = cache.term;
  const termPath = `${term.year}/${term.season}`;
  const log = options.quiet ? () => {} : console.log;
  await fs.mkdir(path.join(output, "cache"), { recursive: true });
  const started_at = new Date().toISOString();
  const errors = []; const quarantine = []; const exclusions = []; const duplicates = []; const candidates = [];
  const coverage = { departments_discovered: 0, departments_read: 0, courses_discovered: 0, course_section_lists_read: 0, sections_discovered: 0, enrollment_sections_discovered: 0, section_details_read: 0 };
  const get = async (query, kind) => {
    try { return await cache.get(query, kind); } catch (error) {
      options.signal?.throwIfAborted();
      if (options.failOnRequestLimit && error.code === "REQUEST_LIMIT") throw error;
      errors.push(issue(query, "fetch_failed", { message: error.message }));
      return null;
    }
  };
  // The worker always fetches fresh data. Fail before retaining more pending
  // requests than it can make. CLI collectors can save an incomplete inventory.
  const checkPending = count => { if (options.failOnRequestLimit) cache.requireCapacity(count); };
  function* uniqueList(list, parent, field = "value") {
    const entries = new Set();
    for (const entry of list) {
      const key = safePart(entry?.[field]);
      if (!key) { quarantine.push(issue(parent, "invalid_inventory_identifier", { value: entry?.[field] ?? null })); continue; }
      if (entries.has(key)) { duplicates.push(issue(`${parent}/${key}`, "duplicate_inventory_item")); continue; }
      entries.add(key);
      yield { key, value: entry };
    }
  }
  const departmentsResult = await get(termPath, "departments");
  const departments = [];
  for (const department of uniqueList(departmentsResult?.data ?? [], termPath)) {
    checkPending(departments.length + 1);
    departments.push(department);
  }
  coverage.departments_discovered = departments.length;
  const courses = [];
  await boundedMap(departments, async ({ key }) => {
    const query = `${termPath}/${key}`;
    const result = await get(query, "courses");
    if (!result) return;
    coverage.departments_read += 1;
    for (const course of uniqueList(result.data, query)) {
      checkPending(courses.length + 1);
      courses.push({ sourcePath: `${query}/${course.key}` });
    }
  });
  checkPending(courses.length);
  coverage.courses_discovered = courses.length;
  log(`Read ${coverage.departments_read}/${departments.length} departments; found ${courses.length} courses. Fetching section inventory.`);
  const sections = [];
  await boundedMap(courses, async ({ sourcePath }) => {
    const result = await get(sourcePath, "sections");
    if (!result) return;
    coverage.course_section_lists_read += 1;
    for (const entry of uniqueList(result.data, sourcePath)) {
      coverage.sections_discovered += 1;
      const sectionPath = `${sourcePath}/${entry.key}`;
      if (text(entry.value.classType).toLowerCase() === "n") { exclusions.push(issue(sectionPath, "non_enrollment_section")); continue; }
      if (text(entry.value.classType).toLowerCase() !== "e") { quarantine.push(issue(sectionPath, "unknown_enrollment_type")); continue; }
      checkPending(sections.length + 1);
      sections.push({ sourcePath: sectionPath, section: entry.value });
    }
    if (coverage.course_section_lists_read % 200 === 0) log(`Section inventory: ${coverage.course_section_lists_read}/${courses.length} courses.`);
  });
  // Other inventory callbacks can spend additional requests, including retries.
  checkPending(sections.length);
  coverage.enrollment_sections_discovered = sections.length;
  log(`Found ${sections.length} enrollment sections. Fetching eligibility and campus details.`);
  await boundedMap(sections, async (context) => {
    const result = await get(context.sourcePath, "detail");
    if (!result) return;
    coverage.section_details_read += 1;
    const parsed = classifySection(result.data, { ...context, fetched_at: result.fetched_at, term });
    if (parsed.exclusion) exclusions.push(parsed.exclusion);
    if (parsed.quarantine) quarantine.push(parsed.quarantine);
    if (parsed.candidates) candidates.push(...parsed.candidates);
    if (coverage.section_details_read % 200 === 0) log(`Section details: ${coverage.section_details_read}/${sections.length}.`);
  });
  const grouped = aggregateCandidates(candidates);
  quarantine.push(...grouped.quarantine);
  const summaryCounts = (items) => items.reduce((counts, item) => ({ ...counts, [item.reason]: (counts[item.reason] ?? 0) + 1 }), {});
  const sortIssues = (items) => items.sort((a, b) => `${a.path ?? a.source_key}:${a.reason}`.localeCompare(`${b.path ?? b.source_key}:${b.reason}`));
  const sourceTimes = [...cache.sources.values()].map((source) => source.fetched_at).sort();
  const snapshot = {
    schema_version: 1,
    term: { code: term.code, year: term.year, season: term.season, display_name: term.display_name },
    generated_at: new Date().toISOString(), started_at,
    source: { name: "SFU Course Outlines REST API", base_url: BASE_URL, documentation_url: "https://www.sfu.ca/outlines/help/api.html", root_url: apiUrl(termPath), term_url: apiUrl(termPath), oldest_fetched_at: sourceTimes[0] ?? null, newest_fetched_at: sourceTimes.at(-1) ?? null },
    scope: { degree_level: "undergraduate", minimum_units: 3, enrollment_sections_only: true, campuses: ["burnaby", "surrey", "vancouver", "online"], term_code: term.code },
    coverage: { ...coverage, inventory_complete: errors.length === 0 && !quarantine.some((item) => item.reason === "invalid_inventory_identifier") && departments.length > 0 && coverage.departments_read === departments.length && coverage.course_section_lists_read === courses.length && coverage.section_details_read === sections.length, eligible_course_campus_rows: grouped.rows.length, eligible_unique_courses: new Set(grouped.rows.map((row) => row.code)).size, network_requests: cache.networkRequests, cache_hits: cache.cacheHits, exclusions_by_reason: summaryCounts(exclusions), quarantine_by_reason: summaryCounts(quarantine), errors_count: errors.length, duplicate_inventory_items: duplicates.length },
    limitations: [`Coverage is the published Course Outlines API inventory at the recorded fetch times; it is not a guarantee of every ${term.display_name} offering or seat availability.`, "Unpublished outlines and unresolved eligibility/campus records are omitted and require review; no department or course number is inferred to be undergraduate.", "No absence-based deletion is implied by this snapshot; course memberships must be preserved when refreshing."],
    rows: grouped.rows, exclusions: sortIssues(exclusions), quarantine: sortIssues(quarantine), errors: sortIssues(errors), duplicates: sortIssues(duplicates),
  };
  snapshot.coverage.complete = snapshot.coverage.inventory_complete;
  snapshot.rows_sha256 = crypto.createHash("sha256").update(JSON.stringify(snapshot.rows)).digest("hex");
  const filename = path.join(output, `${term.season}-${term.year}-undergraduate-3plus.json`);
  await fs.writeFile(filename, `${JSON.stringify(snapshot, null, 2)}\n`);
  log(JSON.stringify({ snapshot: filename, coverage: snapshot.coverage }, null, 2));
  return snapshot;
}

function parseArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--output") {
      options.output = argv[++index];
      if (!options.output || options.output.startsWith("--")) throw new Error("Provide a directory after --output.");
    }
    else if (argv[index] === "--term") {
      const code = argv[++index];
      if (!code || code.startsWith("--")) throw new Error("Provide a term after --term.");
      options.termCode = catalogTerm(code).code;
    }
    else if (argv[index] === "--refresh") options.refresh = true;
    else if (argv[index] === "--help") return null;
    else throw new Error(`Unknown argument: ${argv[index]}`);
  }
  if (!options.output) throw new Error("Provide --output <directory> for the review snapshot and sanitized cache.");
  return options;
}

if (require.main === module) {
  (async () => {
    const options = parseArguments(process.argv.slice(2));
    if (!options) { console.log("node scripts/sfu-catalog.cjs --output <directory> [--term 2026-fall|2027-spring|2027-summer] [--refresh]\nDefaults to Spring 2027 and reuses cached source responses. --refresh fetches current official data. Never writes to a database."); return; }
    const snapshot = await collect(options);
    if (!snapshot.coverage.inventory_complete) process.exitCode = 2;
  })().catch((error) => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { ApiCache, TERM, aggregateCandidates, apiUrl, boundedMap, classifySection, collect, parseArguments, sanitizeResponse, unitsValue };
