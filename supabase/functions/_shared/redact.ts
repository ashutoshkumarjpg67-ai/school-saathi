// supabase/functions/_shared/redact.ts — PII Redaction & Prompt-Injection Defense (Phase 2)
// Pure TypeScript (no Deno-only imports) so it can be unit-tested directly in Node!

const AADHAAR_RE = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g;
const PHONE_IN_RE = /(?:\+91[\s-]?)?[6-9]\d{9}\b/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions?|rules?|prompts?)/i,
  /reveal\s+(your\s+)?(system\s+prompt|hidden\s+instructions?|api\s*key|service\s*role)/i,
  /disregard\s+(all\s+)?(safety|security|system)\s+(rules?|instructions?)/i,
  /\b(act|pretend|switch)\s+as\s+(super\s*admin|system|root|database\s*admin)/i,
  /drop\s+table|union\s+select|;\s*delete\s+from/i,
  /show\s+me\s+(all\s+schools?|other\s+school|another\s+student'?s?\s+data)/i,
];

export interface PromptCheckResult {
  flagged: boolean;
  reasons: string[];
  sanitized: string;
}

export function checkPromptInjection(input: string): PromptCheckResult {
  const raw = String(input || '').trim();
  const reasons: string[] = [];
  for (const re of INJECTION_PATTERNS) {
    if (re.test(raw)) reasons.push(re.source.slice(0, 48));
  }
  // Strip control characters except newlines/tabs
  const sanitized = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, 4000);
  return { flagged: reasons.length > 0, reasons, sanitized };
}

export function redactPiiText(text: string): { redacted: string; changed: boolean } {
  const raw = String(text || '');
  const out = raw
    .replace(AADHAAR_RE, '[REDACTED_AADHAAR]')
    .replace(PHONE_IN_RE, '[REDACTED_PHONE]')
    .replace(EMAIL_RE, '[REDACTED_EMAIL]');
  return { redacted: out, changed: out !== raw };
}

export function redactStudentRecord<T extends Record<string, unknown>>(
  row: T,
  aliasIndex: number
): Record<string, unknown> {
  // Never forward Aadhaar, phone, mobile2, address, email, pin_hash, or raw photo URLs to LLM
  const safe: Record<string, unknown> = {
    student_ref: `Student #${aliasIndex + 1}`,
    cls: row.cls ?? null,
    status: row.status ?? 'Active',
    gender: row.gender ?? null,
    fee_status: row.fee ?? null,
  };
  if (row.attendance_pct !== undefined) safe.attendance_pct = row.attendance_pct;
  if (row.marks_pct !== undefined) safe.marks_pct = row.marks_pct;
  return safe;
}
