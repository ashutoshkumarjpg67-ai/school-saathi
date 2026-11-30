import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppContext } from '../harness.mjs';

test('v181: Unified Command Hub renders Voice + Text Omni Bar and categorized role-filtered action cards', () => {
  const app = createAppContext();
  const out = app.run(`(function () {
    db = seedDB();
    state.role = 'school';
    state.user = { role: 'school', name: 'Admin' };
    aiState.tab = 'overview';
    var schoolOverview = aiCenterPage();

    state.role = 'teacher';
    var teacherOverview = aiCenterPage();

    state.role = 'parent';
    var parentOverview = aiCenterPage();

    return { schoolOverview: schoolOverview, teacherOverview: teacherOverview, parentOverview: parentOverview };
  })()`);

  // School admin gets Voice + Text Omni Bar and all 4 organized categories
  assert.match(out.schoolOverview, /id="aiOmniInput"/);
  assert.match(out.schoolOverview, /aiToggleVoice\('aiOmniInput'\)/);
  assert.match(out.schoolOverview, /aiToggleVoiceLang\(\)/);
  assert.match(out.schoolOverview, /Notices &amp; Circulars/);
  assert.match(out.schoolOverview, /Teaching &amp; Exams/);
  assert.match(out.schoolOverview, /Fees &amp; Finance/);
  assert.match(out.schoolOverview, /Principal &amp; Admin/);

  // Teacher sees Teaching & Exams, NOT Fees & Finance
  assert.match(out.teacherOverview, /Teaching &amp; Exams/);
  assert.doesNotMatch(out.teacherOverview, /Fees &amp; Finance/);

  // Parent does NOT see admin/finance categories
  assert.doesNotMatch(out.parentOverview, /Fees &amp; Finance/);
  assert.doesNotMatch(out.parentOverview, /Notices &amp; Circulars/);
});

test('v181: AI Chat renders Voice controls, Read-Aloud Listen & Copy buttons, and toggles voice language cleanly', () => {
  const app = createAppContext();
  const out = app.run(`(function () {
    db = seedDB();
    state.role = 'school';
    state.lang = 'hi';
    aiState.tab = 'chat';
    aiState.voiceLangSet = false;
    var lang1 = aiGetVoiceLang();
    aiToggleVoiceLang();
    var lang2 = aiGetVoiceLang();
    aiState.messages = [
      { sender: 'user', agent: 'auto', content: 'नमस्ते' },
      { sender: 'assistant', agent: 'principal', content: 'आज का सारांश तैयार है।' }
    ];
    var chatHtml = aiCenterPage();
    return { lang1: lang1, lang2: lang2, chatHtml: chatHtml };
  })()`);

  assert.equal(out.lang1, 'hi-IN');
  assert.equal(out.lang2, 'en-IN');
  assert.match(out.chatHtml, /aiToggleVoice\('aiChatInput'\)/);
  assert.match(out.chatHtml, /aiSpeakMsg\(1\)/);
  assert.match(out.chatHtml, /aiCopyMsg\(1\)/);
  assert.match(out.chatHtml, /aiToggleAutoSpeak\(\)/);
});
