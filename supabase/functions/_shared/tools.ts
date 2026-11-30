// supabase/functions/_shared/tools.ts — Authorized Read-Only Tools for All 8 Agents (Phases 4, 5 & 7)
// Every query is strictly scoped to auth.schoolId (and auth.allowedClasses / auth.allowedStudentId).
// Zero student PII (no Aadhaar, phone, email, address) is ever returned to Gemini.

import type { AuthContext } from './auth.ts';
import type { AgentId } from './orchestrator.ts';

export interface TimetableRow {
  cls: string;
  day_of_week: number;
  period: number;
  subject: string;
  teacher: string;
}

export interface TimetableConflict {
  day_of_week: number;
  period: number;
  teacher: string;
  classes: string[];
}

export function detectTimetableConflicts(rows: TimetableRow[]): TimetableConflict[] {
  const bySlot = new Map<string, { day: number; period: number; teacher: string; classes: Set<string> }>();
  for (const r of rows || []) {
    const teacher = String(r.teacher || '').trim();
    if (!teacher) continue;
    const key = `${r.day_of_week}|${r.period}|${teacher.toLowerCase()}`;
    let entry = bySlot.get(key);
    if (!entry) {
      entry = { day: r.day_of_week, period: r.period, teacher, classes: new Set() };
      bySlot.set(key, entry);
    }
    entry.classes.add(String(r.cls || ''));
  }
  const conflicts: TimetableConflict[] = [];
  for (const v of bySlot.values()) {
    if (v.classes.size > 1) {
      conflicts.push({
        day_of_week: v.day,
        period: v.period,
        teacher: v.teacher,
        classes: [...v.classes].sort(),
      });
    }
  }
  return conflicts;
}

export interface ProposedAction {
  action_type: 'create_notice' | 'assign_homework' | 'create_task' | 'draft_fee_reminder';
  target_table: 'ss_notices' | 'ss_homework' | 'ss_ai_tasks' | 'none';
  preview_summary: string;
  payload: Record<string, unknown>;
}

const ALLOWED_ACTION_MAP: Record<string, ProposedAction['target_table']> = {
  create_notice: 'ss_notices',
  assign_homework: 'ss_homework',
  create_task: 'ss_ai_tasks',
  draft_fee_reminder: 'none',
};

export function extractProposedAction(aiText: string): { cleanText: string; proposal: ProposedAction | null } {
  const raw = String(aiText || '');
  const fenceRe = /```(?:json)?\s*\[PROPOSE_ACTION\]([\s\S]*?)\[\/PROPOSE_ACTION\]\s*```|\[PROPOSE_ACTION\]([\s\S]*?)(?:\[\/PROPOSE_ACTION\]|$)/i;
  const m = fenceRe.exec(raw);
  if (!m) return { cleanText: raw.trim(), proposal: null };
  const cleanText = raw.replace(m[0], '').trim();
  const jsonCandidate = (m[1] || m[2] || '').trim().replace(/^```(?:json)?|```$/gi, '').trim();
  try {
    let parsed;
    try {
      parsed = JSON.parse(jsonCandidate);
    } catch {
      // Handle literal unescaped newlines inside JSON string values
      const sanitizedJson = jsonCandidate.replace(/"((?:\\.|[^"\\])*)"/g, (match) =>
        match.replace(/\r?\n/g, '\\n')
      );
      parsed = JSON.parse(sanitizedJson);
    }
    const type = String(parsed.action_type || '') as ProposedAction['action_type'];
    if (!ALLOWED_ACTION_MAP[type]) return { cleanText, proposal: null };
    const summary = String(parsed.preview_summary || '').trim().slice(0, 300);
    if (!summary) return { cleanText, proposal: null };
    return {
      cleanText,
      proposal: {
        action_type: type,
        target_table: ALLOWED_ACTION_MAP[type],
        preview_summary: summary,
        payload: (parsed.payload && typeof parsed.payload === 'object') ? parsed.payload : {},
      },
    };
  } catch {
    return { cleanText, proposal: null };
  }
}

// deno-lint-ignore no-explicit-any
export async function fetchAuthorizedContext(admin: any, auth: AuthContext, agent: AgentId): Promise<string> {
  const sid = auth.schoolId;

  // Parent AI: STRICT single-child isolation (never queries other students)
  if (auth.role === 'parent' || agent === 'parent') {
    if (auth.role === 'parent' && !auth.allowedStudentId) return 'No authorized child linked.';
    if (auth.allowedStudentId) {
      const [stuR, attR, feeR, mkR, hwR, ntR] = await Promise.all([
        admin.from('ss_students').select('cls, status').eq('id', auth.allowedStudentId).eq('school_id', sid).maybeSingle(),
        admin.from('ss_attendance').select('status').eq('student_id', auth.allowedStudentId).eq('school_id', sid).limit(90),
        admin.from('ss_fee_records').select('month, fee_type, amount, status').eq('student_id', auth.allowedStudentId).eq('school_id', sid),
        admin.from('ss_marks').select('marks, exam_id').eq('student_id', auth.allowedStudentId).eq('school_id', sid).limit(30),
        admin.from('ss_homework').select('cls, subject, title, due').eq('school_id', sid).order('due', { ascending: false }).limit(10),
        admin.from('ss_notices').select('title, notice_date').eq('school_id', sid).order('notice_date', { ascending: false }).limit(5),
      ]);
      const cls = stuR.data?.cls || '';
      const att = attR.data || [];
      const pres = att.filter((a: { status: string }) => a.status === 'Present').length;
      const fees = feeR.data || [];
      const pend = fees.filter((f: { status: string }) => f.status !== 'Collected').reduce((s: number, f: { amount: number }) => s + Number(f.amount || 0), 0);
      const clsHw = (hwR.data || []).filter((h: { cls: string }) => !cls || h.cls === cls).slice(0, 5);
      return JSON.stringify({
        scope: 'single_authorized_child',
        class: cls,
        attendance_days_marked: att.length,
        attendance_present_days: pres,
        pending_fee_inr: pend,
        marks_recorded_count: (mkR.data || []).length,
        recent_homework: clsHw,
        recent_notices: ntR.data || [],
      });
    }
  }

  // Principal AI: Executive school-wide snapshot
  if (agent === 'principal') {
    const today = new Date().toISOString().slice(0, 10);
    const [stuR, attR, feeR, admR, apprR, ntR] = await Promise.all([
      admin.from('ss_students').select('id, cls, status').eq('school_id', sid),
      admin.from('ss_attendance').select('status, cls').eq('school_id', sid).eq('att_date', today),
      admin.from('ss_fee_records').select('amount, status').eq('school_id', sid),
      admin.from('ss_admission_requests').select('id').eq('school_id', sid).eq('status', 'Pending'),
      admin.from('ss_ai_action_approvals').select('id').eq('school_id', sid).eq('status', 'pending'),
      admin.from('ss_notices').select('title, notice_date').eq('school_id', sid).order('notice_date', { ascending: false }).limit(5),
    ]);
    const stus = (stuR.data || []).filter((s: { status: string }) => s.status !== 'Cancelled');
    const att = attR.data || [];
    const pres = att.filter((a: { status: string }) => a.status === 'Present').length;
    const fees = feeR.data || [];
    const collected = fees.filter((f: { status: string }) => f.status === 'Collected').reduce((s: number, f: { amount: number }) => s + Number(f.amount || 0), 0);
    const pending = fees.filter((f: { status: string }) => f.status !== 'Collected').reduce((s: number, f: { amount: number }) => s + Number(f.amount || 0), 0);
    return JSON.stringify({
      date: today,
      enrolled_students: stus.length,
      today_attendance_marked: att.length,
      today_present: pres,
      fees_collected_inr: collected,
      fees_pending_inr: pending,
      pending_admissions: (admR.data || []).length,
      pending_ai_approvals: (apprR.data || []).length,
      recent_notices: ntR.data || [],
    });
  }

  // Teacher & Academic AI: Class-scoped exams, marks & homework (zero student PII)
  if (agent === 'teacher' || agent === 'academic') {
    const [exR, mkR, hwR, clsR] = await Promise.all([
      admin.from('ss_exams').select('id, name, cls, subject, total, deleted').eq('school_id', sid),
      admin.from('ss_marks').select('exam_id, marks').eq('school_id', sid).limit(500),
      admin.from('ss_homework').select('cls, subject, title, due').eq('school_id', sid).order('due', { ascending: false }).limit(15),
      admin.from('ss_classes').select('cls').eq('school_id', sid),
    ]);
    const allowedCls = auth.allowedClasses;
    const exams = (exR.data || []).filter((e: { deleted?: boolean; cls: string }) => !e.deleted && (!allowedCls || allowedCls.includes(e.cls)));
    const exMap = new Map<string, { subject: string; cls: string; total: number }>();
    exams.forEach((e: { id: string; subject: string; cls: string; total: number }) => exMap.set(e.id, { subject: e.subject, cls: e.cls, total: Number(e.total) || 100 }));
    const subjStats: Record<string, { count: number; sumPct: number; below40: number }> = {};
    for (const m of (mkR.data || []) as { exam_id: string; marks: number }[]) {
      const ex = exMap.get(m.exam_id);
      if (!ex) continue;
      const pct = (Number(m.marks || 0) / ex.total) * 100;
      const k = `${ex.cls} - ${ex.subject}`;
      if (!subjStats[k]) subjStats[k] = { count: 0, sumPct: 0, below40: 0 };
      subjStats[k].count++;
      subjStats[k].sumPct += pct;
      if (pct < 40) subjStats[k].below40++;
    }
    const analytics = Object.entries(subjStats).map(([k, v]) => ({
      class_subject: k,
      entries: v.count,
      avg_pct: Math.round((v.sumPct / v.count) * 10) / 10,
      below_40_count: v.below40,
    }));
    return JSON.stringify({
      classes: allowedCls || (clsR.data || []).map((c: { cls: string }) => c.cls),
      active_exams: exams.length,
      subject_analytics: analytics,
      recent_homework: (hwR.data || []).filter((h: { cls: string }) => !allowedCls || allowedCls.includes(h.cls)).slice(0, 8),
    });
  }

  // Finance AI: Fee structure, collection & pending breakdown (zero student names/phones)
  if (agent === 'finance') {
    const [feeR, structR] = await Promise.all([
      admin.from('ss_fee_records').select('cls, month, fee_type, amount, status').eq('school_id', sid),
      admin.from('ss_fee_structure').select('cls, fee_type, amount').eq('school_id', sid).limit(60),
    ]);
    const byClass: Record<string, { collected: number; pending: number }> = {};
    let totalCol = 0, totalPend = 0;
    for (const f of (feeR.data || []) as { cls: string; amount: number; status: string }[]) {
      const amt = Number(f.amount || 0);
      const c = f.cls || 'Other';
      if (!byClass[c]) byClass[c] = { collected: 0, pending: 0 };
      if (f.status === 'Collected') { totalCol += amt; byClass[c].collected += amt; }
      else { totalPend += amt; byClass[c].pending += amt; }
    }
    return JSON.stringify({
      total_collected_inr: totalCol,
      total_pending_inr: totalPend,
      class_breakdown: byClass,
      fee_structure_entries: (structR.data || []).length,
    });
  }

  // Timetable AI: Weekly slots + automatic conflict detection
  if (agent === 'timetable') {
    const [ttR, tchrR] = await Promise.all([
      admin.from('ss_timetable').select('cls, day_of_week, period, subject, teacher').eq('school_id', sid),
      admin.from('ss_teachers').select('name, subject, classes').eq('school_id', sid),
    ]);
    const rows = (ttR.data || []) as TimetableRow[];
    const conflicts = detectTimetableConflicts(rows);
    return JSON.stringify({
      total_periods_scheduled: rows.length,
      conflicts_detected: conflicts,
      teachers_count: (tchrR.data || []).length,
      sample_slots: rows.slice(0, 20),
    });
  }

  // Admission AI
  if (agent === 'admission') {
    const { data: reqs } = await admin.from('ss_admission_requests').select('cls, status, created_at').eq('school_id', sid);
    const counts = { Pending: 0, Approved: 0, Rejected: 0 };
    for (const r of (reqs || []) as { status: string }[]) {
      if (r.status === 'Pending') counts.Pending++;
      else if (r.status === 'Approved') counts.Approved++;
      else counts.Rejected++;
    }
    return JSON.stringify({
      admission_counts: counts,
      standard_bihar_checklist: ['Birth Certificate', 'Previous School TC (Class 2+)', '2 Passport Photos', 'Parent ID Proof', 'Previous Marksheet'],
    });
  }

  // Operations AI
  const [ntR, holR, tkR] = await Promise.all([
    admin.from('ss_notices').select('title, notice_date').eq('school_id', sid).order('notice_date', { ascending: false }).limit(8),
    admin.from('ss_holidays').select('holiday_date, reason, cls').eq('school_id', sid).order('holiday_date', { ascending: false }).limit(8),
    admin.from('ss_ai_tasks').select('title, priority, status, due_date').eq('school_id', sid).eq('status', 'open').limit(10),
  ]);
  return JSON.stringify({
    recent_notices: ntR.data || [],
    holidays: holR.data || [],
    open_tasks: tkR.data || [],
  });
}
