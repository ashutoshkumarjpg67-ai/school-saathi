/* School Saathi — Enterprise AI Command Center UI (Phase 3)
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

var aiState = {
  tab: 'overview',
  agent: 'auto',
  conversationId: '',
  sending: false,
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
  // Strictly escape HTML first, then apply minimal safe formatting (**bold**, bullets, newlines)
  var safe = esc(String(text || ''));
  safe = safe.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  safe = safe.replace(/^[-•]\s+(.+)$/gm, '<li>$1</li>');
  safe = safe.replace(/(<li>[\s\S]*?<\/li>)/g, '<ul>$1</ul>').replace(/<\/ul>\s*<ul>/g, '');
  return safe.replace(/\n/g, '<br>');
}

function aiSetTab(tab) {
  aiState.tab = tab;
  if (typeof renderPage === 'function') renderPage();
}

function aiPickAgent(agentId) {
  aiState.agent = agentId || 'auto';
  aiState.tab = 'chat';
  if (typeof renderPage === 'function') renderPage();
}

function aiQuickPrompt(promptText, agentId) {
  if (agentId) aiState.agent = agentId;
  aiState.tab = 'chat';
  if (typeof renderPage === 'function') renderPage();
  var inp = $('aiChatInput');
  if (inp) { inp.value = promptText; inp.focus(); }
}

function aiBuildAuthHeaders() {
  var hdrs = { 'Content-Type': 'application/json' };
  if (typeof SB_ANON_KEY !== 'undefined' && SB_ANON_KEY) hdrs['apikey'] = SB_ANON_KEY;
  if (typeof state !== 'undefined') {
    if (state.role === 'teacher' && state.cloudTeacherToken) {
      hdrs['X-SS-Session-Token'] = state.cloudTeacherToken;
      hdrs['X-SS-Role'] = 'teacher';
      return Promise.resolve(hdrs);
    }
    if ((state.role === 'staff' || state.role === 'principal' || state.role === 'accountant') && state.cloudStaffToken) {
      hdrs['X-SS-Session-Token'] = state.cloudStaffToken;
      hdrs['X-SS-Role'] = state.role;
      return Promise.resolve(hdrs);
    }
    if (state.role === 'parent' && state.cloudParentToken) {
      hdrs['X-SS-Session-Token'] = state.cloudParentToken;
      hdrs['X-SS-Role'] = 'parent';
      return Promise.resolve(hdrs);
    }
  }
  if (typeof sbGetValidToken === 'function') {
    return sbGetValidToken().then(function (tok) {
      if (tok) hdrs['Authorization'] = 'Bearer ' + tok;
      return hdrs;
    }).catch(function () { return hdrs; });
  }
  return Promise.resolve(hdrs);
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
  renderPage();

  var baseUrl = (typeof SB_URL !== 'undefined' && SB_URL) ? SB_URL.replace(/\/+$/, '') : '';
  if (!baseUrl) {
    aiState.sending = false;
    aiState.messages.push({ sender: 'assistant', agent: 'system', content: 'AI Gateway requires an online Supabase connection.' });
    renderPage();
    return false;
  }

  aiBuildAuthHeaders().then(function (hdrs) {
    return fetch(baseUrl + '/functions/v1/ai-chat', {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({
        message: msg,
        agent: aiState.agent,
        conversationId: aiState.conversationId || undefined,
        lang: (typeof state !== 'undefined' && state.lang === 'hi') ? 'hi' : 'en'
      })
    });
  }).then(function (res) {
    return res.json().catch(function () { return {}; }).then(function (data) { return { ok: res.ok, status: res.status, data: data }; });
  }).then(function (r) {
    aiState.sending = false;
    if (r.ok && r.data && r.data.ok) {
      if (r.data.conversationId) aiState.conversationId = r.data.conversationId;
      aiState.usage.monthCount = (aiState.usage.monthCount || 0) + 1;
      if (r.data.stagedApproval) aiState.approvals.unshift(r.data.stagedApproval);
      aiState.messages.push({ sender: 'assistant', agent: r.data.agent || aiState.agent, content: r.data.reply || '', stagedApproval: r.data.stagedApproval || null });
    } else {
      var errCode = (r.data && r.data.error) || ('HTTP ' + r.status);
      var hi = state.lang === 'hi';
      var friendly = errCode === 'gemini_api_key_not_configured'
        ? (hi ? 'AI गेटवे अभी सेटअप में है — एडमिन को Supabase Secrets में सर्वर AI कुंजी जोड़नी होगी।' : 'AI Gateway is ready, but the server AI key is not configured in Supabase Secrets yet.')
        : errCode === 'prompt_rejected_security'
        ? (hi ? 'सुरक्षा नीति के कारण यह अनुरोध अस्वीकार किया गया।' : 'Request blocked by security policy.')
        : errCode === 'rate_limit_exceeded'
        ? (hi ? 'कृपया 1 मिनट बाद पुनः प्रयास करें (रेट लिमिट)।' : 'Rate limit reached — please wait 1 minute and retry.')
        : (hi ? 'AI गेटवे से संपर्क नहीं हो सका (' + errCode + ')। डिप्लॉयमेंट के बाद यह लाइव काम करेगा।' : 'AI Gateway unavailable (' + errCode + '). Deploy Edge Function ai-chat to enable live responses.');
      aiState.messages.push({ sender: 'assistant', agent: 'system', content: friendly });
    }
    renderPage();
  }).catch(function () {
    aiState.sending = false;
    aiState.messages.push({ sender: 'assistant', agent: 'system', content: state.lang === 'hi' ? 'नेटवर्क त्रुटि — कृपया इंटरनेट कनेक्शन जांचें।' : 'Network error — please check your internet connection.' });
    renderPage();
  });
  return false;
}

function aiDecideApproval(approvalId, decision) {
  var baseUrl = (typeof SB_URL !== 'undefined' && SB_URL) ? SB_URL.replace(/\/+$/, '') : '';
  if (!baseUrl || !approvalId) return;
  aiBuildAuthHeaders().then(function (hdrs) {
    return fetch(baseUrl + '/functions/v1/ai-approve-action', {
      method: 'POST',
      headers: hdrs,
      body: JSON.stringify({ approvalId: approvalId, decision: decision })
    });
  }).then(function (res) {
    return res.json().catch(function () { return {}; }).then(function (d) { return { ok: res.ok, data: d }; });
  }).then(function (r) {
    if (r.ok && r.data && r.data.ok) {
      aiState.approvals = (aiState.approvals || []).map(function (a) {
        return a.id === approvalId ? Object.assign({}, a, { status: r.data.status }) : a;
      });
      if (typeof toast === 'function') toast('✓ Action ' + r.data.status);
    } else {
      if (typeof toast === 'function') toast('Error: ' + ((r.data && r.data.error) || 'failed'));
    }
    if (typeof renderPage === 'function') renderPage();
  }).catch(function () {
    if (typeof toast === 'function') toast('Network error');
  });
}

function aiRefreshDashboard() {
  var baseUrl = (typeof SB_URL !== 'undefined' && SB_URL) ? SB_URL.replace(/\/+$/, '') : '';
  if (!baseUrl) return;
  aiBuildAuthHeaders().then(function (hdrs) {
    return fetch(baseUrl + '/functions/v1/ai-usage', { method: 'GET', headers: hdrs });
  }).then(function (res) {
    return res.json().catch(function () { return {}; });
  }).then(function (d) {
    if (d && d.ok) {
      if (d.usage) aiState.usage = d.usage;
      if (Array.isArray(d.approvals)) aiState.approvals = d.approvals;
      if (Array.isArray(d.tasks)) aiState.tasks = d.tasks;
      if (Array.isArray(d.conversations)) aiState.history = d.conversations;
      if (typeof state !== 'undefined' && state.view === 'ai' && typeof renderPage === 'function') renderPage();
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
  aiBuildAuthHeaders().then(function (hdrs) {
    return fetch(baseUrl + '/functions/v1/ai-knowledge-search', {
      method: 'POST', headers: hdrs,
      body: JSON.stringify({ action: 'upload', title: title, category: cat, access_level: lvl, text: txt })
    });
  }).then(function (r) { return r.json().catch(function () { return {}; }); }).then(function (d) {
    if (d && d.ok && d.document) {
      aiState.docs.unshift(d.document);
      if ($('aiDocTitle')) $('aiDocTitle').value = '';
      if ($('aiDocText')) $('aiDocText').value = '';
      if (typeof toast === 'function') toast('✓ Document indexed (' + (d.chunksCreated || 0) + ' chunks)');
      if (typeof renderPage === 'function') renderPage();
    } else {
      if (typeof toast === 'function') toast('Upload failed: ' + ((d && d.error) || 'error'));
    }
  }).catch(function () { if (typeof toast === 'function') toast('Network error'); });
  return false;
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

function aiCenterPage() {
  var hi = typeof state !== 'undefined' && state.lang === 'hi';
  var allowed = aiAllowedAgents();
  var m = aiRealSchoolMetrics();
  var tabs = [
    ['overview',  hi ? 'कमांड सेंटर' : 'Command Center'],
    ['chat',      hi ? 'AI चैट' : 'AI Chat'],
    ['agents',    hi ? 'एजेंट डायरेक्टरी' : 'Agent Directory'],
    ['insights',  hi ? 'AI इनसाइट्स' : 'AI Insights'],
    ['tasks',     hi ? 'AI टास्क्स' : 'AI Tasks'],
    ['approvals', hi ? 'पेंडिंग अप्रूवल' : 'Pending Approvals'],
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
    var quickPrompts = [
      { ag: 'principal', en: 'Give today\'s school summary', hi: 'आज का स्कूल सारांश बताओ' },
      { ag: 'teacher',   en: 'Create 10 Bihar Board Class 8 Science MCQs', hi: 'कक्षा 8 विज्ञान के 10 बिहार बोर्ड MCQ बनाओ' },
      { ag: 'finance',   en: 'Draft a polite Hindi fee reminder message', hi: 'बकाया फीस के लिए विनम्र हिंदी रिमाइंडर लिखो' },
      { ag: 'operations',en: 'Draft a winter holiday notice in Hindi & English', hi: 'शीतकालीन अवकाश का औपचारिक नोटिस लिखो' }
    ].filter(function (q) { return allowed.some(function (a) { return a.id === q.ag; }); });

    content = '<div class="stats">' +
      '<div class="stat"><div class="ic blue">🎒</div><div><div class="lbl">' + (hi ? 'नामांकित छात्र' : 'Enrolled Students') + '</div><div class="val">' + m.students + '</div></div></div>' +
      '<div class="stat"><div class="ic green">💰</div><div><div class="lbl">' + (hi ? 'कुल फीस वसूली' : 'Fees Collected') + '</div><div class="val">' + (typeof inr === 'function' ? inr(m.collected) : '₹' + m.collected) + '</div></div></div>' +
      '<div class="stat"><div class="ic orange">⏳</div><div><div class="lbl">' + (hi ? 'बकाया फीस' : 'Pending Dues') + '</div><div class="val">' + (typeof inr === 'function' ? inr(m.pending) : '₹' + m.pending) + '</div></div></div>' +
      '<div class="stat"><div class="ic blue">🤖</div><div><div class="lbl">' + (hi ? 'उपलब्ध AI एजेंट' : 'Active AI Agents') + '</div><div class="val">' + allowed.length + ' / 8</div></div></div>' +
    '</div>' +
    '<div class="card"><h3>⚡ ' + (hi ? 'क्विक AI प्रॉम्प्ट्स' : 'Quick AI Prompts') + '</h3><p class="card-sub">' + (hi ? 'एक क्लिक में सही AI एजेंट से बात शुरू करें' : 'Start a role-authorized AI task in one click') + '</p>' +
    '<div class="ai-prompt-grid">' +
      (quickPrompts.length ? quickPrompts.map(function (q) {
        var txt = hi ? q.hi : q.en;
        return '<button type="button" class="ai-prompt-chip" onclick="aiQuickPrompt(\'' + esc(txt).replace(/'/g, '&#39;') + '\',\'' + q.ag + '\')">✨ ' + esc(txt) + '</button>';
      }).join('') : '<button type="button" class="ai-prompt-chip" onclick="aiSetTab(\'chat\')">💬 ' + (hi ? 'अपने बच्चे की जानकारी पूछें' : 'Ask about your child\'s attendance & homework') + '</button>') +
    '</div></div>';
  } else if (aiState.tab === 'chat') {
    var agentOpts = '<option value="auto"' + (aiState.agent === 'auto' ? ' selected' : '') + '>' + (hi ? '✨ ऑटो-रूट (सही एजेंट अपने-आप चुनें)' : '✨ Auto-Route (Orchestrator)') + '</option>' +
      allowed.map(function (a) {
        return '<option value="' + a.id + '"' + (aiState.agent === a.id ? ' selected' : '') + '>' + a.ic + ' ' + esc(hi ? a.hi : a.en) + '</option>';
      }).join('');
    var msgsHtml = aiState.messages.length
      ? aiState.messages.map(function (ms) {
          var isU = ms.sender === 'user';
          return '<div class="ai-msg ' + (isU ? 'user' : 'bot') + '"><div class="ai-msg-meta">' + (isU ? (hi ? 'आप' : 'You') : ('🤖 ' + esc(ms.agent || 'AI'))) + '</div><div class="ai-msg-body">' + aiRenderSafeMd(ms.content) + '</div></div>';
        }).join('')
      : '<div class="empty">' + (hi ? 'हिंदी या अंग्रेज़ी में अपना सवाल लिखें — जैसे "आज की रिपोर्ट दो" या "कक्षा 8 के 10 MCQ बनाओ"। छात्रों का आधार/फ़ोन अपने-आप सुरक्षित रूप से छुपाया जाता है।' : 'Ask in Hindi or English — e.g. "Give today\'s school briefing" or "Create 10 MCQs for Class 8". Student PII is automatically redacted before AI processing.') + '</div>';
    content = '<div class="card"><div class="head-row"><h3>💬 ' + (hi ? 'AI चैट' : 'AI Chat') + '</h3>' +
      '<select aria-label="Select AI Agent" onchange="aiState.agent=this.value" style="max-width:240px">' + agentOpts + '</select></div>' +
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
    content = '<div class="card"><h3>✅ ' + (hi ? 'AI टास्क्स' : 'AI Tasks') + '</h3>' +
      (aiState.tasks.length ? aiState.tasks.map(function (tk) { return '<div class="notice"><b>' + esc(tk.title) + '</b><span>' + esc(tk.status) + '</span></div>'; }).join('') : '<div class="empty">' + (hi ? 'अभी कोई AI टास्क नहीं है।' : 'No AI tasks created yet.') + '</div>') +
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
      ? aiState.docs.map(function (dc) { return '<div class="notice"><b>' + esc(dc.title) + '</b><span>' + esc(dc.category) + ' • ' + esc(dc.access_level) + '</span></div>'; }).join('')
      : '<div class="empty">' + (hi ? 'अभी कोई दस्तावेज़ अपलोड नहीं है।' : 'No school documents uploaded yet.') + '</div>';
    content = '<div class="card"><h3>📚 ' + (hi ? 'स्कूल नॉलेज बेस (RAG + pgvector)' : 'School Knowledge Base (RAG + pgvector)') + '</h3>' +
      '<p class="card-sub">' + (hi ? 'स्कूल नियम, फीस स्ट्रक्चर और छुट्टियों की सूची अपलोड करें ताकि AI सटीक सोर्स के साथ जवाब दे।' : 'Upload school policies, fee structures, and holiday lists for tenant-isolated, source-grounded AI answers.') + '</p>' +
      upForm + docsHtml + '</div>';
  } else if (aiState.tab === 'history') {
    content = '<div class="card"><h3>🕘 ' + (hi ? 'बातचीत इतिहास' : 'Conversation History') + '</h3>' +
      (aiState.messages.length ? '<p class="muted">' + aiState.messages.length + ' messages in current session.</p>' : '<div class="empty">' + (hi ? 'अभी कोई पिछली AI बातचीत नहीं है।' : 'No previous AI conversations yet.') + '</div>') +
    '</div>';
  } else {
    content = '<div class="card"><h3>⚙️ ' + (hi ? 'AI यूज़ेज और सुरक्षा सेटिंग्स' : 'AI Usage & Security Settings') + '</h3>' +
      '<div class="kv"><b>' + (hi ? 'मासिक उपयोग' : 'Monthly Requests') + '</b><span>' + aiState.usage.monthCount + ' / ' + aiState.usage.cap + '</span></div>' +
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
