// supabase/functions/ai-usage/index.ts — Tenant-Scoped AI Usage, Tasks, Approvals & History (Phase 6)

import { resolveAuthContext, createServiceClient } from '../_shared/auth.ts';
import { allowedDocLevelsForRole } from '../_shared/rag.ts';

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

  const [usageR, convR, apprR, taskR, docR] = await Promise.all([
    admin.from('ss_ai_usage_logs').select('est_cost_usd, tokens_in, tokens_out')
      .eq('school_id', auth.schoolId).gte('created_at', monthStart),
    admin.from('ss_ai_conversations').select('id, title, active_agent, updated_at')
      .eq('school_id', auth.schoolId).eq('actor_id', auth.actorId)
      .order('updated_at', { ascending: false }).limit(20),
    isAdmin
      ? admin.from('ss_ai_action_approvals').select('id, agent_name, action_type, target_table, preview_summary, status, created_at')
          .eq('school_id', auth.schoolId).order('created_at', { ascending: false }).limit(25)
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

  return jsonRes({
    ok: true,
    usage: {
      monthCount: uRows.length,
      cap: MONTHLY_SCHOOL_CAP,
      estCostUsd: Math.round(estCostUsd * 1_000_000) / 1_000_000,
    },
    conversations: convR.data || [],
    approvals: apprR.data || [],
    tasks: taskR.data || [],
    documents: docR.data || [],
  });
});
