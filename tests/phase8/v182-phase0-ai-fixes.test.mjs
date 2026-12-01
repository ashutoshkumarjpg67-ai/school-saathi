import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAppContext } from '../harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

// v182 Phase 0 — 12 AI defects re-verified against v181 code and fixed.
// Defects already fixed in v180/v181 (#1 crash, #9 history, #11 server-side
// school name, #12 counters) are covered by regression assertions here too.

test('v182 Phase 0: IST date anchor — 01:35 IST on 1 Dec 2026 is Tuesday 2026-12-01, not UTC Monday 30 Nov', async () => {
  const orch = await import(new URL('../../supabase/functions/_shared/orchestrator.ts', import.meta.url));
  // 1 Dec 2026 01:35 IST == 30 Nov 2026 20:05 UTC (the exact moment defect #3 was observed)
  const ist = orch.istToday(new Date('2026-11-30T20:05:00Z'));
  assert.equal(ist.iso, '2026-12-01');
  assert.equal(ist.weekday, 'Tuesday');
  assert.equal(ist.session, '2026–27');
  const sys = orch.buildAgentSystemInstruction(orch.AGENTS.principal, 'Don Basco Public School', 'school', 'en', '{}');
  assert.match(sys, /School: Don Basco Public School/);
  assert.match(sys, /TODAY \(India, IST/);
  // Date value itself is asserted deterministically above via istToday(fixedDate)
  // — buildAgentSystemInstruction anchors on the real clock at call time.
  assert.doesNotMatch(sys, /Don Bosco/);
});

test('v182 Phase 0: Teacher agent enforces exactly-one-correct MCQ + answer key (defect #4)', async () => {
  const orch = await import(new URL('../../supabase/functions/_shared/orchestrator.ts', import.meta.url));
  const tp = orch.AGENTS.teacher.systemPrompt;
  assert.match(tp, /EXACTLY ONE correct option/);
  assert.match(tp, /ANSWER KEY/);
});

test('v182 Phase 0: Parent AI is parent-only — admin can no longer select it (defect #7)', async () => {
  const orch = await import(new URL('../../supabase/functions/_shared/orchestrator.ts', import.meta.url));
  assert.deepEqual(orch.AGENTS.parent.allowedRoles, ['parent']);
  assert.equal(orch.resolveAgentForRequest('my child attendance', 'school', 'parent'), null);
  assert.equal(orch.resolveAgentForRequest('my child attendance', 'principal', 'parent'), null);
  const rPar = orch.resolveAgentForRequest('mere bachche ki fees kitni baki hai?', 'parent', 'auto');
  assert.equal(rPar.agent.id, 'parent');

  const app = createAppContext();
  const allowed = app.run(`(function () {
    state.role = 'school';
    return aiAllowedAgents().map(function (a) { return a.id; });
  })()`);
  assert.ok(!allowed.includes('parent'), 'school admin must not see Parent AI');
  const parentAllowed = app.run(`(function () {
    state.role = 'parent';
    return aiAllowedAgents().map(function (a) { return a.id; });
  })()`);
  assert.deepEqual([...parentAllowed], ['parent']);
});

test('v182 Phase 0: extractProposedAction parses draft_fee_reminder blocks (defect #8)', async () => {
  const tools = await import(new URL('../../supabase/functions/_shared/tools.ts', import.meta.url));
  const out = tools.extractProposedAction(
    'Here is your reminder draft.\n[PROPOSE_ACTION]{"action_type":"draft_fee_reminder","preview_summary":"Fee reminder draft","payload":{"body":"Please pay Rs 500."}}[/PROPOSE_ACTION]'
  );
  assert.equal(out.proposal.action_type, 'draft_fee_reminder');
  assert.equal(out.proposal.target_table, 'none');
  assert.doesNotMatch(out.cleanText, /PROPOSE_ACTION/);
});

test('v182 Phase 0: Gemini default is Flash-Lite (not deprecated 2.5-flash), 2048 default tokens, finishReason captured', () => {
  const src = fs.readFileSync(path.join(ROOT, 'supabase/functions/_shared/gemini.ts'), 'utf8');
  assert.match(src, /const DEFAULT_MODEL = 'gemini-3\.1-flash-lite-preview'/);
  assert.match(src, /maxOutputTokens: opts\.maxOutputTokens \?\? 2048/);
  assert.match(src, /finishReason/);
  assert.match(src, /COST_IN_PER_TOKEN = 0\.10 \/ 1_000_000/);
  const chatSrc = fs.readFileSync(path.join(ROOT, 'supabase/functions/ai-chat/index.ts'), 'utf8');
  assert.match(chatSrc, /maxTokens = agent === 'teacher' \? 4096 : 2048/);
  assert.match(chatSrc, /finishReason === 'MAX_TOKENS'/);
  assert.match(chatSrc, /draft_fee_reminder/);
  assert.match(chatSrc, /istToday\(\)\.iso/);
});

test('v182 Phase 0: Markdown renderer handles tables, numbered lists, links, code, quotes — and still escapes XSS (defect #6)', () => {
  const app = createAppContext();
  const safe = app.run(`aiRenderSafeMd('**Hello** <img src=x onerror=alert(1)>')`);
  assert.match(safe, /<b>Hello<\/b>/);
  assert.doesNotMatch(safe, /<img/);
  const rich = app.run(`aiRenderSafeMd('| Name | Fee |\\n|---|---|\\n| Ram | 500 |\\n\\n1. First step\\n2. Second step\\n\\nSee [guide](https://example.com/a) and \`code\`.\\n\\n> Note this')`);
  assert.match(rich, /<table class="ai-md-table">/);
  assert.match(rich, /<th>Name<\/th>/);
  assert.match(rich, /<td>500<\/td>/);
  assert.match(rich, /<ol><li>First step<\/li><li>Second step<\/li><\/ol>/);
  assert.match(rich, /<a href="https:\/\/example\.com\/a" target="_blank"/);
  assert.match(rich, /<code>code<\/code>/);
  assert.match(rich, /<blockquote>Note this<\/blockquote>/);
});

test('v182 Phase 0: AI Command Center has exactly 4 tabs; Insights/Tasks/History/Knowledge fold into them (UX)', () => {
  const app = createAppContext();
  const out = app.run(`(function () {
    db = seedDB();
    state.role = 'school';
    state.user = { role: 'school', name: 'Admin' };
    aiState.tab = 'overview';
    var chat = aiCenterPage();
    aiState.tab = 'approvals';
    aiState.tasks = [{ title: 'Follow up fees', status: 'open' }];
    var appr = aiCenterPage();
    aiState.tab = 'agents';
    var agents = aiCenterPage();
    aiState.tab = 'settings';
    aiState.usage = { monthCount: 3, cap: 500, estCostUsd: 0.001, model: 'gemini-3.1-flash-lite-preview', keyConfigured: true, lastLatencyMs: 1240, avgLatencyMs: 980 };
    aiState.docs = [{ id: 'd1', title: 'Fee Policy', category: 'fees', access_level: 'staff' }];
    aiState.history = [{ id: 'c1', title: 'Give today\\'s school summary', active_agent: 'principal', updated_at: '2026-12-01T10:00:00Z' }];
    var settings = aiCenterPage();
    aiState.tab = 'chat';
    var chat2 = aiCenterPage();
    return { chat: chat, appr: appr, agents: agents, settings: settings, chat2: chat2 };
  })()`);
  // Exactly 4 tabs, delegated (data-ai-tab), no legacy tab buttons
  for (const key of ['chat', 'appr', 'agents', 'settings']) {
    assert.match(out[key], /data-ai-tab="chat"/);
    assert.match(out[key], /data-ai-tab="approvals"/);
    assert.match(out[key], /data-ai-tab="agents"/);
    assert.match(out[key], /data-ai-tab="settings"/);
    assert.doesNotMatch(out[key], /data-ai-tab="(overview|insights|tasks|knowledge|history)"/);
  }
  // Chat tab: omni + quick prompts + chat box + insights cards + history inside
  assert.match(out.chat, /id="aiOmniInput"/);
  assert.match(out.chat, /id="aiChatInput"/);
  assert.match(out.chat, /Live School Insights/);
  assert.match(out.chat, /Fee Collection Rate/);
  assert.match(out.chat2, /Previous Conversations/);
  assert.match(out.chat2, /Give today&#39;s school summary/);
  // Approvals tab folds AI Tasks in
  assert.match(out.appr, /Pending Approvals/);
  assert.match(out.appr, /AI Tasks/);
  assert.match(out.appr, /Follow up fees/);
  // Agents tab unchanged
  assert.match(out.agents, /Principal AI/);
  assert.match(out.agents, /Operations AI/);
  // Settings tab: usage with model + key status + latency, and Knowledge Base
  assert.match(out.settings, /gemini-3\.1-flash-lite-preview/);
  assert.match(out.settings, /Configured/);
  assert.match(out.settings, /1240 ms/);
  assert.match(out.settings, /980 ms/);
  assert.match(out.settings, /Knowledge Base/);
  assert.match(out.settings, /Fee Policy/);
  // Legacy tab names still resolve (direct assignment, as old callers do)
  assert.match(out.chat, /aiCenterRoot/);
});
