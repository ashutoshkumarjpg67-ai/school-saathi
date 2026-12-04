/* School Saathi — Enterprise AI Command Center UI (v186)
   Unified Voice + Text Command Hub, Navy-Blue (#2B2D7B) & Gold (#F59E0B), bilingual (EN/HI), zero-fake-stats.
   All AI responses are HTML-escaped via esc() before rendering (zero raw HTML injection). */

var AI_AGENTS_META = [
  { id: 'principal',  ic: '🏛️', en: 'Principal AI',  hi: 'प्रिंसिपल AI',  descEn: 'Daily briefing, school overview, attendance & fee highlights', descHi: 'दैनिक ब्रीफिंग, स्कूल सारांश, उपस्थिति व फीस अपडेट', roles: ['school','principal'] },
  { id: 'teacher',    ic: '👩‍🏫', en: 'Teacher AI',    hi: 'टीचर AI',      descEn: 'Lesson plans, Bihar Board MCQs, question papers & report remarks', descHi: 'पाठ योजना, बिहार बोर्ड MCQ, प्रश्न-पत्र व रिपोर्ट रिमार्क', roles: ['school','principal','teacher'] },
  { id: 'academic',   ic: '📊', en: 'Academic AI',   hi: 'अकादमिक AI',   descEn: 'Subject-wise analysis, learning gaps & progress insights', descHi: 'विषयवार विश्लेषण, कमज़ोर विषय व प्रगति रिपोर्ट', roles: ['school','principal','teacher'] },
  { id: 'finance',    ic: '💰', en: 'Finance AI',    hi: 'फाइनेंस AI',    descEn: 'Fee collection summary, pending dues & reminder drafts', descHi: 'फीस वसूली सारांश, बकाया सूची व रिमाइंडर ड्राफ्ट', roles: ['school','principal','accountant'] },
  { id: 'parent',     ic: '👨‍👩‍👧', en: 'Parent AI',     hi: 'पेरेंट AI',     descEn: 'Authorized child attendance, homework, results & fees only', descHi: 'सिर्फ़ अपने बच्चे की उपस्थिति, होमवर्क, रिज़ल्ट व फीस', roles: ['parent'] },
  { id: 'admission',  ic: '📋', en: 'Admission AI',  hi: 'एडमिशन AI',    descEn: 'Enquiry replies, document checklist & follow-up drafts', descHi: 'एडमिशन पूछताछ, दस्तावेज़ सूची व फॉलो-अप ड्राफ्ट', roles: ['school','principal','staff'] },
  { id: 'timetable',  ic: '🗓️', en: 'Timetable AI',  hi: 'टाइमटेबल AI',  descEn: 'Schedule builder, free slots & conflict detection', descHi: 'समय-सारणी, खाली पीरियड व टकराव जांच', roles: ['school','principal','teacher'] },
  { id: 'operations', ic: '📢', en: 'Operations AI', hi: 'ऑपरेशंस AI',   descEn: 'Formal school notices, holiday circulars & admin tasks', descHi: 'औपचारिक स्कूल नोटिस, छुट्टी सूचना व दफ़्तरी कार्य', roles: ['school','principal','accountant','staff'] }
];

var AI_QUICK_PROMPTS = [
  { cat: 'admin',     ag: 'principal',  en: 'Give today\'s school summary in Hindi and English',         hi: 'आज का स्कूल सारांश हिंदी और अंग्रेज़ी में बताओ' },
  { cat: 'notices',   ag: 'operations', en: 'Draft a winter holiday notice in Hindi and English',        hi: 'शीतकालीन अवकाश का नोटिस हिंदी और अंग्रेज़ी में लिखो' },
  { cat: 'notices',   ag: 'operations', en: 'Draft a Parent-Teacher Meeting (PTM) notice in Hindi & EN', hi: 'पेरेंट-टीचर मीटिंग (PTM) का औपचारिक नोटिस लिखो' },
  { cat: 'teaching',  ag: 'teacher',    en: 'Create 10 Bihar Board Class 8 Science MCQs',                hi: 'कक्षा 8 विज्ञान के 10 बिहार बोर्ड MCQ बनाओ' },
  { cat: 'teaching',  ag: 'teacher',    en: 'Create a 40-minute Class 6 Maths lesson plan',              hi: 'कक्षा 6 गणित के लिए 40 मिनट की पाठ योजना बनाओ' },
  { cat: 'finance',   ag: 'finance',    en: 'Draft a polite Hindi fee reminder message',                 hi: 'बकाया फीस के लिए विनम्र हिंदी रिमाइंडर लिखो' },
  { cat: 'finance',   ag: 'finance',    en: 'Summarize total fee collection and pending dues',           hi: 'कुल फीस वसूली और बकाया का सारांश बताओ' },
  { cat: 'admin',     ag: 'admission',  en: 'Share Bihar school admission document checklist',           hi: 'बिहार स्कूल एडमिशन के ज़रूरी दस्तावेज़ की सूची बताओ' },
  { cat: 'admin',     ag: 'timetable',  en: 'Check timetable for any teacher slot conflicts',            hi: 'टाइमटेबल में किसी टीचर के पीरियड टकराव की जांच करो' }
];

var AI_PROMPT_CATEGORIES = [
  { id: 'notices',  ic: '📢', en: 'Notices & Circulars', hi: 'नोटिस और सूचनाएँ' },
  { id: 'teaching', ic: '👩‍🏫', en: 'Teaching & Exams',    hi: 'पढ़ाई और परीक्षा' },
  { id: 'finance',  ic: '💰', en: 'Fees & Finance',      hi: 'फीस और हिसाब' },
  { id: 'admin',    ic: '🏛️', en: 'Principal & Admin',   hi: 'प्रिंसिपल व एडमिन' }
];

var aiState = {
  tab: 'chat',
  agent: 'auto',
  conversationId: '',
  sending: false,
  loadedKey: '',
  loadingDash: false,
  listening: false,
  transcribing: false,
  useCloudVoice: false,
  voiceLang: 'hi-IN',
  voiceLangSet: false,
  interimText: '',
  autoSpeak: false,
  speakingIdx: -1,
  messages: [],
  tasks: [],
  approvals: [],
  approvalsLoaded: false, // v185 Q-5: true once the first aiRefreshDashboard() resolves; until then the UI shows "—", never a false 0
  usageLoaded: false, // v186 Batch 2: same rule for the Usage grid (monthCount / cost) — "—" until the first payload resolves
  docs: [],
  history: [],
  usage: { monthCount: 0, cap: 500, estCostUsd: 0, model: '', keyConfigured: false, lastLatencyMs: 0, avgLatencyMs: 0 },
  permissions: { tasks: {}, paused: false, loaded: false, loading: false }
};

// v182 Phase 3: the 8 automation tasks (mirrors server TASK_KEYS in
// _shared/permissions.ts). Each gets a 3-state permission in Settings.
var AI_AUTOMATION_TASKS = [
  { id: 'principal_briefing', en: 'Principal daily briefing', hi: 'प्रिंसिपल दैनिक ब्रीफिंग', descEn: 'Daily 9 AM briefing — students, attendance, fees, top actions', descHi: 'रोज़ सुबह 9 बजे की ब्रीफिंग — छात्र, उपस्थिति, फीस, मुख्य काम' },
  { id: 'finance_reminder', en: 'Fee reminder drafts', hi: 'फीस रिमाइंडर ड्राफ्ट', descEn: 'Reminder drafts for classes with pending dues', descHi: 'बकाया फीस वाले वर्गों के लिए रिमाइंडर ड्राफ्ट' },
  { id: 'absence_alert', en: 'Absence alerts', hi: 'अनुपस्थिति अलर्ट', descEn: "Yesterday's absentees, listed by class", descHi: 'कल अनुपस्थित छात्र, वर्गवार सूची' },
  { id: 'homework_notice', en: 'Homework notices', hi: 'होमवर्क नोटिस', descEn: 'Reminder notices for homework due tomorrow', descHi: 'कल देय होमवर्क के लिए रिमाइंडर नोटिस' },
  { id: 'admission_followup', en: 'Admission follow-ups', hi: 'एडमिशन फॉलो-अप', descEn: 'Follow-ups for pending admission requests', descHi: 'पेंडिंग एडमिशन आवेदनों के लिए फॉलो-अप' },
  { id: 'holiday_notice', en: 'Holiday notices', hi: 'छुट्टी नोटिस', descEn: 'Notices for holidays in the next 7 days', descHi: 'अगले 7 दिन की छुट्टियों के लिए नोटिस' },
  { id: 'academic_report', en: 'Academic reports', hi: 'शैक्षणिक रिपोर्ट', descEn: 'Evening subject-wise report — averages, below 40%', descHi: 'शाम की विषयवार रिपोर्ट — औसत, 40% से नीचे' },
  { id: 'timetable_conflict', en: 'Timetable conflict checks', hi: 'टाइमटेबल टकराव जाँच', descEn: 'Teacher double-booking checks', descHi: 'शिक्षक डबल-बुकिंग की जाँच' }
];

var _aiRecognition = null;
var _aiVoiceLastToggle = 0; // v182 Phase 4: debounce rapid mic taps
var _aiMediaRecorder = null;
var _aiMediaStream = null;
var _aiAudioChunks = [];
var _aiCloudVoiceTimer = null;
var _aiCloudVoiceTarget = 'aiChatInput';

// v182 Phase 0 defect #2/#3: UTC dates are a day behind in India after ~05:30.
// IST wall-clock date (YYYY-MM-DD) + weekday, computed the same way server-side.
function aiIstToday() {
  var ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  var y = ist.getUTCFullYear(), m = ist.getUTCMonth() + 1, d = ist.getUTCDate();
  var wd = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][ist.getUTCDay()];
  return { iso: y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0'), weekday: wd };
}

function aiAllowedAgents() {
  var r = (typeof state !== 'undefined' && state.role) || '';
  return AI_AGENTS_META.filter(function (a) { return a.roles.indexOf(r) !== -1; });
}

function aiMdInline(s) {
  // Inline formatting on already-escaped text: links (http/https only), inline code, bold, italic.
  s = s.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  s = s.replace(/(^|[^*\w])\*([^*\n]+)\*/g, '$1<i>$2</i>');
  return s;
}

function aiRenderSafeMd(text) {
  // v182 Phase 0 defect #6: the old renderer only handled **bold**, headings
  // and dash-bullets — tables, numbered lists, links and code came out raw.
  // HTML is escaped FIRST (esc), then safe formatting is applied to blocks.
  var lines = esc(String(text || '')).split('\n');
  var out = [];
  var i = 0;
  function aiMdCells(row) {
    return row.replace(/^\||\|$/g, '').split('|').map(function (c) { return aiMdInline(c.trim()); });
  }
  while (i < lines.length) {
    var ln = lines[i];
    if (/^```/.test(ln)) {
      var code = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) { code.push(lines[i]); i++; }
      i++;
      out.push('<pre><code>' + code.join('\n') + '</code></pre>');
      continue;
    }
    if (/^\|/.test(ln) && i + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i + 1])) {
      var rows = [];
      var j = i;
      while (j < lines.length && /^\|/.test(lines[j])) { rows.push(lines[j]); j++; }
      var cells = rows.map(aiMdCells);
      var thead = '<thead><tr>' + cells[0].map(function (c) { return '<th>' + c + '</th>'; }).join('') + '</tr></thead>';
      var tbody = cells.slice(2).map(function (r) {
        return '<tr>' + r.map(function (c) { return '<td>' + c + '</td>'; }).join('') + '</tr>';
      }).join('');
      out.push('<table class="ai-md-table">' + thead + '<tbody>' + tbody + '</tbody></table>');
      i = j;
      continue;
    }
    var hm = /^(#{1,3})\s+(.+)$/.exec(ln);
    if (hm) { out.push('<b>' + aiMdInline(hm[2]) + '</b>'); i++; continue; }
    if (/^---+$/.test(ln.trim())) { out.push('<hr>'); i++; continue; }
    if (/^&gt;\s?/.test(ln)) {
      var quote = [];
      while (i < lines.length && /^&gt;\s?/.test(lines[i])) { quote.push(lines[i].replace(/^&gt;\s?/, '')); i++; }
      out.push('<blockquote>' + aiMdInline(quote.join('<br>')) + '</blockquote>');
      continue;
    }
    if (/^\d+[.)]\s+/.test(ln)) {
      var items = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i])) {
        items.push('<li>' + aiMdInline(lines[i].replace(/^\d+[.)]\s+/, '')) + '</li>'); i++;
      }
      out.push('<ol>' + items.join('') + '</ol>');
      continue;
    }
    if (/^[*-•]\s+/.test(ln)) {
      var items2 = [];
      while (i < lines.length && /^[*-•]\s+/.test(lines[i])) {
        items2.push('<li>' + aiMdInline(lines[i].replace(/^[*-•]\s+/, '')) + '</li>'); i++;
      }
      out.push('<ul>' + items2.join('') + '</ul>');
      continue;
    }
    if (ln.trim() === '') { i++; continue; }
    out.push(aiMdInline(ln));
    i++;
  }
  return out.join('<br>');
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

var AI_TAB_LEGACY = { overview: 'chat', insights: 'chat', tasks: 'approvals', knowledge: 'settings', history: 'chat' };

function aiSetTab(tab) {
  // v182 UX: 4 tabs only (chat / approvals / agents / settings). Old 9-tab
  // names keep working via this map so no caller breaks.
  var next = AI_TAB_LEGACY[tab] || tab;
  if (['chat', 'approvals', 'agents', 'settings'].indexOf(next) === -1) next = 'chat';
  aiState.tab = next;
  // Targeted update (fast UI): re-render ONLY the AI Center subtree instead
  // of the whole app. No network wait — data refreshes in the background.
  aiRerenderCenter();
  if (next === 'approvals' || next === 'settings') {
    aiRefreshDashboard();
    if (next === 'settings') aiRefreshPermissions();
  }
  if (next === 'chat') aiScrollChatBottom(true);
}

// Event delegation for the tab strip + quick-prompt chips: ONE handler on the
// container instead of a handler per button (fast UI, survives re-renders).
function aiTabBarClick(ev) {
  var t = ev && ev.target && ev.target.closest ? ev.target.closest('[data-ai-tab]') : null;
  if (t) aiSetTab(t.getAttribute('data-ai-tab'));
}

function aiQuickChipsClick(ev) {
  var t = ev && ev.target && ev.target.closest ? ev.target.closest('[data-ai-qp]') : null;
  if (t) aiQuickPromptIdx(parseInt(t.getAttribute('data-ai-qp'), 10));
}

function aiNewChat() {
  aiStopSpeak();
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
  aiSubmitPrompt(promptText);
}

function aiQuickPromptIdx(idx) {
  var q = AI_QUICK_PROMPTS[idx];
  if (!q) return;
  var hi = langIsHi(); // v186 Batch 2: was state.lang (never assigned in production)
  aiQuickPrompt(hi ? q.hi : q.en, q.ag);
}

function aiSubmitOmni(e) {
  if (e && e.preventDefault) e.preventDefault();
  var inp = $('aiOmniInput');
  var txt = inp ? inp.value.trim() : '';
  if (!txt) return false;
  if (inp) inp.value = '';
  aiState.agent = 'auto';
  aiSubmitPrompt(txt);
  return false;
}

function aiSubmitPrompt(promptText) {
  var msg = String(promptText || '').trim();
  if (!msg || aiState.sending) return false;
  aiState.tab = 'chat';
  if (typeof renderPage === 'function') renderPage();
  var inp = $('aiChatInput');
  if (inp) {
    inp.value = msg;
    aiSendChat(null);
  }
  return false;
}

// ---- Web Speech API Voice Input (hi-IN / en-IN) & Read-Aloud TTS (100% Free, Zero API Cost) ----
function aiGetVoiceLang() {
  // v186 Batch 2: was state.lang (never assigned in production), so the
  // voice always stayed hi-IN. setLang resets voiceLangSet, so a toggle
  // re-derives the voice from the new language on the next call.
  if (!aiState.voiceLangSet) {
    aiState.voiceLang = langIsHi() ? 'hi-IN' : 'en-IN';
    aiState.voiceLangSet = true;
  }
  return aiState.voiceLang || 'hi-IN';
}

function aiToggleVoiceLang() {
  aiState.voiceLangSet = true;
  aiState.voiceLang = aiGetVoiceLang() === 'hi-IN' ? 'en-IN' : 'hi-IN';
  try { if (typeof renderPage === 'function') renderPage(); } catch (e) {}
}

function aiToggleAutoSpeak() {
  aiState.autoSpeak = !aiState.autoSpeak;
  if (!aiState.autoSpeak) aiStopSpeak();
  try { if (typeof renderPage === 'function') renderPage(); } catch (e) {}
}

function aiStopCloudStream() {
  if (_aiCloudVoiceTimer) { clearTimeout(_aiCloudVoiceTimer); _aiCloudVoiceTimer = null; }
  try {
    if (_aiMediaStream && _aiMediaStream.getTracks) {
      _aiMediaStream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
    }
  } catch (e) {}
  _aiMediaStream = null;
}

function aiStopVoice(cancelCloud) {
  aiState.listening = false;
  aiState.interimText = '';
  try {
    if (_aiRecognition) { _aiRecognition.onend = null; _aiRecognition.stop(); }
  } catch (e) {}
  _aiRecognition = null;
  if (_aiMediaRecorder) {
    var mr = _aiMediaRecorder;
    if (cancelCloud) {
      mr.onstop = null;
      mr.ondataavailable = null;
      _aiMediaRecorder = null;
      _aiAudioChunks = [];
    }
    try { if (mr.state !== 'inactive') mr.stop(); } catch (e2) {}
    if (cancelCloud) aiStopCloudStream();
  } else if (cancelCloud) {
    aiStopCloudStream();
  }
}

function aiCancelVoice() {
  aiStopVoice(true);
  aiState.transcribing = false;
  if (typeof renderPage === 'function') renderPage();
}

function aiStartCloudVoice(targetInputId, hi) {
  var md = (typeof navigator !== 'undefined') && navigator.mediaDevices;
  if (!md || typeof md.getUserMedia !== 'function' || typeof MediaRecorder === 'undefined') {
    if (typeof toast === 'function') {
      toast(hi ? 'इस ब्राउज़र में माइक रिकॉर्डिंग उपलब्ध नहीं है — कृपया टाइप करें।' : 'Microphone recording is not available in this browser — please type.');
    }
    return;
  }
  aiStopSpeak();
  if (aiState.tab !== 'chat') aiState.tab = 'chat';
  _aiCloudVoiceTarget = targetInputId || 'aiChatInput';
  md.getUserMedia({ audio: true }).then(function (stream) {
    _aiMediaStream = stream;
    _aiAudioChunks = [];
    var mime = '';
    var candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
    if (typeof MediaRecorder.isTypeSupported === 'function') {
      for (var i = 0; i < candidates.length; i++) {
        if (MediaRecorder.isTypeSupported(candidates[i])) { mime = candidates[i]; break; }
      }
    }
    var mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    _aiMediaRecorder = mr;
    mr.ondataavailable = function (ev) {
      if (ev && ev.data && ev.data.size > 0) _aiAudioChunks.push(ev.data);
    };
    mr.onstop = function () {
      var chunks = _aiAudioChunks.slice();
      var recMime = (mr && mr.mimeType) || mime || 'audio/webm';
      _aiMediaRecorder = null;
      _aiAudioChunks = [];
      aiStopCloudStream();
      aiState.listening = false;
      var blob = new Blob(chunks, { type: recMime });
      if (!blob || blob.size < 200) {
        aiState.transcribing = false;
        aiState.interimText = '';
        if (typeof renderPage === 'function') renderPage();
        if (typeof toast === 'function') toast(hi ? 'कोई आवाज़ रिकॉर्ड नहीं हुई — कृपया फिर से बोलें।' : 'No audio captured — please tap Speak and talk clearly.');
        return;
      }
      var baseUrl = (typeof SB_URL !== 'undefined' && SB_URL) ? SB_URL.replace(/\/+$/, '') : '';
      if (!baseUrl) {
        aiState.transcribing = false;
        aiState.interimText = '';
        if (typeof renderPage === 'function') renderPage();
        if (typeof toast === 'function') toast(hi ? 'वॉइस ट्रांसक्रिप्शन के लिए ऑनलाइन कनेक्शन ज़रूरी है।' : 'Online connection is required for voice transcription.');
        return;
      }
      aiState.transcribing = true;
      aiState.interimText = hi ? '✨ आवाज़ को टेक्स्ट में बदल रहा है…' : '✨ Transcribing your voice…';
      if (typeof renderPage === 'function') renderPage();
      var reader = new FileReader();
      reader.onloadend = function () {
        var dataUrl = String(reader.result || '');
        var comma = dataUrl.indexOf(',');
        var b64 = comma !== -1 ? dataUrl.slice(comma + 1) : dataUrl;
        aiFetchJsonWithRetry(baseUrl + '/functions/v1/ai-transcribe', 'POST', {
          audioBase64: b64,
          mimeType: recMime.split(';')[0],
          lang: aiGetVoiceLang()
        }).then(function (r) {
          aiState.transcribing = false;
          aiState.interimText = '';
          var transcript = (r && r.ok && r.data && r.data.ok && typeof r.data.transcript === 'string') ? r.data.transcript.trim() : '';
          if (transcript) {
            var el = $(_aiCloudVoiceTarget) || $('aiChatInput') || $('aiOmniInput');
            if (el) el.value = transcript;
            aiSubmitPrompt(transcript);
          } else {
            if (typeof renderPage === 'function') renderPage();
            var errCode = (r && r.data && r.data.error) || '';
            if (typeof toast === 'function') {
              toast(errCode ? aiFriendlyError(errCode) : (hi ? 'आवाज़ स्पष्ट नहीं सुनाई दी — कृपया दोबारा बोलें।' : 'Could not hear clearly — please try again.'));
            }
          }
        }).catch(function () {
          aiState.transcribing = false;
          aiState.interimText = '';
          if (typeof renderPage === 'function') renderPage();
          if (typeof toast === 'function') toast(hi ? 'नेटवर्क त्रुटि — कृपया इंटरनेट कनेक्शन जाँचें।' : 'Network error — please check your internet connection.');
        });
      };
      reader.readAsDataURL(blob);
    };
    mr.start();
    aiState.listening = true;
    aiState.transcribing = false;
    aiState.interimText = hi ? 'रिकॉर्डिंग चालू… बोलें और फिर "रोकें" दबाएँ' : 'Recording… speak now, then tap Stop';
    if (typeof renderPage === 'function') renderPage();
    _aiCloudVoiceTimer = setTimeout(function () {
      if (_aiMediaRecorder && _aiMediaRecorder.state === 'recording') aiStopVoice(false);
    }, 20000);
  }).catch(function (err) {
    aiStopVoice(true);
    if (typeof renderPage === 'function') renderPage();
    var nm = (err && err.name) || '';
    if (typeof toast === 'function') {
      toast((nm === 'NotAllowedError' || nm === 'PermissionDeniedError')
        ? (hi ? 'कृपया ब्राउज़र एड्रेस बार में माइक (Microphone) की अनुमति Allow करें।' : 'Please allow Microphone permission in your browser address bar.')
        : (hi ? 'माइक शुरू नहीं हो सका — कृपया माइक कनेक्शन और अनुमति जाँचें।' : 'Could not start microphone — please check mic connection and permission.'));
    }
  });
}

function aiToggleVoice(targetInputId) {
  var hi = langIsHi(); // v186 Batch 2: was state.lang (never assigned in production)
  // v182 Phase 4: debounce — a double-tap on the mic must not start/stop
  // two recognition sessions back to back.
  var _now = Date.now();
  if (_now - _aiVoiceLastToggle < 400) return;
  _aiVoiceLastToggle = _now;
  if (aiState.transcribing) return;
  if (aiState.listening) {
    // v201: if Cloud Mic (MediaRecorder) is recording, stopping triggers transcribe + send
    if (_aiMediaRecorder && _aiMediaRecorder.state === 'recording') {
      aiStopVoice(false);
      return;
    }
    // v199: if user taps Stop after speaking, preserve & submit captured speech instead of discarding it
    var captured = String(aiState.interimText || '').trim();
    if (!captured) {
      var curInp = $(targetInputId || 'aiChatInput') || $('aiChatInput') || $('aiOmniInput');
      if (curInp && curInp.value) captured = String(curInp.value).trim();
    }
    aiStopVoice(true);
    if (captured) aiSubmitPrompt(captured);
    else if (typeof renderPage === 'function') renderPage();
    return;
  }
  var SR = (typeof window !== 'undefined') && (window.SpeechRecognition || window.webkitSpeechRecognition);
  if (!SR || aiState.useCloudVoice) {
    aiStartCloudVoice(targetInputId, hi);
    return;
  }
  aiStopSpeak();
  if (aiState.tab !== 'chat') aiState.tab = 'chat';
  try {
    var rec = new SR();
    _aiRecognition = rec;
    rec.lang = aiGetVoiceLang();
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;

    var finalTranscript = '';

    rec.onresult = function (ev) {
      var interim = '';
      for (var i = ev.resultIndex; i < ev.results.length; i++) {
        var piece = (ev.results[i][0] && ev.results[i][0].transcript) || '';
        if (ev.results[i].isFinal) finalTranscript += piece + ' ';
        else interim += piece;
      }
      var liveText = (finalTranscript + interim).trim();
      aiState.interimText = liveText;
      var el = $(targetInputId || 'aiChatInput') || $('aiChatInput') || $('aiOmniInput');
      if (el) el.value = liveText;
      var stEl = $('aiVoiceStatusText');
      if (stEl) stEl.textContent = liveText || (hi ? 'सुन रहा है… बोलिए' : 'Listening… speak now');
    };

    rec.onerror = function (ev) {
      var code = ev && ev.error ? ev.error : 'error';
      aiStopVoice(true);
      // v201: Chromium webviews / Brave / Edge often fail native Web Speech API with 'network'
      // or 'service-not-allowed'. Seamlessly switch to universal Cloud Mic (MediaRecorder + Gemini)!
      if (code === 'network' || code === 'service-not-allowed') {
        aiState.useCloudVoice = true;
        if (typeof toast === 'function') {
          toast(hi ? 'AI क्लाउड माइक चालू किया गया — अब बोलें और "रोकें" दबाएँ।' : 'Switched to AI Cloud Mic — speak now, then tap Stop.');
        }
        aiStartCloudVoice(targetInputId, hi);
        return;
      }
      if (typeof renderPage === 'function') renderPage();
      if (code !== 'aborted' && typeof toast === 'function') {
        var msg = (code === 'not-allowed')
          ? (hi ? 'कृपया ब्राउज़र एड्रेस बार में माइक (Microphone) की अनुमति Allow करें।' : 'Please allow Microphone permission in your browser address bar.')
          : code === 'audio-capture'
          ? (hi ? 'माइक किसी दूसरे ऐप/कॉल में व्यस्त है या उपलब्ध नहीं है।' : 'Microphone is busy in another app/call or not available.')
          : code === 'no-speech'
          ? (hi ? 'कोई आवाज़ सुनाई नहीं दी — माइक दबाकर साफ़ बोलें।' : 'No speech detected — tap Speak and talk clearly.')
          : (hi ? 'वॉइस इनपुट त्रुटि (' + code + ') — कृपया दोबारा बोलें।' : 'Voice input error (' + code + ') — please try again.');
        toast(msg);
      }
    };

    rec.onend = function () {
      var spoken = (finalTranscript || aiState.interimText || '').trim();
      aiStopVoice(true);
      if (spoken) {
        aiSubmitPrompt(spoken);
      } else if (typeof renderPage === 'function') {
        renderPage();
      }
    };

    // v199: start recognition FIRST inside the synchronous click gesture before renderPage() rebuilds DOM
    rec.start();
    aiState.listening = true;
    aiState.interimText = '';
    if (typeof renderPage === 'function') renderPage();
  } catch (eStart) {
    aiStopVoice(true);
    aiState.useCloudVoice = true;
    aiStartCloudVoice(targetInputId, hi);
  }
}

function aiStopSpeak() {
  aiState.speakingIdx = -1;
  try {
    if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.cancel();
  } catch (e) {}
}

function aiSpeakMsg(idx) {
  var hi = langIsHi(); // v186 Batch 2: was state.lang (never assigned in production)
  if (typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
    if (typeof toast === 'function') toast(hi ? 'इस ब्राउज़र में स्पीकर (Read Aloud) उपलब्ध नहीं है।' : 'Read-aloud speech is not supported in this browser.');
    return;
  }
  if (aiState.speakingIdx === idx) {
    aiStopSpeak();
    if (typeof renderPage === 'function') renderPage();
    return;
  }
  var ms = aiState.messages[idx];
  if (!ms || !ms.content) return;
  aiStopSpeak();
  var plain = String(ms.content).replace(/[*#`•_>-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!plain) return;
  try {
    var ut = new SpeechSynthesisUtterance(plain.slice(0, 1800));
    ut.lang = /[\u0900-\u097F]/.test(plain) ? 'hi-IN' : 'en-IN';
    ut.rate = 1.0;
    aiState.speakingIdx = idx;
    ut.onend = function () { aiState.speakingIdx = -1; if (typeof renderPage === 'function') renderPage(); };
    ut.onerror = function () { aiState.speakingIdx = -1; if (typeof renderPage === 'function') renderPage(); };
    window.speechSynthesis.speak(ut);
    if (typeof renderPage === 'function') renderPage();
  } catch (eSp) {
    aiState.speakingIdx = -1;
  }
}

function aiCopyMsg(idx) {
  var hi = langIsHi(); // v186 Batch 2: was state.lang (never assigned in production)
  var ms = aiState.messages[idx];
  if (!ms || !ms.content) return;
  var txt = String(ms.content);
  try {
    if (navigator && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function () {
        if (typeof toast === 'function') toast(hi ? '✓ कॉपी हो गया' : '✓ Copied to clipboard');
      }).catch(function () {});
      return;
    }
  } catch (e) {}
  if (typeof toast === 'function') toast(hi ? 'कॉपी उपलब्ध नहीं है' : 'Clipboard unavailable');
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
  var hi = langIsHi(); // v186 Batch 2: was state.lang (never assigned in production)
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
    lang: langIsHi() ? 'hi' : 'en',
    // v182 Phase 0 defects #2/#3/#11: send school context with every call.
    // Informational only — the server anchors on its own DB/clock and never
    // trusts these values for identity (see _shared/auth.ts).
    schoolName: (typeof db !== 'undefined' && db.profile && db.profile.name) || '',
    schoolCode: (typeof db !== 'undefined' && db.profile && db.profile.schoolCode) || '',
    todayIst: aiIstToday().iso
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
        stagedApproval: r.data.stagedApproval || null,
        toolCalls: r.data.toolCalls || null
      });
      if (typeof renderPage === 'function') renderPage();
      aiScrollChatBottom(true);
      if (aiState.autoSpeak) aiSpeakMsg(aiState.messages.length - 1);
      // Sync the usage counter from the server so it never lies (defect #10).
      aiRefreshDashboard();
    } else {
      var errCode = (r.data && r.data.error) || ('HTTP ' + r.status);
      var needRelogin = (errCode === 'session_expired_relogin' || errCode === 'unauthorized' || errCode === 'no_active_cloud_session');
      aiState.messages.push({
        sender: 'assistant',
        agent: 'system',
        content: aiFriendlyError(errCode),
        reloginBtn: needRelogin
      });
      if (typeof renderPage === 'function') renderPage();
      aiScrollChatBottom(true);
    }
  }).catch(function () {
    aiState.sending = false;
    var hi = langIsHi(); // v186 Batch 2: was state.lang (never assigned in production)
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
          return Object.assign({}, m, { stagedApproval: Object.assign({}, m.stagedApproval, { status: newStatus, verified: r.data.verified === true, draftOnly: r.data.draftOnly === true }) });
        }
        return m;
      });
      if (typeof sbSyncScheduleFlush === 'function') sbSyncScheduleFlush();
      if (typeof toast === 'function') toast('✓ ' + t('aiActionDone') + ' ' + newStatus);
    } else {
      var code = (r.data && r.data.error) || 'failed';
      if (typeof toast === 'function') toast(aiFriendlyError(code));
    }
    if (typeof renderPage === 'function') renderPage();
  }).catch(function () {
    if (typeof toast === 'function') toast(t('aiNetworkError'));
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
      aiState.approvalsLoaded = true; // v185 Q-5: the dashboard payload resolved — counts from here on are real, not the initial []
      aiState.usageLoaded = true; // v186 Batch 2: the usage payload resolved too — monthCount / cost are real now
      if (Array.isArray(d.tasks)) aiState.tasks = d.tasks;
      if (Array.isArray(d.conversations)) aiState.history = d.conversations;
      if (Array.isArray(d.documents)) aiState.docs = d.documents;
      if (typeof state !== 'undefined' && state.view === 'ai' && typeof renderPage === 'function') renderPage();
    }
  }).catch(function () {
    aiState.loadingDash = false;
  });
}

// v182 Phase 3: 3-state automation permissions (Ask / Always Allow / Not
// Allow, default Ask) + global kill switch. Optimistic UI: the button flips
// at once, the server confirms after; on failure the old value comes back.
function aiRerenderCenter() {
  var root = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById('aiCenterRoot') : null;
  if (root && typeof root.outerHTML === 'string') {
    root.outerHTML = aiCenterPage();
  } else if (typeof renderPage === 'function') {
    renderPage();
  }
}

function aiRefreshPermissions() {
  var baseUrl = (typeof SB_URL !== 'undefined' && SB_URL) ? SB_URL.replace(/\/+$/, '') : '';
  if (!baseUrl || aiState.permissions.loading) return;
  aiState.permissions.loading = true;
  aiFetchJsonWithRetry(baseUrl + '/functions/v1/ai-permissions', 'GET').then(function (r) {
    aiState.permissions.loading = false;
    var d = r && r.data;
    if (r.ok && d && d.ok) {
      aiState.permissions.tasks = d.permissions || {};
      aiState.permissions.paused = d.paused === true;
      aiState.permissions.loaded = true;
      if (aiState.tab === 'settings') aiRerenderCenter();
    }
  }).catch(function () {
    aiState.permissions.loading = false;
  });
}

function aiSetTaskPermission(taskKey, permission) {
  var prev = (aiState.permissions.tasks || {})[taskKey] || 'ask';
  aiState.permissions.tasks = Object.assign({}, aiState.permissions.tasks, { [taskKey]: permission });
  aiRerenderCenter();
  var baseUrl = (typeof SB_URL !== 'undefined' && SB_URL) ? SB_URL.replace(/\/+$/, '') : '';
  if (!baseUrl) return;
  aiFetchJsonWithRetry(baseUrl + '/functions/v1/ai-permissions', 'POST', { taskKey: taskKey, permission: permission }).then(function (r) {
    if (r.ok && r.data && r.data.ok) {
      if (typeof toast === 'function') toast('✓ ' + t('aiPermSaved'));
    } else {
      aiState.permissions.tasks = Object.assign({}, aiState.permissions.tasks, { [taskKey]: prev });
      aiRerenderCenter();
      if (typeof toast === 'function') toast(aiFriendlyError((r.data && r.data.error) || 'failed'));
    }
  }).catch(function () {
    aiState.permissions.tasks = Object.assign({}, aiState.permissions.tasks, { [taskKey]: prev });
    aiRerenderCenter();
    if (typeof toast === 'function') toast(t('aiNetworkError'));
  });
}

function aiSetKillSwitch(paused) {
  var prev = aiState.permissions.paused;
  aiState.permissions.paused = paused;
  aiRerenderCenter();
  var baseUrl = (typeof SB_URL !== 'undefined' && SB_URL) ? SB_URL.replace(/\/+$/, '') : '';
  if (!baseUrl) return;
  aiFetchJsonWithRetry(baseUrl + '/functions/v1/ai-permissions', 'POST', { paused: paused }).then(function (r) {
    if (r.ok && r.data && r.data.ok) {
      if (typeof toast === 'function') toast(paused ? t('aiPaused') : t('aiResumed'));
    } else {
      aiState.permissions.paused = prev;
      aiRerenderCenter();
      if (typeof toast === 'function') toast(aiFriendlyError((r.data && r.data.error) || 'failed'));
    }
  }).catch(function () {
    aiState.permissions.paused = prev;
    aiRerenderCenter();
    if (typeof toast === 'function') toast(t('aiNetworkError'));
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
          at: m.created_at || '',
          stagedApproval: (m.structured_json && m.structured_json.stagedApproval) || null
        };
      });
      aiState.tab = 'chat';
      if (typeof renderPage === 'function') renderPage();
      setTimeout(function () {
        try {
          var box = document.querySelector && document.querySelector('.ai-chat-box');
          if (box) box.scrollTop = 0;
        } catch (e) {}
      }, 30);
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
  if (!title || txt.length < 20) { if (typeof toast === 'function') toast(t('aiTitleChars')); return false; }
  if (!baseUrl) { if (typeof toast === 'function') toast(t('aiOnlineRequired')); return false; }
  aiFetchJsonWithRetry(baseUrl + '/functions/v1/ai-knowledge-search', 'POST', {
    action: 'upload', title: title, category: cat, access_level: lvl, text: txt
  }).then(function (r) {
    var d = r && r.data;
    if (r.ok && d && d.ok && d.document) {
      aiState.docs.unshift(d.document);
      if ($('aiDocTitle')) $('aiDocTitle').value = '';
      if ($('aiDocText')) $('aiDocText').value = '';
      if (typeof toast === 'function') toast('✓ ' + t('aiDocIndexed').replace('{n}', String(d.chunksCreated || 0)));
      if (typeof renderPage === 'function') renderPage();
    } else {
      var code = (d && d.error) || 'error';
      if (typeof toast === 'function') toast(t('aiUploadFailed') + ': ' + aiFriendlyError(code));
    }
  }).catch(function () { if (typeof toast === 'function') toast(t('aiNetworkError')); });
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
      if (typeof toast === 'function') toast('✓ ' + t('aiDocDeleted'));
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
    aiRefreshPermissions();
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
  // Phase 1: show the verification evidence on the card itself — a write is
  // only reported done after it was re-read from the database.
  var verifyLine = '';
  if (st === 'executed' && ap.draftOnly) {
    verifyLine = '<div class="muted mt-8">✓ ' + (hi ? 'ड्राफ्ट अप्रूव हुआ — कुछ भी भेजा नहीं गया।' : 'Draft approved — nothing was sent.') + '</div>';
  } else if (st === 'executed' && ap.verified) {
    verifyLine = '<div class="muted mt-8">✓ ' + (hi ? 'डेटाबेस में सत्यापित — काम हो गया।' : 'Verified in the database — done.') + '</div>';
  }
  return '<div class="notice mt-10"><div class="head-row"><b>🛡️ ' + esc(ap.preview_summary || ap.action_type || 'Proposed Action') + '</b><span class="badge ' + badge + '">' + esc(st) + '</span></div>' + verifyLine + btns + '</div>';
}

function aiActionLabel(actionType, hi) {
  var map = {
    create_notice: hi ? '📢 नोटिस पब्लिश' : '📢 Publish Notice',
    assign_homework: hi ? '📝 होमवर्क दें' : '📝 Assign Homework',
    create_task: hi ? '✅ AI टास्क' : '✅ Create Task',
    draft_fee_reminder: hi ? '💰 फीस रिमाइंडर' : '💰 Fee Reminder',
    mark_attendance: hi ? '📋 उपस्थिति दर्ज' : '📋 Mark Attendance',
    add_student: hi ? '🎒 नया छात्र जोड़ें' : '🎒 Add Student',
    record_fee_payment: hi ? '💵 फीस भुगतान दर्ज' : '💵 Record Fee Payment',
    create_exam: hi ? '📊 परीक्षा बनाएँ' : '📊 Create Exam'
  };
  return map[actionType] || String(actionType || 'Action').replace(/_/g, ' ');
}

function aiIconSvg(kind) {
  if (kind === 'mic') return '<svg class="ai-ic-svg" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/></svg>';
  if (kind === 'stop') return '<svg class="ai-ic-svg" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
  if (kind === 'vol') return '<svg class="ai-ic-svg" viewBox="0 0 24 24" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a9 9 0 0 1 0 14"/></svg>';
  if (kind === 'mute') return '<svg class="ai-ic-svg" viewBox="0 0 24 24" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>';
  if (kind === 'copy') return '<svg class="ai-ic-svg" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  return '';
}

function aiExtractQuizJson(text) {
  var s = String(text || '');
  var m = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(s);
  var raw = m ? m[1].trim() : '';
  if (!raw) {
    var i1 = s.indexOf('['), i2 = s.lastIndexOf(']');
    if (i1 !== -1 && i2 > i1) raw = s.slice(i1, i2 + 1).trim();
  }
  if (!raw || raw[0] !== '[') return null;
  if (typeof parseBulkQuestions === 'function') {
    var parsed = parseBulkQuestions(raw);
    return (parsed && parsed.questions && parsed.questions.length) ? parsed.questions : null;
  }
  return null;
}

function aiImportMsgToOnlineTest(idx) {
  var ms = (aiState.messages || [])[idx];
  if (!ms) return;
  var qs = aiExtractQuizJson(ms.content);
  if (!qs || !qs.length) {
    toast(langIsHi() ? 'इस उत्तर में वैध JSON प्रश्न नहीं मिले' : 'No valid JSON questions found in this reply');
    return;
  }
  if (typeof otNewTest === 'function' && typeof otState !== 'undefined') {
    go('onlineTests');
    otNewTest();
    if (otState.draftTest) {
      otState.draftTest.title = langIsHi() ? 'AI जेनरेटेड ऑनलाइन टेस्ट' : 'AI Generated Online Test';
      otState.draftTest.questions = qs;
      otState.draftTest.totalMarks = typeof otCalcTotalMarks === 'function' ? otCalcTotalMarks(qs) : qs.length;
      renderPage();
      toast(langIsHi() ? qs.length + ' AI प्रश्न ऑनलाइन टेस्ट में लोड हो गए!' : qs.length + ' AI questions loaded into Online Tests!');
    }
  }
}

function aiResetPermsSafeMode() {
  var hi = langIsHi();
  var run = function () {
    AI_AUTOMATION_TASKS.forEach(function (tk) {
      aiSetTaskPermission(tk.id, 'ask');
    });
    toast(hi ? 'सभी नियम सुरक्षित मोड (Ask) पर रीसेट हो गए' : 'All automation rules reset to Safe Mode (Ask)');
  };
  if (typeof confirmModal === 'function') {
    confirmModal({
      title: hi ? 'सेफ़ मोड रीसेट?' : 'Reset All Rules to Ask?',
      body: hi ? 'सभी ऑटोमेशन कार्यों को "पूछें (Ask)" मोड पर सेट किया जाएगा।' : 'Set every automation task back to "Ask" (require approval before running).',
      confirmLabel: hi ? 'हाँ, रीसेट करें' : 'Reset to Ask',
      onConfirm: run
    });
  } else {
    run();
  }
}

function aiApproveAllPending() {
  var hi = langIsHi();
  var pend = (aiState.approvals || []).filter(function (a) { return a.status === 'pending'; });
  if (!pend.length) return;
  var run = function () {
    pend.forEach(function (ap) { aiDecideApproval(ap.id, 'approve'); });
  };
  if (typeof confirmModal === 'function') {
    confirmModal({
      title: hi ? pend.length + ' पेंडिंग अप्रूवल लागू करें?' : 'Approve All ' + pend.length + ' Pending Actions?',
      body: hi ? 'ये सभी प्रस्तावित कार्य लागू हो जाएँगे (बाद में Rollback उपलब्ध रहेगा)।' : 'All pending AI-proposed actions will be executed (Rollback remains available).',
      confirmLabel: hi ? '✓ सभी अप्रूव करें' : '✓ Approve All',
      onConfirm: run
    });
  } else {
    run();
  }
}

function aiVoiceControlsHtml(inputId, hi) {
  var vLang = aiGetVoiceLang();
  var micLbl = aiState.listening ? (aiIconSvg('stop') + (hi ? ' रोकें' : ' Stop')) : (aiIconSvg('mic') + (hi ? ' बोलें' : ' Speak'));
  var langLbl = vLang === 'hi-IN' ? 'हिंदी' : 'EN';
  return '<button type="button" class="ai-mic-btn' + (aiState.listening ? ' listening' : '') + '" onclick="aiToggleVoice(\'' + inputId + '\')" title="' + (hi ? 'बोलकर पूछें' : 'Speak your command') + '">' + micLbl + '</button>' +
    '<button type="button" class="ai-voice-lang" onclick="aiToggleVoiceLang()" title="' + (hi ? 'वॉइस भाषा बदलें' : 'Switch voice language') + '">' + langLbl + '</button>';
}

function aiVoiceStatusHtml(hi) {
  if (!aiState.listening && !aiState.transcribing) return '';
  var label = aiState.transcribing
    ? (aiState.interimText || (hi ? '✨ आवाज़ को टेक्स्ट में बदल रहा है…' : '✨ Transcribing your voice…'))
    : (aiState.interimText || (hi ? 'सुन रहा है… हिंदी या अंग्रेज़ी में बोलिए' : 'Listening… speak in Hindi or English'));
  return '<div class="ai-voice-status"><span id="aiVoiceStatusText">🎙️ ' + esc(label) + '</span>' +
    (aiState.listening ? '<button type="button" class="ai-mini-btn" onclick="aiCancelVoice()" title="' + (hi ? 'रद्द करें' : 'Cancel') + '">✕</button>' : '') +
  '</div>';
}

function aiCenterPage() {
  // v182 UX: 4 tabs only (chat / approvals / agents / settings). Legacy 9-tab
  // names map here too (not just in aiSetTab) so direct aiState.tab assignment
  // in tests and old callers keeps working.
  aiState.tab = AI_TAB_LEGACY[aiState.tab] || aiState.tab;
  aiEnsureLoaded();
  var hi = langIsHi(); // v186 Batch 2: was state.lang (never assigned in production)
  var allowed = aiAllowedAgents();
  var m = aiRealSchoolMetrics();
  var pendApprCount = (aiState.approvals || []).filter(function (a) { return a.status === 'pending'; }).length;
  // v185 Q-5: until the first dashboard load resolves, the count is
  // unknown — render "—" in the tab label (and the stat below), never a
  // false 0. Once loaded the count is ALWAYS shown (even 0, muted) so
  // the tab bar never shifts width when the count arrives.
  var apprCountHtml = aiState.approvalsLoaded
    ? '<span class="ai-tab-count' + (pendApprCount ? ' ai-approval-pulse' : ' zero') + '">(' + pendApprCount + ')</span>'
    : '<span class="ai-tab-count">—</span>';
  var tabs = [
    ['chat',      '💬', hi ? 'चैट' : 'Chat', ''],
    ['approvals', '🛡️', hi ? 'अप्रूवल' : 'Approvals', apprCountHtml],
    ['agents',    '🤖', hi ? 'एजेंट्स' : 'Agents', ''],
    ['settings',  '⚙️', hi ? 'सेटिंग्स' : 'Settings', '']
  ];
  var tabBar = '<div class="tabs ai-tabs mb-12" onclick="aiTabBarClick(event)">' + tabs.map(function (tb) {
    return '<button type="button" class="tab-btn' + (aiState.tab === tb[0] ? ' on' : '') + '" data-ai-tab="' + tb[0] + '"><span class="ai-tab-ic">' + tb[1] + '</span> ' + esc(tb[2]) + (tb[3] ? ' ' + tb[3] : '') + '</button>';
  }).join('') + '</div>';

  var hero = '<div class="ai-hero ai-hero-compact"><div><span class="ai-badge">✨ ENTERPRISE AI OS • VOICE + TEXT</span><h2>' + (hi ? 'School Saathi AI कमांड सेंटर' : 'School Saathi AI Command Center') + '</h2>' +
    '<p>' + (hi ? 'एक ही जगह से बोलकर (हिंदी/अंग्रेज़ी) या लिखकर स्कूल का हर काम करवाएँ — हर बदलाव आपकी अनुमति से ही लागू होगा।' : 'Speak (Hindi/English) or type from one workspace to run any school task — every write action requires your approval.') + '</p></div>' +
    '<div class="toolbar"><button type="button" class="btn ai-gold-btn" onclick="aiToggleVoice(\'aiOmniInput\')">' + aiIconSvg('mic') + (hi ? ' बोलकर पूछें' : ' Speak Command') + '</button>' +
    '<button type="button" class="btn ghost btn-hero" onclick="aiSetTab(\'chat\')">💬 ' + (hi ? 'चैट खोलें' : 'Open Chat') + '</button></div></div>';

  var content = '';
  if (aiState.tab === 'chat') {
    var omniCard = '<div class="ai-omni-card">' +
      '<div class="ai-omni-head"><div class="ai-omni-title">' + aiIconSvg('mic') + ' ' + (hi ? 'एक ही जगह से बोलें या टाइप करें' : 'Speak or Type Anything — All Agents Auto-Routed') + '</div>' +
      '<button type="button" class="ai-mini-btn" onclick="aiToggleAutoSpeak()">' + (aiState.autoSpeak ? aiIconSvg('vol') + ' ' + (hi ? 'ऑटो-स्पीक चालू' : 'Auto-Speak ON') : aiIconSvg('mute') + ' ' + (hi ? 'ऑटो-स्पीक बंद' : 'Auto-Speak OFF')) + '</button></div>' +
      '<form class="ai-omni-form" onsubmit="return aiSubmitOmni(event)">' +
        aiVoiceControlsHtml('aiOmniInput', hi) +
        '<input id="aiOmniInput" type="text" placeholder="' + (hi ? 'जैसे: "कल शीतकालीन अवकाश का नोटिस लिखो" या "कक्षा 8 के 10 MCQ बनाओ"…' : 'e.g. "Draft a winter holiday notice in Hindi & English" or "Give today\'s briefing"…') + '">' +
        '<button type="submit" class="btn ai-gold-btn">✨ ' + (hi ? 'पूछें' : 'Ask AI') + '</button>' +
      '</form>' +
      aiVoiceStatusHtml(hi) +
    '</div>';

    var catCardsHtml = AI_PROMPT_CATEGORIES.map(function (cat) {
      var items = [];
      AI_QUICK_PROMPTS.forEach(function (q, idx) {
        if (q.cat === cat.id && allowed.some(function (a) { return a.id === q.ag; })) {
          var txt = hi ? q.hi : q.en;
          items.push('<button type="button" class="ai-prompt-chip" data-ai-qp="' + idx + '">✨ ' + esc(txt) + '</button>');
        }
      });
      if (!items.length) return '';
      return '<div class="ai-cat-card"><div class="ai-cat-title">' + cat.ic + ' ' + esc(hi ? cat.hi : cat.en) + '</div>' + items.join('') + '</div>';
    }).filter(Boolean).join('');

    var quickSection = catCardsHtml
      ? '<div class="ai-cat-grid" onclick="aiQuickChipsClick(event)">' + catCardsHtml + '</div>'
      : '<div class="card"><button type="button" class="ai-prompt-chip" onclick="aiScrollChatBottom(true)">💬 ' + (hi ? 'अपने बच्चे की उपस्थिति, होमवर्क और फीस के बारे में पूछें' : 'Ask about your child\'s attendance, homework & fees') + '</button></div>';

    // v186 Batch 2 (M-3): the local metrics come from the first sync — until
    // it finishes, skeleton values, never a false 0 (same rule as the dashboard).
    var dashLoading186 = (typeof sbFirstLoadPending !== 'undefined' && sbFirstLoadPending);
    var skVal = '<span class="skeleton sk-line">&nbsp;</span>';
    var statsHtml = '<div class="stats">' +
      '<div class="stat"><div class="ic blue">🎒</div><div><div class="lbl">' + (hi ? 'नामांकित छात्र' : 'Enrolled Students') + '</div><div class="val">' + (dashLoading186 ? skVal : m.students) + '</div></div></div>' +
      '<div class="stat"><div class="ic green">💰</div><div><div class="lbl">' + (hi ? 'कुल फीस वसूली' : 'Fees Collected') + '</div><div class="val">' + (dashLoading186 ? skVal : (typeof inr === 'function' ? inr(m.collected) : '₹' + m.collected)) + '</div></div></div>' +
      '<div class="stat"><div class="ic orange">⏳</div><div><div class="lbl">' + (hi ? 'बकाया फीस' : 'Pending Dues') + '</div><div class="val">' + (dashLoading186 ? skVal : (typeof inr === 'function' ? inr(m.pending) : '₹' + m.pending)) + '</div></div></div>' +
      '<div class="stat pointer" onclick="aiSetTab(\'approvals\')"><div class="ic blue">🛡️</div><div><div class="lbl">' + (hi ? 'पेंडिंग अप्रूवल' : 'Pending Approvals') + '</div><div class="val">' + (aiState.approvalsLoaded ? pendApprCount : '—') + '</div></div></div>' +
    '</div>';

    // Insights (old Insights tab) are now summary cards on the main Chat view.
    var totalFees = m.collected + m.pending;
    var feePct = totalFees > 0 ? Math.round((m.collected / totalFees) * 100) : null;
    var insightsStrip = '<div class="ai-insights-head">📊 ' + (hi ? 'लाइव स्कूल इनसाइट्स (असली डेटा)' : 'Live School Insights (Real Data Only)') + '</div>' +
      '<div class="stats">' +
      '<div class="stat"><div class="ic green">📈</div><div><div class="lbl">' + (hi ? 'फीस वसूली दर' : 'Fee Collection Rate') + '</div><div class="val">' + (dashLoading186 ? skVal : (feePct !== null ? feePct + '%' : '—')) + '</div></div></div>' +
      '<div class="stat"><div class="ic blue">🗓️</div><div><div class="lbl">' + (hi ? 'अटेंडेंस दर्ज दिन' : 'Attendance Days Recorded') + '</div><div class="val">' + (dashLoading186 ? skVal : m.attDays) + '</div></div></div>' +
      '<div class="stat"><div class="ic orange">⏳</div><div><div class="lbl">' + (hi ? 'पेंडिंग एडमिशन आवेदन' : 'Pending Admission Requests') + '</div><div class="val">' + (dashLoading186 ? skVal : m.pendAdm) + '</div></div></div>' +
      '<div class="stat"><div class="ic blue">📢</div><div><div class="lbl">' + (hi ? 'सक्रिय नोटिस' : 'Active Notices') + '</div><div class="val">' + (dashLoading186 ? skVal : m.notices) + '</div></div></div>' +
    '</div>';

    var agentOpts = '<option value="auto"' + (aiState.agent === 'auto' ? ' selected' : '') + '>' + (hi ? '✨ ऑटो-रूट' : '✨ Auto-Route') + '</option>' +
      allowed.map(function (a) {
        return '<option value="' + a.id + '"' + (aiState.agent === a.id ? ' selected' : '') + '>' + a.ic + ' ' + esc(hi ? a.hi : a.en) + '</option>';
      }).join('');
    var msgsHtml = aiState.messages.length
      ? aiState.messages.map(function (ms, idx) {
          var isU = ms.sender === 'user';
          var relog = ms.reloginBtn && typeof logout === 'function'
            ? '<div class="mt-8"><button type="button" class="btn sm" onclick="logout()">🔑 ' + (hi ? 'फिर से लॉगिन करें' : 'Sign In Again') + '</button></div>'
            : '';
          var apprCard = (!isU && ms.stagedApproval) ? aiRenderStagedApprovalBox(ms.stagedApproval, hi) : '';
          // CORE loop: show which tools ran (verified DB values) — action cards.
          var toolLine = (!isU && ms.toolCalls && ms.toolCalls.length)
            ? '<div class="ai-msg-actions"><span class="muted">🔧 ' + ms.toolCalls.map(function (tc) { return esc(tc.name) + (tc.staged ? ' ✓ staged for approval' : tc.executed ? ' ✓ done' : tc.ok ? ' ✓' : ' ✕'); }).join(' • ') + '</span></div>'
            : '';
          var quizQs198 = (!isU && ms.agent !== 'system') ? aiExtractQuizJson(ms.content) : null;
          var quizBtn198 = quizQs198
            ? '<button type="button" class="ai-mini-btn ai-gold-btn" onclick="aiImportMsgToOnlineTest(' + idx + ')">💻 ' + (hi ? 'ऑनलाइन टेस्ट में लोड करें (' + quizQs198.length + ')' : 'Load in Online Tests (' + quizQs198.length + ')') + '</button>'
            : '';
          var actions = !isU && ms.agent !== 'system'
            ? '<div class="ai-msg-actions">' +
                '<button type="button" class="ai-mini-btn" onclick="aiSpeakMsg(' + idx + ')">' + (aiState.speakingIdx === idx ? aiIconSvg('stop') + ' ' + (hi ? 'रोकें' : 'Stop') : aiIconSvg('vol') + ' ' + (hi ? 'सुनें' : 'Listen')) + '</button>' +
                '<button type="button" class="ai-mini-btn" onclick="aiCopyMsg(' + idx + ')">' + aiIconSvg('copy') + ' ' + (hi ? 'कॉपी' : 'Copy') + '</button>' +
                quizBtn198 +
              '</div>'
            : '';
          var dtTag = ms.at ? ' · ' + esc(String(ms.at).slice(0, 10)) : '';
          return '<div class="ai-msg ' + (isU ? 'user' : 'bot') + '"><div class="ai-msg-meta">' + (isU ? (hi ? 'आप' : 'You') : ('🤖 ' + esc(ms.agent || 'AI'))) + dtTag + '</div><div class="ai-msg-body">' + aiRenderSafeMd(ms.content) + relog + apprCard + toolLine + actions + '</div></div>';
        }).join('')
      : '<div class="empty">' + (hi ? '🎤 माइक दबाकर बोलें या नीचे लिखें — जैसे "आज की रिपोर्ट दो" या "शीतकालीन अवकाश का नोटिस लिखो"। छात्रों का आधार/फ़ोन अपने-आप सुरक्षित रहता है।' : 'Tap 🎤 Speak or type below — e.g. "Give today\'s school briefing" or "Draft a winter holiday notice in Hindi and English". Student PII is automatically redacted.') + '</div>';
    var lastMsgDate = aiState.messages.length ? String(aiState.messages[aiState.messages.length - 1].at || '').slice(0, 10) : '';
    var todayIso186 = aiIstToday().iso;
    var staleConvBanner = (lastMsgDate && lastMsgDate < todayIso186)
      ? '<div class="notice mb-8"><div class="head-row"><span>🕘 ' + (hi ? 'यह ' + esc(lastMsgDate) + ' की पुरानी बातचीत है — आज (' + esc(todayIso186) + ') का ताज़ा डेटा जानने के लिए नया सवाल पूछें या नई चैट शुरू करें।' : 'Viewing past chat from ' + esc(lastMsgDate) + ' — ask a new question below or start a New Chat for today\'s (' + esc(todayIso186) + ') live data.') + '</span><button type="button" class="btn sm" onclick="aiNewChat()">+ ' + (hi ? 'नई चैट' : 'New Chat') + '</button></div></div>'
      : '';
    var selAgent = aiState.agent === 'auto' ? null : allowed.filter(function (a) { return a.id === aiState.agent; })[0];
    var selTitle = aiState.agent === 'auto'
      ? (hi ? '✨ ऑटो-रूट (सही एजेंट अपने-आप चुनें)' : '✨ Auto-Route (Orchestrator)')
      : (selAgent ? selAgent.ic + ' ' + (hi ? selAgent.hi : selAgent.en) : '');
    var chatCard = '<div class="card"><div class="head-row"><h3>💬 ' + (hi ? 'AI चैट (वॉइस + टेक्स्ट)' : 'AI Chat (Voice + Text)') + '</h3>' +
      '<div class="toolbar"><select class="ai-agent-select" aria-label="Select AI Agent" title="' + esc(selTitle) + '" onchange="aiState.agent=this.value">' + agentOpts + '</select>' +
      '<button type="button" class="btn ghost sm" onclick="aiToggleAutoSpeak()">' + (aiState.autoSpeak ? aiIconSvg('vol') + ' ON' : aiIconSvg('mute') + ' OFF') + '</button>' +
      (aiState.messages.length && !staleConvBanner ? '<button type="button" class="btn ghost sm" onclick="aiNewChat()">+ ' + (hi ? 'नई चैट' : 'New Chat') + '</button>' : '') +
      '</div></div>' +
      staleConvBanner +
      '<div class="ai-chat-box">' + msgsHtml + (aiState.sending ? '<div class="ai-msg bot"><div class="ai-msg-body">⏳ ' + (hi ? 'सोच रहा है…' : 'Thinking…') + '</div></div>' : '') + '</div>' +
      '<form class="ai-chat-form" onsubmit="return aiSendChat(event)">' +
        aiVoiceControlsHtml('aiChatInput', hi) +
        '<input id="aiChatInput" type="text" placeholder="' + (hi ? 'बोलें या हिंदी/अंग्रेज़ी में पूछें…' : 'Speak or type in Hindi / English…') + '" ' + (aiState.sending ? 'disabled' : '') + '>' +
        '<button type="submit" class="btn" ' + (aiState.sending ? 'disabled' : '') + '>' + (hi ? 'भेजें' : 'Send') + '</button>' +
      '</form>' +
      aiVoiceStatusHtml(hi) +
    '</div>';

    // History (old History tab) lives inside Chat now.
    var histRows = (aiState.history || []).map(function (cv) {
      var dt = cv.updated_at ? String(cv.updated_at).slice(0, 10) : '';
      return '<div class="notice"><div class="head-row"><div><b>' + esc(cv.title || 'Conversation') + '</b><div class="muted">' + esc(cv.active_agent || 'auto') + (dt ? ' • ' + esc(dt) : '') + '</div></div>' +
        '<button type="button" class="btn ghost sm" onclick="aiOpenConversation(\'' + esc(cv.id) + '\')">' + (hi ? 'खोलें →' : 'Open →') + '</button></div></div>';
    }).join('');
    var historyCard = '<div class="card"><div class="head-row"><h3>🕘 ' + (hi ? 'पिछली बातचीत' : 'Previous Conversations') + '</h3><button type="button" class="btn ghost sm" onclick="aiRefreshDashboard()">↻ ' + (hi ? 'रिफ्रेश' : 'Refresh') + '</button></div>' +
      (histRows ? histRows : (aiState.messages.length ? '<p class="muted">' + aiState.messages.length + ' messages in current session.</p>' : '<div class="empty">' + (hi ? 'अभी कोई पिछली AI बातचीत नहीं है।' : 'No previous AI conversations yet.') + '</div>')) +
    '</div>';

    // v197: Professional 2-column Enterprise AI Workspace
    // Left main stage: Chat + Quick Command Starters (single clean focus)
    // Right context rail: Compact Live School Pulse KPIs + Previous Conversations sidebar
    var pulseCard = '<div class="card ai-pulse-card">' +
      '<div class="ai-rail-title">📊 ' + (hi ? 'लाइव स्कूल इनसाइट्स (असली डेटा)' : 'Live School Insights (Real Data Only)') + '</div>' +
      '<div class="ai-pulse-grid">' +
        '<div class="ai-pulse-item"><div class="lbl">' + (hi ? 'नामांकित छात्र' : 'Enrolled Students') + '</div><div class="val">' + (dashLoading186 ? skVal : m.students) + '</div></div>' +
        '<div class="ai-pulse-item"><div class="lbl">' + (hi ? 'कुल फीस वसूली' : 'Fees Collected') + '</div><div class="val">' + (dashLoading186 ? skVal : (typeof inr === 'function' ? inr(m.collected) : '₹' + m.collected)) + '</div></div>' +
        '<div class="ai-pulse-item"><div class="lbl">' + (hi ? 'बकाया फीस' : 'Pending Dues') + '</div><div class="val">' + (dashLoading186 ? skVal : (typeof inr === 'function' ? inr(m.pending) : '₹' + m.pending)) + '</div></div>' +
        '<div class="ai-pulse-item"><div class="lbl">' + (hi ? 'फीस वसूली दर' : 'Fee Collection Rate') + '</div><div class="val">' + (dashLoading186 ? skVal : (feePct !== null ? feePct + '%' : '—')) + '</div></div>' +
        '<div class="ai-pulse-item"><div class="lbl">' + (hi ? 'अटेंडेंस दिन' : 'Attendance Days Recorded') + '</div><div class="val">' + (dashLoading186 ? skVal : m.attDays) + '</div></div>' +
        '<div class="ai-pulse-item pointer" onclick="aiSetTab(\'approvals\')"><div class="lbl">' + (hi ? 'पेंडिंग अप्रूवल' : 'Pending Approvals') + '</div><div class="val">' + (aiState.approvalsLoaded ? pendApprCount : '—') + '</div></div>' +
        '<div class="ai-pulse-item"><div class="lbl">' + (hi ? 'एडमिशन आवेदन' : 'Pending Admission Requests') + '</div><div class="val">' + (dashLoading186 ? skVal : m.pendAdm) + '</div></div>' +
        '<div class="ai-pulse-item"><div class="lbl">' + (hi ? 'सक्रिय नोटिस' : 'Active Notices') + '</div><div class="val">' + (dashLoading186 ? skVal : m.notices) + '</div></div>' +
      '</div></div>';

    var promptsSection = '<details class="card ai-prompts-box"' + (aiState.messages.length ? '' : ' open') + '>' +
      '<summary class="ai-prompts-sum">✨ ' + (hi ? 'त्वरित AI कमांड्स (1-क्लिक प्रॉम्प्ट्स)' : 'Quick AI Commands (1-Click Prompts)') + '</summary>' +
      '<div class="mt-10">' + quickSection + '</div></details>';

    var mainStage = aiState.messages.length
      ? (chatCard + promptsSection)
      : (omniCard + chatCard + promptsSection);

    content = '<div class="ai-workspace">' +
      '<div class="ai-main-stage">' + mainStage + '</div>' +
      '<aside class="ai-side-rail">' + pulseCard + historyCard + '</aside>' +
    '</div>';
  } else if (aiState.tab === 'approvals') {
    var apF = aiState.apprFilter || 'all';
    var filteredApprs = (aiState.approvals || []).filter(function (ap) {
      if (apF === 'pending') return (ap.status || 'pending') === 'pending';
      if (apF === 'executed') return ap.status === 'executed';
      return true;
    });
    var apprHtml = filteredApprs.length
      ? filteredApprs.map(function (ap) {
          var badge = ap.status === 'executed' ? 'green' : ap.status === 'rejected' || ap.status === 'failed' ? 'red' : ap.status === 'rolled_back' ? 'grey' : 'orange';
          var btns = ap.status === 'pending'
            ? '<div class="toolbar mt-8"><button type="button" class="btn green sm" onclick="aiDecideApproval(\'' + esc(ap.id) + '\',\'approve\')">✓ ' + (hi ? 'अप्रूव करें' : 'Approve') + '</button><button type="button" class="btn ghost sm danger" onclick="aiDecideApproval(\'' + esc(ap.id) + '\',\'reject\')">✕ ' + (hi ? 'अस्वीकार करें' : 'Reject') + '</button></div>'
            : ap.status === 'executed'
            ? '<div class="toolbar mt-8"><button type="button" class="btn ghost sm" onclick="aiDecideApproval(\'' + esc(ap.id) + '\',\'rollback\')">↩ ' + (hi ? 'वापस लें (Rollback)' : 'Rollback') + '</button></div>'
            : '';
          return '<div class="notice"><div class="head-row"><b>' + esc(aiActionLabel(ap.action_type, hi)) + '</b> <span class="badge ' + badge + '">' + esc(ap.status || 'pending') + '</span></div><p>' + esc(ap.preview_summary || '') + '</p>' + btns + '</div>';
        }).join('')
      : '<div class="empty">' + (hi ? 'इस श्रेणी में कोई अप्रूवल नहीं है।' : 'No pending AI actions awaiting approval.') + '</div>';
    var filterPills = '<div class="pill-tabs">' + [
      ['all', hi ? 'सभी' : 'All'],
      ['pending', (hi ? 'पेंडिंग' : 'Pending') + ' (' + pendApprCount + ')'],
      ['executed', hi ? 'लागू' : 'Executed']
    ].map(function (fp) {
      return '<button type="button" class="' + (apF === fp[0] ? 'on' : '') + '" onclick="aiState.apprFilter=\'' + fp[0] + '\';renderPage()">' + fp[1] + '</button>';
    }).join('') + '</div>';
    var approveAllBtn = pendApprCount >= 2
      ? '<button type="button" class="btn green sm" onclick="aiApproveAllPending()">✓ ' + (hi ? 'सभी अप्रूव (' + pendApprCount + ')' : 'Approve All (' + pendApprCount + ')') + '</button>'
      : '';
    // AI Tasks (old Tasks tab) fold into Approvals — one queue to watch.
    var tasksHtml = '<div class="card"><div class="head-row"><h3>✅ ' + (hi ? 'AI टास्क्स' : 'AI Tasks') + '</h3><button type="button" class="btn ghost sm" onclick="aiRefreshDashboard()">↻ ' + (hi ? 'रिफ्रेश' : 'Refresh') + '</button></div>' +
      (aiState.tasks.length ? aiState.tasks.map(function (tk) { return '<div class="notice"><div class="head-row"><b>' + esc(tk.title) + '</b><span class="badge blue">' + esc(tk.status || 'open') + '</span></div></div>'; }).join('') : '<div class="empty">' + (hi ? 'अभी कोई AI टास्क नहीं है।' : 'No AI tasks created yet.') + '</div>') +
    '</div>';
    content = '<div class="card"><div class="head-row"><h3>🛡️ ' + (hi ? 'पेंडिंग अप्रूवल (Human-in-the-Loop)' : 'Pending Approvals (Human-in-the-Loop)') + '</h3><div class="toolbar">' + filterPills + approveAllBtn + '<button type="button" class="btn ghost sm" onclick="aiRefreshDashboard()">↻ ' + (hi ? 'रिफ्रेश' : 'Refresh') + '</button></div></div>' +
      '<p class="card-sub">' + (hi ? 'AI द्वारा प्रस्तावित नोटिस, होमवर्क या कार्य आपकी अनुमति के बिना कभी लागू नहीं होते।' : 'AI-proposed notices, homework, and updates are staged here and never execute without explicit admin approval.') + '</p>' +
      apprHtml + '</div>' + tasksHtml;
  } else if (aiState.tab === 'agents') {
    content = '<div class="ai-agent-grid">' + AI_AGENTS_META.map(function (a) {
      var ok = allowed.some(function (x) { return x.id === a.id; });
      return '<div class="card ai-agent-card"><div class="head-row"><span class="ai-agent-ic">' + a.ic + '</span><span class="badge ' + (ok ? 'green' : 'grey') + '">' + (ok ? (hi ? 'उपलब्ध' : 'Available') : (hi ? 'रोल सीमित' : 'Role Restricted')) + '</span></div>' +
        '<h3>' + esc(hi ? a.hi : a.en) + '</h3><p class="muted">' + esc(hi ? a.descHi : a.descEn) + '</p>' +
        (ok ? '<button type="button" class="btn ghost sm mt-10" onclick="aiPickAgent(\'' + a.id + '\')">' + (hi ? 'चैट शुरू करें →' : 'Open Chat →') + '</button>' : '') +
      '</div>';
    }).join('') + '</div>';
  } else {
    // Settings: Usage (+ model / key / latency, v182 defect #10), Automation
    // Permissions (Phase 3: Ask / Always Allow / Not Allow + kill switch),
    // and Knowledge Base (old Knowledge tab).
    // v185 Q-4: the 4 headline figures as a 2×2 mini-stat grid reusing the
    // dashboard .stat language (small label + large tabular value) instead
    // of .kv rows — the 116px label column wrapped the long labels into
    // 2–3 ragged lines. Labels shortened ("Cost (USD)", "Last reply").
    // Dark mode comes free with .stat. The remaining rows stay .kv.
    var usageGrid = '<div class="ai-usage-grid">' +
      '<div class="stat ai-mini-stat"><div><div class="lbl">' + (hi ? 'मासिक उपयोग' : 'Monthly Requests') + '</div><div class="val">' + (aiState.usageLoaded ? aiState.usage.monthCount + ' / ' + aiState.usage.cap : '—') + '</div></div></div>' +
      '<div class="stat ai-mini-stat"><div><div class="lbl">' + (hi ? 'लागत (USD)' : 'Cost (USD)') + '</div><div class="val">' + (aiState.usageLoaded ? '$' + Number(aiState.usage.estCostUsd || 0).toFixed(4) : '—') + '</div></div></div>' +
      '<div class="stat ai-mini-stat"><div><div class="lbl">' + (hi ? 'AI मॉडल' : 'Model') + '</div><div class="val">' + esc(aiState.usage.model || '—') + '</div></div></div>' +
      '<div class="stat ai-mini-stat"><div><div class="lbl">' + (hi ? 'पिछला जवाब' : 'Last reply') + '</div><div class="val">' + (aiState.usage.lastLatencyMs ? Math.round(aiState.usage.lastLatencyMs) + ' ms' : '—') + '</div></div></div>' +
    '</div>';
    var usagePct198 = (aiState.usageLoaded && aiState.usage.cap > 0) ? Math.min(100, Math.round((aiState.usage.monthCount / aiState.usage.cap) * 100)) : 0;
    var usageBarCls = usagePct198 >= 95 ? 'crit' : usagePct198 >= 80 ? 'warn' : '';
    var usageBarHtml = aiState.usageLoaded
      ? '<div class="ai-quota-wrap mb-12"><div class="head-row"><span class="muted">' + (hi ? 'मासिक कोटा उपयोग' : 'Monthly Quota Used') + '</span><b>' + usagePct198 + '%</b></div><progress class="ai-quota-bar ' + usageBarCls + '" value="' + usagePct198 + '" max="100"></progress></div>'
      : '';
    var usageCard = '<div class="card"><div class="head-row"><h3>⚙️ ' + (hi ? 'AI यूज़ेज और सुरक्षा सेटिंग्स' : 'AI Usage & Security Settings') + '</h3><button type="button" class="btn ghost sm" onclick="aiRefreshDashboard()">↻ ' + (hi ? 'रिफ्रेश' : 'Refresh') + '</button></div>' +
      usageGrid + usageBarHtml +
      '<div class="kv"><b>' + (hi ? 'AI कुंजी स्थिति' : 'AI Key Status') + '</b><span><span class="badge ' + (aiState.usage.keyConfigured ? 'green' : 'red') + '">' + (aiState.usage.keyConfigured ? (hi ? 'सेट है' : 'Configured') : (hi ? 'सेट नहीं है' : 'Not configured')) + '</span></span></div>' +
      '<div class="kv"><b>' + (hi ? 'औसत जवाब समय (माह)' : 'Avg Reply Latency (Month)') + '</b><span>' + (aiState.usage.avgLatencyMs ? Math.round(aiState.usage.avgLatencyMs) + ' ms' : '—') + '</span></div>' +
      '<div class="kv"><b>' + (hi ? 'वॉइस इनपुट भाषा' : 'Voice Input Language') + '</b><span>' + (aiGetVoiceLang() === 'hi-IN' ? 'Hindi (hi-IN)' : 'English (en-IN)') + '</span></div>' +
      '<div class="kv"><b>' + (hi ? 'PII सुरक्षा (Redaction)' : 'PII Redaction') + '</b><span><span class="badge green">' + (hi ? 'सक्रिय (आधार/फ़ोन सुरक्षित)' : 'Active (Aadhaar/Phone stripped)') + '</span></span></div>' +
      '<div class="kv"><b>' + (hi ? 'API कुंजी सुरक्षा' : 'API Key Storage') + '</b><span>' + (hi ? 'केवल सर्वर-साइड Supabase Secret' : 'Server-side Supabase Secrets only') + '</span></div>' +
      '<div class="kv"><b>' + (hi ? 'अप्रूवल सुरक्षा' : 'Write Protection') + '</b><span>' + (hi ? 'हर संवेदनशील कार्य के लिए मानव अनुमोदन अनिवार्य' : 'Explicit approval required for all write actions') + '</span></div>' +
    '</div>';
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
    var kbCard = '<div class="card"><h3>📚 ' + (hi ? 'स्कूल नॉलेज बेस (RAG + pgvector)' : 'School Knowledge Base (RAG + pgvector)') + '</h3>' +
      '<p class="card-sub">' + (hi ? 'स्कूल नियम, फीस स्ट्रक्चर और छुट्टियों की सूची अपलोड करें ताकि AI सटीक सोर्स के साथ जवाब दे।' : 'Upload school policies, fee structures, and holiday lists for tenant-isolated, source-grounded AI answers.') + '</p>' +
      upForm + docsHtml + '</div>';
    // v182 Phase 3: 3-state automation permissions + global kill switch.
    // Admin-only controls; other roles see a read-only note.
    var canManagePerms = state.role === 'school' || state.role === 'principal';
    var permRows = AI_AUTOMATION_TASKS.map(function (tk) {
      var cur = (aiState.permissions.tasks || {})[tk.id] || 'ask';
      var btns = ['ask', 'always_allow', 'not_allow'].map(function (mode) {
        var lbl = mode === 'ask' ? (hi ? 'पूछें' : 'Ask') : mode === 'always_allow' ? (hi ? 'हमेशा अनुमति' : 'Always Allow') : (hi ? 'अनुमति नहीं' : 'Not Allow');
        return '<button type="button" class="btn sm' + (cur === mode ? ' ai-gold-btn' : ' ghost') + '" onclick="aiSetTaskPermission(\'' + tk.id + '\',\'' + mode + '\')">' + lbl + '</button>';
      }).join('');
      return '<div class="notice"><div class="head-row"><div><b>' + esc(hi ? tk.hi : tk.en) + '</b><div class="muted">' + esc(hi ? tk.descHi : tk.descEn) + '</div></div><div class="toolbar">' + btns + '</div></div></div>';
    }).join('');
    var killRow = canManagePerms
      ? '<div class="notice"><div class="head-row"><div><b>⏸️ ' + (hi ? 'ग्लोबल किल स्विच — सारा ऑटोमेशन रोकें' : 'Global Kill Switch — Pause All Automation') + '</b><div class="muted">' + (hi ? 'चालू होने पर कोई भी शेड्यूल्ड कार्य नहीं चलेगा। पहले से बने ड्राफ्ट वैसे ही रहेंगे।' : 'When on, no scheduled task runs. Drafts already created stay as drafts.') + '</div></div>' +
        '<button type="button" class="btn sm' + (aiState.permissions.paused ? ' ai-gold-btn' : ' danger') + '" onclick="aiSetKillSwitch(' + (!aiState.permissions.paused) + ')">' + (aiState.permissions.paused ? (hi ? '▶ फिर से चालू करें' : '▶ Resume All') : (hi ? '⏸ सब रोकें' : '⏸ Pause All')) + '</button></div></div>'
      : '';
    var permCard = '<div class="card"><div class="head-row"><h3>🛡️ ' + (hi ? 'ऑटोमेशन अनुमतियाँ (प्रति कार्य)' : 'Automation Permissions (Per Task)') + '</h3>' +
      '<div class="toolbar">' + (canManagePerms ? '<button type="button" class="btn ghost sm" onclick="aiResetPermsSafeMode()">🛡️ ' + (hi ? 'सब Ask पर रीसेट' : 'Reset All to Ask') + '</button>' : '') +
      '<span class="badge ' + (aiState.permissions.paused ? 'red' : 'green') + '">' + (aiState.permissions.paused ? (hi ? 'सब रुका हुआ' : 'All Paused') : (hi ? 'चालू' : 'Active')) + '</span></div></div>' +
      '<p class="card-sub">' + (hi ? 'हर ऑटोमेशन कार्य के लिए चुनें: पूछें (डिफ़ॉल्ट — हर बार अप्रूवल), हमेशा अनुमति (अपने-आप चले), या अनुमति नहीं (बंद)। चैट में लिखने वाले काम हमेशा अप्रूवल माँगते हैं — ये सेटिंग सिर्फ़ शेड्यूल्ड ऑटोमेशन के लिए है।' : 'Choose per automation task: Ask (default — approve every time), Always Allow (runs automatically), or Not Allow (disabled). Chat writes always ask for approval — these settings govern scheduled automation only.') + '</p>' +
      killRow +
      (canManagePerms ? permRows : '<div class="empty">' + (hi ? 'ऑटोमेशन अनुमतियाँ सिर्फ़ स्कूल एडमिन बदल सकता है।' : 'Only the school admin can change automation permissions.') + '</div>') +
    '</div>';
    content = usageCard + permCard + kbCard;
  }

  return '<div id="aiCenterRoot">' + hero + tabBar + content + '</div>';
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
