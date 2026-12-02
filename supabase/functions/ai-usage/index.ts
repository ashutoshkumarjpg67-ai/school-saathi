// supabase/functions/ai-usage/index.ts — Tenant-Scoped AI Usage, Tasks, Approvals & History (Phase 6)

import { resolveAuthContext, createServiceClient } from '../_shared/auth.ts';
import { allowedDocLevelsForRole } from '../_shared/rag.ts';
import { mergeApprovals, PENDING_APPROVALS_LIMIT, RECENT_APPROVALS_LIMIT, type ApprovalRow } from '../_shared/approvals.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-ss-session-token, x-ss-role',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

const MONTHLY_SCHOOL_CAP = 500;

function jsonRes(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const auth = await resolveAuthContext(req);
  if (!auth) return jsonRes({ error: 'unauthorized' }, 401);

  const admin = createServiceClient();
  const reqUrl = new URL(req.url);
  const convId = (reqUrl.searchParams.get('conversationId') || '').trim();
  if (convId) {
    const { data: conv } = await admin.from('ss_ai_conversations')
      .select('id, title, active_agent')
      .eq('id', convId).eq('school_id', auth.schoolId).eq('actor_id', auth.actorId)
      .maybeSingle();
    if (!conv) return jsonRes({ error: 'conversation_not_found' }, 404);
    const { data: msgs } = await admin.from('ss_ai_messages')
      .select('sender, agent_name, content, structured_json, created_at')
      .eq('conversation_id', convId).eq('school_id', auth.schoolId)
      .order('created_at', { ascending: true }).limit(60);
    return jsonRes({ ok: true, conversation: conv, messages: msgs || [] });
  }

  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();
  const isAdmin = auth.role === 'school' || auth.role === 'principal' || auth.role === 'superadmin';
  const allowedLevels = allowedDocLevelsForRole(auth.role);

  const [usageR, convR, apprPendR, apprRecentR, taskR, docR] = await Promise.all([
    admin.from('ss_ai_usage_logs').select('est_cost_usd, tokens_in, tokens_out, latency_ms, created_at')
      .eq('school_id', auth.schoolId).gte('created_at', monthStart)
      .order('created_at', { ascending: false }),
    admin.from('ss_ai_conversations').select('id, title, active_agent, updated_at')
      .eq('school_id', auth.schoolId).eq('actor_id', auth.actorId)
      .order('updated_at', { ascending: false }).limit(20),
    // v186 Batch 2: pending approvals are fetched separately (limit 100)
    // so an older pending row can never be pushed out of the window by
    // newer decided rows — the 1 Dec live verification found exactly
    // that loss (row 26+ vanished, UI counted 0 pending).
    isAdmin
      ? admin.from('ss_ai_action_approvals').select('id, agent_name, action_type, target_table, preview_summary, status, created_at')
          .eq('school_id', auth.schoolId).eq('status', 'pending').order('created_at', { ascending: false }).limit(PENDING_APPROVALS_LIMIT)
      : Promise.resolve({ data: [] }),
    isAdmin
      ? admin.from('ss_ai_action_approvals').select('id, agent_name, action_type, target_table, preview_summary, status, created_at')
          .eq('school_id', auth.schoolId).order('created_at', { ascending: false }).limit(RECENT_APPROVALS_LIMIT)
      : Promise.resolve({ data: [] }),
    isAdmin
      ? admin.from('ss_ai_tasks').select('id, title, priority, status, due_date, created_by_agent')
          .eq('school_id', auth.schoolId).order('created_at', { ascending: false }).limit(25)
      : Promise.resolve({ data: [] }),
    admin.from('ss_school_documents').select('id, title, category, access_level, created_at')
      .eq('school_id', auth.schoolId).in('access_level', allowedLevels)
      .order('created_at', { ascending: false }).limit(50),
  ]);

  const uRows = usageR.data || [];
  const estCostUsd = uRows.reduce((s: number, r: { est_cost_usd: number }) => s + Number(r.est_cost_usd || 0), 0);
  // v182 performance: latency is logged per call and shown in Settings/Usage
  // so slowness is visible, not hidden. Rows are ordered newest-first.
  const latRows = uRows.filter((r: { latency_ms?: number }) => Number(r.latency_ms || 0) > 0);
  const lastLatencyMs = latRows.length ? Number(latRows[0].latency_ms || 0) : 0;
  const avgLatencyMs = latRows.length
    ? Math.round(latRows.reduce((s: number, r: { latency_ms?: number }) => s + Number(r.latency_ms || 0), 0) / latRows.length)
    : 0;
  // v182 Phase 0 defect #10: the UI showed "0 / 500" with no model or key
  // status, so nobody could tell whether AI was even configured. The count
  // itself is server-side (rows in ss_ai_usage_logs this month); model is
  // the latest model used, keyConfigured is a boolean only — never the key.
  const { data: latestModelRow } = await admin.from('ss_ai_usage_logs')
    .select('model').eq('school_id', auth.schoolId)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  const keyConfigured = !!(Deno.env.get('GEMINI_API_KEY') || '').trim();

  return jsonRes({
    ok: true,
    usage: {
      monthCount: uRows.length,
      cap: MONTHLY_SCHOOL_CAP,
      estCostUsd: Math.round(estCostUsd * 1_000_000) / 1_000_000,
      model: (latestModelRow as { model?: string } | null)?.model || 'gemini-3.1-flash-lite-preview',
      keyConfigured,
      lastLatencyMs,
      avgLatencyMs,
    },
    conversations: convR.data || [],
    approvals: mergeApprovals(
      ((apprPendR.data || []) as ApprovalRow[]),
      ((apprRecentR.data || []) as ApprovalRow[]),
    ),
    tasks: taskR.data || [],
    documents: docR.data || [],
  });
});
