// supabase/functions/_shared/rag.ts — Document Cleaning, Chunking, Access Control & Gemini Embeddings (Phase 8)
// Pure TypeScript helpers (testable directly in Node).

export function cleanDocumentText(raw: string): string {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function chunkDocumentText(text: string, chunkSize = 600, overlap = 100): string[] {
  const cleaned = cleanDocumentText(text);
  if (!cleaned) return [];
  if (cleaned.length <= chunkSize) return [cleaned];
  const chunks: string[] = [];
  let start = 0;
  const step = Math.max(100, chunkSize - overlap);
  while (start < cleaned.length && chunks.length < 40) {
    let end = Math.min(cleaned.length, start + chunkSize);
    if (end < cleaned.length) {
      const lastBreak = Math.max(cleaned.lastIndexOf('\n', end), cleaned.lastIndexOf('. ', end));
      if (lastBreak > start + Math.floor(chunkSize * 0.5)) end = lastBreak + 1;
    }
    const piece = cleaned.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= cleaned.length) break;
    start += step;
  }
  return chunks;
}

export function allowedDocLevelsForRole(role: string): string[] {
  const r = String(role || '').toLowerCase();
  if (r === 'school' || r === 'superadmin' || r === 'principal') return ['admin_only', 'staff', 'all'];
  if (r === 'teacher' || r === 'accountant' || r === 'staff') return ['staff', 'all'];
  return ['all'];
}

export async function embedTextGemini(text: string): Promise<number[] | null> {
  const apiKey = typeof Deno !== 'undefined' ? (Deno.env.get('GEMINI_API_KEY') || '').trim().replace(/^['"]|['"]$/g, '') : '';
  if (!apiKey) return null;
  const snippet = String(text || '').slice(0, 2000);
  const models = [
    { id: 'gemini-embedding-001', withDim: true },
    { id: 'text-embedding-004', withDim: false },
  ];
  for (const m of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${m.id}:embedContent?key=${encodeURIComponent(apiKey)}`;
      const payload: Record<string, unknown> = {
        model: `models/${m.id}`,
        content: { parts: [{ text: snippet }] },
      };
      if (m.withDim) payload.outputDimensionality = 768;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) continue;
      const data = await res.json().catch(() => ({}));
      const vals = data?.embedding?.values;
      if (Array.isArray(vals) && vals.length === 768) return vals;
    } catch {
      // Fall through to keyword search safely
    }
  }
  return null;
}
