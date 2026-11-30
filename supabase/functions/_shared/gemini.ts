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
const FALLBACK_MODELS = ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-3-flash-preview', 'gemini-3.1-flash-lite-preview'];
let cachedDiscoveredModels: string[] | null = null;
// Approximate Gemini Flash Pay-As-You-Go pricing ($0.15 / 1M input, $0.60 / 1M output)
const COST_IN_PER_TOKEN = 0.15 / 1_000_000;
const COST_OUT_PER_TOKEN = 0.60 / 1_000_000;

async function discoverFlashModels(apiKey: string): Promise<string[]> {
  if (cachedDiscoveredModels && cachedDiscoveredModels.length) return cachedDiscoveredModels;
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
    if (!res.ok) return [];
    const data = await res.json().catch(() => ({}));
    const list: string[] = [];
    for (const m of (data?.models || [])) {
      const name = String(m?.name || '').replace(/^models\//, '');
      const methods: string[] = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
      if (!methods.includes('generateContent')) continue;
      if (!/flash/i.test(name)) continue;
      if (/tts|image|audio|live|embed|robotics|computer-use/i.test(name)) continue;
      list.push(name);
    }
    // Prefer newest flash/lite models first
    list.sort((a, b) => b.localeCompare(a));
    cachedDiscoveredModels = list.slice(0, 6);
    return cachedDiscoveredModels;
  } catch {
    return [];
  }
}

export function estimateGeminiCostUsd(tokensIn: number, tokensOut: number): number {
  const cost = Math.max(0, tokensIn) * COST_IN_PER_TOKEN + Math.max(0, tokensOut) * COST_OUT_PER_TOKEN;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

export async function callGemini(opts: GeminiCallOptions): Promise<GeminiCallResult> {
  const t0 = Date.now();
  const primaryModel = (opts.model || Deno.env.get('GEMINI_MODEL') || DEFAULT_MODEL).trim();
  const apiKey = (Deno.env.get('GEMINI_API_KEY') || '').trim().replace(/^['"]|['"]$/g, '');
  if (!apiKey) {
    return {
      ok: false,
      text: '',
      model: primaryModel,
      tokensIn: 0,
      tokensOut: 0,
      estCostUsd: 0,
      latencyMs: Date.now() - t0,
      error: 'gemini_api_key_not_configured',
    };
  }

  const tried = new Set<string>();
  const queue = [primaryModel, ...FALLBACK_MODELS.filter((m) => m !== primaryModel)];
  let discoveredAdded = false;

  let lastStatus = 0;
  let lastModel = primaryModel;
  let lastReason = '';

  while (queue.length > 0) {
    const model = queue.shift()!;
    if (tried.has(model)) continue;
    tried.add(model);
    lastModel = model;
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const genCfg: Record<string, unknown> = {
      temperature: opts.temperature ?? 0.3,
      maxOutputTokens: opts.maxOutputTokens ?? 1536,
    };
    if (/^gemini-2\.5-flash/i.test(model) || model === 'gemini-flash-latest') {
      genCfg.thinkingConfig = { thinkingBudget: 0 };
    } else if (/^gemini-3/i.test(model)) {
      genCfg.thinkingConfig = { thinkingLevel: 'MINIMAL' };
    }
    const body = {
      system_instruction: { parts: [{ text: opts.systemInstruction }] },
      contents: opts.messages.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
      generationConfig: genCfg,
    };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 12000);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const data = await res.json().catch(() => ({}));
      clearTimeout(timer);
      if (res.ok) {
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
      }
      lastStatus = res.status;
      lastReason = String(data?.error?.message || '').slice(0, 180);
      // Try next fallback model on 404 (not found), 503 (high demand), or 429 (rate limit)
      if (res.status !== 404 && res.status !== 503 && res.status !== 429) break;
      if (queue.length === 0 && !discoveredAdded) {
        discoveredAdded = true;
        const live = await discoverFlashModels(apiKey);
        for (const m of live) {
          if (!tried.has(m)) queue.push(m);
        }
      }
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err instanceof Error && err.name === 'AbortError';
      lastStatus = isAbort ? 504 : 502;
      lastReason = isAbort ? 'timeout' : 'network_error';
      if (Date.now() - t0 > 35000) break;
    }
  }

  return {
    ok: false,
    text: '',
    model: lastModel,
    tokensIn: 0,
    tokensOut: 0,
    estCostUsd: 0,
    latencyMs: Date.now() - t0,
    error: `gemini_http_${lastStatus || 502}${lastReason ? ': ' + lastReason : ''}`,
  };
}
