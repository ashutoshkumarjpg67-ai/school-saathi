import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAppContext } from '../harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

// v182 Phase 3 — Settings: 3-state automation permissions per task
// (Ask / Always Allow / Not Allow, default Ask) + global kill switch.

test('v182 Phase 3: Settings renders all 8 tasks with 3 states each + kill switch (admin); read-only note for others', () => {
  const app = createAppContext();
  const out = app.run(`(function () {
    db = seedDB();
    state.role = 'school';
    state.user = { role: 'school', name: 'Admin' };
    aiState.tab = 'settings';
    aiState.permissions = { tasks: { finance_reminder: 'always_allow', absence_alert: 'not_allow' }, paused: false, loaded: true, loading: false };
    var adminHtml = aiCenterPage();
    state.role = 'teacher';
    var teacherHtml = aiCenterPage();
    state.role = 'parent';
    var parentHtml = aiCenterPage();
    return { adminHtml: adminHtml, teacherHtml: teacherHtml, parentHtml: parentHtml };
  })()`);
  // Admin sees the permissions card with all 8 tasks and the kill switch.
  assert.match(out.adminHtml, /Automation Permissions/);
  for (const task of ['principal_briefing', 'finance_reminder', 'absence_alert', 'homework_notice', 'admission_followup', 'holiday_notice', 'academic_report', 'timetable_conflict']) {
    assert.match(out.adminHtml, new RegExp(`aiSetTaskPermission\\('${task}'`), task);
  }
  assert.match(out.adminHtml, /aiSetTaskPermission\('finance_reminder','always_allow'\)/);
  assert.match(out.adminHtml, /aiSetKillSwitch\(true\)/);
  assert.match(out.adminHtml, /Global Kill Switch/);
  // Stored values are honoured: finance_reminder shows Always Allow as active.
  assert.match(out.adminHtml, /ai-gold-btn" onclick="aiSetTaskPermission\('finance_reminder','always_allow'\)/);
  // Teacher and parent see the card heading but no controls — read-only note.
  assert.match(out.teacherHtml, /Automation Permissions/);
  assert.doesNotMatch(out.teacherHtml, /aiSetTaskPermission\('/);
  assert.doesNotMatch(out.teacherHtml, /aiSetKillSwitch\(/);
  assert.match(out.teacherHtml, /Only the school admin can change automation permissions/);
  assert.doesNotMatch(out.parentHtml, /aiSetTaskPermission\('/);
});

test('v182 Phase 3: kill switch ON shows All Paused badge + Resume button; permission functions exist', () => {
  const app = createAppContext();
  const out = app.run(`(function () {
    db = seedDB();
    state.role = 'school';
    aiState.tab = 'settings';
    aiState.permissions = { tasks: {}, paused: true, loaded: true, loading: false };
    var html = aiCenterPage();
    return {
      html: html,
      hasSetTask: typeof aiSetTaskPermission === 'function',
      hasKill: typeof aiSetKillSwitch === 'function',
      hasRefresh: typeof aiRefreshPermissions === 'function',
      hasRerender: typeof aiRerenderCenter === 'function',
      taskCount: AI_AUTOMATION_TASKS.length,
    };
  })()`);
  assert.match(out.html, /All Paused/);
  assert.match(out.html, /Resume All/);
  assert.match(out.html, /aiSetKillSwitch\(false\)/);
  assert.equal(out.hasSetTask, true);
  assert.equal(out.hasKill, true);
  assert.equal(out.hasRefresh, true);
  assert.equal(out.hasRerender, true);
  assert.equal(out.taskCount, 8);
});

test('v182 Phase 3: ai-permissions function — auth, admin-only writes, default Ask', () => {
  const src = fs.readFileSync(path.join(ROOT, 'supabase/functions/ai-permissions/index.ts'), 'utf8');
  assert.match(src, /resolveAuthContext\(req\)/);
  assert.match(src, /listTaskPermissions/);
  assert.match(src, /setTaskPermission/);
  assert.match(src, /isAutomationPaused/);
  assert.match(src, /setAutomationPaused/);
  assert.match(src, /forbidden_approver_role/);
  assert.match(src, /automation_permission_changed/);
  assert.match(src, /automation_paused/);
  assert.doesNotMatch(src, /whatsapp/i);
  const permSrc = fs.readFileSync(path.join(ROOT, 'supabase/functions/_shared/permissions.ts'), 'utf8');
  assert.match(permSrc, /'ask' \| 'always_allow' \| 'not_allow'/);
});
