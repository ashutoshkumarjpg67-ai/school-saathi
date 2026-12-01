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
  finishReason?: string;
  error?: string;
}

// v182 Phase 0 (defect #5/#10 + Phase 4 fast response): gemini-2.5-flash was
// deprecated 1 Dec 2026. Default is now the current Flash-Lite class —
// fastest + cheapest for school-scale chat. Fallbacks keep 2.5-flash (Google
// auto-routes it) and the newest flash previews.
const DEFAULT_MODEL = 'gemini-3.1-flash-lite-preview';
const FALLBACK_MODELS = ['gemini-3-flash-preview', 'gemini-2.5-flash', 'gemini-flash-latest'];
let cachedDiscoveredModels: string[] | null = null;
// Approximate Gemini Flash-Lite Pay-As-You-Go pricing ($0.10 / 1M input, $0.40 / 1M output)
const COST_IN_PER_TOKEN = 0.10 / 1_000_000;
const COST_OUT_PER_TOKEN = 0.40 / 1_000_000;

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

export interface GeminiToolCall {
  name: string;
  args: Record<string, unknown>;
}

export interface GeminiToolResult extends GeminiCallResult {
  functionCalls: GeminiToolCall[];
}

interface GeminiRawResult {
  ok: boolean;
  data: Record<string, unknown>;
  model: string;
  tokensIn: number;
  tokensOut: number;
  finishReason: string;
  error?: string;
  latencyMs: number;
}

// Shared generateContent loop (Flash-Lite primary, 12 s timeout, fallbacks
// only on 404/503/429 — never stacked sequential retries). Both the plain
// chat call and the function-calling call use it, so the retry/timeout
// behaviour is identical for every model call in the loop.
async function geminiGenerate(
  opts: GeminiCallOptions,
  buildBody: (model: string, genCfg: Record<string, unknown>) => Record<string, unknown>,
): Promise<GeminiRawResult> {
  const t0 = Date.now();
  const primaryModel = (opts.model || Deno.env.get('GEMINI_MODEL') || DEFAULT_MODEL).trim();
  const apiKey = (Deno.env.get('GEMINI_API_KEY') || '').trim().replace(/^['"]|['"]$/g, '');
  if (!apiKey) {
    return {
      ok: false,
      data: {},
      model: primaryModel,
      tokensIn: 0,
      tokensOut: 0,
      finishReason: '',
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
      maxOutputTokens: opts.maxOutputTokens ?? 2048,
    };
    if (/^gemini-2\.5-flash/i.test(model) || model === 'gemini-flash-latest') {
      genCfg.thinkingConfig = { thinkingBudget: 0 };
    } else if (/^gemini-3/i.test(model)) {
      genCfg.thinkingConfig = { thinkingLevel: 'MINIMAL' };
    }
    const body = buildBody(model, genCfg);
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
        const finishReason = String(data?.candidates?.[0]?.finishReason || '');
        const tokensIn = Number(data?.usageMetadata?.promptTokenCount || 0);
        const tokensOut = Number(data?.usageMetadata?.candidatesTokenCount || 0);
        return {
          ok: true,
          data: data as Record<string, unknown>,
          model,
          tokensIn,
          tokensOut,
          latencyMs: Date.now() - t0,
          finishReason,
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
    data: {},
    model: lastModel,
    tokensIn: 0,
    tokensOut: 0,
    finishReason: '',
    latencyMs: Date.now() - t0,
    error: `gemini_http_${lastStatus || 502}${lastReason ? ': ' + lastReason : ''}`,
  };
}

function geminiPartsText(data: Record<string, unknown>): string {
  const parts = (data?.candidates as Array<{ content?: { parts?: Array<{ text?: string }> } }> | undefined)?.[0]?.content?.parts || [];
  return parts.map((p) => p.text || '').join('');
}

export async function callGemini(opts: GeminiCallOptions): Promise<GeminiCallResult> {
  const raw = await geminiGenerate(opts, (_model, genCfg) => ({
    system_instruction: { parts: [{ text: opts.systemInstruction }] },
    contents: opts.messages.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
    generationConfig: genCfg,
  }));
  if (!raw.ok) {
    return {
      ok: false,
      text: '',
      model: raw.model,
      tokensIn: 0,
      tokensOut: 0,
      estCostUsd: 0,
      latencyMs: raw.latencyMs,
      error: raw.error,
    };
  }
  return {
    ok: true,
    text: geminiPartsText(raw.data).trim(),
    model: raw.model,
    tokensIn: raw.tokensIn,
    tokensOut: raw.tokensOut,
    estCostUsd: estimateGeminiCostUsd(raw.tokensIn, raw.tokensOut),
    latencyMs: raw.latencyMs,
    finishReason: raw.finishReason,
  };
}

// CORE — native Gemini function calling (tools registry). The model receives
// the role-filtered tool declarations and may return functionCall parts.
// The caller (ai-chat loop) validates + executes each call through
// executeToolCall and feeds the verified results back for the final reply.
export async function callGeminiWithTools(
  opts: GeminiCallOptions & { tools: Array<Record<string, unknown>> },
): Promise<GeminiToolResult> {
  const raw = await geminiGenerate(opts, (_model, genCfg) => ({
    system_instruction: { parts: [{ text: opts.systemInstruction }] },
    contents: opts.messages.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
    generationConfig: genCfg,
    tools: [{ functionDeclarations: opts.tools }],
  }));
  if (!raw.ok) {
    return {
      ok: false,
      text: '',
      model: raw.model,
      tokensIn: 0,
      tokensOut: 0,
      estCostUsd: 0,
      latencyMs: raw.latencyMs,
      error: raw.error,
      functionCalls: [],
    };
  }
  const parts = (raw.data?.candidates as Array<{ content?: { parts?: Array<{ text?: string; functionCall?: { name?: string; args?: Record<string, unknown> } }> } }> | undefined)?.[0]?.content?.parts || [];
  const functionCalls: GeminiToolCall[] = parts
    .filter((p) => p.functionCall && p.functionCall.name)
    .map((p) => ({ name: String(p.functionCall!.name), args: (p.functionCall!.args || {}) as Record<string, unknown> }));
  return {
    ok: true,
    text: parts.map((p) => p.text || '').join('').trim(),
    model: raw.model,
    tokensIn: raw.tokensIn,
    tokensOut: raw.tokensOut,
    estCostUsd: estimateGeminiCostUsd(raw.tokensIn, raw.tokensOut),
    latencyMs: raw.latencyMs,
    finishReason: raw.finishReason,
    functionCalls,
  };
}
