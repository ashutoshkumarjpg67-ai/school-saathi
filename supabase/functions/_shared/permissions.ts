// supabase/functions/_shared/permissions.ts — Per-task automation permissions (CORE.md layer 5)
// Tables: ss_ai_automation_settings + ss_ai_automation_global (SQL 65).
// Default for every task is 'ask'. The global kill switch (paused=true) stops
// every scheduled automation run for the school.
//
// SCOPE NOTE: these settings govern SCHEDULED automation runs only (Phase 2).
// Chat writes always stage an approval (Ask) — the human-in-the-loop promise
// of the AI Command Center. A task set to 'always_allow' never makes a chat
// write execute without approval; it only lets the scheduled runner execute
// that task's drafts without a human in the loop.

export type TaskPermission = 'ask' | 'always_allow' | 'not_allow';

export const TASK_KEYS = [
  'principal_briefing',
  'finance_reminder',
  'absence_alert',
  'homework_notice',
  'admission_followup',
  'holiday_notice',
  'academic_report',
  'timetable_conflict',
] as const;
export type TaskKey = (typeof TASK_KEYS)[number];

export const TASK_LABELS: Record<TaskKey, { en: string; hi: string }> = {
  principal_briefing: { en: 'Principal daily briefing', hi: 'प्रिंसिपल दैनिक ब्रीफिंग' },
  finance_reminder: { en: 'Fee reminder drafts', hi: 'फीस रिमाइंडर ड्राफ्ट' },
  absence_alert: { en: 'Absence alerts', hi: 'अनुपस्थिति अलर्ट' },
  homework_notice: { en: 'Homework notices', hi: 'होमवर्क नोटिस' },
  admission_followup: { en: 'Admission follow-ups', hi: 'एडमिशन फॉलो-अप' },
  holiday_notice: { en: 'Holiday notices', hi: 'छुट्टी नोटिस' },
  academic_report: { en: 'Academic reports', hi: 'शैक्षणिक रिपोर्ट' },
  timetable_conflict: { en: 'Timetable conflict checks', hi: 'टाइमटेबल टकराव जाँच' },
};

const VALID_PERMISSIONS: TaskPermission[] = ['ask', 'always_allow', 'not_allow'];

export async function getTaskPermission(admin: any, schoolId: string, taskKey: string): Promise<TaskPermission> {
  const { data } = await admin.from('ss_ai_automation_settings')
    .select('permission')
    .eq('school_id', schoolId)
    .eq('task_key', taskKey)
    .maybeSingle();
  const p = String((data as { permission?: string } | null)?.permission || 'ask');
  return (VALID_PERMISSIONS.includes(p as TaskPermission) ? p : 'ask') as TaskPermission;
}

export async function listTaskPermissions(admin: any, schoolId: string): Promise<Record<string, TaskPermission>> {
  const out: Record<string, TaskPermission> = {};
  for (const k of TASK_KEYS) out[k] = 'ask';
  const { data } = await admin.from('ss_ai_automation_settings')
    .select('task_key, permission')
    .eq('school_id', schoolId);
  for (const row of (data || []) as Array<{ task_key: string; permission: string }>) {
    if ((TASK_KEYS as readonly string[]).includes(row.task_key) && VALID_PERMISSIONS.includes(row.permission as TaskPermission)) {
      out[row.task_key] = row.permission as TaskPermission;
    }
  }
  return out;
}

export async function setTaskPermission(admin: any, schoolId: string, taskKey: string, permission: string): Promise<boolean> {
  if (!(TASK_KEYS as readonly string[]).includes(taskKey)) return false;
  if (!VALID_PERMISSIONS.includes(permission as TaskPermission)) return false;
  const { error } = await admin.from('ss_ai_automation_settings').upsert({
    school_id: schoolId,
    task_key: taskKey,
    permission,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'school_id,task_key' });
  return !error;
}

export async function isAutomationPaused(admin: any, schoolId: string): Promise<boolean> {
  const { data } = await admin.from('ss_ai_automation_global')
    .select('paused')
    .eq('school_id', schoolId)
    .maybeSingle();
  return Boolean((data as { paused?: boolean } | null)?.paused);
}

export async function setAutomationPaused(admin: any, schoolId: string, paused: boolean, pausedBy = ''): Promise<boolean> {
  const { error } = await admin.from('ss_ai_automation_global').upsert({
    school_id: schoolId,
    paused,
    paused_at: paused ? new Date().toISOString() : null,
    paused_by: pausedBy || null,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'school_id' });
  return !error;
}
