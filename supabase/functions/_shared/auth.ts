// supabase/functions/_shared/auth.ts — Unified Server-Side Auth Resolver (Phase 2)
// Resolves authoritative { schoolId, role, actorId, allowedClasses, allowedStudentId }
// strictly server-side from EITHER:
//   1. Supabase Auth JWT (Authorization: Bearer <jwt>) -> school admin or superadmin
//   2. Custom session token (X-SS-Session-Token + X-SS-Role) -> teacher / staff / parent
// NEVER trusts school_id, role, user_id, or student_id from the request body.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

export interface AuthContext {
  schoolId: string;
  schoolName: string;
  role: 'school' | 'superadmin' | 'principal' | 'accountant' | 'staff' | 'teacher' | 'parent';
  actorId: string;
  actorName: string;
  allowedClasses: string[] | null;   // null = all classes in school
  allowedStudentId: string | null;   // non-null ONLY for parent role
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function createServiceClient() {
  const url = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!url || !serviceKey) throw new Error('missing_supabase_env');
  return createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function resolveAuthContext(req: Request): Promise<AuthContext | null> {
  const admin = createServiceClient();
  const authHeader = req.headers.get('authorization') || '';
  const sessionToken = (req.headers.get('x-ss-session-token') || '').trim();
  const sessionRole = (req.headers.get('x-ss-role') || '').trim().toLowerCase();

  // Path 1: Custom server-side session token (teacher / staff / parent)
  if (sessionToken && UUID_RE.test(sessionToken)) {
    const nowIso = new Date().toISOString();

    if (sessionRole === 'teacher') {
      const { data: sess } = await admin
        .from('ss_teacher_sessions')
        .select('school_id, teacher_id, expires_at')
        .eq('token', sessionToken)
        .gt('expires_at', nowIso)
        .maybeSingle();
      if (!sess) return null;
      const [{ data: tchr }, { data: sch }] = await Promise.all([
        admin.from('ss_teachers').select('id, name, classes').eq('id', sess.teacher_id).eq('school_id', sess.school_id).maybeSingle(),
        admin.from('ss_schools').select('id, name').eq('id', sess.school_id).maybeSingle(),
      ]);
      if (!tchr || !sch) return null;
      return {
        schoolId: sch.id,
        schoolName: sch.name || 'School',
        role: 'teacher',
        actorId: tchr.id,
        actorName: tchr.name || 'Teacher',
        allowedClasses: Array.isArray(tchr.classes) ? tchr.classes : [],
        allowedStudentId: null,
      };
    }

    if (sessionRole === 'staff' || sessionRole === 'principal' || sessionRole === 'accountant') {
      const { data: sess } = await admin
        .from('ss_staff_sessions')
        .select('school_id, staff_id, expires_at')
        .eq('token', sessionToken)
        .gt('expires_at', nowIso)
        .maybeSingle();
      if (!sess) return null;
      const [{ data: stf }, { data: sch }] = await Promise.all([
        admin.from('ss_staff').select('id, name, role').eq('id', sess.staff_id).eq('school_id', sess.school_id).maybeSingle(),
        admin.from('ss_schools').select('id, name').eq('id', sess.school_id).maybeSingle(),
      ]);
      if (!stf || !sch) return null;
      const resolvedRole = (stf.role === 'principal' || stf.role === 'accountant') ? stf.role : 'staff';
      return {
        schoolId: sch.id,
        schoolName: sch.name || 'School',
        role: resolvedRole,
        actorId: stf.id,
        actorName: stf.name || 'Staff',
        allowedClasses: null,
        allowedStudentId: null,
      };
    }

    if (sessionRole === 'parent') {
      const tokenHash = await sha256Hex(sessionToken.toLowerCase());
      const { data: sess } = await admin
        .from('ss_parent_sessions')
        .select('school_id, student_id, expires_at')
        .eq('token_hash', tokenHash)
        .gt('expires_at', nowIso)
        .maybeSingle();
      if (!sess) return null;
      const [{ data: stu }, { data: sch }] = await Promise.all([
        admin.from('ss_students').select('id, name, guardian, father_name').eq('id', sess.student_id).eq('school_id', sess.school_id).maybeSingle(),
        admin.from('ss_schools').select('id, name').eq('id', sess.school_id).maybeSingle(),
      ]);
      if (!stu || !sch) return null;
      return {
        schoolId: sch.id,
        schoolName: sch.name || 'School',
        role: 'parent',
        actorId: stu.id,
        actorName: stu.guardian || stu.father_name || 'Parent',
        allowedClasses: null,
        allowedStudentId: stu.id,
      };
    }

    return null;
  }

  // Path 2: Supabase Auth JWT (school admin or superadmin)
  const m = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!m) return null;
  const jwt = m[1].trim();
  const { data: userData, error: userErr } = await admin.auth.getUser(jwt);
  if (userErr || !userData?.user) return null;
  const uid = userData.user.id;

  const { data: sch } = await admin
    .from('ss_schools')
    .select('id, name, principal')
    .eq('owner_id', uid)
    .maybeSingle();

  if (sch) {
    return {
      schoolId: sch.id,
      schoolName: sch.name || 'School',
      role: 'school',
      actorId: uid,
      actorName: sch.principal || userData.user.email || 'School Admin',
      allowedClasses: null,
      allowedStudentId: null,
    };
  }

  const { data: sa } = await admin
    .from('ss_platform_admins')
    .select('user_id')
    .eq('user_id', uid)
    .maybeSingle();

  if (sa) {
    const { data: firstSch } = await admin.from('ss_schools').select('id, name').limit(1).maybeSingle();
    if (!firstSch) return null;
    return {
      schoolId: firstSch.id,
      schoolName: firstSch.name || 'Platform',
      role: 'superadmin',
      actorId: uid,
      actorName: userData.user.email || 'Super Admin',
      allowedClasses: null,
      allowedStudentId: null,
    };
  }

  return null;
}
