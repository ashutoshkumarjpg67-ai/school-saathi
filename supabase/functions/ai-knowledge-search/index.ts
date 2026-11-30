// supabase/functions/ai-knowledge-search/index.ts — Tenant-Isolated RAG Knowledge Base (Phase 8)
// Actions: upload (admin/principal), list (role-filtered), delete (admin), search (vector + keyword fallback).

import { resolveAuthContext, createServiceClient } from '../_shared/auth.ts';
import { cleanDocumentText, chunkDocumentText, allowedDocLevelsForRole, embedTextGemini } from '../_shared/rag.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-ss-session-token, x-ss-role',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const VALID_CATS = new Set(['policy', 'fees', 'admission', 'calendar', 'holidays', 'handbook', 'other']);
const VALID_LEVELS = new Set(['admin_only', 'staff', 'all']);

function jsonRes(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return jsonRes({ error: 'method_not_allowed' }, 405);

  const auth = await resolveAuthContext(req);
  if (!auth) return jsonRes({ error: 'unauthorized' }, 401);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return jsonRes({ error: 'invalid_json' }, 400); }

  const action = String(body.action || 'search').toLowerCase();
  const admin = createServiceClient();
  const allowedLevels = allowedDocLevelsForRole(auth.role);
  const isAdmin = auth.role === 'school' || auth.role === 'principal' || auth.role === 'superadmin';

  if (action === 'list') {
    const { data } = await admin
      .from('ss_school_documents')
      .select('id, title, category, access_level, created_at')
      .eq('school_id', auth.schoolId)
      .in('access_level', allowedLevels)
      .order('created_at', { ascending: false })
      .limit(50);
    return jsonRes({ ok: true, documents: data || [] });
  }

  if (action === 'delete') {
    if (!isAdmin) return jsonRes({ error: 'forbidden' }, 403);
    const docId = String(body.documentId || '').trim();
    if (!docId) return jsonRes({ error: 'missing_document_id' }, 400);
    await admin.from('ss_school_documents').delete().eq('id', docId).eq('school_id', auth.schoolId);
    return jsonRes({ ok: true, deletedId: docId });
  }

  if (action === 'upload') {
    if (!isAdmin) return jsonRes({ error: 'forbidden' }, 403);
    const title = String(body.title || '').trim().slice(0, 160);
    const category = VALID_CATS.has(String(body.category || '')) ? String(body.category) : 'policy';
    const accessLevel = VALID_LEVELS.has(String(body.access_level || '')) ? String(body.access_level) : 'staff';
    const cleaned = cleanDocumentText(String(body.text || ''));
    if (!title || cleaned.length < 20 || cleaned.length > 40000) {
      return jsonRes({ error: 'invalid_document_input' }, 400);
    }

    const { data: doc, error: docErr } = await admin.from('ss_school_documents').insert({
      school_id: auth.schoolId,
      title,
      category,
      access_level: accessLevel,
      raw_text: cleaned,
      uploaded_by: auth.actorId,
    }).select('id, title, category, access_level, created_at').single();
    if (docErr || !doc) return jsonRes({ error: 'document_save_failed' }, 500);

    const chunks = chunkDocumentText(cleaned);
    const rows = [];
    for (let i = 0; i < chunks.length; i++) {
      const emb = await embedTextGemini(chunks[i]);
      rows.push({
        school_id: auth.schoolId,
        document_id: doc.id,
        chunk_index: i,
        content: chunks[i],
        embedding: emb ? `[${emb.join(',')}]` : null,
      });
    }
    if (rows.length) await admin.from('ss_school_document_chunks').insert(rows);
    return jsonRes({ ok: true, document: doc, chunksCreated: rows.length });
  }

  if (action === 'search') {
    const query = cleanDocumentText(String(body.query || '')).slice(0, 500);
    if (!query) return jsonRes({ error: 'missing_query' }, 400);
    const emb = await embedTextGemini(query);
    if (emb) {
      const { data: matches } = await admin.rpc('ss_ai_search_chunks', {
        p_school_id: auth.schoolId,
        p_embedding: `[${emb.join(',')}]`,
        p_access_levels: allowedLevels,
        p_limit: 5,
      });
      const list = (matches || []).filter((m: { similarity: number }) => Number(m.similarity) >= 0.45);
      return jsonRes({ ok: true, found: list.length > 0, results: list });
    }
    // Safe tenant-scoped keyword fallback if embeddings are not configured yet
    const { data: docs } = await admin
      .from('ss_school_document_chunks')
      .select('id, document_id, content, ss_school_documents!inner(title, category, access_level)')
      .eq('school_id', auth.schoolId)
      .ilike('content', `%${query.replace(/[%_]/g, '')}%`)
      .limit(5);
    const filtered = (docs || []).filter((d: { ss_school_documents?: { access_level?: string } }) =>
      allowedLevels.includes(d.ss_school_documents?.access_level || '')
    );
    return jsonRes({ ok: true, found: filtered.length > 0, results: filtered });
  }

  return jsonRes({ error: 'unknown_action' }, 400);
});
