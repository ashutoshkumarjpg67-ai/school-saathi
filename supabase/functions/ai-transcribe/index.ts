// supabase/functions/ai-transcribe/index.ts — Universal Cloud Mic Transcription (v201)
// Fallback for browsers/webviews where Web Speech API fails with 'network' or is unsupported.
// Uses the existing GEMINI_API_KEY secret (zero extra API keys, never exposed to frontend).

import { resolveAuthContext } from '../_shared/auth.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-ss-session-token, x-ss-role',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const ALLOWED_MIMES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
  'audio/mpeg',
  'audio/aac',
  'audio/x-m4a',
]);

const DEFAULT_MODEL = 'gemini-3.1-flash-lite-preview';
const FALLBACK_MODELS = ['gemini-2.5-flash', 'gemini-3-flash-preview', 'gemini-flash-latest'];
const MAX_AUDIO_B64_LEN = 2_800_000; // ~2.1 MB audio (~60s opus)

function jsonRes(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

function normalizeMime(raw: unknown): string {
  const base = String(raw || 'audio/webm').split(';')[0].trim().toLowerCase();
  if (ALLOWED_MIMES.has(base)) return base;
  return 'audio/webm';
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return jsonRes({ error: 'method_not_allowed' }, 405);

  const auth = await resolveAuthContext(req);
  if (!auth) return jsonRes({ error: 'unauthorized' }, 401);

  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return jsonRes({ error: 'invalid_json' }, 400);
  }

  let audioBase64 = typeof payload.audioBase64 === 'string' ? payload.audioBase64.trim() : '';
  if (audioBase64.startsWith('data:')) {
    const comma = audioBase64.indexOf(',');
    if (comma !== -1) audioBase64 = audioBase64.slice(comma + 1).trim();
  }
  if (!audioBase64 || audioBase64.length < 100) {
    return jsonRes({ error: 'audio_too_short' }, 400);
  }
  if (audioBase64.length > MAX_AUDIO_B64_LEN) {
    return jsonRes({ error: 'audio_too_large' }, 413);
  }

  const mimeType = normalizeMime(payload.mimeType);
  const lang = payload.lang === 'en-IN' || payload.lang === 'en' ? 'English (Indian accent)' : 'Hindi or Hinglish (or English if spoken in English)';

  const apiKey = (Deno.env.get('GEMINI_API_KEY') || '').trim().replace(/^['"]|['"]$/g, '');
  if (!apiKey) {
    return jsonRes({ error: 'gemini_api_key_not_configured' }, 503);
  }

  const primary = (Deno.env.get('GEMINI_MODEL') || DEFAULT_MODEL).trim();
  const models = [primary, ...FALLBACK_MODELS.filter((m) => m !== primary)];

  const prompt =
    `Transcribe this short spoken voice command for a school management app (School Saathi). ` +
    `Expected language: ${lang}. ` +
    `Return ONLY the exact spoken transcript as plain text with natural punctuation. ` +
    `No quotes, no markdown, no commentary. If silent or unintelligible, return an empty string.`;

  const body = {
    contents: [
      {
        role: 'user',
        parts: [
          { inlineData: { mimeType, data: audioBase64 } },
          { text: prompt },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.0,
      maxOutputTokens: 256,
    },
  };

  let lastErr = 'transcription_failed';
  for (const model of models) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        lastErr = `gemini_http_${res.status}`;
        if (res.status === 404 || res.status === 429 || res.status === 503 || res.status === 500) {
          continue;
        }
        break;
      }

      const data = await res.json().catch(() => ({}));
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const transcript = parts
        .map((p: Record<string, unknown>) => (typeof p?.text === 'string' ? p.text : ''))
        .join(' ')
        .replace(/^["'`]+|["'`]+$/g, '')
        .trim();

      return jsonRes({ ok: true, transcript, model }, 200);
    } catch (e) {
      clearTimeout(timer);
      lastErr = (e && (e as Error).name === 'AbortError') ? 'gemini_timeout' : 'gemini_network_error';
    }
  }

  return jsonRes({ ok: false, error: lastErr }, 502);
});
