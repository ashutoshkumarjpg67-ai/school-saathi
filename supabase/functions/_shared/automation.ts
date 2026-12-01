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
// Idempotency: CLAIM pattern (Phase 0, item 0.3) — one run per (school,
// task, IST date). runAutomationTask inserts a 'running' row holding the
// day's idempotency_key (unique ss_ai_automation_runs.idempotency_key)
// BEFORE executing; a duplicate-key failure means the task already ran.
// Success/draft UPDATEs the claim row; any failure DELETEs it and logs a
// keyless failure row, so the key is free for a same-day retry. KNOWN
// LIMITATION (Phase 1 handoff): a claim row left 'running' by a crashed run
// blocks the rest of the day until lease reclamation exists — no lease is
// built in Phase 0.

// Fixed reply for a failed tool round (Phase 0, item 0.2 — mirror of the
// ai-chat v183 fail-closed fix). Deliberately generic, never
// student-specific: the model must not invent the numbers it could not fetch.
export const TOOL_LOOKUP_FAILED_REPLY =
  'Automation could not retrieve the school data for this task — the data lookup failed. No report was stored. Please retry the task or check the school data.';

import { istToday, AGENTS } from './orchestrator.ts';
import { buildAgentSystemInstruction } from './orchestrator.ts';
import { fetchAuthorizedContext, toolsForRole, toolsToFunctionDeclarations, executeToolCall, allToolCallsFailed } from './tools.ts';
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

// Phase 0, item 0.4 — silent-success fix: page through ALL active
// schools (page size 100) instead of silently capping at 100 and
// reporting success. Any page error THROWS (the runner maps it to
// 500 school_query_failed) — a DB outage must never look like a
// successful empty run. schoolIds, when given, filters the pages.
export async function fetchActiveSchools(
  admin: any,
  schoolIds?: string[] | null,
): Promise<Array<{ id: string; name: string }>> {
  const schools: Array<{ id: string; name: string }> = [];
  for (let from = 0; ; from += 100) {
    let q: any = admin.from('ss_schools').select('id, name').eq('status', 'active').range(from, from + 99);
    if (schoolIds && schoolIds.length) q = q.in('id', schoolIds);
    const { data, error } = await q;
    if (error) throw new Error('school_query_failed');
    const page = ((data || []) as Array<{ id: string; name: string }>);
    schools.push(...page);
    if (page.length < 100) break;
  }
  return schools;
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
  opts: { conversationId?: string | null; executeWrites?: boolean; runId?: string },
): Promise<{ text: string; stagedApproval: Record<string, unknown> | null; executed: boolean; draftOnly: boolean; tokensIn: number; tokensOut: number; estCostUsd: number; latencyMs: number; model: string; toolRoundFailed: boolean }> {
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

  // 0.2: record every tool call so the caller can tell a total lookup
  // failure (every call errored) from a partial one (some calls worked).
  const toolCallsMade: Array<{ name: string; result: Record<string, unknown> }> = [];
  let toolRoundFailed = false;
  if (toolDecls.length) {
    const toolRound = await model.callWithTools({
      systemInstruction: systemInstruction + '\n\nTOOLS: Use the function tools for all school data. Report ONLY what the tools return. A write tool stages an approval (Ask) or executes when the runner allows it — never claim a write is done until verified.',
      messages: [{ role: 'user', text: prompt }],
      maxOutputTokens: 2048,
      tools: toolDecls,
    });
    // Count the tool round's tokens/cost/latency even when it fails — the
    // caller still reports them on the run row.
    tokensIn += toolRound.tokensIn || 0;
    tokensOut += toolRound.tokensOut || 0;
    estCostUsd += toolRound.estCostUsd || 0;
    latencyMs += toolRound.latencyMs || 0;
    usedModel = toolRound.model || usedModel;
    if (toolRound.ok && toolRound.functionCalls.length > 0) {
      const results = await Promise.all(toolRound.functionCalls.map(async (fc) => ({
        name: fc.name,
        result: await executeToolCall(admin, auth, fc.name, fc.args, { conversationId: opts.conversationId || null, agent, execute: opts.executeWrites === true, runId: opts.runId }),
      })));
      toolCallsMade.push(...results);
      for (const r of results) {
        const rr = r.result as { staged?: boolean; approval?: Record<string, unknown>; executed?: boolean; draftOnly?: boolean };
        if (rr.staged && !stagedApproval) stagedApproval = rr.approval || null;
        if (rr.executed) executed = true;
        if (rr.draftOnly) draftOnly = true;
      }
      toolResultsText = '\n\nTOOL RESULTS (verified from the school database):\n' +
        results.map((r) => `${r.name}: ${JSON.stringify(r.result)}`).join('\n');
    }
    // 0.2 fail-closed (mirror of the ai-chat v183 fix): the tool round
    // failed outright, or EVERY tool call failed. A free-form final answer
    // here would let the model invent the numbers it could not fetch, so
    // return the fixed generic reply WITHOUT a final text call. The tool
    // round's tokens/cost/latency are already counted above; stagedApproval
    // stays null and executed stays false.
    if (!toolRound.ok || allToolCallsFailed(toolCallsMade)) {
      toolRoundFailed = true;
      return {
        text: TOOL_LOOKUP_FAILED_REPLY,
        stagedApproval: null,
        executed: false,
        draftOnly: false,
        tokensIn,
        tokensOut,
        estCostUsd,
        latencyMs,
        model: usedModel,
        toolRoundFailed,
      };
    }
  }

  const final = await model.callText({
    systemInstruction: systemInstruction + (toolResultsText ? '\n\nIf a tool returned an error, say so plainly and do not invent a replacement.' : ''),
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
    toolRoundFailed,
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
  opts?: { latencyMs?: number; attemptCount?: number; idempotencyKey?: string | null },
): Promise<void> {
  // opts.idempotencyKey overrides the positional key when present — pass
  // null for a keyless log row (SQL 66's unique constraint allows multiple
  // NULL idempotency keys, so a keyless row never blocks a same-day retry).
  const key = opts && 'idempotencyKey' in opts ? (opts.idempotencyKey ?? null) : idempotencyKey;
  await admin.from('ss_ai_automation_runs').insert({
    school_id: schoolId,
    task_key: taskKey,
    status: run.status,
    details_json: { ...run.details, reason: run.reason || null },
    idempotency_key: key,
    tokens_in: run.tokensIn,
    tokens_out: run.tokensOut,
    est_cost_usd: run.estCostUsd,
    latency_ms: opts?.latencyMs ?? run.latencyMs ?? 0,
    attempt_count: opts?.attemptCount ?? 1,
  });
}

// Phase 0, item 0.5 — cost guardrails (enforcement). Reads
// ss_ai_automation_budgets (migration 70). Row lookup order: a row for the
// exact task_key, else the school-wide '*' row, else the defaults
// (school-wide 32 runs/day, per-task 4 runs/day; warn at 75% of cap).
// Counting: today's rows for the school (run_at >= IST today) with status
// in ('ok', 'draft_created', 'running') — the key-holding runs. A capped
// task must not consume a claim, so the caller checks BEFORE claiming.
// If the budgets-table query errors (migration 70 not yet applied), this
// returns allowed:true with budgetCheckError set — execution is never
// blocked on a missing table; the caller records the error in run details.
export interface BudgetCheckResult {
  allowed: boolean;
  count: number; // today's key-holding runs for this task
  cap: number; // per-task cap
  warnAt: number; // per-task warn threshold
  schoolCount: number; // today's key-holding runs for the whole school
  schoolCap: number; // school-wide cap
  budgetWarning: boolean;
  budgetCheckError?: string;
}

export async function checkAutomationBudget(
  admin: any,
  schoolId: string,
  taskKey: string,
  dateIso: string,
): Promise<BudgetCheckResult> {
  const DEFAULT_SCHOOL_CAP = 32;
  const DEFAULT_TASK_CAP = 4;
  const WARN_FRACTION = 0.75;
  const fallback: BudgetCheckResult = {
    allowed: true,
    count: 0,
    cap: DEFAULT_TASK_CAP,
    warnAt: Math.floor(DEFAULT_TASK_CAP * WARN_FRACTION),
    schoolCount: 0,
    schoolCap: DEFAULT_SCHOOL_CAP,
    budgetWarning: false,
  };
  try {
    const { data: rows, error } = await admin.from('ss_ai_automation_budgets')
      .select('task_key, max_runs_per_day, warn_at_runs').eq('school_id', schoolId);
    if (error) throw new Error((error as { message?: string }).message || 'budgets_query_failed');
    const list = ((rows || []) as Array<{ task_key: string; max_runs_per_day: number; warn_at_runs: number | null }>);
    const specific = list.find((r) => r.task_key === taskKey);
    const schoolWide = list.find((r) => r.task_key === '*');
    const perTaskCap = specific?.max_runs_per_day ?? DEFAULT_TASK_CAP;
    const schoolCap = schoolWide?.max_runs_per_day ?? DEFAULT_SCHOOL_CAP;
    const warnAt = specific?.warn_at_runs ?? Math.floor(perTaskCap * WARN_FRACTION);
    const schoolWarnAt = schoolWide?.warn_at_runs ?? Math.floor(schoolCap * WARN_FRACTION);
    const dayStart = `${dateIso}T00:00:00+05:30`;
    const { data: today, error: countErr } = await admin.from('ss_ai_automation_runs')
      .select('id, task_key').eq('school_id', schoolId)
      .gte('run_at', dayStart).in('status', ['ok', 'draft_created', 'running']);
    if (countErr) throw new Error((countErr as { message?: string }).message || 'budget_count_failed');
    const rowsToday = ((today || []) as Array<{ task_key: string }>);
    const count = rowsToday.filter((r) => r.task_key === taskKey).length;
    const schoolCount = rowsToday.length;
    return {
      allowed: count < perTaskCap && schoolCount < schoolCap,
      count,
      cap: perTaskCap,
      warnAt,
      schoolCount,
      schoolCap,
      budgetWarning: count >= warnAt || schoolCount >= schoolWarnAt,
    };
  } catch (e) {
    return {
      ...fallback,
      budgetCheckError: e instanceof Error ? e.message.slice(0, 180) : 'budget_check_failed',
    };
  }
}

// One alert task row per school per task per day when the budget cap is hit.
// Deduped on (school_id, title, due_date): a second capped run the same day
// finds the existing row and creates nothing.
async function createBudgetCapAlertTask(
  admin: any,
  schoolId: string,
  taskKey: string,
  dateIso: string,
  agent: string,
): Promise<void> {
  const title = `Automation budget cap reached — ${taskKey} — ${dateIso}`;
  const { data: existing } = await admin.from('ss_ai_tasks')
    .select('id').eq('school_id', schoolId).eq('title', title).eq('due_date', dateIso).maybeSingle();
  if (existing) return;
  await admin.from('ss_ai_tasks').insert({
    school_id: schoolId,
    title,
    description: `Automation task ${taskKey} hit its daily run budget on ${dateIso} (IST) and was skipped. Raise the cap in ss_ai_automation_budgets or wait until tomorrow.`,
    assigned_to_role: 'school',
    priority: 'high',
    due_date: dateIso,
    created_by_agent: agent,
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
  // The claim row id, once inserted. The catch block uses it to delete a
  // claim left behind by a crashed run and log the failure keyless.
  let claimId: string | null = null;
  try {
    // Kill switch first, then the per-task permission (default Ask). Both
    // log KEYLESS skip rows (idempotency_key NULL) so a skip never consumes
    // the day's key — a retry later the same day can still run.
    if (await isAutomationPaused(admin, auth.schoolId)) {
      const run = { ...base, status: 'skipped' as const, reason: 'automation_paused' };
      await logAutomationRun(admin, auth.schoolId, taskKey, run, idemKey, { idempotencyKey: null });
      return run;
    }
    const permission = await getTaskPermission(admin, auth.schoolId, taskKey);
    if (permission === 'not_allow') {
      const run = { ...base, status: 'skipped' as const, reason: 'permission_not_allow' };
      await logAutomationRun(admin, auth.schoolId, taskKey, run, idemKey, { idempotencyKey: null });
      return run;
    }

    // 0.5 budget guardrail — after permission, BEFORE the claim, so a
    // capped task never consumes a claim.
    const budget = await checkAutomationBudget(admin, auth.schoolId, taskKey, dateIso);
    if (budget.budgetCheckError) base.details = { ...base.details, budgetCheckError: budget.budgetCheckError };
    if (budget.budgetWarning) base.details = { ...base.details, budgetWarning: true, budgetCount: budget.count, budgetCap: budget.cap, budgetSchoolCount: budget.schoolCount, budgetSchoolCap: budget.schoolCap };
    if (!budget.allowed) {
      const run = { ...base, status: 'skipped' as const, reason: 'budget_cap_reached', details: { ...base.details, budgetCount: budget.count, budgetCap: budget.cap, budgetSchoolCount: budget.schoolCount, budgetSchoolCap: budget.schoolCap } };
      await logAutomationRun(admin, auth.schoolId, taskKey, run, idemKey, { idempotencyKey: null });
      await createBudgetCapAlertTask(admin, auth.schoolId, taskKey, dateIso, def.agent);
      return run;
    }

    // 0.3 CLAIM (replaces check-then-insert): insert a 'running' row
    // holding the day's idempotency key (migration 69 adds 'running' to the
    // status CHECK plus latency_ms / attempt_count). A duplicate-key failure
    // means another run already claimed this (school, task, date).
    const { data: claimRow, error: claimErr } = await admin.from('ss_ai_automation_runs').insert({
      school_id: auth.schoolId,
      task_key: taskKey,
      status: 'running',
      idempotency_key: idemKey,
      attempt_count: 1,
    }).select('id').single();
    if (claimErr || !claimRow) {
      const claimMsg = (claimErr as { message?: string } | null)?.message || '';
      const claimCode = (claimErr as { code?: string } | null)?.code || '';
      if (claimCode === '23505' || claimMsg.includes('duplicate key')) {
        const run = { ...base, status: 'skipped' as const, reason: 'already_ran', details: { ...base.details, claimConflict: true } };
        await logAutomationRun(admin, auth.schoolId, taskKey, run, idemKey, { idempotencyKey: null });
        return run;
      }
      // Any other claim failure (e.g. migration 69 not yet applied, so
      // 'running' violates the status CHECK) must surface as failed, never
      // silent. The keyless log insert below uses status 'failed', which
      // the pre-69 CHECK already admits, so the failure stays visible.
      const run = { ...base, status: 'failed' as const, reason: 'claim_failed', details: { ...base.details, claimError: claimMsg.slice(0, 180) || 'claim_insert_failed' } };
      await logAutomationRun(admin, auth.schoolId, taskKey, run, idemKey, { idempotencyKey: null });
      return run;
    }
    claimId = (claimRow as { id: string }).id;

    // Finalize (0.3): success/draft UPDATEs the claim row in place;
    // any failure DELETEs the claim row and inserts a keyless failure log
    // row, so the failure is visible but the key is free for a same-day
    // retry. budgetWarning (set above) rides in result.details and lands
    // in the claim row's details_json on success.
    const finalize = async (result: TaskRunResult): Promise<TaskRunResult> => {
      if (result.status === 'ok' || result.status === 'draft_created') {
        const { error: updErr } = await admin.from('ss_ai_automation_runs').update({
          status: result.status,
          details_json: { ...result.details, reason: result.reason || null },
          tokens_in: result.tokensIn,
          tokens_out: result.tokensOut,
          est_cost_usd: result.estCostUsd,
          latency_ms: result.latencyMs,
        }).eq('id', claimId);
        if (updErr) result.details = { ...result.details, claimFinalizeError: ((updErr as { message?: string }).message || 'claim_update_failed').slice(0, 180) };
        return result;
      }
      await admin.from('ss_ai_automation_runs').delete().eq('id', claimId);
      await logAutomationRun(admin, auth.schoolId, taskKey, result, idemKey, { idempotencyKey: null, latencyMs: result.latencyMs, attemptCount: 1 });
      return result;
    };

    const out = await runTaskWithTools(admin, auth, def.agent, def.prompt(dateIso, ist.session), model, {
      executeWrites: permission === 'always_allow',
      runId: claimId,
    });
    const result: TaskRunResult = {
      ...base,
      tokensIn: out.tokensIn,
      tokensOut: out.tokensOut,
      estCostUsd: out.estCostUsd,
      latencyMs: out.latencyMs,
      details: { ...base.details, model: out.model, permission },
    };
    // 0.2: total tool-lookup failure — no report was stored, no task is
    // created; the failure path deletes the claim and logs keyless.
    if (out.toolRoundFailed) {
      result.status = 'failed';
      result.reason = 'tool_lookup_failed';
      return finalize(result);
    }
    if (!out.text && !out.stagedApproval && !out.executed) {
      result.status = 'failed';
      result.reason = 'empty_model_reply';
      return finalize(result);
    }
    if (out.stagedApproval) {
      result.status = 'draft_created';
      result.details = { ...result.details, approvalId: (out.stagedApproval as { id?: string }).id || null, actionType: (out.stagedApproval as { action_type?: string }).action_type || null };
      return finalize(result);
    }
    if (out.executed) {
      // A draft-only action (fee reminder) that auto-executed is still a
      // draft — it was approved, never sent. Report it as draft_created.
      result.status = out.draftOnly ? 'draft_created' : 'ok';
      result.details = { ...result.details, executedWrite: true, draftOnly: out.draftOnly };
      return finalize(result);
    }
    const outcome = parseOutcome(out.text);
    if (outcome === 'none') {
      result.status = 'ok';
      result.details = { ...result.details, outcome: 'none' };
      return finalize(result);
    }
    // Read-only output (briefing / report / draft text): store it as an AI
    // Task so the admin can read it in Approvals → AI Tasks. Nothing leaves
    // the app. The task links back to this run via run_id (migration 70).
    const { data: taskRow, error: taskErr } = await admin.from('ss_ai_tasks').insert({
      school_id: auth.schoolId,
      title: `${def.titleEn} — ${dateIso}`,
      description: out.text.slice(0, 4000),
      assigned_to_role: 'school',
      priority: 'medium',
      due_date: dateIso,
      created_by_agent: def.agent,
      source_conversation_id: null,
      run_id: claimId,
    }).select('id').single();
    if (taskErr || !taskRow) {
      result.status = 'failed';
      result.reason = 'task_store_failed';
      return finalize(result);
    }
    result.status = 'draft_created';
    result.details = { ...result.details, taskId: (taskRow as { id: string }).id, outcome };
    return finalize(result);
  } catch (e) {
    const run = { ...base, status: 'failed' as const, reason: e instanceof Error ? e.message.slice(0, 180) : 'automation_exception' };
    if (claimId) {
      // A run that threw mid-flight (including during finalize) must not
      // leave a 'running' claim behind: delete it, then log the failure
      // keyless so the key is free for a same-day retry.
      try { await admin.from('ss_ai_automation_runs').delete().eq('id', claimId); } catch { /* keyless log below still runs */ }
    }
    await logAutomationRun(admin, auth.schoolId, taskKey, run, idemKey, { idempotencyKey: null, latencyMs: run.latencyMs });
    return run;
  }
}
