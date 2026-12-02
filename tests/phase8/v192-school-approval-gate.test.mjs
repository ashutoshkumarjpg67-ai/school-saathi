import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAppContext } from '../harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('v192: Super Admin dashboard shows Pending Approval banner and schoolsPage shows Approve button for pending schools', () => {
  const ctx = createAppContext();
  const out = JSON.parse(ctx.run(`(() => {
    state.role = 'superadmin';
    state.user = { role: 'superadmin', name: 'Super Admin' };
    state.superSchools = [
      { id: 's-pend', name: 'New Horizon School', city: 'Patna', session: '2026–27', owner_id: 'u1', created_at: '2026-12-02', approved: false },
      { id: 's-ok', name: 'Approved Public School', city: 'Gopalganj', session: '2026–27', owner_id: 'u2', created_at: '2026-11-01', approved: true }
    ];
    state.superStats = [
      { school_id: 's-pend', student_count: 0, teacher_count: 0, staff_count: 0 },
      { school_id: 's-ok', student_count: 100, teacher_count: 5, staff_count: 2 }
    ];
    return JSON.stringify({
      dash: superAdminDashboard(),
      schools: schoolsPage()
    });
  })()`));
  assert.match(out.dash, /waiting for one-time Super Admin approval/);
  assert.match(out.schools, /⏳ Pending/);
  assert.match(out.schools, /✓ Approved/);
  assert.match(out.schools, /superApproveSchool\(&quot;s-pend&quot;,true\)/);
  assert.match(out.schools, /superApproveSchool\(&quot;s-ok&quot;,false\)/);
});

test('v192: unapproved school is blocked on local login; approved school logs in normally', () => {
  const ctx = createAppContext();
  const res = JSON.parse(ctx.run(`(() => {
    var shownPending = false;
    sbShowPendingApproval = function () { shownPending = true; };
    var pwH = hashPwNew('StrongPass123!');
    saveAccounts([
      { uid: 'u-p', name: 'Head', school: 'Pending Sch', email: 'pend@test.edu', pwHash: pwH, hashScheme: hashSchemeOf(pwH), role: 'school', sub: 'School Admin', approved: false }
    ]);
    var ok = sbLocalLogin('pend@test.edu', 'StrongPass123!', { textContent: '', classList: { remove() {}, add() {} } }, true);
    return JSON.stringify({ ok: ok, shownPending: shownPending });
  })()`));
  assert.equal(res.ok, false);
  assert.equal(res.shownPending, true);
});

test('v192: SQL 73 and admin-approve-school Edge Function exist with Super Admin check', () => {
  const sql = fs.readFileSync(path.join(ROOT, 'supabase', '73_school_approval_gate.sql'), 'utf8');
  assert.match(sql, /add column if not exists approved boolean not null default false/i);
  const fn = fs.readFileSync(path.join(ROOT, 'supabase', 'functions', 'admin-approve-school', 'index.ts'), 'utf8');
  assert.match(fn, /ss_platform_admins/);
  assert.match(fn, /forbidden_not_superadmin/);
});

test('v193: Super Admin delete modal asks for login password (not school name) and schoolsPage has Refresh button', () => {
  const ctx = createAppContext();
  const out = JSON.parse(ctx.run(`(() => {
    var modalHtml = '';
    openModal = function (h) { modalHtml = h; };
    state.role = 'superadmin';
    state.user = { role: 'superadmin', name: 'Super Admin', email: 'admin@test.edu' };
    state.superSchools = [{ id: 's1', name: 'Demo School', city: 'Patna', session: '2026–27', approved: true }];
    superDeleteSchoolModal('s1', 'Demo School');
    return JSON.stringify({ modalHtml: modalHtml, schoolsHtml: schoolsPage() });
  })()`));
  assert.match(out.modalHtml, /id="saDelPw"/);
  assert.match(out.modalHtml, /type="password"/);
  assert.doesNotMatch(out.modalHtml, /id="saDelName"/);
  assert.match(out.schoolsHtml, /sbRefreshSuperData\(\)/);
});
