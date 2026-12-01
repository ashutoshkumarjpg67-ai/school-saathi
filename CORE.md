# School Saathi — Enterprise AI OS: Base Core (CORE.md)

The base core every AI feature is built on. One orchestrator loop, one
tools registry, one memory layer, one verification rule, one permission
model. No AI feature calls the model or the database directly around
the loop. This document is the contract; the phase builds implement it.

## (a) The loop

Every request — chat text or voice, and later every scheduled automation
run — flows through the same loop:

```
receive request (text / voice)
  -> understand intent (which agent, which role, what is being asked)
  -> plan steps (what must be read, what must be written, what needs approval)
  -> select tools (from the registry only — never ad-hoc queries)
  -> execute ONLY through the tools registry
  -> verify every result against the real DB before reporting
  -> respond in the user's language (Hindi / Hinglish / English as spoken)
  -> log everything (audit log + usage log, with latency and cost)
```

If any step cannot be verified, the loop says so plainly instead of
guessing. A half-finished loop is reported as half-finished.

## (b) The 6 layers

### 1. Central orchestrator — one agent loop

- Every AI feature goes through the orchestrator. There is no second
  path to the model and no direct DB access around it.
- The orchestrator owns intent detection, agent selection (8 role-gated
  agents: principal, teacher, academic, finance, parent, admission,
  timetable, operations), planning, tool selection, and the final reply.
- Voice input is transcribed first, then enters the same loop as text.

### 2. Tools registry — the only way the model touches data

- Every capability is a tool with a JSON schema: name, description,
  parameters, and the role allowed to use it.
- The model acts ONLY through tools. It never writes SQL, never calls
  Supabase directly, and never performs a write outside a tool call.
- Each tool enforces its own role check and tenant scope (school_id)
  before it runs. A tool that cannot prove the caller may do the action
  refuses, and the refusal is logged.
- Reads go through read tools; writes go through write tools that
  return the created/updated row for verification (layer 4).

### 3. Memory layer — the AI remembers the school

- Durable memory: `ss_ai_memory` (SQL 64) — school facts, preferences
  and decisions, one row per (school, kind, key). Kinds: `fact`,
  `preference`, `decision`, `note`.
- Short-term context: `ss_ai_conversations` + `ss_ai_messages` (SQL 62)
  — the current conversation, recent turns, tool calls, token counts.
- Knowledge base: `ss_school_documents` + `ss_school_document_chunks`
  (SQL 63, pgvector) — school policies, fees, calendar, handbook.
- Read before acting: the orchestrator loads durable memory + relevant
  knowledge chunks before planning. Updated after acting: decisions and
  durable facts learned in a conversation are written back to
  `ss_ai_memory` (never silently — the user can see and correct them).
- Memory is per-school. School A memory is never loaded for school B.

### 4. Verification layer — no claim without evidence

- No write is reported as done until it has been re-read from the DB.
  The tool returns the row; the orchestrator re-reads it; only then
  does the reply say "done".
- No number is reported unless it came from a tool result: attendance
  counts, fee totals, marks, dates. If the data is not there, the reply
  says "not found" — it never fills the gap with a plausible number.
- Failed verification is a failure, not a retry-and-hope: the loop logs
  it, tells the user what happened, and leaves the data untouched.

### 5. Permission layer — Ask by default, kill switch on top

- Per-task permission (`ss_ai_automation_settings`, SQL 65): `ask`
  (default), `always_allow`, `not_allow` — one row per (school, task).
  The 8 tasks: principal_briefing, finance_reminder, absence_alert,
  homework_notice, admission_followup, holiday_notice, academic_report,
  timetable_conflict.
- Checked INSIDE the loop before any write: `ask` means draft for
  approval (never auto-send); `always_allow` means run and log;
  `not_allow` means skip and log the skip.
- Global kill switch (`ss_ai_automation_global`, SQL 65): `paused =
  true` stops every automated task for the school. Drafts already
  created stay as drafts. One row per school; no row means not paused.
- Every automation run is logged (`ss_ai_automation_runs`, SQL 66)
  with status `ok` / `failed` / `skipped` / `draft_created`, an
  idempotency key so a retry can never act twice, and token/cost totals.

### 6. Safety rules — non-negotiable

- Never invent names, amounts, dates, or records. Only report what a
  tool returned or what the DB re-read confirmed.
- Role check before every tool call; tenant check (`school_id`) on
  every read and write. Cross-school access is a refusal, not an error.
- No deletes without approval — ever. No bulk action without approval.
- No client-side keys: the Gemini key and service_role key live only in
  Edge Function secrets. The frontend ships only the anon key.
- PII is redacted before it reaches the model (Aadhaar, phone, email);
  prompt-injection patterns are flagged and logged, never obeyed.
- All AI dates use IST (Asia/Kolkata); the school session is April–March.

## (c) Performance rules

- Model: Flash-Lite primary (`gemini-3.1-flash-lite-preview`,
  `supabase/functions/_shared/gemini.ts`), thinking off / minimal.
- Timeout: 12 s per model call (`timeoutMs ?? 12000` in `gemini.ts`).
  Fallbacks ONLY on 404 / 503 / 429 — never on a content error.
- Parallel independent tool calls; sequential only where one result
  feeds the next. No N+1: paginated, indexed queries; one query per
  list, never one query per row.
- Cache school context per session (profile, classes, memory snapshot);
  the AI module is lazy-loaded — `js/modules/ai-center.js` is NOT in
  `index.html` (v182), so the app boots with zero AI delay; `aiLoadModule()`
  in `app.js` fetches it once on first AI view open (skeleton + retry).
  Targeted DOM updates only (no full re-renders on AI replies); voice
  mic toggle debounced (400 ms); optimistic user message + "Thinking…"
  skeleton on send.
- Targets: chat first response < ~3 s, instant tab switch, zero AI boot
  delay. `latencyMs` is logged per call (`ss_ai_usage_logs`, SQL 62)
  and shown in Settings / Usage with token counts and estimated cost.

## (d) File map — which repo files implement each layer

| Layer | Files |
|---|---|
| Orchestrator loop | `supabase/functions/_shared/orchestrator.ts` (8 agents, intent, IST dates), `supabase/functions/ai-chat/index.ts` (gateway: auth, rate limits, agent routing) |
| Tools registry | `supabase/functions/_shared/tools.ts` (schemas + role checks), `supabase/functions/ai-approve-action/index.ts` (approval execution) |
| Memory layer | `supabase/64_ai_memory.sql` (`ss_ai_memory`), `supabase/62_ai_foundation.sql` (conversations, messages), `supabase/63_ai_rag_pgvector.sql` + `supabase/functions/_shared/rag.ts` (knowledge base) |
| Verification layer | `supabase/functions/ai-approve-action/index.ts` (re-read before confirming), `supabase/62_ai_foundation.sql` (`ss_ai_action_approvals`, idempotency key) |
| Permission layer | `supabase/65_ai_automation_settings.sql` (per-task + kill switch), `supabase/66_ai_automation_runs.sql` (run audit log); `supabase/functions/_shared/permissions.ts` (server checks), `supabase/functions/ai-permissions/index.ts` (Settings API: GET all, POST one task, POST kill switch — admin-only writes), `supabase/functions/_shared/automation.ts` + `supabase/functions/ai-automation-runner/index.ts` (cron-triggered runs, `supabase/68_ai_automation_cron.sql`) |
| Safety | `supabase/functions/_shared/redact.ts` (PII redaction, injection guard), `supabase/functions/_shared/auth.ts` (session auth, role resolution) |
| Usage / cost | `supabase/functions/ai-usage/index.ts`, `supabase/62_ai_foundation.sql` (`ss_ai_usage_logs`, `ss_ai_audit_logs`), `supabase/67_ai_indexes.sql` (index audit) |
| Knowledge search | `supabase/functions/ai-knowledge-search/index.ts`, `supabase/63_ai_rag_pgvector.sql` (`ss_ai_search_chunks` RPC, service-role only) |
| Frontend | `js/modules/ai-center.js` (AI Center UI), `app.js`, `index.html` |
| Model client | `supabase/functions/_shared/gemini.ts` (Flash-Lite primary, 12 s timeout, 404/503/429 fallbacks) |

## (e) WhatsApp hook (future — NOT built now)

- No WhatsApp integration is built in this phase. Nothing sends.
- When it is built, it plugs into exactly ONE place: a single,
  clearly-marked send step in the automation runner (the phase that
  reads `ss_ai_automation_settings` / `ss_ai_automation_runs`).
- Until then, automation produces drafts and approvals only
  (`draft_created` in `ss_ai_automation_runs`). No message leaves the
  system. The hook point is: runner decides a message is ready ->
  permission check -> approval if required -> **[WHATSAPP SEND STEP —
  plug the WhatsApp Cloud API call in here]** -> log the run.
- The send step must be the only place that knows about WhatsApp, so
  the provider can be swapped without touching the loop, the tools, or
  the permission checks.

## (f) Hard rules for every phase of this build

- Additive changes only. No existing table, column, policy, or feature
  is removed or renamed to make room for AI.
- No data deletion. Migrations add; they never drop user data. School
  deletion stays the dedicated `delete-account` function, which must
  cover every new school-scoped table (see its `CHILD_TABLES` list).
- No invented data. Seed/example content is never written into a real
  school's tables. The AI reports only verified rows.
- Tests + browser verification per phase: `npm test` must stay green
  (pinned counts and table lists updated with every new table), and
  each phase is verified in a real browser against the live app before
  it is called done. A green run from before a migration existed proves
  nothing — re-run after the files land.
