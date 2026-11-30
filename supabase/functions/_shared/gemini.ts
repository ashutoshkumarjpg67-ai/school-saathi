// supabase/functions/_shared/gemini.ts — Server-Side Gemini API Client (Phase 2)
// GEMINI_API_KEY lives strictly in Supabase Edge Function Secrets — NEVER in frontend code.

export interface GeminiMessage {
  role: 'user' | 'model';
  text: string;
}

export interface GeminiCallOptions {
  systemInstruction: string;
  messages: GeminiMessage[];
  model?: string;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
}

export interface GeminiCallResult {
  ok: boolean;
  text: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  estCostUsd: number;
  latencyMs: number;
  error?: string;
}

const DEFAULT_MODEL = 'gemini-2.5-flash';
// Approximate Gemini 2.5 Flash Pay-As-You-Go pricing ($0.15 / 1M input, $0.60 / 1M output)
const COST_IN_PER_TOKEN = 0.15 / 1_000_000;
const COST_OUT_PER_TOKEN = 0.60 / 1_000_000;

export function estimateGeminiCostUsd(tokensIn: number, tokensOut: number): number {
  const cost = Math.max(0, tokensIn) * COST_IN_PER_TOKEN + Math.max(0, tokensOut) * COST_OUT_PER_TOKEN;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

export async function callGemini(opts: GeminiCallOptions): Promise<GeminiCallResult> {
  const t0 = Date.now();
  const model = opts.model || Deno.env.get('GEMINI_MODEL') || DEFAULT_MODEL;
  const apiKey = Deno.env.get('GEMINI_API_KEY') || '';
  if (!apiKey) {
    return {
      ok: false,
      text: '',
      model,
      tokensIn: 0,
      tokensOut: 0,
      estCostUsd: 0,
      latencyMs: Date.now() - t0,
      error: 'gemini_api_key_not_configured',
    };
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = {
    system_instruction: { parts: [{ text: opts.systemInstruction }] },
    contents: opts.messages.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
    generationConfig: {
      temperature: opts.temperature ?? 0.3,
      maxOutputTokens: opts.maxOutputTokens ?? 1024,
    },
  };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 20000);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        text: '',
        model,
        tokensIn: 0,
        tokensOut: 0,
        estCostUsd: 0,
        latencyMs: Date.now() - t0,
        error: `gemini_http_${res.status}`,
      };
    }
    const text = data?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text || '').join('') || '';
    const tokensIn = Number(data?.usageMetadata?.promptTokenCount || 0);
    const tokensOut = Number(data?.usageMetadata?.candidatesTokenCount || 0);
    return {
      ok: true,
      text: text.trim(),
      model,
      tokensIn,
      tokensOut,
      estCostUsd: estimateGeminiCostUsd(tokensIn, tokensOut),
      latencyMs: Date.now() - t0,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      text: '',
      model,
      tokensIn: 0,
      tokensOut: 0,
      estCostUsd: 0,
      latencyMs: Date.now() - t0,
      error: isAbort ? 'gemini_timeout' : 'gemini_network_error',
    };
  } finally {
    clearTimeout(timer);
  }
}
