import { moderationRpc } from './moderation';
import { isReportId } from './safetyReports';

export type Correction = 'remove_warning' | 'remove_suspension';
export type StudentAction = {
  id: string; kind: 'warn' | 'suspend_7_days'; reason: string; created_at: string; can_lift: boolean;
};
export const pageSize = 20;

function valid(item: StudentAction) {
  return item && isReportId(item.id) && (item.kind === 'warn' || item.kind === 'suspend_7_days')
    && typeof item.reason === 'string' && typeof item.can_lift === 'boolean'
    && (item.kind === 'warn' || item.can_lift)
    && typeof item.created_at === 'string' && Number.isFinite(Date.parse(item.created_at));
}

export async function listStudentActions(userId: string, studentId: string, before?: StudentAction) {
  if (!isReportId(studentId) || studentId === userId || (before && !valid(before))) throw Error('Invalid student action.');
  const rows = await moderationRpc(userId, 'list_student_corrections', {
    p_profile_id: studentId, p_before_created_at: before?.created_at ?? null, p_before_id: before?.id ?? null,
  });
  if (!Array.isArray(rows) || rows.length > pageSize || !rows.every(valid)
    || new Set(rows.map(item => item.id)).size !== rows.length) throw Error('Invalid student history.');
  return rows as StudentAction[];
}

export async function correctStudentAction(userId: string, target: { studentId: string } | { reportId: string }, actionId: string, correction: Correction) {
  const student = 'studentId' in target;
  const id = student ? target.studentId : target.reportId;
  if (!isReportId(id) || id === userId || !isReportId(actionId)
    || !['remove_warning', 'remove_suspension'].includes(correction)) throw Error('Invalid correction.');
  const result = await moderationRpc(userId, student ? 'correct_student_action' : 'correct_report_action', {
    [student ? 'p_profile_id' : 'p_report_id']: id, p_action_id: actionId, p_correction: correction,
  });
  if (result !== true) throw Error('Correction not confirmed.');
}
