// supabase/functions/_shared/tools.ts — Authorized Read-Only Tools for All 8 Agents (Phases 4, 5 & 7)
// Every query is strictly scoped to auth.schoolId (and auth.allowedClasses / auth.allowedStudentId).
// Zero student PII (no Aadhaar, phone, email, address) is ever returned to Gemini.

import type { AuthContext } from './auth.ts';
import type { AgentId } from './orchestrator.ts';
import { istToday } from './orchestrator.ts';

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
    const today = istToday().iso;
    const [stuR, attR, feeR, admR, apprR, ntR] = await Promise.all([
      admin.from('ss_students').select('id, cls, status').eq('school_id', sid),
      admin.from('ss_attendance').select('status, cls').eq('school_id', sid).eq('att_date', today),
      admin.from('ss_fee_records').select('amount, status, record_date').eq('school_id', sid),
      admin.from('ss_admission_requests').select('id').eq('school_id', sid).eq('status', 'Pending'),
      admin.from('ss_ai_action_approvals').select('id').eq('school_id', sid).eq('status', 'pending'),
      admin.from('ss_notices').select('title, notice_date').eq('school_id', sid).order('notice_date', { ascending: false }).limit(5),
    ]);
    const stus = (stuR.data || []).filter((s: { status: string }) => s.status !== 'Cancelled');
    const att = attR.data || [];
    const pres = att.filter((a: { status: string }) => a.status === 'Present').length;
    const fees = feeR.data || [];
    const collected = fees.filter((f: { status: string }) => f.status === 'Collected').reduce((s: number, f: { amount: number }) => s + Number(f.amount || 0), 0);
    const todayCollected = fees.filter((f: { status: string; record_date?: string }) => f.status === 'Collected' && String(f.record_date || '').slice(0, 10) === today).reduce((s: number, f: { amount: number }) => s + Number(f.amount || 0), 0);
    const pending = fees.filter((f: { status: string }) => f.status !== 'Collected').reduce((s: number, f: { amount: number }) => s + Number(f.amount || 0), 0);
    return JSON.stringify({
      date: today,
      enrolled_students: stus.length,
      today_attendance_marked: att.length,
      today_present: pres,
      today_fees_collected_inr: todayCollected,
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
    const today = istToday().iso;
    const [feeR, structR, stuR] = await Promise.all([
      admin.from('ss_fee_records').select('cls, month, fee_type, amount, status, record_date').eq('school_id', sid),
      admin.from('ss_fee_structure').select('cls, fee_type, amount').eq('school_id', sid).limit(60),
      admin.from('ss_students').select('id, status').eq('school_id', sid),
    ]);
    const byClass: Record<string, { collected: number; pending: number }> = {};
    let totalCol = 0, totalPend = 0, todayCol = 0;
    for (const f of (feeR.data || []) as { cls: string; amount: number; status: string; record_date?: string }[]) {
      const amt = Number(f.amount || 0);
      const c = f.cls || 'Other';
      if (!byClass[c]) byClass[c] = { collected: 0, pending: 0 };
      if (f.status === 'Collected') {
        totalCol += amt;
        byClass[c].collected += amt;
        if (String(f.record_date || '').slice(0, 10) === today) todayCol += amt;
      } else {
        totalPend += amt;
        byClass[c].pending += amt;
      }
    }
    const enrolled = (stuR.data || []).filter((s: { status: string }) => s.status !== 'Cancelled').length;
    return JSON.stringify({
      date_ist: today,
      enrolled_students: enrolled,
      today_collected_inr: todayCol,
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

// ---------------------------------------------------------------------------
// CORE — Tools registry (CORE.md layer 2). The model acts ONLY through these
// tools; it never writes SQL, never calls Supabase directly, and never
// performs a write outside a tool call. Every tool declares a JSON schema,
// the roles allowed to use it, and its kind. READ tools auto-run (scoped);
// WRITE tools stage an approval in chat (Ask) — direct execution happens
// only via the automation runner with an Always Allow permission (Phase 2)
// or after a human approves (ai-approve-action). NO delete tools exist.
// ---------------------------------------------------------------------------

export type ToolKind = 'read' | 'write';

export interface ToolParameterSchema {
  type: 'string' | 'number' | 'integer' | 'array' | 'object' | 'boolean';
  description?: string;
  enum?: string[];
  maxLength?: number;
  items?: Record<string, unknown>;
  properties?: Record<string, ToolParameterSchema>;
  required?: string[];
}

export interface ToolDef {
  name: string;
  description: string;
  kind: ToolKind;
  roles: string[];
  parameters: { type: 'object'; properties: Record<string, ToolParameterSchema>; required?: string[] };
  actionType?: ProposedAction['action_type'] | 'mark_attendance' | 'add_student' | 'record_fee_payment' | 'create_exam';
  targetTable?: string;
}

const S = (description: string, extra?: Partial<ToolParameterSchema>): ToolParameterSchema => ({ type: 'string', description, ...extra });
const N = (description: string): ToolParameterSchema => ({ type: 'number', description });

export const TOOL_REGISTRY: ToolDef[] = [
  {
    name: 'getDashboardSummary', kind: 'read', roles: ['school', 'principal', 'accountant', 'staff', 'teacher'],
    description: 'School-wide snapshot from the real database: enrolled students, today attendance, fees collected and pending, pending admissions, pending AI approvals. Use for briefings and "today\'s summary" questions. Never invent numbers.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'listStudents', kind: 'read', roles: ['school', 'principal', 'teacher', 'accountant', 'staff'],
    description: 'List students (name, class, roll, status, guardian name). No Aadhaar, phone, email, address or date of birth is ever returned.',
    parameters: { type: 'object', properties: { cls: S('Class section, e.g. 8th-A'), limit: { type: 'integer', description: 'Max rows (default 20, max 50)' } } },
  },
  {
    name: 'searchStudent', kind: 'read', roles: ['school', 'principal', 'teacher', 'parent'],
    description: 'Search students by name (partial match). Parents can only find their own linked child.',
    parameters: { type: 'object', properties: { query: S('Name or part of a name', { maxLength: 80 }) }, required: ['query'] },
  },
  {
    name: 'getStudentProfile', kind: 'read', roles: ['school', 'principal', 'teacher', 'parent'],
    description: 'One student: class, roll, status, guardian, admission number, session, fee pending total, attendance present/marked days. Parents see only their own child.',
    parameters: { type: 'object', properties: { studentId: S('Student uuid', { maxLength: 40 }) }, required: ['studentId'] },
  },
  {
    name: 'getFeeDues', kind: 'read', roles: ['school', 'principal', 'accountant', 'teacher', 'parent'],
    description: 'Pending (not Collected) fee records: student, class, month, fee type, amount. Filter by class or one student.',
    parameters: { type: 'object', properties: { cls: S('Class section, e.g. 8th-A'), studentId: S('Student uuid', { maxLength: 40 }) } },
  },
  {
    name: 'getFeeSummary', kind: 'read', roles: ['school', 'principal', 'accountant'],
    description: 'Fee totals: total collected, total pending, breakdown by class, fee-structure entries. Amounts come from the database only.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'getAttendance', kind: 'read', roles: ['school', 'principal', 'teacher', 'parent'],
    description: 'Attendance for one date (and optionally one class): marked count, present/absent/late counts, student names. Parents see only their own child.',
    parameters: { type: 'object', properties: { date: S('Date YYYY-MM-DD (IST)', { maxLength: 10 }), cls: S('Class section, e.g. 8th-A') }, required: ['date'] },
  },
  {
    name: 'getNotices', kind: 'read', roles: ['school', 'principal', 'accountant', 'staff', 'teacher', 'parent'],
    description: 'Recent school notices (title, date), newest first.',
    parameters: { type: 'object', properties: { limit: { type: 'integer', description: 'Max rows (default 8, max 20)' } } },
  },
  {
    name: 'getTimetable', kind: 'read', roles: ['school', 'principal', 'accountant', 'staff', 'teacher', 'parent'],
    description: 'Weekly timetable slots (class, day, period, subject, teacher) plus automatic teacher double-booking conflicts.',
    parameters: { type: 'object', properties: { cls: S('Class section, e.g. 8th-A') } },
  },
  {
    name: 'listExams', kind: 'read', roles: ['school', 'principal', 'teacher', 'parent'],
    description: 'Exams (name, class, subject, date, total marks), newest first.',
    parameters: { type: 'object', properties: { cls: S('Class section, e.g. 8th-A') } },
  },
  {
    name: 'listHomework', kind: 'read', roles: ['school', 'principal', 'accountant', 'staff', 'teacher', 'parent'],
    description: 'Homework (class, subject, title, due date), newest first.',
    parameters: { type: 'object', properties: { cls: S('Class section, e.g. 8th-A') } },
  },
  {
    name: 'markAttendance', kind: 'write', roles: ['school', 'principal', 'teacher'],
    description: 'Mark attendance for one class on one date. Always stages an approval first; nothing is written until a human approves.',
    parameters: {
      type: 'object',
      properties: {
        cls: S('Class section, e.g. 8th-A', { maxLength: 40 }),
        date: S('Date YYYY-MM-DD (IST)', { maxLength: 10 }),
        records: { type: 'array', description: 'One entry per student', items: { type: 'object', properties: { studentId: { type: 'string' }, status: { type: 'string', enum: ['Present', 'Absent', 'Late'] } }, required: ['studentId', 'status'] } },
      },
      required: ['cls', 'date', 'records'],
    },
    actionType: 'mark_attendance', targetTable: 'ss_attendance',
  },
  {
    name: 'addStudent', kind: 'write', roles: ['school', 'principal'],
    description: 'Add a new student (admitted as Active). Always stages an approval first.',
    parameters: {
      type: 'object',
      properties: {
        name: S('Student full name', { maxLength: 120 }),
        cls: S('Class section, e.g. 6th-A', { maxLength: 40 }),
        guardian: S('Guardian name', { maxLength: 120 }),
        phone: S('Parent mobile (digits only)', { maxLength: 15 }),
      },
      required: ['name', 'cls', 'guardian'],
    },
    actionType: 'add_student', targetTable: 'ss_students',
  },
  {
    name: 'recordFeePayment', kind: 'write', roles: ['school', 'principal', 'accountant'],
    description: 'Record a fee payment as Collected for one student. Always stages an approval first.',
    parameters: {
      type: 'object',
      properties: {
        studentId: S('Student uuid', { maxLength: 40 }),
        amount: N('Amount in INR (must be > 0)'),
        month: S('Fee month, e.g. Dec', { maxLength: 10 }),
        feeType: S('Fee type, e.g. Tuition', { maxLength: 40 }),
      },
      required: ['studentId', 'amount', 'month'],
    },
    actionType: 'record_fee_payment', targetTable: 'ss_fee_records',
  },
  {
    name: 'createNotice', kind: 'write', roles: ['school', 'principal'],
    description: 'Create a school notice (title, body, date). Always stages an approval first.',
    parameters: {
      type: 'object',
      properties: {
        title: S('Notice title', { maxLength: 160 }),
        body: S('Notice body (Hindi and/or English)', { maxLength: 3000 }),
        date: S('Notice date YYYY-MM-DD (IST)', { maxLength: 10 }),
      },
      required: ['title', 'body'],
    },
    actionType: 'create_notice', targetTable: 'ss_notices',
  },
  {
    name: 'createHomework', kind: 'write', roles: ['school', 'principal', 'teacher'],
    description: 'Assign homework to a class. Always stages an approval first.',
    parameters: {
      type: 'object',
      properties: {
        cls: S('Class section, e.g. 8th-A', { maxLength: 40 }),
        subject: S('Subject', { maxLength: 80 }),
        title: S('Homework title / task', { maxLength: 240 }),
        due: S('Due date YYYY-MM-DD (IST)', { maxLength: 10 }),
      },
      required: ['cls', 'subject', 'title'],
    },
    actionType: 'assign_homework', targetTable: 'ss_homework',
  },
  {
    name: 'createExam', kind: 'write', roles: ['school', 'principal', 'teacher'],
    description: 'Create an exam for a class. Always stages an approval first.',
    parameters: {
      type: 'object',
      properties: {
        name: S('Exam name, e.g. Unit Test 2', { maxLength: 120 }),
        cls: S('Class section, e.g. 8th-A', { maxLength: 40 }),
        subject: S('Subject', { maxLength: 80 }),
        examDate: S('Exam date YYYY-MM-DD (IST)', { maxLength: 10 }),
        total: N('Total marks (default 100)'),
      },
      required: ['name', 'cls', 'subject'],
    },
    actionType: 'create_exam', targetTable: 'ss_exams',
  },
  {
    name: 'draftFeeReminder', kind: 'write', roles: ['school', 'principal', 'accountant'],
    description: 'Draft a fee-reminder message (text only). Drafts are never sent by the AI — the admin sends them manually. Always stages an approval first.',
    parameters: {
      type: 'object',
      properties: {
        studentId: S('Student uuid (optional — one student)', { maxLength: 40 }),
        cls: S('Class section (optional — whole class)', { maxLength: 40 }),
        body: S('Reminder message text', { maxLength: 3000 }),
      },
      required: ['body'],
    },
    actionType: 'draft_fee_reminder', targetTable: 'none',
  },
];

export function toolsForRole(role: string): ToolDef[] {
  return TOOL_REGISTRY.filter((t) => t.roles.includes(role));
}

export function toolsToFunctionDeclarations(tools: ToolDef[]): Array<Record<string, unknown>> {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
}

export function validateToolCall(def: ToolDef, args: Record<string, unknown>): { ok: boolean; error?: string } {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, error: 'args_not_object' };
  for (const req of def.parameters.required || []) {
    if (args[req] === undefined || args[req] === null || args[req] === '') return { ok: false, error: `missing_required:${req}` };
  }
  for (const [key, schema] of Object.entries(def.parameters.properties)) {
    const v = args[key];
    if (v === undefined || v === null) continue;
    if (schema.type === 'string') {
      if (typeof v !== 'string') return { ok: false, error: `type_mismatch:${key}` };
      if (v.length > (schema.maxLength || 3000)) return { ok: false, error: `too_long:${key}` };
      if (schema.enum && !schema.enum.includes(v)) return { ok: false, error: `invalid_enum:${key}` };
    } else if (schema.type === 'number' || schema.type === 'integer') {
      if (typeof v !== 'number' || !Number.isFinite(v)) return { ok: false, error: `type_mismatch:${key}` };
      if (schema.type === 'integer' && !Number.isInteger(v)) return { ok: false, error: `type_mismatch:${key}` };
    } else if (schema.type === 'array') {
      if (!Array.isArray(v)) return { ok: false, error: `type_mismatch:${key}` };
      if (v.length === 0) return { ok: false, error: `empty_array:${key}` };
      if (v.length > 100) return { ok: false, error: `too_many:${key}` };
    } else if (schema.type === 'object') {
      if (typeof v !== 'object' || Array.isArray(v)) return { ok: false, error: `type_mismatch:${key}` };
    }
  }
  // markAttendance records: each entry must have a valid studentId + status.
  if (def.name === 'markAttendance' && Array.isArray(args.records)) {
    for (const r of args.records as Array<Record<string, unknown>>) {
      if (!r || typeof r.studentId !== 'string' || !r.studentId.trim()) return { ok: false, error: 'invalid_record:studentId' };
      if (!['Present', 'Absent', 'Late'].includes(String(r.status))) return { ok: false, error: 'invalid_record:status' };
    }
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// CORE — Tool executor (CORE.md layers 2 + 4). Role + tenant + scope checks
// run BEFORE any query. Reads select only needed columns, paginated.
// Writes in chat ALWAYS stage an approval; direct execution happens only
// when opts.execute is true (automation, Always Allow) and is always
// followed by a verification re-read (verifyWrite).
// ---------------------------------------------------------------------------

async function parentChildRow(admin: any, auth: AuthContext): Promise<{ id: string; name: string; cls: string; roll: number; status: string; guardian: string } | null> {
  if (!auth.allowedStudentId) return null;
  const { data } = await admin.from('ss_students')
    .select('id, name, cls, roll, status, guardian')
    .eq('id', auth.allowedStudentId).eq('school_id', auth.schoolId).maybeSingle();
  return (data as { id: string; name: string; cls: string; roll: number; status: string; guardian: string } | null) || null;
}

function classScopeOk(auth: AuthContext, cls?: string): boolean {
  if (!cls) return true;
  return !auth.allowedClasses || auth.allowedClasses.includes(cls);
}

const STUDENT_PUBLIC_COLS = 'id, name, cls, roll, status, guardian';

const READ_EXECUTORS: Record<string, (admin: any, auth: AuthContext, args: Record<string, unknown>) => Promise<unknown>> = {
  async getDashboardSummary(admin, auth) {
    const sid = auth.schoolId;
    const today = istToday().iso;
    const scoped = (q: any) => (auth.allowedClasses ? q.in('cls', auth.allowedClasses) : q);
    const [stuR, attR, feeR, admR, apprR] = await Promise.all([
      scoped(admin.from('ss_students').select('id, cls, status')).eq('school_id', sid),
      scoped(admin.from('ss_attendance').select('status, cls')).eq('school_id', sid).eq('att_date', today),
      scoped(admin.from('ss_fee_records').select('amount, status, record_date')).eq('school_id', sid),
      admin.from('ss_admission_requests').select('id').eq('school_id', sid).eq('status', 'Pending'),
      admin.from('ss_ai_action_approvals').select('id').eq('school_id', sid).eq('status', 'pending'),
    ]);
    const stus = (stuR.data || []).filter((s: { status: string }) => s.status !== 'Cancelled');
    const att = attR.data || [];
    const fees = feeR.data || [];
    const todayCollected = fees
      .filter((f: { status: string; record_date?: string }) => f.status === 'Collected' && String(f.record_date || '').slice(0, 10) === today)
      .reduce((s: number, f: { amount: number }) => s + Number(f.amount || 0), 0);
    return {
      date_ist: today,
      enrolled_students: stus.length,
      today_attendance_marked: att.length,
      today_present: att.filter((a: { status: string }) => a.status === 'Present').length,
      today_fees_collected_inr: todayCollected,
      fees_collected_inr: fees.filter((f: { status: string }) => f.status === 'Collected').reduce((s: number, f: { amount: number }) => s + Number(f.amount || 0), 0),
      fees_pending_inr: fees.filter((f: { status: string }) => f.status !== 'Collected').reduce((s: number, f: { amount: number }) => s + Number(f.amount || 0), 0),
      pending_admissions: (admR.data || []).length,
      pending_ai_approvals: (apprR.data || []).length,
    };
  },

  async listStudents(admin, auth, args) {
    const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50);
    if (auth.role === 'parent') {
      const child = await parentChildRow(admin, auth);
      if (!child) return { students: [] };
      if (args.cls && child.cls !== args.cls) return { students: [] };
      return { students: [child] };
    }
    let q = admin.from('ss_students').select(STUDENT_PUBLIC_COLS).eq('school_id', auth.schoolId);
    if (args.cls) q = q.eq('cls', String(args.cls));
    else if (auth.allowedClasses) q = q.in('cls', auth.allowedClasses);
    const { data } = await q.order('cls', { ascending: true }).order('roll', { ascending: true }).limit(limit);
    return { students: data || [] };
  },

  async searchStudent(admin, auth, args) {
    const query = String(args.query || '').trim();
    if (auth.role === 'parent') {
      const child = await parentChildRow(admin, auth);
      if (!child || !child.name.toLowerCase().includes(query.toLowerCase())) return { students: [] };
      return { students: [child] };
    }
    let q = admin.from('ss_students').select(STUDENT_PUBLIC_COLS).eq('school_id', auth.schoolId).ilike('name', `%${query.replace(/[%_]/g, ' ')}%`);
    if (auth.allowedClasses) q = q.in('cls', auth.allowedClasses);
    const { data } = await q.order('name', { ascending: true }).limit(10);
    return { students: data || [] };
  },

  async getStudentProfile(admin, auth, args) {
    const sid = String(args.studentId);
    const { data: stu } = await admin.from('ss_students').select('id, name, cls, roll, status, guardian, admission_no, session').eq('id', sid).eq('school_id', auth.schoolId).maybeSingle();
    if (!stu) return { error: 'student_not_found' };
    if (auth.role === 'parent' && auth.allowedStudentId !== sid) return { error: 'student_not_allowed' };
    if (!classScopeOk(auth, (stu as { cls: string }).cls)) return { error: 'class_not_allowed' };
    const [feeR, attR] = await Promise.all([
      admin.from('ss_fee_records').select('amount, status').eq('student_id', sid).eq('school_id', auth.schoolId),
      admin.from('ss_attendance').select('status').eq('student_id', sid).eq('school_id', auth.schoolId).limit(120),
    ]);
    const fees = feeR.data || [];
    const att = attR.data || [];
    return {
      student: stu,
      fee_pending_inr: fees.filter((f: { status: string }) => f.status !== 'Collected').reduce((s: number, f: { amount: number }) => s + Number(f.amount || 0), 0),
      attendance_days_marked: att.length,
      attendance_present_days: att.filter((a: { status: string }) => a.status === 'Present').length,
    };
  },

  async getFeeDues(admin, auth, args) {
    const sid = auth.schoolId;
    if (auth.role === 'parent') {
      const child = await parentChildRow(admin, auth);
      if (!child) return { dues: [] };
      if (args.studentId && args.studentId !== child.id) return { error: 'student_not_allowed' };
      const { data } = await admin.from('ss_fee_records').select('student_name, cls, month, fee_type, amount, status').eq('school_id', sid).eq('student_id', child.id).neq('status', 'Collected').limit(50);
      return { dues: data || [] };
    }
    if (args.cls && !classScopeOk(auth, String(args.cls))) return { error: 'class_not_allowed' };
    let q = admin.from('ss_fee_records').select('student_name, cls, month, fee_type, amount, status').eq('school_id', sid).neq('status', 'Collected');
    if (args.studentId) q = q.eq('student_id', String(args.studentId));
    else if (args.cls) q = q.eq('cls', String(args.cls));
    else if (auth.allowedClasses) q = q.in('cls', auth.allowedClasses);
    const { data } = await q.order('month', { ascending: true }).limit(50);
    return { dues: data || [] };
  },

  async getFeeSummary(admin, auth) {
    const today = istToday().iso;
    const [feeR, structR, stuR] = await Promise.all([
      admin.from('ss_fee_records').select('cls, month, fee_type, amount, status, record_date').eq('school_id', auth.schoolId),
      admin.from('ss_fee_structure').select('cls, fee_type, amount').eq('school_id', auth.schoolId).limit(60),
      admin.from('ss_students').select('id, status').eq('school_id', auth.schoolId),
    ]);
    const byClass: Record<string, { collected: number; pending: number }> = {};
    let totalCol = 0, totalPend = 0, todayCol = 0;
    for (const f of (feeR.data || []) as { cls: string; amount: number; status: string; record_date?: string }[]) {
      const amt = Number(f.amount || 0);
      const c = f.cls || 'Other';
      if (!byClass[c]) byClass[c] = { collected: 0, pending: 0 };
      if (f.status === 'Collected') {
        totalCol += amt;
        byClass[c].collected += amt;
        if (String(f.record_date || '').slice(0, 10) === today) todayCol += amt;
      } else {
        totalPend += amt;
        byClass[c].pending += amt;
      }
    }
    const enrolled = (stuR.data || []).filter((s: { status: string }) => s.status !== 'Cancelled').length;
    return {
      date_ist: today,
      enrolled_students: enrolled,
      today_collected_inr: todayCol,
      total_collected_inr: totalCol,
      total_pending_inr: totalPend,
      class_breakdown: byClass,
      fee_structure_entries: (structR.data || []).length,
    };
  },

  async getAttendance(admin, auth, args) {
    const date = String(args.date);
    if (auth.role === 'parent') {
      const child = await parentChildRow(admin, auth);
      if (!child) return { date, marked: 0, present: 0, absent: 0, late: 0, students: [] };
      const { data } = await admin.from('ss_attendance').select('status').eq('school_id', auth.schoolId).eq('att_date', date).eq('student_id', child.id).maybeSingle();
      const st = (data as { status?: string } | null)?.status;
      return { date, student: child.name, cls: child.cls, status: st || 'Not marked', marked: st ? 1 : 0, present: st === 'Present' ? 1 : 0, absent: st === 'Absent' ? 1 : 0, late: st === 'Late' ? 1 : 0 };
    }
    if (args.cls && !classScopeOk(auth, String(args.cls))) return { error: 'class_not_allowed' };
    let q = admin.from('ss_attendance').select('student_id, status, cls').eq('school_id', auth.schoolId).eq('att_date', date);
    if (args.cls) q = q.eq('cls', String(args.cls));
    else if (auth.allowedClasses) q = q.in('cls', auth.allowedClasses);
    const { data } = await q.limit(200);
    const rows = (data || []) as Array<{ student_id: string; status: string; cls: string }>;
    const ids = [...new Set(rows.map((r) => r.student_id))].slice(0, 60);
    let names: Record<string, string> = {};
    if (ids.length) {
      const { data: stus } = await admin.from('ss_students').select('id, name').eq('school_id', auth.schoolId).in('id', ids);
      for (const s of (stus || []) as Array<{ id: string; name: string }>) names[s.id] = s.name;
    }
    return {
      date,
      marked: rows.length,
      present: rows.filter((r) => r.status === 'Present').length,
      absent: rows.filter((r) => r.status === 'Absent').length,
      late: rows.filter((r) => r.status === 'Late').length,
      students: rows.slice(0, 50).map((r) => ({ name: names[r.student_id] || '', cls: r.cls, status: r.status })),
    };
  },

  async getNotices(admin, auth, args) {
    const limit = Math.min(Math.max(Number(args.limit) || 8, 1), 20);
    const { data } = await admin.from('ss_notices').select('title, notice_date').eq('school_id', auth.schoolId).order('notice_date', { ascending: false }).limit(limit);
    return { notices: data || [] };
  },

  async getTimetable(admin, auth, args) {
    let clsFilter = args.cls ? String(args.cls) : '';
    if (auth.role === 'parent') {
      const child = await parentChildRow(admin, auth);
      if (!child) return { slots: [], conflicts: [] };
      clsFilter = child.cls;
    }
    if (clsFilter && !classScopeOk(auth, clsFilter)) return { error: 'class_not_allowed' };
    let q = admin.from('ss_timetable').select('cls, day_of_week, period, subject, teacher').eq('school_id', auth.schoolId);
    if (clsFilter) q = q.eq('cls', clsFilter);
    else if (auth.allowedClasses) q = q.in('cls', auth.allowedClasses);
    const { data } = await q.limit(300);
    const rows = (data || []) as TimetableRow[];
    return { total_periods: rows.length, conflicts: detectTimetableConflicts(rows), slots: rows.slice(0, 60) };
  },

  async listExams(admin, auth, args) {
    let clsFilter = args.cls ? String(args.cls) : '';
    if (auth.role === 'parent') {
      const child = await parentChildRow(admin, auth);
      if (!child) return { exams: [] };
      clsFilter = child.cls;
    }
    if (clsFilter && !classScopeOk(auth, clsFilter)) return { error: 'class_not_allowed' };
    let q = admin.from('ss_exams').select('id, name, cls, subject, exam_date, total').eq('school_id', auth.schoolId);
    if (clsFilter) q = q.eq('cls', clsFilter);
    else if (auth.allowedClasses) q = q.in('cls', auth.allowedClasses);
    const { data } = await q.order('exam_date', { ascending: false }).limit(20);
    return { exams: data || [] };
  },

  async listHomework(admin, auth, args) {
    let clsFilter = args.cls ? String(args.cls) : '';
    if (auth.role === 'parent') {
      const child = await parentChildRow(admin, auth);
      if (!child) return { homework: [] };
      clsFilter = child.cls;
    }
    if (clsFilter && !classScopeOk(auth, clsFilter)) return { error: 'class_not_allowed' };
    let q = admin.from('ss_homework').select('cls, subject, title, due').eq('school_id', auth.schoolId);
    if (clsFilter) q = q.eq('cls', clsFilter);
    else if (auth.allowedClasses) q = q.in('cls', auth.allowedClasses);
    const { data } = await q.order('due', { ascending: false }).limit(15);
    return { homework: data || [] };
  },
};

// Verification layer (CORE.md layer 4): re-read the row from the DB and
// compare the fields the write claimed. No write is reported as done until
// this returns verified=true.
export async function verifyWrite(
  admin: any,
  schoolId: string,
  table: string,
  id: string,
  expected: Record<string, unknown>,
): Promise<{ verified: boolean; row: Record<string, unknown> | null }> {
  const { data } = await admin.from(table).select('*').eq('id', id).eq('school_id', schoolId).maybeSingle();
  if (!data) return { verified: false, row: null };
  const row = data as Record<string, unknown>;
  for (const [k, v] of Object.entries(expected)) {
    if (String(row[k] ?? '') !== String(v ?? '')) return { verified: false, row };
  }
  return { verified: true, row };
}

export interface WriteExecution {
  ok: boolean;
  error?: string;
  draftOnly?: boolean;
  insertedId?: string | null;
  insertedIds?: string[] | null;
  verified?: boolean;
  row?: Record<string, unknown> | null;
}

// Single source of truth for executing an approved (or Always Allow) write.
// Used by ai-approve-action AND by the automation runner. Every branch ends
// with a verification re-read; a write that cannot be verified reports an
// error instead of claiming success.
export async function executeWriteAction(
  admin: any,
  auth: AuthContext,
  actionType: string,
  payload: Record<string, unknown>,
  approvalId = '',
): Promise<WriteExecution> {
  const sid = auth.schoolId;
  const nowIso = new Date().toISOString();
  const istDate = istToday().iso;
  const tag = approvalId ? approvalId.slice(0, 8) : Date.now().toString(36);

  if (actionType === 'draft_fee_reminder') {
    return { ok: true, draftOnly: true, insertedId: null, verified: true, row: null };
  }

  if (actionType === 'create_notice') {
    const { data: ins, error } = await admin.from('ss_notices').insert({
      school_id: sid,
      local_id: 'ai-nt-' + tag,
      title: String(payload.title || 'School Notice').slice(0, 160),
      notice_date: String(payload.date || istDate).slice(0, 10),
      body: String(payload.body || '').slice(0, 3000),
    }).select('id').single();
    if (error || !ins) return { ok: false, error: error?.message || 'insert_failed' };
    const v = await verifyWrite(admin, sid, 'ss_notices', ins.id, { title: String(payload.title || 'School Notice').slice(0, 160) });
    return { ok: v.verified, error: v.verified ? undefined : 'verification_failed', insertedId: ins.id, verified: v.verified, row: v.row };
  }

  if (actionType === 'assign_homework') {
    const cls = String(payload.cls || '').slice(0, 40);
    if (auth.allowedClasses && !auth.allowedClasses.includes(cls)) return { ok: false, error: 'class_not_assigned_to_teacher' };
    const { data: ins, error } = await admin.from('ss_homework').insert({
      school_id: sid,
      local_id: 'ai-hw-' + tag,
      cls,
      subject: String(payload.subject || 'General').slice(0, 80),
      title: String(payload.title || 'Homework').slice(0, 240),
      due: String(payload.due || istDate).slice(0, 10),
      done_by: [],
    }).select('id').single();
    if (error || !ins) return { ok: false, error: error?.message || 'insert_failed' };
    const v = await verifyWrite(admin, sid, 'ss_homework', ins.id, { cls, title: String(payload.title || 'Homework').slice(0, 240) });
    return { ok: v.verified, error: v.verified ? undefined : 'verification_failed', insertedId: ins.id, verified: v.verified, row: v.row };
  }

  if (actionType === 'create_task') {
    const { data: ins, error } = await admin.from('ss_ai_tasks').insert({
      school_id: sid,
      title: String(payload.title || '').slice(0, 180),
      description: String(payload.description || '').slice(0, 1500),
      assigned_to_role: String(payload.assigned_to_role || 'school'),
      priority: ['low', 'medium', 'high'].includes(String(payload.priority)) ? String(payload.priority) : 'medium',
      due_date: payload.due_date ? String(payload.due_date).slice(0, 10) : null,
      created_by_agent: String(payload.created_by_agent || 'operations'),
      source_conversation_id: (payload.source_conversation_id as string) || null,
    }).select('id').single();
    if (error || !ins) return { ok: false, error: error?.message || 'insert_failed' };
    const v = await verifyWrite(admin, sid, 'ss_ai_tasks', ins.id, { title: String(payload.title || '').slice(0, 180) });
    return { ok: v.verified, error: v.verified ? undefined : 'verification_failed', insertedId: ins.id, verified: v.verified, row: v.row };
  }

  if (actionType === 'mark_attendance') {
    const cls = String(payload.cls || '').slice(0, 40);
    const date = String(payload.date || istDate).slice(0, 10);
    const records = (payload.records as Array<{ studentId: string; status: string }>) || [];
    if (!records.length) return { ok: false, error: 'no_records' };
    if (auth.allowedClasses && !auth.allowedClasses.includes(cls)) return { ok: false, error: 'class_not_assigned_to_teacher' };
    const rows = records.map((r) => ({
      school_id: sid, att_date: date, cls,
      student_id: r.studentId, status: r.status,
      updated_at: nowIso,
    }));
    const { data: ups, error } = await admin.from('ss_attendance').upsert(rows, { onConflict: 'school_id,att_date,cls,student_id' }).select('id');
    if (error || !ups) return { ok: false, error: error?.message || 'upsert_failed' };
    const ids = (ups as Array<{ id: string }>).map((u) => u.id);
    const verified = ids.length === records.length;
    return { ok: verified, error: verified ? undefined : 'verification_failed', insertedId: ids[0] || null, insertedIds: ids, verified, row: null };
  }

  if (actionType === 'add_student') {
    const { data: ins, error } = await admin.from('ss_students').insert({
      school_id: sid,
      local_id: 'ai-stu-' + tag,
      name: String(payload.name || '').slice(0, 120),
      cls: String(payload.cls || '').slice(0, 40),
      guardian: String(payload.guardian || '').slice(0, 120),
      phone: String(payload.phone || '').replace(/[^0-9]/g, '').slice(0, 15),
      status: 'Active',
    }).select('id').single();
    if (error || !ins) return { ok: false, error: error?.message || 'insert_failed' };
    const v = await verifyWrite(admin, sid, 'ss_students', ins.id, { name: String(payload.name || '').slice(0, 120), cls: String(payload.cls || '').slice(0, 40) });
    return { ok: v.verified, error: v.verified ? undefined : 'verification_failed', insertedId: ins.id, verified: v.verified, row: v.row };
  }

  if (actionType === 'record_fee_payment') {
    const studentId = String(payload.studentId || '');
    const { data: stu } = await admin.from('ss_students').select('id, name, cls').eq('id', studentId).eq('school_id', sid).maybeSingle();
    if (!stu) return { ok: false, error: 'student_not_found' };
    const amount = Number(payload.amount || 0);
    if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: 'invalid_amount' };
    const { data: ins, error } = await admin.from('ss_fee_records').insert({
      school_id: sid,
      student_id: studentId,
      local_id: 'ai-fee-' + tag,
      student_name: (stu as { name: string }).name,
      cls: (stu as { cls: string }).cls,
      month: String(payload.month || '').slice(0, 10),
      fee_type: String(payload.feeType || 'Tuition').slice(0, 40),
      amount,
      status: 'Collected',
      record_date: istDate,
    }).select('id').single();
    if (error || !ins) return { ok: false, error: error?.message || 'insert_failed' };
    const v = await verifyWrite(admin, sid, 'ss_fee_records', ins.id, { status: 'Collected', amount });
    return { ok: v.verified, error: v.verified ? undefined : 'verification_failed', insertedId: ins.id, verified: v.verified, row: v.row };
  }

  if (actionType === 'create_exam') {
    const { data: ins, error } = await admin.from('ss_exams').insert({
      school_id: sid,
      local_id: 'ai-ex-' + tag,
      name: String(payload.name || '').slice(0, 120),
      cls: String(payload.cls || '').slice(0, 40),
      subject: String(payload.subject || '').slice(0, 80),
      exam_date: payload.examDate ? String(payload.examDate).slice(0, 10) : null,
      total: Number(payload.total || 100),
    }).select('id').single();
    if (error || !ins) return { ok: false, error: error?.message || 'insert_failed' };
    const v = await verifyWrite(admin, sid, 'ss_exams', ins.id, { name: String(payload.name || '').slice(0, 120), cls: String(payload.cls || '').slice(0, 40) });
    return { ok: v.verified, error: v.verified ? undefined : 'verification_failed', insertedId: ins.id, verified: v.verified, row: v.row };
  }

  return { ok: false, error: 'unsupported_action_type' };
}

function toolProposal(def: ToolDef, args: Record<string, unknown>): { action_type: string; target_table: string; preview_summary: string; payload: Record<string, unknown> } {
  const istDate = istToday().iso;
  switch (def.name) {
    case 'markAttendance': {
      const records = (args.records as Array<{ studentId: string; status: string }>) || [];
      return { action_type: 'mark_attendance', target_table: 'ss_attendance', preview_summary: `Mark attendance for ${args.cls} on ${args.date} (${records.length} students)`, payload: { cls: args.cls, date: args.date, records } };
    }
    case 'addStudent':
      return { action_type: 'add_student', target_table: 'ss_students', preview_summary: `Add student ${args.name} (${args.cls})`, payload: { name: args.name, cls: args.cls, guardian: args.guardian, phone: args.phone || '' } };
    case 'recordFeePayment':
      return { action_type: 'record_fee_payment', target_table: 'ss_fee_records', preview_summary: `Record ₹${args.amount} fee payment (${args.month})`, payload: { studentId: args.studentId, amount: args.amount, month: args.month, feeType: args.feeType || 'Tuition' } };
    case 'createNotice':
      return { action_type: 'create_notice', target_table: 'ss_notices', preview_summary: `Publish notice: ${String(args.title).slice(0, 90)}`, payload: { title: args.title, body: args.body, date: args.date || istDate } };
    case 'createHomework':
      return { action_type: 'assign_homework', target_table: 'ss_homework', preview_summary: `Assign ${args.cls} ${args.subject} homework`, payload: { cls: args.cls, subject: args.subject, title: args.title, due: args.due || istDate } };
    case 'createExam':
      return { action_type: 'create_exam', target_table: 'ss_exams', preview_summary: `Create exam ${args.name} (${args.cls} ${args.subject})`, payload: { name: args.name, cls: args.cls, subject: args.subject, examDate: args.examDate || null, total: args.total || 100 } };
    case 'draftFeeReminder':
      return { action_type: 'draft_fee_reminder', target_table: 'none', preview_summary: 'Fee reminder draft (amounts from verified context only)', payload: { studentId: args.studentId || null, cls: args.cls || null, body: args.body } };
    default:
      return { action_type: 'create_task', target_table: 'ss_ai_tasks', preview_summary: String(args.title || 'AI task'), payload: { ...args } };
  }
}

// v183: alias map for tool names Gemini invents (observed live 1 Dec 2026:
// the model called `get_students`, which does not exist, then invented a
// student count when the lookup failed). Aliases resolve BEFORE the registry
// lookup so a plausible-but-wrong name still returns real data. The list is
// deliberately tight and maps ONLY to read tools — never to a write tool
// (a write must always come from the model's exact declared name).
export const TOOL_ALIASES: Record<string, string> = {
  get_students: 'listStudents',
  get_students_list: 'listStudents',
  list_students: 'listStudents',
  getStudents: 'listStudents',
  get_all_students: 'listStudents',
  get_dashboard_summary: 'getDashboardSummary',
  get_fees: 'getFeeSummary',
  get_attendance: 'getAttendance',
};

export function resolveToolName(name: string): string {
  return TOOL_ALIASES[name] || name;
}

// v183: fail-closed predicate for the ai-chat loop. True only when the model
// actually called tools and EVERY call failed (unknown tool, role-forbidden,
// validation, DB error). In that case a free-form final answer is a
// hallucination risk — the model invents the numbers it could not fetch —
// so the caller must return a fixed reply instead of a second model call.
export function allToolCallsFailed(
  toolCallsMade: Array<{ name: string; result: Record<string, unknown> }>,
): boolean {
  return toolCallsMade.length > 0 &&
    toolCallsMade.every((r) => (r.result as { ok?: boolean }).ok !== true);
}

// The single entry point for the orchestrator loop. Role + scope checks run
// first; reads execute in parallel at the caller; writes stage an approval
// in chat (Ask) and only execute directly when opts.execute is true.
export async function executeToolCall(
  admin: any,
  auth: AuthContext,
  name: string,
  args: Record<string, unknown>,
  opts?: { conversationId?: string | null; agent?: string; execute?: boolean; runId?: string },
): Promise<Record<string, unknown>> {
  const resolvedName = resolveToolName(name);
  const def = TOOL_REGISTRY.find((t) => t.name === resolvedName);
  if (!def) return { ok: false, error: 'unknown_tool' };
  if (!def.roles.includes(auth.role)) return { ok: false, error: 'role_forbidden' };
  const v = validateToolCall(def, args);
  if (!v.ok) return { ok: false, error: v.error };
  // Central scope checks before any query or write.
  if (typeof args.cls === 'string' && args.cls && !classScopeOk(auth, args.cls)) return { ok: false, error: 'class_not_allowed' };
  if (typeof args.studentId === 'string' && args.studentId && auth.role === 'parent' && auth.allowedStudentId !== args.studentId) {
    return { ok: false, error: 'student_not_allowed' };
  }
  if (def.kind === 'read') {
    const data = await READ_EXECUTORS[resolvedName](admin, auth, args);
    if (data && typeof data === 'object' && (data as { error?: string }).error) {
      return { ok: false, error: (data as { error: string }).error };
    }
    // Tell the caller the real tool that ran, so the TOOL RESULTS transcript
    // shows the resolved name instead of the invented one.
    return resolvedName !== name ? { ok: true, data, resolvedTool: resolvedName } : { ok: true, data };
  }
  // WRITE path.
  const proposal = toolProposal(def, args);
  if (opts?.execute) {
    const exec = await executeWriteAction(admin, auth, proposal.action_type, proposal.payload, opts.conversationId || '');
    if (!exec.ok) return { ok: false, error: exec.error || 'write_failed' };
    return { ok: true, executed: true, verified: exec.verified, row: exec.row, draftOnly: exec.draftOnly || false };
  }
  const idemKey = `${auth.schoolId}:${opts?.conversationId || 'single'}:${proposal.action_type}:${Date.now()}`;
  const { data: apprRow, error } = await admin.from('ss_ai_action_approvals').insert({
    school_id: auth.schoolId,
    conversation_id: opts?.conversationId || null,
    requested_by_role: auth.role,
    requested_by_id: auth.actorId,
    agent_name: opts?.agent || 'operations',
    action_type: proposal.action_type,
    target_table: proposal.target_table,
    preview_summary: proposal.preview_summary,
    payload_json: proposal.payload,
    idempotency_key: idemKey,
    status: 'pending',
    // Phase 0 runId threading (migration 70 adds run_id): link the staged
    // approval to the automation run that produced it. Only sent when the
    // caller provides a run id, so chat callers are unaffected.
    ...(opts?.runId ? { run_id: opts.runId } : {}),
  }).select('id, action_type, preview_summary, status').maybeSingle();
  if (error || !apprRow) return { ok: false, error: 'approval_stage_failed' };
  return { ok: true, staged: true, approval: apprRow };
}
