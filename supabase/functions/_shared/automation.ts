// supabase/functions/_shared/automation.ts — Scheduled automation (CORE.md layer 5, Phase 2)
// Runs the 8 automation tasks on the same CORE loop as chat: verified context
// + memory + native function calling. Drafts/approvals only — NOTHING sends.
// WhatsApp is NOT built here; when it is, it plugs into ONE marked step in
// the runner (see ai-automation-runner/index.ts). Until then every run ends
// as an in-app draft/approval/task or a logged skip.
//
// Permissions (ss_ai_automation_settings, default Ask):
//   ask          -> write tools stage an approval (draft_created)
//   always_allow -> write tools execute + verify (ok)
//   not_allow    -> task skipped and logged
// Global kill switch (ss_ai_automation_global.paused) skips every task.
// Idempotency: one run per (school, task, IST date) — a retry can never
// act twice (unique ss_ai_automation_runs.idempotency_key).

import { istToday, AGENTS } from './orchestrator.ts';
import { buildAgentSystemInstruction } from './orchestrator.ts';
import { fetchAuthorizedContext, toolsForRole, toolsToFunctionDeclarations, executeToolCall } from './tools.ts';
import { getSchoolMemory, formatMemoryForPrompt } from './memory.ts';
import { getTaskPermission, isAutomationPaused } from './permissions.ts';
import { callGemini, callGeminiWithTools } from './gemini.ts';
import type { AuthContext } from './auth.ts';

export interface AutomationTaskDef {
  agent: string;
  titleEn: string;
  titleHi: string;
  prompt: (dateIso: string, session: string) => string;
}

export const AUTOMATION_TASKS: Record<string, AutomationTaskDef> = {
  principal_briefing: {
    agent: 'principal',
    titleEn: 'Principal daily briefing',
    titleHi: 'प्रिंसिपल दैनिक ब्रीफिंग',
    prompt: (d) => `Give today's school briefing for ${d} (IST). Use the dashboard summary tool for real numbers — students, attendance, fees, pending admissions and approvals. End with a short list of the 3 most important actions for today. End your reply with a line: OUTCOME: report`,
  },
  finance_reminder: {
    agent: 'finance',
    titleEn: 'Fee reminder drafts',
    titleHi: 'फीस रिमाइंडर ड्राफ्ट',
    prompt: (d) => `Draft fee reminders for ${d} (IST) for the classes/students with the largest pending dues. Use the fee-dues tool for real amounts — never invent a student, class or amount. Produce ONE reminder draft per class (Hindi + English). The drafts are for human approval only — nothing is sent. End your reply with a line: OUTCOME: draft`,
  },
  absence_alert: {
    agent: 'operations',
    titleEn: 'Absence alerts',
    titleHi: 'अनुपस्थिति अलर्ट',
    prompt: (d) => `List the students absent yesterday (${d} is today, IST — check yesterday's attendance) by class, using the attendance tool. If nobody was absent, say so plainly and end with: OUTCOME: none. Otherwise draft a short absence follow-up note per class. End your reply with a line: OUTCOME: report`,
  },
  homework_notice: {
    agent: 'teacher',
    titleEn: 'Homework notices',
    titleHi: 'होमवर्क नोटिस',
    prompt: (d) => `Check today's homework list for ${d} (IST) using the homework tool. Draft a reminder notice (Hindi + English) for classes that have homework due tomorrow, listing subject and title. If no homework is due tomorrow, say so plainly and end with: OUTCOME: none. Otherwise end with: OUTCOME: draft`,
  },
  admission_followup: {
    agent: 'admission',
    titleEn: 'Admission follow-ups',
    titleHi: 'एडमिशन फॉलो-अप',
    prompt: (d) => `Summarise pending admission requests for ${d} (IST) using the admission context, and draft a polite follow-up message (Hindi + English) for the pending applicants, including the document checklist. If there are no pending requests, say so plainly and end with: OUTCOME: none. Otherwise end with: OUTCOME: draft`,
  },
  holiday_notice: {
    agent: 'operations',
    titleEn: 'Holiday notices',
    titleHi: 'छुट्टी नोटिस',
    prompt: (d) => `Check the holiday list for the next 7 days from ${d} (IST) using the notices context. If a holiday falls in that window, draft a holiday notice (Hindi + English) for it. If no holiday is coming, say so plainly and end with: OUTCOME: none. Otherwise end with: OUTCOME: draft`,
  },
  academic_report: {
    agent: 'academic',
    titleEn: 'Academic reports',
    titleHi: 'शैक्षणिक रिपोर्ट',
    prompt: (d) => `Give a short academic report for ${d} (IST): subject-wise averages and students below 40% from the verified context. Never invent marks. End with the 3 weakest class-subject pairs and one suggested action each. End your reply with a line: OUTCOME: report`,
  },
  timetable_conflict: {
    agent: 'timetable',
    titleEn: 'Timetable conflict checks',
    titleHi: 'टाइमटेबल टकराव जाँच',
    prompt: (d) => `Check the weekly timetable for teacher double-bookings for the week of ${d} (IST) using the timetable tool. If there are no conflicts, say so plainly and end with: OUTCOME: none. Otherwise list each conflict (day, period, teacher, classes) and suggest a fix. End your reply with a line: OUTCOME: report`,
  },
};

export function buildIdempotencyKey(schoolId: string, taskKey: string, dateIso: string): string {
  return `${schoolId}:${taskKey}:${dateIso}`;
}

export interface ModelCalls {
  callWithTools: typeof callGeminiWithTools;
  callText: typeof callGemini;
}

export interface TaskRunResult {
  status: 'ok' | 'failed' | 'skipped' | 'draft_created';
  reason?: string;
  details: Record<string, unknown>;
  tokensIn: number;
  tokensOut: number;
  estCostUsd: number;
  latencyMs: number;
}

async function runTaskWithTools(
  admin: any,
  auth: AuthContext,
  agent: string,
  prompt: string,
  model: ModelCalls,
  opts: { conversationId?: string | null; executeWrites?: boolean },
): Promise<{ text: string; stagedApproval: Record<string, unknown> | null; executed: boolean; draftOnly: boolean; tokensIn: number; tokensOut: number; estCostUsd: number; latencyMs: number; model: string }> {
  const [baseContext, memoryRows] = await Promise.all([
    fetchAuthorizedContext(admin, auth, agent as never),
    getSchoolMemory(admin, auth.schoolId),
  ]);
  const systemInstruction = buildAgentSystemInstruction(
    AGENTS[agent as keyof typeof AGENTS],
    auth.schoolName,
    auth.role,
    'en',
    baseContext + formatMemoryForPrompt(memoryRows),
  );
  const toolDecls = toolsToFunctionDeclarations(toolsForRole(auth.role));
  let tokensIn = 0, tokensOut = 0, estCostUsd = 0, latencyMs = 0, usedModel = '';
  let toolResultsText = '';
  let stagedApproval: Record<string, unknown> | null = null;
  let executed = false;
  let draftOnly = false;

  if (toolDecls.length) {
    const toolRound = await model.callWithTools({
      systemInstruction: systemInstruction + '\n\nTOOLS: Use the function tools for all school data. Report ONLY what the tools return. A write tool stages an approval (Ask) or executes when the runner allows it — never claim a write is done until verified.',
      messages: [{ role: 'user', text: prompt }],
      maxOutputTokens: 2048,
      tools: toolDecls,
    });
    if (toolRound.ok && toolRound.functionCalls.length > 0) {
      tokensIn += toolRound.tokensIn;
      tokensOut += toolRound.tokensOut;
      estCostUsd += toolRound.estCostUsd;
      latencyMs += toolRound.latencyMs;
      usedModel = toolRound.model;
      const results = await Promise.all(toolRound.functionCalls.map(async (fc) => ({
        name: fc.name,
        result: await executeToolCall(admin, auth, fc.name, fc.args, { conversationId: opts.conversationId || null, agent, execute: opts.executeWrites === true }),
      })));
      for (const r of results) {
        const rr = r.result as { staged?: boolean; approval?: Record<string, unknown>; executed?: boolean; draftOnly?: boolean };
        if (rr.staged && !stagedApproval) stagedApproval = rr.approval || null;
        if (rr.executed) executed = true;
        if (rr.draftOnly) draftOnly = true;
      }
      toolResultsText = '\n\nTOOL RESULTS (verified from the school database):\n' +
        results.map((r) => `${r.name}: ${JSON.stringify(r.result)}`).join('\n');
    }
  }

  const final = await model.callText({
    systemInstruction,
    messages: [
      { role: 'user', text: prompt },
      ...(toolResultsText ? [{ role: 'user' as const, text: 'TOOL RESULTS for the task above:' + toolResultsText }] : []),
    ],
    maxOutputTokens: 2048,
  });
  tokensIn += final.tokensIn;
  tokensOut += final.tokensOut;
  estCostUsd += final.estCostUsd;
  latencyMs += final.latencyMs;
  if (!usedModel) usedModel = final.model;
  return {
    text: final.ok ? final.text : '',
    stagedApproval,
    executed,
    draftOnly,
    tokensIn,
    tokensOut,
    estCostUsd,
    latencyMs,
    model: usedModel,
  };
}

function parseOutcome(text: string): 'none' | 'report' | 'draft' {
  const m = /OUTCOME:\s*(none|report|draft)/i.exec(text || '');
  if (!m) return 'report';
  return m[1].toLowerCase() as 'none' | 'report' | 'draft';
}

export async function logAutomationRun(
  admin: any,
  schoolId: string,
  taskKey: string,
  run: TaskRunResult,
  idempotencyKey: string,
): Promise<void> {
  await admin.from('ss_ai_automation_runs').insert({
    school_id: schoolId,
    task_key: taskKey,
    status: run.status,
    details_json: { ...run.details, reason: run.reason || null },
    idempotency_key: idempotencyKey,
    tokens_in: run.tokensIn,
    tokens_out: run.tokensOut,
    est_cost_usd: run.estCostUsd,
  });
}

export async function runAutomationTask(
  admin: any,
  auth: AuthContext,
  taskKey: string,
  opts?: { model?: ModelCalls; dateIso?: string },
): Promise<TaskRunResult> {
  const def = AUTOMATION_TASKS[taskKey];
  const ist = istToday();
  const dateIso = opts?.dateIso || ist.iso;
  const idemKey = buildIdempotencyKey(auth.schoolId, taskKey, dateIso);
  const base: TaskRunResult = { status: 'failed', details: { taskKey, dateIso }, tokensIn: 0, tokensOut: 0, estCostUsd: 0, latencyMs: 0 };

  if (!def) {
    const run = { ...base, status: 'failed' as const, reason: 'unknown_task' };
    await logAutomationRun(admin, auth.schoolId, taskKey, run, idemKey);
    return run;
  }

  // Idempotency, kill switch and permission checks live INSIDE the try:
  // if any of them throws (e.g. a table missing from the PostgREST schema
  // cache right after a migration), the failure is logged with its message
  // instead of vanishing as an unlogged runner_exception.
  const model: ModelCalls = opts?.model || { callWithTools: callGeminiWithTools, callText: callGemini };
  try {
    // Idempotency: one run per (school, task, IST date).
    const { data: existing } = await admin.from('ss_ai_automation_runs')
      .select('id, status').eq('idempotency_key', idemKey).maybeSingle();
    if (existing) {
      return { ...base, status: 'skipped', reason: 'already_ran', details: { ...base.details, existingRunId: (existing as { id: string }).id } };
    }

    // Kill switch first, then the per-task permission (default Ask).
    if (await isAutomationPaused(admin, auth.schoolId)) {
      const run = { ...base, status: 'skipped' as const, reason: 'automation_paused' };
      await logAutomationRun(admin, auth.schoolId, taskKey, run, idemKey);
      return run;
    }
    const permission = await getTaskPermission(admin, auth.schoolId, taskKey);
    if (permission === 'not_allow') {
      const run = { ...base, status: 'skipped' as const, reason: 'permission_not_allow' };
      await logAutomationRun(admin, auth.schoolId, taskKey, run, idemKey);
      return run;
    }

    const out = await runTaskWithTools(admin, auth, def.agent, def.prompt(dateIso, ist.session), model, {
      executeWrites: permission === 'always_allow',
    });
    const result: TaskRunResult = {
      ...base,
      tokensIn: out.tokensIn,
      tokensOut: out.tokensOut,
      estCostUsd: out.estCostUsd,
      latencyMs: out.latencyMs,
      details: { ...base.details, model: out.model, permission },
    };
    if (!out.text && !out.stagedApproval && !out.executed) {
      result.status = 'failed';
      result.reason = 'empty_model_reply';
      await logAutomationRun(admin, auth.schoolId, taskKey, result, idemKey);
      return result;
    }
    if (out.stagedApproval) {
      result.status = 'draft_created';
      result.details = { ...result.details, approvalId: (out.stagedApproval as { id?: string }).id || null, actionType: (out.stagedApproval as { action_type?: string }).action_type || null };
      await logAutomationRun(admin, auth.schoolId, taskKey, result, idemKey);
      return result;
    }
    if (out.executed) {
      // A draft-only action (fee reminder) that auto-executed is still a
      // draft — it was approved, never sent. Report it as draft_created.
      result.status = out.draftOnly ? 'draft_created' : 'ok';
      result.details = { ...result.details, executedWrite: true, draftOnly: out.draftOnly };
      await logAutomationRun(admin, auth.schoolId, taskKey, result, idemKey);
      return result;
    }
    const outcome = parseOutcome(out.text);
    if (outcome === 'none') {
      result.status = 'ok';
      result.details = { ...result.details, outcome: 'none' };
      await logAutomationRun(admin, auth.schoolId, taskKey, result, idemKey);
      return result;
    }
    // Read-only output (briefing / report / draft text): store it as an AI
    // Task so the admin can read it in Approvals → AI Tasks. Nothing leaves
    // the app.
    const { data: taskRow, error: taskErr } = await admin.from('ss_ai_tasks').insert({
      school_id: auth.schoolId,
      title: `${def.titleEn} — ${dateIso}`,
      description: out.text.slice(0, 4000),
      assigned_to_role: 'school',
      priority: 'medium',
      due_date: dateIso,
      created_by_agent: def.agent,
      source_conversation_id: null,
    }).select('id').single();
    if (taskErr || !taskRow) {
      result.status = 'failed';
      result.reason = 'task_store_failed';
      await logAutomationRun(admin, auth.schoolId, taskKey, result, idemKey);
      return result;
    }
    result.status = 'draft_created';
    result.details = { ...result.details, taskId: (taskRow as { id: string }).id, outcome };
    await logAutomationRun(admin, auth.schoolId, taskKey, result, idemKey);
    return result;
  } catch (e) {
    const run = { ...base, status: 'failed' as const, reason: e instanceof Error ? e.message.slice(0, 180) : 'automation_exception' };
    await logAutomationRun(admin, auth.schoolId, taskKey, run, idemKey);
    return run;
  }
}
