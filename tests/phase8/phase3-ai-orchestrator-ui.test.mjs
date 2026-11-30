import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppContext } from '../harness.mjs';

test('Phase 3: 8-Agent Orchestrator routes EN/HI intents and strictly enforces role permissions', async () => {
  const orch = await import(new URL('../../supabase/functions/_shared/orchestrator.ts', import.meta.url));
  assert.equal(Object.keys(orch.AGENTS).length, 8);

  // Hindi finance intent for school admin -> finance agent
  const rFin = orch.resolveAgentForRequest('कक्षा 8 की बकाया फीस और रिमाइंडर बताओ', 'school', 'auto');
  assert.equal(rFin.agent.id, 'finance');
  assert.equal(rFin.routedBy, 'intent');

  // Teacher MCQ intent -> teacher agent
  const rTch = orch.resolveAgentForRequest('Create 10 Bihar Board Science MCQ questions', 'teacher', 'auto');
  assert.equal(rTch.agent.id, 'teacher');

  // Notice intent -> operations agent
  const rOps = orch.resolveAgentForRequest('कल ठंड की छुट्टी का औपचारिक नोटिस लिखो', 'school', 'auto');
  assert.equal(rOps.agent.id, 'operations');

  // Strict role isolation: parent CANNOT invoke finance or principal agent
  assert.equal(orch.resolveAgentForRequest('Show all school fees', 'parent', 'finance'), null);
  assert.equal(orch.resolveAgentForRequest('Give principal briefing', 'parent', 'principal'), null);
  const rPar = orch.resolveAgentForRequest('मेरे बच्चे की फीस कितनी बाकी है?', 'parent', 'auto');
  assert.equal(rPar.agent.id, 'parent');
});

test('Phase 3: AI Command Center UI renders all 9 screens cleanly and escapes XSS in AI output', () => {
  const app = createAppContext();
  const safe = app.run(`aiRenderSafeMd('**Hello** <img src=x onerror=alert(1)>')`);
  assert.match(safe, /<b>Hello<\/b>/);
  assert.doesNotMatch(safe, /<img/);

  const res = app.run(`(function () {
    db = seedDB();
    state.role = 'school';
    state.user = { role: 'school', name: 'Admin' };
    var tabs = ['overview','chat','agents','insights','tasks','approvals','knowledge','history','settings'];
    var out = {};
    tabs.forEach(function (tb) {
      aiState.tab = tb;
      out[tb] = aiCenterPage();
    });
    return out;
  })()`);
  assert.match(res.overview, /AI Command Center/);
  assert.match(res.chat, /aiChatInput/);
  assert.match(res.agents, /Principal AI/);
  assert.match(res.agents, /Operations AI/);
  assert.match(res.insights, /Live School Insights/);
  assert.match(res.approvals, /Pending Approvals/);
  assert.match(res.knowledge, /Knowledge Base/);
  assert.match(res.settings, /PII Redaction/);
});
