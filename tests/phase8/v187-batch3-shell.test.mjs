// v187 — Batch 3 shell + navigation (REDESIGN-AUDIT §8 Batch 3).
// Covers: sidebar grouping M-1 (all 8 roles, EN + HI), SVG icon set B-1
// (registry, NAV, statCards, AI Center, dashboard cards), mobile nav
// polish (drawer Escape + aria-expanded), tables scroll affordance +
// sticky first column M-5, and toast success/error variants.
//
// Harness coverage for the behaviours the harness can see: rendered
// sidebar HTML, icon strings, CSS pins, stub-element behaviour. The
// 360px layout itself is verified by the parent's device-browser pass,
// as for every earlier responsive change.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAppContext } from '../harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const APP_SRC = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const I18N_SRC = fs.readFileSync(path.join(ROOT, 'js', 'modules', 'i18n.js'), 'utf8');
const AI_SRC = fs.readFileSync(path.join(ROOT, 'js', 'modules', 'ai-center.js'), 'utf8');
const OPS_SRC = fs.readFileSync(path.join(ROOT, 'js', 'modules', 'students-ops.js'), 'utf8');
const FEES_SRC = fs.readFileSync(path.join(ROOT, 'js', 'modules', 'fees-ui.js'), 'utf8');
const ACAD_SRC = fs.readFileSync(path.join(ROOT, 'js', 'modules', 'academics-ui.js'), 'utf8');
const TURN_SRC = fs.readFileSync(path.join(ROOT, 'js', 'modules', 'turnstile.js'), 'utf8');
const CSS_SRC = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
const INDEX_SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const LANDING_SRC = fs.readFileSync(path.join(ROOT, 'landing.html'), 'utf8');
const SW_SRC = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const ICON_BLOCK = APP_SRC.slice(APP_SRC.indexOf('var ICONS = {'), APP_SRC.indexOf('\n};', APP_SRC.indexOf('var ICONS = {')));
const ICON_KEYS = new Set([...ICON_BLOCK.matchAll(/(\w+): '<[a-z]+/g)].map((m) => m[1]));
// The old emoji nav/stat/tab icons — none may survive in the rendered
// sidebar, dashboard action cards or AI tab bar.
const OLD_EMOJI = /🏠|✨|🎒|👩|👔|🏫|📋|✅|💰|📝|📚|🗓️|📢|📄|📜|⚙️|📊|💬|🛡️|🤖|🌙|☀️/;

// --- helpers: a fake DOM with cached elements (v150/v185 pattern) so
// renderApp writes into stubs the tests can read back. renderPage is
// stubbed — the pages are covered by their own suites; here the sidebar
// HTML is what's under test.
function appWithSidebar() {
  const app = createAppContext();
  app.run(`
    var __els187 = {};
    function __el187() {
      var cls = {};
      return { innerHTML: '', textContent: '', value: '', disabled: false, style: {}, dataset: {},
        classList: { add: function (c) { cls[c] = 1; }, remove: function (c) { delete cls[c]; },
          toggle: function (c, f) { if (f === undefined) f = !cls[c]; if (f) cls[c] = 1; else delete cls[c]; },
          contains: function (c) { return !!cls[c]; } },
        setAttribute: function(){}, getAttribute: function(){ return null; },
        addEventListener: function(){}, removeEventListener: function(){},
        appendChild: function(){}, remove: function(){}, click: function(){}, focus: function(){},
        querySelector: function(){ return null; }, querySelectorAll: function(){ return []; },
        options: [], selectedIndex: 0 };
    }
    document.getElementById = function (id) {
      if (!__els187[id]) __els187[id] = __el187(); return __els187[id];
    };
    renderPage = function () {};
  `);
  return app;
}
function sideNav(app, role, lang) {
  app.run(`db = seedDB(); state.role = '${role}'; state.user = { role: '${role}', name: 'Test' }; state.view = 'dashboard';`);
  // t() reads curLang, not state.lang — use the real toggle path.
  app.run(`setLang('${lang || 'en'}')`);
  app.run('renderApp();');
  return app.run(`__els187['sideNav'].innerHTML`);
}
// Split rendered sidebar HTML into [heading, views[]] sections, in order.
function sectionsOf(html) {
  const parts = html.split('<div class="nav-sec-h">').slice(1);
  return parts.map((p) => {
    const heading = p.slice(0, p.indexOf('</div>'));
    const views = [...p.matchAll(/onclick="(?:go|queueNav)\('([^']+)'\)/g)].map((m) => m[1]);
    return [heading, views];
  });
}
// Expected grouping per role — the role's NAV order, filtered by section
// (NAV_SECTIONS in app.js); empty sections are omitted by the renderer.
const ROLE_SECTIONS = {
  school: [['Overview', ['dashboard', 'ai']], ['People', ['students', 'teachers', 'staff', 'classes', 'admissions']], ['Teaching', ['attendance', 'exams', 'homework', 'timetable']], ['Office', ['fees', 'notices', 'reports', 'activityLog', 'settings']]],
  principal: [['Overview', ['dashboard', 'ai']], ['People', ['students', 'teachers']], ['Teaching', ['attendance', 'exams', 'homework', 'timetable']], ['Office', ['fees', 'notices', 'reports', 'activityLog']]],
  teacher: [['Overview', ['dashboard', 'ai']], ['People', ['students']], ['Teaching', ['attendance', 'exams', 'homework', 'timetable']], ['Office', ['notices']]],
  student: [['Overview', ['dashboard']], ['Teaching', ['attendance', 'results', 'homework', 'timetable']], ['Office', ['fees', 'notices']]],
  parent: [['Overview', ['dashboard', 'ai']], ['Teaching', ['attendance', 'results', 'homework', 'timetable']], ['Office', ['fees', 'notices']]],
  accountant: [['Overview', ['dashboard', 'ai']], ['Office', ['fees', 'reports', 'notices']]],
  staff: [['Overview', ['dashboard', 'ai']], ['Teaching', ['attendance', 'homework']], ['Office', ['notices']]],
  superadmin: [['Overview', ['dashboard']], ['People', ['schools']], ['Office', ['notices']]],
};
const ROLE_BUTTONS = { school: 16, principal: 12, teacher: 8, student: 7, parent: 8, accountant: 5, staff: 5, superadmin: 3 };

describe('v187 M-1 — sidebar grouping, all 8 roles', () => {
  for (const [role, expected] of Object.entries(ROLE_SECTIONS)) {
    test(`role ${role}: sections in order, every view exactly once, no emoji`, () => {
      const app = appWithSidebar();
      const html = sideNav(app, role);
      assert.deepEqual(sectionsOf(html), expected, `${role} sections/views`);
      assert.equal((html.match(/<button/g) || []).length, ROLE_BUTTONS[role], `${role} button count`);
      assert.ok(html.includes('<svg'), `${role} sidebar renders SVG icons`);
      assert.doesNotMatch(html, OLD_EMOJI, `${role} sidebar carries no old emoji`);
      // The current view's button is marked active.
      assert.match(html, /<button class="active"[^>]*onclick="go\('dashboard'\)"/, `${role} dashboard button is active`);
    });
  }
  test('Hindi: section headings + labels render in Hindi', () => {
    const app = appWithSidebar();
    const html = sideNav(app, 'school', 'hi');
    assert.deepEqual(
      sectionsOf(html).map(([h]) => h),
      ['अवलोकन', 'लोग', 'पढ़ाई', 'कार्यालय'],
      'Hindi section headings in order'
    );
    assert.ok(html.includes('छात्र प्रबंधन'), 'students label is Hindi');
    assert.ok(html.includes('उपस्थिति'), 'attendance label is Hindi');
    assert.doesNotMatch(html, OLD_EMOJI, 'Hindi sidebar carries no old emoji');
  });
  test('i18n keys exist for all four section headings (EN + HI)', () => {
    assert.ok(I18N_SRC.includes("navSecOverview: 'Overview'"), 'navSecOverview EN');
    assert.ok(I18N_SRC.includes("navSecPeople: 'People'"), 'navSecPeople EN');
    assert.ok(I18N_SRC.includes("navSecTeaching: 'Teaching'"), 'navSecTeaching EN');
    assert.ok(I18N_SRC.includes("navSecOffice: 'Office'"), 'navSecOffice EN');
    assert.ok(I18N_SRC.includes('"navSecOverview":"अवलोकन"'), 'navSecOverview HI');
    assert.ok(I18N_SRC.includes('"navSecPeople":"लोग"'), 'navSecPeople HI');
    assert.ok(I18N_SRC.includes('"navSecTeaching":"पढ़ाई"'), 'navSecTeaching HI');
    assert.ok(I18N_SRC.includes('"navSecOffice":"कार्यालय"'), 'navSecOffice HI');
  });
  test('a view outside every section still renders (ungrouped fallback)', () => {
    // NAV_SECTIONS covers every view today; the fallback is a safety net
    // for a future view — pin it at the source level so it is not lost.
    assert.ok(APP_SRC.includes('var rest187 = nav.filter(function (n) { return !covered187[n[0]]; });'), 'ungrouped fallback filters the unsectioned views');
    assert.ok(APP_SRC.includes("(rest187.length ? rest187.map(navBtn).join('') : '')"), 'ungrouped views are rendered at the end');
  });
});

describe('v187 B-1 — SVG icon set', () => {
  test('ICONS holds ~50 stroke icons; icon() renders SVG for known names and passes unknown strings through', () => {
    const app = createAppContext();
    assert.ok(app.run(`Object.keys(ICONS).length`) >= 49, 'ICONS registry has ~50 entries');
    const grid = app.run(`icon('grid')`);
    assert.match(grid, /<svg[^>]*viewBox="0 0 24 24"/, 'icon returns an SVG');
    assert.match(grid, /stroke-width="1.75"/, 'stroke is the chosen 1.75px');
    assert.match(grid, /stroke="currentColor"/, 'icon follows the theme colour');
    assert.match(grid, /<rect x="3" y="3" width="7" height="7"/, 'grid icon draws its rects');
    assert.equal(app.run(`icon('not-an-icon')`), 'not-an-icon', 'unknown name passes through unchanged (emoji fallback)');
  });
  test('every NAV entry uses a known ICONS name', () => {
    const app = createAppContext();
    const bad = app.run(`(function () {
      var bad = [];
      Object.keys(NAV).forEach(function (role) {
        NAV[role].forEach(function (e) { if (!ICONS[e[1]]) bad.push(role + ':' + e[0] + '=' + e[1]); });
      });
      return bad;
    })()`);
    // NB: app.run returns vm-realm values — compare by length/fields,
    // never assert.deepEqual against a host literal (prototypes differ).
    assert.equal(bad.length, 0, 'unknown NAV icons: ' + bad.join(','));
  });
  test('every literal icon() call site in the app uses a known ICONS name', () => {
    const names = new Set();
    for (const s of [APP_SRC, AI_SRC, OPS_SRC, FEES_SRC, ACAD_SRC, TURN_SRC]) {
      for (const m of s.matchAll(/icon\('([^']+)'\)/g)) names.add(m[1]);
    }
    assert.ok(names.size >= 28, 'icon() sweep found the call sites');
    const bad = [...names].filter((n) => !ICON_KEYS.has(n));
    assert.deepEqual(bad, [], 'all literal icon() names exist in ICONS');
  });
  test('every statCard first argument is a known ICONS name', () => {
    const names = new Set();
    for (const s of [APP_SRC, FEES_SRC, OPS_SRC]) {
      for (const m of s.matchAll(/statCard\('([^']+)'/g)) names.add(m[1]);
    }
    assert.ok(names.size >= 12, 'statCard sweep found the call sites');
    const bad = [...names].filter((n) => !ICON_KEYS.has(n));
    assert.deepEqual(bad, [], 'all statCard icons exist in ICONS');
  });
  test('auditIconFor returns known ICONS names for every branch', () => {
    const app = createAppContext();
    const got = app.run(`(function () {
      var labels = ['Fee collected', 'Attendance marked', 'Holiday added', 'Student added', 'Teacher added', 'Exam created', 'Homework posted', 'Notice published', 'Timetable updated', 'Class created', 'Result published', 'Something nobody wrote', 'Payment received', 'Settings updated', 'School created', 'Staff added', 'Fee structure changed', 'Sync completed', 'AI task done'];
      return labels.map(function (l) { return auditIconFor(l).icon; });
    })()`);
    assert.equal(got.length, 19, 'every audit branch exercised');
    const bad = got.filter((n) => !ICON_KEYS.has(n));
    assert.equal(bad.length, 0, 'unknown audit icons: ' + bad.join(','));
  });
  test('school dashboard action cards render SVG icons, not emoji', () => {
    const app = appWithSidebar();
    app.run(`db = seedDB(); state.role = 'school'; state.user = { role: 'school', name: 'Admin' }; state.view = 'dashboard';`);
    const html = app.run(`schoolDashboard()`);
    assert.equal((html.match(/class="action-card/g) || []).length, 4, 'four dashboard action cards');
    assert.ok(html.includes('<svg'), 'dashboard renders SVG icons');
    assert.doesNotMatch(html, /✅|💰|🎒|📝/, 'no old action-card emoji survive');
  });
  test('statCard renders an inline SVG', () => {
    const app = createAppContext();
    const html = app.run(`statCard('users', 'Students', '12', 'On roll')`);
    assert.match(html, /<svg[^>]*ic-svg/, 'statCard renders the icon SVG');
    assert.doesNotMatch(html, OLD_EMOJI, 'statCard carries no emoji');
  });
  test('AI Center tab bar renders SVG tabs, not emoji', () => {
    const app = createAppContext();
    const html = app.run(`(function () {
      db = seedDB();
      state.role = 'school'; state.user = { role: 'school', name: 'Admin' }; state.lang = 'en';
      aiState.tab = 'chat'; aiState.approvals = []; aiState.approvalsLoaded = true;
      aiState.usage = { monthCount: 0, cap: 500, estCostUsd: 0, model: '', keyConfigured: false, lastLatencyMs: 0, avgLatencyMs: 0 };
      aiState.usageLoaded = true;
      return aiCenterPage();
    })()`);
    assert.ok((html.match(/<svg/g) || []).length >= 10, 'AI Center renders SVGs (tabs + stats + buttons)');
    // The tab bar itself is emoji-free; text-embedded emoji elsewhere in
    // the Center (hero paragraph, empty state, voice status) is deliberate
    // and untouched by Batch 3.
    const tabBar = html.match(/<div class="tabs ai-tabs mb-12"[\s\S]*?<\/div>/)[0];
    assert.equal((tabBar.match(/<svg/g) || []).length, 4, 'four SVG tabs');
    assert.doesNotMatch(tabBar, /💬|🛡️|🤖|⚙️/, 'no old AI tab emoji survive');
  });
  test('CSS pins the icon sizes per context', () => {
    assert.ok(CSS_SRC.includes('.ic-svg{display:inline-block;vertical-align:middle;flex:none}'), '.ic-svg base rule');
    assert.ok(CSS_SRC.includes('.side-nav .ic svg{width:20px;height:20px;display:block}'), 'nav icon size');
    assert.ok(CSS_SRC.includes('.stat .ic svg{width:20px;height:20px}'), 'stat icon size');
    assert.ok(CSS_SRC.includes('.ai-tab-ic svg{width:17px;height:17px}'), 'AI tab icon size');
    assert.ok(CSS_SRC.includes('.ai-agent-ic svg{width:22px;height:22px}'), 'agent icon size');
    assert.ok(CSS_SRC.includes('.btn svg.ic-svg,.ai-mini-btn svg.ic-svg{width:16px;height:16px}'), 'button icon size');
  });
});

describe('v187 mobile nav polish', () => {
  test('hamburger is an inline SVG with aria-expanded, and toggleSidebar flips it', () => {
    assert.match(INDEX_SRC, /class="hamburger"[^>]*aria-expanded="false"/, 'hamburger ships with aria-expanded=false');
    assert.match(INDEX_SRC, /class="hamburger"[^>]*><svg/, 'hamburger is an inline SVG');
    assert.ok(APP_SRC.includes("hb.setAttribute('aria-expanded'"), 'toggleSidebar updates aria-expanded');
    const app = appWithSidebar();
    app.run(`db = seedDB(); state.role = 'school'; state.user = { role: 'school', name: 'Test' }; state.view = 'dashboard';`);
    app.run(`toggleSidebar(true)`);
    assert.equal(app.run(`__els187['sidebar'].classList.contains('open')`), true, 'drawer opens');
    app.run(`toggleSidebar(false)`);
    assert.equal(app.run(`__els187['sidebar'].classList.contains('open')`), false, 'drawer closes');
  });
  test('Escape closes the open drawer when no modal is open', () => {
    const app = appWithSidebar();
    app.run(`
      var __drawer187 = { classList: { contains: function (c) { return c === 'open'; }, add: function () {}, remove: function () {}, toggle: function () {} } };
      var __spy187 = [];
      toggleSidebar = function (open) { __spy187.push(open); };
      var __origGet187 = document.getElementById;
      document.getElementById = function (id) { if (id === 'sidebar') return __drawer187; return __origGet187(id); };
      modalOpen = false;
    `);
    app.run(`onModalKeydown({ key: 'Escape' })`);
    // NB: __spy187 is a vm-realm array — compare by length/element.
    assert.equal(app.run(`__spy187.length`), 1, 'toggleSidebar called once');
    assert.equal(app.run(`__spy187[0]`), false, 'Escape on the open drawer calls toggleSidebar(false)');
    assert.ok(OPS_SRC.includes("if (!modalOpen)"), 'drawer branch only runs when no modal is open');
    assert.ok(OPS_SRC.includes("toggleSidebar(false)"), 'Escape closes the drawer via toggleSidebar');
  });
  test('login eye button is an inline SVG', () => {
    assert.match(INDEX_SRC, /class="eye-btn"[^>]*><svg[^>]*ic-svg/, 'password eye button is an inline SVG');
    assert.ok(INDEX_SRC.includes("togglePw('loginPw',this)"), 'eye button still toggles the password field');
  });
});

describe('v187 M-5 — tables scroll affordance + sticky first column', () => {
  test('CSS pins the sticky first column (light + dark) and the scroll mask', () => {
    assert.ok(CSS_SRC.includes('.tbl-wrap th:first-child,.tbl-wrap td:first-child{position:sticky;left:0;z-index:2}'), 'sticky first column');
    assert.ok(CSS_SRC.includes('[data-theme="dark"] .tbl-wrap th:first-child{background:#161F30}'), 'dark-mode sticky header background');
    assert.ok(CSS_SRC.includes('[data-theme="dark"] .tbl-wrap td:first-child{background:var(--card)}'), 'dark-mode sticky cell background');
    assert.ok(CSS_SRC.includes('.tbl-wrap.tbl-scroll{-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent 100%);mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent 100%)}'), 'right-edge scroll mask');
  });
  test('sbTableHint marks a scrollable table, unmarks it at the end, and leaves a fitting table alone', () => {
    const app = createAppContext();
    const got = app.run(`(function () {
      function mk(sw, cw, sl) {
        var cls = {};
        return { scrollWidth: sw, clientWidth: cw, scrollLeft: sl,
          classList: { add: function (c) { cls[c] = 1; }, remove: function (c) { delete cls[c]; },
            toggle: function (c, f) { if (f === undefined) f = !cls[c]; if (f) cls[c] = 1; else delete cls[c]; },
            contains: function (c) { return !!cls[c]; } },
          _cls: cls };
      }
      var a = mk(500, 300, 0); sbTableHint(a);      // scrollable, at start
      var b = mk(500, 300, 200); sbTableHint(b);    // scrollable, at the end
      var c = mk(300, 300, 0); sbTableHint(c);      // fits, no scroll
      return { a: !!a._cls['tbl-scroll'], b: !!b._cls['tbl-scroll'], c: !!c._cls['tbl-scroll'] };
    })()`);
    // NB: got is a vm-realm object — compare field by field.
    assert.equal(got.a, true, 'scrollable table at the start is marked');
    assert.equal(got.b, false, 'scrollable table at the end is unmarked');
    assert.equal(got.c, false, 'fitting table is never marked');
  });
  test('sbTableHints runs over a page without throwing and binds its listeners once', () => {
    const app = createAppContext();
    assert.doesNotThrow(() => app.run(`sbTableHints(document)`), 'sbTableHints on a stub document');
    assert.ok(APP_SRC.includes('window.__ssTblHintsBound'), 'listener binding is guarded to once');
    assert.ok(APP_SRC.includes("window.addEventListener('resize'"), 'resize refreshes the affordance');
    assert.ok(APP_SRC.includes("document.addEventListener('scroll'"), 'scroll refreshes the affordance');
  });
});

describe('v187 toast success/error variants', () => {
  test('toast(msg) is neutral, toast(msg, "ok") is green, toast(msg, "err") is red; a plain call clears the kind', () => {
    const app = appWithSidebar();
    app.run(`toast('hello')`);
    assert.equal(app.run(`__els187['toast'].textContent`), 'hello', 'neutral toast renders the message');
    assert.equal(app.run(`__els187['toast'].classList.contains('show')`), true, 'toast shows');
    assert.equal(app.run(`__els187['toast'].classList.contains('toast-ok')`), false, 'neutral toast has no ok class');
    assert.equal(app.run(`__els187['toast'].classList.contains('toast-err')`), false, 'neutral toast has no err class');
    app.run(`toast('✓ saved')`);
    assert.equal(app.run(`__els187['toast'].classList.contains('toast-ok')`), true, "'✓ ' prefix auto-detects success");
    app.run(`toast('boom', 'err')`);
    assert.equal(app.run(`__els187['toast'].classList.contains('toast-err')`), true, "explicit 'err' kind is red");
    assert.equal(app.run(`__els187['toast'].classList.contains('toast-ok')`), false, "err replaces ok");
    app.run(`toast('fine', 'ok')`);
    assert.equal(app.run(`__els187['toast'].classList.contains('toast-ok')`), true, "explicit 'ok' kind is green");
    app.run(`toast('plain again')`);
    assert.equal(app.run(`__els187['toast'].classList.contains('toast-ok')`), false, 'a plain call clears the kind');
    assert.equal(app.run(`__els187['toast'].classList.contains('toast-err')`), false, 'a plain call clears the kind');
  });
  test('CSS pins the ok/err toast colours (theme vars with hex fallbacks)', () => {
    assert.ok(CSS_SRC.includes('#toast.toast-ok{background:var(--green-dark,#15803D)}'), 'ok toast is green');
    assert.ok(CSS_SRC.includes('#toast.toast-err{background:var(--red-dark,#B91C1C)}'), 'err toast is red');
  });
});

describe('v187 version markers', () => {
  test('APP_VERSION, version.json and package.json are all 187', () => {
    const app = createAppContext();
    assert.equal(app.get('APP_VERSION'), 187);
    assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8')).version, 187);
    assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, '187.0.0');
  });
  test('sw.js cache is school-saathi-v187 with ?v=187 assets; landing.html bumped too', () => {
    assert.match(SW_SRC, /CACHE_NAME = 'school-saathi-v187'/);
    assert.ok(SW_SRC.includes('app.js?v=187'), 'app.js?v=187 missing from sw.js precache');
    assert.ok(LANDING_SRC.includes('?v=187'), 'landing.html ?v=187 missing');
  });
});
