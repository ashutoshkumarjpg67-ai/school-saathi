-- School Saathi — 69_ai_automation_runs_phase0.sql (Enterprise AI OS: Phase 0 "Trust the runner", item 0.5)
-- Extends ss_ai_automation_runs (created in SQL 66) for the hardened runner:
--   (a) status CHECK gains 'running', so the runner can claim/mark a run
--       in progress (claim-then-insert / lease pattern) instead of only
--       writing a terminal status after the fact;
--   (b) latency_ms / attempt_count columns, so run duration and retry
--       count are persisted per run (audit §6.2: "run latency + attempt
--       count persisted").
-- Contract: the runner code (supabase/functions/ai-automation-runner)
-- writes status='running' on claim and latency_ms/attempt_count on
-- completion. This file is the SQL side of that contract; it changes no
-- runner behaviour by itself.
-- Safe to re-run (IF EXISTS / pg_constraint guards, repo style).
--
-- ROLLBACK (no user data is touched — runs are an audit log; these
-- statements only remove the Phase 0 additions):
--   alter table public.ss_ai_automation_runs drop column if exists latency_ms;
--   alter table public.ss_ai_automation_runs drop column if exists attempt_count;
--   -- Restore the original status CHECK ONLY when no 'running' row exists.
--   -- Run this guard query first — it MUST return 0, otherwise the
--   -- re-added CHECK below would fail and the rollback itself errors
--   -- (re-mark or delete those rows first; never force it):
--   --   select count(*) from public.ss_ai_automation_runs where status = 'running';
--   alter table public.ss_ai_automation_runs drop constraint if exists ss_ai_automation_runs_status_check;
--   alter table public.ss_ai_automation_runs
--     add constraint ss_ai_automation_runs_status_check
--     check (status in ('ok', 'failed', 'skipped', 'draft_created'));

-- (a) Extend the status CHECK to include 'running'.
-- The CHECK was declared inline in SQL 66, so Postgres auto-named it
-- ss_ai_automation_runs_status_check. Drop it and re-add with 'running'.
-- Re-run safe: the drop is guarded by a pg_constraint lookup and the
-- add only runs when the constraint is absent, so a second run is a no-op.
-- (Dropping + re-adding the same new definition on a re-run is harmless:
-- the new CHECK still admits every status the old one did, plus 'running'.)
do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'ss_ai_automation_runs_status_check'
      and conrelid = 'public.ss_ai_automation_runs'::regclass
  ) then
    alter table public.ss_ai_automation_runs
      drop constraint ss_ai_automation_runs_status_check;
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'ss_ai_automation_runs_status_check'
      and conrelid = 'public.ss_ai_automation_runs'::regclass
  ) then
    alter table public.ss_ai_automation_runs
      add constraint ss_ai_automation_runs_status_check
      check (status in ('ok', 'failed', 'skipped', 'draft_created', 'running'));
  end if;
end $$;

-- (b) Per-run latency and attempt count (runner contract, audit §6.2).
-- latency_ms: wall-clock milliseconds the run took (0 until completed).
-- attempt_count: which attempt this row is (1 = first try; the runner
-- increments it on retry with the same idempotency_key).
alter table public.ss_ai_automation_runs
  add column if not exists latency_ms bigint not null default 0;
alter table public.ss_ai_automation_runs
  add column if not exists attempt_count integer not null default 1;
