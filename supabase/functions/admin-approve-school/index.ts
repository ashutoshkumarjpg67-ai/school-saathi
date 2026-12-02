// admin-approve-school — School Saathi Edge Function (v192)
// Allows a verified Super Admin (public.ss_platform_admins) to approve (or revoke)
// a newly registered school's one-time registration approval on public.ss_schools.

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

  const authHeader = req.headers.get('Authorization') || ''
  const jwt = authHeader.replace(/^Bearer\s+/i, '').trim()
  if (!jwt) return json({ ok: false, error: 'missing_token' }, 401)

  const admin = createClient(sbUrl, svcKey, { auth: { persistSession: false } })
  const { data: userRes, error: userErr } = await admin.auth.getUser(jwt)
  if (userErr || !userRes?.user?.id) return json({ ok: false, error: 'invalid_token' }, 401)

  // Verify caller is a real platform Super Admin
  const { data: pa } = await admin
    .from('ss_platform_admins')
    .select('user_id')
    .eq('user_id', userRes.user.id)
    .maybeSingle()
  if (!pa) return json({ ok: false, error: 'forbidden_not_superadmin' }, 403)

  let body: any = {}
  try { body = await req.json() } catch { return json({ ok: false, error: 'bad_json' }, 400) }
  const schoolId = String(body.school_id || '').trim()
  const approved = body.approved !== false
  if (!schoolId) return json({ ok: false, error: 'missing_school_id' }, 400)

  const { data: updated, error: updErr } = await admin
    .from('ss_schools')
    .update({
      approved,
      approved_at: approved ? new Date().toISOString() : null,
    })
    .eq('id', schoolId)
    .select('id, name, approved, approved_at')
    .maybeSingle()

  if (updErr) return json({ ok: false, error: updErr.message }, 500)
  if (!updated) return json({ ok: false, error: 'school_not_found' }, 404)

  return json({ ok: true, school: updated })
})
