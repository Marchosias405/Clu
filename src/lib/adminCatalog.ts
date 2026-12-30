import { serverNow } from './serverClock';
import { moderationRpc } from './moderation';
import { isReportId } from './safetyReports';

import { SEASONS, semesterDates } from './semesterDates';
export { SEASONS, semesterDates };

export function campusYear(school: University, timestamp?: string) {
  const now = timestamp ? new Date(timestamp) : new Date(serverNow());
  return Number(new Intl.DateTimeFormat('en-CA', { timeZone: school.timezone, year: 'numeric' }).format(now));
}
export const PREVIEW_KINDS = ['added', 'changed', 'missing'] as const;
export const PAGE_SIZE = 30;
export type PreviewKind = typeof PREVIEW_KINDS[number];
export type University = { code: string; name: string; timezone: string };
export type Semester = {
  university: string; year: number; season: typeof SEASONS[number];
  starts_on: string; ends_on: string; refresh_enabled: boolean;
};
export type CatalogJob = {
  id: string; status: 'queued' | 'running' | 'ready' | 'failed' | 'approved' | 'discarded';
  origin: 'manual' | 'scheduled'; created_at: string; finished_at: string | null;
  review_expires_at?: string | null;
  source_errors: number; quarantined: number; counts: Record<PreviewKind | 'unchanged', number>;
};
export type CatalogTerm = Semester & {
  code: string; display_name: string; status: 'current' | 'upcoming' | 'past';
  offering_count: number; next_refresh_at: string | null; job: CatalogJob | null;
  term_ends_at?: string; editable_id?: string | null;
};
export type CatalogDashboard = {
  universities: University[]; terms: CatalogTerm[]; last_worker_at: string | null; server_now?: string;
};
export type Offering = {
  title: string; units: number | null; delivery_mode: string | null; status: string; section_codes: string[];
};
export type PreviewRow = {
  code: string; campus_slug: string | null; before: Offering | null; after: Offering | null;
};
export type CatalogAction =
  | { type: 'dashboard' }
  | { type: 'add_term'; semester: Semester }
  | { type: 'edit_term'; semester: Semester; original: CatalogTerm }
  | { type: 'set_refresh'; term: CatalogTerm; enabled: boolean }
  | { type: 'fetch' | 'discard'; term: CatalogTerm }
  | { type: 'approve'; term: CatalogTerm; acknowledgeGaps: boolean };

function invalid(): never { throw Object.assign(new Error('Catalog unavailable.'), { code: 'CC_MOD_RESPONSE' }); }
const label = (s: unknown): s is string => typeof s === 'string' && !!s.trim();
const count = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0;
const time = (s: unknown) => label(s) && Number.isFinite(Date.parse(s));
const date = (s: unknown): s is string => label(s) && /^\d{4}-\d{2}-\d{2}$/.test(s)
  && time(s) && new Date(s).toISOString().slice(0, 10) === s;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const validYear = (year: number) => Number.isInteger(year) && year >= 2000 && year <= 2200;

export function semesterIssue(input: Semester, school: University, terms: CatalogTerm[], now = new Date(serverNow())) {
  const { year, season, starts_on, ends_on } = input;
  if (school.code !== input.university) return 'Select a university.';
  if (!validYear(year)) return 'Enter a year from 2000 to 2200.';
  if (!SEASONS.includes(season)) return 'Select a season.';
  if (!date(starts_on) || !date(ends_on)) return 'Use valid dates in YYYY-MM-DD format.';
  if (![starts_on, ends_on].every(d => d.startsWith(String(year)))) return 'Both dates must be in the selected year.';
  if (ends_on <= starts_on) return 'The end date must follow the start date.';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: school.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const today = ['year', 'month', 'day'].map(type => parts.find(p => p.type === type)?.value).join('-');
  if (ends_on < today) return 'Choose a semester that has not ended.';
  const existing = terms.filter(t => t.university === input.university);
  if (existing.some(t => t.year === year && t.season === season)) return 'That semester already exists.';
  const conflict = existing.find(t => t.starts_on <= ends_on && t.ends_on >= starts_on);
  if (conflict) return 'These months overlap ' + conflict.display_name + '. Check that semester first.';
  return '';
}

export const fetching = (job: CatalogJob | null) => job?.status === 'queued' || job?.status === 'running';
export const hasGaps = (job: CatalogJob) => job.source_errors > 0 || job.quarantined > 0;
// Older servers do not provide a clock reference. Leave eligibility to the
// approval RPC in that case instead of guessing from a phone's wall clock.
export function approvalDeadline(term: CatalogTerm, job: CatalogJob, serverNow?: string) {
  if (!serverNow || !job.review_expires_at || !term.term_ends_at) return null;
  const termEnds = Date.parse(term.term_ends_at);
  const expires = Math.min(termEnds, Date.parse(job.review_expires_at));
  return { expires, termEnds, remaining: expires - Date.parse(serverNow) };
}

function validJob(job: CatalogJob) {
  return !!job && isReportId(job.id)
    && ['queued', 'running', 'ready', 'failed', 'approved', 'discarded'].includes(job.status)
    && ['manual', 'scheduled'].includes(job.origin) && time(job.created_at)
    && (job.finished_at === null ? job.status !== 'ready' : time(job.finished_at))
    && (job.review_expires_at == null || time(job.review_expires_at))
    && count(job.source_errors) && count(job.quarantined) && !!job.counts
    && [...PREVIEW_KINDS, 'unchanged' as const].every(k => count(job.counts[k]));
}

function readDashboard(data: unknown): CatalogDashboard {
  if (!record(data) || !Array.isArray(data.universities) || !Array.isArray(data.terms)
    || (data.server_now !== undefined && !time(data.server_now))
    || (data.last_worker_at !== null && !time(data.last_worker_at))) invalid();
  const { universities, terms } = data as CatalogDashboard;
  if (!universities.every(s => s && label(s.code) && label(s.name) && label(s.timezone))) invalid();
  for (const school of universities) {
    try { new Intl.DateTimeFormat('en-CA', { timeZone: school.timezone }); } catch { invalid(); }
  }
  const codes = new Set(universities.map(s => s.code));
  const seen = new Set<string>();
  if (codes.size !== universities.length) invalid();
  for (const t of terms) {
    if (!t || (t.editable_id != null && !isReportId(t.editable_id)) || !codes.has(t.university) || !label(t.code) || !label(t.display_name)
      || !validYear(t.year) || !SEASONS.includes(t.season) || !date(t.starts_on) || !date(t.ends_on)
      || t.ends_on <= t.starts_on || !['current', 'upcoming', 'past'].includes(t.status)
      || typeof t.refresh_enabled !== 'boolean' || !count(t.offering_count)
      || (t.term_ends_at !== undefined && !time(t.term_ends_at))
      || (t.next_refresh_at !== null && !time(t.next_refresh_at)) || (t.job !== null && !validJob(t.job))) invalid();
    const key = t.university + ':' + t.code;
    if (seen.has(key) || (t.job && seen.has(t.job.id))) invalid();
    seen.add(key);
    if (t.job) seen.add(t.job.id);
  }
  return data as CatalogDashboard;
}

function payload(action: CatalogAction) {
  if (action.type === 'dashboard') return {};
  if (action.type === 'add_term' || action.type === 'edit_term') {
    const { university, year, season, starts_on, ends_on, refresh_enabled } = action.semester;
    if (!label(university) || !validYear(year) || !SEASONS.includes(season) || !date(starts_on) || !date(ends_on)
      || !starts_on.startsWith(String(year)) || !ends_on.startsWith(String(year))
      || ends_on <= starts_on || typeof refresh_enabled !== 'boolean') invalid();
    const semester = { university, year, season, starts_on, ends_on, refresh_enabled };
    if (action.type === 'add_term') return semester;
    const original = action.original;
    if (!isReportId(original.editable_id) || original.university !== university || original.offering_count
        || fetching(original.job) || original.job?.status === 'ready') invalid();
    return { ...semester, id: original.editable_id, term_code: original.code,
      expected_start: original.starts_on, expected_end: original.ends_on, expected_refresh: original.refresh_enabled };
  }
  const { university, code: term_code, status, job } = action.term;
  if (!label(university) || !label(term_code) || (status !== 'current' && status !== 'upcoming')) invalid();
  if (action.type === 'set_refresh' && typeof action.enabled === 'boolean') return { university, term_code, enabled: action.enabled };
  if (action.type === 'fetch' && !fetching(job) && job?.status !== 'ready') return { university, term_code };
  if (!job || !validJob(job)) invalid();
  if (action.type === 'discard' && (fetching(job) || job.status === 'ready')) return { job_id: job.id };
  if (action.type === 'approve' && job.status === 'ready'
    && (!hasGaps(job) || action.acknowledgeGaps === true)) return { job_id: job.id, allow_gaps: hasGaps(job) };
  return invalid();
}

export async function catalogAction(userId: string, action: CatalogAction) {
  const data = await moderationRpc(userId, 'admin_course_catalog', { p_action: action.type, p_payload: payload(action) });
  return readDashboard(data);
}

function validOffering(row: Offering, side: 'before' | 'after') {
  return !!row && label(row.title) && label(row.status) && (row.units === null || Number.isFinite(row.units))
    && (row.delivery_mode === null || label(row.delivery_mode))
    // Existing CLI imports predate the worker's per-offering staging cap.
    && Array.isArray(row.section_codes) && (side === 'before' || row.section_codes.length <= 100)
    && row.section_codes.every(label);
}

export async function previewCatalog(userId: string, job: CatalogJob, kind: PreviewKind, offset: number): Promise<PreviewRow[]> {
  if (!validJob(job) || job.status !== 'ready' || !PREVIEW_KINDS.includes(kind)
    || !count(offset) || offset % PAGE_SIZE || offset >= job.counts[kind]) invalid();
  const data = await moderationRpc(userId, 'admin_course_catalog', {
    p_action: 'preview', p_payload: { job_id: job.id, kind, offset },
  });
  if (!record(data) || data.job_id !== job.id || data.kind !== kind || data.offset !== offset
    || data.total !== job.counts[kind] || !Array.isArray(data.rows)
    || data.rows.length !== Math.min(PAGE_SIZE, data.total - offset)) invalid();
  return data.rows.map(row => {
    if (!row || !label(row.code) || (row.campus_slug !== null && !label(row.campus_slug))
      || !(kind === 'added' ? row.before === null : validOffering(row.before, 'before'))
      || !(kind === 'missing' ? row.after === null : validOffering(row.after, 'after'))) invalid();
    return { code: row.code, campus_slug: row.campus_slug, before: row.before, after: row.after };
  });
}
