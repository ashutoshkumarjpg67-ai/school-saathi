import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAppContext } from '../harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

// v182 Phase 1 — Conversational agent on the CORE loop: tool action cards,
// verified-execution evidence, undo (rollback) where safe. Every call sends
// school name/code, IST date, role/scope; nothing is invented.

test('v182 Phase 1: approval card shows Approve/Reject when pending, Verified + Rollback when executed, draft line for fee reminders', () => {
  const app = createAppContext();
  const out = app.run(`(function () {
    db = seedDB();
    state.role = 'school';
    var pending = aiRenderStagedApprovalBox({ id: 'ap-1', action_type: 'create_notice', preview_summary: 'Publish notice: Winter Holiday', status: 'pending' }, false);
    var executed = aiRenderStagedApprovalBox({ id: 'ap-2', action_type: 'create_notice', preview_summary: 'Publish notice: Winter Holiday', status: 'executed', verified: true }, false);
    var draft = aiRenderStagedApprovalBox({ id: 'ap-3', action_type: 'draft_fee_reminder', preview_summary: 'Fee reminder draft', status: 'executed', verified: true, draftOnly: true }, false);
    var rejected = aiRenderStagedApprovalBox({ id: 'ap-4', action_type: 'create_notice', preview_summary: 'x', status: 'rejected' }, false);
    return { pending: pending, executed: executed, draft: draft, rejected: rejected };
  })()`);
  assert.match(out.pending, /aiDecideApproval\('ap-1','approve'\)/);
  assert.match(out.pending, /aiDecideApproval\('ap-1','reject'\)/);
  assert.doesNotMatch(out.pending, /Verified in the database/);
  assert.match(out.executed, /Verified in the database/);
  assert.match(out.executed, /aiDecideApproval\('ap-2','rollback'\)/);
  assert.doesNotMatch(out.executed, /aiDecideApproval\('ap-2','approve'\)/);
  assert.match(out.draft, /Draft approved — nothing was sent/);
  assert.match(out.draft, /aiDecideApproval\('ap-3','rollback'\)/);
  assert.doesNotMatch(out.rejected, /aiDecideApproval\('ap-4','approve'\)/);
  assert.doesNotMatch(out.rejected, /aiDecideApproval\('ap-4','rollback'\)/);
});

test('v182 Phase 1: chat sends school name/code + IST date with every call; approve-action returns verification evidence', () => {
  const clientSrc = fs.readFileSync(path.join(ROOT, 'js/modules/ai-center.js'), 'utf8');
  assert.match(clientSrc, /schoolName:/);
  assert.match(clientSrc, /schoolCode:/);
  assert.match(clientSrc, /todayIst: aiIstToday\(\)\.iso/);
  const apprSrc = fs.readFileSync(path.join(ROOT, 'supabase/functions/ai-approve-action/index.ts'), 'utf8');
  assert.match(apprSrc, /verified: verifiedWrite/);
  assert.match(apprSrc, /draftOnly: true, verified: true/);
  const chatSrc = fs.readFileSync(path.join(ROOT, 'supabase/functions/ai-chat/index.ts'), 'utf8');
  assert.match(chatSrc, /toolsForRole\(auth\.role\)/);
  assert.match(chatSrc, /toolCallsMade/);
});

test('v182 Phase 1: teacher can approve only their own homework proposals, not admin writes', () => {
  const app = createAppContext();
  const out = app.run(`(function () {
    db = seedDB();
    state.role = 'teacher';
    var hw = aiRenderStagedApprovalBox({ id: 'ap-hw', action_type: 'assign_homework', preview_summary: 'Assign homework', status: 'pending' }, false);
    var notice = aiRenderStagedApprovalBox({ id: 'ap-nt', action_type: 'create_notice', preview_summary: 'Publish notice', status: 'pending' }, false);
    state.role = 'parent';
    var parentHw = aiRenderStagedApprovalBox({ id: 'ap-hw2', action_type: 'assign_homework', preview_summary: 'Assign homework', status: 'pending' }, false);
    return { hw: hw, notice: notice, parentHw: parentHw };
  })()`);
  assert.match(out.hw, /aiDecideApproval\('ap-hw','approve'\)/);
  assert.doesNotMatch(out.notice, /aiDecideApproval\('ap-nt','approve'\)/);
  assert.doesNotMatch(out.parentHw, /aiDecideApproval\('ap-hw2','approve'\)/);
});
