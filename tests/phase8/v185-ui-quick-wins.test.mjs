import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAppContext } from '../harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const CSS = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
const AI_SRC = fs.readFileSync(path.join(ROOT, 'js', 'modules', 'ai-center.js'), 'utf8');
const APP_SRC = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const I18N_SRC = fs.readFileSync(path.join(ROOT, 'js', 'modules', 'i18n.js'), 'utf8');

// v185 — UI quick wins, Batch 1 (UI-UPGRADES-PROPOSAL §(c) Q-1–Q-8 + M-6).
// Harness coverage for the behaviours the harness can see: rendered AI
// Center HTML (aiCenterPage), the sync-details renderers, the #signup
// boot branch, and source pins for the CSS rules (the harness has no
// viewport — the ≤760px layout itself is verified by the parent's
// device-browser pass, as for every earlier responsive change).
// v186: the Q-7 topbar sync chip was removed at the user's request —
// the Q-7 tests below now pin the NEW contract (no chip anywhere;
// sync status + Sync now live in Settings → Server Backup).

function renderAi(app, tab, opts = {}) {
  const approvals = JSON.stringify(opts.approvals || []);
  const usage = JSON.stringify(Object.assign(
    { monthCount: 0, cap: 500, estCostUsd: 0, model: '', keyConfigured: false, lastLatencyMs: 0, avgLatencyMs: 0 },
    opts.usage || {}
  ));
  return app.run(`(function () {
    db = seedDB();
    state.role = 'school';
    state.user = { role: 'school', name: 'Admin' };
    state.lang = '${opts.hi ? 'hi' : 'en'}';
    aiState.tab = '${tab}';
    aiState.approvals = ${approvals};
    aiState.approvalsLoaded = ${!!opts.loaded};
    aiState.usage = ${usage};
    // v186 Batch 2: the Usage grid renders figures only once
    // usageLoaded is set — this helper always simulates a resolved
    // ai-usage payload, so it arms the flag (Q-5's approvals flag above
    // stays the one under test for the not-loaded state).
    aiState.usageLoaded = true;
    return aiCenterPage();
  })()`);
}

describe('v185 Q-1 — "Open Chat" hero button is readable (no white-on-white)', () => {
  test('hero button uses the .btn-hero translucent chip, not an inline white color', () => {
    const app = createAppContext();
    const html = renderAi(app, 'chat');
    assert.match(html, /class="btn ghost btn-hero"/, 'hero button must carry .btn-hero');
    assert.ok(html.includes('Open Chat'), 'hero button label present');
  });
  test('no inline color:#fff survives on the hero button; .btn-hero is translucent dark in both themes', () => {
    const app = createAppContext();
    const html = renderAi(app, 'chat');
    assert.ok(html.includes('Open Chat'), 'hero button label present');
    assert.doesNotMatch(html, /style="color:#fff/, 'no inline white-on-white style on the hero button');
    assert.match(CSS, /\.btn\.ghost\.btn-hero\{background:rgba\(255,255,255,\.14\);color:#fff;border-color:rgba\(255,255,255,\.45\)\}/);
    // The hero gradient is fixed dark in both themes, so one rule covers
    // both — there must be no dark-mode override fighting it.
    assert.doesNotMatch(CSS, /\[data-theme="dark"\] \.btn-hero/);
    assert.doesNotMatch(AI_SRC, /style="color:#fff;border-color:rgba\(255,255,255/);
  });
});

describe('v185 Q-2 — AI tab bar is a 4-up segmented control on phones', () => {
  test('tab bar carries .ai-tabs and renders all 4 tabs (EN + HI)', () => {
    const app = createAppContext();
    const en = renderAi(app, 'chat');
    assert.match(en, /class="tabs ai-tabs mb-12"/);
    assert.equal((en.match(/class="tab-btn/g) || []).length, 4, 'exactly 4 tab buttons');
    for (const lbl of ['Chat', 'Approvals', 'Agents', 'Settings']) assert.ok(en.includes(lbl), lbl + ' tab present');
    const hi = renderAi(app, 'chat', { hi: true });
    for (const lbl of ['चैट', 'अप्रूवल', 'एजेंट्स', 'सेटिंग्स']) assert.ok(hi.includes(lbl), lbl + ' tab present in Hindi');
  });
  test('mobile CSS: equal-width flex tabs, no scroll, 44px targets, emoji dropped ≤380px', () => {
    assert.match(CSS, /\.ai-tabs\{flex-wrap:nowrap;overflow-x:visible;padding-bottom:0\}/);
    assert.match(CSS, /\.ai-tabs \.tab-btn\{flex:1 1 0;min-width:0;min-height:44px;padding:6px 3px;font-size:12px;line-height:1\.25;white-space:normal;text-align:center\}/);
    assert.match(CSS, /\.ai-tabs \.tab-btn \.ai-tab-ic\{display:none\}/);
    // The generic scrolling .tabs rule must not apply to the AI bar:
    // .ai-tabs (later in the file) overrides it — pin both rules exist
    // so a future reorder is caught by the render test above.
    assert.match(CSS, /\.tabs,\.pill-tabs\{flex-wrap:nowrap;overflow-x:auto/);
  });
});

describe('v185 Q-3 — agent dropdown: short labels, sane width, full name as title', () => {
  test('auto-route option is short in EN + HI; select is 240px desktop via class', () => {
    const app = createAppContext();
    const en = renderAi(app, 'chat');
    assert.ok(en.includes('✨ Auto-Route</option>'), 'EN auto-route label is short');
    assert.doesNotMatch(en, /Auto-Route \(Orchestrator\)<\/option>/);
    assert.ok(en.includes('title="✨ Auto-Route (Orchestrator)"'), 'full name survives as the select title');
    const hi = renderAi(app, 'chat', { hi: true });
    assert.ok(hi.includes('✨ ऑटो-रूट</option>'), 'HI auto-route label is short');
    assert.ok(hi.includes('title="✨ ऑटो-रूट (सही एजेंट अपने-आप चुनें)"'), 'HI full name survives as the select title');
    assert.match(en, /class="ai-agent-select"/);
    assert.doesNotMatch(en, /max-width:210px/);
    assert.match(CSS, /\.ai-agent-select\{flex:1 1 140px;min-width:0;max-width:240px\}/);
    assert.match(CSS, /\.toolbar \.ai-agent-select\{flex:1 1 100%;max-width:100%\}/);
  });
});

describe('v185 Q-4 — Usage card is a 2×2 mini-stat grid', () => {
  test('settings shows the 4 headline figures as .stat tiles with short labels', () => {
    const app = createAppContext();
    const html = renderAi(app, 'settings', {
      usage: { monthCount: 42, cap: 500, estCostUsd: 0.0123, model: 'gemini-2.0-flash', lastLatencyMs: 1234 },
    });
    assert.match(html, /class="ai-usage-grid"/);
    assert.equal((html.match(/ai-mini-stat/g) || []).length, 4, 'exactly 4 mini-stat tiles');
    assert.ok(html.includes('42 / 500'), 'monthly requests value');
    assert.ok(html.includes('$0.0123'), 'cost value');
    assert.ok(html.includes('gemini-2.0-flash'), 'model value');
    assert.ok(html.includes('1234 ms'), 'last-reply value');
    assert.ok(html.includes('Cost (USD)'), 'short cost label');
    assert.ok(html.includes('Last reply'), 'short last-reply label');
    assert.doesNotMatch(html, /Estimated Cost \(USD\)/, 'long cost label is gone');
    assert.doesNotMatch(html, /Last Reply Latency/, 'long latency label is gone');
    // The remaining security rows stay .kv — the grid replaces only the 4.
    assert.ok(html.includes('AI Key Status'), 'key-status kv row kept');
    assert.ok(html.includes('PII Redaction'), 'PII kv row kept');
    assert.match(CSS, /\.ai-usage-grid\{display:grid;grid-template-columns:repeat\(2,1fr\);gap:10px;margin-bottom:12px\}/);
  });
});

describe('v185 Q-5 — approvals count shows "—" until loaded, then always', () => {
  test('flag starts false; stat value and tab label are "—" before load', () => {
    const app = createAppContext();
    assert.equal(app.run('aiState.approvalsLoaded'), false);
    const html = renderAi(app, 'chat', { approvals: [{ status: 'pending' }] });
    assert.match(html, /Pending Approvals<\/div><div class="val">—<\/div>/, 'stat shows — before load even with a pending row staged');
    assert.match(html, /<span class="ai-tab-count">—<\/span>/, 'tab label shows — before load');
    assert.doesNotMatch(html, /Approvals.*\(1\)/, 'no count asserted before load');
  });
  test('once loaded the count always shows — (1), and (0) muted, never shifting', () => {
    const app = createAppContext();
    const one = renderAi(app, 'chat', { loaded: true, approvals: [{ status: 'pending' }] });
    assert.match(one, /<span class="ai-tab-count">\(1\)<\/span>/, 'count 1 shown once loaded');
    assert.match(one, /Pending Approvals<\/div><div class="val">1<\/div>/, 'stat shows 1 once loaded');
    const zero = renderAi(app, 'chat', { loaded: true, approvals: [] });
    assert.match(zero, /<span class="ai-tab-count zero">\(0\)<\/span>/, 'count 0 shown muted once loaded');
    assert.match(zero, /Pending Approvals<\/div><div class="val">0<\/div>/, 'stat shows 0 once loaded');
    assert.match(CSS, /\.ai-tab-count\{display:inline-block;min-width:3ch;text-align:center\}/, 'count width is reserved');
  });
  test('aiRefreshDashboard sets the flag when the payload resolves (source pin)', () => {
    assert.ok(AI_SRC.includes('aiState.approvalsLoaded = true;'), 'flag set in aiRefreshDashboard');
  });
});

// --- v185 Q-6 / Q-7 helpers: a fake DOM with a real topbar node so the
// tests can assert NOTHING is inserted into it (v186: the sync chip is
// gone; the bar + spacer stubs stay so the no-insertion assertion has
// something to observe). Mirrors the v150 __els150 pattern, plus a
// topbar with a .spacer insert point.
const SCHOOL = `{uid:'u1', name:'Test Sunrise School', school:'Test Sunrise School', email:'test@sunrise.test', role:'school', sbUid:'sb-u1'}`;
function appWithTopbar() {
  const app = createAppContext();
  app.run(`
    var __els185 = {};
    var __scrolled185 = false;
    function __el185() {
      // Recording classList (unlike the harness default no-op stub) so
      // visibility toggles (login/signup forms) are observable.
      var cls = {};
      return { innerHTML: '', textContent: '', value: '', disabled: false, style: {}, dataset: {},
        classList: { add: function (c) { cls[c] = 1; }, remove: function (c) { delete cls[c]; },
          toggle: function (c, f) { if (f === undefined) f = !cls[c]; if (f) cls[c] = 1; else delete cls[c]; },
          contains: function (c) { return !!cls[c]; } },
        setAttribute: function(){}, getAttribute: function(){ return null; },
        addEventListener: function(){}, removeEventListener: function(){},
        appendChild: function(){}, remove: function(){}, click: function(){}, focus: function(){},
        querySelector: function(){ return null; }, querySelectorAll: function(){ return []; },
        scrollIntoView: function(){ __scrolled185 = true; }, options: [], selectedIndex: 0 };
    }
    document.getElementById = function (id) {
      // The real DOM returns null for an id that was never inserted —
      // the chip's creation branch depends on that. Only 'offlineChip'
      // behaves that way here; every other id auto-creates a stub (the
      // v150 pattern), so login/render paths keep working.
      if (id === 'offlineChip') return __els185[id] || null;
      if (!__els185[id]) __els185[id] = __el185(); return __els185[id];
    };
    var __spacer185 = { parentNode: { insertBefore: function (el, ref) { __bar185.inserted = el; if (el.id) __els185[el.id] = el; return el; } } };
    var __bar185 = { inserted: null, appended: null,
      querySelector: function (sel) { return sel === '.spacer' ? __spacer185 : null; },
      querySelectorAll: function () { return []; },
      appendChild: function (el) { __bar185.appended = el; if (el.id) __els185[el.id] = el; return el; } };
    document.querySelector = function (sel) { return sel === '.topbar' ? __bar185 : null; };
    document.createElement = function (tag) { var el = __el185(); el.tagName = tag.toUpperCase(); return el; };
  `);
  return app;
}
function loginSchool185(app, seed) {
  app.run(`saveAccounts([${SCHOOL}])`);
  app.run(`loginAs(${SCHOOL})`);
  // loginAs alone leaves state.sb null — the live session is set by the
  // session-restore/login path (app.js: state.sb = { uid, email }). A
  // server-linked school with a live session is the chip's precondition.
  app.run(`state.sb = { uid: 'sb-u1', email: 'test@sunrise.test' };`);
  if (seed) app.run('db = seedDB(); saveDB(db); sbFirstLoadDone(); renderApp();');
  return app;
}
function seedOutbox(app, n) {
  app.run(`(function () { var o = []; for (var i = 0; i < ${n}; i++) o.push({ table: 'ss_students', key: 's' + i, op: 'upsert', at: '2026-12-01T00:00:00.000Z' }); sbOutboxSave('sb-u1', o); })()`);
}

describe('v185 Q-6 — topbar on phones: 40px targets, icon-only Dark', () => {
  test('mobile topbar buttons are 40px (v178 block) and the hamburger is 44px', () => {
    assert.match(CSS, /\.topbar \.btn\.ghost\.sm\{min-height:40px;padding:5px 8px;font-size:11\.5px;border-radius:8px\}/);
    assert.doesNotMatch(CSS, /\.topbar \.btn\.ghost\.sm\{min-height:34px/, 'no 34px topbar button rule survives');
    assert.doesNotMatch(CSS, /\.hamburger\{width:38px/, 'no 38px hamburger rule survives');
    assert.equal((CSS.match(/width:44px;height:44px;font-size:19px/g) || []).length, 2, 'hamburger is 44px at base and at <=760px');
  });
  test('Dark button is icon-only (SVG moon/sun, v187 B-1); हिंदी and Logout keep their labels', () => {
    const INDEX_SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.ok(INDEX_SRC.includes('id="themeBtn"'), 'themeBtn present');
    assert.match(INDEX_SRC, /id="themeBtn"[^>]*><svg[^>]*ic-svg/, 'theme button ships as inline SVG');
    assert.doesNotMatch(INDEX_SRC, />Dark<\/button>/, 'no text "Dark" button in the topbar');
    assert.ok(INDEX_SRC.includes('>हिंदी</button>'), 'हिंदी label kept');
    assert.ok(INDEX_SRC.includes('data-i18n="logout">Logout</button>'), 'Logout label kept');
    assert.ok(APP_SRC.includes("btn.innerHTML = icon(dark ? 'sun' : 'moon')"), 'applyTheme swaps the SVG icon with the theme');
    const app = appWithTopbar();
    loginSchool185(app);
    app.run(`applyTheme('dark')`);
    assert.match(app.run(`__els185['themeBtn'].innerHTML`), /<svg[^>]*ic-svg/, 'dark mode shows an SVG icon');
    assert.match(app.run(`__els185['themeBtn'].innerHTML`), /circle cx="12" cy="12" r="4"/, 'dark mode shows the sun');
    app.run(`applyTheme('light')`);
    assert.match(app.run(`__els185['themeBtn'].innerHTML`), /<svg[^>]*ic-svg/, 'light mode shows an SVG icon');
    assert.match(app.run(`__els185['themeBtn'].innerHTML`), /M21 12\.8A9 9 0/, 'light mode shows the moon');
    assert.equal(app.run(`toggleTheme()`), 'dark', 'toggleTheme return value unchanged');
  });
  test('topbar still fits at 360px with no chip (v186: chip removed; CSS/layout reasoning)', () => {
    // Fixed-width items at <=760px (v186: the sync chip is gone):
    // hamburger 44 + हिंदी ~46 + 🌙 ~34 + Logout ~60 + 4 gaps × 6 +
    // topbar padding 20 ≈ 228px < 360px. The title is the only
    // shrinkable item (.top-titles min-width:0 + h1 ellipsis) and
    // overflow-x is hidden globally, so the bar cannot overflow even
    // if a label runs long.
    assert.doesNotMatch(CSS, /\.sync-chip\{/, 'no .sync-chip rule survives (v186: chip removed)');
    assert.match(CSS, /\.top-titles\{min-width:0\}/);
    assert.match(CSS, /html,body,\.app,\.main\{overflow-x:hidden;max-width:100%\}/);
    assert.match(CSS, /\.topbar \.btn\.ghost\.sm\{[^}]*white-space:nowrap;flex:none\}/);
  });
});

describe('v186 — topbar sync chip removed: no chip in any state, sync lives in Settings/Server Backup', () => {
  // The v185 Q-7 tests pinned the chip's creation, states, Hindi text
  // and tap. v186 removes the chip at the user's request ("Backed up"
  // must not show at the top). These tests pin the NEW contract:
  // nothing is ever inserted into the topbar, the chip code + CSS +
  // keys are gone, and sync status + Sync now stay reachable in
  // Settings → Server Backup (status line + sync-details section).
  test('no sync chip is created in the topbar in any sync state', () => {
    const app = appWithTopbar();
    loginSchool185(app, true);
    seedOutbox(app, 61);
    app.run('sbSetStatus("synced")');
    app.run('sbSetStatus("failed", "ss_students: insert failed")');
    app.run('navigator.onLine = false; renderApp();');
    assert.equal(app.run('__bar185.inserted'), null, 'no chip inserted after the spacer in any state');
    assert.equal(app.run(`document.getElementById('offlineChip')`), null, 'no offlineChip element exists');
    assert.doesNotMatch(APP_SRC, /sbOfflineChipRefresh/, 'chip refresh function is gone');
    assert.doesNotMatch(APP_SRC, /offlineChip/, 'no offlineChip id reference survives');
    assert.doesNotMatch(APP_SRC, /sbSyncChip/, 'no chip i18n key is used in app.js');
    assert.doesNotMatch(I18N_SRC, /sbSyncChip/, 'chip keys removed from the i18n tables');
    assert.doesNotMatch(APP_SRC, /sbOpenSyncDetails/, 'chip tap target is gone');
    assert.doesNotMatch(CSS, /\.sync-chip/, 'no .sync-chip CSS survives');
  });
  test('sync status still shows on the Settings status line', () => {
    const app = appWithTopbar();
    loginSchool185(app, true);
    app.run('sbSetStatus("synced")');
    assert.match(app.run(`__els185['sbStatusLine'].textContent`), /Backed up to the server\./, 'status line in Settings shows the synced state');
    app.run('sbSetStatus("failed", "ss_students: insert failed")');
    assert.match(app.run(`__els185['sbStatusLine'].textContent`), /Backup failed/, 'status line shows the failed state');
  });
  test('Server Backup details carry the status + Sync now (bilingual)', () => {
    const app = appWithTopbar();
    loginSchool185(app, true);
    app.run(`setLang('hi')`);
    app.run('sbSetStatus("synced")');
    const details = app.run('sbSyncDetailsHtml()');
    assert.ok(details.includes('सिंक विवरण'), 'sync-details title in Hindi');
    assert.ok(details.includes('अभी सिंक करें'), 'Sync now label in Hindi');
    assert.ok(details.includes('बाकी अपलोड'), 'pending-uploads count in Hindi');
    assert.match(app.run(`sbStatusText()`), /सर्वर पर बैकअप हो गया/, 'status text renders in Hindi');
    app.run(`setLang('en')`);
    const en = app.run('sbSyncDetailsHtml()');
    assert.ok(en.includes('Sync details'), 'sync-details section present in English');
    assert.ok(en.includes('Pending uploads'), 'pending-uploads count shown');
    assert.ok(en.includes('Sync now'), 'Sync now button stays in Server Backup');
  });
  test('chip tap path is gone; Settings navigation still works', () => {
    const app = appWithTopbar();
    loginSchool185(app, true);
    assert.doesNotMatch(APP_SRC, /sbOpenSyncDetails/, 'chip tap target removed from source');
    app.run(`go('settings')`);
    assert.equal(app.run('state.view'), 'settings', 'Settings still reachable by navigation');
  });
  test('Sync details has a "Sync now" button wired to one existing cycle', async () => {
    const app = appWithTopbar();
    loginSchool185(app, true);
    const details = app.run('sbSyncDetailsHtml()');
    assert.ok(details.includes('onclick="sbSyncNow(this)"'), 'Sync now button present');
    assert.ok(details.includes('Sync now'), 'Sync now label present');
    assert.ok(APP_SRC.includes('sbSyncCycle(state.user,'), 'Sync now calls the existing sbSyncCycle, not a new engine');
    // Success, empty outbox → "Synced with the server."
    app.run('sbSyncCycle = function () { return Promise.resolve({ done: true }); };');
    app.run('sbSyncNow(null)');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(app.run(`__els185['sbSyncNowResult'].textContent`), 'Synced with the server.');
    // Success, 3 entries still queued → still-waiting message, and the
    // outbox itself is untouched by the UI (no flush/delete here).
    seedOutbox(app, 3);
    app.run('sbSyncNow(null)');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(app.run(`__els185['sbSyncNowResult'].textContent`), '3 changes still waiting to upload');
    assert.equal(app.run(`sbOutboxLoad('sb-u1').length`), 3, 'outbox rows untouched by Sync now');
    // Offline cycle → offline message.
    app.run('sbSyncCycle = function () { return Promise.resolve({ done: false, reason: "offline" }); };');
    app.run('sbSyncNow(null)');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(app.run(`__els185['sbSyncNowResult'].textContent`), 'Offline — your changes are saved here and will sync later.');
  });
});

describe('v185 M-6 — CSS hygiene: no dead/duplicated rules, no visual change', () => {
  test('dead .photo-row is gone; .topbar/.stat/.page/.modal each have one base definition', () => {
    assert.equal((CSS.match(/\.photo-row\{/g) || []).length, 1, 'only the dashed upload-zone .photo-row survives');
    assert.match(CSS, /\.photo-row\{display:flex;gap:var\(--space-md\);align-items:center;flex-wrap:wrap;background:var\(--bg-soft\);border:1\.5px dashed/);
    const BASE_ONCE = { '.topbar': /^\.topbar\{/gm, '.stat': /^\.stat\{/gm, '.page': /^\.page\{/gm, '.modal': /^\.modal\{/gm };
    for (const sel of Object.keys(BASE_ONCE)) {
      assert.equal((CSS.match(BASE_ONCE[sel]) || []).length, 1, sel + ' must have exactly one base (line-anchored) definition');
    }
    // The v178 overrides survive as one clearly-marked block.
    assert.ok(CSS.includes('/* v178: App-optimized proportionate dashboard'), 'v178 block header kept');
    assert.ok(CSS.includes('v185 M-6: the v178 BASE overrides'), 'v178 block notes the M-6 fold');
    // Effective base values are the v178 ones (spot-checks of the fold).
    assert.match(CSS, /^\.topbar\{[^}]*gap:10px;padding:calc\(9px \+ env\(safe-area-inset-top, 0px\)\) 18px 9px;transform:translateZ\(0\);will-change:transform\}/m);
    assert.match(CSS, /^\.stat\{[^}]*padding:14px 16px;[^}]*gap:12px;align-items:center/m);
    assert.match(CSS, /^\.stat \.val\{[^}]*font-size:22px;[^}]*word-break:break-word\}/m);
    assert.match(CSS, /^\.page\{padding:18px 20px 28px;max-width:1280px;width:100%;margin:0 auto\}/m);
    assert.match(CSS, /^\.modal\{[^}]*animation:ssModalIn \.15s cubic-bezier\(\.16,1,\.3,1\)\}/m);
    assert.match(CSS, /\[data-theme="dark"\] \.topbar\{background:#0F172A;color:var\(--text\);border-color:var\(--border\);border-bottom-color:rgba\(255,255,255,\.10\)\}/);
  });
  test('repeated inline styles moved to utility classes (identical values)', () => {
    assert.match(CSS, /\.sync-lines\{font-size:13px;line-height:1\.7\}/);
    assert.ok(APP_SRC.includes(`'<div class="sync-lines mt-4">'`), 'sync details line keeps its margin via mt-4');
    assert.ok(APP_SRC.includes(`var h = '<div class="sync-lines">';`), 'conflict rows use .sync-lines');
    assert.ok(APP_SRC.includes(`'<div class="card mt-16"><p class="card-sub">'`), 'super-admin card uses mt-16');
    assert.ok(APP_SRC.includes(`'<tr><td class="nowrap">'`), 'activity row uses .nowrap');
    assert.ok(APP_SRC.includes(`'<div class="card maxw-680"><h3>'`), 'settings card uses maxw-680');
    assert.ok(APP_SRC.includes(`class="hidden" onchange="onBackupFileChosen(this)"`), 'backup file input uses .hidden');
    assert.doesNotMatch(APP_SRC, /style="font-size:13px;line-height:1\.7/, 'no inline sync-lines style survives');
    assert.doesNotMatch(APP_SRC, /style="margin-top:16px"/, 'no inline mt-16 style survives');
    assert.doesNotMatch(APP_SRC, /style="max-width:680px"/, 'no inline maxw-680 style survives');
    assert.equal((APP_SRC.match(/style="/g) || []).length, 18, 'app.js inline styles: 24 -> 18 (6 moved to classes)');
    assert.equal((AI_SRC.match(/style="/g) || []).length, 0, 'ai-center.js has no inline styles left');
    // The load-bearing inline handlers are untouched: v184 app.js had
    // 81 onclick=" occurrences; v185 has 82 (Q-7 added Sync now).
    // (The "~256" figure in the proposal counts other handler spellings
    // across files; the pin that matters is "none removed from app.js".)
    assert.ok((APP_SRC.match(/onclick="/g) || []).length >= 82, 'inline onclick handlers intact (CSP load-bearing)');
    assert.ok(APP_SRC.includes('onclick="sbSyncNow(this)"'), 'Sync-now button wires via inline onclick');
    // v186: the sync chip is gone, so its property-assigned click
    // handler (chip.onclick = sbOpenSyncDetails) is gone with it —
    // no chip assertion here anymore; the Q-7 block pins its absence.
  });
});

describe('v185 version markers', () => {
  test('APP_VERSION, version.json and package.json are all 187', () => {
    const app = createAppContext();
    assert.equal(app.get('APP_VERSION'), 187);
    assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8')).version, 187);
    assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, '187.0.0');
  });
  test('sw.js cache is school-saathi-v187 with ?v=185 assets', () => {
    const SW_SRC = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    assert.match(SW_SRC, /CACHE_NAME = 'school-saathi-v187'/);
    assert.ok(SW_SRC.includes('app.js?v=187'), 'app.js?v=187 missing from sw.js precache');
  });
});

describe('v185 Q-8 — landing "Create a school account" deep-links to signup', () => {
  test('landing CTA points at index.html#signup; "Open the app →" is unchanged', () => {
    const LANDING_SRC = fs.readFileSync(path.join(ROOT, 'landing.html'), 'utf8');
    assert.equal((LANDING_SRC.match(/href="index\.html#signup"/g) || []).length, 1, 'exactly one #signup deep-link (the Create CTA)');
    assert.ok(LANDING_SRC.includes('<a class="btn ghost" href="index.html#signup">Create a school account</a>'));
    assert.equal((LANDING_SRC.match(/href="index\.html">Open the app →<\/a>/g) || []).length, 3, 'all three "Open the app →" links still point at plain index.html');
  });
  test('sbBoot with #signup opens the signup form when no session is active', () => {
    const app = appWithTopbar();
    app.run(`location.hash = '#signup';`);
    app.run('sbBoot()');
    assert.equal(app.run(`__els185['signupForm'].classList.contains('hidden')`), false, 'signup form is shown');
    assert.equal(app.run(`__els185['loginForm'].classList.contains('hidden')`), true, 'login form is hidden');
    assert.equal(app.run(`__els185['tabSignup'].classList.contains('on')`), true, 'signup tab is active');
  });
  test('sbBoot with #signup does nothing when a session is active', () => {
    const app = appWithTopbar();
    loginSchool185(app, true);
    app.run(`sbSyncCycle = function () { return Promise.resolve({ done: false, reason: 'no-session' }); };`);
    app.run(`sbSyncAutoStart = function () {};`);
    app.run(`location.hash = '#signup';`);
    app.run('sbBoot()');
    // (Registry entries only exist for ids the app code looked up, so
    // read them defensively — "absent" also means "never touched".)
    assert.equal(app.run(`(__els185['tabSignup'] && __els185['tabSignup'].classList.contains('on')) || false`), false, 'switchAuth never ran — signup tab not activated');
    assert.equal(app.run(`(__els185['loginForm'] && __els185['loginForm'].classList.contains('hidden')) || false`), false, 'login form was never hidden by boot');
    assert.equal(app.run('state.view'), 'dashboard', 'logged-in user stays in the app');
  });
  test('the hash cannot break the SW navigation cache (source pins)', () => {
    // A URL fragment is never sent to the server and Request.url
    // excludes it, so the SW's navigate branch fetches and caches the
    // fragment-less index.html for both index.html and index.html#signup.
    const SW_SRC = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    assert.match(SW_SRC, /if \(req\.mode === 'navigate'\)/);
    assert.match(SW_SRC, /caches\.match\(req\)/, 'navigation fallback keys on the request, not the hash');
    assert.ok(APP_SRC.includes("history.replaceState(null, '', location.pathname)"), 'boot clears the #signup hash after honouring it');
    assert.ok(APP_SRC.includes("h8 === '#signup'"), 'boot recognises the #signup hash');
  });
});
