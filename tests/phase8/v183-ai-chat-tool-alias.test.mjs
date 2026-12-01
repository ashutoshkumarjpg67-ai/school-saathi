import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const CHAT_SRC = fs.readFileSync(path.join(ROOT, 'supabase/functions/ai-chat/index.ts'), 'utf8');

// v183 hotfix — live bug 1 Dec 2026: the AI chat was asked for student
// details, Gemini called a tool named `get_students` (which does not exist),
// and after the lookup failed it invented "total enrollment of 1 student"
// for Don Basco Public School, which has 0 students. Two fixes:
//   (1) TOOL_ALIASES maps invented tool names to the real read tools.
//   (2) Fail-closed: when EVERY tool call fails, ai-chat returns a fixed
//       reply and never makes a second free-form model call.

// --- Minimal fake Supabase admin client (same shape as v182-core) -----------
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
          const list = Array.isArray(payload) ? payload : [payload];
          const res = { data: list.map((_, i) => ({ id: 'att-' + i })), error: null };
          return { select() { return { then(r) { r(res); } }; } };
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

const BASE_ROWS = {
  ss_students: [{ id: 'stu-1', name: 'Ram Kumar', cls: '8th-A', roll: 1, status: 'Active', guardian: 'Shyam Kumar' }],
  ss_fee_records: [{ amount: 500, status: 'Pending' }],
  ss_attendance: [{ status: 'Present' }, { status: 'Absent' }],
  ss_notices: [{ id: 'new-id-1', title: 'Winter Holiday' }],
  ss_fee_structure: [],
};

function schoolAuth(overrides = {}) {
  return {
    schoolId: 'school-1', schoolName: 'Don Basco Public School', role: 'school',
    actorId: 'actor-1', actorName: 'Admin', allowedClasses: null, allowedStudentId: null,
    ...overrides,
  };
}

async function loadTools() {
  return import(new URL('../../supabase/functions/_shared/tools.ts', import.meta.url));
}

test('v183: invented get_students resolves to listStudents and returns real data', async () => {
  const tools = await loadTools();
  const calls = [];
  const admin = makeFakeAdmin(BASE_ROWS, calls);
  const res = await tools.executeToolCall(admin, schoolAuth(), 'get_students', {});
  assert.equal(res.ok, true);
  assert.equal(res.resolvedTool, 'listStudents');
  assert.equal(res.data.students.length, 1);
  assert.equal(res.data.students[0].name, 'Ram Kumar');
  // No PII leaks through the alias either.
  assert.equal(res.data.students[0].phone, undefined);
  assert.equal(res.data.students[0].email, undefined);
});

test('v183: every alias resolves to a real read tool; real names are unchanged', async () => {
  const tools = await loadTools();
  assert.equal(tools.resolveToolName('get_students'), 'listStudents');
  assert.equal(tools.resolveToolName('get_students_list'), 'listStudents');
  assert.equal(tools.resolveToolName('list_students'), 'listStudents');
  assert.equal(tools.resolveToolName('getStudents'), 'listStudents');
  assert.equal(tools.resolveToolName('get_all_students'), 'listStudents');
  assert.equal(tools.resolveToolName('get_dashboard_summary'), 'getDashboardSummary');
  assert.equal(tools.resolveToolName('get_fees'), 'getFeeSummary');
  assert.equal(tools.resolveToolName('get_attendance'), 'getAttendance');
  // Identity for real names — no aliasing of the declared tools.
  assert.equal(tools.resolveToolName('listStudents'), 'listStudents');
  assert.equal(tools.resolveToolName('getDashboardSummary'), 'getDashboardSummary');
  // Invariant: no alias may ever point at a write tool.
  for (const [alias, target] of Object.entries(tools.TOOL_ALIASES)) {
    const def = tools.TOOL_REGISTRY.find((t) => t.name === target);
    assert.ok(def, `alias ${alias} must point at a real tool`);
    assert.equal(def.kind, 'read', `alias ${alias} -> ${target} must be a read tool`);
  }
  // Aliased dashboard summary returns the verified DB count (1 fake row here).
  const calls = [];
  const admin = makeFakeAdmin(BASE_ROWS, calls);
  const sum = await tools.executeToolCall(admin, schoolAuth(), 'get_dashboard_summary', {});
  assert.equal(sum.ok, true);
  assert.equal(sum.resolvedTool, 'getDashboardSummary');
  assert.equal(sum.data.enrolled_students, 1);
});

test('v183: a genuinely unknown tool still fails unknown_tool; aliases inherit role gating', async () => {
  const tools = await loadTools();
  const calls = [];
  const admin = makeFakeAdmin(BASE_ROWS, calls);
  const unknown = await tools.executeToolCall(admin, schoolAuth(), 'delete_everything', {});
  assert.deepEqual(unknown, { ok: false, error: 'unknown_tool' });
  // Parent may not list students — the alias must not bypass the role check.
  const parent = await tools.executeToolCall(admin, schoolAuth({ role: 'parent' }), 'get_students', {});
  assert.deepEqual(parent, { ok: false, error: 'role_forbidden' });
});

test('v183: allToolCallsFailed is true only when tools ran and every one failed', async () => {
  const tools = await loadTools();
  assert.equal(tools.allToolCallsFailed([{ name: 'get_students', result: { ok: false, error: 'unknown_tool' } }]), true);
  assert.equal(tools.allToolCallsFailed([
    { name: 'get_students', result: { ok: false, error: 'unknown_tool' } },
    { name: 'listStudents', result: { ok: false, error: 'role_forbidden' } },
  ]), true);
  // Mixed: one success means the final answer may use the good result.
  assert.equal(tools.allToolCallsFailed([
    { name: 'get_students', result: { ok: false, error: 'unknown_tool' } },
    { name: 'listStudents', result: { ok: true, data: { students: [] } } },
  ]), false);
  // No tool calls at all: plain-text flow, not fail-closed.
  assert.equal(tools.allToolCallsFailed([]), false);
  // All succeeded.
  assert.equal(tools.allToolCallsFailed([{ name: 'listStudents', result: { ok: true, data: {} } }]), false);
});

test('v183: ai-chat fail-closed wiring — fixed reply, no second model call, no proposal from it', () => {
  // Exact fixed text (the live bug's remedy — never a made-up number).
  assert.match(
    CHAT_SRC,
    /TOOL_LOOKUP_FAILED_REPLY =\s*"Sorry — I couldn't retrieve the student details right now \(the lookup failed\)\. Please check the Students page, or try again\."/,
  );
  // The handler computes the predicate from the tool round's results.
  assert.match(CHAT_SRC, /const allToolsFailed = allToolCallsFailed\(toolCallsMade\);/);
  // Fail-closed branch returns the fixed text as the reply object…
  assert.match(CHAT_SRC, /if \(allToolsFailed\) \{\s*aiRes = \{/);
  assert.match(CHAT_SRC, /text: TOOL_LOOKUP_FAILED_REPLY,/);
  // …and the free-form model call lives only in the else branch.
  assert.match(CHAT_SRC, /\} else \{\s*aiRes = await callGemini\(\{/);
  // The deterministic proposal fallbacks must never stage the apology text.
  assert.match(CHAT_SRC, /if \(aiRes\.ok && !allToolsFailed && !proposalToStage/);
  // The TOOL RESULTS transcript + action cards show the real (resolved) tool.
  assert.match(CHAT_SRC, /resolvedTool \|\| fc\.name/);
});
