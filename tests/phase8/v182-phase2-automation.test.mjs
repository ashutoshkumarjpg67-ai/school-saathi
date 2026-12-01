import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

// v182 Phase 2 — Automation: pg_cron + ai-automation-runner + audit log.
// Drafts/approvals in-app only. NO WhatsApp sending anywhere.

// --- Fake Supabase admin (table -> rows map, records inserts) ---------------
function makeFakeAdmin(rows, calls) {
  return {
    from(table) {
      const q = {
        table,
        _rows: rows[table] || [],
        select() { return q; },
        eq() { return q; },
        neq() { return q; },
        in() { return q; },
        ilike() { return q; },
        order() { return q; },
        limit() { return q; },
        gt() { return q; },
        gte() { return q; },
        insert(payload) {
          calls.push({ op: 'insert', table, payload });
          return {
            select() {
              return {
                single: async () => ({ data: { id: 'new-id-1' }, error: null }),
                maybeSingle: async () => ({
                  data: { id: 'new-id-1', action_type: payload.action_type || null, preview_summary: payload.preview_summary || null, status: payload.status || null },
                  error: null,
                }),
              };
            },
          };
        },
        upsert(payload) {
          calls.push({ op: 'upsert', table, payload });
          return { select() { return { then(r) { r({ data: [], error: null }); } }; } };
        },
        update() { return { eq: () => q }; },
        delete() { return { eq: () => q, in: () => q }; },
        maybeSingle: async () => ({ data: q._rows[0] || null, error: null }),
        single: async () => ({ data: q._rows[0] || null, error: null }),
        then(resolve) { resolve({ data: q._rows, error: null }); },
      };
      return q;
    },
  };
}

const automationAuth = {
  schoolId: 'school-1', schoolName: 'Don Basco Public School', role: 'school',
  actorId: 'automation', actorName: 'Automation Runner', allowedClasses: null, allowedStudentId: null,
};

function fakeModel(toolCalls, text) {
  return {
    callWithTools: async () => ({
      ok: true, text: '', functionCalls: toolCalls,
      tokensIn: 10, tokensOut: 20, estCostUsd: 0.00001, latencyMs: 120, model: 'fake-flash', finishReason: 'STOP',
    }),
    callText: async () => ({
      ok: true, text,
      tokensIn: 30, tokensOut: 40, estCostUsd: 0.00002, latencyMs: 200, model: 'fake-flash', finishReason: 'STOP',
    }),
  };
}

test('v182 Phase 2 REGRESSION (live smoke test 1 Dec): runAutomationTask with NO opts.model uses the real default model wiring — must not throw "callWithTools is not defined"', async () => {
  const auto = await import(new URL('../../supabase/functions/_shared/automation.ts', import.meta.url));
  // The live runner passes no model, so runAutomationTask builds its own:
  // { callWithTools: callGeminiWithTools, callText: callGemini }. The
  // original code wrote the shorthand { callWithTools, ... } with no such
  // identifier in scope — a ReferenceError that rejected every school's run
  // as runner_exception with NOTHING logged (it threw before the try).
  // This test runs the real default path with a stubbed Gemini fetch.
  const prevDeno = globalThis.Deno;
  const prevFetch = globalThis.fetch;
  globalThis.Deno = { env: { get: (k) => (k === 'GEMINI_API_KEY' ? 'test-key-123' : '') } };
  const geminiBody = {
    candidates: [{ content: { parts: [{ text: 'All quiet today. No action needed.\nOUTCOME: none' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 25 },
  };
  let fetchCalls = 0;
  globalThis.fetch = async (url) => {
    fetchCalls++;
    if (String(url).includes('generativelanguage.googleapis.com')) {
      return { ok: true, status: 200, json: async () => geminiBody };
    }
    throw new Error('unexpected fetch ' + url);
  };
  try {
    const calls = [];
    const admin = makeFakeAdmin({}, calls);
    const res = await auto.runAutomationTask(admin, automationAuth, 'principal_briefing', { dateIso: '2026-12-01' });
    assert.ok(!String(res.reason || '').includes('callWithTools'), 'must not throw the old ReferenceError, got: ' + res.reason);
    assert.equal(res.status, 'ok');
    assert.ok(fetchCalls >= 2, 'tool round + final text call both hit the model, got ' + fetchCalls);
    const runLog = calls.find((c) => c.op === 'insert' && c.table === 'ss_ai_automation_runs');
    assert.ok(runLog, 'run must be logged (the old bug logged nothing)');
    assert.equal(runLog.payload.status, 'ok');
  } finally {
    if (prevDeno === undefined) delete globalThis.Deno; else globalThis.Deno = prevDeno;
    globalThis.fetch = prevFetch;
  }
});

test('v182 Phase 2: default model wiring binds the imported callGeminiWithTools (static guard)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'supabase/functions/_shared/automation.ts'), 'utf8');
  assert.match(src, /callWithTools: callGeminiWithTools/);
  assert.doesNotMatch(src, /\{\s*callWithTools,/);
});

test('v182 Phase 2: 8 automation tasks defined; idempotency key is deterministic per school/task/date', async () => {
  const auto = await import(new URL('../../supabase/functions/_shared/automation.ts', import.meta.url));
  assert.equal(Object.keys(auto.AUTOMATION_TASKS).length, 8);
  for (const [key, def] of Object.entries(auto.AUTOMATION_TASKS)) {
    assert.ok(def.agent, key);
    assert.ok(def.titleEn && def.titleHi, key);
    const p = def.prompt('2026-12-01', '2026–27');
    assert.match(p, /2026-12-01/, key);
    assert.match(p, /OUTCOME:/, key);
  }
  assert.equal(auto.buildIdempotencyKey('s1', 'finance_reminder', '2026-12-01'), 's1:finance_reminder:2026-12-01');
  assert.notEqual(
    auto.buildIdempotencyKey('s1', 'finance_reminder', '2026-12-01'),
    auto.buildIdempotencyKey('s1', 'finance_reminder', '2026-12-02'),
  );
});

test('v182 Phase 2: principal briefing (Ask) stores the report as an AI Task and logs draft_created', async () => {
  const auto = await import(new URL('../../supabase/functions/_shared/automation.ts', import.meta.url));
  const calls = [];
  const admin = makeFakeAdmin({}, calls);
  const model = fakeModel(
    [{ name: 'getDashboardSummary', args: {} }],
    'Good morning. 120 students enrolled, 0 pending admissions.\nOUTCOME: report',
  );
  const res = await auto.runAutomationTask(admin, automationAuth, 'principal_briefing', { model, dateIso: '2026-12-01' });
  assert.equal(res.status, 'draft_created');
  const taskInsert = calls.find((c) => c.op === 'insert' && c.table === 'ss_ai_tasks');
  assert.ok(taskInsert, 'briefing must be stored as an AI Task for the admin to read');
  assert.match(taskInsert.payload.title, /Principal daily briefing — 2026-12-01/);
  const runLog = calls.find((c) => c.op === 'insert' && c.table === 'ss_ai_automation_runs');
  assert.ok(runLog);
  assert.equal(runLog.payload.status, 'draft_created');
  assert.equal(runLog.payload.idempotency_key, 'school-1:principal_briefing:2026-12-01');
  assert.ok(res.tokensIn > 0 && res.tokensOut > 0);
});

test('v182 Phase 2: not_allow skips, kill switch skips, already-ran skips (idempotency)', async () => {
  const auto = await import(new URL('../../supabase/functions/_shared/automation.ts', import.meta.url));
  const model = fakeModel([], 'OUTCOME: report');

  // not_allow
  const calls1 = [];
  const admin1 = makeFakeAdmin({ ss_ai_automation_settings: [{ permission: 'not_allow' }] }, calls1);
  const r1 = await auto.runAutomationTask(admin1, automationAuth, 'finance_reminder', { model, dateIso: '2026-12-01' });
  assert.equal(r1.status, 'skipped');
  assert.equal(r1.reason, 'permission_not_allow');
  assert.ok(!calls1.some((c) => c.table === 'ss_ai_tasks'), 'not_allow must create nothing');
  assert.equal(calls1.find((c) => c.table === 'ss_ai_automation_runs').payload.status, 'skipped');

  // kill switch paused
  const calls2 = [];
  const admin2 = makeFakeAdmin({ ss_ai_automation_global: [{ paused: true }] }, calls2);
  const r2 = await auto.runAutomationTask(admin2, automationAuth, 'principal_briefing', { model, dateIso: '2026-12-01' });
  assert.equal(r2.status, 'skipped');
  assert.equal(r2.reason, 'automation_paused');
  assert.ok(!calls2.some((c) => c.table === 'ss_ai_tasks'));

  // already ran today
  const calls3 = [];
  const admin3 = makeFakeAdmin({ ss_ai_automation_runs: [{ id: 'run-1', status: 'draft_created' }] }, calls3);
  const r3 = await auto.runAutomationTask(admin3, automationAuth, 'principal_briefing', { model, dateIso: '2026-12-01' });
  assert.equal(r3.status, 'skipped');
  assert.equal(r3.reason, 'already_ran');
  assert.ok(!calls3.some((c) => c.table === 'ss_ai_tasks' || c.table === 'ss_ai_action_approvals'), 'retry must not act twice');
  assert.ok(!calls3.some((c) => c.table === 'ss_ai_automation_runs'), 'retry must not log a second run');
});

test('v182 Phase 2: OUTCOME none logs ok with no task; fee-reminder draft stages an approval (Ask)', async () => {
  const auto = await import(new URL('../../supabase/functions/_shared/automation.ts', import.meta.url));

  const callsNone = [];
  const adminNone = makeFakeAdmin({}, callsNone);
  const rNone = await auto.runAutomationTask(
    adminNone, automationAuth, 'timetable_conflict',
    { model: fakeModel([{ name: 'getTimetable', args: {} }], 'No conflicts found.\nOUTCOME: none'), dateIso: '2026-12-01' },
  );
  assert.equal(rNone.status, 'ok');
  assert.ok(!callsNone.some((c) => c.table === 'ss_ai_tasks'), 'nothing to report means no task');

  const callsDraft = [];
  const adminDraft = makeFakeAdmin({}, callsDraft);
  const rDraft = await auto.runAutomationTask(
    adminDraft, automationAuth, 'finance_reminder',
    {
      model: fakeModel(
        [{ name: 'draftFeeReminder', args: { cls: '8th-A', body: 'Please pay pending fees.' } }],
        'Reminder drafts ready.\nOUTCOME: draft',
      ),
      dateIso: '2026-12-01',
    },
  );
  assert.equal(rDraft.status, 'draft_created');
  assert.equal(rDraft.details.actionType, 'draft_fee_reminder');
  assert.ok(callsDraft.some((c) => c.op === 'insert' && c.table === 'ss_ai_action_approvals'));
  assert.ok(!callsDraft.some((c) => c.op === 'insert' && c.table === 'ss_ai_tasks'));
});

test('v182 Phase 2: Always Allow fee reminder auto-approves the draft (still a draft, never sent); unknown task fails', async () => {
  const auto = await import(new URL('../../supabase/functions/_shared/automation.ts', import.meta.url));
  const calls = [];
  const admin = makeFakeAdmin({ ss_ai_automation_settings: [{ permission: 'always_allow' }] }, calls);
  const res = await auto.runAutomationTask(
    admin, automationAuth, 'finance_reminder',
    {
      model: fakeModel(
        [{ name: 'draftFeeReminder', args: { cls: '8th-A', body: 'Please pay pending fees.' } }],
        'Reminder drafts ready.\nOUTCOME: draft',
      ),
      dateIso: '2026-12-01',
    },
  );
  assert.equal(res.status, 'draft_created', 'auto-approved draft is still a draft, never a send');
  assert.equal(res.details.draftOnly, true);
  assert.ok(!calls.some((c) => c.table === 'ss_ai_action_approvals'), 'Always Allow executes, it does not stage');

  const rBad = await auto.runAutomationTask(admin, automationAuth, 'bogus_task', { model: fakeModel([], ''), dateIso: '2026-12-01' });
  assert.equal(rBad.status, 'failed');
  assert.equal(rBad.reason, 'unknown_task');
});

test('v182 Phase 2: runner authenticates by shared secret and never sends WhatsApp; cron SQL has both schedules', () => {
  const runnerSrc = fs.readFileSync(path.join(ROOT, 'supabase/functions/ai-automation-runner/index.ts'), 'utf8');
  assert.match(runnerSrc, /AUTOMATION_SECRET/);
  assert.match(runnerSrc, /x-automation-secret/);
  assert.match(runnerSrc, /automation_not_configured/);
  assert.match(runnerSrc, /delivery: 'in_app_draft_only'/);
  assert.match(runnerSrc, /WHATSAPP SEND STEP/);
  assert.doesNotMatch(runnerSrc, /graph\.facebook\.com|whatsapp\.com|wa\.me/);
  assert.doesNotMatch(runnerSrc, /fetch\(['"]https:\/\/graph/);
  const sql = fs.readFileSync(path.join(ROOT, 'supabase/68_ai_automation_cron.sql'), 'utf8');
  assert.match(sql, /'30 3 \* \* \*'/);
  assert.match(sql, /'30 12 \* \* \*'/);
  assert.match(sql, /vault\.create_secret/);
  assert.match(sql, /ai-automation-morning/);
  assert.match(sql, /ai-automation-evening/);
  assert.match(sql, /bsjqeeeemwimzldrehpw/);
  assert.match(sql, /principal_briefing.*absence_alert.*finance_reminder/s);
});
