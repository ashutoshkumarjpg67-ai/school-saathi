/* School Saathi — Online Tests & Quiz Module (v189)
 * Supports: School Admin, Teacher, Student (take & auto-grade), Principal (read-only), Parent (child results).
 * Question types: MCQ, Fill-in-the-blank, True/False.
 * Bulk import: CSV / Excel paste, JSON array (AI/agentic drop), or single-question builder.
 */

var otState = {
  clsFilter: 'All',
  statusFilter: 'All',
  editingId: null,       // test id being created/edited
  draftTest: null,       // working copy while editing
  resultsId: null,       // test id for results analytics
  reviewSubId: null,     // submission id for answer review
  takingId: null,        // test id currently being taken by student
  answers: {},           // { qId: value }
  startedAt: 0,
  endsAt: 0,
  timerHandle: null,
  showBulkBox: false,
  cloudFetchedAt: 0
};

/* ================= Cross-Device Cloud Sync Helper (v191) ================= */
function otCallSyncFn(payload) {
  try {
    if (typeof fetch !== 'function' || typeof SB_URL === 'undefined' || !SB_URL) return Promise.resolve({ ok: false });
    if (typeof sbIsOnline === 'function' && !sbIsOnline()) return Promise.resolve({ ok: false });
    return fetch(SB_URL + '/functions/v1/online-tests-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': (typeof SB_ANON_KEY !== 'undefined' ? SB_ANON_KEY : '') },
      body: JSON.stringify(payload)
    }).then(function (r) { return r.json(); }).catch(function () { return { ok: false }; });
  } catch (e) { return Promise.resolve({ ok: false }); }
}

function otMapSrvTest(row) {
  return {
    id: row.local_id || ('srv-' + row.id),
    title: row.title || '',
    cls: row.cls || '',
    subject: row.subject || '',
    durationMin: row.duration_min || 20,
    totalMarks: row.total_marks || 0,
    status: row.status || 'Draft',
    questions: Array.isArray(row.questions) ? row.questions : [],
    createdBy: row.created_by || '',
    dueDate: row.due_date || '',
    createdAt: row.created_at || ''
  };
}

function otMapSrvSub(row) {
  var tm = Number(row.total_marks) || 0, sc = Number(row.score) || 0;
  return {
    id: row.local_id || ('srv-' + row.id),
    testId: row.test_local_id || '',
    studentId: row.student_local_id || '',
    studentName: row.student_name || '',
    cls: row.cls || '',
    answers: row.answers || {},
    score: sc,
    totalMarks: tm,
    pct: tm > 0 ? Math.round((sc / tm) * 1000) / 10 : 0,
    submittedAt: row.submitted_at || ''
  };
}

function otCloudRefreshIfNeeded(force) {
  if (!force && Date.now() - otState.cloudFetchedAt < 15000) return;
  if (state.role === 'student' || state.role === 'parent') {
    var me = typeof meStudent === 'function' ? meStudent() : null;
    if (db && db.cloudSchoolId && me && me.srvId) {
      otState.cloudFetchedAt = Date.now();
      otCallSyncFn({ action: 'student_fetch', school_id: db.cloudSchoolId, student_srv_id: me.srvId }).then(function (res) {
        if (!res || !res.ok) return;
        ensureOnlineTestsDb();
        db.onlineTests = (res.tests || []).map(otMapSrvTest);
        db.testSubmissions = (res.submissions || []).map(otMapSrvSub);
        if (state.view === 'onlineTests' && !otState.takingId) renderPage();
      });
    }
  } else if (state.role === 'teacher' && state.cloudTeacherToken) {
    otState.cloudFetchedAt = Date.now();
    otCallSyncFn({ action: 'teacher_fetch', token: state.cloudTeacherToken }).then(function (res) {
      if (!res || !res.ok) return;
      ensureOnlineTestsDb();
      db.onlineTests = (res.tests || []).map(otMapSrvTest);
      db.testSubmissions = (res.submissions || []).map(otMapSrvSub);
      if (state.view === 'onlineTests' && !otState.editingId) renderPage();
    });
  }
}

function otHi() {
  return typeof langIsHi === 'function' ? langIsHi() : (typeof curLang !== 'undefined' && curLang === 'hi');
}

function ensureOnlineTestsDb() {
  if (typeof db === 'undefined' || !db) return;
  if (!Array.isArray(db.onlineTests)) db.onlineTests = [];
  if (!Array.isArray(db.testSubmissions)) db.testSubmissions = [];
}

function otCalcTotalMarks(questions) {
  return (questions || []).reduce(function (sum, q) {
    var m = Number(q && q.marks);
    return sum + (isFinite(m) && m > 0 ? m : 1);
  }, 0);
}

function otNormText(v) {
  return String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, ' ');
}

function otNormBoolStr(v) {
  var s = otNormText(v);
  if (s === 'true' || s === 't' || s === 'yes' || s === '1' || s === 'सही') return 'true';
  if (s === 'false' || s === 'f' || s === 'no' || s === '0' || s === 'गलत') return 'false';
  return s;
}

function otParseMatchPairs(raw) {
  if (Array.isArray(raw)) {
    return raw.map(function (p) {
      if (p && typeof p === 'object') return { left: String(p.left || p.l || '').trim(), right: String(p.right || p.r || '').trim() };
      return null;
    }).filter(function (p) { return p && p.left && p.right; });
  }
  return String(raw || '').split(/\r?\n|\|/).map(function (seg) {
    var m = seg.split(/=|->|:/);
    if (m.length < 2) return null;
    var left = String(m[0] || '').trim(), right = String(m.slice(1).join(':') || '').trim();
    return (left && right) ? { left: left, right: right } : null;
  }).filter(Boolean);
}

/* ================= Pure Auto-Grader ================= */
function gradeOnlineTest(testObj, answers) {
  var qs = (testObj && Array.isArray(testObj.questions)) ? testObj.questions : [];
  var ansMap = answers || {};
  var score = 0, totalMarks = 0, correctCount = 0;
  var breakdown = [];
  qs.forEach(function (q, idx) {
    var qid = q.id || ('q' + idx);
    var maxM = Number(q.marks);
    if (!isFinite(maxM) || maxM <= 0) maxM = 1;
    totalMarks += maxM;
    var givenVal = ansMap[qid];
    var givenRaw = (givenVal != null && typeof givenVal !== 'object') ? String(givenVal) : '';
    var expectedRaw = q.answer != null ? String(q.answer) : '';
    var isCorrect = false;
    var earned = 0;
    var type = q.type || 'mcq';
    if (type === 'match') {
      var pairs = Array.isArray(q.pairs) ? q.pairs : otParseMatchPairs(q.answer);
      var gObj = (givenVal && typeof givenVal === 'object') ? givenVal : {};
      var hit = 0;
      pairs.forEach(function (p, pi) {
        if (otNormText(gObj[pi]) === otNormText(p.right)) hit++;
      });
      isCorrect = pairs.length > 0 && hit === pairs.length;
      earned = pairs.length > 0 ? Math.round((hit / pairs.length) * maxM * 10) / 10 : 0;
      givenRaw = pairs.map(function (p, pi) { return p.left + ' → ' + (gObj[pi] || '—'); }).join(' | ');
      expectedRaw = pairs.map(function (p) { return p.left + ' → ' + p.right; }).join(' | ');
    } else if (type === 'short') {
      if (givenRaw.trim() !== '') {
        var keys = expectedRaw.split('|').map(otNormText).filter(Boolean);
        if (!keys.length) {
          isCorrect = true; // open-ended answered
        } else {
          var gLow = otNormText(givenRaw);
          isCorrect = keys.some(function (k) { return gLow.indexOf(k) !== -1; });
        }
      }
      earned = isCorrect ? maxM : 0;
    } else if (givenRaw.trim() !== '') {
      if (type === 'tf') {
        isCorrect = otNormBoolStr(givenRaw) === otNormBoolStr(expectedRaw);
      } else if (type === 'fill') {
        var gNorm = otNormText(givenRaw);
        var accepted = expectedRaw.split('|').map(otNormText).filter(Boolean);
        isCorrect = accepted.indexOf(gNorm) !== -1;
      } else {
        // MCQ: accept option letter ('A'/'B'/'C'/'D') OR exact option text
        var opts = Array.isArray(q.options) ? q.options : [];
        var letters = ['a', 'b', 'c', 'd'];
        var expNorm = otNormText(expectedRaw);
        var expIdx = letters.indexOf(expNorm);
        var expText = expIdx >= 0 && opts[expIdx] != null ? otNormText(opts[expIdx]) : expNorm;
        var gNorm2 = otNormText(givenRaw);
        var gIdx = letters.indexOf(gNorm2);
        var gText = gIdx >= 0 && opts[gIdx] != null ? otNormText(opts[gIdx]) : gNorm2;
        isCorrect = (gNorm2 === expNorm) || (gText !== '' && gText === expText);
      }
      earned = isCorrect ? maxM : 0;
    }
    score += earned;
    if (isCorrect) correctCount++;
    breakdown.push({
      qId: qid,
      type: type,
      q: q.q || '',
      options: q.options || [],
      given: givenRaw,
      expected: expectedRaw,
      correct: isCorrect,
      earned: earned,
      maxMarks: maxM
    });
  });
  score = Math.round(score * 10) / 10;
  var pct = totalMarks > 0 ? Math.round((score / totalMarks) * 1000) / 10 : 0;
  return {
    score: score,
    totalMarks: totalMarks,
    pct: pct,
    correctCount: correctCount,
    totalQuestions: qs.length,
    breakdown: breakdown
  };
}

/* ================= Bulk Question Importer (JSON, CSV & Plain Text) ================= */
function otNormalizeQuestionObj(raw, idx) {
  if (!raw || typeof raw !== 'object') return null;
  var qText = String(raw.q || raw.question || '').trim();
  if (!qText) return null;
  var tRaw = otNormText(raw.type || 'mcq');
  var type = (tRaw === 'fill' || tRaw === 'fib' || tRaw === 'fill_in_blank' || tRaw === 'blank') ? 'fill'
    : (tRaw === 'tf' || tRaw === 'true_false' || tRaw === 'true/false' || tRaw === 'boolean') ? 'tf'
    : (tRaw === 'match' || tRaw === 'matching' || tRaw === 'match_following' || tRaw === 'match_the_following') ? 'match'
    : (tRaw === 'short' || tRaw === 'descriptive' || tRaw === 'subjective' || tRaw === 'long' || tRaw === 'essay') ? 'short'
    : 'mcq';
  var marks = Number(raw.marks);
  if (!isFinite(marks) || marks <= 0) marks = 1;
  var opts = [];
  var pairs = [];
  if (type === 'mcq') {
    if (Array.isArray(raw.options)) {
      opts = raw.options.map(function (o) { return String(o == null ? '' : o).trim(); }).filter(Boolean);
    } else {
      opts = [raw.optA, raw.optB, raw.optC, raw.optD, raw.a, raw.b, raw.c, raw.d]
        .filter(function (x) { return x != null && String(x).trim() !== ''; })
        .slice(0, 4)
        .map(function (x) { return String(x).trim(); });
    }
    if (opts.length < 2) return null;
  } else if (type === 'tf') {
    opts = ['True', 'False'];
  } else if (type === 'match') {
    pairs = otParseMatchPairs(raw.pairs || raw.answer || raw.correct || '');
    if (pairs.length < 2) return null;
  }
  var answer = type === 'match'
    ? pairs.map(function (p) { return p.left + '=' + p.right; }).join('|')
    : String(raw.answer != null ? raw.answer : (raw.correct != null ? raw.correct : '')).trim();
  if (type !== 'short' && !answer) return null;
  if (type === 'tf') answer = otNormBoolStr(answer) === 'true' ? 'True' : 'False';
  return {
    id: raw.id || ('q_' + Date.now().toString(36) + '_' + idx + '_' + Math.floor(Math.random() * 999)),
    type: type,
    q: qText,
    options: opts,
    pairs: pairs,
    answer: answer,
    marks: marks
  };
}

function otParsePlainTextQuestions(txt) {
  // Supports pasted exam papers / WhatsApp quizzes like:
  // 1. Question text?
  // A) opt1  B) opt2  C) opt3  D) opt4
  // Ans: B
  var lines = String(txt || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
  var out = [], cur = null;
  var flush = function () {
    if (!cur) return;
    var norm = otNormalizeQuestionObj(cur, out.length);
    if (norm) out.push(norm);
    cur = null;
  };
  lines.forEach(function (line) {
    var qm = /^(?:Q\.?\s*\d+|\d+)[\.\)\:]\s+(.+)/i.exec(line);
    if (qm) {
      flush();
      cur = { type: 'mcq', q: qm[1].trim(), options: [], answer: '', marks: 1 };
      return;
    }
    if (!cur) return;
    var am = /^(?:Ans(?:wer)?|Correct|उत्तर)\s*[\:\-\=]\s*(.+)/i.exec(line);
    if (am) {
      cur.answer = am[1].trim();
      if (!cur.options.length) {
        var b = otNormBoolStr(cur.answer);
        cur.type = (b === 'true' || b === 'false') ? 'tf' : 'fill';
      }
      return;
    }
    var om = /^[\(\[]?([A-Da-d])[\)\]\.\:]\s+(.+)/.exec(line);
    if (om) {
      cur.options.push(om[2].trim());
    }
  });
  flush();
  return out;
}

function parseBulkQuestions(rawText) {
  var txt = String(rawText || '').trim();
  if (!txt) return { questions: [], errors: ['Empty input'] };
  // 1. JSON array support (instant AI / agentic paste)
  if (txt[0] === '[' || txt[0] === '{') {
    try {
      var parsed = JSON.parse(txt);
      var arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.questions) ? parsed.questions : [parsed]);
      var outJ = [], errJ = [];
      arr.forEach(function (item, idx) {
        var norm = otNormalizeQuestionObj(item, idx);
        if (norm) outJ.push(norm);
        else errJ.push('Item #' + (idx + 1) + ' invalid');
      });
      return { questions: outJ, errors: errJ };
    } catch (e) {
      return { questions: [], errors: ['Invalid JSON: ' + e.message] };
    }
  }
  // 2. Plain-text numbered exam / WhatsApp paste (auto-detected if lines start with "1." / "Q1." and "Ans:")
  if (/^(?:Q\.?\s*1|1)[\.\)\:]\s+/im.test(txt) && /(?:Ans(?:wer)?|Correct|उत्तर)\s*[\:\-\=]/i.test(txt)) {
    var pt = otParsePlainTextQuestions(txt);
    if (pt.length) return { questions: pt, errors: [] };
  }
  // 3. CSV / TSV support (uses existing RFC-4180 parseCSV from students-ops.js if available)
  var grid = typeof parseCSV === 'function' ? parseCSV(txt) : txt.split(/\r?\n/).map(function (l) { return l.split(','); });
  if (!grid.length) return { questions: [], errors: ['No rows found'] };
  var firstRow = grid[0].map(function (c) { return otNormText(c); });
  var hasHeader = firstRow.indexOf('question') !== -1 || firstRow.indexOf('q') !== -1 || firstRow.indexOf('type') !== -1;
  var startIdx = hasHeader ? 1 : 0;
  var out = [], errors = [];
  for (var i = startIdx; i < grid.length; i++) {
    var r = grid[i];
    if (!r || !r.length) continue;
    var obj;
    if (hasHeader) {
      var col = function (names) {
        for (var k = 0; k < names.length; k++) {
          var ci = firstRow.indexOf(names[k]);
          if (ci !== -1 && r[ci] != null) return String(r[ci]).trim();
        }
        return '';
      };
      obj = {
        type: col(['type']) || 'mcq',
        q: col(['question', 'q']),
        optA: col(['opta', 'a', 'option a', 'option1']),
        optB: col(['optb', 'b', 'option b', 'option2']),
        optC: col(['optc', 'c', 'option c', 'option3']),
        optD: col(['optd', 'd', 'option d', 'option4']),
        answer: col(['answer', 'correct', 'ans', 'pairs']),
        marks: col(['marks', 'mark', 'points']) || '1'
      };
    } else if (r.length >= 7) {
      obj = { type: r[0], q: r[1], optA: r[2], optB: r[3], optC: r[4], optD: r[5], answer: r[6], marks: r[7] || '1' };
    } else if (r.length === 6) {
      obj = { type: 'mcq', q: r[0], optA: r[1], optB: r[2], optC: r[3], optD: r[4], answer: r[5], marks: '1' };
    } else if (r.length >= 3) {
      obj = { type: r[0], q: r[1], answer: r[2], marks: r[3] || '1' };
    } else {
      errors.push('Row ' + (i + 1) + ': too few columns');
      continue;
    }
    var norm2 = otNormalizeQuestionObj(obj, i);
    if (norm2) out.push(norm2);
    else errors.push('Row ' + (i + 1) + ': invalid question or missing options/answer');
  }
  return { questions: out, errors: errors };
}

function otDownloadTemplate() {
  var rows = [
    ['type', 'question', 'optA', 'optB', 'optC', 'optD', 'answer', 'marks'],
    ['mcq', 'What is the capital of India?', 'Mumbai', 'New Delhi', 'Kolkata', 'Chennai', 'B', '1'],
    ['fill', 'Water boils at ___ degrees Celsius.', '', '', '', '', '100', '1'],
    ['tf', 'The Sun rises in the East.', '', '', '', '', 'True', '1'],
    ['match', 'Match the states with their capitals', '', '', '', '', 'Bihar=Patna|Maharashtra=Mumbai|UP=Lucknow', '3'],
    ['short', 'Explain photosynthesis in one sentence.', '', '', '', '', 'sunlight|chlorophyll|food', '2']
  ];
  if (typeof downloadCSV === 'function') downloadCSV('school-saathi-online-test-template.csv', rows);
  if (typeof toast === 'function') toast(otHi() ? 'टेम्पलेट डाउनलोड हो गया' : 'CSV template downloaded');
}

/* ================= Cloud Sync Mappers ================= */
function sbMapOnlineTest(tObj, schoolId) {
  return {
    school_id: schoolId,
    local_id: tObj.id,
    title: tObj.title || '',
    cls: tObj.cls || '',
    subject: tObj.subject || '',
    duration_min: Number(tObj.durationMin) || 30,
    total_marks: otCalcTotalMarks(tObj.questions),
    status: tObj.status || 'Draft',
    questions: Array.isArray(tObj.questions) ? tObj.questions : [],
    created_by: tObj.createdBy || '',
    due_date: tObj.dueDate || ''
  };
}

function sbMapTestSubmission(sub, schoolId) {
  return {
    school_id: schoolId,
    local_id: sub.id,
    test_local_id: sub.testId || '',
    student_local_id: sub.studentId || '',
    student_name: sub.studentName || '',
    cls: sub.cls || '',
    answers: sub.answers || {},
    score: Number(sub.score) || 0,
    total_marks: Number(sub.totalMarks) || 0,
    submitted_at: sub.submittedAt || new Date().toISOString()
  };
}

/* ================= Timer Helpers ================= */
function otClearTimer() {
  if (otState.timerHandle) {
    try { clearInterval(otState.timerHandle); } catch (e) {}
    otState.timerHandle = null;
  }
}

function otFormatSecs(sec) {
  var s = Math.max(0, Math.floor(sec));
  var m = Math.floor(s / 60);
  var r = s % 60;
  return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
}

function otStartTimer() {
  otClearTimer();
  if (typeof setInterval !== 'function') return;
  otState.timerHandle = setInterval(function () {
    if (!otState.takingId) { otClearTimer(); return; }
    var left = Math.ceil((otState.endsAt - Date.now()) / 1000);
    var el = $('otTimerVal');
    if (el) {
      el.textContent = otFormatSecs(left);
      if (left <= 120 && el.classList) el.classList.add('urgent');
    }
    if (left <= 0) {
      otClearTimer();
      otSubmitTest(true);
    }
  }, 1000);
}

/* ================= Editor & CRUD Actions ================= */
function otCanManage() {
  return state.role === 'school' || state.role === 'teacher';
}

function otAllowedClasses() {
  if (typeof roleClasses === 'function') return roleClasses();
  if (typeof schoolClasses === 'function') return schoolClasses();
  return ['6th-A'];
}

function otNewTest() {
  if (!otCanManage()) { toast(t('tNotAllowed')); return; }
  ensureOnlineTestsDb();
  var classes = otAllowedClasses();
  otState.editingId = '__new__';
  otState.showBulkBox = false;
  otState.draftTest = {
    id: uniqueId('ot'),
    title: '',
    cls: classes[0] || '6th-A',
    subject: '',
    durationMin: 20,
    status: 'Draft',
    dueDate: typeof todayIST === 'function' ? todayIST() : '',
    questions: [],
    createdBy: (state.user && state.user.name) || state.role,
    createdAt: new Date().toISOString()
  };
  renderPage();
}

function otEditTest(id) {
  if (!otCanManage()) { toast(t('tNotAllowed')); return; }
  ensureOnlineTestsDb();
  var found = db.onlineTests.find(function (x) { return x.id === id; });
  if (!found) return;
  if (state.role === 'teacher' && otAllowedClasses().indexOf(found.cls) === -1) { toast(t('tNotAllowed')); return; }
  otState.editingId = found.id;
  otState.showBulkBox = false;
  otState.draftTest = JSON.parse(JSON.stringify(found));
  renderPage();
}

function otCancelEdit() {
  otState.editingId = null;
  otState.draftTest = null;
  otState.showBulkBox = false;
  renderPage();
}

function otSyncDraftMeta() {
  if (!otState.draftTest) return;
  var d = otState.draftTest;
  if ($('otTitle')) d.title = $('otTitle').value.trim();
  if ($('otCls')) d.cls = $('otCls').value;
  if ($('otSubj')) d.subject = $('otSubj').value.trim();
  if ($('otDur')) d.durationMin = Math.max(1, Math.min(300, parseInt($('otDur').value, 10) || 20));
  if ($('otStatus')) d.status = $('otStatus').value;
  if ($('otDue')) d.dueDate = $('otDue').value;
}

function otAddSingleQuestion() {
  if (!otState.draftTest) return;
  otSyncDraftMeta();
  var type = $('otQType') ? $('otQType').value : 'mcq';
  var qText = $('otQText') ? $('otQText').value.trim() : '';
  var marks = $('otQMarks') ? (parseInt($('otQMarks').value, 10) || 1) : 1;
  var rawObj = { type: type, q: qText, marks: marks };
  if (type === 'mcq') {
    rawObj.options = [
      $('otOptA') ? $('otOptA').value.trim() : '',
      $('otOptB') ? $('otOptB').value.trim() : '',
      $('otOptC') ? $('otOptC').value.trim() : '',
      $('otOptD') ? $('otOptD').value.trim() : ''
    ].filter(Boolean);
    rawObj.answer = $('otQAnsMcq') ? $('otQAnsMcq').value : 'A';
  } else if (type === 'tf') {
    rawObj.answer = $('otQAnsTf') ? $('otQAnsTf').value : 'True';
  } else if (type === 'match') {
    rawObj.pairs = otParseMatchPairs($('otQAnsMatch') ? $('otQAnsMatch').value : '');
  } else if (type === 'short') {
    rawObj.answer = $('otQAnsShort') ? $('otQAnsShort').value.trim() : '';
  } else {
    rawObj.answer = $('otQAnsFill') ? $('otQAnsFill').value.trim() : '';
  }
  var norm = otNormalizeQuestionObj(rawObj, otState.draftTest.questions.length);
  if (!norm) {
    toast(otHi() ? 'कृपया प्रश्न, विकल्प और सही उत्तर भरें' : 'Please fill question, options, and correct answer');
    return;
  }
  otState.draftTest.questions.push(norm);
  otState.draftTest.totalMarks = otCalcTotalMarks(otState.draftTest.questions);
  toast(otHi() ? 'प्रश्न जोड़ा गया' : 'Question added');
  renderPage();
}

function otRemoveQuestion(idx) {
  if (!otState.draftTest) return;
  otSyncDraftMeta();
  otState.draftTest.questions.splice(idx, 1);
  otState.draftTest.totalMarks = otCalcTotalMarks(otState.draftTest.questions);
  renderPage();
}

function otApplyBulkImport() {
  if (!otState.draftTest) return;
  otSyncDraftMeta();
  var txt = $('otBulkText') ? $('otBulkText').value : '';
  var res = parseBulkQuestions(txt);
  if (!res.questions.length) {
    toast(otHi() ? 'कोई वैध प्रश्न नहीं मिला: ' + (res.errors[0] || '') : 'No valid questions found: ' + (res.errors[0] || ''));
    return;
  }
  otState.draftTest.questions = otState.draftTest.questions.concat(res.questions);
  otState.draftTest.totalMarks = otCalcTotalMarks(otState.draftTest.questions);
  otState.showBulkBox = false;
  toast(otHi()
    ? res.questions.length + ' प्रश्न एक साथ जोड़े गए!' + (res.errors.length ? ' (' + res.errors.length + ' छोड़े गए)' : '')
    : res.questions.length + ' questions imported!' + (res.errors.length ? ' (' + res.errors.length + ' skipped)' : ''));
  renderPage();
}

function otOnBulkFile(input) {
  var file = input && input.files && input.files[0];
  if (!file || typeof FileReader === 'undefined') return;
  var reader = new FileReader();
  reader.onload = function () {
    if ($('otBulkText')) $('otBulkText').value = String(reader.result || '');
    otApplyBulkImport();
  };
  reader.readAsText(file);
}

function otSaveTest(publishNow) {
  if (!otCanManage() || !otState.draftTest) return;
  ensureOnlineTestsDb();
  otSyncDraftMeta();
  var d = otState.draftTest;
  if (!d.title) { toast(otHi() ? 'टेस्ट का नाम लिखें' : 'Please enter a test title'); return; }
  if (!d.questions.length) { toast(otHi() ? 'कम से कम 1 प्रश्न जोड़ें' : 'Add at least 1 question before saving'); return; }
  if (publishNow) d.status = 'Published';
  d.totalMarks = otCalcTotalMarks(d.questions);
  var existingIdx = db.onlineTests.findIndex(function (x) { return x.id === d.id; });
  if (existingIdx >= 0) db.onlineTests[existingIdx] = d;
  else db.onlineTests.unshift(d);
  saveDB(db);
  if (state.role === 'teacher' && state.cloudTeacherToken) {
    otCallSyncFn({ action: 'teacher_save', token: state.cloudTeacherToken, test: d });
  }
  if (typeof logAudit === 'function') logAudit(existingIdx >= 0 ? 'Online test updated' : 'Online test created', d.title + ' (' + d.cls + ', ' + d.questions.length + ' Qs, ' + d.status + ')');
  otState.editingId = null;
  otState.draftTest = null;
  otState.showBulkBox = false;
  toast(d.status === 'Published'
    ? (otHi() ? 'टेस्ट पब्लिश हो गया — अब छात्र इसे दे सकते हैं!' : 'Test published — students can take it now!')
    : (otHi() ? 'टेस्ट ड्राफ्ट सेव हो गया' : 'Test saved as draft'));
  renderPage();
}

function otSetTestStatus(id, nextStatus) {
  if (!otCanManage()) { toast(t('tNotAllowed')); return; }
  ensureOnlineTestsDb();
  var testObj = db.onlineTests.find(function (x) { return x.id === id; });
  if (!testObj) return;
  if (state.role === 'teacher' && otAllowedClasses().indexOf(testObj.cls) === -1) { toast(t('tNotAllowed')); return; }
  testObj.status = nextStatus;
  saveDB(db);
  if (state.role === 'teacher' && state.cloudTeacherToken) {
    otCallSyncFn({ action: 'teacher_save', token: state.cloudTeacherToken, test: testObj });
  }
  if (typeof logAudit === 'function') logAudit('Online test ' + nextStatus.toLowerCase(), testObj.title + ' (' + testObj.cls + ')');
  toast(otHi() ? 'स्टेटस बदला गया: ' + nextStatus : 'Status updated: ' + nextStatus);
  renderPage();
}

function otDeleteTest(id) {
  if (!otCanManage()) { toast(t('tNotAllowed')); return; }
  ensureOnlineTestsDb();
  var testObj = db.onlineTests.find(function (x) { return x.id === id; });
  if (!testObj) return;
  if (state.role === 'teacher' && otAllowedClasses().indexOf(testObj.cls) === -1) { toast(t('tNotAllowed')); return; }
  var doDel = function () {
    db.onlineTests = db.onlineTests.filter(function (x) { return x.id !== id; });
    saveDB(db);
    if (state.role === 'teacher' && state.cloudTeacherToken) {
      otCallSyncFn({ action: 'teacher_delete', token: state.cloudTeacherToken, local_id: id });
    }
    if (typeof logAudit === 'function') logAudit('Online test deleted', testObj.title + ' (' + testObj.cls + ')');
    toast(otHi() ? 'टेस्ट हटाया गया' : 'Test deleted');
    renderPage();
  };
  if (typeof confirmAction === 'function') {
    confirmAction(otHi() ? 'टेस्ट हटाएँ?' : 'Delete Online Test?', (otHi() ? 'क्या आप "' + testObj.title + '" को हटाना चाहते हैं?' : 'Delete "' + testObj.title + '"?'), doDel, true);
  } else {
    doDel();
  }
}

/* ================= Student Test-Taking Actions ================= */
function otStartTest(id) {
  if (state.role !== 'student') { toast(t('tNotAllowed')); return; }
  ensureOnlineTestsDb();
  var me = typeof meStudent === 'function' ? meStudent() : null;
  if (!me) { toast(t('tNotAllowed')); return; }
  var testObj = db.onlineTests.find(function (x) { return x.id === id; });
  if (!testObj || testObj.status !== 'Published' || testObj.cls !== me.cls) {
    toast(otHi() ? 'यह टेस्ट अभी उपलब्ध नहीं है' : 'This test is not available');
    return;
  }
  var already = db.testSubmissions.find(function (s) { return s.testId === id && s.studentId === me.id; });
  if (already) {
    otState.reviewSubId = already.id;
    renderPage();
    return;
  }
  var durMs = (Number(testObj.durationMin) || 20) * 60 * 1000;
  otState.takingId = id;
  otState.answers = {};
  otState.startedAt = Date.now();
  otState.endsAt = otState.startedAt + durMs;
  otState.reviewSubId = null;
  renderPage();
  otStartTimer();
}

function otSetMatchAnswer(qId, pairIdx, val) {
  if (!otState.answers[qId] || typeof otState.answers[qId] !== 'object') otState.answers[qId] = {};
  otState.answers[qId][pairIdx] = val;
  otSetAnswer(qId, otState.answers[qId]);
}

function otSetAnswer(qId, val) {
  otState.answers[qId] = val;
  var prog = $('otAnsProg');
  if (prog && otState.takingId) {
    var testObj = (db.onlineTests || []).find(function (x) { return x.id === otState.takingId; });
    if (testObj) {
      var ansCnt = Object.keys(otState.answers).filter(function (k) {
        var v = otState.answers[k];
        if (v && typeof v === 'object') return Object.keys(v).some(function (pk) { return String(v[pk] || '').trim() !== ''; });
        return String(v || '').trim() !== '';
      }).length;
      prog.textContent = ansCnt + '/' + testObj.questions.length;
    }
  }
}

function otSubmitTest(autoTimeUp) {
  if (state.role !== 'student' || !otState.takingId) return null;
  ensureOnlineTestsDb();
  var me = typeof meStudent === 'function' ? meStudent() : null;
  var testObj = db.onlineTests.find(function (x) { return x.id === otState.takingId; });
  if (!me || !testObj) { otClearTimer(); otState.takingId = null; return null; }
  otClearTimer();
  var graded = gradeOnlineTest(testObj, otState.answers);
  var sub = {
    id: uniqueId('otsub'),
    testId: testObj.id,
    studentId: me.id,
    studentName: me.name || 'Student',
    cls: me.cls || testObj.cls,
    answers: JSON.parse(JSON.stringify(otState.answers)),
    score: graded.score,
    totalMarks: graded.totalMarks,
    pct: graded.pct,
    submittedAt: new Date().toISOString()
  };
  db.testSubmissions.unshift(sub);
  saveDB(db);
  if (db && db.cloudSchoolId && me && me.srvId) {
    otCallSyncFn({ action: 'student_submit', school_id: db.cloudSchoolId, student_srv_id: me.srvId, submission: sub });
  }
  otState.takingId = null;
  otState.answers = {};
  otState.reviewSubId = sub.id;
  toast(autoTimeUp
    ? (otHi() ? 'समय समाप्त — टेस्ट अपने-आप सबमिट हो गया!' : 'Time up — test auto-submitted!')
    : (otHi() ? 'टेस्ट सबमिट हो गया! स्कोर: ' + sub.score + '/' + sub.totalMarks : 'Test submitted! Score: ' + sub.score + '/' + sub.totalMarks));
  renderPage();
  return sub;
}

/* ================= Page Renderers ================= */
function otRenderEditor(hi) {
  var d = otState.draftTest;
  var classes = otAllowedClasses();
  var clsOpts = classes.map(function (c) {
    return '<option value="' + esc(c) + '" ' + (d.cls === c ? 'selected' : '') + '>' + esc(c) + '</option>';
  }).join('');
  var qListHtml = d.questions.length
    ? d.questions.map(function (q, idx) {
        var typeLbl = q.type === 'fill' ? (hi ? 'रिक्त स्थान' : 'Fill in Blank')
          : q.type === 'tf' ? (hi ? 'सही/गलत' : 'True/False')
          : q.type === 'match' ? (hi ? 'मिलान करें' : 'Match Following')
          : q.type === 'short' ? (hi ? 'लघु उत्तर' : 'Short Answer')
          : 'MCQ';
        var optsHtml = q.type === 'mcq' && q.options.length
          ? '<div class="ot-q-opts">' + q.options.map(function (o, oi) { return '<span><b>' + String.fromCharCode(65 + oi) + '.</b> ' + esc(o) + '</span>'; }).join('') + '</div>'
          : '';
        return '<div class="ot-q-item"><div class="head-row"><div><span class="badge blue">' + typeLbl + '</span> <span class="badge grey">' + (q.marks || 1) + ' ' + (hi ? 'अंक' : 'mark') + '</span> <b>Q' + (idx + 1) + '. ' + esc(q.q) + '</b></div>' +
          '<button type="button" class="btn ghost sm danger" onclick="otRemoveQuestion(' + idx + ')">✕</button></div>' +
          optsHtml + '<div class="muted mt-6">✓ ' + (hi ? 'सही उत्तर' : 'Answer') + ': <b>' + esc(q.answer) + '</b></div></div>';
      }).join('')
    : '<div class="empty">' + (hi ? 'अभी कोई प्रश्न नहीं है। नीचे सिंगल प्रश्न जोड़ें या एक साथ CSV/JSON से इम्पोर्ट करें।' : 'No questions yet. Add one below or Bulk Import 50+ questions via CSV/JSON.') + '</div>';

  var bulkPanel = otState.showBulkBox
    ? '<div class="card ot-bulk-card mt-12"><div class="head-row"><h3>📥 ' + (hi ? 'बल्क प्रश्न इम्पोर्ट (CSV या JSON)' : 'Bulk Import Questions (CSV or JSON)') + '</h3>' +
        '<div class="toolbar"><button type="button" class="btn ghost sm" onclick="otDownloadTemplate()">⬇ ' + (hi ? 'CSV टेम्पलेट' : 'CSV Template') + '</button>' +
        '<label class="btn ghost sm pointer">📂 ' + (hi ? 'फ़ाइल चुनें' : 'Upload File') + '<input type="file" accept=".csv,.json,.txt" class="hidden" onchange="otOnBulkFile(this)"></label></div></div>' +
        '<p class="muted mb-8">' + (hi ? 'CSV (type,question,optA,optB,optC,optD,answer,marks) या AI से बना JSON सीधे यहाँ पेस्ट करें:' : 'Paste CSV rows (type,question,optA,optB,optC,optD,answer,marks) or a JSON array directly from AI:') + '</p>' +
        '<textarea id="otBulkText" rows="6" class="w-full" placeholder="mcq,What is 2+2?,2,3,4,5,C,1&#10;fill,Capital of Bihar is ___,,,,,Patna,1&#10;tf,Earth is round,,,,,True,1"></textarea>' +
        '<div class="toolbar mt-10"><button type="button" class="btn green" onclick="otApplyBulkImport()">✓ ' + (hi ? 'सभी प्रश्न जोड़ें' : 'Import All Questions') + '</button>' +
        '<button type="button" class="btn ghost" onclick="otState.showBulkBox=false;renderPage()">' + (hi ? 'बंद करें' : 'Close') + '</button></div></div>'
    : '';

  return '<div class="page-head"><div><h2>📝 ' + (otState.editingId === '__new__' ? (hi ? 'नया ऑनलाइन टेस्ट बनाएँ' : 'Create Online Test') : (hi ? 'टेस्ट संपादित करें' : 'Edit Online Test')) + '</h2>' +
    '<p>' + d.questions.length + ' ' + (hi ? 'प्रश्न' : 'questions') + ' • ' + otCalcTotalMarks(d.questions) + ' ' + (hi ? 'कुल अंक' : 'total marks') + '</p></div>' +
    '<div class="toolbar"><button type="button" class="btn ghost" onclick="otCancelEdit()">← ' + (hi ? 'वापस' : 'Back') + '</button>' +
    '<button type="button" class="btn ghost" onclick="otSaveTest(false)">💾 ' + (hi ? 'ड्राफ्ट सेव' : 'Save Draft') + '</button>' +
    '<button type="button" class="btn green" onclick="otSaveTest(true)">🚀 ' + (hi ? 'पब्लिश करें' : 'Publish Test') + '</button></div></div>' +
    '<div class="card"><div class="form-grid">' +
      '<div class="field"><label>' + (hi ? 'टेस्ट का नाम' : 'Test Title') + ' *</label><input id="otTitle" value="' + esc(d.title) + '" placeholder="' + (hi ? 'जैसे: Science Chapter 1 Quiz' : 'e.g. Science Chapter 1 Quiz') + '"></div>' +
      '<div class="field"><label>' + (hi ? 'कक्षा' : 'Class') + '</label><select id="otCls">' + clsOpts + '</select></div>' +
      '<div class="field"><label>' + (hi ? 'विषय' : 'Subject') + '</label><input id="otSubj" value="' + esc(d.subject) + '" placeholder="' + (hi ? 'जैसे: Science, Maths' : 'e.g. Science, Maths') + '"></div>' +
      '<div class="field"><label>' + (hi ? 'समय (मिनट)' : 'Duration (mins)') + '</label><input id="otDur" type="number" min="1" max="300" value="' + (d.durationMin || 20) + '"></div>' +
      '<div class="field"><label>' + (hi ? 'अंतिम तिथि' : 'Due Date') + '</label><input id="otDue" type="date" value="' + esc(d.dueDate || '') + '"></div>' +
      '<div class="field"><label>' + (hi ? 'स्टेटस' : 'Status') + '</label><select id="otStatus">' +
        ['Draft', 'Published', 'Closed'].map(function (st) { return '<option value="' + st + '" ' + (d.status === st ? 'selected' : '') + '>' + st + '</option>'; }).join('') +
      '</select></div>' +
    '</div></div>' +
    '<div class="card mt-12"><div class="head-row"><h3>➕ ' + (hi ? 'प्रश्न जोड़ें' : 'Add Question') + '</h3>' +
      '<button type="button" class="btn ai-gold-btn sm" onclick="otSyncDraftMeta();otState.showBulkBox=!otState.showBulkBox;renderPage()">📥 ' + (hi ? 'बल्क इम्पोर्ट (CSV / JSON)' : 'Bulk Import (CSV / JSON)') + '</button></div>' +
      '<div class="form-grid mt-8">' +
        '<div class="field"><label>' + (hi ? 'प्रकार' : 'Type') + '</label><select id="otQType" onchange="otToggleQTypeFields(this.value)">' +
          '<option value="mcq">MCQ (Multiple Choice)</option>' +
          '<option value="fill">' + (hi ? 'रिक्त स्थान (Fill in Blank)' : 'Fill in the Blank') + '</option>' +
          '<option value="tf">' + (hi ? 'सही / गलत (True / False)' : 'True / False') + '</option>' +
          '<option value="match">' + (hi ? 'मिलान करें (Match the Following)' : 'Match the Following') + '</option>' +
          '<option value="short">' + (hi ? 'लघु / वर्णनात्मक उत्तर (Short Answer)' : 'Short / Descriptive Answer') + '</option>' +
        '</select></div>' +
        '<div class="field"><label>' + (hi ? 'अंक' : 'Marks') + '</label><input id="otQMarks" type="number" min="1" max="50" value="1"></div>' +
      '</div>' +
      '<div class="field mt-8"><label>' + (hi ? 'प्रश्न' : 'Question') + ' *</label><input id="otQText" placeholder="' + (hi ? 'यहाँ प्रश्न लिखें…' : 'Enter question text…') + '"></div>' +
      '<div id="otMcqFields" class="form-grid mt-8">' +
        '<div class="field"><label>Option A</label><input id="otOptA" placeholder="Option A"></div>' +
        '<div class="field"><label>Option B</label><input id="otOptB" placeholder="Option B"></div>' +
        '<div class="field"><label>Option C</label><input id="otOptC" placeholder="Option C"></div>' +
        '<div class="field"><label>Option D</label><input id="otOptD" placeholder="Option D"></div>' +
        '<div class="field"><label>' + (hi ? 'सही विकल्प' : 'Correct Option') + '</label><select id="otQAnsMcq"><option value="A">A</option><option value="B">B</option><option value="C">C</option><option value="D">D</option></select></div>' +
      '</div>' +
      '<div id="otFillFields" class="field mt-8 hidden"><label>' + (hi ? 'सही उत्तर (एक से ज़्यादा के लिए | लगाएँ)' : 'Correct Answer (separate alternatives with |)') + '</label><input id="otQAnsFill" placeholder="e.g. New Delhi|Delhi"></div>' +
      '<div id="otTfFields" class="field mt-8 hidden"><label>' + (hi ? 'सही उत्तर' : 'Correct Answer') + '</label><select id="otQAnsTf"><option value="True">True / सही</option><option value="False">False / गलत</option></select></div>' +
      '<div id="otMatchFields" class="field mt-8 hidden"><label>' + (hi ? 'जोड़ियाँ लिखें (हर लाइन पर Left = Right)' : 'Match Pairs (one per line: Left = Right)') + '</label><textarea id="otQAnsMatch" rows="4" placeholder="Bihar = Patna&#10;Maharashtra = Mumbai&#10;UP = Lucknow"></textarea></div>' +
      '<div id="otShortFields" class="field mt-8 hidden"><label>' + (hi ? 'मुख्य शब्द / मॉडल उत्तर (वैकल्पिक, | से अलग करें)' : 'Keywords / Model Answer (optional, separate with |)') + '</label><input id="otQAnsShort" placeholder="e.g. sunlight|chlorophyll"></div>' +
      '<div class="mt-10"><button type="button" class="btn" onclick="otAddSingleQuestion()">+ ' + (hi ? 'यह प्रश्न जोड़ें' : 'Add This Question') + '</button></div>' +
    '</div>' +
    bulkPanel +
    '<div class="card mt-12"><h3>📋 ' + (hi ? 'जोड़े गए प्रश्न' : 'Questions List') + ' (' + d.questions.length + ')</h3><div class="ot-q-list mt-10">' + qListHtml + '</div></div>';
}

function otToggleQTypeFields(val) {
  if ($('otMcqFields')) $('otMcqFields').classList.toggle('hidden', val !== 'mcq');
  if ($('otFillFields')) $('otFillFields').classList.toggle('hidden', val !== 'fill');
  if ($('otTfFields')) $('otTfFields').classList.toggle('hidden', val !== 'tf');
  if ($('otMatchFields')) $('otMatchFields').classList.toggle('hidden', val !== 'match');
  if ($('otShortFields')) $('otShortFields').classList.toggle('hidden', val !== 'short');
}

function otRenderReview(subId, hi) {
  ensureOnlineTestsDb();
  var sub = db.testSubmissions.find(function (s) { return s.id === subId; });
  if (!sub) { otState.reviewSubId = null; return onlineTestsPage(); }
  var testObj = db.onlineTests.find(function (x) { return x.id === sub.testId; });
  var graded = testObj ? gradeOnlineTest(testObj, sub.answers) : null;
  var pass = (sub.pct || 0) >= 40;
  var rowsHtml = graded
    ? graded.breakdown.map(function (b, idx) {
        return '<div class="ot-q-item ' + (b.correct ? 'ot-ok' : 'ot-bad') + '"><div class="head-row"><b>Q' + (idx + 1) + '. ' + esc(b.q) + '</b><span class="badge ' + (b.correct ? 'green' : 'red') + '">' + (b.correct ? '✓ +' + b.earned : '✕ 0/' + b.maxMarks) + '</span></div>' +
          '<div class="muted mt-6">' + (hi ? 'आपका उत्तर' : 'Given') + ': <b>' + esc(b.given || '—') + '</b> • ' + (hi ? 'सही उत्तर' : 'Correct') + ': <b>' + esc(b.expected) + '</b></div></div>';
      }).join('')
    : '<p class="muted">Test questions unavailable.</p>';
  return '<div class="page-head"><div><h2>📊 ' + esc(testObj ? testObj.title : 'Test Result') + '</h2><p>' + esc(sub.studentName) + ' • ' + esc(sub.cls) + ' • ' + esc(String(sub.submittedAt || '').slice(0, 10)) + '</p></div>' +
    '<div class="toolbar"><button type="button" class="btn ghost" onclick="otState.reviewSubId=null;renderPage()">← ' + (hi ? 'वापस' : 'Back') + '</button></div></div>' +
    '<div class="stats">' +
      statCard('🎯', pass ? 'green' : 'red', hi ? 'स्कोर' : 'Score', sub.score + '/' + sub.totalMarks, '', pass ? 'up' : 'down') +
      statCard('📈', pass ? 'blue' : 'orange', hi ? 'प्रतिशत' : 'Percentage', (sub.pct || 0) + '%', '', pass ? 'up' : 'down') +
      statCard('🏆', pass ? 'green' : 'red', hi ? 'परिणाम' : 'Result', pass ? (hi ? 'उत्तीर्ण (Pass)' : 'Pass') : (hi ? 'प्रयास करें' : 'Needs Practice'), '', pass ? 'up' : 'down') +
    '</div>' +
    '<div class="card mt-12"><h3>' + (hi ? 'उत्तर विश्लेषण' : 'Answer Key Review') + '</h3><div class="ot-q-list mt-10">' + rowsHtml + '</div></div>';
}

function otRenderResults(testId, hi) {
  ensureOnlineTestsDb();
  var testObj = db.onlineTests.find(function (x) { return x.id === testId; });
  if (!testObj) { otState.resultsId = null; return onlineTestsPage(); }
  var subs = db.testSubmissions.filter(function (s) { return s.testId === testId; });
  var avgPct = subs.length ? Math.round(subs.reduce(function (a, b) { return a + (b.pct || 0); }, 0) / subs.length) : 0;
  var high = subs.length ? Math.max.apply(null, subs.map(function (s) { return s.score || 0; })) : 0;
  var passCnt = subs.filter(function (s) { return (s.pct || 0) >= 40; }).length;
  var trs = subs.map(function (s) {
    var pass = (s.pct || 0) >= 40;
    return '<tr><td><b>' + esc(s.studentName) + '</b></td><td>' + esc(s.cls) + '</td><td><b>' + s.score + '/' + s.totalMarks + '</b></td>' +
      '<td><span class="badge ' + (pass ? 'green' : 'red') + '">' + (s.pct || 0) + '%</span></td>' +
      '<td class="nowrap">' + esc(String(s.submittedAt || '').slice(0, 16).replace('T', ' ')) + '</td>' +
      '<td><button type="button" class="btn ghost sm" onclick="otState.reviewSubId=\'' + esc(s.id) + '\';renderPage()">' + (hi ? 'उत्तर देखें' : 'Review') + '</button></td></tr>';
  }).join('');
  return '<div class="page-head"><div><h2>📊 ' + esc(testObj.title) + ' — ' + (hi ? 'परिणाम' : 'Results') + '</h2><p>' + esc(testObj.cls) + ' • ' + esc(testObj.subject || 'General') + ' • ' + testObj.questions.length + ' Qs</p></div>' +
    '<div class="toolbar"><button type="button" class="btn ghost" onclick="otState.resultsId=null;renderPage()">← ' + (hi ? 'वापस' : 'Back') + '</button></div></div>' +
    '<div class="stats">' +
      statCard('👥', 'blue', hi ? 'कुल सबमिशन' : 'Submissions', subs.length, '', 'up') +
      statCard('📈', 'green', hi ? 'औसत स्कोर' : 'Avg Score', avgPct + '%', '', 'up') +
      statCard('🏆', 'orange', hi ? 'सर्वोच्च अंक' : 'Highest', high + '/' + (testObj.totalMarks || otCalcTotalMarks(testObj.questions)), '', 'up') +
      statCard('✅', 'green', hi ? 'उत्तीर्ण छात्र' : 'Passed', passCnt + '/' + subs.length, '', 'up') +
    '</div>' +
    '<div class="card mt-12"><div class="tbl-wrap"><table><thead><tr><th>' + (hi ? 'छात्र' : 'Student') + '</th><th>' + (hi ? 'कक्षा' : 'Class') + '</th><th>' + (hi ? 'अंक' : 'Score') + '</th><th>%</th><th>' + (hi ? 'समय' : 'Submitted') + '</th><th>' + (hi ? 'विवरण' : 'Action') + '</th></tr></thead><tbody>' +
      (trs || '<tr><td colspan="6"><div class="empty">' + (hi ? 'अभी किसी छात्र ने यह टेस्ट नहीं दिया है।' : 'No student submissions yet.') + '</div></td></tr>') +
    '</tbody></table></div></div>';
}

function otRenderRunner(testId, hi) {
  ensureOnlineTestsDb();
  var testObj = db.onlineTests.find(function (x) { return x.id === testId; });
  if (!testObj) { otState.takingId = null; return onlineTestsPage(); }
  var leftSec = Math.max(0, Math.ceil((otState.endsAt - Date.now()) / 1000));
  var ansCnt = Object.keys(otState.answers).filter(function (k) { return String(otState.answers[k] || '').trim() !== ''; }).length;
  var qsHtml = testObj.questions.map(function (q, idx) {
    var qid = q.id || ('q' + idx);
    var curVal = otState.answers[qid] || '';
    var inputHtml = '';
    if (q.type === 'fill') {
      inputHtml = '<input type="text" class="ot-fill-inp" value="' + esc(curVal) + '" placeholder="' + (hi ? 'अपना उत्तर लिखें…' : 'Type your answer…') + '" oninput="otSetAnswer(\'' + esc(qid) + '\', this.value)">';
    } else if (q.type === 'short') {
      inputHtml = '<textarea rows="3" class="w-full" placeholder="' + (hi ? 'अपना उत्तर विस्तार से लिखें…' : 'Write your answer here…') + '" oninput="otSetAnswer(\'' + esc(qid) + '\', this.value)">' + esc(curVal) + '</textarea>';
    } else if (q.type === 'match') {
      var pairs = Array.isArray(q.pairs) && q.pairs.length ? q.pairs : otParseMatchPairs(q.answer);
      var rightOpts = pairs.map(function (p) { return p.right; }).slice().sort();
      var curMap = (curVal && typeof curVal === 'object') ? curVal : {};
      inputHtml = '<div class="ot-match-grid">' + pairs.map(function (p, pi) {
        var sel = curMap[pi] || '';
        return '<div class="ot-match-row"><b>' + esc(p.left) + '</b><select onchange="otSetMatchAnswer(\'' + esc(qid) + '\',' + pi + ',this.value)"><option value="">— ' + (hi ? 'चुनें' : 'Select') + ' —</option>' +
          rightOpts.map(function (ro) { return '<option value="' + esc(ro) + '" ' + (sel === ro ? 'selected' : '') + '>' + esc(ro) + '</option>'; }).join('') +
        '</select></div>';
      }).join('') + '</div>';
    } else if (q.type === 'tf') {
      inputHtml = '<div class="ot-tf-row">' +
        ['True', 'False'].map(function (v) {
          var lbl = v === 'True' ? (hi ? 'सही (True)' : 'True') : (hi ? 'गलत (False)' : 'False');
          return '<label class="ot-opt-card' + (curVal === v ? ' on' : '') + '"><input type="radio" name="otq_' + idx + '" value="' + v + '" ' + (curVal === v ? 'checked' : '') + ' onchange="otSetAnswer(\'' + esc(qid) + '\',\'' + v + '\');renderPage()"><span>' + lbl + '</span></label>';
        }).join('') + '</div>';
    } else {
      inputHtml = '<div class="ot-opts-grid">' +
        (q.options || []).map(function (opt, oi) {
          var letter = String.fromCharCode(65 + oi);
          var checked = curVal === letter;
          return '<label class="ot-opt-card' + (checked ? ' on' : '') + '"><input type="radio" name="otq_' + idx + '" value="' + letter + '" ' + (checked ? 'checked' : '') + ' onchange="otSetAnswer(\'' + esc(qid) + '\',\'' + letter + '\');renderPage()"><b>' + letter + '.</b> <span>' + esc(opt) + '</span></label>';
        }).join('') + '</div>';
    }
    return '<div class="card ot-run-q"><div class="head-row"><b>Q' + (idx + 1) + '. ' + esc(q.q) + '</b><span class="badge grey">' + (q.marks || 1) + ' ' + (hi ? 'अंक' : 'mark') + '</span></div><div class="mt-10">' + inputHtml + '</div></div>';
  }).join('');

  return '<div class="ot-runner-bar"><div><b>📝 ' + esc(testObj.title) + '</b><div class="muted">' + esc(testObj.subject || '') + ' • ' + (hi ? 'उत्तर दिए' : 'Answered') + ': <b id="otAnsProg">' + ansCnt + '/' + testObj.questions.length + '</b></div></div>' +
    '<div class="toolbar"><span class="ot-timer" id="otTimerVal">⏱ ' + otFormatSecs(leftSec) + '</span>' +
    '<button type="button" class="btn green" onclick="otSubmitTest(false)">✓ ' + (hi ? 'टेस्ट सबमिट करें' : 'Submit Test') + '</button></div></div>' +
    qsHtml +
    '<div class="card mt-12"><div class="head-row"><span class="muted">' + (hi ? 'सबमिट करते ही आपको तुरंत स्कोर और सही उत्तर दिख जाएँगे।' : 'Instant auto-grading and answer review right after submit.') + '</span>' +
    '<button type="button" class="btn green" onclick="otSubmitTest(false)">✓ ' + (hi ? 'टेस्ट सबमिट करें' : 'Submit Test') + '</button></div></div>';
}

function onlineTestsPage() {
  ensureOnlineTestsDb();
  otCloudRefreshIfNeeded(false);
  var hi = otHi();
  if (otState.reviewSubId) return otRenderReview(otState.reviewSubId, hi);
  if (otState.takingId && state.role === 'student') return otRenderRunner(otState.takingId, hi);
  if (otState.editingId && otCanManage()) return otRenderEditor(hi);
  if (otState.resultsId) return otRenderResults(otState.resultsId, hi);

  var isStudent = state.role === 'student';
  var isParent = state.role === 'parent';
  var canManage = otCanManage();

  // Student / Parent view
  if (isStudent || isParent) {
    var me = typeof meStudent === 'function' ? meStudent() : null;
    var myCls = me ? me.cls : '';
    var tests = db.onlineTests.filter(function (x) {
      if (x.cls !== myCls) return false;
      if (x.status === 'Published') return true;
      return me && db.testSubmissions.some(function (s) { return s.testId === x.id && s.studentId === me.id; });
    });
    var cards = tests.map(function (tObj) {
      var sub = me ? db.testSubmissions.find(function (s) { return s.testId === tObj.id && s.studentId === me.id; }) : null;
      var actionBtn = sub
        ? '<button type="button" class="btn ghost sm" onclick="otState.reviewSubId=\'' + esc(sub.id) + '\';renderPage()">📊 ' + (hi ? 'परिणाम देखें' : 'View Result') + ' (' + sub.score + '/' + sub.totalMarks + ')</button>'
        : (isStudent
          ? '<button type="button" class="btn green sm" onclick="otStartTest(\'' + esc(tObj.id) + '\')">▶ ' + (hi ? 'टेस्ट शुरू करें' : 'Start Test') + '</button>'
          : '<span class="badge orange">' + (hi ? 'अभी नहीं दिया' : 'Not Attempted') + '</span>');
      return '<div class="card ot-test-card"><div class="head-row"><div><h3>📝 ' + esc(tObj.title) + '</h3>' +
        '<p class="muted">' + esc(tObj.subject || 'General') + ' • ' + tObj.questions.length + ' ' + (hi ? 'प्रश्न' : 'Questions') + ' • ' + (tObj.totalMarks || otCalcTotalMarks(tObj.questions)) + ' ' + (hi ? 'अंक' : 'Marks') + ' • ⏱ ' + (tObj.durationMin || 20) + ' ' + (hi ? 'मिनट' : 'min') + '</p></div>' +
        '<div class="toolbar">' + (sub ? '<span class="badge ' + ((sub.pct || 0) >= 40 ? 'green' : 'red') + '">' + (sub.pct || 0) + '%</span>' : '<span class="badge blue">' + esc(tObj.status) + '</span>') + actionBtn + '</div></div></div>';
    }).join('');
    return '<div class="page-head"><div><h2>💻 ' + (hi ? 'ऑनलाइन टेस्ट' : 'Online Tests') + '</h2><p>' + (myCls ? (hi ? 'कक्षा ' + esc(myCls) + ' के उपलब्ध टेस्ट' : 'Online tests for Class ' + esc(myCls)) : '') + '</p></div></div>' +
      (cards || '<div class="card"><div class="empty">' + (hi ? 'आपकी कक्षा के लिए अभी कोई ऑनलाइन टेस्ट पब्लिश नहीं हुआ है।' : 'No online tests published for your class yet.') + '</div></div>');
  }

  // School Admin / Teacher / Principal view
  var allowedCls = state.role === 'teacher' ? otAllowedClasses() : null;
  var visible = db.onlineTests.filter(function (x) {
    if (allowedCls && allowedCls.indexOf(x.cls) === -1) return false;
    if (otState.clsFilter !== 'All' && x.cls !== otState.clsFilter) return false;
    if (otState.statusFilter !== 'All' && x.status !== otState.statusFilter) return false;
    return true;
  });
  var pubCount = visible.filter(function (x) { return x.status === 'Published'; }).length;
  var subCount = db.testSubmissions.filter(function (s) { return visible.some(function (tObj) { return tObj.id === s.testId; }); }).length;
  var clsFilterOpts = ['All'].concat(otAllowedClasses()).map(function (c) {
    return '<option value="' + esc(c) + '" ' + (otState.clsFilter === c ? 'selected' : '') + '>' + (c === 'All' ? (hi ? 'सभी कक्षाएँ' : 'All Classes') : esc(c)) + '</option>';
  }).join('');

  var listHtml = visible.map(function (tObj) {
    var subs = db.testSubmissions.filter(function (s) { return s.testId === tObj.id; });
    var stBadge = tObj.status === 'Published' ? 'green' : tObj.status === 'Closed' ? 'grey' : 'orange';
    var mgmtBtns = canManage
      ? '<button type="button" class="btn ghost sm" onclick="otEditTest(\'' + esc(tObj.id) + '\')">✏️ ' + (hi ? 'संपादित' : 'Edit') + '</button>' +
        (tObj.status === 'Published'
          ? '<button type="button" class="btn ghost sm" onclick="otSetTestStatus(\'' + esc(tObj.id) + '\',\'Closed\')">🔒 ' + (hi ? 'बंद करें' : 'Close') + '</button>'
          : '<button type="button" class="btn green sm" onclick="otSetTestStatus(\'' + esc(tObj.id) + '\',\'Published\')">🚀 ' + (hi ? 'पब्लिश' : 'Publish') + '</button>') +
        '<button type="button" class="btn ghost sm danger" onclick="otDeleteTest(\'' + esc(tObj.id) + '\')">🗑</button>'
      : '';
    return '<div class="card ot-test-card"><div class="head-row"><div><h3>📝 ' + esc(tObj.title) + ' <span class="badge ' + stBadge + '">' + esc(tObj.status) + '</span></h3>' +
      '<p class="muted">' + esc(tObj.cls) + ' • ' + esc(tObj.subject || 'General') + ' • ' + tObj.questions.length + ' ' + (hi ? 'प्रश्न' : 'Qs') + ' • ' + (tObj.totalMarks || otCalcTotalMarks(tObj.questions)) + ' ' + (hi ? 'अंक' : 'Marks') + ' • ⏱ ' + (tObj.durationMin || 20) + 'm • ' + subs.length + ' ' + (hi ? 'सबमिशन' : 'attempts') + '</p></div>' +
      '<div class="toolbar"><button type="button" class="btn ghost sm" onclick="otState.resultsId=\'' + esc(tObj.id) + '\';renderPage()">📊 ' + (hi ? 'परिणाम' : 'Results') + ' (' + subs.length + ')</button>' + mgmtBtns + '</div></div></div>';
  }).join('');

  return '<div class="page-head"><div><h2>💻 ' + (hi ? 'ऑनलाइन टेस्ट' : 'Online Tests') + '</h2><p>' + (hi ? 'MCQ, रिक्त स्थान और सही/गलत टेस्ट बनाएँ, CSV/JSON से बल्क अपलोड करें और तुरंत परिणाम देखें' : 'Create MCQ, Fill-in-the-blank & True/False tests, bulk import via CSV/JSON, and auto-grade instantly') + '</p></div>' +
    '<div class="toolbar"><select onchange="otState.clsFilter=this.value;renderPage()">' + clsFilterOpts + '</select>' +
    '<select onchange="otState.statusFilter=this.value;renderPage()">' +
      ['All', 'Draft', 'Published', 'Closed'].map(function (st) { return '<option value="' + st + '" ' + (otState.statusFilter === st ? 'selected' : '') + '>' + st + '</option>'; }).join('') +
    '</select>' +
    (canManage ? '<button type="button" class="btn ghost" onclick="otDownloadTemplate()">⬇ ' + (hi ? 'CSV टेम्पलेट' : 'CSV Template') + '</button><button type="button" class="btn" onclick="otNewTest()">+ ' + (hi ? 'नया टेस्ट बनाएँ' : 'Create Test') + '</button>' : '') +
    '</div></div>' +
    '<div class="stats">' +
      statCard('📝', 'blue', hi ? 'कुल टेस्ट' : 'Total Tests', visible.length, '', 'up') +
      statCard('🚀', 'green', hi ? 'पब्लिश टेस्ट' : 'Published', pubCount, '', 'up') +
      statCard('📊', 'orange', hi ? 'छात्र सबमिशन' : 'Submissions', subCount, '', 'up') +
    '</div>' +
    (listHtml || '<div class="card"><div class="empty">' + (hi ? 'अभी कोई ऑनलाइन टेस्ट नहीं बना है। "+ नया टेस्ट बनाएँ" दबाकर शुरू करें।' : 'No online tests yet. Click "+ Create Test" to create one or bulk import questions.') + '</div></div>');
}

// Self-register on role page maps (same pattern as ai-center.js)
if (typeof PAGE_SCHOOL !== 'undefined') PAGE_SCHOOL.onlineTests = onlineTestsPage;
if (typeof PAGE_TEACHER !== 'undefined') PAGE_TEACHER.onlineTests = onlineTestsPage;
if (typeof PAGE_STUDENT !== 'undefined') PAGE_STUDENT.onlineTests = onlineTestsPage;
if (typeof PAGE_PRINCIPAL !== 'undefined') PAGE_PRINCIPAL.onlineTests = onlineTestsPage;
if (typeof PAGE_PARENT !== 'undefined') PAGE_PARENT.onlineTests = onlineTestsPage;
