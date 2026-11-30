// supabase/functions/ai-chat/index.ts — Secure Enterprise AI Gateway (Phase 2)
// Pipeline: Auth -> Role/School Verification -> Rate Limit & Monthly Cap ->
//           Input Validation -> Prompt-Injection Check -> PII Redaction ->
//           Gemini API -> Persistence (Conversation/Messages/Usage/Audit).
// Never trusts school_id, role, or student_id from request body.

import { resolveAuthContext, createServiceClient } from '../_shared/auth.ts';
import { checkPromptInjection, redactPiiText } from '../_shared/redact.ts';
import { callGemini } from '../_shared/gemini.ts';
import { resolveAgentForRequest, buildAgentSystemInstruction } from '../_shared/orchestrator.ts';
import { fetchAuthorizedContext, extractProposedAction } from '../_shared/tools.ts';
import { allowedDocLevelsForRole, embedTextGemini } from '../_shared/rag.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-ss-session-token, x-ss-role',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const BURST_LIMIT_10M = 15;
const MONTHLY_SCHOOL_CAP = 500;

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

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return jsonRes({ error: 'invalid_json' }, 400);
  }

  const rawMessage = typeof payload.message === 'string' ? payload.message.trim() : '';
  if (!rawMessage || rawMessage.length > 4000) {
    return jsonRes({ error: 'invalid_message_length' }, 400);
  }

  const requestedAgent = typeof payload.agent === 'string' ? payload.agent.trim().toLowerCase() : 'auto';
  const resolved = resolveAgentForRequest(rawMessage, auth.role, requestedAgent);
  if (!resolved) {
    return jsonRes({ error: 'agent_forbidden_for_role', role: auth.role }, 403);
  }
  const agent = resolved.agent.id;
  const lang: 'en' | 'hi' = payload.lang === 'hi' ? 'hi' : 'en';
  const admin = createServiceClient();

  // Rate limit: 15 requests per 10 minutes per actor + 500 requests/month per school
  const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();
  const [burstRes, monthRes] = await Promise.all([
    admin.from('ss_ai_usage_logs').select('id', { count: 'exact', head: true })
      .eq('school_id', auth.schoolId).eq('actor_id', auth.actorId).gte('created_at', tenMinAgo),
    admin.from('ss_ai_usage_logs').select('id', { count: 'exact', head: true })
      .eq('school_id', auth.schoolId).gte('created_at', monthStart),
  ]);

  if ((burstRes.count || 0) >= BURST_LIMIT_10M) {
    return jsonRes({ error: 'rate_limit_exceeded', retry_after_sec: 60 }, 429);
  }
  if ((monthRes.count || 0) >= MONTHLY_SCHOOL_CAP) {
    return jsonRes({ error: 'monthly_school_cap_reached', cap: MONTHLY_SCHOOL_CAP }, 429);
  }

  // Prompt-injection check + PII redaction
  const inj = checkPromptInjection(rawMessage);
  const red = redactPiiText(inj.sanitized);

  if (inj.flagged) {
    await admin.from('ss_ai_audit_logs').insert({
      school_id: auth.schoolId,
      actor_role: auth.role,
      actor_id: auth.actorId,
      agent_name: agent,
      event_type: 'prompt_injection_blocked',
      prompt_injection_flag: true,
      redaction_applied: red.changed,
      details_json: { reasons: inj.reasons },
    });
    return jsonRes({
      error: 'prompt_rejected_security',
      message: 'This request cannot be processed due to security policy.',
    }, 400);
  }

  // Ensure or create conversation scoped strictly to (school_id, actor_id)
  let conversationId = typeof payload.conversationId === 'string' ? payload.conversationId : '';
  if (conversationId) {
    const { data: existing } = await admin.from('ss_ai_conversations')
      .select('id').eq('id', conversationId).eq('school_id', auth.schoolId).eq('actor_id', auth.actorId).maybeSingle();
    if (!existing) conversationId = '';
  }
  if (!conversationId) {
    const { data: created } = await admin.from('ss_ai_conversations').insert({
      school_id: auth.schoolId,
      actor_role: auth.role,
      actor_id: auth.actorId,
      title: red.redacted.slice(0, 80),
      active_agent: agent,
    }).select('id').single();
    conversationId = created?.id || '';
  }

  // Load recent conversation history (last 8 messages) for context
  const { data: histRows } = conversationId
    ? await admin.from('ss_ai_messages')
        .select('sender, content')
        .eq('conversation_id', conversationId)
        .eq('school_id', auth.schoolId)
        .order('created_at', { ascending: false })
        .limit(8)
    : { data: [] };

  const history = (histRows || []).reverse().map((m: { sender: string; content: string }) => ({
    role: (m.sender === 'assistant' ? 'model' : 'user') as 'user' | 'model',
    text: m.content,
  }));

  // Retrieve verified school context + optional tenant-isolated RAG knowledge chunks
  const allowedLevels = allowedDocLevelsForRole(auth.role);
  const [baseContext, docCheck] = await Promise.all([
    fetchAuthorizedContext(admin, auth, agent),
    admin.from('ss_school_documents').select('id', { count: 'exact', head: true })
      .eq('school_id', auth.schoolId).in('access_level', allowedLevels),
  ]);

  let ragSnippet = '';
  if ((docCheck.count || 0) > 0) {
    const emb = await embedTextGemini(red.redacted);
    if (emb) {
      const { data: matches } = await admin.rpc('ss_ai_search_chunks', {
        p_school_id: auth.schoolId,
        p_embedding: `[${emb.join(',')}]`,
        p_access_levels: allowedLevels,
        p_limit: 3,
      });
      const good = (matches || []).filter((m: { similarity: number }) => Number(m.similarity) >= 0.42);
      if (good.length) {
        ragSnippet = '\n\nSCHOOL KNOWLEDGE BASE EXCERPTS:\n' + good.map((g: { title?: string; content: string }) =>
          `[${g.title || 'School Doc'}]: ${g.content}`
        ).join('\n');
      }
    }
    if (!ragSnippet) {
      const words = red.redacted.replace(/[%_'"\\]/g, ' ').split(/\s+/).filter((w) => w.length >= 4).slice(0, 3);
      if (words.length) {
        const { data: kw } = await admin.from('ss_school_document_chunks')
          .select('content, ss_school_documents!inner(title, access_level)')
          .eq('school_id', auth.schoolId)
          .ilike('content', `%${words[0]}%`)
          .limit(3);
        const okKw = (kw || []).filter((d: { ss_school_documents?: { access_level?: string } }) =>
          allowedLevels.includes(d.ss_school_documents?.access_level || '')
        );
        if (okKw.length) {
          ragSnippet = '\n\nSCHOOL KNOWLEDGE BASE EXCERPTS:\n' + okKw.map((g: { content: string; ss_school_documents?: { title?: string } }) =>
            `[${g.ss_school_documents?.title || 'School Doc'}]: ${g.content}`
          ).join('\n');
        }
      }
    }
  }

  const verifiedContext = baseContext + ragSnippet;
  const systemInstruction = buildAgentSystemInstruction(resolved.agent, auth.schoolName, auth.role, lang, verifiedContext);

  const aiRes = await callGemini({
    systemInstruction,
    messages: [...history, { role: 'user', text: red.redacted }],
  });

  // Extract optional write proposal & stage in ss_ai_action_approvals (NEVER auto-execute!)
  const parsedOut = aiRes.ok ? extractProposedAction(aiRes.text) : { cleanText: '', proposal: null };
  let proposalToStage = parsedOut.proposal;
  if (
    aiRes.ok &&
    !proposalToStage &&
    agent === 'operations' &&
    (auth.role === 'school' || auth.role === 'principal' || auth.role === 'superadmin' || auth.role === 'staff') &&
    (/\b(draft|write|create|publish|issue|prepare)\b[\s\S]{0,50}\b(notice|circular|announcement)\b/i.test(rawMessage) ||
      /नोटिस|सूचना|अवकाश/.test(rawMessage)) &&
    parsedOut.cleanText.length >= 40
  ) {
    const subjMatch = /(?:Subject|विषय)\s*[:：-]\s*([^\n*]+)/i.exec(parsedOut.cleanText);
    const autoTitle = (subjMatch ? subjMatch[1].trim() : red.redacted).replace(/[*#]/g, '').trim().slice(0, 120) || 'School Notice';
    proposalToStage = {
      action_type: 'create_notice',
      target_table: 'ss_notices',
      preview_summary: `Publish notice: ${autoTitle.slice(0, 90)}`,
      payload: {
        title: autoTitle,
        date: new Date().toISOString().slice(0, 10),
        body: parsedOut.cleanText.slice(0, 3000),
      },
    };
  }

  let stagedApproval: Record<string, unknown> | null = null;
  if (aiRes.ok && proposalToStage && auth.role !== 'parent') {
    const idemKey = `${auth.schoolId}:${conversationId || 'single'}:${proposalToStage.action_type}:${Date.now()}`;
    const { data: apprRow } = await admin.from('ss_ai_action_approvals').insert({
      school_id: auth.schoolId,
      conversation_id: conversationId || null,
      requested_by_role: auth.role,
      requested_by_id: auth.actorId,
      agent_name: agent,
      action_type: proposalToStage.action_type,
      target_table: proposalToStage.target_table,
      preview_summary: proposalToStage.preview_summary,
      payload_json: proposalToStage.payload,
      idempotency_key: idemKey,
      status: 'pending',
    }).select('id, action_type, preview_summary, status').maybeSingle();
    stagedApproval = apprRow || null;
  }

  // Persist user & assistant messages, update conversation timestamp, usage, and audit log
  if (conversationId) {
    await Promise.all([
      admin.from('ss_ai_conversations').update({ updated_at: new Date().toISOString(), active_agent: agent })
        .eq('id', conversationId).eq('school_id', auth.schoolId),
      admin.from('ss_ai_messages').insert([
        {
          school_id: auth.schoolId,
          conversation_id: conversationId,
          sender: 'user',
          agent_name: agent,
          content: red.redacted,
          structured_json: null,
          tokens_in: 0,
          tokens_out: 0,
          latency_ms: 0,
        },
        ...(aiRes.ok ? [{
          school_id: auth.schoolId,
          conversation_id: conversationId,
          sender: 'assistant',
          agent_name: agent,
          content: parsedOut.cleanText,
          structured_json: stagedApproval ? { stagedApproval } : null,
          tokens_in: aiRes.tokensIn,
          tokens_out: aiRes.tokensOut,
          latency_ms: aiRes.latencyMs,
        }] : []),
      ]),
    ]);
  }

  await Promise.all([
    admin.from('ss_ai_usage_logs').insert({
      school_id: auth.schoolId,
      actor_role: auth.role,
      actor_id: auth.actorId,
      agent_name: agent,
      model: aiRes.model,
      tokens_in: aiRes.tokensIn,
      tokens_out: aiRes.tokensOut,
      est_cost_usd: aiRes.estCostUsd,
      latency_ms: aiRes.latencyMs,
      status: aiRes.ok ? 'ok' : (aiRes.error || 'error'),
    }),
    admin.from('ss_ai_audit_logs').insert({
      school_id: auth.schoolId,
      actor_role: auth.role,
      actor_id: auth.actorId,
      agent_name: agent,
      event_type: aiRes.ok ? 'ai_chat_ok' : 'ai_chat_error',
      prompt_injection_flag: false,
      redaction_applied: red.changed,
      details_json: { conversationId, model: aiRes.model, error: aiRes.error || null },
    }),
  ]);

  if (!aiRes.ok) {
    const status = aiRes.error === 'gemini_api_key_not_configured' ? 503 : 502;
    return jsonRes({ error: aiRes.error || 'ai_provider_error', conversationId }, status);
  }

  return jsonRes({
    ok: true,
    conversationId,
    agent,
    reply: parsedOut.cleanText,
    stagedApproval,
    usage: {
      model: aiRes.model,
      tokensIn: aiRes.tokensIn,
      tokensOut: aiRes.tokensOut,
      estCostUsd: aiRes.estCostUsd,
      latencyMs: aiRes.latencyMs,
    },
  });
});
