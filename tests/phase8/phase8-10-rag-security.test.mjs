import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAppContext } from '../harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('Phase 8: SQL 63 enables pgvector, HNSW index, RLS, and service-role-only ss_ai_search_chunks RPC', () => {
  const sql = fs.readFileSync(path.join(ROOT, 'supabase/63_ai_rag_pgvector.sql'), 'utf8');
  assert.match(sql, /create extension if not exists vector;/i);
  assert.match(sql, /create table if not exists public\.ss_school_documents\b/i);
  assert.match(sql, /create table if not exists public\.ss_school_document_chunks\b/i);
  assert.match(sql, /using hnsw \(embedding vector_cosine_ops\)/i);
  assert.match(sql, /revoke all on function public\.ss_ai_search_chunks/i);
  assert.match(sql, /where c\.school_id = p_school_id/i);
});

test('Phase 8: RAG chunker splits long documents with overlap and enforces role access levels', async () => {
  const rag = await import(new URL('../../supabase/functions/_shared/rag.ts', import.meta.url));
  const longText = Array.from({ length: 20 }, (_, i) => `Rule ${i + 1}: School timing is 7:30 AM to 1:30 PM in summer.`).join(' ');
  const chunks = rag.chunkDocumentText(longText, 300, 60);
  assert.ok(chunks.length >= 3, `expected >= 3 chunks, got ${chunks.length}`);
  assert.deepEqual(rag.allowedDocLevelsForRole('school'), ['admin_only', 'staff', 'all']);
  assert.deepEqual(rag.allowedDocLevelsForRole('teacher'), ['staff', 'all']);
  assert.deepEqual(rag.allowedDocLevelsForRole('parent'), ['all']);
});

test('Phase 9: Knowledge Base UI renders upload form only for admin/principal, not parent', () => {
  const app = createAppContext();
  const res = app.run(`(function () {
    db = seedDB();
    aiState.tab = 'knowledge';
    state.role = 'school';
    var adminHtml = aiCenterPage();
    state.role = 'parent';
    var parentHtml = aiCenterPage();
    return { adminHtml: adminHtml, parentHtml: parentHtml };
  })()`);
  assert.match(res.adminHtml, /aiUploadDoc/);
  assert.doesNotMatch(res.parentHtml, /aiUploadDoc/);
});

test('Phase 9: No frontend file contains GEMINI_API_KEY, AIzaSy, or SUPABASE_SERVICE_ROLE_KEY', () => {
  const frontendFiles = [
    'app.js', 'index.html', 'js/modules/ai-center.js', 'js/modules/turnstile.js',
    'js/modules/fees-ui.js', 'js/modules/students-ops.js', 'js/modules/academics-ui.js',
    'js/modules/people-ui.js', 'js/modules/certificates.js',
  ];
  for (const rel of frontendFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(src, /GEMINI_API_KEY|AIzaSy[A-Za-z0-9_-]{20,}|SUPABASE_SERVICE_ROLE_KEY/, `secret leak in ${rel}`);
  }
});
