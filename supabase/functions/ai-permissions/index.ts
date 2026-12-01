// supabase/functions/ai-permissions/index.ts — Automation permission settings (Phase 3)
// GET  -> { ok, permissions: {taskKey: 'ask'|'always_allow'|'not_allow'}, paused }
// POST { taskKey, permission } -> sets one task's permission (admin only)
// POST { paused: boolean }     -> sets the global kill switch (admin only)
// Reads: any authenticated school role (teachers/parents see read-only state).
// Writes: school / principal / superadmin only. Default for every task is
// 'ask'. These settings govern SCHEDULED automation runs only — chat writes
// always stage an approval regardless of these settings (see CORE.md).

import { resolveAuthContext, createServiceClient } from '../_shared/auth.ts';
import { getTaskPermission, listTaskPermissions, setTaskPermission, isAutomationPaused, setAutomationPaused, TASK_KEYS } from '../_shared/permissions.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-ss-session-token, x-ss-role',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

function jsonRes(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'GET' && req.method !== 'POST') return jsonRes({ error: 'method_not_allowed' }, 405);

  const auth = await resolveAuthContext(req);
  if (!auth) return jsonRes({ error: 'unauthorized' }, 401);

  const admin = createServiceClient();
  const canWrite = auth.role === 'school' || auth.role === 'principal' || auth.role === 'superadmin';

  if (req.method === 'GET') {
    const [permissions, paused] = await Promise.all([
      listTaskPermissions(admin, auth.schoolId),
      isAutomationPaused(admin, auth.schoolId),
    ]);
    return jsonRes({ ok: true, permissions, paused, taskKeys: [...TASK_KEYS] });
  }

  // POST — write path (admin only).
  if (!canWrite) return jsonRes({ error: 'forbidden_approver_role' }, 403);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return jsonRes({ error: 'invalid_json' }, 400); }

  if (typeof body.paused === 'boolean') {
    const ok = await setAutomationPaused(admin, auth.schoolId, body.paused, auth.actorId);
    if (!ok) return jsonRes({ error: 'save_failed' }, 500);
    await admin.from('ss_ai_audit_logs').insert({
      school_id: auth.schoolId, actor_role: auth.role, actor_id: auth.actorId,
      agent_name: 'settings', event_type: body.paused ? 'automation_paused' : 'automation_resumed',
      details_json: { paused: body.paused },
    });
    return jsonRes({ ok: true, paused: body.paused });
  }

  const taskKey = typeof body.taskKey === 'string' ? body.taskKey.trim() : '';
  const permission = typeof body.permission === 'string' ? body.permission.trim() : '';
  if (!taskKey || !permission) return jsonRes({ error: 'invalid_request' }, 400);
  const current = await getTaskPermission(admin, auth.schoolId, taskKey);
  const ok = await setTaskPermission(admin, auth.schoolId, taskKey, permission);
  if (!ok) return jsonRes({ error: 'invalid_task_or_permission' }, 400);
  await admin.from('ss_ai_audit_logs').insert({
    school_id: auth.schoolId, actor_role: auth.role, actor_id: auth.actorId,
    agent_name: 'settings', event_type: 'automation_permission_changed',
    details_json: { taskKey, from: current, to: permission },
  });
  return jsonRes({ ok: true, taskKey, permission });
});
