import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAppContext } from '../harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

// v182 CORE phase — Muse-like base core: tools registry, memory layer,
// verification layer, permission layer, agent loop with native function
// calling, shared write executor in ai-approve-action.

// --- Minimal fake Supabase admin client -------------------------------------
// Chainable query stub: every method returns the query object (awaitable via
// a then() that resolves with the configured rows for the table).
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
                // Echo the staged row's key fields (mirrors Supabase .select()).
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
          // Real .upsert().select() returns a thenable builder.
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

test('v182 CORE: tools registry — 18 tools, JSON schemas, no deletes, parent read-only', async () => {
  const tools = await import(new URL('../../supabase/functions/_shared/tools.ts', import.meta.url));
  assert.equal(tools.TOOL_REGISTRY.length, 18);
  const reads = tools.TOOL_REGISTRY.filter((t) => t.kind === 'read');
  const writes = tools.TOOL_REGISTRY.filter((t) => t.kind === 'write');
  assert.equal(reads.length, 11);
  assert.equal(writes.length, 7);
  for (const t of tools.TOOL_REGISTRY) {
    assert.ok(t.name && t.description, t.name);
    assert.equal(t.parameters.type, 'object', t.name);
    assert.ok(Array.isArray(t.roles) && t.roles.length > 0, t.name);
    assert.doesNotMatch(t.name, /delete|drop|remove/i, t.name);
  }
  for (const t of writes) {
    assert.ok(t.actionType, t.name);
    assert.ok(t.targetTable, t.name);
  }
  // Parent gets read tools only — never a write.
  const parentTools = tools.toolsForRole('parent');
  assert.ok(parentTools.length > 0);
  assert.ok(parentTools.every((t) => t.kind === 'read'), 'parent must be read-only');
  assert.ok(parentTools.some((t) => t.name === 'getStudentProfile'));
  assert.ok(!parentTools.some((t) => t.name === 'createNotice'));
  // Teacher: attendance/homework/exam yes, add student no.
  const teacherTools = tools.toolsForRole('teacher').map((t) => t.name);
  assert.ok(teacherTools.includes('markAttendance'));
  assert.ok(teacherTools.includes('createHomework'));
  assert.ok(teacherTools.includes('createExam'));
  assert.ok(!teacherTools.includes('addStudent'));
  assert.ok(teacherTools.includes('getDashboardSummary'));
  // Gemini function declarations shape.
  const decls = tools.toolsToFunctionDeclarations(tools.toolsForRole('school'));
  assert.equal(decls.length, 18);
  for (const d of decls) {
    assert.ok(d.name && d.description);
    assert.equal(d.parameters.type, 'object');
  }
});

test('v182 CORE: validateToolCall rejects missing/invalid args, accepts valid ones', async () => {
  const tools = await import(new URL('../../supabase/functions/_shared/tools.ts', import.meta.url));
  const mark = tools.TOOL_REGISTRY.find((t) => t.name === 'markAttendance');
  assert.equal(tools.validateToolCall(mark, { cls: '8th-A', date: '2026-12-01' }).ok, false); // records missing
  assert.equal(tools.validateToolCall(mark, { cls: '8th-A', date: '2026-12-01', records: [{ studentId: 's1', status: 'Sleeping' }] }).ok, false);
  assert.equal(tools.validateToolCall(mark, { cls: '8th-A', date: '2026-12-01', records: [{ studentId: 's1', status: 'Present' }] }).ok, true);
  const fee = tools.TOOL_REGISTRY.find((t) => t.name === 'recordFeePayment');
  assert.equal(tools.validateToolCall(fee, { studentId: 's1', amount: '500', month: 'Dec' }).ok, false); // amount must be a number
  assert.equal(tools.validateToolCall(fee, { studentId: 's1', amount: 500, month: 'Dec' }).ok, true);
  assert.equal(tools.validateToolCall(fee, { studentId: 's1', amount: 500 }).ok, false); // month missing
});

test('v182 CORE: executeToolCall reads are scoped — parent sees only own child, teacher only own classes', async () => {
  const tools = await import(new URL('../../supabase/functions/_shared/tools.ts', import.meta.url));
  const calls = [];
  const admin = makeFakeAdmin(BASE_ROWS, calls);

  const prof = await tools.executeToolCall(admin, schoolAuth(), 'getStudentProfile', { studentId: 'stu-1' });
  assert.equal(prof.ok, true);
  assert.equal(prof.data.student.name, 'Ram Kumar');
  assert.equal(prof.data.fee_pending_inr, 500);
  assert.equal(prof.data.attendance_present_days, 1);

  // Parent with the linked child: ok. Parent with another child id: refused.
  const parentOk = await tools.executeToolCall(admin, schoolAuth({ role: 'parent', allowedStudentId: 'stu-1' }), 'getStudentProfile', { studentId: 'stu-1' });
  assert.equal(parentOk.ok, true);
  const parentNo = await tools.executeToolCall(admin, schoolAuth({ role: 'parent', allowedStudentId: 'stu-2' }), 'getStudentProfile', { studentId: 'stu-1' });
  assert.equal(parentNo.ok, false);
  assert.equal(parentNo.error, 'student_not_allowed');

  // Teacher asking for a class they do not teach: refused.
  const teacherNo = await tools.executeToolCall(
    admin,
    schoolAuth({ role: 'teacher', allowedClasses: ['6th-A'] }),
    'getAttendance',
    { date: '2026-12-01', cls: '8th-A' },
  );
  assert.equal(teacherNo.ok, false);
  assert.equal(teacherNo.error, 'class_not_allowed');

  // Unknown tool + parent trying a write: refused.
  assert.equal((await tools.executeToolCall(admin, schoolAuth(), 'deleteEverything', {})).error, 'unknown_tool');
  const parentWrite = await tools.executeToolCall(admin, schoolAuth({ role: 'parent', allowedStudentId: 'stu-1' }), 'createNotice', { title: 'x', body: 'y' });
  assert.equal(parentWrite.error, 'role_forbidden');
  const teacherAdd = await tools.executeToolCall(admin, schoolAuth({ role: 'teacher', allowedClasses: ['8th-A'] }), 'addStudent', { name: 'A', cls: '8th-A', guardian: 'B' });
  assert.equal(teacherAdd.error, 'role_forbidden');
});

test('v182 CORE: executeToolCall writes stage an approval in chat (Ask) — never execute directly', async () => {
  const tools = await import(new URL('../../supabase/functions/_shared/tools.ts', import.meta.url));
  const calls = [];
  const admin = makeFakeAdmin(BASE_ROWS, calls);
  const res = await tools.executeToolCall(
    admin,
    schoolAuth(),
    'createNotice',
    { title: 'Winter Holiday', body: 'School closed tomorrow.', date: '2026-12-02' },
    { conversationId: 'conv-1', agent: 'operations' },
  );
  assert.equal(res.ok, true);
  assert.equal(res.staged, true);
  assert.equal(res.approval.action_type, 'create_notice');
  assert.equal(res.approval.status, 'pending');
  // The approval row was staged; no notice row was written.
  assert.ok(calls.some((c) => c.op === 'insert' && c.table === 'ss_ai_action_approvals'));
  assert.ok(!calls.some((c) => c.op === 'insert' && c.table === 'ss_notices'));
});

test('v182 CORE: executeWriteAction runs a write and verifies it by re-read; fee reminders are draft-only', async () => {
  const tools = await import(new URL('../../supabase/functions/_shared/tools.ts', import.meta.url));
  const calls = [];
  const admin = makeFakeAdmin(BASE_ROWS, calls);
  const notice = await tools.executeWriteAction(admin, schoolAuth(), 'create_notice', { title: 'Winter Holiday', date: '2026-12-02', body: 'Closed.' }, 'appr-1');
  assert.equal(notice.ok, true);
  assert.equal(notice.verified, true);
  assert.equal(notice.insertedId, 'new-id-1');

  const draft = await tools.executeWriteAction(admin, schoolAuth(), 'draft_fee_reminder', { body: 'Please pay.' }, 'appr-2');
  assert.equal(draft.ok, true);
  assert.equal(draft.draftOnly, true);
  assert.ok(!calls.some((c) => c.op === 'insert' && c.table === 'ss_notices' && c.payload?.body === 'Please pay.'));

  // markAttendance: 2 records → 2 upserted ids → verified.
  const att = await tools.executeWriteAction(admin, schoolAuth(), 'mark_attendance', {
    cls: '8th-A', date: '2026-12-01',
    records: [{ studentId: 'stu-1', status: 'Present' }, { studentId: 'stu-2', status: 'Absent' }],
  }, 'appr-3');
  assert.equal(att.ok, true);
  assert.equal(att.verified, true);
  assert.equal((att.insertedIds || []).length, 2);

  // recordFeePayment: student lookup + Collected insert + verify.
  const feeRows = { ...BASE_ROWS, ss_fee_records: [{ id: 'new-id-1', status: 'Collected', amount: 500 }] };
  const admin2 = makeFakeAdmin(feeRows, calls);
  const fee = await tools.executeWriteAction(admin2, schoolAuth(), 'record_fee_payment', { studentId: 'stu-1', amount: 500, month: 'Dec', feeType: 'Tuition' }, 'appr-4');
  assert.equal(fee.ok, true);
  assert.equal(fee.verified, true);
  const feeInsert = calls.find((c) => c.op === 'insert' && c.table === 'ss_fee_records');
  assert.equal(feeInsert.payload.status, 'Collected');
  assert.equal(feeInsert.payload.amount, 500);

  assert.equal((await tools.executeWriteAction(admin, schoolAuth(), 'modify_marks', {}, 'appr-5')).error, 'unsupported_action_type');
});

test('v182 CORE: memory layer — format, remember, extract blocks; invalid kinds rejected', async () => {
  const mem = await import(new URL('../../supabase/functions/_shared/memory.ts', import.meta.url));
  assert.equal(mem.formatMemoryForPrompt([]), '');
  const text = mem.formatMemoryForPrompt([
    { kind: 'fact', key: 'session', value: '2026–27', source: 'chat' },
    { kind: 'preference', key: 'language', value: 'Hindi notices', source: 'chat' },
  ]);
  assert.match(text, /\[fact\] session: 2026–27/);
  assert.match(text, /\[preference\] language: Hindi notices/);

  const blocks = mem.extractRememberBlocks('Ok. [REMEMBER]preference:notice language: Hindi first, then English[/REMEMBER] and [REMEMBER]fact:annual day: 20 Dec 2026[/REMEMBER]');
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].kind, 'preference');
  assert.equal(blocks[0].key, 'notice language');
  assert.equal(blocks[0].value, 'Hindi first, then English');
  assert.deepEqual(mem.extractRememberBlocks('no blocks here'), []);

  // rememberFact: valid upsert + invalid kind rejected.
  const calls = [];
  // Fake upsert path: memory.ts uses .upsert on the query object — extend the
  // fake with an upsert that records the call.
  const adminWithUpsert = {
    from(table) {
      return {
        upsert(row, opts) {
          calls.push({ op: 'upsert', table, row, opts });
          return Promise.resolve({ error: null });
        },
      };
    },
  };
  assert.equal(await mem.rememberFact(adminWithUpsert, 'school-1', 'preference', 'notice language', 'Hindi first'), true);
  assert.equal(calls[0].table, 'ss_ai_memory');
  assert.equal(calls[0].opts.onConflict, 'school_id,kind,key');
  assert.equal(await mem.rememberFact(adminWithUpsert, 'school-1', 'bogus', 'k', 'v'), false);
  assert.equal(calls.length, 1, 'invalid kind must not write');
});

test('v182 CORE: permission layer — default Ask, stored values honoured, kill switch', async () => {
  const perm = await import(new URL('../../supabase/functions/_shared/permissions.ts', import.meta.url));
  assert.equal(perm.TASK_KEYS.length, 8);
  assert.ok(perm.TASK_KEYS.includes('finance_reminder'));
  assert.ok(perm.TASK_KEYS.includes('principal_briefing'));

  // Fake admin: maybeSingle returns the configured row; upsert records calls.
  const mkAdmin = (row) => {
    const calls = [];
    return {
      calls,
      from(table) {
        return {
          select() { return this; },
          eq() { return this; },
          maybeSingle: async () => ({ data: row, error: null }),
          upsert(r, opts) { calls.push({ table, row: r, opts }); return Promise.resolve({ error: null }); },
        };
      },
    };
  };
  const emptyAdmin = mkAdmin(null);
  assert.equal(await perm.getTaskPermission(emptyAdmin, 'school-1', 'finance_reminder'), 'ask');
  assert.equal(await perm.isAutomationPaused(emptyAdmin, 'school-1'), false);

  const storedAdmin = mkAdmin({ permission: 'always_allow' });
  assert.equal(await perm.getTaskPermission(storedAdmin, 'school-1', 'finance_reminder'), 'always_allow');
  const badAdmin = mkAdmin({ permission: 'auto' });
  assert.equal(await perm.getTaskPermission(badAdmin, 'school-1', 'finance_reminder'), 'ask');
  const pausedAdmin = mkAdmin({ paused: true });
  assert.equal(await perm.isAutomationPaused(pausedAdmin, 'school-1'), true);

  const listAdmin = {
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        then(resolve) { resolve({ data: [{ task_key: 'finance_reminder', permission: 'not_allow' }], error: null }); },
      };
    },
  };
  const list = await perm.listTaskPermissions(listAdmin, 'school-1');
  assert.equal(list.finance_reminder, 'not_allow');
  assert.equal(list.principal_briefing, 'ask');

  const setAdmin = mkAdmin(null);
  assert.equal(await perm.setTaskPermission(setAdmin, 'school-1', 'finance_reminder', 'always_allow'), true);
  assert.equal(setAdmin.calls[0].row.permission, 'always_allow');
  assert.equal(await perm.setTaskPermission(setAdmin, 'school-1', 'bogus_task', 'ask'), false);
  assert.equal(await perm.setTaskPermission(setAdmin, 'school-1', 'finance_reminder', 'auto'), false);
  assert.equal(await perm.setAutomationPaused(setAdmin, 'school-1', true, 'admin'), true);
});

test('v182 CORE: ai-chat loop + ai-approve-action share the executor; orchestrator teaches tools + memory', () => {
  const chatSrc = fs.readFileSync(path.join(ROOT, 'supabase/functions/ai-chat/index.ts'), 'utf8');
  assert.match(chatSrc, /callGeminiWithTools/);
  assert.match(chatSrc, /executeToolCall/);
  assert.match(chatSrc, /getSchoolMemory/);
  assert.match(chatSrc, /extractRememberBlocks/);
  assert.match(chatSrc, /toolStagedApproval/);
  assert.match(chatSrc, /toolCalls:/);
  assert.match(chatSrc, /TOOLS: You have function tools/);
  const gemSrc = fs.readFileSync(path.join(ROOT, 'supabase/functions/_shared/gemini.ts'), 'utf8');
  assert.match(gemSrc, /callGeminiWithTools/);
  assert.match(gemSrc, /functionDeclarations/);
  assert.match(gemSrc, /functionCall/);
  // callGemini behaviour preserved (Phase 0 strings still present).
  assert.match(gemSrc, /const DEFAULT_MODEL = 'gemini-3\.1-flash-lite-preview'/);
  assert.match(gemSrc, /maxOutputTokens: opts\.maxOutputTokens \?\? 2048/);
  const apprSrc = fs.readFileSync(path.join(ROOT, 'supabase/functions/ai-approve-action/index.ts'), 'utf8');
  assert.match(apprSrc, /executeWriteAction/);
  assert.match(apprSrc, /inserted_ids/);
  assert.match(apprSrc, /'ss_students', 'ss_fee_records', 'ss_exams', 'ss_attendance'/);
  assert.match(apprSrc, /decision === 'rollback'/);
  assert.match(apprSrc, /rollback_payload/);
});

test('v182 CORE: orchestrator system instruction teaches the loop; client shows tool action cards', async () => {
  const orch = await import(new URL('../../supabase/functions/_shared/orchestrator.ts', import.meta.url));
  const sys = orch.buildAgentSystemInstruction(orch.AGENTS.operations, 'Don Basco Public School', 'school', 'en', '{}');
  assert.match(sys, /CORE LOOP/);
  assert.match(sys, /\[REMEMBER\]/);
  assert.match(sys, /function tools/);

  const app = createAppContext();
  const html = app.run(`(function () {
    db = seedDB();
    state.role = 'school';
    state.user = { role: 'school', name: 'Admin' };
    aiState.tab = 'chat';
    aiState.messages = [
      { sender: 'user', agent: 'finance', content: 'kitni fees baki hai?' },
      { sender: 'assistant', agent: 'finance', content: '₹12,400 baki hai.', toolCalls: [{ name: 'getFeeDues', ok: true, staged: false }, { name: 'draftFeeReminder', ok: true, staged: true }] }
    ];
    return aiCenterPage();
  })()`);
  assert.match(html, /🔧/);
  assert.match(html, /getFeeDues/);
  assert.match(html, /draftFeeReminder ✓ staged for approval/);
});
