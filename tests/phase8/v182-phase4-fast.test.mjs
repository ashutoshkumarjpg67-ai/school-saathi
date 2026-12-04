import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAppContext } from '../harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

// v182 Phase 4 — Voice polish + fast response:
// lazy-loaded AI module (zero boot delay), voice debounce, version markers
// in sync, latency visible in Settings (Phase 0, re-asserted here).

test('v182 Phase 4: AI module is lazy-loaded — index.html has NO ai-center.js script tag; loader exists in app.js', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /ai-center\.js/);
  const appJs = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert.match(appJs, /function aiLoadModule\(\)/);
  assert.match(appJs, /function aiRetryModule\(\)/);
  assert.match(appJs, /js\/modules\/ai-center\.js\?v=' \+ APP_VERSION/);
  assert.match(appJs, /state\.view === 'ai' && typeof aiCenterPage === 'undefined'/);
  assert.match(appJs, /_aiModuleState/);
  assert.match(appJs, /onerror/);
  // Service worker still precaches it in the background (offline-ready),
  // so the first AI open is instant from cache — it is just not on the
  // critical boot path any more.
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.match(sw, /js\/modules\/ai-center\.js\?v=202/);
});

test('v182 Phase 4: voice mic toggle is debounced (400 ms) and auto-submit stays guarded', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js/modules/ai-center.js'), 'utf8');
  assert.match(src, /_aiVoiceLastToggle/);
  assert.match(src, /_now - _aiVoiceLastToggle < 400/);
  assert.match(src, /aiState\.sending/);
});

test('v182 Phase 4: version markers are in sync at 202 (mirrors scripts/check-version.mjs)', () => {
  const truth = JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8')).version;
  assert.equal(truth, 202);
  const appJs = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert.match(appJs, /var APP_VERSION = 202;/);
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const htmlVs = [...html.matchAll(/\?v=(\d+)/g)].map((m) => Number(m[1]));
  assert.ok(htmlVs.length >= 3, 'index.html ?v= count');
  for (const v of htmlVs) assert.equal(v, 202);
  assert.match(html, />v202<br>/);
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.match(sw, /CACHE_NAME = 'school-saathi-v202'/);
  const swVs = [...sw.matchAll(/\?v=(\d+)/g)].map((m) => Number(m[1]));
  assert.ok(swVs.length >= 3, 'sw.js ?v= count');
  for (const v of swVs) assert.equal(v, 202);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(Number(String(pkg.version).split('.')[0]), 202);
});

test('v182 Phase 4: AI view renders via aiCenterPage (harness preloads the module, so the lazy-load guard passes through)', () => {
  const app = createAppContext();
  const out = app.run(`(function () {
    db = seedDB();
    state.role = 'school';
    state.view = 'ai';
    // renderPage() itself calls animateDonuts on the fake harness DOM, so
    // assert the page function directly; the lazy-load guard is covered by
    // the fs asserts in the first test of this file.
    var html = aiCenterPage();
    return { hasRoot: html.indexOf('aiCenterRoot') !== -1, hasChatTab: html.indexOf('Chat') !== -1 };
  })()`);
  assert.equal(out.hasRoot, true);
  assert.equal(out.hasChatTab, true);
});

test('v182 Phase 4: Settings usage card shows model + key status + last/avg latency', () => {
  const app = createAppContext();
  const out = app.run(`(function () {
    db = seedDB();
    state.role = 'school';
    aiState.tab = 'settings';
    aiState.usage = { monthCount: 12, cap: 500, estCostUsd: 0.001, model: 'gemini-3.1-flash-lite-preview', keyConfigured: true, lastLatencyMs: 1840, avgLatencyMs: 1620 };
    var html = aiCenterPage();
    return { html: html };
  })()`);
  assert.match(out.html, /gemini-3\.1-flash-lite-preview/);
  assert.match(out.html, /1\.8s|1840/);
  assert.match(out.html, /1\.6s|1620/);
});
