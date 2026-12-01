import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAppContext } from '../harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('v180: sbSignOut uses scope=local so logging out on one device never kills sessions on other devices', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert.match(appJs, /\/auth\/v1\/logout\?scope=local/);
});

test('v180: Orchestrator instructs Gemini on [PROPOSE_ACTION] staging and respects bilingual prompts', async () => {
  const orch = await import(new URL('../../supabase/functions/_shared/orchestrator.ts', import.meta.url));
  const opsSys = orch.buildAgentSystemInstruction(orch.AGENTS.operations, 'Don Basco Public School', 'school', 'en', '{}');
  assert.match(opsSys, /\[PROPOSE_ACTION\]/);
  assert.match(opsSys, /create_notice/);
  assert.match(opsSys, /Hindi & English \(bilingual\)/);

  // Parent role must NEVER receive write-staging instructions
  const parSys = orch.buildAgentSystemInstruction(orch.AGENTS.parent, 'Don Basco Public School', 'parent', 'hi', '{}');
  assert.doesNotMatch(parSys, /\[PROPOSE_ACTION\]/);
});

test('v180: AI Command Center Quick Prompts avoid apostrophe onclick syntax errors and render inline approval cards', () => {
  const app = createAppContext();
  const res = app.run(`(function () {
    db = seedDB();
    state.role = 'school';
    state.user = { role: 'school', name: 'Admin' };
    aiState.tab = 'overview';
    var ov = aiCenterPage();

    aiState.tab = 'chat';
    aiState.messages = [
      { sender: 'user', agent: 'operations', content: 'Draft winter holiday notice' },
      { sender: 'assistant', agent: 'operations', content: 'Winter Holiday Notice Draft', stagedApproval: { id: 'ap-99', action_type: 'create_notice', preview_summary: 'Publish notice: Winter Holiday', status: 'pending' } }
    ];
    var ch = aiCenterPage();

    // Verify teacher without cloud token never leaks a leftover school JWT
    state.role = 'teacher';
    state.cloudTeacherToken = null;
    return aiBuildAuthHeaders(false).then(function (hdrs) {
      return { ov: ov, ch: ch, teacherHasBearer: !!hdrs['Authorization'] };
    });
  })()`);
  return res.then((out) => {
    // v182: quick-prompt chips use data-ai-qp + container event delegation —
    // no inline onclick carrying prompt text at all (apostrophe crash class gone).
    assert.match(out.ov, /data-ai-qp="0"/);
    assert.match(out.ov, /onclick="aiQuickChipsClick\(event\)"/);
    assert.doesNotMatch(out.ov, /aiQuickPrompt\('/);
    assert.doesNotMatch(out.ov, /onclick="aiQuickPrompt\('Give today&#39;s/);
    assert.match(out.ch, /aiDecideApproval\('ap-99','approve'\)/);
    assert.equal(out.teacherHasBearer, false, 'teacher role must never fall through to school admin Bearer token');
  });
});

test('v180: RAG uses gemini-embedding-001 (768d) and ai-chat injects tenant-scoped knowledge base excerpts', () => {
  const ragSrc = fs.readFileSync(path.join(ROOT, 'supabase/functions/_shared/rag.ts'), 'utf8');
  const chatSrc = fs.readFileSync(path.join(ROOT, 'supabase/functions/ai-chat/index.ts'), 'utf8');
  assert.match(ragSrc, /gemini-embedding-001/);
  assert.match(ragSrc, /outputDimensionality\s*=\s*768/);
  assert.match(chatSrc, /ss_ai_search_chunks/);
  assert.match(chatSrc, /SCHOOL KNOWLEDGE BASE EXCERPTS/);
});
