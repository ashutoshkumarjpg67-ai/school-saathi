// supabase/functions/_shared/approvals.ts — Approvals merge for ai-usage (v186 Batch 2).
//
// ai-usage used to return only the newest 25 approvals, so an older
// *pending* approval silently vanished from the Approvals tab once 25
// newer rows existed (found in the 1 Dec 2026 live verification: the
// fee-reminder card approved at 19:44:41 IST sat at row 26+ and the UI
// counted 0 pending). The fix: fetch pending approvals separately —
// they must never be dropped — and merge them with the newest 25,
// deduped by id, newest-first. The payload stays bounded (≤ 125 rows)
// and the response shape is unchanged ({ approvals: [...] }).
// Pure function — unit-tested from tests/phase8 (node type-stripping).

export interface ApprovalRow {
  id: string;
  created_at?: string;
  [key: string]: unknown;
}

// Pending approvals are the ones a principal must still act on: fetch
// enough that a busy school never loses one (100 is a cap, not a target).
export const PENDING_APPROVALS_LIMIT = 100;
// Recent history for the Approvals tab (decided + pending alike).
export const RECENT_APPROVALS_LIMIT = 25;

export function mergeApprovals(
  pending: ApprovalRow[],
  recent: ApprovalRow[],
): ApprovalRow[] {
  const seen = new Set<string>();
  const merged: ApprovalRow[] = [];
  for (const row of [...(pending || []), ...(recent || [])]) {
    if (!row || typeof row.id !== 'string' || !row.id) continue;
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    merged.push(row);
  }
  merged.sort((a, b) =>
    String(b.created_at || '').localeCompare(String(a.created_at || '')),
  );
  return merged;
}
