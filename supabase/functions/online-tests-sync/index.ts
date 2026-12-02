// online-tests-sync — School Saathi Edge Function (v191)
// Cross-device sync for Cloud Students, Cloud Parents, and Cloud Teachers.
// School Admins sync directly via authenticated RLS (sbPush / sbPull).
// Every action strictly verifies the caller's school & identity before reading/writing.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405)

  const sbUrl = Deno.env.get('SUPABASE_URL') || ''
  const svcKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
  if (!sbUrl || !svcKey) return json({ ok: false, error: 'server_misconfigured' }, 500)

  const admin = createClient(sbUrl, svcKey, { auth: { persistSession: false } })
  let body: any = {}
  try { body = await req.json() } catch { return json({ ok: false, error: 'bad_json' }, 400) }

  const action = String(body.action || '')

  // 1. Student / Parent fetch published tests for their exact class + own submissions
  if (action === 'student_fetch') {
    const schoolId = String(body.school_id || '').trim()
    const studentSrvId = String(body.student_srv_id || '').trim()
    if (!schoolId || !studentSrvId) return json({ ok: false, error: 'missing_identity' }, 400)

    const { data: stu, error: stuErr } = await admin
      .from('ss_students')
      .select('id, local_id, cls, school_id')
      .eq('id', studentSrvId)
      .eq('school_id', schoolId)
      .maybeSingle()
    if (stuErr || !stu) return json({ ok: false, error: 'student_not_found' }, 403)

    const [testsRes, subsRes] = await Promise.all([
      admin.from('ss_online_tests').select('*').eq('school_id', schoolId).eq('cls', stu.cls).in('status', ['Published', 'Closed']),
      admin.from('ss_test_submissions').select('*').eq('school_id', schoolId).eq('student_local_id', stu.local_id || stu.id),
    ])
    return json({
      ok: true,
      tests: testsRes.data || [],
      submissions: subsRes.data || [],
    })
  }

  // 2. Student submit an attempt for a Published test in their class
  if (action === 'student_submit') {
    const schoolId = String(body.school_id || '').trim()
    const studentSrvId = String(body.student_srv_id || '').trim()
    const sub = body.submission || {}
    if (!schoolId || !studentSrvId || !sub.testId || !sub.id) return json({ ok: false, error: 'missing_fields' }, 400)

    const { data: stu } = await admin
      .from('ss_students')
      .select('id, local_id, name, cls, school_id')
      .eq('id', studentSrvId)
      .eq('school_id', schoolId)
      .maybeSingle()
    if (!stu) return json({ ok: false, error: 'student_not_found' }, 403)

    const { data: testRow } = await admin
      .from('ss_online_tests')
      .select('id, local_id, cls, status')
      .eq('school_id', schoolId)
      .eq('local_id', String(sub.testId))
      .maybeSingle()
    if (!testRow || testRow.status !== 'Published' || testRow.cls !== stu.cls) {
      return json({ ok: false, error: 'test_not_open' }, 403)
    }

    const row = {
      school_id: schoolId,
      local_id: String(sub.id),
      test_local_id: String(sub.testId),
      student_local_id: String(stu.local_id || sub.studentId || stu.id),
      student_name: String(stu.name || sub.studentName || 'Student'),
      cls: String(stu.cls),
      answers: sub.answers && typeof sub.answers === 'object' ? sub.answers : {},
      score: Math.round(Number(sub.score) || 0),
      total_marks: Math.round(Number(sub.totalMarks) || 0),
      submitted_at: sub.submittedAt || new Date().toISOString(),
    }
    const { error: insErr } = await admin.from('ss_test_submissions').insert(row)
    if (insErr) return json({ ok: false, error: insErr.message }, 500)
    return json({ ok: true })
  }

  // 3. Cloud Teacher fetch / save / delete online tests (verified via ss_teacher_sessions)
  if (action === 'teacher_fetch' || action === 'teacher_save' || action === 'teacher_delete') {
    const token = String(body.token || '').trim()
    if (!token) return json({ ok: false, error: 'missing_token' }, 401)
    const { data: sess } = await admin
      .from('ss_teacher_sessions')
      .select('school_id, teacher_id, expires_at')
      .eq('token', token)
      .maybeSingle()
    if (!sess || (sess.expires_at && new Date(sess.expires_at).getTime() < Date.now())) {
      return json({ ok: false, error: 'bad_token' }, 401)
    }
    const schoolId = sess.school_id

    if (action === 'teacher_fetch') {
      const [testsRes, subsRes] = await Promise.all([
        admin.from('ss_online_tests').select('*').eq('school_id', schoolId),
        admin.from('ss_test_submissions').select('*').eq('school_id', schoolId),
      ])
      return json({ ok: true, tests: testsRes.data || [], submissions: subsRes.data || [] })
    }

    if (action === 'teacher_delete') {
      const localId = String(body.local_id || '').trim()
      if (!localId) return json({ ok: false, error: 'missing_id' }, 400)
      await admin.from('ss_online_tests').delete().eq('school_id', schoolId).eq('local_id', localId)
      return json({ ok: true })
    }

    const t = body.test || {}
    if (!t.id || !t.title || !t.cls) return json({ ok: false, error: 'missing_test_fields' }, 400)
    const row = {
      school_id: schoolId,
      local_id: String(t.id),
      title: String(t.title),
      cls: String(t.cls),
      subject: String(t.subject || ''),
      duration_min: Math.max(1, Math.min(300, Number(t.durationMin) || 20)),
      total_marks: Math.max(0, Math.round(Number(t.totalMarks) || 0)),
      status: ['Draft', 'Published', 'Closed'].includes(String(t.status)) ? String(t.status) : 'Draft',
      questions: Array.isArray(t.questions) ? t.questions : [],
      created_by: String(t.createdBy || 'Teacher'),
      due_date: String(t.dueDate || ''),
    }
    // Upsert by (school_id, local_id)
    const { data: existing } = await admin
      .from('ss_online_tests')
      .select('id')
      .eq('school_id', schoolId)
      .eq('local_id', row.local_id)
      .maybeSingle()
    if (existing) {
      await admin.from('ss_online_tests').update(row).eq('id', existing.id)
    } else {
      await admin.from('ss_online_tests').insert(row)
    }
    return json({ ok: true })
  }

  return json({ ok: false, error: 'unknown_action' }, 400)
})
