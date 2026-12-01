// supabase/functions/ai-automation-runner/index.ts — Scheduled automation runner (Phase 2)
// Triggered ONLY by pg_cron (SQL 68) via pg_net. Authenticates with a shared
// secret: header x-automation-secret must equal the AUTOMATION_SECRET Edge
// Function secret (the same value stored in Vault as 'automation_secret').
// Fail closed: secret not configured -> 503; mismatch -> 401.
// The runner has NO user session: it builds a per-school AuthContext
// (role 'school', actor 'Automation Runner') and runs each task through the
// same CORE loop as chat (verified context + memory + function tools).
// Every task ends as an in-app draft/approval/task or a logged skip.
// NOTHING is sent anywhere from this function.
//
// [WHATSAPP SEND STEP — future hook, NOT built]
// When WhatsApp sending is built later, it plugs in EXACTLY here: after a
// task produces a draft (status 'draft_created'), a single send step reads
// the approved template + verified sender number and calls the WhatsApp
// Cloud API. Until then, delivery is always 'in_app_draft_only'.

import { createServiceClient } from '../_shared/auth.ts';
import { runAutomationTask, fetchActiveSchools } from '../_shared/automation.ts';
import { TASK_KEYS } from '../_shared/permissions.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-automation-secret',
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

  const secret = (Deno.env.get('AUTOMATION_SECRET') || '').trim();
  if (!secret) return jsonRes({ error: 'automation_not_configured' }, 503);
  const provided = (req.headers.get('x-automation-secret') || '').trim();
  if (!provided || provided !== secret) return jsonRes({ error: 'unauthorized' }, 401);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { body = {}; }
  const requested = Array.isArray(body.taskKeys) ? (body.taskKeys as string[]) : [];
  const taskKeys = requested.length
    ? requested.filter((k) => (TASK_KEYS as readonly string[]).includes(k))
    : [...TASK_KEYS];
  if (!taskKeys.length) return jsonRes({ error: 'no_valid_tasks' }, 400);
  const schoolIds = Array.isArray(body.schoolIds) ? (body.schoolIds as string[]) : null;

  const admin = createServiceClient();
  // 0.4: page through ALL active schools via fetchActiveSchools
  // (_shared/automation.ts). Any page error fails closed with 500 —
  // never a 200 with schools: 0.
  let schools: Array<{ id: string; name: string }>;
  try {
    schools = await fetchActiveSchools(admin, schoolIds);
  } catch {
    return jsonRes({ ok: false, error: 'school_query_failed' }, 500);
  }

  const runs: Array<Record<string, unknown>> = [];
  // 0.5: additive budget warnings/breaches surfaced by automation.ts
  // (details.budgetWarning, reason 'budget_cap_reached').
  const warnings: Array<Record<string, unknown>> = [];
  for (const sch of schools) {
    const auth = {
      schoolId: sch.id,
      schoolName: sch.name || 'School',
      role: 'school' as const,
      actorId: 'automation',
      actorName: 'Automation Runner',
      allowedClasses: null,
      allowedStudentId: null,
    };
    // Tasks are independent — fan out in parallel; one failure never kills
    // the rest (allSettled). Schools run sequentially to bound load.
    const settled = await Promise.allSettled(taskKeys.map((tk) => runAutomationTask(admin, auth, tk)));
    settled.forEach((s, i) => {
      if (s.status === 'fulfilled') {
        runs.push({ schoolId: sch.id, taskKey: taskKeys[i], status: s.value.status, reason: s.value.reason || null });
        const d = ((s.value.details || {}) as Record<string, unknown>);
        if (d.budgetWarning) {
          warnings.push({ schoolId: sch.id, taskKey: taskKeys[i], type: 'budget_warning', count: d.budgetCount ?? null, cap: d.budgetCap ?? null, schoolCount: d.budgetSchoolCount ?? null, schoolCap: d.budgetSchoolCap ?? null });
        }
        if (s.value.reason === 'budget_cap_reached') {
          warnings.push({ schoolId: sch.id, taskKey: taskKeys[i], type: 'budget_cap_reached', count: d.budgetCount ?? null, cap: d.budgetCap ?? null, schoolCount: d.budgetSchoolCount ?? null, schoolCap: d.budgetSchoolCap ?? null });
        }
      } else {
        // Surface the rejection message (truncated) — a bare
        // 'runner_exception' makes automation failures undebuggable.
        const msg = s.reason instanceof Error ? s.reason.message : String(s.reason || 'unknown');
        runs.push({ schoolId: sch.id, taskKey: taskKeys[i], status: 'failed', reason: 'runner_exception: ' + msg.slice(0, 200) });
      }
    });
  }

  // 0.4: additive summary counts — runs by status. already_ran skips are
  // logged by automation.ts (0.3 claim conflict); the runner just reports.
  const byStatus: Record<string, number> = {};
  for (const r of runs) byStatus[String(r.status)] = (byStatus[String(r.status)] || 0) + 1;
  return jsonRes({
    ok: true,
    schools: schools.length,
    runs,
    summary: { schools: schools.length, runs: runs.length, byStatus },
    warnings,
    delivery: 'in_app_draft_only',
  });
});
