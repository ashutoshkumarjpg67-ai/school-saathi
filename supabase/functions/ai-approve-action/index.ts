// supabase/functions/ai-approve-action/index.ts — Hybrid Action Approval, Execution & Rollback (Phase 6)
// Enforces explicit human approval before any AI-proposed write executes.
// Guarantees atomic idempotency (status='pending' guard), audit trails, and rollback compensation.

import { resolveAuthContext, createServiceClient } from '../_shared/auth.ts';
import { executeWriteAction } from '../_shared/tools.ts';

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
    // v182 CORE: rollback now supports multi-row writes (mark_attendance
    // stores inserted_ids) and the new write tables (students, fee records,
    // exams, attendance). Single-row rows keep the old inserted_id shape.
    const delIds: string[] = Array.isArray(appr.rollback_payload?.inserted_ids) && appr.rollback_payload.inserted_ids.length
      ? appr.rollback_payload.inserted_ids
      : (appr.rollback_payload?.inserted_id ? [appr.rollback_payload.inserted_id] : []);
    if (appr.status !== 'executed' || !delIds.length || appr.target_table === 'none') {
      return jsonRes({ error: 'not_rollbackable' }, 409);
    }
    const delTable = appr.target_table;
    if (!['ss_notices', 'ss_homework', 'ss_ai_tasks', 'ss_students', 'ss_fee_records', 'ss_exams', 'ss_attendance'].includes(delTable)) {
      return jsonRes({ error: 'unsupported_rollback_table' }, 400);
    }
    const { error: delErr } = await admin.from(delTable)
      .delete()
      .in('id', delIds)
      .eq('school_id', auth.schoolId);
    if (delErr) return jsonRes({ error: 'rollback_failed' }, 500);

    await admin.from('ss_ai_action_approvals')
      .update({ status: 'rolled_back', reviewed_by_id: auth.actorId, reviewed_at: nowIso })
      .eq('id', approvalId).eq('school_id', auth.schoolId);
    await admin.from('ss_ai_audit_logs').insert({
      school_id: auth.schoolId, actor_role: auth.role, actor_id: auth.actorId,
      agent_name: appr.agent_name, event_type: 'action_rolled_back',
      details_json: { approvalId, table: delTable, deletedId: delIds[0], deletedCount: delIds.length },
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

  // v182 Phase 0 defect #8: a fee-reminder approval used to fall through with
  // no branch and report "executed" while doing nothing. A fee reminder is a
  // DRAFT ONLY — approving it marks the draft approved; nothing is ever sent
  // from here (no WhatsApp integration in this build; see CORE.md hook).
  if (appr.action_type === 'draft_fee_reminder') {
    await admin.from('ss_ai_action_approvals').update({
      status: 'executed',
      executed_at: nowIso,
      execution_result: { draft_only: true, note: 'Draft approved — no message sent. Send manually via wa.me link.' },
      rollback_payload: null,
    }).eq('id', approvalId).eq('school_id', auth.schoolId);
    await Promise.all([
      admin.from('ss_ai_audit_logs').insert({
        school_id: auth.schoolId, actor_role: auth.role, actor_id: auth.actorId,
        agent_name: appr.agent_name, event_type: 'action_executed',
        details_json: { approvalId, action_type: appr.action_type, draftOnly: true },
      }),
      admin.from('ss_audit_log').insert({
        school_id: auth.schoolId,
        local_id: 'ai-aud-' + approvalId.slice(0, 8),
        ts: nowIso,
        actor: `${auth.actorName} (${auth.role})`,
        action: `AI action approved: ${appr.action_type} (draft only)`,
        details: appr.preview_summary,
      }),
    ]);
    return jsonRes({ ok: true, status: 'executed', approvalId, insertedId: null, draftOnly: true, verified: true });
  }

  // CORE (v182): all approved writes execute through the single shared
  // executor in _shared/tools.ts (executeWriteAction) — the same code the
  // automation runner uses for Always Allow. Every branch ends with a
  // verification re-read; a write that cannot be verified fails instead of
  // claiming "executed". The draft_fee_reminder early-return above stays:
  // a fee reminder is draft-only and never sends anything.
  let insertedIds: string[] | null = null;
  let verifiedWrite = false;
  try {
    // Preserve the task executor's audit fields when the payload lacks them.
    if (appr.action_type === 'create_task') {
      if (!p.created_by_agent) p.created_by_agent = appr.agent_name;
      if (!p.source_conversation_id) p.source_conversation_id = appr.conversation_id || null;
      if (!p.title) p.title = appr.preview_summary;
    }
    const exec = await executeWriteAction(admin, auth, appr.action_type, p, approvalId);
    if (!exec.ok) {
      execErr = exec.error || 'execution_failed';
    } else {
      insertedId = exec.insertedId || null;
      insertedIds = exec.insertedIds || null;
      verifiedWrite = exec.verified === true || exec.draftOnly === true;
      if (!verifiedWrite && !exec.draftOnly) execErr = 'verification_failed';
    }
  } catch (e) {
    execErr = e instanceof Error ? e.message : 'execution_exception';
  }

  const finalStatus = execErr ? 'failed' : 'executed';
  await admin.from('ss_ai_action_approvals').update({
    status: finalStatus,
    executed_at: nowIso,
    execution_result: execErr ? { error: execErr } : { inserted_id: insertedId, verified: verifiedWrite },
    rollback_payload: insertedId ? { inserted_id: insertedId, inserted_ids: insertedIds, table: appr.target_table } : null,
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
  return jsonRes({ ok: true, status: 'executed', approvalId, insertedId, verified: verifiedWrite });
});
