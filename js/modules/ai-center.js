/* School Saathi — Enterprise AI Command Center UI (v180)
   Navy-Blue (#2B2D7B) & Gold (#F59E0B) responsive, bilingual (EN/HI), zero-fake-stats AI dashboard.
   All AI responses are HTML-escaped via esc() before rendering (zero raw HTML injection). */

var AI_AGENTS_META = [
  { id: 'principal',  ic: '🏛️', en: 'Principal AI',  hi: 'प्रिंसिपल AI',  descEn: 'Daily briefing, school overview, attendance & fee highlights', descHi: 'दैनिक ब्रीफिंग, स्कूल सारांश, उपस्थिति व फीस अपडेट', roles: ['school','principal'] },
  { id: 'teacher',    ic: '👩‍🏫', en: 'Teacher AI',    hi: 'टीचर AI',      descEn: 'Lesson plans, Bihar Board MCQs, question papers & report remarks', descHi: 'पाठ योजना, बिहार बोर्ड MCQ, प्रश्न-पत्र व रिपोर्ट रिमार्क', roles: ['school','principal','teacher'] },
  { id: 'academic',   ic: '📊', en: 'Academic AI',   hi: 'अकादमिक AI',   descEn: 'Subject-wise analysis, learning gaps & progress insights', descHi: 'विषयवार विश्लेषण, कमज़ोर विषय व प्रगति रिपोर्ट', roles: ['school','principal','teacher'] },
  { id: 'finance',    ic: '💰', en: 'Finance AI',    hi: 'फाइनेंस AI',    descEn: 'Fee collection summary, pending dues & reminder drafts', descHi: 'फीस वसूली सारांश, बकाया सूची व रिमाइंडर ड्राफ्ट', roles: ['school','principal','accountant'] },
  { id: 'parent',     ic: '👨‍👩‍👧', en: 'Parent AI',     hi: 'पेरेंट AI',     descEn: 'Authorized child attendance, homework, results & fees only', descHi: 'सिर्फ़ अपने बच्चे की उपस्थिति, होमवर्क, रिज़ल्ट व फीस', roles: ['parent','school'] },
  { id: 'admission',  ic: '📋', en: 'Admission AI',  hi: 'एडमिशन AI',    descEn: 'Enquiry replies, document checklist & follow-up drafts', descHi: 'एडमिशन पूछताछ, दस्तावेज़ सूची व फॉलो-अप ड्राफ्ट', roles: ['school','principal','staff'] },
  { id: 'timetable',  ic: '🗓️', en: 'Timetable AI',  hi: 'टाइमटेबल AI',  descEn: 'Schedule builder, free slots & conflict detection', descHi: 'समय-सारणी, खाली पीरियड व टकराव जांच', roles: ['school','principal','teacher'] },
  { id: 'operations', ic: '📢', en: 'Operations AI', hi: 'ऑपरेशंस AI',   descEn: 'Formal school notices, holiday circulars & admin tasks', descHi: 'औपचारिक स्कूल नोटिस, छुट्टी सूचना व दफ़्तरी कार्य', roles: ['school','principal','accountant','staff'] }
];

var AI_QUICK_PROMPTS = [
  { ag: 'principal',  en: 'Give today\'s school summary in Hindi and English', hi: 'आज का स्कूल सारांश हिंदी और अंग्रेज़ी में बताओ' },
  { ag: 'teacher',    en: 'Create 10 Bihar Board Class 8 Science MCQs',        hi: 'कक्षा 8 विज्ञान के 10 बिहार बोर्ड MCQ बनाओ' },
  { ag: 'finance',    en: 'Draft a polite Hindi fee reminder message',         hi: 'बकाया फीस के लिए विनम्र हिंदी रिमाइंडर लिखो' },
  { ag: 'operations', en: 'Draft a winter holiday notice in Hindi and English',hi: 'शीतकालीन अवकाश का औपचारिक नोटिस हिंदी और अंग्रेज़ी में लिखो' }
];

var aiState = {
  tab: 'overview',
  agent: 'auto',
  conversationId: '',
  sending: false,
  loadedKey: '',
  loadingDash: false,
  messages: [],
  tasks: [],
  approvals: [],
  docs: [],
  history: [],
  usage: { monthCount: 0, cap: 500, estCostUsd: 0 }
};

function aiAllowedAgents() {
  var r = (typeof state !== 'undefined' && state.role) || '';
  return AI_AGENTS_META.filter(function (a) { return a.roles.indexOf(r) !== -1; });
}

function aiRenderSafeMd(text) {
  // Strictly escape HTML first, then apply minimal safe formatting (**bold**, ### headings, bullets, newlines)
  var safe = esc(String(text || ''));
  safe = safe.replace(/^#{1,3}\s+(.+)$/gm, '<b>$1</b>');
  safe = safe.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  safe = safe.replace(/^[*-•]\s+(.+)$/gm, '<li>$1</li>');
  safe = safe.replace(/(<li>[\s\S]*?<\/li>)/g, '<ul>$1</ul>').replace(/<\/ul>\s*<ul>/g, '');
  return safe.replace(/\n/g, '<br>');
}

function aiScrollChatBottom(focusInput) {
  setTimeout(function () {
    try {
      var box = document.querySelector && document.querySelector('.ai-chat-box');
      if (box) box.scrollTop = box.scrollHeight;
      if (focusInput) {
        var inp = $('aiChatInput');
        if (inp && !inp.disabled) inp.focus();
      }
    } catch (e) {}
  }, 30);
}

function aiSetTab(tab) {
  aiState.tab = tab;
  if (typeof renderPage === 'function') renderPage();
  if (tab === 'chat') aiScrollChatBottom(true);
}

function aiNewChat() {
  aiState.conversationId = '';
  aiState.messages = [];
  aiState.tab = 'chat';
  if (typeof renderPage === 'function') renderPage();
  aiScrollChatBottom(true);
}

function aiPickAgent(agentId) {
  aiState.agent = agentId || 'auto';
  aiState.tab = 'chat';
  if (typeof renderPage === 'function') renderPage();
  aiScrollChatBottom(true);
}

function aiQuickPrompt(promptText, agentId) {
  if (agentId) aiState.agent = agentId;
  aiState.tab = 'chat';
  if (typeof renderPage === 'function') renderPage();
  var inp = $('aiChatInput');
  if (inp) {
    inp.value = promptText;
    aiSendChat(null);
  }
}

function aiQuickPromptIdx(idx) {
  var q = AI_QUICK_PROMPTS[idx];
  if (!q) return;
  var hi = typeof state !== 'undefined' && state.lang === 'hi';
  aiQuickPrompt(hi ? q.hi : q.en, q.ag);
}

function aiForceRefreshSchoolToken() {
  if (typeof sbLoadSession !== 'function' || typeof sbRefresh !== 'function' || typeof sbStoreSession !== 'function') {
    return Promise.resolve(null);
  }
  var s = sbLoadSession();
  if (!s || !s.refresh_token) return Promise.resolve(null);
  return sbRefresh(s.refresh_token).then(function (r) {
    if (r && r.ok && r.data && r.data.access_token) {
      var saved = sbStoreSession(r.data);
      return saved ? saved.access_token : r.data.access_token;
    }
    if (r && (r.status === 400 || r.status === 401 || r.status === 403)) {
      if (typeof sbClearSession === 'function') sbClearSession();
    }
    return null;
  }).catch(function () { return null; });
}

function aiBuildAuthHeaders(forceRefresh) {
  var hdrs = { 'Content-Type': 'application/json' };
  if (typeof SB_ANON_KEY !== 'undefined' && SB_ANON_KEY) hdrs['apikey'] = SB_ANON_KEY;
  var role = (typeof state !== 'undefined' && state && state.role) || '';

  if (role === 'teacher') {
    if (state.cloudTeacherToken) {
      hdrs['X-SS-Session-Token'] = state.cloudTeacherToken;
      hdrs['X-SS-Role'] = 'teacher';
    }
    return Promise.resolve(hdrs);
  }
  if (role === 'staff' || role === 'principal' || role === 'accountant') {
    if (state.cloudStaffToken) {
      hdrs['X-SS-Session-Token'] = state.cloudStaffToken;
      hdrs['X-SS-Role'] = role;
    }
    return Promise.resolve(hdrs);
  }
  if (role === 'parent') {
    if (state.cloudParentToken) {
      hdrs['X-SS-Session-Token'] = state.cloudParentToken;
      hdrs['X-SS-Role'] = 'parent';
    }
    return Promise.resolve(hdrs);
  }
  if (role === 'school' || role === 'superadmin') {
    var tokPromise = forceRefresh
      ? aiForceRefreshSchoolToken()
      : (typeof sbGetValidToken === 'function' ? sbGetValidToken() : Promise.resolve(null));
    return tokPromise.then(function (tok) {
      if (tok) hdrs['Authorization'] = 'Bearer ' + tok;
      return hdrs;
    }).catch(function () { return hdrs; });
  }
  return Promise.resolve(hdrs);
}

function aiHasAuthToken(hdrs) {
  return !!(hdrs && (hdrs['Authorization'] || hdrs['X-SS-Session-Token']));
}

function aiFetchJsonWithRetry(url, method, bodyObj) {
  return aiBuildAuthHeaders(false).then(function (hdrs) {
    if (!aiHasAuthToken(hdrs)) {
      return { ok: false, status: 401, data: { error: 'no_active_cloud_session' } };
    }
    var init = { method: method || 'GET', headers: hdrs };
    if (bodyObj !== undefined) init.body = JSON.stringify(bodyObj);
    return fetch(url, init).then(function (res) {
      if (res.status === 401 && (state.role === 'school' || state.role === 'superadmin')) {
        return aiBuildAuthHeaders(true).then(function (hdrs2) {
          if (!aiHasAuthToken(hdrs2)) {
            return { ok: false, status: 401, data: { error: 'session_expired_relogin' } };
          }
          var init2 = { method: method || 'GET', headers: hdrs2 };
          if (bodyObj !== undefined) init2.body = JSON.stringify(bodyObj);
          return fetch(url, init2).then(function (res2) {
            return res2.json().catch(function () { return {}; }).then(function (d2) {
              if (res2.status === 401) d2 = { error: 'session_expired_relogin' };
              return { ok: res2.ok, status: res2.status, data: d2 };
            });
          });
        });
      }
      return res.json().catch(function () { return {}; }).then(function (d) {
        if (res.status === 401) d = { error: 'session_expired_relogin' };
        return { ok: res.ok, status: res.status, data: d };
      });
    });
  });
}

function aiFriendlyError(errCode) {
  var hi = typeof state !== 'undefined' && state.lang === 'hi';
  if (errCode === 'session_expired_relogin' || errCode === 'unauthorized') {
    return hi
      ? 'आपका लॉगिन सेशन समाप्त हो गया है (या किसी दूसरे डिवाइस से लॉगआउट हुआ है)। कृपया एक बार फिर से लॉगिन करें।'
      : 'Your login session has expired (or was signed out from another device). Please sign in again.';
  }
  if (errCode === 'no_active_cloud_session') {
    return hi
      ? 'लाइव AI इस्तेमाल करने के लिए कृपया ऑनलाइन क्लाउड अकाउंट (स्कूल कोड / ईमेल) से लॉगिन करें।'
      : 'Please sign in with an online cloud-connected account to use live AI features.';
  }
  if (errCode === 'gemini_api_key_not_configured') {
    return hi
      ? 'AI गेटवे अभी सेटअप में है — एडमिन को Supabase Secrets में सर्वर AI कुंजी जोड़नी होगी।'
      : 'AI Gateway is ready, but the server AI key is not configured in Supabase Secrets yet.';
  }
  if (errCode === 'prompt_rejected_security') {
    return hi ? 'सुरक्षा नीति के कारण यह अनुरोध अस्वीकार किया गया।' : 'Request blocked by security policy.';
  }
  if (errCode === 'rate_limit_exceeded') {
    return hi ? 'कृपया 1 मिनट बाद पुनः प्रयास करें (रेट लिमिट)।' : 'Rate limit reached — please wait 1 minute and retry.';
  }
  if (errCode === 'monthly_school_cap_reached') {
    return hi ? 'इस महीने की AI सीमा (500 अनुरोध) पूरी हो गई है।' : 'Monthly school AI quota (500 requests) reached.';
  }
  return hi
    ? 'AI सेवा में अस्थायी समस्या आई (' + errCode + ')। कृपया कुछ सेकंड बाद पुनः प्रयास करें।'
    : 'Temporary AI service issue (' + errCode + '). Please try again in a few seconds.';
}

function aiSendChat(e) {
  if (e && e.preventDefault) e.preventDefault();
  if (aiState.sending) return false;
  var inp = $('aiChatInput');
  var msg = inp ? inp.value.trim() : '';
  if (!msg) return false;
  aiState.messages.push({ sender: 'user', agent: aiState.agent, content: msg, at: new Date().toISOString() });
  if (inp) inp.value = '';
  aiState.sending = true;
  if (typeof renderPage === 'function') renderPage();
  aiScrollChatBottom(false);

  var baseUrl = (typeof SB_URL !== 'undefined' && SB_URL) ? SB_URL.replace(/\/+$/, '') : '';
  if (!baseUrl) {
    aiState.sending = false;
    aiState.messages.push({ sender: 'assistant', agent: 'system', content: 'AI Gateway requires an online Supabase connection.' });
    if (typeof renderPage === 'function') renderPage();
    return false;
  }

  aiFetchJsonWithRetry(baseUrl + '/functions/v1/ai-chat', 'POST', {
    message: msg,
    agent: aiState.agent,
    conversationId: aiState.conversationId || undefined,
    lang: (typeof state !== 'undefined' && state.lang === 'hi') ? 'hi' : 'en'
  }).then(function (r) {
    aiState.sending = false;
    if (r.ok && r.data && r.data.ok) {
      if (r.data.conversationId) aiState.conversationId = r.data.conversationId;
      aiState.usage.monthCount = (aiState.usage.monthCount || 0) + 1;
      if (r.data.stagedApproval) {
        aiState.approvals = [r.data.stagedApproval].concat((aiState.approvals || []).filter(function (x) { return x.id !== r.data.stagedApproval.id; }));
      }
      aiState.messages.push({
        sender: 'assistant',
        agent: r.data.agent || aiState.agent,
        content: r.data.reply || '',
        stagedApproval: r.data.stagedApproval || null
      });
    } else {
      var errCode = (r.data && r.data.error) || ('HTTP ' + r.status);
      var needRelogin = (errCode === 'session_expired_relogin' || errCode === 'unauthorized' || errCode === 'no_active_cloud_session');
      aiState.messages.push({
        sender: 'assistant',
        agent: 'system',
        content: aiFriendlyError(errCode),
        reloginBtn: needRelogin
      });
    }
    if (typeof renderPage === 'function') renderPage();
    aiScrollChatBottom(true);
  }).catch(function () {
    aiState.sending = false;
    var hi = typeof state !== 'undefined' && state.lang === 'hi';
    aiState.messages.push({
      sender: 'assistant',
      agent: 'system',
      content: hi ? 'नेटवर्क त्रुटि — कृपया इंटरनेट कनेक्शन जांचें।' : 'Network error — please check your internet connection.'
    });
    if (typeof renderPage === 'function') renderPage();
    aiScrollChatBottom(true);
  });
  return false;
}

function aiDecideApproval(approvalId, decision) {
  var baseUrl = (typeof SB_URL !== 'undefined' && SB_URL) ? SB_URL.replace(/\/+$/, '') : '';
  if (!baseUrl || !approvalId) return;
  aiFetchJsonWithRetry(baseUrl + '/functions/v1/ai-approve-action', 'POST', {
    approvalId: approvalId,
    decision: decision
  }).then(function (r) {
    if (r.ok && r.data && r.data.ok) {
      var newStatus = r.data.status;
      aiState.approvals = (aiState.approvals || []).map(function (a) {
        return a.id === approvalId ? Object.assign({}, a, { status: newStatus }) : a;
      });
      aiState.messages = (aiState.messages || []).map(function (m) {
        if (m.stagedApproval && m.stagedApproval.id === approvalId) {
          return Object.assign({}, m, { stagedApproval: Object.assign({}, m.stagedApproval, { status: newStatus }) });
        }
        return m;
      });
      if (typeof sbSyncScheduleFlush === 'function') sbSyncScheduleFlush();
      if (typeof toast === 'function') toast('✓ Action ' + newStatus);
    } else {
      var code = (r.data && r.data.error) || 'failed';
      if (typeof toast === 'function') toast(aiFriendlyError(code));
    }
    if (typeof renderPage === 'function') renderPage();
  }).catch(function () {
    if (typeof toast === 'function') toast('Network error');
  });
}

function aiRefreshDashboard() {
  var baseUrl = (typeof SB_URL !== 'undefined' && SB_URL) ? SB_URL.replace(/\/+$/, '') : '';
  if (!baseUrl || aiState.loadingDash) return;
  aiState.loadingDash = true;
  aiFetchJsonWithRetry(baseUrl + '/functions/v1/ai-usage', 'GET').then(function (r) {
    aiState.loadingDash = false;
    var d = r && r.data;
    if (r.ok && d && d.ok) {
      if (d.usage) aiState.usage = d.usage;
      if (Array.isArray(d.approvals)) aiState.approvals = d.approvals;
      if (Array.isArray(d.tasks)) aiState.tasks = d.tasks;
      if (Array.isArray(d.conversations)) aiState.history = d.conversations;
      if (Array.isArray(d.documents)) aiState.docs = d.documents;
      if (typeof state !== 'undefined' && state.view === 'ai' && typeof renderPage === 'function') renderPage();
    }
  }).catch(function () {
    aiState.loadingDash = false;
  });
}

function aiOpenConversation(convId) {
  var baseUrl = (typeof SB_URL !== 'undefined' && SB_URL) ? SB_URL.replace(/\/+$/, '') : '';
  if (!baseUrl || !convId) return;
  aiFetchJsonWithRetry(baseUrl + '/functions/v1/ai-usage?conversationId=' + encodeURIComponent(convId), 'GET').then(function (r) {
    if (r.ok && r.data && r.data.ok && Array.isArray(r.data.messages)) {
      aiState.conversationId = convId;
      if (r.data.conversation && r.data.conversation.active_agent) aiState.agent = r.data.conversation.active_agent;
      aiState.messages = r.data.messages.map(function (m) {
        return {
          sender: m.sender,
          agent: m.agent_name || 'AI',
          content: m.content || '',
          stagedApproval: (m.structured_json && m.structured_json.stagedApproval) || null
        };
      });
      aiState.tab = 'chat';
      if (typeof renderPage === 'function') renderPage();
      aiScrollChatBottom(true);
    }
  }).catch(function () {});
}

function aiUploadDoc(e) {
  if (e && e.preventDefault) e.preventDefault();
  var baseUrl = (typeof SB_URL !== 'undefined' && SB_URL) ? SB_URL.replace(/\/+$/, '') : '';
  var title = ($('aiDocTitle') && $('aiDocTitle').value || '').trim();
  var cat = ($('aiDocCat') && $('aiDocCat').value) || 'policy';
  var lvl = ($('aiDocLvl') && $('aiDocLvl').value) || 'staff';
  var txt = ($('aiDocText') && $('aiDocText').value || '').trim();
  if (!title || txt.length < 20) { if (typeof toast === 'function') toast('Enter title and at least 20 characters'); return false; }
  if (!baseUrl) { if (typeof toast === 'function') toast('Online Supabase required'); return false; }
  aiFetchJsonWithRetry(baseUrl + '/functions/v1/ai-knowledge-search', 'POST', {
    action: 'upload', title: title, category: cat, access_level: lvl, text: txt
  }).then(function (r) {
    var d = r && r.data;
    if (r.ok && d && d.ok && d.document) {
      aiState.docs.unshift(d.document);
      if ($('aiDocTitle')) $('aiDocTitle').value = '';
      if ($('aiDocText')) $('aiDocText').value = '';
      if (typeof toast === 'function') toast('✓ Document indexed (' + (d.chunksCreated || 0) + ' chunks)');
      if (typeof renderPage === 'function') renderPage();
    } else {
      var code = (d && d.error) || 'error';
      if (typeof toast === 'function') toast('Upload failed: ' + aiFriendlyError(code));
    }
  }).catch(function () { if (typeof toast === 'function') toast('Network error'); });
  return false;
}

function aiDeleteDoc(docId) {
  var baseUrl = (typeof SB_URL !== 'undefined' && SB_URL) ? SB_URL.replace(/\/+$/, '') : '';
  if (!baseUrl || !docId) return;
  aiFetchJsonWithRetry(baseUrl + '/functions/v1/ai-knowledge-search', 'POST', {
    action: 'delete', documentId: docId
  }).then(function (r) {
    if (r.ok && r.data && r.data.ok) {
      aiState.docs = (aiState.docs || []).filter(function (d) { return d.id !== docId; });
      if (typeof toast === 'function') toast('✓ Document deleted');
      if (typeof renderPage === 'function') renderPage();
    }
  }).catch(function () {});
}

function aiEnsureLoaded() {
  try {
    if (typeof fetch !== 'function' || typeof state === 'undefined' || !state) return;
    if (typeof sbIsOnline === 'function' && !sbIsOnline()) return;
    var hasLiveSession = !!((state.sb && state.sb.uid) || state.cloudTeacherToken || state.cloudStaffToken || state.cloudParentToken);
    if (!hasLiveSession) return;
    var key = (state.role || '') + ':' + ((state.user && (state.user.uid || state.user.email)) || '');
    if (!key || aiState.loadedKey === key) return;
    aiState.loadedKey = key;
    aiRefreshDashboard();
  } catch (e) {}
}

function aiRealSchoolMetrics() {
  var stus = (db.students || []).filter(function (s) { return typeof isEnrolledStudent === 'function' ? isEnrolledStudent(s) : (s.status !== 'Cancelled'); });
  var fees = db.feeRecords || [];
  var col = 0, pend = 0;
  fees.forEach(function (f) { if (f.status === 'Collected') col += Number(f.amount) || 0; else pend += Number(f.amount) || 0; });
  var pendAdm = (db.admissionRequests || []).filter(function (a) { return a.status === 'Pending'; }).length;
  var attKeys = Object.keys(db.attendance || {});
  return { students: stus.length, collected: col, pending: pend, pendAdm: pendAdm, attDays: attKeys.length, notices: (db.notices || []).length };
}

function aiRenderStagedApprovalBox(ap, hi) {
  if (!ap || !ap.id) return '';
  var st = ap.status || 'pending';
  var badge = st === 'executed' ? 'green' : (st === 'rejected' || st === 'failed') ? 'red' : st === 'rolled_back' ? 'grey' : 'orange';
  var canAct = (typeof state !== 'undefined' && (state.role === 'school' || state.role === 'principal' || (state.role === 'teacher' && ap.action_type === 'assign_homework')));
  var btns = '';
  if (st === 'pending' && canAct) {
    btns = '<div class="toolbar mt-8">' +
      '<button type="button" class="btn green sm" onclick="aiDecideApproval(\'' + esc(ap.id) + '\',\'approve\')">✓ ' + (hi ? 'अप्रूव और पब्लिश करें' : 'Approve & Publish') + '</button>' +
      '<button type="button" class="btn ghost sm danger" onclick="aiDecideApproval(\'' + esc(ap.id) + '\',\'reject\')">✕ ' + (hi ? 'अस्वीकार करें' : 'Reject') + '</button>' +
    '</div>';
  } else if (st === 'executed' && canAct) {
    btns = '<div class="toolbar mt-8"><button type="button" class="btn ghost sm" onclick="aiDecideApproval(\'' + esc(ap.id) + '\',\'rollback\')">↩ ' + (hi ? 'वापस लें (Rollback)' : 'Rollback') + '</button></div>';
  }
  return '<div class="notice mt-10"><div class="head-row"><b>🛡️ ' + esc(ap.preview_summary || ap.action_type || 'Proposed Action') + '</b><span class="badge ' + badge + '">' + esc(st) + '</span></div>' + btns + '</div>';
}

function aiCenterPage() {
  aiEnsureLoaded();
  var hi = typeof state !== 'undefined' && state.lang === 'hi';
  var allowed = aiAllowedAgents();
  var m = aiRealSchoolMetrics();
  var pendApprCount = (aiState.approvals || []).filter(function (a) { return a.status === 'pending'; }).length;
  var tabs = [
    ['overview',  hi ? 'कमांड सेंटर' : 'Command Center'],
    ['chat',      hi ? 'AI चैट' : 'AI Chat'],
    ['agents',    hi ? 'एजेंट डायरेक्टरी' : 'Agent Directory'],
    ['insights',  hi ? 'AI इनसाइट्स' : 'AI Insights'],
    ['tasks',     hi ? 'AI टास्क्स' : 'AI Tasks'],
    ['approvals', (hi ? 'पेंडिंग अप्रूवल' : 'Pending Approvals') + (pendApprCount ? ' (' + pendApprCount + ')' : '')],
    ['knowledge', hi ? 'नॉलेज बेस' : 'Knowledge Base'],
    ['history',   hi ? 'हिस्ट्री' : 'History'],
    ['settings',  hi ? 'यूज़ेज व सेटिंग्स' : 'Usage & Settings']
  ];
  var tabBar = '<div class="tabs mb-12">' + tabs.map(function (tb) {
    return '<button type="button" class="tab-btn' + (aiState.tab === tb[0] ? ' on' : '') + '" onclick="aiSetTab(\'' + tb[0] + '\')">' + esc(tb[1]) + '</button>';
  }).join('') + '</div>';

  var hero = '<div class="ai-hero"><div><span class="ai-badge">✨ ENTERPRISE AI OS</span><h2>' + (hi ? 'School Saathi AI कमांड सेंटर' : 'School Saathi AI Command Center') + '</h2>' +
    '<p>' + (hi ? 'हिंदी और अंग्रेज़ी में सुरक्षित, रोल-आधारित 8 AI एजेंट्स — हर बदलाव के लिए एडमिन अप्रूवल अनिवार्य।' : 'Secure, role-isolated 8-agent AI assistant in Hindi & English — explicit approval required for all write actions.') + '</p></div>' +
    '<button type="button" class="btn ai-gold-btn" onclick="aiSetTab(\'chat\')">💬 ' + (hi ? 'AI चैट खोलें' : 'Open AI Chat') + '</button></div>';

  var content = '';
  if (aiState.tab === 'overview') {
    var quickHtml = [];
    AI_QUICK_PROMPTS.forEach(function (q, idx) {
      if (allowed.some(function (a) { return a.id === q.ag; })) {
        var txt = hi ? q.hi : q.en;
        quickHtml.push('<button type="button" class="ai-prompt-chip" onclick="aiQuickPromptIdx(' + idx + ')">✨ ' + esc(txt) + '</button>');
      }
    });

    content = '<div class="stats">' +
      '<div class="stat"><div class="ic blue">🎒</div><div><div class="lbl">' + (hi ? 'नामांकित छात्र' : 'Enrolled Students') + '</div><div class="val">' + m.students + '</div></div></div>' +
      '<div class="stat"><div class="ic green">💰</div><div><div class="lbl">' + (hi ? 'कुल फीस वसूली' : 'Fees Collected') + '</div><div class="val">' + (typeof inr === 'function' ? inr(m.collected) : '₹' + m.collected) + '</div></div></div>' +
      '<div class="stat"><div class="ic orange">⏳</div><div><div class="lbl">' + (hi ? 'बकाया फीस' : 'Pending Dues') + '</div><div class="val">' + (typeof inr === 'function' ? inr(m.pending) : '₹' + m.pending) + '</div></div></div>' +
      '<div class="stat"><div class="ic blue">🤖</div><div><div class="lbl">' + (hi ? 'उपलब्ध AI एजेंट' : 'Active AI Agents') + '</div><div class="val">' + allowed.length + ' / 8</div></div></div>' +
    '</div>' +
    '<div class="card"><h3>⚡ ' + (hi ? 'क्विक AI प्रॉम्प्ट्स' : 'Quick AI Prompts') + '</h3><p class="card-sub">' + (hi ? 'एक क्लिक में सही AI एजेंट से तुरंत जवाब पाएँ' : 'Run a role-authorized AI task in one click') + '</p>' +
    '<div class="ai-prompt-grid">' +
      (quickHtml.length ? quickHtml.join('') : '<button type="button" class="ai-prompt-chip" onclick="aiSetTab(\'chat\')">💬 ' + (hi ? 'अपने बच्चे की जानकारी पूछें' : 'Ask about your child\'s attendance & homework') + '</button>') +
    '</div></div>';
  } else if (aiState.tab === 'chat') {
    var agentOpts = '<option value="auto"' + (aiState.agent === 'auto' ? ' selected' : '') + '>' + (hi ? '✨ ऑटो-रूट (सही एजेंट अपने-आप चुनें)' : '✨ Auto-Route (Orchestrator)') + '</option>' +
      allowed.map(function (a) {
        return '<option value="' + a.id + '"' + (aiState.agent === a.id ? ' selected' : '') + '>' + a.ic + ' ' + esc(hi ? a.hi : a.en) + '</option>';
      }).join('');
    var msgsHtml = aiState.messages.length
      ? aiState.messages.map(function (ms) {
          var isU = ms.sender === 'user';
          var relog = ms.reloginBtn && typeof logout === 'function'
            ? '<div class="mt-8"><button type="button" class="btn sm" onclick="logout()">🔑 ' + (hi ? 'फिर से लॉगिन करें' : 'Sign In Again') + '</button></div>'
            : '';
          var apprCard = (!isU && ms.stagedApproval) ? aiRenderStagedApprovalBox(ms.stagedApproval, hi) : '';
          return '<div class="ai-msg ' + (isU ? 'user' : 'bot') + '"><div class="ai-msg-meta">' + (isU ? (hi ? 'आप' : 'You') : ('🤖 ' + esc(ms.agent || 'AI'))) + '</div><div class="ai-msg-body">' + aiRenderSafeMd(ms.content) + relog + apprCard + '</div></div>';
        }).join('')
      : '<div class="empty">' + (hi ? 'हिंदी या अंग्रेज़ी में अपना सवाल लिखें — जैसे "आज की रिपोर्ट दो" या "शीतकालीन अवकाश का नोटिस लिखो"। छात्रों का आधार/फ़ोन अपने-आप सुरक्षित रूप से छुपाया जाता है।' : 'Ask in Hindi or English — e.g. "Give today\'s school briefing" or "Draft a winter holiday notice in Hindi and English". Student PII is automatically redacted.') + '</div>';
    content = '<div class="card"><div class="head-row"><h3>💬 ' + (hi ? 'AI चैट' : 'AI Chat') + '</h3>' +
      '<div class="toolbar"><select aria-label="Select AI Agent" onchange="aiState.agent=this.value" style="max-width:220px">' + agentOpts + '</select>' +
      (aiState.messages.length ? '<button type="button" class="btn ghost sm" onclick="aiNewChat()">+ ' + (hi ? 'नई चैट' : 'New Chat') + '</button>' : '') +
      '</div></div>' +
      '<div class="ai-chat-box">' + msgsHtml + (aiState.sending ? '<div class="ai-msg bot"><div class="ai-msg-body">⏳ ' + (hi ? 'सोच रहा है…' : 'Thinking…') + '</div></div>' : '') + '</div>' +
      '<form class="ai-chat-form" onsubmit="return aiSendChat(event)">' +
        '<input id="aiChatInput" type="text" placeholder="' + (hi ? 'हिंदी या अंग्रेज़ी में पूछें…' : 'Ask in Hindi or English…') + '" ' + (aiState.sending ? 'disabled' : '') + '>' +
        '<button type="submit" class="btn" ' + (aiState.sending ? 'disabled' : '') + '>' + (hi ? 'भेजें' : 'Send') + '</button>' +
      '</form></div>';
  } else if (aiState.tab === 'agents') {
    content = '<div class="ai-agent-grid">' + AI_AGENTS_META.map(function (a) {
      var ok = allowed.some(function (x) { return x.id === a.id; });
      return '<div class="card ai-agent-card"><div class="head-row"><span class="ai-agent-ic">' + a.ic + '</span><span class="badge ' + (ok ? 'green' : 'grey') + '">' + (ok ? (hi ? 'उपलब्ध' : 'Available') : (hi ? 'रोल सीमित' : 'Role Restricted')) + '</span></div>' +
        '<h3>' + esc(hi ? a.hi : a.en) + '</h3><p class="muted">' + esc(hi ? a.descHi : a.descEn) + '</p>' +
        (ok ? '<button type="button" class="btn ghost sm mt-10" onclick="aiPickAgent(\'' + a.id + '\')">' + (hi ? 'चैट शुरू करें →' : 'Open Chat →') + '</button>' : '') +
      '</div>';
    }).join('') + '</div>';
  } else if (aiState.tab === 'insights') {
    var totalFees = m.collected + m.pending;
    var feePct = totalFees > 0 ? Math.round((m.collected / totalFees) * 100) : null;
    content = '<div class="card"><h3>📊 ' + (hi ? 'लाइव स्कूल इनसाइट्स (असली डेटा)' : 'Live School Insights (Real Data Only)') + '</h3>' +
      '<div class="kv"><b>' + (hi ? 'नामांकित छात्र' : 'Enrolled Students') + '</b><span>' + m.students + '</span></div>' +
      '<div class="kv"><b>' + (hi ? 'फीस वसूली दर' : 'Fee Collection Rate') + '</b><span>' + (feePct !== null ? feePct + '%' : '—') + '</span></div>' +
      '<div class="kv"><b>' + (hi ? 'अटेंडेंस दर्ज दिन' : 'Attendance Days Recorded') + '</b><span>' + m.attDays + '</span></div>' +
      '<div class="kv"><b>' + (hi ? 'पेंडिंग एडमिशन आवेदन' : 'Pending Admission Requests') + '</b><span>' + m.pendAdm + '</span></div>' +
      '<div class="kv"><b>' + (hi ? 'सक्रिय नोटिस' : 'Active Notices') + '</b><span>' + m.notices + '</span></div>' +
    '</div>';
  } else if (aiState.tab === 'tasks') {
    content = '<div class="card"><div class="head-row"><h3>✅ ' + (hi ? 'AI टास्क्स' : 'AI Tasks') + '</h3><button type="button" class="btn ghost sm" onclick="aiRefreshDashboard()">↻ ' + (hi ? 'रिफ्रेश' : 'Refresh') + '</button></div>' +
      (aiState.tasks.length ? aiState.tasks.map(function (tk) { return '<div class="notice"><div class="head-row"><b>' + esc(tk.title) + '</b><span class="badge blue">' + esc(tk.status || 'open') + '</span></div></div>'; }).join('') : '<div class="empty">' + (hi ? 'अभी कोई AI टास्क नहीं है।' : 'No AI tasks created yet.') + '</div>') +
    '</div>';
  } else if (aiState.tab === 'approvals') {
    var apprHtml = aiState.approvals.length
      ? aiState.approvals.map(function (ap) {
          var badge = ap.status === 'executed' ? 'green' : ap.status === 'rejected' || ap.status === 'failed' ? 'red' : ap.status === 'rolled_back' ? 'grey' : 'orange';
          var btns = ap.status === 'pending'
            ? '<div class="toolbar mt-8"><button type="button" class="btn green sm" onclick="aiDecideApproval(\'' + esc(ap.id) + '\',\'approve\')">✓ ' + (hi ? 'अप्रूव करें' : 'Approve') + '</button><button type="button" class="btn ghost sm danger" onclick="aiDecideApproval(\'' + esc(ap.id) + '\',\'reject\')">✕ ' + (hi ? 'अस्वीकार करें' : 'Reject') + '</button></div>'
            : ap.status === 'executed'
            ? '<div class="toolbar mt-8"><button type="button" class="btn ghost sm" onclick="aiDecideApproval(\'' + esc(ap.id) + '\',\'rollback\')">↩ ' + (hi ? 'वापस लें (Rollback)' : 'Rollback') + '</button></div>'
            : '';
          return '<div class="notice"><div class="head-row"><b>' + esc(ap.action_type || 'Action') + '</b><span class="badge ' + badge + '">' + esc(ap.status || 'pending') + '</span></div><p>' + esc(ap.preview_summary || '') + '</p>' + btns + '</div>';
        }).join('')
      : '<div class="empty">' + (hi ? 'अभी कोई पेंडिंग अप्रूवल नहीं है।' : 'No pending AI actions awaiting approval.') + '</div>';
    content = '<div class="card"><div class="head-row"><h3>🛡️ ' + (hi ? 'पेंडिंग अप्रूवल (Human-in-the-Loop)' : 'Pending Approvals (Human-in-the-Loop)') + '</h3><button type="button" class="btn ghost sm" onclick="aiRefreshDashboard()">↻ ' + (hi ? 'रिफ्रेश' : 'Refresh') + '</button></div>' +
      '<p class="card-sub">' + (hi ? 'AI द्वारा प्रस्तावित नोटिस, होमवर्क या कार्य आपकी अनुमति के बिना कभी लागू नहीं होते।' : 'AI-proposed notices, homework, and updates are staged here and never execute without explicit admin approval.') + '</p>' +
      apprHtml + '</div>';
  } else if (aiState.tab === 'knowledge') {
    var canUpload = state.role === 'school' || state.role === 'principal';
    var upForm = canUpload
      ? '<form class="form-grid mb-12" onsubmit="return aiUploadDoc(event)">' +
          '<div><label>' + (hi ? 'दस्तावेज़ शीर्षक' : 'Document Title') + '</label><input id="aiDocTitle" placeholder="' + (hi ? 'जैसे: फीस नियम 2026-27' : 'e.g. Fee Policy 2026-27') + '"></div>' +
          '<div><label>' + (hi ? 'श्रेणी' : 'Category') + '</label><select id="aiDocCat"><option value="policy">Policy</option><option value="fees">Fee Rules</option><option value="admission">Admission</option><option value="holidays">Holiday List</option><option value="calendar">Calendar</option><option value="handbook">Handbook</option></select></div>' +
          '<div><label>' + (hi ? 'पहुँच स्तर' : 'Access Level') + '</label><select id="aiDocLvl"><option value="all">All (incl. Parents)</option><option value="staff" selected>Staff & Teachers</option><option value="admin_only">Admin / Principal Only</option></select></div>' +
          '<div class="full"><label>' + (hi ? 'दस्तावेज़ पाठ (टेक्स्ट पेस्ट करें)' : 'Document Text') + '</label><textarea id="aiDocText" rows="4" placeholder="' + (hi ? 'स्कूल नियम, छुट्टियाँ या फीस विवरण यहाँ पेस्ट करें…' : 'Paste school policy, holiday list, or admission rules here…') + '"></textarea></div>' +
          '<div class="full"><button type="submit" class="btn">📤 ' + (hi ? 'अपलोड व इंडेक्स करें' : 'Upload & Index (pgvector)') + '</button></div>' +
        '</form>'
      : '';
    var docsHtml = aiState.docs.length
      ? aiState.docs.map(function (dc) {
          var delBtn = canUpload && dc.id ? '<button type="button" class="btn ghost sm danger" onclick="aiDeleteDoc(\'' + esc(dc.id) + '\')">🗑</button>' : '';
          return '<div class="notice"><div class="head-row"><b>' + esc(dc.title) + '</b><div class="toolbar"><span class="badge blue">' + esc(dc.category) + ' • ' + esc(dc.access_level) + '</span>' + delBtn + '</div></div></div>';
        }).join('')
      : '<div class="empty">' + (hi ? 'अभी कोई दस्तावेज़ अपलोड नहीं है।' : 'No school documents uploaded yet.') + '</div>';
    content = '<div class="card"><h3>📚 ' + (hi ? 'स्कूल नॉलेज बेस (RAG + pgvector)' : 'School Knowledge Base (RAG + pgvector)') + '</h3>' +
      '<p class="card-sub">' + (hi ? 'स्कूल नियम, फीस स्ट्रक्चर और छुट्टियों की सूची अपलोड करें ताकि AI सटीक सोर्स के साथ जवाब दे।' : 'Upload school policies, fee structures, and holiday lists for tenant-isolated, source-grounded AI answers.') + '</p>' +
      upForm + docsHtml + '</div>';
  } else if (aiState.tab === 'history') {
    var histRows = (aiState.history || []).map(function (cv) {
      var dt = cv.updated_at ? String(cv.updated_at).slice(0, 10) : '';
      return '<div class="notice"><div class="head-row"><div><b>' + esc(cv.title || 'Conversation') + '</b><div class="muted">' + esc(cv.active_agent || 'auto') + (dt ? ' • ' + esc(dt) : '') + '</div></div>' +
        '<button type="button" class="btn ghost sm" onclick="aiOpenConversation(\'' + esc(cv.id) + '\')">' + (hi ? 'खोलें →' : 'Open →') + '</button></div></div>';
    }).join('');
    content = '<div class="card"><div class="head-row"><h3>🕘 ' + (hi ? 'बातचीत इतिहास' : 'Conversation History') + '</h3><button type="button" class="btn ghost sm" onclick="aiRefreshDashboard()">↻ ' + (hi ? 'रिफ्रेश' : 'Refresh') + '</button></div>' +
      (histRows ? histRows : (aiState.messages.length ? '<p class="muted">' + aiState.messages.length + ' messages in current session.</p>' : '<div class="empty">' + (hi ? 'अभी कोई पिछली AI बातचीत नहीं है।' : 'No previous AI conversations yet.') + '</div>')) +
    '</div>';
  } else {
    content = '<div class="card"><div class="head-row"><h3>⚙️ ' + (hi ? 'AI यूज़ेज और सुरक्षा सेटिंग्स' : 'AI Usage & Security Settings') + '</h3><button type="button" class="btn ghost sm" onclick="aiRefreshDashboard()">↻ ' + (hi ? 'रिफ्रेश' : 'Refresh') + '</button></div>' +
      '<div class="kv"><b>' + (hi ? 'मासिक उपयोग' : 'Monthly Requests') + '</b><span>' + aiState.usage.monthCount + ' / ' + aiState.usage.cap + '</span></div>' +
      '<div class="kv"><b>' + (hi ? 'अनुमानित लागत (USD)' : 'Estimated Cost (USD)') + '</b><span>$' + Number(aiState.usage.estCostUsd || 0).toFixed(4) + '</span></div>' +
      '<div class="kv"><b>' + (hi ? 'PII सुरक्षा (Redaction)' : 'PII Redaction') + '</b><span><span class="badge green">' + (hi ? 'सक्रिय (आधार/फ़ोन सुरक्षित)' : 'Active (Aadhaar/Phone stripped)') + '</span></span></div>' +
      '<div class="kv"><b>' + (hi ? 'API कुंजी सुरक्षा' : 'API Key Storage') + '</b><span>' + (hi ? 'केवल सर्वर-साइड Supabase Secret' : 'Server-side Supabase Secrets only') + '</span></div>' +
      '<div class="kv"><b>' + (hi ? 'अप्रूवल सुरक्षा' : 'Write Protection') + '</b><span>' + (hi ? 'हर संवेदनशील कार्य के लिए मानव अनुमोदन अनिवार्य' : 'Explicit approval required for all write actions') + '</span></div>' +
    '</div>';
  }

  return hero + tabBar + content;
}

// Register AI Command Center on all authorized role page maps (never superadmin/student)
try {
  if (typeof PAGE_SCHOOL !== 'undefined') PAGE_SCHOOL.ai = aiCenterPage;
  if (typeof PAGE_PRINCIPAL !== 'undefined') PAGE_PRINCIPAL.ai = aiCenterPage;
  if (typeof PAGE_ACCOUNTANT !== 'undefined') PAGE_ACCOUNTANT.ai = aiCenterPage;
  if (typeof PAGE_STAFF !== 'undefined') PAGE_STAFF.ai = aiCenterPage;
  if (typeof PAGE_TEACHER !== 'undefined') PAGE_TEACHER.ai = aiCenterPage;
  if (typeof PAGE_PARENT !== 'undefined') PAGE_PARENT.ai = aiCenterPage;
} catch (eAiReg) {}
