import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAppContext } from '../harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('Phases 4-7: detectTimetableConflicts catches double-booked teachers across classes', async () => {
  const tools = await import(new URL('../../supabase/functions/_shared/tools.ts', import.meta.url));
  const conflicts = tools.detectTimetableConflicts([
    { cls: '6th-A', day_of_week: 1, period: 2, subject: 'Maths', teacher: 'R. Sharma' },
    { cls: '7th-B', day_of_week: 1, period: 2, subject: 'Maths', teacher: 'r. sharma' },
    { cls: '8th-A', day_of_week: 1, period: 3, subject: 'Science', teacher: 'R. Sharma' },
  ]);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].day_of_week, 1);
  assert.equal(conflicts[0].period, 2);
  assert.deepEqual(conflicts[0].classes, ['6th-A', '7th-B']);
});

test('Phases 4-7: extractProposedAction parses valid write proposals and rejects unauthorized action types', async () => {
  const tools = await import(new URL('../../supabase/functions/_shared/tools.ts', import.meta.url));
  const valid = tools.extractProposedAction(
    'Here is your notice draft.\n[PROPOSE_ACTION]{"action_type":"create_notice","preview_summary":"Publish Winter Holiday notice","payload":{"title":"Winter Holiday","body":"School closed tomorrow."}}[/PROPOSE_ACTION]'
  );
  assert.equal(valid.cleanText, 'Here is your notice draft.');
  assert.equal(valid.proposal.action_type, 'create_notice');
  assert.equal(valid.proposal.target_table, 'ss_notices');

  // Unauthorized table/action (e.g. modifying marks directly) MUST be rejected!
  const blocked = tools.extractProposedAction(
    'Done.\n[PROPOSE_ACTION]{"action_type":"modify_marks","preview_summary":"Change marks","payload":{}}[/PROPOSE_ACTION]'
  );
  assert.equal(blocked.proposal, null);
});

test('Phases 4-7: ai-approve-action enforces atomic pending guard, role checks, and rollback support', () => {
  const src = fs.readFileSync(path.join(ROOT, 'supabase/functions/ai-approve-action/index.ts'), 'utf8');
  assert.match(src, /resolveAuthContext\(req\)/);
  assert.match(src, /\.eq\('status',\s*'pending'\)/);
  assert.match(src, /already_processed_or_duplicate/);
  assert.match(src, /decision === 'rollback'/);
  assert.match(src, /rollback_payload/);
  assert.match(src, /ss_audit_log/);
});

test('Phases 4-7: Pending Approvals UI renders Approve/Reject for pending and Rollback for executed', () => {
  const app = createAppContext();
  const html = app.run(`(function () {
    db = seedDB();
    state.role = 'school';
    state.user = { role: 'school', name: 'Admin' };
    aiState.tab = 'approvals';
    aiState.approvals = [
      { id: 'ap-1', action_type: 'create_notice', preview_summary: 'Winter Holiday Notice', status: 'pending' },
      { id: 'ap-2', action_type: 'create_task', preview_summary: 'Follow up pending fees', status: 'executed' }
    ];
    return aiCenterPage();
  })()`);
  assert.match(html, /aiDecideApproval\('ap-1','approve'\)/);
  assert.match(html, /aiDecideApproval\('ap-1','reject'\)/);
  assert.match(html, /aiDecideApproval\('ap-2','rollback'\)/);
});
