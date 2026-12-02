import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAppContext } from '../harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('v187: boot splash exists in index.html and showView hides it', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /id="bootSplash"/);
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  assert.match(css, /\.boot-splash\{/);
  assert.match(css, /@media \(max-width:900px\)\{/);
  assert.match(css, /\.stu-list-tbl tbody tr td\[data-label\]::before/);
  assert.match(css, /\.fee-list-tbl tbody tr td\[data-label\]::before/);

  const ctx = createAppContext();
  const res = ctx.run(`(() => {
    var hidden = false;
    var orig = $;
    $ = function (id) {
      if (id === 'bootSplash') return { classList: { add: function (c) { if (c === 'hidden') hidden = true; } } };
      return orig(id);
    };
    showView('login');
    return { hidden: hidden };
  })()`);
  assert.equal(res.hidden, true);
});

test('v187: Recent Admissions shows real admissionDate and Recent Activities falls back to real fee/notice data when auditLog is empty', () => {
  const ctx = createAppContext();
  const out = ctx.run(`(() => {
    state.role = 'school';
    sbFirstLoadPending = false;
    db.students = [{ id: 's1', name: 'Aarav Kumar', cls: '6th-A', admissionDate: '2026-12-01' }];
    db.auditLog = [];
    db.feeRecords = [{ id: 'f1', studentId: 's1', student: 'Aarav Kumar', cls: '6th-A', amount: 1500, status: 'Collected', date: '2026-12-02', month: 'Dec', type: 'Tuition' }];
    db.notices = [{ id: 'n1', title: 'Winter Break Notice', date: '2026-12-02' }];
    return {
      widgets: sbEduNovaDashWidgets(),
      dash: schoolDashboard(),
      students: studentsPage(),
      fees: feesPage()
    };
  })()`);
  assert.match(out.widgets, /2026-12-01/);
  assert.match(out.dash, /Fee Collected/);
  assert.match(out.dash, /Winter Break Notice/);
  assert.match(out.students, /class="tbl-wrap stu-list-tbl"/);
  assert.match(out.students, /data-label="/);
  assert.match(out.fees, /class="tbl-wrap fee-list-tbl"/);
  assert.match(out.fees, /data-label="/);
});

test('v187: AI Command Center hides duplicate omniCard when chat has messages and uses crisp inline SVG icons', () => {
  const ctx = createAppContext();
  const out = ctx.run(`(() => {
    state.role = 'school';
    aiState.tab = 'chat';
    aiState.loaded = true;
    aiState.messages = [];
    var emptyHtml = aiCenterPage();
    aiState.messages = [
      { sender: 'user', content: 'Hello', at: '2026-12-02T10:00:00Z' },
      { sender: 'assistant', agent: 'Principal AI', content: 'Namaste!', at: '2026-12-02T10:00:02Z' }
    ];
    var activeHtml = aiCenterPage();
    return { emptyHtml: emptyHtml, activeHtml: activeHtml };
  })()`);
  assert.match(out.emptyHtml, /id="aiOmniInput"/);
  assert.match(out.emptyHtml, /id="aiChatInput"/);
  assert.doesNotMatch(out.activeHtml, /id="aiOmniInput"/);
  assert.match(out.activeHtml, /id="aiChatInput"/);
  assert.match(out.activeHtml, /class="ai-ic-svg"/);
});
