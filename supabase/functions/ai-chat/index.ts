// supabase/functions/ai-chat/index.ts — Secure Enterprise AI Gateway (Phase 2)
// Pipeline: Auth -> Role/School Verification -> Rate Limit & Monthly Cap ->
//           Input Validation -> Prompt-Injection Check -> PII Redaction ->
//           Gemini API -> Persistence (Conversation/Messages/Usage/Audit).
// Never trusts school_id, role, or student_id from request body.

import { resolveAuthContext, createServiceClient } from '../_shared/auth.ts';
import { checkPromptInjection, redactPiiText } from '../_shared/redact.ts';
import { callGemini, callGeminiWithTools } from '../_shared/gemini.ts';
import type { GeminiCallResult } from '../_shared/gemini.ts';
import { resolveAgentForRequest, buildAgentSystemInstruction, istToday } from '../_shared/orchestrator.ts';
import { fetchAuthorizedContext, extractProposedAction, toolsForRole, toolsToFunctionDeclarations, executeToolCall, allToolCallsFailed } from '../_shared/tools.ts';
import { getSchoolMemory, formatMemoryForPrompt, extractRememberBlocks, rememberFact } from '../_shared/memory.ts';
import { allowedDocLevelsForRole, embedTextGemini } from '../_shared/rag.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-ss-session-token, x-ss-role',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const BURST_LIMIT_10M = 15;
const MONTHLY_SCHOOL_CAP = 500;

// v183: fail-closed reply. When the model called tools and EVERY call failed,
// a free-form final answer is a hallucination risk — the model invents the
// numbers it could not fetch (observed live 1 Dec 2026: "total enrollment
// of 1 student" for a school with 0 students). The handler returns this
// fixed text instead and skips the second Gemini call entirely, so no number
// can be invented.
const TOOL_LOOKUP_FAILED_REPLY =
  "Sorry — I couldn't retrieve the student details right now (the lookup failed). Please check the Students page, or try again.";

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

  // Retrieve verified school context + durable school memory + optional
  // tenant-isolated RAG knowledge chunks — all in parallel (no blocking chain).
  const allowedLevels = allowedDocLevelsForRole(auth.role);
  const [baseContext, docCheck, memoryRows] = await Promise.all([
    fetchAuthorizedContext(admin, auth, agent),
    admin.from('ss_school_documents').select('id', { count: 'exact', head: true })
      .eq('school_id', auth.schoolId).in('access_level', allowedLevels),
    getSchoolMemory(admin, auth.schoolId),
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

  const verifiedContext = baseContext + ragSnippet + formatMemoryForPrompt(memoryRows);
  const freshnessRule = '\n\nFRESHNESS RULE: Always report the latest live values from VERIFIED SCHOOL CONTEXT and TOOL RESULTS for today. Never repeat stale dates or outdated counts from earlier messages in conversation history.';
  const systemInstruction = buildAgentSystemInstruction(resolved.agent, auth.schoolName, auth.role, lang, verifiedContext) + freshnessRule;

  // CORE loop — tool round (native Gemini function calling). The model sees
  // ONLY the tools this role may use (parent: read-only). Reads execute in
  // parallel; writes stage an approval (Ask) — never execute in chat. If the
  // model makes no tool call, the plain-text flow below runs unchanged.
  const toolDecls = toolsToFunctionDeclarations(toolsForRole(auth.role));
  let toolResultsText = '';
  let toolCallsMade: Array<{ name: string; result: Record<string, unknown> }> = [];
  let toolStagedApproval: Record<string, unknown> | null = null;
  let toolTokensIn = 0, toolTokensOut = 0, toolLatencyMs = 0, toolModel = '';
  if (toolDecls.length) {
    const toolRound = await callGeminiWithTools({
      systemInstruction: systemInstruction + '\n\nTOOLS: You have function tools for school data. When the user asks for numbers, lists, or an action, call the right tool instead of guessing — report ONLY what the tools return. A write tool never writes directly: it stages an approval for a human. If the user asks you to remember something, emit a [REMEMBER]kind:key: value[/REMEMBER] block (kind = fact, preference, decision or note).',
      messages: [...history, { role: 'user', text: red.redacted }],
      tools: toolDecls,
      maxOutputTokens: 2048,
    });
    if (toolRound.ok && toolRound.functionCalls.length > 0) {
      toolTokensIn = toolRound.tokensIn;
      toolTokensOut = toolRound.tokensOut;
      toolLatencyMs = toolRound.latencyMs;
      toolModel = toolRound.model;
      const results = await Promise.all(toolRound.functionCalls.map(async (fc) => {
        const result = await executeToolCall(admin, auth, fc.name, fc.args, { conversationId, agent });
        // v183: an aliased call (e.g. invented `get_students`) runs the real
        // tool — the transcript and the action cards show the real tool used.
        return { name: (result as { resolvedTool?: string }).resolvedTool || fc.name, result };
      }));
      toolCallsMade = results;
      for (const r of results) {
        const staged = (r.result as { staged?: boolean; approval?: Record<string, unknown> }).staged;
        if (staged && !toolStagedApproval) toolStagedApproval = (r.result as { approval: Record<string, unknown> }).approval || null;
      }
      toolResultsText = '\n\nTOOL RESULTS (verified from the school database — use ONLY these values; if a tool returned an error, say so plainly and do not invent a replacement):\n' +
        results.map((r) => `${r.name}: ${JSON.stringify(r.result)}`).join('\n');
    }
  }

  // v183 fail-closed: the model called tools but EVERY call failed. A
  // free-form final answer here would let the model invent the numbers it
  // could not fetch, so skip the second Gemini call entirely and return the
  // fixed reply. The tool-round tokens/cost/latency still fold into the
  // usage totals below, and the fixed reply flows through the normal
  // persistence + usage + audit path unchanged.
  const allToolsFailed = allToolCallsFailed(toolCallsMade);
  // v182 Phase 0 defect #5: long outputs (lesson plans, 10-MCQ sets) were cut
  // off mid-sentence at the old 1536-token cap. Teacher gets the biggest budget.
  const maxTokens = agent === 'teacher' ? 4096 : 2048;
  const chatMessages: Array<{ role: 'user' | 'model'; text: string }> = [
    ...history,
    { role: 'user', text: red.redacted },
    ...(toolResultsText ? [{ role: 'user' as const, text: 'TOOL RESULTS for the question above:' + toolResultsText }] : []),
  ];
  let aiRes: GeminiCallResult;
  if (allToolsFailed) {
    aiRes = {
      ok: true,
      text: TOOL_LOOKUP_FAILED_REPLY,
      model: toolModel || 'gemini-3.1-flash-lite-preview',
      tokensIn: 0,
      tokensOut: 0,
      estCostUsd: 0,
      latencyMs: 0,
      finishReason: 'STOP',
    };
  } else {
    aiRes = await callGemini({
      systemInstruction,
      messages: chatMessages,
      maxOutputTokens: maxTokens,
    });
  }
  // Fold the tool round's tokens/cost/latency into the call totals.
  if (toolCallsMade.length) {
    aiRes = {
      ...aiRes,
      tokensIn: aiRes.tokensIn + toolTokensIn,
      tokensOut: aiRes.tokensOut + toolTokensOut,
      estCostUsd: aiRes.estCostUsd + (toolTokensIn * 0.10 / 1_000_000 + toolTokensOut * 0.40 / 1_000_000),
      latencyMs: aiRes.latencyMs + toolLatencyMs,
    };
  }

  // Truncation continuation: if Gemini stopped at the token cap, ask it once
  // to continue exactly where it stopped instead of returning half a reply.
  if (aiRes.ok && aiRes.finishReason === 'MAX_TOKENS' && aiRes.text.length > 0) {
    const cont = await callGemini({
      systemInstruction,
      messages: [
        ...chatMessages,
        { role: 'model', text: aiRes.text },
        { role: 'user', text: 'Continue exactly where the previous reply stopped. Do not repeat anything already written.' },
      ],
      maxOutputTokens: maxTokens,
    });
    if (cont.ok && cont.text) {
      aiRes = {
        ...aiRes,
        text: aiRes.text + '\n' + cont.text,
        tokensIn: aiRes.tokensIn + cont.tokensIn,
        tokensOut: aiRes.tokensOut + cont.tokensOut,
        estCostUsd: aiRes.estCostUsd + cont.estCostUsd,
        latencyMs: aiRes.latencyMs + cont.latencyMs,
        finishReason: cont.finishReason,
      };
    }
  }

  // CORE memory write-back: only when the user explicitly asked to remember
  // something. The [REMEMBER] blocks are stripped from the reply shown to the
  // user; the facts land in ss_ai_memory for the next conversation.
  if (aiRes.ok && /\bremember\b|याद रख/i.test(rawMessage)) {
    const rememberBlocks = extractRememberBlocks(aiRes.text);
    if (rememberBlocks.length) {
      aiRes = { ...aiRes, text: aiRes.text.replace(/\[REMEMBER\][\s\S]*?\[\/REMEMBER\]/gi, '').trim() };
      await Promise.all(rememberBlocks.map((b) => rememberFact(admin, auth.schoolId, b.kind, b.key, b.value, 'chat')));
    }
  }

  // Extract optional write proposal & stage in ss_ai_action_approvals (NEVER auto-execute!)
  // v182 Phase 0 defect #8: staging used to depend entirely on the model emitting
  // a [PROPOSE_ACTION] block. When it omitted the block (most fee reminders,
  // homework, tasks), no approval was ever created and the "human-in-the-loop"
  // flow was text-only. Deterministic fallbacks below stage a draft from the
  // model's own complete reply whenever the user's intent clearly asked for one.
  const istDate = istToday().iso;
  const parsedOut = aiRes.ok ? extractProposedAction(aiRes.text) : { cleanText: '', proposal: null };
  let proposalToStage = parsedOut.proposal;
  // v183: never stage a proposal from the fail-closed fixed reply — the
  // apology text must not become a notice/homework/task body.
  if (aiRes.ok && !allToolsFailed && !proposalToStage && auth.role !== 'parent' && parsedOut.cleanText.length >= 40) {
    const canWrite = auth.role === 'school' || auth.role === 'principal' || auth.role === 'superadmin' || auth.role === 'staff' || auth.role === 'teacher';
    if (canWrite && agent === 'operations' &&
      (/\b(draft|write|create|publish|issue|prepare)\b[\s\S]{0,50}\b(notice|circular|announcement)\b/i.test(rawMessage) || /नोटिस|सूचना|अवकाश/.test(rawMessage))) {
      const subjMatch = /(?:Subject|विषय)\s*[:：-]\s*([^\n*]+)/i.exec(parsedOut.cleanText);
      const autoTitle = (subjMatch ? subjMatch[1].trim() : red.redacted).replace(/[*#]/g, '').trim().slice(0, 120) || 'School Notice';
      proposalToStage = {
        action_type: 'create_notice',
        target_table: 'ss_notices',
        preview_summary: `Publish notice: ${autoTitle.slice(0, 90)}`,
        payload: { title: autoTitle, date: istDate, body: parsedOut.cleanText.slice(0, 3000) },
      };
    } else if (canWrite && agent === 'teacher' && /\b(homework|होमवर्क)\b/i.test(rawMessage)) {
      const clsMatch = /(?:class|कक्षा|cls)\s*([0-9]{1,2})\s*([A-Za-z])?/i.exec(rawMessage);
      const subjList = ['Maths', 'Mathematics', 'Science', 'English', 'Hindi', 'Social Science', 'SST', 'Computer', 'Sanskrit', 'Urdu'];
      const subjHit = subjList.find((s) => new RegExp(`\\b${s}\\b`, 'i').test(rawMessage));
      if (clsMatch && subjHit) {
        const cls = clsMatch[1] + (clsMatch[2] ? '-' + clsMatch[2].toUpperCase() : '');
        proposalToStage = {
          action_type: 'assign_homework',
          target_table: 'ss_homework',
          preview_summary: `Assign ${cls} ${subjHit} homework`,
          payload: { cls, subject: subjHit, title: parsedOut.cleanText.slice(0, 240), due: istDate },
        };
      }
    } else if (canWrite && /\b(create|add|new)\b[\s\S]{0,40}\b(task|follow[- ]?up)\b/i.test(rawMessage)) {
      const firstLine = parsedOut.cleanText.split('\n').find((l) => l.trim().length > 3) || red.redacted;
      proposalToStage = {
        action_type: 'create_task',
        target_table: 'ss_ai_tasks',
        preview_summary: `Create task: ${firstLine.replace(/[*#]/g, '').trim().slice(0, 90)}`,
        payload: { title: firstLine.replace(/[*#]/g, '').trim().slice(0, 180), description: parsedOut.cleanText.slice(0, 1500), priority: 'medium' },
      };
    } else if (canWrite && agent === 'finance' && /\b(remind|reminder|रिमाइंडर|बकाया)\b/i.test(rawMessage)) {
      proposalToStage = {
        action_type: 'draft_fee_reminder',
        target_table: 'none',
        preview_summary: 'Fee reminder draft (amounts from verified context only)',
        payload: { summary: red.redacted.slice(0, 120), body: parsedOut.cleanText.slice(0, 3000) },
      };
    }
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
  // A write tool in the tool round may already have staged an approval
  // (same shape) — surface it so the client shows the approval card.
  if (!stagedApproval && toolStagedApproval) stagedApproval = toolStagedApproval;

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
    // CORE loop: which tools ran and what they returned (verified DB values).
    // The client shows these as action cards; staged writes show as approvals.
    toolCalls: toolCallsMade.map((t) => ({
      name: t.name,
      ok: (t.result as { ok?: boolean }).ok === true,
      staged: Boolean((t.result as { staged?: boolean }).staged),
      executed: Boolean((t.result as { executed?: boolean }).executed),
    })),
    usage: {
      model: toolModel || aiRes.model,
      tokensIn: aiRes.tokensIn,
      tokensOut: aiRes.tokensOut,
      estCostUsd: aiRes.estCostUsd,
      latencyMs: aiRes.latencyMs,
    },
  });
});
