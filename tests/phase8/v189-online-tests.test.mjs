import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAppContext } from '../harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('v189: parseBulkQuestions imports CSV and JSON (MCQ, Fill-in-the-blank, True/False)', () => {
  const ctx = createAppContext();
  const csvRes = JSON.parse(ctx.run(`JSON.stringify(parseBulkQuestions([
    'type,question,optA,optB,optC,optD,answer,marks',
    'mcq,Capital of India?,Mumbai,New Delhi,Kolkata,Chennai,B,2',
    'fill,Water boils at ___ C,,,,,100|100C,1',
    'tf,Sun rises in East,,,,,True,1'
  ].join('\\n')))`));
  assert.equal(csvRes.questions.length, 3);
  assert.equal(csvRes.errors.length, 0);
  assert.equal(csvRes.questions[0].type, 'mcq');
  assert.equal(csvRes.questions[0].marks, 2);
  assert.equal(csvRes.questions[1].type, 'fill');
  assert.equal(csvRes.questions[2].type, 'tf');

  const jsonRes = JSON.parse(ctx.run(`JSON.stringify(parseBulkQuestions(JSON.stringify([
    { type: 'mcq', q: '2+2=?', options: ['3','4','5','6'], answer: 'B', marks: 1 },
    { type: 'fill', q: 'Capital of Bihar?', answer: 'Patna', marks: 2 }
  ])))`));
  assert.equal(jsonRes.questions.length, 2);
  assert.equal(jsonRes.errors.length, 0);
});

test('v189: gradeOnlineTest auto-grades MCQ, Fill-in-the-blank (case-insensitive + alternatives), and True/False', () => {
  const ctx = createAppContext();
  const res = JSON.parse(ctx.run(`(() => {
    var tObj = {
      questions: [
        { id: 'q1', type: 'mcq', q: '2+2?', options: ['3','4','5','6'], answer: 'B', marks: 2 },
        { id: 'q2', type: 'fill', q: 'Capital of India?', answer: 'New Delhi|Delhi', marks: 2 },
        { id: 'q3', type: 'tf', q: 'Earth is flat', answer: 'False', marks: 1 }
      ]
    };
    return JSON.stringify(gradeOnlineTest(tObj, { q1: 'B', q2: '  delhi ', q3: 'True' }));
  })()`));
  assert.equal(res.score, 4);
  assert.equal(res.totalMarks, 5);
  assert.equal(res.pct, 80);
  assert.equal(res.correctCount, 2);
  assert.equal(res.breakdown[0].correct, true);
  assert.equal(res.breakdown[1].correct, true);
  assert.equal(res.breakdown[2].correct, false);
});

test('v189: Admin/Teacher create & publish test, Student sees & submits it, and results appear in analytics', () => {
  const ctx = createAppContext();
  const out = JSON.parse(ctx.run(`(() => {
    renderPage = function () {};
    db = seedDB();
    var stu = db.students[0];
    // 1. School Admin creates & publishes a test for stu.cls
    state.role = 'school';
    state.user = { role: 'school', name: 'Admin' };
    var tObj = {
      id: 'ot_live_1',
      title: 'Science Unit Test',
      cls: stu.cls,
      subject: 'Science',
      durationMin: 15,
      status: 'Published',
      questions: [
        { id: 'q1', type: 'mcq', q: 'H2O is?', options: ['Water','Salt','Air','Fire'], answer: 'A', marks: 5 },
        { id: 'q2', type: 'tf', q: 'Sun is a star', answer: 'True', marks: 5 }
      ],
      totalMarks: 10,
      createdBy: 'Admin'
    };
    db.onlineTests = [tObj];
    db.testSubmissions = [];
    var adminHtml = onlineTestsPage();

    // 2. Student logs in, sees the published test, starts and submits it
    state.role = 'student';
    state.user = { role: 'student', name: stu.name, studentId: stu.id, email: stu.admissionNo };
    var studentListHtml = onlineTestsPage();
    otStartTest('ot_live_1');
    var runnerHtml = onlineTestsPage();
    otSetAnswer('q1', 'A');
    otSetAnswer('q2', 'True');
    var sub = otSubmitTest(false);
    var reviewHtml = onlineTestsPage();

    // 3. Teacher/Admin views Results analytics
    state.role = 'school';
    otState.reviewSubId = null;
    otState.resultsId = 'ot_live_1';
    var resultsHtml = onlineTestsPage();
    otState.resultsId = null;

    return JSON.stringify({
      adminHtml: adminHtml,
      studentListHtml: studentListHtml,
      runnerHtml: runnerHtml,
      subScore: sub ? sub.score : -1,
      subPct: sub ? sub.pct : -1,
      reviewHtml: reviewHtml,
      resultsHtml: resultsHtml
    });
  })()`));

  assert.match(out.adminHtml, /Science Unit Test/);
  assert.match(out.studentListHtml, /Science Unit Test/);
  assert.match(out.studentListHtml, /Start Test/);
  assert.match(out.runnerHtml, /H2O is\?/);
  assert.equal(out.subScore, 10);
  assert.equal(out.subPct, 100);
  assert.match(out.reviewHtml, /10\/10/);
  assert.match(out.resultsHtml, /100%/);
});

test('v189: SQL 72 defines ss_online_tests and ss_test_submissions with RLS and grants', () => {
  const sql = fs.readFileSync(path.join(ROOT, 'supabase', '72_online_tests.sql'), 'utf8');
  assert.match(sql, /create table if not exists public\.ss_online_tests/i);
  assert.match(sql, /create table if not exists public\.ss_test_submissions/i);
  assert.match(sql, /alter table public\.ss_online_tests enable row level security/i);
  assert.match(sql, /alter table public\.ss_test_submissions enable row level security/i);
});

test('v190: Match the Following, Short Answer, and Plain-Text/WhatsApp exam paste import & auto-grade', () => {
  const ctx = createAppContext();
  const out = JSON.parse(ctx.run(`(() => {
    var pt = parseBulkQuestions([
      '1. Which gas do plants absorb?',
      'A) Oxygen',
      'B) Carbon Dioxide',
      'C) Nitrogen',
      'D) Hydrogen',
      'Ans: B',
      '2. Boiling point of water in Celsius?',
      'Ans: 100'
    ].join('\\n'));

    var csvAll = parseBulkQuestions([
      'type,question,optA,optB,optC,optD,answer,marks',
      'match,Match states with capitals,,,,,Bihar=Patna|UP=Lucknow|Maharashtra=Mumbai,3',
      'short,Define photosynthesis,,,,,sunlight|chlorophyll,2'
    ].join('\\n'));

    var graded = gradeOnlineTest({ questions: csvAll.questions }, {
      [csvAll.questions[0].id]: { 0: 'Patna', 1: 'Lucknow', 2: 'Wrong' },
      [csvAll.questions[1].id]: 'Plants make food using sunlight and water.'
    });

    return JSON.stringify({ ptCount: pt.questions.length, pt0Type: pt.questions[0].type, pt1Type: pt.questions[1].type, csvCount: csvAll.questions.length, score: graded.score, total: graded.totalMarks });
  })()`));

  assert.equal(out.ptCount, 2);
  assert.equal(out.pt0Type, 'mcq');
  assert.equal(out.pt1Type, 'fill');
  assert.equal(out.csvCount, 2);
  assert.equal(out.score, 4); // 2/3 of 3 marks = 2 + 2 marks for short answer = 4
  assert.equal(out.total, 5);
});

test('v191: cross-device cloud sync registers ss_online_tests and ss_test_submissions in SB_SYNC_TABLES and online-tests-sync function exists', () => {
  const ctx = createAppContext();
  const res = JSON.parse(ctx.run(`JSON.stringify({
    hasTests: !!SB_SYNC_TABLES.ss_online_tests,
    hasSubs: !!SB_SYNC_TABLES.ss_test_submissions,
    deletable: SB_SYNC_DELETABLE.indexOf('ss_online_tests') !== -1,
    mappedTest: sbMapOnlineTestRow({ id: 'ot1', title: 'Quiz 1', cls: '6th-A', status: 'Published', questions: [{ id: 'q1', marks: 2 }] }, 'sch-1'),
    mappedSub: sbMapTestSubmissionRow({ id: 's1', testId: 'ot1', studentId: 'stu1', studentName: 'Aarav', cls: '6th-A', score: 2, totalMarks: 2 }, 'sch-1')
  })`));
  assert.equal(res.hasTests, true);
  assert.equal(res.hasSubs, true);
  assert.equal(res.deletable, true);
  assert.equal(res.mappedTest.school_id, 'sch-1');
  assert.equal(res.mappedTest.total_marks, 2);
  assert.equal(res.mappedSub.test_local_id, 'ot1');

  const fnSrc = fs.readFileSync(path.join(ROOT, 'supabase', 'functions', 'online-tests-sync', 'index.ts'), 'utf8');
  assert.match(fnSrc, /student_fetch/);
  assert.match(fnSrc, /student_submit/);
  assert.match(fnSrc, /teacher_save/);
});
