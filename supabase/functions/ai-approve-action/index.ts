// supabase/functions/ai-approve-action/index.ts — Hybrid Action Approval, Execution & Rollback (Phase 6)
// Enforces explicit human approval before any AI-proposed write executes.
// Guarantees atomic idempotency (status='pending' guard), audit trails, and rollback compensation.

import { resolveAuthContext, createServiceClient } from '../_shared/auth.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-ss-session-token, x-ss-role',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonRes(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return jsonRes({ error: 'method_not_allowed' }, 405);

  const auth = await resolveAuthContext(req);
  if (!auth) return jsonRes({ error: 'unauthorized' }, 401);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return jsonRes({ error: 'invalid_json' }, 400); }

  const approvalId = typeof body.approvalId === 'string' ? body.approvalId.trim() : '';
  const decision = typeof body.decision === 'string' ? body.decision.trim().toLowerCase() : '';
  if (!approvalId || !['approve', 'reject', 'rollback'].includes(decision)) {
    return jsonRes({ error: 'invalid_request' }, 400);
  }

  const admin = createServiceClient();
  const { data: appr } = await admin
    .from('ss_ai_action_approvals')
    .select('*')
    .eq('id', approvalId)
    .eq('school_id', auth.schoolId)
    .maybeSingle();

  if (!appr) return jsonRes({ error: 'approval_not_found' }, 404);

  // Role authorization check
  const canApprove =
    auth.role === 'school' ||
    auth.role === 'superadmin' ||
    auth.role === 'principal' ||
    (auth.role === 'teacher' && appr.action_type === 'assign_homework');

  if (!canApprove) return jsonRes({ error: 'forbidden_approver_role' }, 403);

  const nowIso = new Date().toISOString();

  // REJECT
  if (decision === 'reject') {
    if (appr.status !== 'pending') return jsonRes({ error: 'already_processed', status: appr.status }, 409);
    await admin.from('ss_ai_action_approvals')
      .update({ status: 'rejected', reviewed_by_id: auth.actorId, reviewed_at: nowIso })
      .eq('id', approvalId).eq('school_id', auth.schoolId).eq('status', 'pending');
    await admin.from('ss_ai_audit_logs').insert({
      school_id: auth.schoolId, actor_role: auth.role, actor_id: auth.actorId,
      agent_name: appr.agent_name, event_type: 'action_rejected',
      details_json: { approvalId, action_type: appr.action_type },
    });
    return jsonRes({ ok: true, status: 'rejected', approvalId });
  }

  // ROLLBACK / COMPENSATION
  if (decision === 'rollback') {
    if (appr.status !== 'executed' || !appr.rollback_payload?.inserted_id || appr.target_table === 'none') {
      return jsonRes({ error: 'not_rollbackable' }, 409);
    }
    const delTable = appr.target_table;
    if (!['ss_notices', 'ss_homework', 'ss_ai_tasks'].includes(delTable)) {
      return jsonRes({ error: 'unsupported_rollback_table' }, 400);
    }
    const { error: delErr } = await admin.from(delTable)
      .delete()
      .eq('id', appr.rollback_payload.inserted_id)
      .eq('school_id', auth.schoolId);
    if (delErr) return jsonRes({ error: 'rollback_failed' }, 500);

    await admin.from('ss_ai_action_approvals')
      .update({ status: 'rolled_back', reviewed_by_id: auth.actorId, reviewed_at: nowIso })
      .eq('id', approvalId).eq('school_id', auth.schoolId);
    await admin.from('ss_ai_audit_logs').insert({
      school_id: auth.schoolId, actor_role: auth.role, actor_id: auth.actorId,
      agent_name: appr.agent_name, event_type: 'action_rolled_back',
      details_json: { approvalId, table: delTable, deletedId: appr.rollback_payload.inserted_id },
    });
    return jsonRes({ ok: true, status: 'rolled_back', approvalId });
  }

  // APPROVE & EXECUTE (atomic status='pending' claim prevents duplicate execution!)
  const { data: claimed } = await admin
    .from('ss_ai_action_approvals')
    .update({ status: 'approved', reviewed_by_id: auth.actorId, reviewed_at: nowIso })
    .eq('id', approvalId)
    .eq('school_id', auth.schoolId)
    .eq('status', 'pending')
    .select('id')
    .maybeSingle();

  if (!claimed) return jsonRes({ error: 'already_processed_or_duplicate' }, 409);

  const p = (appr.payload_json || {}) as Record<string, unknown>;
  let insertedId: string | null = null;
  let execErr: string | null = null;

  try {
    if (appr.action_type === 'create_notice') {
      const { data: ins, error } = await admin.from('ss_notices').insert({
        school_id: auth.schoolId,
        local_id: 'ai-nt-' + approvalId.slice(0, 8),
        title: String(p.title || 'School Notice').slice(0, 160),
        notice_date: String(p.date || nowIso.slice(0, 10)).slice(0, 10),
        body: String(p.body || '').slice(0, 3000),
      }).select('id').single();
      if (error) execErr = error.message;
      else insertedId = ins?.id || null;
    } else if (appr.action_type === 'assign_homework') {
      const cls = String(p.cls || '').slice(0, 40);
      if (auth.allowedClasses && !auth.allowedClasses.includes(cls)) {
        execErr = 'class_not_assigned_to_teacher';
      } else {
        const { data: ins, error } = await admin.from('ss_homework').insert({
          school_id: auth.schoolId,
          local_id: 'ai-hw-' + approvalId.slice(0, 8),
          cls,
          subject: String(p.subject || 'General').slice(0, 80),
          title: String(p.title || 'Homework').slice(0, 240),
          due: String(p.due || nowIso.slice(0, 10)).slice(0, 10),
          done_by: [],
        }).select('id').single();
        if (error) execErr = error.message;
        else insertedId = ins?.id || null;
      }
    } else if (appr.action_type === 'create_task') {
      const { data: ins, error } = await admin.from('ss_ai_tasks').insert({
        school_id: auth.schoolId,
        title: String(p.title || appr.preview_summary).slice(0, 180),
        description: String(p.description || '').slice(0, 1500),
        assigned_to_role: String(p.assigned_to_role || 'school'),
        priority: ['low', 'medium', 'high'].includes(String(p.priority)) ? String(p.priority) : 'medium',
        due_date: p.due_date ? String(p.due_date).slice(0, 10) : null,
        created_by_agent: appr.agent_name,
        source_conversation_id: appr.conversation_id || null,
      }).select('id').single();
      if (error) execErr = error.message;
      else insertedId = ins?.id || null;
    }
  } catch (e) {
    execErr = e instanceof Error ? e.message : 'execution_exception';
  }

  const finalStatus = execErr ? 'failed' : 'executed';
  await admin.from('ss_ai_action_approvals').update({
    status: finalStatus,
    executed_at: nowIso,
    execution_result: execErr ? { error: execErr } : { inserted_id: insertedId },
    rollback_payload: insertedId ? { inserted_id: insertedId, table: appr.target_table } : null,
  }).eq('id', approvalId).eq('school_id', auth.schoolId);

  await Promise.all([
    admin.from('ss_ai_audit_logs').insert({
      school_id: auth.schoolId, actor_role: auth.role, actor_id: auth.actorId,
      agent_name: appr.agent_name, event_type: execErr ? 'action_failed' : 'action_executed',
      details_json: { approvalId, action_type: appr.action_type, insertedId, error: execErr },
    }),
    admin.from('ss_audit_log').insert({
      school_id: auth.schoolId,
      local_id: 'ai-aud-' + approvalId.slice(0, 8),
      ts: nowIso,
      actor: `${auth.actorName} (${auth.role})`,
      action: `AI action approved: ${appr.action_type}`,
      details: appr.preview_summary,
    }),
  ]);

  if (execErr) return jsonRes({ error: execErr, status: 'failed' }, 400);
  return jsonRes({ ok: true, status: 'executed', approvalId, insertedId });
});
