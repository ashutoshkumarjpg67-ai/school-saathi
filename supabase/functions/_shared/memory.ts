// supabase/functions/_shared/memory.ts — Durable school memory (CORE.md layer 3)
// Table: ss_ai_memory (SQL 64) — one row per (school, kind, key).
// Kinds: fact | preference | decision | note. Server-side only (service_role).
// The orchestrator READS memory before acting (injected into the system
// instruction) and WRITES it back only when the user explicitly asks to
// remember something ([REMEMBER] blocks, see extractRememberBlocks).

export type MemoryKind = 'fact' | 'preference' | 'decision' | 'note';
export const MEMORY_KINDS: MemoryKind[] = ['fact', 'preference', 'decision', 'note'];

export interface MemoryRow {
  kind: MemoryKind;
  key: string;
  value: string;
  source: string;
  updated_at?: string;
}

export async function getSchoolMemory(admin: any, schoolId: string): Promise<MemoryRow[]> {
  const { data, error } = await admin.from('ss_ai_memory')
    .select('kind, key, value, source, updated_at')
    .eq('school_id', schoolId)
    .order('updated_at', { ascending: false })
    .limit(100);
  if (error || !data) return [];
  return (data as MemoryRow[]).filter((r) => MEMORY_KINDS.includes(r.kind));
}

export function formatMemoryForPrompt(memory: MemoryRow[]): string {
  if (!memory || !memory.length) return '';
  const lines = memory.map((m) => `- [${m.kind}] ${m.key}: ${m.value}`);
  return '\n\nSCHOOL MEMORY (durable facts, preferences & decisions — use these and do not contradict them):\n' + lines.join('\n');
}

export async function rememberFact(
  admin: any,
  schoolId: string,
  kind: string,
  key: string,
  value: string,
  source = 'chat',
): Promise<boolean> {
  const k = String(kind || '').trim().toLowerCase();
  if (!MEMORY_KINDS.includes(k as MemoryKind)) return false;
  const cleanKey = String(key || '').trim().slice(0, 120);
  const cleanValue = String(value || '').trim().slice(0, 1000);
  if (!cleanKey || !cleanValue) return false;
  const { error } = await admin.from('ss_ai_memory').upsert({
    school_id: schoolId,
    kind: k,
    key: cleanKey,
    value: cleanValue,
    source,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'school_id,kind,key' });
  return !error;
}

// [REMEMBER]kind:key: value[/REMEMBER] blocks in a model reply.
// Only honoured when the user explicitly asked to remember something
// ("remember", "yaad rakh") — never silently harvested from chat.
export function extractRememberBlocks(aiText: string): Array<{ kind: string; key: string; value: string }> {
  const out: Array<{ kind: string; key: string; value: string }> = [];
  const re = /\[REMEMBER\]\s*([a-z]+)\s*:\s*([^:\n]{1,120})\s*:\s*([\s\S]{1,1000}?)\s*\[\/REMEMBER\]/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(String(aiText || ''))) !== null) {
    out.push({ kind: m[1].toLowerCase(), key: m[2].trim(), value: m[3].trim() });
  }
  return out;
}
