// v186 — Batch 2 correctness fixes (REDESIGN-AUDIT §8 Batch 2).
// Covers all seven items: state.lang i18n wiring, confirm dialogs,
// skeleton + "— until loaded", modal Escape + focus trap, the St. Xavier
// subtitle removal, the hardcode sweep, and the ai-usage pending-approval
// window (mergeApprovals). Where the harness fake DOM cannot see a value
// (it returns a fresh stub per getElementById), tests call the functions
// directly or capture the modal HTML by patching openModal — never read
// state back from the DOM.
//
// NOTE (harness limit, not a product bug): renderPage() calls
// animateDonuts(), which needs document.querySelectorAll — the harness
// fake DOM does not provide it. The two delete-flow tests therefore stub
// renderPage in the vm before confirming; the delete + confirm gating is
// what is under test, not the re-render.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppContext } from '../harness.mjs';
import { mergeApprovals, PENDING_APPROVALS_LIMIT, RECENT_APPROVALS_LIMIT } from '../../supabase/functions/_shared/approvals.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const APP_SRC = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const I18N_SRC = fs.readFileSync(path.join(ROOT, 'js/modules/i18n.js'), 'utf8');
const AI_SRC = fs.readFileSync(path.join(ROOT, 'js/modules/ai-center.js'), 'utf8');
const OPS_SRC = fs.readFileSync(path.join(ROOT, 'js/modules/students-ops.js'), 'utf8');
const FEES_SRC = fs.readFileSync(path.join(ROOT, 'js/modules/fees-ui.js'), 'utf8');
const CERT_SRC = fs.readFileSync(path.join(ROOT, 'js/modules/certificates.js'), 'utf8');
const TURN_SRC = fs.readFileSync(path.join(ROOT, 'js/modules/turnstile.js'), 'utf8');
const CSS_SRC = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
const AI_USAGE_SRC = fs.readFileSync(path.join(ROOT, 'supabase/functions/ai-usage/index.ts'), 'utf8');
const QA_SRC = fs.readFileSync(path.join(ROOT, 'school-saathi-qa-verify.js'), 'utf8');

function login186(app, lang) {
  // Seeds + sets the language via the real toggle — and deliberately does
  // NOT touch state.lang by hand: that is exactly the v185 harness bug
  // (it set state.lang directly and masked the wiring failure).
  app.run(`db = seedDB(); setLang('${lang}'); state.role = 'school'; state.user = { role: 'school', name: 'Admin' };`);
}

function setupAiLoaded(app, tab) {
  app.run(`sbFirstLoadPending = false; aiState.tab = '${tab}'; aiState.usageLoaded = true; aiState.usage = { monthCount: 120, cap: 500, estCostUsd: 0.24, model: 'gemini-2.5-flash', keyConfigured: true, lastLatencyMs: 800, avgLatencyMs: 650 }; aiState.approvals = []; aiState.approvalsLoaded = true; aiState.usageLog = []; aiState.docs = [];`);
  return app.run('aiCenterPage()');
}

describe('v186 version markers', () => {
  test('APP_VERSION, version.json and package.json are all 200', () => {
    const app = createAppContext();
    assert.equal(app.get('APP_VERSION'), 200);
    assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8')).version, 200);
    assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, '200.0.0');
    const SW_SRC = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    assert.match(SW_SRC, /CACHE_NAME = 'school-saathi-v200'/);
    assert.ok(SW_SRC.includes('app.js?v=200'), 'app.js?v=200 missing from sw.js precache');
  });
});

describe('v186 item 1 — state.lang i18n wiring', () => {
  test('setLang writes state.lang (the v185 bug: it was never assigned in production)', () => {
    const app = createAppContext();
    app.run(`db = seedDB(); setLang('hi');`);
    assert.equal(app.run('state.lang'), 'hi');
    assert.equal(app.run('curLang'), 'hi');
    app.run(`setLang('en');`);
    assert.equal(app.run('state.lang'), 'en');
  });

  test('langIsHi() falls back to curLang when state.lang is absent; explicit state.lang wins', () => {
    const app = createAppContext();
    app.run(`db = seedDB(); setLang('hi'); delete state.lang;`);
    assert.equal(app.run('langIsHi()'), true, 'curLang=hi must win when state.lang is unset');
    app.run(`state.lang = 'en';`);
    assert.equal(app.run('langIsHi()'), false, 'explicit state.lang=en must win over curLang=hi');
    app.run(`delete state.lang; setLang('en');`);
    assert.equal(app.run('langIsHi()'), false);
  });

  test('AI Center renders Hindi after setLang(\'hi\') with no manual state.lang assignment', () => {
    const app = createAppContext();
    login186(app, 'hi');
    const h = setupAiLoaded(app, 'chat');
    assert.ok(h.includes('चैट'), 'AI Center chat tab must render Hindi after the toggle');
    assert.ok(!h.includes('>Chat<'), 'no English chat label should remain');
  });

  test('aiGetVoiceLang follows the toggle (was hi-IN always)', () => {
    const app = createAppContext();
    app.run(`db = seedDB(); setLang('hi');`);
    assert.equal(app.run('aiGetVoiceLang()'), 'hi-IN');
    app.run(`setLang('en');`);
    assert.equal(app.run('aiGetVoiceLang()'), 'en-IN');
  });

  test('certificate form renders Hindi after setLang(\'hi\')', () => {
    const app = createAppContext();
    login186(app, 'hi');
    const cap = app.run(`(function () {
      var cap = '';
      var _om = openModal;
      openModal = function (h) { cap = h; modalOpen = true; };
      openCertModal(db.students[0].id);
      openModal = _om;
      return cap;
    })()`);
    assert.ok(cap.includes('प्रमाण-पत्र प्रकार'), 'certificate type label must be Hindi');
    assert.ok(cap.includes('प्रिंट'), 'print button must be Hindi');
  });

  test('display prefs card renders Hindi after setLang(\'hi\')', () => {
    const app = createAppContext();
    app.run(`setLang('hi');`);
    const h = app.run('sbDisplayPrefsCard()');
    assert.ok(h.includes('डिस्प्ले और एक्सेसिबिलिटी'), 'display prefs heading must be Hindi');
  });

  test('no production read of state.lang === \'hi\' remains outside langIsHi()', () => {
    assert.ok(I18N_SRC.includes('function langIsHi()'), 'langIsHi() must exist in i18n.js');
    assert.ok(APP_SRC.includes('state.lang = curLang;'), 'setLang (app.js) must keep state.lang in sync');
    for (const [name, src] of [['ai-center.js', AI_SRC], ['certificates.js', CERT_SRC], ['turnstile.js', TURN_SRC]]) {
      assert.ok(!src.includes("state.lang === 'hi'"), `${name} must not read state.lang directly`);
      assert.ok(src.includes('langIsHi()'), `${name} must use langIsHi()`);
    }
  });
});

describe('v186 item 2 — confirm dialogs', () => {
  test('deleteFeeStructureRow does NOT delete until Confirm, then deletes + audits', () => {
    const app = createAppContext();
    login186(app, 'en');
    const r = app.run(`(function () {
      renderPage = function () {};
      var n0 = db.feeStructure.length;
      var rowCls = db.feeStructure[0].cls;
      var cap = '';
      var _om = openModal;
      openModal = function (h) { cap = h; modalOpen = true; };
      deleteFeeStructureRow(0);
      openModal = _om;
      var n1 = db.feeStructure.length;
      var open = modalOpen;
      var hasCb = typeof confirmCb === 'function';
      confirmYes();
      return JSON.stringify({ n0: n0, rowCls: rowCls, cap: cap, n1: n1, open: open, hasCb: hasCb, n2: db.feeStructure.length, modalAfter: modalOpen, audit: db.auditLog[0] && db.auditLog[0].action });
    })()`);
    const o = JSON.parse(r);
    assert.equal(o.n1, o.n0, 'row must survive until Confirm');
    assert.ok(o.open, 'a confirm modal must open');
    assert.ok(o.hasCb, 'confirmCb must be armed');
    assert.ok(o.cap.includes(o.rowCls), 'confirm message must name the row (class)');
    assert.equal(o.n2, o.n0 - 1, 'row must be gone after confirmYes()');
    assert.equal(o.modalAfter, false, 'modal must close after confirm');
    assert.ok(String(o.audit).includes('Fee structure'), 'deletion must be audited');
  });

  test('removeHoliday does NOT delete until Confirm, then deletes', () => {
    const app = createAppContext();
    login186(app, 'en');
    const r = app.run(`(function () {
      renderPage = function () {};
      db.holidays = [{ id: 'h-test-1', date: '2026-12-25', cls: '10th-A', reason: 'Christmas' }];
      removeHoliday('h-test-1');
      var n1 = db.holidays.length;
      var open = modalOpen;
      confirmYes();
      return JSON.stringify({ n1: n1, open: open, n2: db.holidays.length });
    })()`);
    const o = JSON.parse(r);
    assert.equal(o.n1, 1, 'holiday must survive until Confirm');
    assert.ok(o.open, 'a confirm modal must open');
    assert.equal(o.n2, 0, 'holiday must be gone after confirmYes()');
  });

  test('role guard: a teacher cannot delete a fee-structure row', () => {
    const app = createAppContext();
    app.run(`db = seedDB(); state.role = 'teacher'; state.user = { role: 'teacher', teacherId: db.teachers[0].id, name: 'T' }; renderPage = function () {};`);
    const r = app.run(`(function () { var n0 = db.feeStructure.length; deleteFeeStructureRow(0); return JSON.stringify({ n0: n0, n1: db.feeStructure.length, open: modalOpen }); })()`);
    const o = JSON.parse(r);
    assert.equal(o.n1, o.n0, 'teacher must not delete the row');
    assert.equal(o.open, false, 'no confirm modal for a forbidden action');
  });

  test('both deletes go through confirmModal with i18n keys (EN+HI)', () => {
    assert.ok(FEES_SRC.includes('confirmModal(t(\'delStructMsg\')'), 'fee-structure delete must use confirmModal + delStructMsg');
    assert.ok(OPS_SRC.includes('confirmModal(t(\'delHolidayMsg\')'), 'holiday removal must use confirmModal + delHolidayMsg');
    const app = createAppContext();
    app.run(`setLang('en');`);
    assert.ok(app.run(`t('delStructMsg')`).includes('fee-structure row'), 'delStructMsg EN');
    assert.ok(app.run(`t('delHolidayMsg')`).includes('holiday'), 'delHolidayMsg EN');
    app.run(`setLang('hi');`);
    assert.ok(app.run(`t('delStructMsg')`).includes('फीस-संरचना पंक्ति'), 'delStructMsg HI');
    assert.ok(app.run(`t('delHolidayMsg')`).includes('छुट्टी'), 'delHolidayMsg HI');
  });
});

describe('v186 item 3 — skeleton + "— until loaded"', () => {
  test('.skeleton exists in styles.css with an opacity pulse and a reduced-motion rule', () => {
    assert.ok(CSS_SRC.includes('.skeleton'), '.skeleton class must exist');
    assert.ok(CSS_SRC.includes('@keyframes skPulse'), 'skeleton pulse keyframes must exist');
    for (const h of ['96', '120', '140', '180']) {
      assert.ok(CSS_SRC.includes(`.skeleton.sk-h-${h}{height:${h}px}`), `skeleton height utility .sk-h-${h} must exist (M-6: no inline heights)`);
    }
    assert.ok(CSS_SRC.includes('@media (prefers-reduced-motion: reduce)'), 'reduced-motion block must exist');
    const reduced = CSS_SRC.slice(CSS_SRC.indexOf('@media (prefers-reduced-motion: reduce)'));
    assert.ok(reduced.includes('animation-duration:.01ms'), 'reduced-motion must collapse animations (incl. the skeleton pulse) to near-instant');
  });

  test('school dashboard: skeleton + no false 0 while loading; real numbers once loaded', () => {
    const app = createAppContext();
    login186(app, 'en');
    const loading = app.run(`(function () { sbFirstLoadPending = true; var h = schoolDashboard(); return JSON.stringify({ sk: (h.match(/skeleton/g) || []).length, has0pct: h.indexOf('0%') !== -1 }); })()`);
    const lo = JSON.parse(loading);
    assert.ok(lo.sk >= 4, 'loading dashboard must show skeleton stat tiles');
    assert.equal(lo.has0pct, false, 'attendance donut must not show a false 0% before the first sync');
    const loaded = app.run(`(function () { sbFirstLoadPending = false; var h = schoolDashboard(); return JSON.stringify({ sk: (h.match(/skeleton/g) || []).length, has40: h.indexOf('>40<') !== -1 }); })()`);
    const ld = JSON.parse(loaded);
    assert.equal(ld.sk, 0, 'loaded dashboard must have no skeletons');
    assert.ok(ld.has40, 'loaded dashboard must show the real student count');
  });

  test('students page: "— Students" + skeletons while loading; real count once loaded', () => {
    const app = createAppContext();
    login186(app, 'en');
    const loading = app.run(`(function () { sbFirstLoadPending = true; var h = studentsPage(); return JSON.stringify({ sk: (h.match(/skeleton/g) || []).length, dash: h.indexOf('— Students') !== -1 }); })()`);
    const lo = JSON.parse(loading);
    assert.ok(lo.sk >= 6, 'loading students page must skeletonise stats + table');
    assert.ok(lo.dash, 'header must show "— Students" while loading');
    const loaded = app.run(`(function () { sbFirstLoadPending = false; var h = studentsPage(); return JSON.stringify({ sk: (h.match(/skeleton/g) || []).length, real: h.indexOf('40 Students') !== -1 }); })()`);
    const ld = JSON.parse(loaded);
    assert.equal(ld.sk, 0, 'loaded students page must have no skeletons');
    assert.ok(ld.real, 'loaded students page must show the real count');
  });

  test('fees page: "—" header + skeletons while loading; real amounts once loaded', () => {
    const app = createAppContext();
    login186(app, 'en');
    const loading = app.run(`(function () { sbFirstLoadPending = true; var h = feesPage(); return JSON.stringify({ sk: (h.match(/skeleton/g) || []).length, dash: h.indexOf('— (') !== -1 }); })()`);
    const lo = JSON.parse(loading);
    assert.ok(lo.sk >= 2, 'loading fees page must skeletonise stats + table');
    assert.ok(lo.dash, 'header amounts must be "—" while loading');
    const loaded = app.run(`(function () { sbFirstLoadPending = false; var h = feesPage(); return JSON.stringify({ sk: (h.match(/skeleton/g) || []).length, rupee: h.indexOf('₹') !== -1 }); })()`);
    const ld = JSON.parse(loaded);
    assert.equal(ld.sk, 0, 'loaded fees page must have no skeletons');
    assert.ok(ld.rupee, 'loaded fees page must show real amounts');
  });

  test('principal + teacher dashboards: "—" tiles while loading; real numbers once loaded', () => {
    const app = createAppContext();
    login186(app, 'en');
    const pr = app.run(`(function () { state.role = 'principal'; state.user = { role: 'principal', name: 'P' }; sbFirstLoadPending = true; var h = principalDashboard(); return (h.match(/>—</g) || []).length; })()`);
    assert.ok(pr >= 2, 'principal tiles must be "—" while loading');
    const te = app.run(`(function () { state.role = 'teacher'; state.user = { role: 'teacher', teacherId: db.teachers[0].id, name: 'T' }; sbFirstLoadPending = true; var h = teacherDashboard(); return JSON.stringify({ dash: (h.match(/>—</g) || []).length, sk: (h.match(/skeleton/g) || []).length }); })()`);
    const teO = JSON.parse(te);
    assert.ok(teO.dash >= 4, 'teacher tiles must be "—" while loading');
    const teLoaded = app.run(`(function () { sbFirstLoadPending = false; var h = teacherDashboard(); return JSON.stringify({ dash: (h.match(/>—</g) || []).length, sk: (h.match(/skeleton/g) || []).length }); })()`);
    const tl = JSON.parse(teLoaded);
    assert.equal(tl.dash, 0, 'loaded teacher tiles must show real numbers');
    assert.equal(tl.sk, 0, 'loaded teacher dashboard must have no skeletons');
    const noTe = app.run(`(function () { state.user = { role: 'teacher', teacherId: 'no-such-id', name: 'T' }; sbFirstLoadPending = true; var h = teacherDashboard(); return (h.match(/skeleton/g) || []).length; })()`);
    assert.ok(noTe >= 1, 'no-teacher + loading must show a skeleton card, not the empty state');
  });

  test('AI Usage grid: "—" until loaded, never a false 0 / 500', () => {
    const app = createAppContext();
    login186(app, 'en');
    const notLoaded = app.run(`(function () { aiState.tab = 'settings'; aiState.usageLoaded = false; aiState.usage = { monthCount: 120, cap: 500, estCostUsd: 0.24, model: 'gemini-2.5-flash', keyConfigured: true, lastLatencyMs: 800, avgLatencyMs: 650 }; aiState.approvals = []; aiState.approvalsLoaded = true; aiState.usageLog = []; aiState.docs = []; var h = aiCenterPage(); return JSON.stringify({ has120: h.indexOf('120 / 500') !== -1, hasDash: h.indexOf('>—<') !== -1 }); })()`);
    const nl = JSON.parse(notLoaded);
    assert.equal(nl.has120, false, 'usage counts must not render before the first ai-usage payload');
    assert.ok(nl.hasDash, 'usage cells must show "—" until loaded');
    const loaded = setupAiLoaded(app, 'settings');
    assert.ok(loaded.includes('120 / 500'), 'loaded usage grid must show the real count');
  });

  test('AI stats + insights skeleton while the first sync runs', () => {
    const app = createAppContext();
    login186(app, 'en');
    const loading = app.run(`(function () { sbFirstLoadPending = true; aiState.tab = 'chat'; var h = aiCenterPage(); return (h.match(/skeleton/g) || []).length; })()`);
    assert.ok(loading >= 4, 'AI stats + insights must skeletonise while the first sync runs');
    const loaded = setupAiLoaded(app, 'chat');
    assert.equal((loaded.match(/skeleton/g) || []).length, 0, 'loaded AI Center must have no skeletons');
  });
});

describe('v186 item 4 — modal Escape + focus trap', () => {
  test('Escape closes an open modal; other keys do not; no modal = no-op', () => {
    const app = createAppContext();
    app.run(`db = seedDB();`);
    const r = app.run(`(function () {
      var out = {};
      openModal('<p>x</p>');
      out.opened = modalOpen;
      onModalKeydown({ key: 'Enter', preventDefault: function () {} });
      out.stillOpenAfterEnter = modalOpen;
      onModalKeydown({ key: 'Tab', preventDefault: function () {} });
      out.stillOpenAfterTab = modalOpen;
      onModalKeydown({ key: 'Escape', preventDefault: function () {} });
      out.closedAfterEscape = !modalOpen;
      onModalKeydown({ key: 'Escape', preventDefault: function () {} });
      out.noThrowWithoutModal = true;
      onModalKeydown(null);
      out.noThrowNullEvent = true;
      return JSON.stringify(out);
    })()`);
    const o = JSON.parse(r);
    assert.equal(o.opened, true, 'openModal must set modalOpen');
    assert.equal(o.stillOpenAfterEnter, true, 'Enter must not close the modal');
    assert.equal(o.stillOpenAfterTab, true, 'Tab must trap focus, not close the modal');
    assert.equal(o.closedAfterEscape, true, 'Escape must close the modal');
    assert.equal(o.noThrowWithoutModal, true, 'Escape with no modal open must be a no-op');
    assert.equal(o.noThrowNullEvent, true, 'a null event must not throw');
  });

  test('keydown listener is registered once, guarded, and handles Escape + Tab', () => {
    assert.ok(OPS_SRC.includes("document.addEventListener('keydown', onModalKeydown)"), 'a single keydown listener must be registered');
    assert.ok(OPS_SRC.includes('window.__ssModalKeysBound'), 'registration must be guarded against double-binding');
    assert.ok(OPS_SRC.includes("k === 'Escape'"), 'Escape must be handled');
    assert.ok(OPS_SRC.includes("k !== 'Tab'"), 'Tab must be trapped inside the modal');
    assert.ok(OPS_SRC.includes('function isModalOpen()'), 'isModalOpen() must exist');
  });
});

describe('v186 item 5 — St. Xavier subtitle', () => {
  test('"St. Xavier School, Patna" subtitle is gone from app + i18n; real text in both languages', () => {
    assert.ok(!APP_SRC.includes('St. Xavier School, Patna'), 'app.js must not contain the demo subtitle');
    assert.ok(!I18N_SRC.includes('St. Xavier School, Patna'), 'i18n.js must not contain the demo subtitle');
    const app = createAppContext();
    app.run(`setLang('en');`);
    assert.equal(app.run(`t('subStudents')`), 'Manage students & admissions');
    app.run(`setLang('hi');`);
    assert.equal(app.run(`t('subStudents')`), 'छात्र व दाखिले प्रबंधित करें');
  });

  test('seed-fixture detection of the demo school stays (test data, not the subtitle)', () => {
    assert.ok(APP_SRC.includes('sbIsSeedProfile'), 'demo-seed detection must stay — it identifies test data');
    assert.ok(QA_SRC.includes('St. Xavier School'), 'QA fixtures keep the demo school as test data');
  });
});

describe('v186 item 6 — hardcode sweep', () => {
  test('fatal error overlay uses i18n keys (EN+HI)', () => {
    assert.ok(APP_SRC.includes("t('fatalTitle')"), 'showFatalError must use fatalTitle');
    assert.ok(APP_SRC.includes("t('fatalMsg')"), 'showFatalError must use fatalMsg');
    assert.ok(APP_SRC.includes("t('fatalReload')"), 'showFatalError must use fatalReload');
    const app = createAppContext();
    app.run(`setLang('en');`);
    assert.equal(app.run(`t('fatalTitle')`), 'Something went wrong');
    app.run(`setLang('hi');`);
    assert.equal(app.run(`t('fatalTitle')`), 'कुछ गड़बड़ हो गई');
  });

  test('"🔗 Link" button uses the copyLinkBtn key; no hardcoded literal in app.js', () => {
    assert.ok(!APP_SRC.includes('🔗 Link'), 'app.js must not hardcode "🔗 Link"');
    assert.ok(APP_SRC.includes("t('copyLinkBtn')"), 'the link button must use copyLinkBtn');
    const app = createAppContext();
    app.run(`setLang('en');`);
    assert.equal(app.run(`t('copyLinkBtn')`), '🔗 Link');
    app.run(`setLang('hi');`);
    assert.equal(app.run(`t('copyLinkBtn')`), '🔗 लिंक');
  });

  test('AI toasts use i18n keys; no hardcoded English toast strings remain in ai-center.js', () => {
    for (const key of ['aiNetworkError', 'aiActionDone', 'aiPermSaved', 'aiTitleChars', 'aiOnlineRequired', 'aiDocIndexed', 'aiUploadFailed', 'aiDocDeleted']) {
      assert.ok(AI_SRC.includes(`t('${key}')`), `ai-center.js must use t('${key}')`);
    }
    assert.equal((AI_SRC.match(/t\('aiNetworkError'\)/g) || []).length, 4, 'all four network-error toasts must use the key');
    for (const lit of ["toast('Network error')", "toast('✓ Permission saved')", "toast('✓ Document indexed", "toast('✓ Document deleted')", "toast('Title must be", "toast('AI Center needs internet')", "toast('File upload failed')", "toast('✓ Done')"]) {
      assert.ok(!AI_SRC.includes(lit), `hardcoded toast must be gone: ${lit}`);
    }
    const app = createAppContext();
    app.run(`setLang('en');`);
    assert.equal(app.run(`t('aiNetworkError')`), 'Network error — please check your connection and try again.');
    assert.equal(app.run(`t('aiDocIndexed')`).replace('{n}', '3'), 'Document indexed (3 chunks)');
    app.run(`setLang('hi');`);
    assert.equal(app.run(`t('aiNetworkError')`), 'नेटवर्क त्रुटि — कृपया कनेक्शन जाँचें और फिर कोशिश करें।');
  });

  test('kill-switch pause/resume toast uses aiPaused/aiResumed keys (not hardcoded English)', () => {
    assert.ok(AI_SRC.includes("t('aiPaused')"), 'aiSetKillSwitch must use aiPaused');
    assert.ok(AI_SRC.includes("t('aiResumed')"), 'aiSetKillSwitch must use aiResumed');
    assert.ok(!AI_SRC.includes("⏸ All automation paused'"), 'hardcoded pause toast must be gone');
    assert.ok(!AI_SRC.includes("▶ Automation resumed'"), 'hardcoded resume toast must be gone');
    const app = createAppContext();
    app.run(`setLang('en');`);
    assert.equal(app.run(`t('aiPaused')`), '⏸ All automation paused');
    assert.equal(app.run(`t('aiResumed')`), '▶ Automation resumed');
    app.run(`setLang('hi');`);
    assert.equal(app.run(`t('aiPaused')`), '⏸ ऑटोमेशन रोका गया');
    assert.equal(app.run(`t('aiResumed')`), '▶ ऑटोमेशन फिर से शुरू हुआ');
  });
});

describe('v186 item 7 — ai-usage pending approvals', () => {
  test('mergeApprovals: an old pending row survives 25 newer decided rows; dedupe; newest-first', () => {
    const mk = (id, minsAgo, status) => ({ id, status, created_at: new Date(Date.now() - minsAgo * 60000).toISOString() });
    const oldPending = mk('p-old', 5000, 'pending');
    const recent = [];
    for (let i = 0; i < 25; i++) recent.push(mk(`r-${i}`, i, i % 2 ? 'approved' : 'rejected'));
    const merged = mergeApprovals([oldPending], recent);
    assert.equal(merged.length, 26, 'old pending + 25 recent must all survive');
    assert.ok(merged.some((r) => r.id === 'p-old'), 'the old pending row must survive');
    assert.equal(merged[0].id, 'r-0', 'newest first');
    assert.equal(merged[merged.length - 1].id, 'p-old', 'oldest last');
    // Dedupe: the same row in both windows counts once.
    const dup = mergeApprovals([mk('d-1', 10, 'pending')], [mk('d-1', 10, 'pending'), mk('r-9', 9, 'approved')]);
    assert.equal(dup.length, 2, 'duplicate ids must collapse to one row');
    // Empty + malformed inputs.
    assert.deepEqual(mergeApprovals([], []), []);
    assert.deepEqual(mergeApprovals(null, undefined), []);
    assert.equal(mergeApprovals([{ status: 'pending' }], []).length, 0, 'rows without an id are skipped');
    assert.equal(PENDING_APPROVALS_LIMIT, 100, 'pending window must be 100');
    assert.equal(RECENT_APPROVALS_LIMIT, 25, 'recent window stays 25');
  });

  test('ai-usage fetches pending separately and merges; response shape unchanged; only the tasks query keeps .limit(25)', () => {
    assert.ok(AI_USAGE_SRC.includes(".eq('status', 'pending')"), 'pending approvals must be fetched separately');
    assert.ok(AI_USAGE_SRC.includes('PENDING_APPROVALS_LIMIT'), 'pending window must use the constant');
    assert.ok(AI_USAGE_SRC.includes('RECENT_APPROVALS_LIMIT'), 'recent window must use the constant');
    assert.ok(AI_USAGE_SRC.includes('mergeApprovals('), 'the two windows must be merged');
    assert.ok(AI_USAGE_SRC.includes('approvals:'), 'response must still carry approvals');
    assert.ok(AI_USAGE_SRC.includes('ai_usage'), 'response must still carry ai_usage');
    const limit25 = AI_USAGE_SRC.match(/\.limit\(25\)/g) || [];
    assert.equal(limit25.length, 1, 'exactly one .limit(25) may remain — the ss_ai_tasks query');
    assert.ok(/from\('ss_ai_tasks'\)[\s\S]{0,300}?\.limit\(25\)/.test(AI_USAGE_SRC), 'the remaining .limit(25) must be the tasks query');
  });
});
