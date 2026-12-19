import { decisionValidation, moderationRpc } from './moderation';
import { normalizeEnforcement, readEnforcementReceipt } from './moderationEnforcement';
import type { EnforcementAttempt, EnforcementKind } from './moderationEnforcement';
import { createModerationEnforcement } from './moderationEnforcementDraft';
import { env } from './env';
import { isReportId } from './safetyReports';

export const DIRECT_TARGETS = ['student', 'request', 'course_review'] as const;
export type DirectTarget = typeof DIRECT_TARGETS[number];
export const isDirectTarget = (value: unknown): value is DirectTarget => DIRECT_TARGETS.some(item => item === value);
export const directChoices = (target: DirectTarget): EnforcementKind[] => [
  ...(target === 'request' ? ['remove_request' as const] : target === 'course_review' ? ['remove_review' as const] : []),
  'warn', 'suspend_7_days',
];
type Standing = { warningCount: number; suspendedUntil: string | null };
export type StudentSummary = Standing & { profileId: string; displayName: string; major: string | null; isDiscoverable: boolean };
export type DirectContext = Standing & {
  label: string; updatedAt: string; evidence: { label: string; value: string }[];
  student?: { avatarPath: string | null; isDiscoverable: boolean; isSfuVerified: boolean };
};
const fields: Record<DirectTarget, [string, string][]> = {
  student: [['major', 'Major'], ['year_of_study', 'Year of study'], ['campus', 'Campus'],
    ['interests', 'Interests'], ['instagram', 'Instagram'], ['linkedin', 'LinkedIn']],
  request: [['title', 'Request'], ['description', 'Description'], ['category', 'Type'], ['points', 'Points'], ['status', 'Status']],
  course_review: [['course_code', 'Course'], ['term_name', 'Term'], ['difficulty', 'Difficulty / 5'], ['workload', 'Workload / 5'], ['grade', 'Grade'], ['comment', 'Review'], ['tips', 'Study tips'], ['instructor', 'Instructor']],
};
const date = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
function invalid(): never { throw Object.assign(new Error('Admin action unavailable.'), { code: 'CC_MOD_RESPONSE' }); }
function standing(value: Record<string, unknown>): Standing {
  if (!Number.isSafeInteger(value.warning_count) || Number(value.warning_count) < 0
    || (value.suspended_until !== null && !date(value.suspended_until))) invalid();
  return { warningCount: Number(value.warning_count), suspendedUntil: value.suspended_until };
}

export const STUDENT_PAGE_SIZE = 20;
// Older profiles can contain only non-breaking spaces. Keep the student
// reviewable even while the server is still returning the original label.
const studentName = (name: string) => name.trim() || 'Unnamed student';
export async function listAdminStudents(userId: string, search: string, after: string | null = null): Promise<StudentSummary[]> {
  if (typeof search !== 'string' || Array.from(search).length > 80 || (after !== null && !isReportId(after))) invalid();
  const data = await moderationRpc(userId, 'list_admin_student_profiles', { p_search: search.trim(), p_after_id: after });
  if (!Array.isArray(data) || data.length > STUDENT_PAGE_SIZE) invalid();
  let previous = after ?? '';
  return data.map(row => {
    if (!row || !isReportId(row.profile_id) || row.profile_id <= previous || row.profile_id === userId
      || typeof row.display_name !== 'string' || typeof row.is_discoverable !== 'boolean'
      || (row.major !== null && typeof row.major !== 'string')) invalid();
    previous = row.profile_id;
    return { profileId: row.profile_id, displayName: studentName(row.display_name), major: row.major,
      isDiscoverable: row.is_discoverable, ...standing(row) };
  });
}

export async function getDirectContext(userId: string, target: DirectTarget, id: string): Promise<DirectContext> {
  if (!isDirectTarget(target) || !isReportId(id)) invalid();
  const profileId = id.toLowerCase();
  const data = target === 'student'
    ? await moderationRpc(userId, 'get_admin_student_profile', { p_profile_id: profileId })
    : await moderationRpc(userId, 'get_direct_moderation_context', { p_target_type: target, p_target_id: id });
  if (!data || typeof data !== 'object') invalid();
  const value = data as Record<string, unknown>;
  if (typeof value.label !== 'string' || !date(value.updated_at)
    || !value.evidence || typeof value.evidence !== 'object' || Array.isArray(value.evidence)) invalid();
  const evidence = value.evidence as Record<string, unknown>;
  let student: DirectContext['student'];
  if (target === 'student') {
    const path = value.avatar_path;
    if (profileId === userId.toLowerCase() || value.label !== evidence.display_name
      || typeof value.is_discoverable !== 'boolean' || typeof value.is_sfu_verified !== 'boolean'
      || (path !== null && (typeof path !== 'string' || !path.startsWith(profileId + '/')))) invalid();
    student = { avatarPath: path, isDiscoverable: value.is_discoverable, isSfuVerified: value.is_sfu_verified };
  }
  return { label: student ? studentName(value.label) : value.label, updatedAt: value.updated_at, ...standing(value), student,
    evidence: fields[target].flatMap(([key, label]) => typeof evidence[key] === 'string' || typeof evidence[key] === 'number'
      ? [{ label, value: String(evidence[key]) }] : []) };
}
export async function takeDirectAction(userId: string, target: DirectTarget, input: EnforcementAttempt) {
  const value = normalizeEnforcement(input);
  if (!isDirectTarget(target) || !directChoices(target).includes(value.kind) || !date(value.reviewUpdatedAt) || decisionValidation(value.reason)) invalid();
  const data = await moderationRpc(userId, 'take_direct_moderation_action', { p_target_type: target, p_target_id: value.reportId,
    p_operation_id: value.operationId, p_kind: value.kind, p_reason: value.reason, p_updated_at: value.reviewUpdatedAt,
    // Use the count saved with the confirmation, including on retry after a restart.
    ...(value.kind === 'warn' ? { p_expected_warning_count: value.expectedVersion } : {}) });
  return readEnforcementReceipt(data, value.kind);
}
export function createDirectAction(userId: string, target: DirectTarget, id: string) {
  if (!isDirectTarget(target)) invalid();
  return createModerationEnforcement(userId, id, { namespace: `${env.supabaseUrl}/direct/${target}`,
    send: (actor, attempt) => takeDirectAction(actor, target, attempt) });
}
