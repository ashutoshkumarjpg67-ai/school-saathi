import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const auto = await import(new URL('../../supabase/functions/_shared/automation.ts', import.meta.url));

// v184 Phase 0 — "Trust the runner" (audit §7 Phase 0, exit tests 0.2–0.5).
// Engine under test: supabase/functions/_shared/automation.ts +
// fetchActiveSchools (0.4) + supabase/functions/ai-automation-runner/index.ts.
// Drafts/approvals/tasks in-app only. NO WhatsApp sending anywhere.
//
// --- Mock Supabase admin: the PostgREST surface the engine actually uses --
// * ss_ai_automation_runs claim insert (.insert({status:'running',
//   idempotency_key}).select('id').single()) — STATEFUL: a second insert
//   holding the same key returns {error:{code:'23505'}} exactly like the
//   unique constraint; .delete().eq('id', claimId) frees the key again.
// * logAutomationRun inserts (status, details_json {…details, reason},
//   idempotency_key string-or-null, tokens_in/out, est_cost_usd,
//   latency_ms, attempt_count) — recorded verbatim in `calls`.
// * ss_ai_automation_budgets select + eq('school_id') — seed rows, or
//   opts.budgetsError to simulate the table missing (error → proceed).
// * ss_ai_automation_runs count query (eq school_id, gte run_at, in status
//   ['ok','draft_created','running']) — returns the seeded "today" rows.
// * ss_ai_tasks maybeSingle dedupe (eq school_id/title/due_date) — filters
//   seeded + already-inserted rows, so a second budget alert finds the first.
// * ss_schools select + eq('status','active') + range(from, from+99)
//   (+ .in('id', schoolIds)) — returns the seeded page slice; opts.schoolsError
//   forces {error} on the page.
// * ss_ai_action_approvals insert … .select(...).maybeSingle() — returns a
//   synthetic pending approval carrying the staged run_id.
// * Every other table: generic chainable query resolving the seeded rows
//   (empty by default), so fetchAuthorizedContext / executeToolCall work.
function makeMockAdmin(seed = {}, opts = {}) {
  const calls = [];
  const store = {}; // table -> inserted payloads (with generated ids)
  const claimedKeys = new Set(opts.preclaimed || []);
  const claimIdToKey = new Map();
  let seq = 0;
  const nextId = (prefix) => `${prefix}-${++seq}`;

  function insertResult(table, payload) {
    const id = table === 'ss_ai_automation_runs' && payload.status === 'running'
      ? nextId('claim')
      : table === 'ss_ai_tasks' ? nextId('task')
      : table === 'ss_ai_action_approvals' ? nextId('approval')
      : nextId('row');
    let err = null;
    if (table === 'ss_ai_automation_runs' && payload.status === 'running') {
      if (claimedKeys.has(payload.idempotency_key)) {
        err = { code: '23505', message: 'duplicate key value violates unique constraint "ss_ai_automation_runs_idempotency_key_key"' };
      } else {
        claimedKeys.add(payload.idempotency_key);
        claimIdToKey.set(id, payload.idempotency_key);
      }
    }
    const row = { ...payload, id };
    if (!err) {
      (store[table] ||= []).push(row);
    }
    return {
      id, err, row,
      select() {
        return {
          single: async () => (err ? { data: null, error: err } : { data: { id }, error: null }),
          maybeSingle: async () => (err ? { data: null, error: err } : {
            data: {
              id,
              action_type: payload.action_type || null,
              preview_summary: payload.preview_summary || null,
              status: payload.status || null,
            },
            error: null,
          }),
        };
      },
      // Bare `await insert(...)` (logAutomationRun, budget-alert insert).
      then(resolve) { resolve(err ? { data: null, error: err } : { data: { id }, error: null }); },
    };
  }

  return {
    calls,
    store,
    claimedKeys,
    from(table) {
      const q = {
        table,
        _eq: [],
        _range: null,
        _inFilter: null,
        select() { return q; },
        eq(col, val) { q._eq.push([col, val]); return q; },
        neq() { return q; },
        in(col, vals) {
          calls.push({ op: 'in', table, col, vals });
          q._inFilter = { col, vals };
          return q;
        },
        ilike() { return q; },
        order() { return q; },
        limit() { return q; },
        gt() { return q; },
        gte() { return q; },
        range(from, to) {
          calls.push({ op: 'range', table, from, to });
          q._range = { from, to };
          return q;
        },
        insert(payload) {
          const res = insertResult(table, payload);
          calls.push({ op: 'insert', table, payload, generatedId: res.id, error: res.err });
          return res;
        },
        upsert(payload) {
          calls.push({ op: 'upsert', table, payload });
          return { select() { return { then(r) { r({ data: [], error: null }); } }; } };
        },
        update(payload) {
          calls.push({ op: 'update', table, payload });
          return {
            eq(col, val) {
              calls.push({ op: 'update-eq', table, col, val });
              return q;
            },
          };
        },
        delete() {
          return {
            eq(col, val) {
              calls.push({ op: 'delete', table, col, val });
              if (table === 'ss_ai_automation_runs' && col === 'id') {
                const key = claimIdToKey.get(val);
                if (key) { claimedKeys.delete(key); claimIdToKey.delete(val); }
              }
              return q;
            },
            in: () => q,
          };
        },
        maybeSingle: async () => {
          const all = [...(seed[table] || []), ...(store[table] || [])];
          const hit = all.find((r) => q._eq.every(([c, v]) => r[c] === v)) || null;
          return { data: hit, error: null };
        },
        single: async () => ({ data: (seed[table] || [])[0] || null, error: null }),
        then(resolve) {
          if (table === 'ss_ai_automation_budgets' && opts.budgetsError) {
            resolve({ data: null, error: { message: opts.budgetsError } });
            return;
          }
          if (table === 'ss_schools' && opts.schoolsError) {
            resolve({ data: null, error: { message: opts.schoolsError } });
            return;
          }
          let rows = [...(seed[table] || [])];
          if (table === 'ss_schools' && q._inFilter && q._inFilter.col === 'id') {
            rows = rows.filter((r) => q._inFilter.vals.includes(r.id));
          }
          if (q._range) rows = rows.slice(q._range.from, q._range.to + 1);
          resolve({ data: rows, error: null });
        },
      };
      return q;
    },
  };
}

const automationAuth = {
  schoolId: 'school-1', schoolName: 'Don Basco Public School', role: 'school',
  actorId: 'automation', actorName: 'Automation Runner', allowedClasses: null, allowedStudentId: null,
};

// Fake Gemini model. callWithTools / callText record every invocation so a
// test can prove a call did (or did not) happen.
function fakeModel({ toolCalls = [], text = '', toolOk = true } = {}) {
  const calls = { withTools: [], text: [] };
  return {
    calls,
    callWithTools: async (req) => {
      calls.withTools.push(req);
      return {
        ok: toolOk, text: '', functionCalls: toolOk ? toolCalls : [],
        tokensIn: 10, tokensOut: 20, estCostUsd: 0.00001, latencyMs: 120, model: 'fake-flash', finishReason: 'STOP',
      };
    },
    callText: async (req) => {
      calls.text.push(req);
      return {
        ok: true, text,
        tokensIn: 30, tokensOut: 40, estCostUsd: 0.00002, latencyMs: 200, model: 'fake-flash', finishReason: 'STOP',
      };
    },
  };
}

const DATE = '2026-12-01';

function briefingModel() {
  return fakeModel({
    toolCalls: [{ name: 'getDashboardSummary', args: {} }],
    text: 'Good morning. 120 students enrolled, 0 pending admissions.\nOUTCOME: report',
  });
}

function runsInserts(admin, table, status) {
  return admin.calls.filter((c) => c.op === 'insert' && c.table === table && (status === undefined || c.payload.status === status));
}

// ---------------------------------------------------------------- 0.2 ----

test('v184 Phase 0 (0.2): the fixed fail-closed reply is the exact agreed text', () => {
  assert.equal(
    auto.TOOL_LOOKUP_FAILED_REPLY,
    'Automation could not retrieve the school data for this task — the data lookup failed. No report was stored. Please retry the task or check the school data.',
  );
  // The engine returns that constant (not a model-written sentence) from the
  // fail-closed branch, and makes no final text call there.
  const src = fs.readFileSync(path.join(ROOT, 'supabase/functions/_shared/automation.ts'), 'utf8');
  assert.match(src, /if \(!toolRound\.ok \|\| allToolCallsFailed\(toolCallsMade\)\) \{\s*toolRoundFailed = true;\s*return \{\s*text: TOOL_LOOKUP_FAILED_REPLY,/s);
});

test('v184 Phase 0 (0.2a): forced tool-round failure — fixed reply, no final call, no task, run failed/tool_lookup_failed', async () => {
  const admin = makeMockAdmin();
  const model = fakeModel({ toolOk: false });
  const res = await auto.runAutomationTask(admin, automationAuth, 'principal_briefing', { model, dateIso: DATE });
  assert.equal(res.status, 'failed');
  assert.equal(res.reason, 'tool_lookup_failed');
  assert.equal(model.calls.text.length, 0, 'callText must NOT be called after a failed tool round');
  assert.equal(runsInserts(admin, 'ss_ai_tasks').length, 0, 'no report was stored');
  assert.equal(runsInserts(admin, 'ss_ai_action_approvals').length, 0, 'no approval was staged');
  // The claim is deleted (key freed) and the failure is logged keyless.
  const claimInsert = runsInserts(admin, 'ss_ai_automation_runs', 'running')[0];
  assert.ok(claimInsert, 'a claim must have been attempted');
  const deletes = admin.calls.filter((c) => c.op === 'delete' && c.table === 'ss_ai_automation_runs');
  assert.equal(deletes.length, 1, 'failed run must delete its claim row');
  assert.equal(deletes[0].val, claimInsert.generatedId);
  const failLog = runsInserts(admin, 'ss_ai_automation_runs', 'failed');
  assert.equal(failLog.length, 1);
  assert.equal(failLog[0].payload.idempotency_key, null);
  assert.equal(failLog[0].payload.details_json.reason, 'tool_lookup_failed');
  assert.ok(!admin.claimedKeys.has('school-1:principal_briefing:2026-12-01'), 'key must be free for a same-day retry');
});

test('v184 Phase 0 (0.2b): every tool call failing — same fail-closed outcome', async () => {
  const admin = makeMockAdmin();
  const model = fakeModel({
    toolCalls: [
      { name: 'fetch_student_data', args: {} },
      { name: 'bogus_tool_xyz', args: {} },
    ],
    text: 'Invented briefing with made-up numbers.\nOUTCOME: report',
  });
  const res = await auto.runAutomationTask(admin, automationAuth, 'principal_briefing', { model, dateIso: DATE });
  assert.equal(res.status, 'failed');
  assert.equal(res.reason, 'tool_lookup_failed');
  assert.equal(model.calls.text.length, 0, 'all tool calls failed, so no free-form final call');
  assert.equal(runsInserts(admin, 'ss_ai_tasks').length, 0, 'the invented text must never be stored');
  assert.equal(runsInserts(admin, 'ss_ai_automation_runs', 'failed').length, 1);
});

test('v184 Phase 0 (0.2 partial): one tool errors, one succeeds — the error is reported plainly in the final call', async () => {
  const admin = makeMockAdmin();
  const model = fakeModel({
    toolCalls: [
      { name: 'bogus_tool_xyz', args: {} },
      { name: 'getDashboardSummary', args: {} },
    ],
    text: 'The dashboard loaded but one lookup failed; see the error.\nOUTCOME: report',
  });
  const res = await auto.runAutomationTask(admin, automationAuth, 'principal_briefing', { model, dateIso: DATE });
  assert.equal(model.calls.text.length, 1, 'partial failure still gets a final call');
  const finalMessages = JSON.stringify(model.calls.text[0].messages);
  assert.match(finalMessages, /bogus_tool_xyz/, 'the failed tool name must reach the final call');
  assert.match(finalMessages, /unknown_tool/, 'the tool error text must reach the final call');
  assert.match(finalMessages, /getDashboardSummary/, 'the good tool result must reach the final call too');
  assert.equal(res.status, 'draft_created', 'a partial failure is not a total lookup failure');
});

// ---------------------------------------------------------------- 0.3 ----

test('v184 Phase 0 (0.3a): two concurrent runs — exactly one executes, the other skips as already_ran', async () => {
  const admin = makeMockAdmin();
  const model = briefingModel();
  const [r1, r2] = await Promise.all([
    auto.runAutomationTask(admin, automationAuth, 'principal_briefing', { model, dateIso: DATE }),
    auto.runAutomationTask(admin, automationAuth, 'principal_briefing', { model, dateIso: DATE }),
  ]);
  const sorted = [r1, r2].map((r) => `${r.status}/${r.reason || ''}`).sort();
  assert.deepEqual(sorted, ['draft_created/', 'skipped/already_ran']);
  assert.equal(runsInserts(admin, 'ss_ai_tasks').length, 1, 'exactly one briefing task row');
  assert.equal(runsInserts(admin, 'ss_ai_automation_runs', 'running').length, 2, 'both attempted the claim');
  assert.equal(runsInserts(admin, 'ss_ai_automation_runs', 'running').filter((c) => c.payload.idempotency_key === 'school-1:principal_briefing:2026-12-01').length, 2);
  const claimWins = admin.calls.filter((c) => c.op === 'update' && c.table === 'ss_ai_automation_runs');
  assert.equal(claimWins.length, 1, 'exactly one claim finalized');
  assert.equal(claimWins[0].payload.status, 'draft_created');
  const skipped = [r1, r2].find((r) => r.status === 'skipped');
  assert.equal(skipped.details.claimConflict, true);
});

test('v184 Phase 0 (0.3b): a failed run deletes its claim, so the same (school, task, date) retries and executes', async () => {
  const admin = makeMockAdmin();
  const failing = fakeModel({ toolOk: false });
  const r1 = await auto.runAutomationTask(admin, automationAuth, 'principal_briefing', { model: failing, dateIso: DATE });
  assert.equal(r1.status, 'failed');
  assert.equal(r1.reason, 'tool_lookup_failed');
  assert.equal(admin.claimedKeys.size, 0, 'failed claim must be freed');
  const retry = briefingModel();
  const r2 = await auto.runAutomationTask(admin, automationAuth, 'principal_briefing', { model: retry, dateIso: DATE });
  assert.equal(r2.status, 'draft_created', 'same-day retry must execute after the failure freed the key');
  assert.equal(r2.reason, undefined);
  assert.equal(runsInserts(admin, 'ss_ai_tasks').length, 1);
  const claims = runsInserts(admin, 'ss_ai_automation_runs', 'running');
  assert.equal(claims.length, 2, 'two claim attempts (failed + retry)');
  assert.notEqual(claims[0].generatedId, claims[1].generatedId, 'the retry claims a fresh row');
  const finalized = admin.calls.filter((c) => c.op === 'update-eq' && c.table === 'ss_ai_automation_runs');
  assert.equal(finalized.length, 1);
  assert.equal(finalized[0].val, claims[1].generatedId, 'the retry claimed a fresh row');
});

test('v184 Phase 0 (0.3c): already_ran skips are logged as a keyless skip row', async () => {
  const admin = makeMockAdmin({}, {
    preclaimed: ['school-1:principal_briefing:2026-12-01'],
  });
  const res = await auto.runAutomationTask(admin, automationAuth, 'principal_briefing', { model: briefingModel(), dateIso: DATE });
  assert.equal(res.status, 'skipped');
  assert.equal(res.reason, 'already_ran');
  assert.equal(runsInserts(admin, 'ss_ai_tasks').length, 0, 'a skip must not store a report');
  const skipLog = runsInserts(admin, 'ss_ai_automation_runs', 'skipped');
  assert.equal(skipLog.length, 1, 'the skip must be visible in the audit log');
  assert.equal(skipLog[0].payload.idempotency_key, null, 'skip rows are keyless so they never consume the day key');
  assert.equal(skipLog[0].payload.details_json.reason, 'already_ran');
});

// ---------------------------------------------------------------- 0.4 ----

test('v184 Phase 0 (0.4a): fetchActiveSchools pages through 101 active schools across two pages', async () => {
  const schools = Array.from({ length: 101 }, (_, i) => ({ id: `school-${i + 1}`, name: `School ${i + 1}` }));
  const admin = makeMockAdmin({ ss_schools: schools });
  const all = await auto.fetchActiveSchools(admin, null);
  assert.equal(all.length, 101, 'all 101 schools, not just the first 100');
  assert.equal(all[0].id, 'school-1');
  assert.equal(all[100].id, 'school-101');
  const ranges = admin.calls.filter((c) => c.op === 'range' && c.table === 'ss_schools');
  assert.deepEqual(ranges.map((r) => [r.from, r.to]), [[0, 99], [100, 199]]);
});

test('v184 Phase 0 (0.4a-filter): fetchActiveSchools with schoolIds filters the pages', async () => {
  const schools = Array.from({ length: 5 }, (_, i) => ({ id: `school-${i + 1}`, name: `School ${i + 1}` }));
  const admin = makeMockAdmin({ ss_schools: schools });
  const all = await auto.fetchActiveSchools(admin, ['school-3']);
  assert.deepEqual(all, [{ id: 'school-3', name: 'School 3' }]);
  assert.ok(admin.calls.some((c) => c.op === 'in' && c.table === 'ss_schools' && c.col === 'id'), 'the filter must be applied in the query');
});

test('v184 Phase 0 (0.4b): a school-query DB error surfaces — helper throws, runner maps it to 500 school_query_failed', async () => {
  const admin = makeMockAdmin({}, { schoolsError: 'connection refused' });
  await assert.rejects(() => auto.fetchActiveSchools(admin, null), /school_query_failed/);
  // The runner handler cannot be invoked under node (Deno.serve), so the
  // mapping is asserted statically: the runner calls the helper and turns
  // any throw into 500 school_query_failed — never a 200 with schools: 0.
  const runnerSrc = fs.readFileSync(path.join(ROOT, 'supabase/functions/ai-automation-runner/index.ts'), 'utf8');
  assert.match(runnerSrc, /fetchActiveSchools\(admin, schoolIds\)/);
  assert.match(runnerSrc, /catch \{\s*return jsonRes\(\{ ok: false, error: 'school_query_failed' \}, 500\);/s);
  assert.match(runnerSrc, /import \{ runAutomationTask, fetchActiveSchools \} from '\.\.\/_shared\/automation\.ts';/);
  assert.doesNotMatch(runnerSrc, /\.limit\(100\)/, 'the old silent .limit(100) cap must be gone from the runner');
  assert.match(
    fs.readFileSync(path.join(ROOT, 'supabase/functions/_shared/automation.ts'), 'utf8'),
    /export async function fetchActiveSchools\(/,
  );
});

// ---------------------------------------------------------------- 0.5 ----

test('v184 Phase 0 (0.5a): cap breach — skipped, NO Gemini call, one alert task; a second breach same day creates no second alert', async () => {
  const admin = makeMockAdmin({
    ss_ai_automation_budgets: [{ task_key: 'principal_briefing', max_runs_per_day: 1, warn_at_runs: 1 }],
    ss_ai_automation_runs: [{ id: 'run-1', task_key: 'principal_briefing' }],
  });
  const model = briefingModel();
  const r1 = await auto.runAutomationTask(admin, automationAuth, 'principal_briefing', { model, dateIso: DATE });
  assert.equal(r1.status, 'skipped');
  assert.equal(r1.reason, 'budget_cap_reached');
  assert.equal(r1.details.budgetCount, 1);
  assert.equal(r1.details.budgetCap, 1);
  assert.equal(model.calls.withTools.length, 0, 'a capped task must never call Gemini');
  assert.equal(model.calls.text.length, 0);
  assert.equal(runsInserts(admin, 'ss_ai_automation_runs', 'running').length, 0, 'a capped task must not consume a claim');
  const alerts = runsInserts(admin, 'ss_ai_tasks');
  assert.equal(alerts.length, 1, 'exactly one budget-cap alert task');
  assert.equal(alerts[0].payload.title, `Automation budget cap reached — principal_briefing — ${DATE}`);
  assert.equal(alerts[0].payload.priority, 'high');
  const skipLog = runsInserts(admin, 'ss_ai_automation_runs', 'skipped');
  assert.equal(skipLog.length, 1);
  assert.equal(skipLog[0].payload.details_json.reason, 'budget_cap_reached');

  // Second breach, same day: still skipped, still no Gemini call, and the
  // dedupe (school_id + title + due_date) means NO second alert row.
  const model2 = briefingModel();
  const r2 = await auto.runAutomationTask(admin, automationAuth, 'principal_briefing', { model: model2, dateIso: DATE });
  assert.equal(r2.status, 'skipped');
  assert.equal(r2.reason, 'budget_cap_reached');
  assert.equal(model2.calls.withTools.length, 0);
  assert.equal(runsInserts(admin, 'ss_ai_tasks').length, 1, 'second breach must not create a second alert');
});

test('v184 Phase 0 (0.5b): warn threshold — count at warn level sets budgetWarning on the run', async () => {
  const admin = makeMockAdmin({
    ss_ai_automation_budgets: [{ task_key: 'principal_briefing', max_runs_per_day: 4, warn_at_runs: 3 }],
    ss_ai_automation_runs: [
      { id: 'run-1', task_key: 'principal_briefing' },
      { id: 'run-2', task_key: 'principal_briefing' },
      { id: 'run-3', task_key: 'principal_briefing' },
    ],
  });
  const res = await auto.runAutomationTask(admin, automationAuth, 'principal_briefing', { model: briefingModel(), dateIso: DATE });
  assert.equal(res.status, 'draft_created', '3 of 4 runs is a warning, not a cap — the task still runs');
  assert.equal(res.details.budgetWarning, true);
  assert.equal(res.details.budgetCount, 3);
  assert.equal(res.details.budgetCap, 4);
  // The warning rides in the claim row's details_json on success.
  const finalize = admin.calls.find((c) => c.op === 'update' && c.table === 'ss_ai_automation_runs');
  assert.ok(finalize);
  assert.equal(finalize.payload.details_json.budgetWarning, true);
  assert.equal(finalize.payload.details_json.budgetCount, 3);
});

test('v184 Phase 0 (0.5c): run links — staged approval and stored task both carry run_id = the claim row id', async () => {
  // (i) Read-only output: the stored AI Task links back to the run.
  const adminTask = makeMockAdmin();
  const rTask = await auto.runAutomationTask(adminTask, automationAuth, 'principal_briefing', { model: briefingModel(), dateIso: DATE });
  assert.equal(rTask.status, 'draft_created');
  const taskInsert = runsInserts(adminTask, 'ss_ai_tasks')[0];
  const taskClaim = runsInserts(adminTask, 'ss_ai_automation_runs', 'running')[0];
  const claimEq = adminTask.calls.find((c) => c.op === 'update-eq' && c.table === 'ss_ai_automation_runs');
  assert.ok(claimEq, 'claim finalized by update');
  assert.equal(claimEq.val, taskClaim.generatedId);
  assert.equal(taskInsert.payload.run_id, claimEq.val, 'task run_id must equal the claim row id');

  // (ii) Staged approval: the fee-reminder approval links back too.
  const adminAppr = makeMockAdmin();
  const feeModel = fakeModel({
    toolCalls: [{ name: 'draftFeeReminder', args: { cls: '8th-A', body: 'Please pay pending fees.' } }],
    text: 'Reminder drafts ready.\nOUTCOME: draft',
  });
  const rAppr = await auto.runAutomationTask(adminAppr, automationAuth, 'finance_reminder', { model: feeModel, dateIso: DATE });
  assert.equal(rAppr.status, 'draft_created');
  assert.equal(rAppr.details.actionType, 'draft_fee_reminder');
  const apprInsert = runsInserts(adminAppr, 'ss_ai_action_approvals')[0];
  assert.ok(apprInsert, 'approval must be staged');
  const apprClaim = runsInserts(adminAppr, 'ss_ai_automation_runs', 'running')[0];
  const claimEq2 = adminAppr.calls.find((c) => c.op === 'update-eq' && c.table === 'ss_ai_automation_runs');
  assert.equal(claimEq2.val, apprClaim.generatedId);
  assert.equal(apprInsert.payload.run_id, claimEq2.val, 'approval run_id must equal the claim row id');
});

test('v184 Phase 0 (0.5 semantics): budget defaults and precedence — no row, explicit row, bare row, school-wide cap, warn at 75%', async () => {
  // No row at all: school-wide 32 runs/day, per-task 4 runs/day, warn 75%.
  const none = makeMockAdmin({ ss_ai_automation_runs: [] });
  const d0 = await auto.checkAutomationBudget(none, 'school-1', 'principal_briefing', DATE);
  assert.equal(d0.cap, 4);
  assert.equal(d0.schoolCap, 32);
  assert.equal(d0.warnAt, 3, 'warn at 75% of the per-task cap (floor(4 * 0.75))');
  assert.equal(d0.allowed, true);
  assert.equal(d0.budgetWarning, false);

  // Count 3 of 4 (no row): warn fires, still allowed. Count 4: capped.
  const warn = makeMockAdmin({
    ss_ai_automation_runs: [
      { id: 'r1', task_key: 'principal_briefing' },
      { id: 'r2', task_key: 'principal_briefing' },
      { id: 'r3', task_key: 'principal_briefing' },
    ],
  });
  const dWarn = await auto.checkAutomationBudget(warn, 'school-1', 'principal_briefing', DATE);
  assert.equal(dWarn.budgetWarning, true);
  assert.equal(dWarn.allowed, true);
  const capped = makeMockAdmin({
    ss_ai_automation_runs: [
      { id: 'r1', task_key: 'principal_briefing' },
      { id: 'r2', task_key: 'principal_briefing' },
      { id: 'r3', task_key: 'principal_briefing' },
      { id: 'r4', task_key: 'principal_briefing' },
    ],
  });
  const dCap = await auto.checkAutomationBudget(capped, 'school-1', 'principal_briefing', DATE);
  assert.equal(dCap.allowed, false);

  // An explicit row's values always win over the defaults.
  const explicit = makeMockAdmin({
    ss_ai_automation_budgets: [
      { task_key: 'principal_briefing', max_runs_per_day: 2, warn_at_runs: 1 },
      { task_key: '*', max_runs_per_day: 10, warn_at_runs: 9 },
    ],
    ss_ai_automation_runs: [{ id: 'r1', task_key: 'principal_briefing' }],
  });
  const dExp = await auto.checkAutomationBudget(explicit, 'school-1', 'principal_briefing', DATE);
  assert.equal(dExp.cap, 2);
  assert.equal(dExp.schoolCap, 10);
  assert.equal(dExp.warnAt, 1);
  assert.equal(dExp.budgetWarning, true, '1 run already at warn_at_runs 1');
  assert.equal(dExp.allowed, true, '1 of 2 still allowed');

  // A bare per-task row gets the TABLE default 32, NOT the code default 4
  // (migration 70: max_runs_per_day integer not null default 32 — a row
  // inserted with only task_key reads back as 32). 5 runs must be allowed.
  const bare = makeMockAdmin({
    ss_ai_automation_budgets: [{ task_key: 'principal_briefing', max_runs_per_day: 32, warn_at_runs: 24 }],
    ss_ai_automation_runs: Array.from({ length: 5 }, (_, i) => ({ id: `r${i + 1}`, task_key: 'principal_briefing' })),
  });
  const dBare = await auto.checkAutomationBudget(bare, 'school-1', 'principal_briefing', DATE);
  assert.equal(dBare.cap, 32);
  assert.equal(dBare.allowed, true, '5 runs is fine under a 32 cap; under the 4 default it would be capped');
  assert.equal(dBare.budgetWarning, false);
  const sql70 = fs.readFileSync(path.join(ROOT, 'supabase/70_ai_automation_budgets.sql'), 'utf8');
  assert.match(sql70, /max_runs_per_day integer not null default 32/);
  assert.match(sql70, /warn_at_runs\s+integer not null default 24/);

  // School-wide cap binds even when the per-task cap is fine: '*' = 2 and
  // the school already ran 2 tasks today (different tasks).
  const schoolWide = makeMockAdmin({
    ss_ai_automation_budgets: [{ task_key: '*', max_runs_per_day: 2, warn_at_runs: 2 }],
    ss_ai_automation_runs: [
      { id: 'r1', task_key: 'absence_alert' },
      { id: 'r2', task_key: 'finance_reminder' },
    ],
  });
  const dSchool = await auto.checkAutomationBudget(schoolWide, 'school-1', 'principal_briefing', DATE);
  assert.equal(dSchool.count, 0, 'this task has not run today');
  assert.equal(dSchool.schoolCount, 2);
  assert.equal(dSchool.schoolCap, 2);
  assert.equal(dSchool.allowed, false, 'school-wide cap reached');
});

test('v184 Phase 0 (0.5 fallback): budgets-table query error never blocks execution', async () => {
  const admin = makeMockAdmin({}, { budgetsError: 'relation "ss_ai_automation_budgets" does not exist' });
  const res = await auto.runAutomationTask(admin, automationAuth, 'principal_briefing', { model: briefingModel(), dateIso: DATE });
  assert.equal(res.status, 'draft_created', 'a missing budgets table (migration 70 not yet applied) must not block the run');
  assert.ok(String(res.details.budgetCheckError || '').includes('does not exist'), 'the error is recorded in run details');
});
